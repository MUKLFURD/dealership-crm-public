# The voice AI on your own computer

Runs the AI phone agent without OpenAI. The CRM stays on its server and sends the sound of each call here.

**You need** a computer that is always on, with an NVIDIA graphics card. 24 GB of memory (RTX 3090, 4090) is the size to aim for. 16 GB works with a smaller, less clever model. About 40 GB of free disk. A cable to the router, not Wi-Fi. It takes one call at a time. A second caller at that moment goes to your team, then to voicemail.

**Set up**
1. Install Docker (Windows: Docker Desktop with WSL 2; Linux: Docker Engine and the NVIDIA Container Toolkit).
2. Install [Tailscale](https://tailscale.com/download) on this computer and on the CRM server, signed in to the same account. It is a private line between the two, so nothing is open to the internet.
3. Get this folder onto the computer and run it. Windows, in PowerShell: `powershell -ExecutionPolicy Bypass -File start.ps1`. Linux: `bash start.sh`.
4. It ends with an address and a key. In the CRM: Admin, AI phone agent, model "Your own computer". Enter both, press Check the connection, then Start talking.

**On a rented machine, to try it**

Rent a Linux machine with **Ubuntu 24.04**, an NVIDIA card with 24 GB (RTX 4090) and SSH as root. Docker and Tailscale are not needed. On the CRM server:

1. `bash /opt/crm/deploy/local-voice/rent.sh` shows a key. Paste it as the SSH key when you rent the machine.
2. `bash /opt/crm/deploy/local-voice/rent.sh ssh root@1.2.3.4 -p 40022`, with the SSH command the rental shows. It installs everything there and connects the CRM.
3. In the CRM, the address is `crm-voice` and the key stays empty.

`rent.sh stop` disconnects. **Delete the machine at the rental afterwards:** it costs money every hour, used or not. For the next one, run step 2 again with its address.

`rent.sh` copies `machine.sh` there, which runs the same parts as below without Docker, with Ollama for the part that thinks. The CRM reaches it through an SSH tunnel in a container called `crm-voice`, so nothing on the rented machine is open to the internet. The container reconnects by itself, and starts the AI again after a restart. If something is wrong: `docker logs crm-voice` on the CRM server, `~/crm-voice/log` on the rented machine.

**What runs**

| | |
|---|---|
| Notices speech and the end of a turn | Silero VAD, Smart Turn |
| Speech to text | Parakeet TDT 0.6B |
| Thinks, uses the CRM's tools | Gemma 4 12B with 24 GB, Gemma 4 E4B with 16 GB (`LLM` in `.env`: any GGUF model on Hugging Face) |
| Text to speech | Qwen3-TTS 1.7B |

All of it is served by [speech-to-speech](https://github.com/huggingface/speech-to-speech), which speaks the language of OpenAI's Realtime API, so the CRM treats it like OpenAI (`server/src/modules/phone/agent-local.ts`).

**Where the time goes.** `docker compose logs voice | grep latency` shows for every answer how long hearing, thinking and speaking took. `--speculative_reopen_ms` in `docker-compose.yml` is the least anyone waits. Lower answers sooner and cuts in more often when someone pauses.
