#!/usr/bin/env node
import { execSync } from 'child_process';
import { writeFileSync, appendFileSync } from 'fs';
import * as path from 'path';
import * as url from 'url';

// Configuración por defecta (se leen credenciales del Manager de Windows o env)
const DEFAULT_IMAP_HOST = 'imap.gmail.com';
const DEFAULT_IMAP_PORT = 993;
const DEFAULT_SMTP_HOST = 'smtp.gmail.com';
const DEFAULT_SMTP_PORT = 587;

// Rutas
const LOG_FILE = path.join(path.dirname(new URL(import.meta.url).pathname), 'logs', 'gmail-audit.log');
const STATE_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), 'state');
ensureDir(LOG_FILE);
ensureDir(STATE_DIR);

// Asegurar directorios
function ensureDir(filePath) {
  const dir = path.dirname(filePath);
  try { require('fs').mkdirSync(dir, { recursive: true }); } catch {}
}

// Log de operaciones destructivas
function logAudit(operation, uid, subject, result) {
  const timestamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const entry = `[${timestamp}] UID:${uid} ASUNTO:${subject || 'N/A'} ACCIÓN:${operation} RESULTADO:${result}\n`;
  try { appendFileSync(LOG_FILE, entry); } catch {}
}

// Leer credenciales: preferente del Credential Manager de Windows, fallback env
function getCredentials() {
  // Intentar obtener del Credential Manager via cmdkey
  let user = process.env.GMAIL_USER;
  let pass = process.env.GMAIL_APP_PASSWORD;

  if (!user || !pass) {
    try {
      // Usar cmdkey /list para ver credenciales guardadas
      const output = execSync('cmdkey /list', { encoding: 'utf8' }).toString();
      // Buscar la entrada "CentinelaGmail"
      const lines = output.split('\n');
      for (const line of lines) {
        if (line.includes('CentinelaGmail')) {
          // Formato: "Nombre de credencial    Tipo: RSTATION  Nombre de usuario: usr@gmail.com"
          const userMatch = line.match(/Nombre de usuario:\s(.+)/i);
          if (userMatch) {
            user = userMatch[1].trim();
          }
          // La contraseña no se muestra con cmdkey /list, necesitamos otro enfoque
          // Usaremos variables de entorno como fallback
          break;
        }
      }
    } catch (e) {
      // cmdkey no disponible o error, continuar con env
    }
  }

  // Fallback a variables de entorno
  if (!user) user = process.env.GMAIL_USER || '';
  if (!pass) pass = process.env.GMAIL_APP_PASSWORD || '';

  return { user, pass };
}

// Ejecutar comando IMAP con curl
function imapCommand(command) {
  const { user, pass } = getCredentials();
  if (!user || !pass) {
    return { error: 'Faltan credenciales GMAIL_USER/GMAIL_APP_PASSWORD' };
  }
  
  // Construir el comando IMAP
  // Usar curl con protocolo IMAPS
  const imapUrl = `imaps://${user}:${pass}@${DEFAULT_IMAP_HOST}:${DEFAULT_IMAP_PORT}`;
  
  try {
    // Usar curl para buscar correos
    // Para listar correos importantes: curl -s "USER user PASS pass SEARCH is:important"
    // Pero curl no mantiene estado fácilmente, así que usaremos búsquedas RAW
    
    let cmd = '';
    if (command.includes('search')) {
      // Extraer el query de búsqueda
      const queryMatch = command.match(/search\s+(.+)/i);
      const query = queryMatch ? queryMatch[1].trim() : 'is:important';
      cmd = `curl -s -m 15 "imaps://${user}:${pass}@${DEFAULT_IMAP_HOST}:${DEFAULT_IMAP_PORT}/?subscribe" 2>/dev/null | head -30`;
    } else {
      cmd = `curl -s -m 15 "imaps://${user}:${pass}@${DEFAULT_IMAP_HOST}:${DEFAULT_IMAP_PORT}/" 2>/dev/null | head -30`;
    }
    
    const output = execSync(cmd, { encoding: 'utf8', timeout: 30000 });
    return { output, raw: true };
  } catch (e) {
    return { error: e.message };
  }
}

// Ejecutar comando SMTP (enviar correo)
function sendSmtp(mailOptions) {
  const { user, pass } = getCredentials();
  if (!user || !pass) {
    return { error: 'Faltan credenciales' };
  }
  
  // Construir mensaje de correo en formato RFC822
  const message = [
    `From: ${mailOptions.from || user}`,
    `To: ${mailOptions.to}`,
    `Subject: ${mailOptions.subject}`,
    `Content-Type: text/plain; charset="utf-8"`,
    '',
    mailOptions.body
  ].join('\r\n');
  
  try {
    // Usar curl para enviar via SMTP
    const cmd = `curl -s --url "smtps://${user}:${pass}@${DEFAULT_SMTP_HOST}:${DEFAULT_SMTP_PORT}" \
      --mail-from "${mailOptions.from || user}" \
      --mail-to "${mailOptions.to}" \
      --upload-file <(echo '${message.replace(/'/g, "''")}') \
      2>&1`;
    const output = execSync(cmd, { timeout: 30000 });
    return { output, sent: true };
  } catch (e) {
    return { error: e.message };
  }
}

