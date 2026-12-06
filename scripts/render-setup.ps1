# Crea el servicio de Centinela en Render y carga los secretos desde .env
#
# Uso:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\render-setup.ps1 -RenderApiKey "rnd_xxx"
#
# Requisitos:
#   1) Clave de API en https://dashboard.render.com/u/settings#api-keys (permiso de cuenta).
#   2) El repositorio debe estar conectado a Render (GitHub App). Si no lo está, el
#      script lo detecta y te indica cómo hacerlo; es un clic en el panel.
#
# Qué hace:
#   - Localiza tu ownerId en Render
#   - Crea el web service Docker (plan free, región oregon, healthcheck /health)
#   - Sube las variables de .env como variables de entorno del servicio
#   - Lanza el primer despliegue

param(
  [Parameter(Mandatory = $true)][string]$RenderApiKey,
  [string]$ServiceName = 'centinela-asistente',
  [string]$Branch = 'main',
  [string]$Region = 'oregon',
  [string]$EnvFile = '',
  [switch]$IncludeGmail,
  [switch]$SkipDeploy
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$repoRoot = Split-Path -Parent $PSScriptRoot
if (-not $EnvFile) { $EnvFile = Join-Path $repoRoot '.env' }

$api = 'https://api.render.com/v1'
$headers = @{
  Authorization  = "Bearer $RenderApiKey"
  Accept         = 'application/json'
  'Content-Type' = 'application/json'
}

function Invoke-Render($method, $path, $body) {
  $params = @{ Uri = "$api$path"; Method = $method; Headers = $headers; TimeoutSec = 60 }
  if ($null -ne $body) { $params.Body = ($body | ConvertTo-Json -Depth 10) }
  Invoke-RestMethod @params
}

# --- 1. Repositorio remoto ---
Push-Location $repoRoot
try { $remote = git remote get-url origin } finally { Pop-Location }
if ($remote -notmatch 'github\.com[:/](?<owner>[^/]+)/(?<repo>[^/.]+)') { throw "No pude deducir el repositorio de GitHub desde: $remote" }
$ghOwner = $Matches['owner']; $ghRepo = $Matches['repo']
Write-Host "Repositorio: $ghOwner/$ghRepo"

# --- 2. Owner ---
$owners = Invoke-Render 'GET' '/owners' $null
$owner = $owners | ForEach-Object { $_.owner } | Where-Object { $_.type -eq 'user' } | Select-Object -First 1
if (-not $owner) { $owner = ($owners | ForEach-Object { $_.owner } | Select-Object -First 1) }
if (-not $owner) { throw 'No se encontró ningún owner en la cuenta de Render.' }
Write-Host "Owner: $($owner.name) ($($owner.id))"

# --- 3. ¿Existe ya el servicio? ---
$existing = $null
try {
  $services = Invoke-Render 'GET' "/services?name=$ServiceName&limit=20" $null
  $existing = $services | ForEach-Object { $_.service } | Where-Object { $_.name -eq $ServiceName } | Select-Object -First 1
} catch { }

if ($existing) {
  Write-Host "El servicio ya existe: $($existing.id)"
  $serviceId = $existing.id
} else {
  $payload = @{
    type      = 'web_service'
    name      = $ServiceName
    ownerId   = $owner.id
    repo      = "https://github.com/$ghOwner/$ghRepo"
    branch    = $Branch
    autoDeploy = 'yes'
    serviceDetails = @{
      env               = 'docker'
      plan              = 'free'
      region            = $Region
      healthCheckPath   = '/health'
      envSpecificDetails = @{ dockerfilePath = './Dockerfile' }
    }
  }
  try {
    $created = Invoke-Render 'POST' '/services' $payload
    $serviceId = $created.service.id
    Write-Host "Servicio creado: $serviceId"
  } catch {
    $msg = $_.Exception.Message
    throw @"
Render rechazó la creación del servicio: $msg

Causa habitual: el repositorio no está conectado a Render. Abre
https://dashboard.render.com/select-repo?type=web , autoriza la GitHub App para
$ghOwner/$ghRepo y vuelve a ejecutar este script.
"@
  }
}

# --- 4. Verificación del plan: nunca de pago ---
$svc = Invoke-Render 'GET' "/services/$serviceId" $null
$plan = $svc.serviceDetails.plan
Write-Host "Plan actual: $plan"
if ($plan -ne 'free') {
  Write-Warning "El servicio NO está en el plan free (plan=$plan). No se subirán secretos ni se desplegará."
  Write-Warning 'Cámbialo a Free en el panel de Render antes de continuar para evitar cargos.'
  exit 1
}
if ($svc.serviceDetails.numInstances -and $svc.serviceDetails.numInstances -gt 1) {
  Write-Warning "El servicio tiene $($svc.serviceDetails.numInstances) instancias; el plan free solo permite una."
}
$dias = [DateTime]::DaysInMonth((Get-Date).Year, (Get-Date).Month)
$horas = $dias * 24
$margen = 750 - $horas
Write-Host ("Presupuesto: {0} h de 750 h del plan free este mes ({1} días). Margen: {2} h." -f $horas, $dias, $margen)
if ($margen -lt 12) { Write-Warning 'Margen muy ajustado: no crees otro servicio free ni dejes procesos duplicados.' }

# --- 5. Variables de entorno desde .env (conservando las existentes en Render; Gmail opcional con -IncludeGmail y n8n solo si URL es pública) ---
$allow = @(
  'TELEGRAM_BOT_TOKEN', 'ALLOWED_TELEGRAM_USER_ID', 'OPENROUTER_API_KEY', 'DEFAULT_MODEL',
  'GEMINI_API_KEY', 'GEMINI_MODEL', 'GROQ_API_KEY', 'GROQ_MODEL', 'ELEVENLABS_API_KEY', 'ELEVENLABS_VOICE_ID',
  'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_KEY', 'GITHUB_PERSONAL_ACCESS_TOKEN',
  'SUPABASE_MCP_TOKEN', 'RENDER_EXTERNAL_URL'
)
if ($IncludeGmail) {
  $allow += @('GMAIL_USER', 'GMAIL_APP_PASSWORD')
}
$merged = @{}
try {
  $currentVars = Invoke-Render 'GET' "/services/$serviceId/env-vars" $null
  foreach ($item in $currentVars) {
    $ev = if ($null -ne $item.envVar) { $item.envVar } else { $item }
    if ($ev.key) {
      $merged[$ev.key] = [string]$ev.value
    }
  }
} catch {
  Write-Warning "No se pudieron consultar las variables actuales en Render: $($_.Exception.Message)"
}

$envParsed = @{}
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
    if ($v) { $envParsed[$k] = $v }
    if ($allow -contains $k -and $v) { $merged[$k] = $v }
  }
}
if ($envParsed.ContainsKey('N8N_MCP_URL') -or $envParsed.ContainsKey('N8N_BASE_URL')) {
  $localPattern = '^https?://(?:127\.0\.0\.1|localhost|0\.0\.0\.0|host\.docker\.internal)(?::\d+)?(?:/|$)'
  $n8nMcpUrl = $envParsed['N8N_MCP_URL']
  $n8nBaseUrl = $envParsed['N8N_BASE_URL']
  if (($n8nMcpUrl -and $n8nMcpUrl -match $localPattern) -or ($n8nBaseUrl -and $n8nBaseUrl -match $localPattern)) {
    Write-Warning 'URL local de n8n detectada en .env (127.0.0.1/localhost); se omite para Render. Usa una URL HTTPS pública si despliegas n8n en la nube.'
  } else {
    if ($n8nMcpUrl) { $merged['N8N_MCP_URL'] = $n8nMcpUrl }
    if ($n8nBaseUrl) { $merged['N8N_BASE_URL'] = $n8nBaseUrl }
    if ($envParsed.ContainsKey('N8N_MCP_TOKEN')) { $merged['N8N_MCP_TOKEN'] = $envParsed['N8N_MCP_TOKEN'] }
    if ($envParsed.ContainsKey('N8N_API_KEY')) { $merged['N8N_API_KEY'] = $envParsed['N8N_API_KEY'] }
    if ($envParsed.ContainsKey('N8N_WEBHOOK_SECRET')) { $merged['N8N_WEBHOOK_SECRET'] = $envParsed['N8N_WEBHOOK_SECRET'] }
  }
}
$merged['NODE_ENV'] = 'production'
$merged['DATABASE_PROVIDER'] = 'supabase'

$vars = @()
foreach ($k in ($merged.Keys | Sort-Object)) {
  $vars += @{ key = $k; value = $merged[$k] }
}
if ($vars.Count -eq 0) { Write-Warning 'No se encontraron variables en .env; revisa la ruta.' }
else {
  $null = Invoke-Render 'PUT' "/services/$serviceId/env-vars" $vars
  Write-Host ("Variables cargadas: " + (($vars | ForEach-Object { $_.key }) -join ', '))
}

# --- 6. Despliegue ---
if (-not $SkipDeploy) {
  try {
    $null = Invoke-Render 'POST' "/services/$serviceId/deploys" @{ clearCache = 'do_not_clear' }
    Write-Host 'Despliegue lanzado.'
  } catch { Write-Warning "No se pudo lanzar el despliegue: $($_.Exception.Message)" }
}

$url = "https://$ServiceName.onrender.com"
Write-Host ''
Write-Host "Servicio: $url"
Write-Host "Salud:    $url/health"
Write-Host ''
Write-Host 'Siguiente paso: crea el secreto RENDER_URL en GitHub con esa URL para el latido.'
