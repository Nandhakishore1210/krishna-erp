#!/usr/bin/env bash
# Daily database backup for the Docker deployment. Run from the project folder on the server (cron below).
#   0 2 * * *  cd /opt/erp && ./deploy/backup.sh >> /var/log/erp-backup.log 2>&1
# Keeps 14 daily dumps plus the first dump of each of the last 12 months. COPY THE FOLDER OFF THE SERVER (see docs/DEPLOY.md).
set -euo pipefail
DIR="${BACKUP_DIR:-/opt/erp-backups}"; mkdir -p "$DIR"; chmod 700 "$DIR"
STAMP=$(date +%Y%m%d-%H%M%S); OUT="$DIR/erp-$STAMP.dump"
docker compose exec -T db pg_dump -U postgres -d fooderp -Fc --no-owner --no-privileges > "$OUT.part"
[ -s "$OUT.part" ] || { echo "empty backup"; rm -f "$OUT.part"; exit 1; }
if [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE -in "$OUT.part" -out "$OUT.enc" && rm "$OUT.part"; OUT="$OUT.enc"
else mv "$OUT.part" "$OUT"; fi
sha256sum "$OUT" > "$OUT.sha256"
# retention: newest 14, plus the first file of each month for 12 months
ls -1 "$DIR"/erp-*.dump* 2>/dev/null | grep -v '\.sha256$' | sort -r > /tmp/erp-all.txt
head -n 14 /tmp/erp-all.txt > /tmp/erp-keep.txt
sort /tmp/erp-all.txt | awk -F'erp-' '{m=substr($2,1,6); if(!(m in s)){s[m]=1; print $0}}' | tail -n 12 >> /tmp/erp-keep.txt
sort -u /tmp/erp-keep.txt > /tmp/erp-keep.sorted
while read -r f; do grep -qxF "$f" /tmp/erp-keep.sorted || rm -f "$f" "$f.sha256"; done < /tmp/erp-all.txt
echo "backup ok: $OUT ($(du -h "$OUT" | cut -f1))"