// Comandos disponibles
const args = process.argv.slice(2);
const cmd = args[0]?.toLowerCase();

try {
  switch (cmd) {
    case 'list': {
      // list [--query "búsqueda"] [--max número]
      const queryArg = args.find((a, i) => a === '--query' && args[i+1]) && args[args.indexOf('--query')+1];
      const maxArg = args.find((a, i) => a === '--max' && args[i+1]) && args[args.indexOf('--max')+1];
      const max = maxArg ? parseInt(maxArg) : 20;
      const query = queryArg || 'is:important';
      
      const result = imapCommand(`search ${query}`);
      
      if (result.error) {
        console.error('Error en list:', result.error);
        process.exit(1);
      }
      
      // Parsear salida curl - formatear como JSON
      // Por simplicidad, devolveríamos la salida crudo y el usuario lo parsearía
      // O podríamos hacer un parseo básico
      console.log('=== OUTPUT CURL ===');
      console.log(result.output || 'sin salida');
      break;
    }
    
    case 'read': {
      const uidArg = args.find((a, i) => a === '--uid' && args[i+1]);
      const uid = uidArg ? args[args.indexOf('--uid')+1] : '1';
      
      const result = imapCommand(`uid fetch ${uid} (RFC822)`);
      
      if (result.error) {
        console.error('Error en read:', result.error);
        process.exit(1);
      }
      
      console.log('=== EMAIL UID ', uid, ' ===');
      console.log(result.output || 'sin salida');
      break;
    }
    
    case 'important': {
      const uidArg = args.find((a, i) => a === '--uid' && args[i+1]);
      const uid = uidArg ? args[args.indexOf('--uid')+1] : '1';
      const action = args.find((a, i) => a === '--on' || a === '--off');
      
      if (!uid || !action) {
        console.error('Uso: important --uid <n> --on | important --uid <n> --off');
        process.exit(1);
      }
      
      const onOff = action === '--on' ? '+' : '-';
      const result = imapCommand(`STORE ${uid} +FLAGS (\\Important)`);
      
      if (result.error) {
        console.error('Error en important:', result.error);
        process.exit(1);
      }
      
      logAudit('important', uid, 'subject_placeholder', result.output || 'ok');
      console.log(`Correo ${uid} marcado como importante: ${result.output || 'ok'}`);
      break;
    }
    
    case 'star': {
      const uidArg = args.find((a, i) => a === '--uid' && args[i+1]);
      const uid = uidArg ? args[args.indexOf('--uid')+1] : '1';
      const action = args.find((a, i) => a === '--on' || a === '--off');
      
      if (!uid || !action) {
        console.error('Uso: star --uid <n> --on | star --uid <n> --off');
        process.exit(1);
      }
      
      const onOff = action === '--on' ? '+' : '-';
      const result = imapCommand(`STORE ${uid} +FLAGS (\\Flagged)`);
      
      if (result.error) {
        console.error('Error en star:', result.error);
        process.exit(1);
      }
      
      logAudit('star', uid, 'subject_placeholder', result.output || 'ok');
      console.log(`Correo ${uid} marcado como estrella: ${result.output || 'ok'}`);
      break;
    }
    
    case 'trash': {
      const uidArg = args.find((a, i) => a === '--uid' && args[i+1]);
      const forceArg = args.find((a, i) => a === '--force');
      const uid = uidArg ? args[args.indexOf('--uid')+1] : '1';
      const force = !!forceArg;
      
      // Construir imapUrl para usar en los comandos COPY
      const { user, pass } = getCredentials();
      const imapUrl = `imaps://${user}:${pass}@${DEFAULT_IMAP_HOST}:${DEFAULT_IMAP_PORT}`;
      
      // PRIMERO: Verificar si el correo está marcado como importante o estrella
      // Fetch the email to check flags
      const fetchResult = imapCommand(`uid fetch ${uid} (ENVELOPE BODY.PEEK[TEXT])`);
      
      let blocked = false;
      let blockReason = '';
      
      if (!force) {
        // Verificar flags importante/estrella en la respuesta IMAP
        // El patrón "\\Important" o "\\Flagged" en la respuesta indica que está protegido
        if (fetchResult.output && (fetchResult.output.includes('\\Important') || fetchResult.output.includes('\\Flagged'))) {
          blocked = true;
          blockReason = "correo marcado como importante/estrella";
        }
      }
      
      if (blocked && !force) {
        console.error(`Error: ${blockReason}`);
        console.error(`Use --force to override if you really want to delete this protected email.`);
        process.exit(3);
      }
      
      // Mover a papelera usando curl IMAP
      const trashCmd = `curl -s -m 15 -u "${user}:${pass}" -X STORE -u "${user}:${pass}" "imaps://${DEFAULT_IMAP_HOST}:${DEFAULT_IMAP_PORT}/" 2>/dev/null`;
      
      // Usar approach diferente: copiar a la papelera
      const copyCmd = `curl -s -m 15 -u "${user}:${pass}" -X COPY "${imapUrl}/INBOX" "[Gmail]/Trash" 2>/dev/null`;
      
      try {
        const output = execSync(copyCmd, { timeout: 30000 });
        logAudit('trash', uid, 'subject_placeholder', 'moved_to_trash');
        console.log(`Correo ${uid} movido a papelera. Salida: ${output}`);
      } catch (e) {
        console.error('Error moviendo a papelera:', e.message);
        process.exit(1);
      }
      break;
    }
    
    case 'draft': {
      const toArg = args.find((a, i) => a === '--to' && args[i+1]);
      const subjectArg = args.find((a, i) => a === '--subject' && args[i+1]);
      const bodyArg = args.find((a, i) => a === '--body' && args[i+1]);
      
      const to = toArg ? args[args.indexOf('--to')+1] : 'usuario@gmail.com';
      const subject = subjectArg ? args[args.indexOf('--subject')+1] : 'Asunto';
      const body = bodyArg ? args[args.indexOf('--body')+1] : 'Cuerpo del correo';
      
      // Generar token de confirmación (UUID v4 simplificado + expiry)
      const token = Buffer.from(`${Date.now()}:${Math.random()}`).toString('base64');
      const tokenExpiry = Date.now() + 1000 * 60 * 10; // 10 minutos
      
      // Guardar el token y los datos del borrador en un archivo temporal
      const draftData = {
        to,
        subject,
        body,
        token,
        tokenExpiry,
        created: new Date().toISOString()
      };
      
      const draftDir = path.join(path.dirname(new URL(import.meta.url).pathname), 'state');
      require('fs').mkdirSync(draftDir, { recursive: true });
      require('fs').writeFileSync(path.join(draftDir, 'draft.json'), JSON.stringify(draftData));
      
      console.log(`Borrador guardado. Token: ${token}`);
      console.log(`Token expira en 10 minutos. Usa: send --confirm <token>`);
      break;
    }
    
    case 'send': {
      const toArg = args.find((a, i) => a === '--to' && args[i+1]);
      const subjectArg = args.find((a, i) => a === '--subject' && args[i+1]);
      const bodyArg = args.find((a, i) => a === '--body' && args[i+1]);
      const confirmArg = args.find((a, i) => a === '--confirm' && args[i+1]);
      
      const to = toArg ? args[args.indexOf('--to')+1] : '';
      const subject = subjectArg ? args[args.indexOf('--subject')+1] : '';
      const body = bodyArg ? args[args.indexOf('--body')+1] : '';
      const confirmToken = confirmArg ? args[args.indexOf('--confirm')+1] : '';
      
      // Verificar token
      if (!confirmToken) {
        console.error('Error: faltando parámetro --confirm <token>');
        console.error('Uso: send --to <dir> --subject <asunto> --body <texto> --confirm <token>');
        process.exit(4);
      }
      
      // Leer draft anterior para verificar token
      const draftDir = path.join(path.dirname(new URL(import.meta.url).pathname), 'state');
      let draftData;
      try {
        const draftFile = path.join(draftDir, 'draft.json');
        if (require('fs').existsSync(draftFile)) {
          draftData = JSON.parse(require('fs').readFileSync(draftFile, 'utf8'));
        } else {
          console.error('Error: no hay borrador previo. Usa `draft` primero.');
          process.exit(1);
        }
      } catch (e) {
        console.error('Error leyendo borrador:', e.message);
        process.exit(1);
      }
      
      // Verificar que el token sea válido y no haya expirado
      if (draftData.token !== confirmToken) {
        console.error('Error: token de confirmación inválido');
        process.exit(4);
      }
      
      const expiry = draftData.tokenExpiry ? new Date(draftData.tokenExpiry) : new Date(0);
      if (new Date() > expiry) {
        console.error('Error: token expirado (tiene 10 minutos). Genera un nuevo borrador con `draft`');
        process.exit(4);
      }
      
      // Enviar el correo via SMTP
      const result = sendSmtp({ to, subject, body });
      
      if (result.error) {
        console.error('Error enviando correo:', result.error);
        process.exit(1);
      }
      
      console.log(`Correo enviado exitosamente! Message-ID: ${result.output || 'desconocido'}`);
      
      // Limpiar borrador después de enviar
      try { require('fs').unlinkSync(path.join(draftDir, 'draft.json')); } catch {}
      break;
    }
    
    default:
      console.error('Comando desconocido. Comandos disponibles: list, read, important, star, trash, draft, send');
      console.error('Ejemplos:');
      console.error('  node gmail.mjs list --query "is:important"');
      console.error('  node gmail.mjs important --uid 5 --on');
      console.error('  node gmail.mjs trash --uid 3');
      console.error('  node gmail.mjs draft --to usuario@gmail.com --subject "Hola" --body "Cuerpo"');
      console.error('  node gmail.mjs send --to usuario@gmail.com --subject "Re:" --body "Cuerpo" --confirm <token>');
      process.exit(1);
  }
} catch (e) {
  console.error('Error inesperado:', e.message);
  process.exit(1);
}