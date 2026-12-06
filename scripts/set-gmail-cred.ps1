#!/usr/bin/env pwsh
# Script: set-gmail-cred.ps1
# Descripción: Guarda la contraseña de aplicación de Gmail en Windows Credential Manager
#              para los scripts locales (scripts/gmail.mjs).
# Nota: El bot principal de Centinela lee GMAIL_USER y GMAIL_APP_PASSWORD desde .env.
#       Este script almacena la credencial local "CentinelaGmail" en Windows Credential Manager.
# Uso: .\scripts\set-gmail-cred.ps1

$ErrorActionPreference = 'Stop'

function ConvertFrom-SecureStringPlain {
    param(
        [Parameter(Mandatory = $true)]
        [System.Security.SecureString]$SecureValue
    )

    $bstr = [IntPtr]::Zero
    try {
        $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecureValue)
        return [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    } finally {
        if ($bstr -ne [IntPtr]::Zero) {
            [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
        }
    }
}

Write-Host "=== Configuración de credenciales Gmail locales para Centinela ===" -ForegroundColor Cyan
Write-Host "Nota: El bot principal usa .env (GMAIL_USER / GMAIL_APP_PASSWORD)." -ForegroundColor DarkCyan
Write-Host "Este script guarda la credencial local 'CentinelaGmail' en Windows Credential Manager." -ForegroundColor DarkCyan
Write-Host ""

# Pedir dirección de correo
$credentialUser = Read-Host -Prompt "Introduce tu dirección de Gmail (ej: usuario@gmail.com)" -AsSecureString
$user = (ConvertFrom-SecureStringPlain -SecureValue $credentialUser).Trim()

if ([string]::IsNullOrWhiteSpace($user)) {
    Write-Host "Error: La dirección de Gmail no puede estar vacía." -ForegroundColor Red
    exit 1
}

# Pedir contraseña de aplicación (16 caracteres)
Write-Host "Introduce tu contraseña de aplicación de Gmail (16 caracteres)."
Write-Host "Genérala en: https://myaccount.google.com/apppasswords (requiere 2FA activo)"
$credentialPass = Read-Host -Prompt "Contraseña de aplicación" -AsSecureString
$passRaw = ConvertFrom-SecureStringPlain -SecureValue $credentialPass
$pass = ($passRaw -replace '\s+', '')

# Validar longitud de contraseña (16 caracteres sin espacios)
if ($pass.Length -ne 16) {
    Write-Host "Error: La contraseña de aplicación debe tener exactamente 16 caracteres (sin contar espacios)." -ForegroundColor Red
    exit 1
}

Add-Type -TypeDefinition @"
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class CentinelaWinCredWriter {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct CREDENTIAL {
        public uint Flags;
        public uint Type;
        public string TargetName;
        public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }

    [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredWrite(ref CREDENTIAL userCredential, uint flags);

    [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredDelete(string target, uint type, uint flags);

    public static void SaveGeneric(string target, string userName, string secret) {
        // Eliminar credencial anterior si existe (CRED_TYPE_GENERIC = 1)
        CredDelete(target, 1, 0);

        byte[] secretBytes = Encoding.Unicode.GetBytes(secret);
        IntPtr blobPtr = Marshal.AllocCoTaskMem(secretBytes.Length);
        try {
            Marshal.Copy(secretBytes, 0, blobPtr, secretBytes.Length);
            CREDENTIAL cred = new CREDENTIAL {
                Flags = 0,
                Type = 1, // CRED_TYPE_GENERIC
                TargetName = target,
                Comment = "Credencial Gmail local para scripts de Centinela",
                CredentialBlobSize = (uint)secretBytes.Length,
                CredentialBlob = blobPtr,
                Persist = 2, // CRED_PERSIST_LOCAL_MACHINE
                AttributeCount = 0,
                Attributes = IntPtr.Zero,
                TargetAlias = null,
                UserName = userName
            };
            if (!CredWrite(ref cred, 0)) {
                throw new Win32Exception(Marshal.GetLastWin32Error());
            }
        } finally {
            Array.Clear(secretBytes, 0, secretBytes.Length);
            byte[] zeros = new byte[secretBytes.Length];
            Marshal.Copy(zeros, 0, blobPtr, zeros.Length);
            Marshal.FreeCoTaskMem(blobPtr);
        }
    }
}
"@

try {
    [CentinelaWinCredWriter]::SaveGeneric("CentinelaGmail", $user, $pass)

    Write-Host "Credencial guardada exitosamente en Windows Credential Manager." -ForegroundColor Green
    Write-Host "Credencial objetivo: CentinelaGmail" -ForegroundColor Green
    Write-Host "Nunca subas contraseñas ni secretos al repositorio." -ForegroundColor Yellow

    $listResult = cmdkey /list:CentinelaGmail 2>$null | Select-String "CentinelaGmail"
    if ($listResult) {
        Write-Host "Verificación: La credencial aparece registrada en el almacén local." -ForegroundColor Cyan
    }
} catch {
    Write-Host "Error guardando la credencial: $_" -ForegroundColor Red
    Write-Host "Como alternativa para sesiones puntuales, configura variables de entorno o .env:"
    Write-Host "  GMAIL_USER=tu@gmail.com"
    Write-Host "  GMAIL_APP_PASSWORD=tu_contrasena_de_16_caracteres"
    exit 1
}
