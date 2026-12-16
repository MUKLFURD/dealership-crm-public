#!/usr/bin/env bash
# Dumps the database to /var/backups/crm and keeps the last 14 days.
set -euo pipefail
OUT=/var/backups/crm
mkdir -p "$OUT"
FILE="$OUT/crm-$(date +%Y%m%d-%H%M).sql.gz"
docker compose -f /opt/crm/deploy/docker-compose.yml --env-file /opt/crm/deploy/.env exec -T db pg_dump -U crm crm | gzip > "$FILE"
# Car photos and other uploads
docker compose -f /opt/crm/deploy/docker-compose.yml --env-file /opt/crm/deploy/.env exec -T app tar -czf - -C /data uploads > "$OUT/uploads-$(date +%Y%m%d-%H%M).tar.gz" || true
find "$OUT" \( -name 'crm-*.sql.gz' -o -name 'uploads-*.tar.gz' \) -mtime +14 -delete
echo "$(date) backup ok: $FILE"
