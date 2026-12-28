#!/usr/bin/env bash
# Starts the voice AI on this Linux computer. Run it again after an update. It keeps the key.
set -euo pipefail
cd "$(dirname "$0")"
command -v docker > /dev/null || { echo "Install Docker first: https://docs.docker.com/engine/install/"; exit 1; }
command -v nvidia-smi > /dev/null || { echo "No NVIDIA graphics card was found. The voice AI needs one with 16 GB of memory or more."; exit 1; }
MB=$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits | head -n1 | tr -d ' ')
if [ "$MB" -lt 15000 ]; then echo "This graphics card has $((MB / 1024)) GB of memory. The voice AI needs 16 GB, better 24 GB."; exit 1; fi
if [ ! -f .env ]; then
  # with 24 GB there is room for a model that is better at following instructions
  if [ "$MB" -ge 22000 ]; then LLM=unsloth/gemma-4-12b-it-qat-GGUF:UD-Q4_K_XL; else LLM=ggml-org/gemma-4-E4B-it-GGUF:Q4_0; fi
  (umask 077; printf 'LLM=%s\nKEY=%s\n' "$LLM" "$(od -An -tx1 -N24 /dev/urandom | tr -d ' \n')" > .env)
fi
docker compose up -d --build
KEY=$(sed -n 's/^KEY=//p' .env)
echo "Loading the models. The first time this downloads about 20 GB and can take an hour."
until curl -fs -m 5 -o /dev/null -H "Authorization: Bearer $KEY" http://127.0.0.1:8765/v1/pool; do sleep 5; printf .; done
echo
echo "The voice AI is ready. In the CRM, open Admin, AI phone agent, choose the model \"Your own computer\" and enter:"
echo "  Address: $( (command -v tailscale > /dev/null && tailscale ip -4) || echo 'install Tailscale here and on the CRM server, then use the address it shows for this computer')"
echo "  Key:     $KEY"
