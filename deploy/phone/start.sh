#!/bin/sh
# Writes the settings that differ per server, then starts Asterisk.
set -eu
DATA=/data/phone
# greetings are made again when they are needed
rm -rf "$DATA/play" "$DATA/say"
mkdir -p "$DATA/play" "$DATA/say" "$DATA/rec" /var/run/asterisk
chown -R asterisk:asterisk "$DATA" /var/run/asterisk /var/spool/asterisk /var/lib/asterisk /var/log/asterisk
rm -rf /var/spool/asterisk/recording && ln -s "$DATA/rec" /var/spool/asterisk/recording

# What the CRM logs in with, new at every start. Only the CRM shares this folder.
secret() { od -An -N24 -tx1 /dev/urandom | tr -d ' \n'; }
API=$(secret); BROWSER=$(secret)

# The address browsers and the provider send sound to.
IP=${PUBLIC_IP:-}
[ -n "$IP" ] || IP=$(curl -4fsS -m 8 https://api.ipify.org || true)
[ -n "$IP" ] || IP=$(getent ahostsv4 "${DOMAIN:-localhost}" | awk 'NR==1 {print $1}')
OWN=$(hostname -i | awk '{print $1}')
echo "Phone system: public address ${IP:-unknown}, own address $OWN"

cat > /etc/asterisk/pjsip_nat.conf <<CONF
external_media_address=$IP
external_signaling_address=$IP
local_net=10.0.0.0/8
local_net=172.16.0.0/12
local_net=192.168.0.0/16
CONF
[ -n "$IP" ] || : > /etc/asterisk/pjsip_nat.conf
printf '[browser]\ntype=auth\nauth_type=userpass\nusername=browser\npassword=%s\n' "$BROWSER" > /etc/asterisk/pjsip_browser.conf
printf '[general]\nrtpstart=%s\nrtpend=%s\n' "${RTP_START:-10000}" "${RTP_END:-10039}" > /etc/asterisk/rtp.conf
[ -z "$IP" ] || printf '[ice_host_candidates]\n%s => %s\n' "$OWN" "$IP" >> /etc/asterisk/rtp.conf
printf '[general]\nenabled=yes\npretty=no\n[crm]\ntype=user\nread_only=no\npassword=%s\n' "$API" > /etc/asterisk/ari.conf
printf '[general]\nenabled=yes\nbindaddr=0.0.0.0\n[crm]\nsecret=%s\nread=system\nwrite=system\neventfilter(name(Registry))=\n' "$API" > /etc/asterisk/manager.conf
chown -R asterisk:asterisk /etc/asterisk
umask 077
printf '%s\n%s\n' "$API" "$BROWSER" > "$DATA/secret.new" && mv "$DATA/secret.new" "$DATA/secret"

exec asterisk -f -U asterisk -G asterisk
