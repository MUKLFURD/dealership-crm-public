#!/usr/bin/env bash
# One-time setup on a fresh Ubuntu 24.04 VPS. Run as root:
#   bash <(curl -fsSL ...)   or   bash deploy/setup.sh
# Safe to run again if it stopped part way.
# It asks for the web address and admin email, installs Docker, gets the code,
# starts the CRM with HTTPS, and sets up nightly database backups.
set -euo pipefail
# Never stop to ask questions during installs (Ubuntu's "restart services?" screen).
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a NEEDRESTART_SUSPEND=1

REPO="git@github.com:MUKLFURD/dealership-crm.git"
DIR=/opt/crm

[ "$(id -u)" = 0 ] || { echo "Please run as root."; exit 1; }

read -rp "Web address for the CRM (example: crm.yourdealership.com): " DOMAIN
read -rp "Admin email: " ADMIN_EMAIL
DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN%%/*}"

echo "==> Installing Docker, git and the firewall"
dpkg --configure -a || true   # finish any install a reboot interrupted
apt-get update -qq
apt-get install -y -qq -o Dpkg::Options::=--force-confold ca-certificates curl git ufw dnsutils >/dev/null
command -v docker >/dev/null || curl -fsSL https://get.docker.com | sh
ufw allow OpenSSH >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw --force enable >/dev/null

echo "==> Checking that $DOMAIN points to this server"
MYIP=$(curl -fsSL https://api.ipify.org || true)
DNSIP=$(dig +short "$DOMAIN" A | tail -n1)
if [ "$MYIP" != "$DNSIP" ]; then
  echo "    $DOMAIN points to '${DNSIP:-nothing}', this server is $MYIP."
  echo "    Add an A record for $DOMAIN -> $MYIP at your domain provider. HTTPS starts working once it does."
fi

echo "==> Giving this server read access to the code"
if [ ! -f /root/.ssh/crm_deploy ]; then
  mkdir -p /root/.ssh && ssh-keygen -q -t ed25519 -N "" -f /root/.ssh/crm_deploy -C "crm-vps"
  cat >> /root/.ssh/config <<CFG
Host github.com
  IdentityFile /root/.ssh/crm_deploy
  StrictHostKeyChecking accept-new
CFG
fi
if [ ! -d "$DIR/.git" ]; then
  echo
  echo "    Open https://github.com/MUKLFURD/dealership-crm/settings/keys/new"
  echo "    Title: crm-vps. Paste this key, leave 'Allow write access' off, click Add key:"
  echo
  cat /root/.ssh/crm_deploy.pub
  echo
  read -rp "    Press Enter after you've added it... "
  git clone -q "$REPO" "$DIR"
fi

cd "$DIR/deploy"
if [ ! -f .env ]; then
  ADMIN_PASSWORD=$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-16)
  cat > .env <<ENV
DOMAIN=$DOMAIN
ADMIN_EMAIL=$ADMIN_EMAIL
ADMIN_PASSWORD=$ADMIN_PASSWORD
DB_PASSWORD=$(openssl rand -hex 24)
APP_SECRET=$(openssl rand -hex 32)
ENV
  chmod 600 .env
  FIRST=1
fi

echo "==> Building and starting the CRM (takes a few minutes the first time)"
docker compose up -d --build

echo "==> Nightly database backup at 3:00 AM server time, kept 14 days in /var/backups/crm"
install -m 755 "$DIR/deploy/backup.sh" /usr/local/bin/crm-backup
echo "0 3 * * * root /usr/local/bin/crm-backup >> /var/log/crm-backup.log 2>&1" > /etc/cron.d/crm-backup

echo
echo "Done. Open https://$DOMAIN"
if [ "${FIRST:-}" = 1 ]; then
  echo "Log in with $ADMIN_EMAIL and this password (shown once; change it under Admin > Members after logging in):"
  echo "    $ADMIN_PASSWORD"
else
  echo "Your first admin password is saved here: grep ADMIN_PASSWORD $DIR/deploy/.env"
fi
