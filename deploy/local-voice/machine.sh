#!/usr/bin/env bash
# Runs on the rented machine, put there by rent.sh. Installs the voice AI and keeps it running, without Docker, because
# many rentals are containers themselves. It only listens to this machine: the CRM comes in through SSH.
#   up     install what is missing and start, in the background
#   hold   what the CRM's connection runs: keeps it up for as long as the CRM is connected
#   state  one line on how far it is
set -Eeuo pipefail
cd "$(dirname "$0")"
DIR=$PWD LOG=$PWD/log STATE=$PWD/state
OLLAMA_PORT=11500 # not the usual one, in case the rental came with its own
say() { echo "$*" > "$STATE"; echo "=== $(date +%T) $*"; }
fail() { trap - ERR; say "failed: $*"; exit 1; }
ending() { grep -v '^===' "$LOG" | tail -n 3 | tr '\n' ' ' | cut -c1-400; }

case "${1:-}" in
  up)
    if flock -n "$DIR/lock" true; then echo starting > "$STATE"; fi # not the failure of last time
    setsid nohup bash "$DIR/machine.sh" work >> "$LOG" 2>&1 < /dev/null &
    exit ;;
  hold) while echo up; do bash "$DIR/machine.sh" up; sleep 20; done; exit ;; # without a connection echo fails
  state)
    if curl -fs -m 3 -o /dev/null http://127.0.0.1:8765/v1/pool; then echo ready; else cat "$STATE" 2> /dev/null || echo starting; fi
    exit ;;
  work) ;;
  *) echo "Use: machine.sh up | hold | state"; exit 1 ;;
esac

exec 9> "$DIR/lock"
flock -n 9 || exit 0 # already at it
trap 'fail "$(ending)"' ERR
SUDO=; [ "$(id -u)" = 0 ] || SUDO=sudo
export DEBIAN_FRONTEND=noninteractive PATH="$DIR/venv/bin:$PATH"

say "checking the machine"
command -v nvidia-smi > /dev/null || fail "this machine has no NVIDIA graphics card"
IFS=', ' read -r MB DRIVER < <(nvidia-smi --query-gpu=memory.total,driver_version --format=csv,noheader,nounits | head -n 1)
[ "$MB" -ge 15000 ] || fail "the graphics card has $((MB / 1024)) GB of memory. It needs 16 GB, better 24 GB"
[ "${DRIVER%%.*}" -ge 580 ] || fail "the graphics driver is too old ($DRIVER, needs 580 or newer). Rent another machine, or ask the rental for a newer driver"
# with 24 GB there is room for a model that is better at following instructions
if [ "$MB" -ge 22000 ]; then MODEL=gemma4:12b-it-qat; else MODEL=gemma4:e4b; fi

if [ ! -f installed-1 ]; then
  . /etc/os-release
  [ "$VERSION_ID" = 24.04 ] || fail "this machine runs $PRETTY_NAME. Choose Ubuntu 24.04"
  FREE=$(df -Pm "$DIR" | awk 'NR == 2 {print int($4 / 1024)}')
  [ "$FREE" -ge 35 ] || fail "only $FREE GB of disk is free. It needs 35 GB"
  say "1 of 4: installing programs"
  $SUDO apt-get update -q
  $SUDO apt-get install -y -q --no-install-recommends ca-certificates curl git zstd python3-venv libportaudio2 libsndfile1
  command -v ollama > /dev/null || curl -fsSL https://ollama.com/install.sh | sh
  say "2 of 4: installing the part that hears and speaks (about 5 GB)"
  python3 -m venv venv
  # Newer versions of torch cannot load the part that notices when someone talks. The two cu12 packages are for the voice, which is built for CUDA 12.
  pip install -q --no-cache-dir speech-to-speech==1.1.0 torch==2.11.0 torchaudio==2.11.0 'nvidia-cuda-runtime-cu12>=12.8,<13' 'nvidia-cublas-cu12>=12.8,<13'
  python -c "import nltk; assert nltk.download('punkt_tab') and nltk.download('averaged_perceptron_tagger_eng')"
  touch installed-1
fi

pkill -f "$DIR/venv/bin/speech-to-speech" || true # left over from before
export OLLAMA_HOST=127.0.0.1:$OLLAMA_PORT OLLAMA_KEEP_ALIVE=-1 OLLAMA_CONTEXT_LENGTH=32768 OLLAMA_NUM_PARALLEL=1 OLLAMA_FLASH_ATTENTION=1
if ! curl -fs -m 3 -o /dev/null "http://$OLLAMA_HOST/api/version"; then setsid ollama serve 9>&- & fi
for _ in $(seq 60); do curl -fs -m 3 -o /dev/null "http://$OLLAMA_HOST/api/version" && break; sleep 1; done
say "3 of 4: downloading the part that thinks (about 7 GB)"
ollama show "$MODEL" > /dev/null 2>&1 || ollama pull "$MODEL" > /dev/null 2>&1 || fail "the AI model $MODEL could not be downloaded"
say "4 of 4: loading the models (the first time also downloads the voice)"
curl -fs -o /dev/null "http://$OLLAMA_HOST/api/generate" -d "{\"model\":\"$MODEL\",\"keep_alive\":-1}"

LIBS=$(python -c 'import sysconfig; print(sysconfig.get_path("purelib"))')/nvidia
export LD_LIBRARY_PATH="$LIBS/cuda_runtime/lib:$LIBS/cublas/lib:${LD_LIBRARY_PATH:-}"
# The same settings as in docker-compose.yml, which says what they are for.
# If it stops, it starts again, unless it never got as far as working.
worked=
while :; do
  speech-to-speech serve --llm_backend=chat-completions --model_name="$MODEL" --responses_api_base_url="http://$OLLAMA_HOST/v1" --responses_api_api_key=local \
    --responses_api_reasoning_effort=none --stream_batch_sentences=1 --speculative_reopen_ms=300 --smart_turn_max_wait_ms=1500 --min_speech_ms=256 --chat_size=100 9>&- &
  voice=$!
  while kill -0 $voice 2> /dev/null; do
    if curl -fs -m 3 -o /dev/null http://127.0.0.1:8765/v1/pool; then worked=1; fi
    # the model that thinks can stop too
    curl -fs -m 10 -o /dev/null "http://$OLLAMA_HOST/api/version" || { setsid ollama serve 9>&- & }
    sleep 5 9>&-
  done
  [ -n "$worked" ] || fail "the voice does not start: $(ending)"
  say "the voice stopped, starting it again"
done
