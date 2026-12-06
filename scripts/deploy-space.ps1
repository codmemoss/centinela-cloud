# Despliegue automático a Hugging Face Spaces
#
# Uso:
#   1) Crea un token en https://huggingface.co/settings/tokens (permiso "write")
#   2) powershell -NoProfile -ExecutionPolicy Bypass -File scripts\deploy-space.ps1 -HfToken "hf_xxx"
#
# Qué hace:
#   - Crea el Space (SDK Docker) si no existe
#   - Carga como secretos del Space las variables de .env
#   - Empuja la rama main del repo al Space
#   - Espera y reporta el estado del runtime

param(
  [Parameter(Mandatory = $true)][string]$HfToken,
  [string]$Space = '',
  [string]$EnvFile = '',
  [switch]$SkipPush
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$repo = Split-Path -Parent $PSScriptRoot
if (-not $EnvFile) { $EnvFile = Join-Path $repo '.env' }

# --- 1. Identidad ---
$me = Invoke-RestMethod -Uri 'https://huggingface.co/api/whoami-v2' -Headers @{ Authorization = "Bearer $HfToken" }
$user = $me.name
if (-not $user) { throw 'El token de Hugging Face no es válido o no tiene permiso de lectura.' }
if (-not $Space) { $Space = "$user/centinela-asistente" }
Write-Host "Cuenta HF: $user | Space: $Space"

# --- 2. Crear el Space si no existe ---
$createBody = @{ type = 'space'; name = $Space.Split('/')[-1]; sdk = 'docker'; private = $false; exist_ok = $true } | ConvertTo-Json
$spaceReady = $false
try {
  $null = Invoke-RestMethod -Uri 'https://huggingface.co/api/repos/create' -Method Post -Headers @{ Authorization = "Bearer $HfToken" } -ContentType 'application/json' -Body $createBody
  $spaceReady = $true
  Write-Host 'Space creado o ya existente.'
} catch {
  $code = 0
  if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
  if ($code -eq 402) {
    throw @"
El Space no existe y Hugging Face rechaza crearlo: HTTP 402 (pago requerido).
Desde 2026, los Spaces con SDK Docker o Gradio exigen plan PRO ($9/mes) en cuentas
personales; solo los Static Spaces son gratuitos. Alternativas:
  - Activar PRO en https://huggingface.co/pricing y volver a ejecutar este script.
  - Usar el plan B gratuito: Render (ver render.yaml y DEPLOY.md, ruta B).
"@
  }
  Write-Warning "No se pudo crear el Space vía API (HTTP $code): $($_.Exception.Message)"
}

if (-not $spaceReady) {
  $exists = $false
  try { $null = Invoke-RestMethod -Uri "https://huggingface.co/api/spaces/$Space" -Headers @{ Authorization = "Bearer $HfToken" }; $exists = $true } catch { }
  if (-not $exists) { throw 'El Space no existe y no se pudo crear; se aborta antes de cargar secretos.' }
}

# --- 3. Cargar secretos desde .env (GMAIL_* excluido a propósito: permanece solo en local) ---
$allow = @(
  'TELEGRAM_BOT_TOKEN', 'ALLOWED_TELEGRAM_USER_ID', 'OPENROUTER_API_KEY', 'DEFAULT_MODEL',
  'GEMINI_API_KEY', 'GEMINI_MODEL', 'GROQ_API_KEY', 'GROQ_MODEL', 'ELEVENLABS_API_KEY', 'ELEVENLABS_VOICE_ID',
  'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_KEY', 'DATABASE_PROVIDER',
  'GITHUB_PERSONAL_ACCESS_TOKEN', 'SUPABASE_MCP_TOKEN'
)
$fixed = @{ NODE_ENV = 'production'; PORT = '7860' }

$pairs = @{}
if (Test-Path $EnvFile) {
  foreach ($line in Get-Content $EnvFile) {
    if ($line -match '^\s*#' -or $line -notmatch '=') { continue }
    $parts = $line -split '=', 2
    $k = $parts[0].Trim()
    $v = $parts[1].Trim()
    if (($v.StartsWith('"') -and $v.EndsWith('"') -and $v.Length -ge 2) -or
        ($v.StartsWith("'") -and $v.EndsWith("'") -and $v.Length -ge 2)) {
      $v = $v.Substring(1, $v.Length - 2)
    }
    if ($allow -contains $k -and $v) { $pairs[$k] = $v }
  }
}
foreach ($k in $fixed.Keys) { $pairs[$k] = $fixed[$k] }

foreach ($k in $pairs.Keys) {
  $body = @{ key = $k; value = "$($pairs[$k])" } | ConvertTo-Json
  try {
    $null = Invoke-RestMethod -Uri "https://huggingface.co/api/spaces/$Space/secrets" -Method Post -Headers @{ Authorization = "Bearer $HfToken" } -ContentType 'application/json' -Body $body
    Write-Host "  secreto cargado: $k"
  } catch {
    Write-Warning "  fallo al cargar $k : $($_.Exception.Message)"
  }
}

# --- 4. Empujar el código ---
if (-not $SkipPush) {
  Push-Location $repo
  try {
    $dirty = git status --porcelain
    if ($dirty) { Write-Warning 'Hay cambios sin commitear: se empuja solo lo ya commiteado.' }
    $askpass = Join-Path ([System.IO.Path]::GetTempPath()) ("hf-askpass-{0}.cmd" -f [guid]::NewGuid().ToString('N'))
    @(
      '@echo off'
      'echo %HF_ASKPASS_TOKEN%'
    ) | Set-Content -Path $askpass -Encoding Ascii
    $prevAskpass = $env:GIT_ASKPASS
    $prevPrompt = $env:GIT_TERMINAL_PROMPT
    $prevToken = $env:HF_ASKPASS_TOKEN
    try {
      $env:GIT_ASKPASS = $askpass
      $env:GIT_TERMINAL_PROMPT = '0'
      $env:HF_ASKPASS_TOKEN = $HfToken
      $remote = "https://user@huggingface.co/spaces/$Space"
      git push --force $remote 'HEAD:main'
      if ($LASTEXITCODE -ne 0) { throw 'git push al Space falló.' }
    } finally {
      $env:GIT_ASKPASS = $prevAskpass
      $env:GIT_TERMINAL_PROMPT = $prevPrompt
      $env:HF_ASKPASS_TOKEN = $prevToken
      Remove-Item -Path $askpass -Force -ErrorAction SilentlyContinue
    }
  } finally { Pop-Location }
}

# --- 5. Estado del runtime ---
$url = "https://$($Space.Replace('/', '-'))" + '.hf.space'
Write-Host "Space: https://huggingface.co/spaces/$Space"
Write-Host "Runtime: $url/health"
for ($i = 1; $i -le 20; $i++) {
  try {
    $rt = Invoke-RestMethod -Uri "https://huggingface.co/api/spaces/$Space/runtime" -Headers @{ Authorization = "Bearer $HfToken" }
    Write-Host "  [$i] stage=$($rt.stage)"
    if ($rt.stage -in @('RUNNING', 'BUILD_ERROR', 'CONFIG_ERROR', 'RUNTIME_ERROR', 'STOPPED')) { break }
  } catch { Write-Host "  [$i] runtime aún no disponible" }
  Start-Sleep -Seconds 15
}
