# Starts the voice AI on this Windows computer. Run it again after an update. It keeps the key.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { Write-Host 'Install Docker Desktop first: https://docs.docker.com/desktop/setup/install/windows-install/'; exit 1 }
if (-not (Get-Command nvidia-smi -ErrorAction SilentlyContinue)) { Write-Host 'No NVIDIA graphics card was found. The voice AI needs one with 16 GB of memory or more.'; exit 1 }
$mb = [int](@(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits)[0].Trim())
if ($mb -lt 15000) { Write-Host "This graphics card has $([math]::Floor($mb / 1024)) GB of memory. The voice AI needs 16 GB, better 24 GB."; exit 1 }
if (-not (Test-Path .env)) {
  # with 24 GB there is room for a model that is better at following instructions
  $llm = if ($mb -ge 22000) { 'unsloth/gemma-4-12b-it-qat-GGUF:UD-Q4_K_XL' } else { 'ggml-org/gemma-4-E4B-it-GGUF:Q4_0' }
  $bytes = New-Object byte[] 24
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $key = -join ($bytes | ForEach-Object { $_.ToString('x2') })
  [System.IO.File]::WriteAllText("$PSScriptRoot\.env", "LLM=$llm`nKEY=$key`n")
}
docker compose up -d --build
if ($LASTEXITCODE -ne 0) { Write-Host 'Docker could not start it. Is Docker Desktop running?'; exit 1 }
$key = ((Get-Content .env) -match '^KEY=')[0].Substring(4)
Write-Host 'Loading the models. The first time this downloads about 20 GB and can take an hour.'
while ($true) {
  try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 -Headers @{ Authorization = "Bearer $key" } http://127.0.0.1:8765/v1/pool | Out-Null; break } catch { Start-Sleep 5; Write-Host -NoNewline '.' }
}
$address = 'install Tailscale here and on the CRM server, then use the address it shows for this computer'
if (Get-Command tailscale -ErrorAction SilentlyContinue) { $address = @(tailscale ip -4)[0] }
Write-Host "`nThe voice AI is ready. In the CRM, open Admin, AI phone agent, choose the model `"Your own computer`" and enter:"
Write-Host "  Address: $address"
Write-Host "  Key:     $key"
