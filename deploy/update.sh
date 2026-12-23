#!/usr/bin/env bash
# Get the newest code and restart. Run on the server: bash /opt/crm/deploy/update.sh
#
# The work runs apart from the terminal: a terminal that freezes or closes does not stop it. Running this again while
# an update is going shows that update instead of starting a second one. Everything it printed: /var/log/crm-update.log
set -euo pipefail
LOG=/var/log/crm-update.log
STATUS=/run/crm-update.status   # the short lines shown on the screen
LOCK=/run/crm-update.lock       # held through file descriptor 9 for as long as an update runs
SLOW=300                        # seconds after which a step says what the server is busy with
LIMIT=1800                      # seconds after which a step is given up

say() { echo "$*" >> "$STATUS"; echo "=== $*" >> "$LOG"; }

busy_with() {
  say "    Slow. If it does not go on, send a screenshot of these lines:"
  say "    load $(cut -d' ' -f1-3 /proc/loadavg) on $(nproc) CPUs, $(free -m | awk '/^Mem/ {print $7 " of " $2 " MB memory free"}'), $(df -h / | awk 'NR==2 {print $4 " disk free"}')"
  local what
  for what in cpu io memory; do
    [ -r "/proc/pressure/$what" ] && say "    waiting for $what: $(head -n1 "/proc/pressure/$what")"
  done
  say "    last: $(grep -vE '^(===|[[:space:]]*$)' "$LOG" | tail -n1 | cut -c1-160)"
}

# step "what it does" command...
step() {
  local title=$1 start=$SECONDS told=0 pid
  shift
  say "$title"
  timeout -k 10 "$LIMIT" "$@" >> "$LOG" 2>&1 9>&- &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    sleep 1
    if [ "$told" = 0 ] && [ $((SECONDS - start)) -ge "$SLOW" ]; then told=1; busy_with; fi
  done
  if ! wait "$pid"; then
    say "    This step failed after $((SECONDS - start)) s. The end of $LOG:"
    grep -vE '^(===|[[:space:]]*$)' "$LOG" | tail -n 25 | cut -c1-200 >> "$STATUS"
    say "The update stopped. The CRM was not updated."
    exit 1
  fi
  say "    done in $((SECONDS - start)) s"
}

case "${1:-}" in
  --work)
    cd /opt/crm
    step "1 of 6: saving a backup" /usr/local/bin/crm-backup
    step "2 of 6: getting the newest code" git pull -q
    # Go on with the script that was just downloaded.
    exec bash /opt/crm/deploy/update.sh --build
    ;;
  --build)
    cd /opt/crm/deploy
    # One after the other, so a small server is not busy with both.
    step "3 of 6: building the CRM" docker compose --progress plain build app
    step "4 of 6: building the phone system (a few minutes the first time)" docker compose --progress plain build phone
    step "5 of 6: restarting" docker compose --progress plain up -d
    step "6 of 6: cleaning up" docker image prune -f
    say "Updated."
    exit
    ;;
esac

[ "$(id -u)" = 0 ] || { echo "Please run as root."; exit 1; }
exec 9> "$LOCK"
if flock -n 9; then
  : > "$LOG"; : > "$STATUS"
  setsid nohup bash /opt/crm/deploy/update.sh --work >> "$LOG" 2>&1 < /dev/null &
else
  echo "An update is already going. Showing it:"
fi
exec 9>&-

shown=0 quiet=0
while :; do
  going=1; flock -n "$LOCK" true && going=0
  total=$(wc -l < "$STATUS")
  if [ "$total" -gt "$shown" ]; then
    sed -n "$((shown + 1)),${total}p" "$STATUS"
    shown=$total quiet=0
  elif [ "$going" = 1 ] && [ $((quiet += 1)) -ge 15 ]; then
    echo "    still working"
    quiet=0
  fi
  [ "$going" = 1 ] || break
  sleep 1
done
case "$(tail -n1 "$STATUS")" in
  "Updated.") ;;
  "The update stopped."*) exit 1 ;;
  *) echo "The update ended before it was finished. Please run it again."; exit 1 ;;
esac
