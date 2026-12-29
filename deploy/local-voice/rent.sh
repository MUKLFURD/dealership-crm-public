#!/usr/bin/env bash
# Puts the voice AI on a rented Linux machine with a graphics card, and connects the CRM to it. Run it on the CRM server:
#
#   bash /opt/crm/deploy/local-voice/rent.sh                          shows the key the rented machine needs
#   bash /opt/crm/deploy/local-voice/rent.sh ssh root@1.2.3.4 -p 40022    installs and connects (the SSH command the rental shows)
#   bash /opt/crm/deploy/local-voice/rent.sh stop                     disconnects
#
# Everything goes through SSH, so nothing on the rented machine is open to the internet. The work there goes on when this
# terminal closes. Running it again shows how far it is.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
KEY=${VOICE_KEY:-/root/.ssh/crm_voice}
HOSTS=${KEY}_hosts
[ "$(id -u)" = 0 ] || { echo "Please run as root."; exit 1; }

mkdir -p "$(dirname "$KEY")"
[ -f "$KEY" ] || ssh-keygen -q -t ed25519 -N '' -C crm-voice -f "$KEY"

[ "${1:-}" = ssh ] && shift
if [ $# = 0 ]; then
  echo "When you rent the machine, choose Ubuntu 24.04 and paste this as its SSH key:"
  echo; cat "$KEY.pub"; echo
  echo "Then run this with the SSH command it shows, such as:  bash $HERE/rent.sh ssh root@1.2.3.4 -p 40022"
  exit
fi
if [ "$1" = stop ]; then
  docker rm -f crm-voice > /dev/null 2>&1 || true
  echo "Disconnected. The rented machine still costs money until you delete it at the rental."
  exit
fi

: > "$HOSTS" # addresses of rented machines are given to someone else later, so only this one is remembered
SSH=(ssh -i "$KEY" -o IdentitiesOnly=yes -o UserKnownHostsFile="$HOSTS" -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 -o LogLevel=ERROR)
if ! "${SSH[@]}" -o BatchMode=yes "$@" true < /dev/null; then
  echo "The machine does not know our key yet. Type its password, once:"
  "${SSH[@]}" -o IdentitiesOnly=no -o PubkeyAuthentication=no "$@" "mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '$(cat "$KEY.pub")' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys" < /dev/null
  "${SSH[@]}" -o BatchMode=yes "$@" true < /dev/null || { echo "It still does not let us in. Add this key to the machine at the rental: $(cat "$KEY.pub")"; exit 1; }
fi

echo "Installing the voice AI on the rented machine. This takes 10 to 30 minutes the first time."
"${SSH[@]}" "$@" 'mkdir -p ~/crm-voice && cat > ~/crm-voice/machine.new && mv ~/crm-voice/machine.new ~/crm-voice/machine.sh && bash ~/crm-voice/machine.sh up' < "$HERE/machine.sh"
last=
while :; do
  now=$("${SSH[@]}" "$@" 'bash ~/crm-voice/machine.sh state' < /dev/null) || now="the machine does not answer, trying again"
  [ "$now" = "$last" ] || echo "  $now"
  last=$now
  case "$now" in ready*) break ;; failed*) exit 1 ;; esac
  sleep 5
done

# The tunnel lives next to the CRM, where only the CRM can reach it. It comes back by itself, and starts the AI again if the machine was restarted.
APP=$(docker compose -f "$HERE/../docker-compose.yml" ps -q app)
[ -n "$APP" ] || { echo "The CRM is not running on this server."; exit 1; }
NET=$(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$APP" | head -n 1)
printf 'FROM alpine:3\nRUN apk add --no-cache openssh-client\n' | docker build -q -t crm-voice - > /dev/null
docker rm -f crm-voice > /dev/null 2>&1 || true
docker run -d --name crm-voice --network "$NET" --restart unless-stopped --log-opt max-size=1m -v "$KEY:/key:ro" -v "$HOSTS:/hosts:ro" crm-voice \
  ssh -i /key -o IdentitiesOnly=yes -o UserKnownHostsFile=/hosts -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -o BatchMode=yes -o ConnectTimeout=15 \
  -o ServerAliveInterval=5 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes -L '*:8765:127.0.0.1:8765' "$@" 'bash ~/crm-voice/machine.sh hold' > /dev/null
echo
echo "Connected. In the CRM, open Admin, AI phone agent, choose the model \"Your own computer\", and enter:"
echo "  Address: crm-voice"
echo "  Key:     leave it empty"
echo "Then press Check the connection, and Start talking."
echo "The rental costs money every hour until you delete the machine there."
