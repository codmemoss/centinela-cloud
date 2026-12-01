#!/usr/bin/env pwsh
# Script: set-gmail-cred.ps1
# Descripción: Guarda la contraseña de aplicación de Gmail en Windows Credential Manager.
# Nunca se guarda en .env ni en el repo.
# Uso: .\set-gmail-cred.ps1
# El script pedirá la dirección de Gmail y la contraseña de aplicación (de 16 caracteres).
# La contraseña se encripta con Windows Credential Manager y solo es readable por este agente.

# Estrictamente: NO passar credenciales por chat. Este script es la única vía.

Write-Host "=== Configuración de credenciales Gmail para Centinela ===" -ForegroundColor Cyan
Write-Host ""

# Pedir dirección de correo
$credentialUser = Read-Host -AsSecureString "Introduce tu dirección de Gmail (ej: usuario@gmail.com)"
# Convertir a string normal (solo por esta operación, no guardamos plano)
$userBuilder = [System.Text.StringBuilder]::new()
[System.Runtime.InteropServices.Marshal]::Copy(
    [System.Runtime.InteropServices.ComTypes]::StringToBSTR($credentialUser),
    $userBuilder,
    0,
    $credentialUser.Length
)
$user = $userBuilder.ToString()

# Pedir contraseña de aplicación (de 16 caracteres)
Write-Host "Introduce tu contraseña de aplicación de Gmail (de 16 caracteres)."
Write-Host "Generala en: https://myaccount.google.com/apppasswords (requiere 2FA activo)"
$credentialPass = Read-Host -AsSecureString "Contraseña de aplicación" -AsSecureString

$passBuilder = [System.Text.StringBuilder]::new()
[System.Runtime.InteropServices.Marshal]::Copy(
    [System.Runtime.InteropServices.ComTypes]::StringToBSTR($credentialPass),
    $passBuilder,
    0,
    $credentialPass.Length
)
$pass = $passBuilder.ToString()

# Validar longitud de contraseña
if ($pass.Length -ne 16) {
    Write-Host "Error: La contraseña de aplicación debe tener exactamente 16 caracteres." -ForegroundColor Red
    exit 1
}

# Guardar en Windows Credential Manager
try {
    # Eliminar cualquier credencial antigua con ese nombre
    Remove-Credential -Target "CentinelaGmail" -ErrorAction SilentlyContinue
    
    # Crear nueva credencial
    # Usamos el comando cmdkey que almacena de forma segura
    $cmdResult = cmdkey /generic:CentinelaGmail /user:$user /pass:$pass
    
    Write-Host "Credencial guardada exitosamente en Windows Credential Manager." -ForegroundColor Green
    Write-Host "La credencial objetivo es: CentinelaGmail" -ForegroundColor Green
    Write-Host "Nunca cometas esta contraseña ni la guardes en .env del repositorio." -ForegroundColor Yellow
    
    # Verificar que se guardó
    $listResult = cmdkey /list | Select-String "CentinelaGmail"
    if ($listResult) {
        Write-Host "Verificación: La credencial aparece en el listado." -ForegroundColor Cyan
        $listResult | Write-Host
    }
    
} catch {
    Write-Host "Error guardando credencial: $_" -ForegroundColor Red
    Write-Host "Intenta ejecutar con privilegios adecuados o configura las variables de entorno:"
    Write-Host "  set GMAIL_USER=tu@gmail.com"
    Write-Host "  set GMAIL_APP_PASSWORD=tua_senha_de_16_caracteres"
    exit 1
}