#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const LOG_FILE = path.join(__dirname, 'logs', 'gmail-audit.log');
export const STATE_DIR = path.join(__dirname, 'state');
export const DRAFT_FILE = path.join(STATE_DIR, 'draft.json');
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function ensureStorageDirs() {
  mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  mkdirSync(STATE_DIR, { recursive: true });
}

function logAudit(operation, uid, subject, result) {
  ensureStorageDirs();
  const timestamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const safeSubject = String(subject || 'N/A').replace(/[\r\n]+/g, ' ');
  const entry = `[${timestamp}] UID:${uid} ASUNTO:${safeSubject} ACCIÓN:${operation} RESULTADO:${result}\n`;
  try {
    appendFileSync(LOG_FILE, entry, 'utf8');
  } catch {
    // No bloquear la operación si el log falla
  }
}

export function isValidPositiveUid(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0;
}

export function parseCliArgs(argv) {
  const [commandRaw, ...rest] = argv;
  const command = commandRaw ? String(commandRaw).toLowerCase() : '';
  const options = {};

  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = rest[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      options[key] = next;
      i += 1;
    } else {
      options[key] = true;
    }
  }

  return { command, options };
}

export function normalizeCharset(charset) {
  const cleaned = String(charset || 'utf-8').trim().replace(/^["']|["']$/g, '').toLowerCase();
  if (cleaned === 'latin1' || cleaned === 'iso_8859-1' || cleaned === 'iso-8859-1') return 'iso-8859-1';
  if (cleaned === 'cp1252' || cleaned === 'windows-1252') return 'windows-1252';
  if (cleaned === 'utf8' || cleaned === 'utf-8') return 'utf-8';
  return cleaned || 'utf-8';
}

export function decodeBytesWithCharset(bytes, charset = 'utf-8') {
  const norm = normalizeCharset(charset);
  try {
    return new TextDecoder(norm).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

export function decodeQuotedPrintable(input, charset = 'utf-8') {
  const unwrapped = String(input || '').replace(/=\r?\n/g, '');
  const bytes = [];
  for (let i = 0; i < unwrapped.length; i++) {
    if (unwrapped[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(unwrapped.slice(i + 1, i + 3))) {
      bytes.push(Number.parseInt(unwrapped.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      const code = unwrapped.charCodeAt(i);
      if (code < 128) {
        bytes.push(code);
      } else {
        bytes.push(...Buffer.from(unwrapped[i], 'utf8'));
      }
    }
  }
  return decodeBytesWithCharset(Uint8Array.from(bytes), charset);
}

function splitHeaderAndBody(rawPart) {
  const match = rawPart.match(/\r?\n\r?\n/);
  if (!match || match.index === undefined) {
    return { headers: '', body: rawPart };
  }
  return {
    headers: rawPart.slice(0, match.index),
    body: rawPart.slice(match.index + match[0].length),
  };
}

function parseMimeHeaders(headerBlock) {
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, ' ');
  const ctMatch = unfolded.match(/^Content-Type:\s*([^\r\n]+)/im);
  const ctValue = ctMatch ? ctMatch[1] : '';
  const mimeTypeMatch = ctValue.match(/^\s*([^;\s]+)/i);
  const contentType = mimeTypeMatch ? mimeTypeMatch[1].toLowerCase() : 'text/plain';
  const charsetMatch = ctValue.match(/charset\s*=\s*"?([^";\s]+)"?/i);
  const charset = charsetMatch ? charsetMatch[1] : 'utf-8';
  const boundaryMatch = ctValue.match(/boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i);
  const boundary = boundaryMatch ? (boundaryMatch[1] ?? boundaryMatch[2]) : undefined;
  const cteMatch = unfolded.match(/^Content-Transfer-Encoding:\s*([^\r\n;]+)/im);
  const encoding = cteMatch ? cteMatch[1].trim().toLowerCase() : '7bit';
  return { contentType, charset, encoding, boundary };
}

function collectMimeParts(headersText, bodyText, depth = 0) {
  if (depth > 8) return [];
  const meta = parseMimeHeaders(headersText);

  if (meta.contentType.startsWith('multipart/') && meta.boundary) {
    const marker = `--${meta.boundary}`;
    const chunks = bodyText.split(marker);
    const parts = [];
    for (let i = 1; i < chunks.length; i++) {
      const chunk = chunks[i];
      if (chunk.startsWith('--')) break;
      const trimmedChunk = chunk.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
      const { headers, body } = splitHeaderAndBody(trimmedChunk);
      parts.push(...collectMimeParts(headers, body, depth + 1));
    }
    return parts;
  }

  return [
    {
      contentType: meta.contentType,
      charset: meta.charset,
      encoding: meta.encoding,
      body: bodyText,
    },
  ];
}

function decodeMimePartBody(part) {
  if (part.encoding === 'base64') {
    const buf = Buffer.from(part.body.replace(/\s+/g, ''), 'base64');
    return decodeBytesWithCharset(buf, part.charset);
  }
  if (part.encoding === 'quoted-printable') {
    return decodeQuotedPrintable(part.body, part.charset);
  }
  return decodeBytesWithCharset(Buffer.from(part.body, 'latin1'), part.charset);
}

export function extractPlainPreview(rawSource, maxLen = 400) {
  if (!rawSource) return '';
  const text = Buffer.isBuffer(rawSource) ? rawSource.toString('latin1') : String(rawSource);
  const { headers, body } = splitHeaderAndBody(text);
  const parts = collectMimeParts(headers, body);

  const selectedPart =
    parts.find((p) => p.contentType === 'text/plain' && p.body.trim().length > 0) ??
    parts.find((p) => p.contentType === 'text/html' && p.body.trim().length > 0) ??
    parts[0];

  const decoded = selectedPart ? decodeMimePartBody(selectedPart) : '';
  const cleaned = decoded
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return '(Sin texto legible)';
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 3)}...` : cleaned;
}

export function validateDraftMatch(draftData, overrides) {
  if (overrides.to !== undefined && String(overrides.to).trim() !== draftData.to) {
    return 'El parámetro --to no coincide con el borrador guardado.';
  }
  if (overrides.subject !== undefined && String(overrides.subject).trim() !== draftData.subject) {
    return 'El parámetro --subject no coincide con el borrador guardado.';
  }
  if (overrides.body !== undefined && String(overrides.body).trim() !== draftData.body) {
    return 'El parámetro --body no coincide con el borrador guardado.';
  }
  return null;
}

function readWindowsCredential(targetName = 'CentinelaGmail') {
  if (process.platform !== 'win32') return null;

  const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class CentinelaWinCred {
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

    [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredRead(string target, uint type, uint reservedFlag, out IntPtr credentialPtr);

    [DllImport("advapi32.dll", EntryPoint = "CredFree", SetLastError = true)]
    private static extern void CredFree(IntPtr cred);

    public static string[] ReadGeneric(string target) {
        IntPtr credPtr;
        if (!CredRead(target, 1, 0, out credPtr)) return null;
        try {
            CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(credPtr, typeof(CREDENTIAL));
            string pass = cred.CredentialBlob != IntPtr.Zero && cred.CredentialBlobSize > 0
                ? Marshal.PtrToStringUni(cred.CredentialBlob, (int)(cred.CredentialBlobSize / 2))
                : "";
            return new string[] { cred.UserName ?? "", pass ?? "" };
        } finally {
            CredFree(credPtr);
        }
    }
}
"@
$res = [CentinelaWinCred]::ReadGeneric('${targetName.replace(/'/g, "''")}')
if ($null -eq $res) {
    '{}'
} else {
    @{ user = $res[0]; pass = $res[1] } | ConvertTo-Json -Compress
}
`;

  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
  try {
    const stdout = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { encoding: 'utf8', timeout: 15_000 },
    ).trim();
    if (!stdout) return null;
    const parsed = JSON.parse(stdout);
    if (parsed && typeof parsed === 'object') {
      return {
        user: String(parsed.user || '').trim(),
        pass: String(parsed.pass || '').replace(/\s+/g, '').trim(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function getCredentials() {
  let user = (process.env.GMAIL_USER || '').trim();
  let pass = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '').trim();

  if ((!user || !pass) && process.platform === 'win32') {
    const winCred = readWindowsCredential('CentinelaGmail');
    if (winCred) {
      if (!user) user = winCred.user;
      if (!pass) pass = winCred.pass;
    }
  }

  if (!user || !pass) {
    throw new Error(
      'Faltan credenciales Gmail. Define GMAIL_USER y GMAIL_APP_PASSWORD o ejecuta scripts/set-gmail-cred.ps1 en Windows.',
    );
  }
  return { user, pass };
}

async function withImapClient(fn) {
  const { user, pass } = getCredentials();
  const client = new ImapFlow({
    host: 'imap.gmail.com',
    port: 993,
    secure: true,
    auth: { user, pass },
    logger: false,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => {});
  }
}

function isSelectableMailbox(mailbox) {
  return !(mailbox.flags && mailbox.flags.has('\\Noselect'));
}

function normalizeFolderKey(folder) {
  return String(folder || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

function findMailboxByAlias(mailboxes, normalized) {
  const selectable = mailboxes.filter(isSelectableMailbox);
  const aliasMatchers = [
    { keys: ['inbox', 'recibidos', 'bandeja', 'bandeja de entrada'], specialUse: '\\Inbox', pattern: /^inbox$/i },
    { keys: ['spam', 'junk', 'correo no deseado', 'no deseado'], specialUse: '\\Junk', pattern: /spam|junk|no deseado/i },
    { keys: ['trash', 'papelera', 'eliminados', 'basura'], specialUse: '\\Trash', pattern: /papelera|trash/i },
    { keys: ['sent', 'enviados'], specialUse: '\\Sent', pattern: /enviados|sent/i },
    { keys: ['drafts', 'borradores'], specialUse: '\\Drafts', pattern: /borradores|drafts/i },
    { keys: ['starred', 'destacados', 'estrella', 'con estrella'], specialUse: '\\Flagged', pattern: /destacados|starred/i },
    { keys: ['important', 'importantes'], specialUse: '\\Important', pattern: /importantes|important/i },
    { keys: ['todos', 'all mail', 'all_mail', 'archivo'], specialUse: '\\All', pattern: /todos|all mail/i },
  ];

  for (const matcher of aliasMatchers) {
    if (matcher.keys.includes(normalized)) {
      if (matcher.specialUse === '\\Inbox') {
        return selectable.find((m) => /^inbox$/i.test(m.path)) ?? selectable.find((m) => m.specialUse === '\\Inbox');
      }
      return (
        selectable.find((m) => m.specialUse === matcher.specialUse) ??
        selectable.find((m) => matcher.pattern.test(m.path) || matcher.pattern.test(m.name))
      );
    }
  }

  return (
    selectable.find((m) => normalizeFolderKey(m.path) === normalized) ??
    selectable.find((m) => normalizeFolderKey(m.name) === normalized) ??
    selectable.find((m) => normalizeFolderKey(m.path.replace(/^\[gmail\]\//i, '')) === normalized)
  );
}

async function resolveTargetMailboxes(client, folderArg) {
  const mailboxes = await client.list();
  const selectable = mailboxes.filter(isSelectableMailbox);
  const trashPath = findMailboxByAlias(selectable, 'trash')?.path || '[Gmail]/Papelera';
  const normalized = normalizeFolderKey(folderArg);

  if (!normalized || normalized === 'inbox' || normalized === 'recibidos' || normalized === 'bandeja' || normalized === 'bandeja de entrada') {
    return { paths: ['INBOX'], isAllFolders: false, trashPath };
  }

  if (normalized === 'all' || normalized === 'todas' || normalized === 'todas las carpetas' || normalized === 'everywhere') {
    const allMail = findMailboxByAlias(selectable, 'todos')?.path;
    const spam = findMailboxByAlias(selectable, 'spam')?.path;
    const sent = findMailboxByAlias(selectable, 'sent')?.path;
    const drafts = findMailboxByAlias(selectable, 'drafts')?.path;
    const candidates = allMail ? [allMail, spam, trashPath] : ['INBOX', sent, drafts, spam, trashPath];
    return { paths: Array.from(new Set(candidates.filter(Boolean))), isAllFolders: true, trashPath };
  }

  const matched = findMailboxByAlias(selectable, normalized);
  if (!matched) {
    const available = selectable.map((m) => m.path).join(', ');
    throw new Error(`No se encontró la carpeta "${folderArg}". Disponibles: ${available}`);
  }
  return { paths: [matched.path], isAllFolders: false, trashPath };
}

function buildSearchCriteria(query) {
  const q = String(query || '').trim();
  if (!q) return { all: true };
  if (/^(?:is|in|has|label|from|to|subject):/i.test(q)) {
    return { gmailraw: q };
  }
  return { or: [{ subject: q }, { from: q }, { body: q }] };
}

async function handleFolders() {
  const folders = await withImapClient(async (client) => {
    const mailboxes = await client.list();
    return mailboxes.filter(isSelectableMailbox).map((m) => ({
      path: m.path,
      name: m.name,
      specialUse: m.specialUse || null,
    }));
  });
  console.log(JSON.stringify({ count: folders.length, folders }, null, 2));
}

async function handleList(options) {
  const query = typeof options.query === 'string' ? options.query.trim() : '';
  const folder = typeof options.folder === 'string' ? options.folder.trim() : undefined;
  const maxRaw = Number(options.max ?? 20);
  const max = Number.isFinite(maxRaw) ? Math.min(Math.max(Math.trunc(maxRaw), 1), 100) : 20;

  const emails = await withImapClient(async (client) => {
    const resolved = await resolveTargetMailboxes(client, folder);
    const items = [];
    for (const mailboxPath of resolved.paths) {
      const lock = await client.getMailboxLock(mailboxPath);
      try {
        const uids = (await client.search(buildSearchCriteria(query), { uid: true })) || [];
        const recentUids = [...uids].sort((a, b) => b - a).slice(0, max);
        if (recentUids.length === 0) continue;

        for await (const msg of client.fetch(recentUids, { envelope: true, flags: true, labels: true }, { uid: true })) {
          const rawDate = msg.envelope?.date ? new Date(msg.envelope.date) : null;
          items.push({
            uid: msg.uid,
            folder: mailboxPath,
            timestamp: rawDate ? rawDate.getTime() : 0,
            from: msg.envelope?.from?.[0]?.address || msg.envelope?.from?.[0]?.name || 'desconocido',
            subject: msg.envelope?.subject || '(sin asunto)',
            date: rawDate ? rawDate.toISOString() : null,
            flags: Array.from(msg.flags || []),
            labels: Array.from(msg.labels || []),
          });
        }
      } finally {
        lock.release();
      }
    }
    items.sort((a, b) => b.timestamp - a.timestamp || b.uid - a.uid);
    return items.slice(0, max).map(({ timestamp: _ts, ...rest }) => rest);
  });

  console.log(JSON.stringify({ count: emails.length, emails }, null, 2));
}

async function handleRead(options) {
  if (!isValidPositiveUid(options.uid)) {
    console.error('Error: --uid debe ser un número entero positivo.');
    process.exit(1);
  }
  const uid = Number(options.uid);
  const folder = typeof options.folder === 'string' ? options.folder.trim() : undefined;

  const email = await withImapClient(async (client) => {
    const resolved = await resolveTargetMailboxes(client, folder);
    if (resolved.isAllFolders) {
      throw new Error('El comando read requiere una carpeta concreta (por defecto INBOX) cuando se consulta por UID.');
    }
    const targetPath = resolved.paths[0];
    const lock = await client.getMailboxLock(targetPath);
    try {
      const msg = await client.fetchOne(
        String(uid),
        { envelope: true, flags: true, labels: true, source: true },
        { uid: true },
      );
      if (!msg) return null;
      return {
        uid: msg.uid,
        folder: targetPath,
        from: msg.envelope?.from?.[0]?.address || msg.envelope?.from?.[0]?.name || 'desconocido',
        date: msg.envelope?.date ? new Date(msg.envelope.date).toISOString() : null,
        subject: msg.envelope?.subject || '(sin asunto)',
        flags: Array.from(msg.flags || []),
        labels: Array.from(msg.labels || []),
        preview: extractPlainPreview(msg.source, 600),
      };
    } finally {
      lock.release();
    }
  });

  if (!email) {
    console.error(`Error: no se encontró ningún correo con UID ${uid}.`);
    process.exit(1);
  }

  console.log(JSON.stringify(email, null, 2));
}

async function handleFlagToggle(kind, options) {
  if (!isValidPositiveUid(options.uid)) {
    console.error('Error: --uid debe ser un número entero positivo.');
    process.exit(1);
  }
  const hasOn = options.on === true;
  const hasOff = options.off === true;
  if (hasOn === hasOff) {
    console.error(`Uso: ${kind} --uid <n> (--on|--off)`);
    process.exit(1);
  }

  const uid = Number(options.uid);
  const enable = hasOn;

  const result = await withImapClient(async (client) => {
    const lock = await client.getMailboxLock('INBOX');
    try {
      const msg = await client.fetchOne(String(uid), { envelope: true }, { uid: true });
      const subject = msg ? msg.envelope?.subject || '(sin asunto)' : '(desconocido)';
      if (!msg) {
        throw new Error(`No se encontró ningún correo con UID ${uid}.`);
      }

      if (kind === 'star') {
        const ok = enable
          ? await client.messageFlagsAdd([uid], ['\\Flagged'], { uid: true })
          : await client.messageFlagsRemove([uid], ['\\Flagged'], { uid: true });
        return { ok, subject };
      }

      // kind === 'important'
      const storeOpts = client.capabilities.has('X-GM-EXT-1')
        ? { uid: true, useLabels: true }
        : { uid: true };
      const ok = enable
        ? await client.messageFlagsAdd([uid], ['\\Important'], storeOpts)
        : await client.messageFlagsRemove([uid], ['\\Important'], storeOpts);
      return { ok, subject };
    } finally {
      lock.release();
    }
  });

  const actionLabel = `${kind}:${enable ? 'on' : 'off'}`;
  logAudit(actionLabel, uid, result.subject, result.ok ? 'ok' : 'rejected');
  if (!result.ok) {
    console.error(`Error: el servidor rechazó actualizar ${kind} para UID ${uid}.`);
    process.exit(1);
  }
  console.log(JSON.stringify({ ok: true, uid, operation: actionLabel, subject: result.subject }, null, 2));
}

async function handleTrash(options) {
  if (!isValidPositiveUid(options.uid)) {
    console.error('Error: --uid debe ser un número entero positivo.');
    process.exit(1);
  }
  const uid = Number(options.uid);
  const force = options.force === true;
  const folder = typeof options.folder === 'string' ? options.folder.trim() : undefined;

  const outcome = await withImapClient(async (client) => {
    const resolved = await resolveTargetMailboxes(client, folder);
    if (resolved.isAllFolders) {
      throw new Error('El comando trash requiere una carpeta concreta (por defecto INBOX), no "todas".');
    }
    const targetPath = resolved.paths[0];
    const trashPath = resolved.trashPath;
    if (targetPath === trashPath) {
      throw new Error(`El correo en ${trashPath} ya está en la papelera.`);
    }
    const lock = await client.getMailboxLock(targetPath);
    try {
      const msg = await client.fetchOne(String(uid), { envelope: true, flags: true, labels: true }, { uid: true });
      if (!msg) {
        return { status: 'not_found' };
      }

      const subject = msg.envelope?.subject || '(sin asunto)';
      const isStarred = msg.flags?.has('\\Flagged') ?? false;
      const isImportant =
        (msg.labels?.has('\\Important') ||
          msg.labels?.has('Important') ||
          msg.flags?.has('\\Important')) ??
        false;

      if (!force && (isStarred || isImportant)) {
        const reasons = [];
        if (isStarred) reasons.push('estrella (\\Flagged)');
        if (isImportant) reasons.push('importante (\\Important)');
        return { status: 'protected', subject, reasons };
      }

      const moveRes = await client.messageMove([uid], trashPath, { uid: true });
      return { status: 'moved', subject, trashPath, moved: Boolean(moveRes) };
    } finally {
      lock.release();
    }
  });

  if (outcome.status === 'not_found') {
    console.error(`Error: no se encontró ningún correo con UID ${uid}.`);
    process.exit(1);
  }

  if (outcome.status === 'protected') {
    console.error(
      `Error: correo protegido (${outcome.reasons.join(' y ')}). Usa --force si deseas moverlo a la papelera de todas formas.`,
    );
    process.exit(3);
  }

  logAudit('trash', uid, outcome.subject, `moved_to:${outcome.trashPath}`);
  console.log(
    JSON.stringify(
      { ok: true, uid, subject: outcome.subject, trashPath: outcome.trashPath },
      null,
      2,
    ),
  );
}

function handleDraft(options) {
  const to = typeof options.to === 'string' ? options.to.trim() : '';
  const subject = typeof options.subject === 'string' ? options.subject.trim() : '';
  const body = typeof options.body === 'string' ? options.body.trim() : '';

  if (!to || !EMAIL_REGEX.test(to)) {
    console.error('Error: --to debe ser una dirección de correo válida y no vacía.');
    process.exit(1);
  }
  if (!subject) {
    console.error('Error: --subject es obligatorio y no puede estar vacío.');
    process.exit(1);
  }
  if (!body) {
    console.error('Error: --body es obligatorio y no puede estar vacío.');
    process.exit(1);
  }

  ensureStorageDirs();
  const token = randomUUID();
  const tokenExpiry = Date.now() + 10 * 60 * 1000;
  const draftData = {
    to,
    subject,
    body,
    token,
    tokenExpiry,
    created: new Date().toISOString(),
  };

  writeFileSync(DRAFT_FILE, JSON.stringify(draftData, null, 2), 'utf8');
  console.log(
    JSON.stringify(
      {
        ok: true,
        token,
        expiresAt: new Date(tokenExpiry).toISOString(),
        to,
        subject,
      },
      null,
      2,
    ),
  );
}

async function handleSend(options) {
  const confirmToken = typeof options.confirm === 'string' ? options.confirm.trim() : '';
  if (!confirmToken) {
    console.error('Error: falta el parámetro --confirm <token>.');
    process.exit(4);
  }

  if (!existsSync(DRAFT_FILE)) {
    console.error('Error: no hay borrador previo. Ejecuta primero el comando `draft`.');
    process.exit(1);
  }

  let draftData;
  try {
    draftData = JSON.parse(readFileSync(DRAFT_FILE, 'utf8'));
  } catch (err) {
    console.error('Error leyendo borrador:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  if (!draftData || draftData.token !== confirmToken) {
    console.error('Error: token de confirmación inválido.');
    process.exit(4);
  }

  if (Date.now() > Number(draftData.tokenExpiry || 0)) {
    console.error('Error: token expirado (validez de 10 minutos). Genera un nuevo borrador con `draft`.');
    process.exit(4);
  }

  const mismatchError = validateDraftMatch(draftData, {
    to: options.to === true ? '' : options.to,
    subject: options.subject === true ? '' : options.subject,
    body: options.body === true ? '' : options.body,
  });
  if (mismatchError) {
    console.error(`Error: ${mismatchError}`);
    process.exit(4);
  }

  const { user, pass } = getCredentials();
  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user, pass },
  });

  let info;
  try {
    info = await transporter.sendMail({
      from: user,
      to: draftData.to,
      subject: draftData.subject,
      text: draftData.body,
    });
  } finally {
    transporter.close();
  }

  try {
    unlinkSync(DRAFT_FILE);
  } catch {
    // Ignorar si ya fue eliminado
  }

  logAudit('send', 'N/A', draftData.subject, `sent:${info?.messageId || 'ok'}`);
  console.log(
    JSON.stringify(
      {
        ok: true,
        to: draftData.to,
        subject: draftData.subject,
        messageId: info?.messageId || null,
      },
      null,
      2,
    ),
  );
}

function printUsage() {
  console.error('Comandos disponibles: folders, list, read, important, star, trash, draft, send');
  console.error('Ejemplos:');
  console.error('  node scripts/gmail.mjs folders');
  console.error('  node scripts/gmail.mjs list --query "is:important" --max 10 [--folder spam|todas]');
  console.error('  node scripts/gmail.mjs read --uid 123 [--folder spam]');
  console.error('  node scripts/gmail.mjs important --uid 123 --on');
  console.error('  node scripts/gmail.mjs star --uid 123 --off');
  console.error('  node scripts/gmail.mjs trash --uid 123 [--folder spam] [--force]');
  console.error('  node scripts/gmail.mjs draft --to usuario@gmail.com --subject "Hola" --body "Texto"');
  console.error('  node scripts/gmail.mjs send --confirm <token>');
}

export async function main(argv = process.argv.slice(2)) {
  const { command, options } = parseCliArgs(argv);

  switch (command) {
    case 'folders':
      await handleFolders();
      break;
    case 'list':
      await handleList(options);
      break;
    case 'read':
      await handleRead(options);
      break;
    case 'important':
      await handleFlagToggle('important', options);
      break;
    case 'star':
      await handleFlagToggle('star', options);
      break;
    case 'trash':
      await handleTrash(options);
      break;
    case 'draft':
      handleDraft(options);
      break;
    case 'send':
      await handleSend(options);
      break;
    default:
      printUsage();
      process.exit(1);
  }
}

const isMainModule =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
  main().catch((err) => {
    console.error('Error inesperado:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
