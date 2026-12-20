#!/usr/bin/env bash
# One-command installer for a fresh Ubuntu VPS with Docker (Hostinger "Ubuntu with Docker" template).
# Run from the project folder:   sudo bash deploy/install.sh
# Safe to re-run: it keeps an existing .env and never overwrites data already loaded.
set -euo pipefail
cd "$(dirname "$0")/.."
command -v docker >/dev/null || { echo "Docker is not installed. Use the Hostinger 'Ubuntu 24.04 with Docker' template, or: curl -fsSL https://get.docker.com | sh"; exit 1; }
rnd() { openssl rand -hex "$1"; }

if [ ! -f .env ]; then
  read -rp "Your main domain (e.g. krishnafoods.in): " DOM
  DOM="${DOM#http*://}"; DOM="${DOM%%/*}"; DOM="${DOM#www.}"
  [ -n "$DOM" ] || { echo "Domain is required"; exit 1; }
  read -rp "Admin login phone number [9344630405]: " AP; AP="${AP:-9344630405}"
  cat > .env <<ENV
PG_SUPERUSER_PASSWORD=$(rnd 24)
ERP_APP_PASSWORD=$(rnd 24)
JWT_ACCESS_SECRET=$(rnd 48)
DOMAIN_WEB=erp.$DOM
DOMAIN_API=api.$DOM
PUBLIC_WEB_URL=https://erp.$DOM
PUBLIC_API_URL=https://api.$DOM
FEATURE_WHATSAPP=false
WHATSAPP_FEATURE_WEB=false
ADMIN_PHONE=$AP
ENV
  chmod 600 .env
  echo "Created .env with fresh random secrets (kept only on this server)."
else echo "Using existing .env"; fi
set -a; . ./.env; set +a
[ -n "${ADMIN_PHONE:-}" ] || { echo "ADMIN_PHONE missing in .env"; exit 1; }

echo; echo "Checking DNS (both names must point at this server)..."
MYIP=$(curl -fsS https://api.ipify.org || true)
for h in "$DOMAIN_WEB" "$DOMAIN_API"; do
  IP=$(getent hosts "$h" | awk '{print $1; exit}' || true)
  if [ "$IP" = "$MYIP" ]; then echo "  OK   $h -> $IP"; else echo "  WARN $h -> ${IP:-not found} (server is $MYIP). HTTPS will not work until the DNS A record is correct."; fi
done

echo; echo "Opening firewall ports 22, 80, 443..."
if command -v ufw >/dev/null; then ufw allow 22/tcp >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw --force enable >/dev/null || true; fi

echo; echo "Building and starting (first build takes 5-10 minutes)..."
docker compose up -d --build

echo "Waiting for the database setup to finish..."
for i in $(seq 1 60); do
  [ "$(docker compose ps -a --format '{{.Service}} {{.State}} {{.ExitCode}}' | awk '$1=="migrate"{print $2"-"$3}')" = "exited-0" ] && break; sleep 3
done

SECRETS=/opt/erp-secrets; mkdir -p "$SECRETS"; chmod 700 "$SECRETS"
RUN=(docker compose run --rm --no-deps --user root -e MIGRATION_DATABASE_URL="postgres://postgres:${PG_SUPERUSER_PASSWORD}@db:5432/fooderp")
if [ "$(docker compose exec -T db psql -U postgres -d fooderp -Atc 'SELECT count(*) FROM businesses' 2>/dev/null || echo 0)" = "0" ]; then
  echo; echo "First-time data load..."
  ADMIN_PW="$(rnd 6)A#9"   # one-time; the admin changes it after first login
  "${RUN[@]}" -e ADMIN_PHONE="$ADMIN_PHONE" -e ADMIN_PASSWORD="$ADMIN_PW" -e SEED_MINIMAL=true -e BUSINESS_NAME="KRISHNA FOOD PRODUCTS" api node dist/scripts/seed.js
  "${RUN[@]}" api node dist/scripts/import-shops.js
  "${RUN[@]}" -e STAFF_PASSWORDS_FILE=/out/staff-passwords.txt -v "$SECRETS:/out" api node dist/scripts/create-staff.js
  "${RUN[@]}" api node dist/scripts/initial-data.js
  printf 'ADMIN\t%s\t%s\n' "$ADMIN_PHONE" "$ADMIN_PW" >> "$SECRETS/staff-passwords.txt"; chmod 600 "$SECRETS/staff-passwords.txt"
  echo "One-time passwords for everyone are in $SECRETS/staff-passwords.txt  (read with: cat $SECRETS/staff-passwords.txt)"
else echo "Data already loaded - skipping."; fi

echo; echo "Setting up the nightly backup (2:00 AM)..."
chmod +x deploy/backup.sh; mkdir -p /opt/erp-backups
CRON="0 2 * * * cd $(pwd) && ./deploy/backup.sh >> /var/log/erp-backup.log 2>&1"
( crontab -l 2>/dev/null | grep -vF "deploy/backup.sh"; echo "$CRON" ) | crontab -

echo; echo "DONE.  Open https://$DOMAIN_WEB  and sign in as $ADMIN_PHONE."
echo "Staff one-time passwords: $SECRETS/staff-passwords.txt - give each person theirs, then delete the file."
