#!/usr/bin/env bash
# Get the newest code and restart. Run on the server: bash /opt/crm/deploy/update.sh
set -euo pipefail
cd /opt/crm
/usr/local/bin/crm-backup
git pull -q
cd deploy && docker compose up -d --build
docker image prune -f >/dev/null
echo "Updated."
