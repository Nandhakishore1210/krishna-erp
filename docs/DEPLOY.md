# Going live on a rented server

Everything runs from `docker compose`: PostgreSQL, the API, the web app and Caddy (free HTTPS). One small Ubuntu server is enough to start (2 GB RAM, 40 GB disk).

## 1. Before you start
1. Rent an Ubuntu 24.04 server (DigitalOcean, Hetzner, AWS Lightsail, ...). Note its public IP.
2. Buy or use a domain. Create two **A records** pointing at the server IP: `erp.yourdomain.com` and `api.yourdomain.com`. Wait until they resolve.
3. Log in over SSH and run:
   ```
   curl -fsSL https://get.docker.com | sh
   ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable
   apt-get install -y unattended-upgrades
   ```
   Only ports 22, 80 and 443 are open; the database is not reachable from the internet.

## 2. Put the project on the server and configure it
Copy the project folder to `/opt/erp` (git clone or `scp -r`). Do **not** copy `api/.devdb`, `.devdb-secrets.json` or any `.env`.
```
cd /opt/erp && cp .env.example .env && chmod 600 .env
```
Edit `.env`: set the three secrets with `openssl rand -hex 24` (passwords) and `openssl rand -hex 48` (`JWT_ACCESS_SECRET`), the two domains and the two URLs. Keep a copy of `.env` somewhere safe and private (a password manager): losing the database password or secrets means losing access.

## 3. Start
```
docker compose up -d --build
docker compose ps          # db, api, web, caddy should be "running"; migrate "exited (0)"
```
First start takes a few minutes and Caddy fetches the certificate. Then open `https://erp.yourdomain.com/login`.

## 4. Create the admin (once)
```
set -a; . ./.env; set +a
docker compose run --rm -e MIGRATION_DATABASE_URL=postgres://postgres:$PG_SUPERUSER_PASSWORD@db:5432/fooderp \
  -e ADMIN_PHONE=<your 10 digit number> -e BUSINESS_NAME="Your Business" -e SEED_MINIMAL=true api node dist/scripts/seed.js
```
It prints the admin password **once**: save it, sign in, and change it under *My account*. `SEED_MINIMAL=true` creates only the admin, the stock locations and the product list: no demo users, shops or vendors. Edit products and prices under *Products*; add vehicles under the masters.

## 5. Load the real shops and staff (once)
```
docker compose run --rm -e MIGRATION_DATABASE_URL=postgres://postgres:$PG_SUPERUSER_PASSWORD@db:5432/fooderp api node dist/scripts/import-shops.js
```
Staff: **first open `data/staff.json` and replace Saranya's placeholder phone (9876543210) with her real number**, then
```
docker compose run --name erp-staff -e MIGRATION_DATABASE_URL=postgres://postgres:$PG_SUPERUSER_PASSWORD@db:5432/fooderp api node dist/scripts/create-staff.js
docker cp erp-staff:/app/dist/.staff-passwords.txt ./staff-passwords.txt && docker rm erp-staff
```
Hand each person their one-time password privately, then delete `staff-passwords.txt`. Everyone should change it under *My account* at first login. (Re-run safely: existing people are never changed.) Mobile numbers and opening balances: use the *Import* page.

## 6. Backups (do this before real data goes in)
```
chmod +x deploy/backup.sh
( crontab -l 2>/dev/null; echo '0 2 * * *  cd /opt/erp && BACKUP_PASSPHRASE="<long passphrase>" ./deploy/backup.sh >> /var/log/erp-backup.log 2>&1' ) | crontab -
./deploy/backup.sh && ls -l /opt/erp-backups
```
- **Copy `/opt/erp-backups` off the server every day** (another cloud storage, e.g. `rclone sync /opt/erp-backups remote:erp-backups`, or a provider's server snapshots). A backup on the same disk is lost with the server.
- Keep the passphrase outside the server. Without it an encrypted backup cannot be opened.
- Prove it works: restore into a scratch database and look at it.
  ```
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE -in /opt/erp-backups/erp-XXXX.dump.enc -out /tmp/test.dump
  docker compose exec -T db createdb -U postgres scratch && docker compose exec -T db pg_restore -U postgres -d scratch --no-owner < /tmp/test.dump
  docker compose exec -T db psql -U postgres -d scratch -c "select count(*) from invoices"
  docker compose exec -T db dropdb -U postgres scratch; rm /tmp/test.dump
  ```
  Do this once now, then monthly.

## 7. Updating the app
```
cd /opt/erp && ./deploy/backup.sh && git pull   # or copy the new files
docker compose up -d --build                      # migrations run automatically; an edited old migration is refused
```
Roll back by restoring the backup into an empty database (stop the app first).

## 8. WhatsApp (currently off)
Set `FEATURE_WHATSAPP=true` and `WHATSAPP_FEATURE_WEB=true` in `.env`, add the `WHATSAPP_TOKEN` / `WHATSAPP_PHONE_NUMBER_ID` values (see README, Phase 5), and rebuild: `docker compose up -d --build`.

## 9. Health checks
`docker compose ps`, `docker compose logs --tail=100 api`, `df -h` (disk), and look at `/var/log/erp-backup.log` weekly. The server clock is used for "today"; the business day follows India time (IST).
