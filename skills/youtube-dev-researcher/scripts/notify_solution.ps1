<#
.SYNOPSIS
    Notificador local de soluciones verificadas para Windows (sin dependencias).

.DESCRIPTION
    Muestra un globo de notificacion nativo en la bandeja del sistema y registra
    el evento en el log local de respaldo. Invocar SOLO despues de superar la
    puerta Test-Before-Notify (tests PASSED y compilacion SUCCESS).

    Nota: el archivo es ASCII puro a proposito, para que Windows PowerShell 5.1
    lo interprete igual sin depender del BOM. Los acentos y el guion largo se
    construyen por codigo Unicode.

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\notify_solution.ps1 `
        -Author "midudev" -Title "Titulo del video" `
        -Url "https://youtube.com/watch?v=ID" -Summary "Diagnostico y solucion verificada."
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Author,
    [Parameter(Mandatory = $true)][string]$Title,
    [Parameter(Mandatory = $true)][string]$Url,
    [Parameter(Mandatory = $true)][string]$Summary,
    [int]$Seconds = 6
)

$ErrorActionPreference = 'Stop'

$oAcute = [char]0x00F3          # o con acento agudo
$emDash = [char]0x2014          # guion largo
$msgTitle = ("Soluci{0}n encontrada {1} {2}" -f $oAcute, $emDash, $Author)
$msgBody = ("{0}{1}Fuente: {2} ({3})" -f $Summary, [Environment]::NewLine, $Title, $Url)

# Registro de respaldo (se escribe siempre, aunque falle la notificacion)
$logDir = Join-Path $env:USERPROFILE '.agent\logs'
$logPath = Join-Path $logDir 'youtube_research.log'
try {
    if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
    $line = "[{0}] {1}" -f $msgTitle, ($msgBody -replace "`r?`n", ' | ')
    Add-Content -Path $logPath -Value $line -Encoding UTF8
}
catch {
    Write-Warning "No se pudo escribir el log: $($_.Exception.Message)"
}

# Notificacion nativa (globo de bandeja del sistema)
$shown = $false
try {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing

    $notify = New-Object System.Windows.Forms.NotifyIcon
    $notify.Icon = [System.Drawing.SystemIcons]::Information
    $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
    $notify.BalloonTipTitle = $msgTitle
    $notify.BalloonTipText = $msgBody
    $notify.Visible = $true
    $notify.ShowBalloonTip(5000)

    Start-Sleep -Seconds $Seconds
    $notify.Visible = $false
    $notify.Dispose()
    $shown = $true
}
catch {
    Write-Warning "Notificacion nativa no disponible: $($_.Exception.Message)"
}

Write-Output $msgTitle
Write-Output $msgBody
Write-Output "Registro: $logPath"

if (-not $shown) { exit 1 }
exit 0
