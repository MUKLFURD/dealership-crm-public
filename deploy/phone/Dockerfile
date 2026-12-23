# The phone system behind SIP accounts: Asterisk, controlled by the CRM. Not reachable from outside except for call sound.
FROM ubuntu:24.04
# lame: recordings as MP3. libttspico: reads typed greetings out loud.
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends asterisk ca-certificates curl lame libttspico-utils \
  && rm -rf /var/lib/apt/lists/* /etc/asterisk/*
COPY etc/ /etc/asterisk/
COPY start.sh crm-say crm-mp3 /usr/local/bin/
RUN chmod 755 /usr/local/bin/start.sh /usr/local/bin/crm-say /usr/local/bin/crm-mp3
CMD ["start.sh"]
