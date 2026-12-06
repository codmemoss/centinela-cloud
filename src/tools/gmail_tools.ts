import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { ToolDefinition } from './types.js';
import { config } from '../config/env.js';
import { getMemoryStore, getSharedMemoryUserId } from '../memory/memory.js';

function getGmailCredentials(): { user: string; pass: string } {
  const user = config.GMAIL_USER?.trim();
  const pass = config.GMAIL_APP_PASSWORD?.replace(/\s+/g, '').trim();
  if (!user || !pass) {
    throw new Error('GMAIL_USER o GMAIL_APP_PASSWORD no están configurados.');
  }
  return { user, pass };
}

function createImapClient(user: string, pass: string): ImapFlow {
  return new ImapFlow({
    host: 'imap.gmail.com',
    port: 993,
    secure: true,
    auth: { user, pass },
    logger: false,
  });
}

async function withImapClient<T>(fn: (client: ImapFlow) => Promise<T>): Promise<T> {
  const { user, pass } = getGmailCredentials();
  const client = createImapClient(user, pass);
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => {});
  }
}

function isSelectableMailbox(mailbox: { flags?: Set<string> }): boolean {
  return !(mailbox.flags?.has('\\Noselect') ?? false);
}

export function normalizeFolderKey(folder?: string): string {
  return String(folder || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

interface MailboxInfo {
  path: string;
  name: string;
  specialUse?: string;
  flags?: Set<string>;
}

function findMailboxByAlias(mailboxes: MailboxInfo[], normalized: string): MailboxInfo | undefined {
  const selectable = mailboxes.filter(isSelectableMailbox);

  const aliasMatchers: Array<{ keys: string[]; specialUse: string; pattern: RegExp }> = [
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

async function resolveTargetMailboxes(
  client: ImapFlow,
  folderArg?: string,
): Promise<{ paths: string[]; isAllFolders: boolean; trashPath: string; error?: string }> {
  const mailboxes = await client.list();
  const selectable = mailboxes.filter(isSelectableMailbox);
  const trashPath = findMailboxByAlias(selectable, 'trash')?.path || '[Gmail]/Papelera';
  const normalized = normalizeFolderKey(folderArg);

  if (!normalized || normalized === 'inbox' || normalized === 'recibidos' || normalized === 'bandeja' || normalized === 'bandeja de entrada') {
    return { paths: ['INBOX'], isAllFolders: false, trashPath };
  }

  if (
    normalized === 'all' ||
    normalized === 'todas' ||
    normalized === 'todas las carpetas' ||
    normalized === 'everywhere'
  ) {
    const allMail = findMailboxByAlias(selectable, 'todos')?.path;
    const spam = findMailboxByAlias(selectable, 'spam')?.path;
    const sent = findMailboxByAlias(selectable, 'sent')?.path;
    const drafts = findMailboxByAlias(selectable, 'drafts')?.path;
    const candidates = allMail
      ? [allMail, spam, trashPath]
      : ['INBOX', sent, drafts, spam, trashPath];
    const uniquePaths = Array.from(new Set(candidates.filter((p): p is string => Boolean(p))));
    return { paths: uniquePaths, isAllFolders: true, trashPath };
  }

  const matched = findMailboxByAlias(selectable, normalized);
  if (!matched) {
    const available = selectable.map((m) => m.path).join(', ');
    return {
      paths: [],
      isAllFolders: false,
      trashPath,
      error: `⚠️ No encontré la carpeta "${folderArg}". Carpetas disponibles: ${available}`,
    };
  }

  return { paths: [matched.path], isAllFolders: false, trashPath };
}

function sanitizeTelegramError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/\/bot[^/\s]+/g, '/bot[REDACTED]');
}

function normalizeCharset(charset?: string): string {
  const cleaned = (charset || 'utf-8').trim().replace(/^["']|["']$/g, '').toLowerCase();
  if (cleaned === 'latin1' || cleaned === 'iso_8859-1' || cleaned === 'iso-8859-1') return 'iso-8859-1';
  if (cleaned === 'cp1252' || cleaned === 'windows-1252') return 'windows-1252';
  if (cleaned === 'utf8' || cleaned === 'utf-8') return 'utf-8';
  return cleaned || 'utf-8';
}

function decodeBytesWithCharset(bytes: Uint8Array, charset = 'utf-8'): string {
  const norm = normalizeCharset(charset);
  try {
    return new TextDecoder(norm).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

export function decodeQuotedPrintable(input: string, charset = 'utf-8'): string {
  const unwrapped = input.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < unwrapped.length; i++) {
    if (unwrapped[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(unwrapped.slice(i + 1, i + 3))) {
      bytes.push(parseInt(unwrapped.slice(i + 1, i + 3), 16));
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

interface MimePart {
  contentType: string;
  charset: string;
  encoding: string;
  body: string;
}

function splitHeaderAndBody(rawPart: string): { headers: string; body: string } {
  const match = rawPart.match(/\r?\n\r?\n/);
  if (!match || match.index === undefined) {
    return { headers: '', body: rawPart };
  }
  return {
    headers: rawPart.slice(0, match.index),
    body: rawPart.slice(match.index + match[0].length),
  };
}

function parseMimeHeaders(headerBlock: string): {
  contentType: string;
  charset: string;
  encoding: string;
  boundary?: string;
} {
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

function collectMimeParts(headersText: string, bodyText: string, depth = 0): MimePart[] {
  if (depth > 8) return [];
  const meta = parseMimeHeaders(headersText);

  if (meta.contentType.startsWith('multipart/') && meta.boundary) {
    const marker = `--${meta.boundary}`;
    const chunks = bodyText.split(marker);
    const parts: MimePart[] = [];
    // Ignorar el preámbulo (índice 0) y detenerse en el epílogo (--boundary--)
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

function decodeMimePartBody(part: MimePart): string {
  if (part.encoding === 'base64') {
    const buf = Buffer.from(part.body.replace(/\s+/g, ''), 'base64');
    return decodeBytesWithCharset(buf, part.charset);
  }
  if (part.encoding === 'quoted-printable') {
    return decodeQuotedPrintable(part.body, part.charset);
  }
  const rawBytes = Buffer.from(part.body, 'latin1');
  return decodeBytesWithCharset(rawBytes, part.charset);
}

export function extractPlainPreview(rawSource: Buffer | undefined): string {
  if (!rawSource) return '';
  const text = rawSource.toString('latin1');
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
    .replace(/--[A-Za-z0-9_=.-]{8,}(?:--)?/g, ' ')
    .replace(/(?:Content-Type|Content-Transfer-Encoding|MIME-Version|Content-Disposition):[^\r\n]*/gi, ' ')
    .replace(/boundary="[^"]*"/gi, ' ')
    .replace(/charset="?[^\s";]+"?/gi, ' ')
    .replace(/https?:\/\/\S{60,}/g, '[enlace]')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return '(Sin texto legible)';
  return cleaned.length > 180 ? `${cleaned.slice(0, 177)}...` : cleaned;
}

type UrgencyLevel = 'URGENTE' | 'MEDIA' | 'BAJA';

function classifyUrgency(subject: string, preview: string, from: string): UrgencyLevel {
  const text = `${subject} ${preview} ${from}`.toLowerCase();
  const highKeywords = [
    'urgente', 'urgent', 'inmediato', 'alerta', 'security', 'seguridad', 'factura', 'invoice',
    'pago', 'payment', 'vencido', 'overdue', 'banco', 'bank', 'código', 'code', 'verificación',
    'error', 'crítico', 'critical', 'suspend', 'bloqueo', 'contrato', 'cliente',
  ];
  if (highKeywords.some((k) => text.includes(k))) return 'URGENTE';

  const mediumKeywords = [
    'reunión', 'meeting', 'solicitud', 'pedido', 'proyecto', 'project', 'respuesta', 'reply',
    'cotización', 'propuesta', 'github', 'render', 'supabase', 'confirmación',
  ];
  if (mediumKeywords.some((k) => text.includes(k))) return 'MEDIA';

  return 'BAJA';
}

function formatByUrgency(
  items: Array<{
    uid: number;
    from: string;
    subject: string;
    date: string;
    preview: string;
    urgency: UrgencyLevel;
    folder?: string;
  }>,
  showFolder = false,
): string {
  const groups: Record<UrgencyLevel, typeof items> = {
    URGENTE: items.filter((i) => i.urgency === 'URGENTE'),
    MEDIA: items.filter((i) => i.urgency === 'MEDIA'),
    BAJA: items.filter((i) => i.urgency === 'BAJA'),
  };

  const formatItem = (m: (typeof items)[number]) =>
    `• De: ${m.from} (${m.date})${showFolder && m.folder ? `\n  Carpeta: ${m.folder}` : ''}\n  Asunto: ${m.subject}\n  Resumen: ${m.preview}`;

  const sections: string[] = [];
  if (groups.URGENTE.length > 0) {
    sections.push(`🔴 URGENTE (${groups.URGENTE.length}):\n` + groups.URGENTE.map(formatItem).join('\n\n'));
  }
  if (groups.MEDIA.length > 0) {
    sections.push(`🟡 PRIORIDAD MEDIA (${groups.MEDIA.length}):\n` + groups.MEDIA.map(formatItem).join('\n\n'));
  }
  if (groups.BAJA.length > 0) {
    sections.push(`🟢 BAJA / INFORMATIVO (${groups.BAJA.length}):\n` + groups.BAJA.map(formatItem).join('\n\n'));
  }
  return sections.join('\n\n');
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Revisa si hay correos nuevos sin leer y envía un aviso organizado por urgencia a Telegram. */
export async function checkNewUnreadEmailsAndNotify(
  memory: ReturnType<typeof getMemoryStore>,
): Promise<void> {
  if (!config.GMAIL_USER || !config.GMAIL_APP_PASSWORD || !config.TELEGRAM_BOT_TOKEN) return;
  const targetUserId = config.ALLOWED_TELEGRAM_USER_ID[0];
  if (!targetUserId) return;

  try {
    await withImapClient(async (client) => {
      const lock = await client.getMailboxLock('INBOX');
      try {
        const uids = (await client.search({ seen: false }, { uid: true })) || [];
        if (uids.length === 0) return;

        const lastNotifiedRaw = await memory.getMemory(targetUserId, 'system:lastNotifiedGmailUid');
        const lastUid = Number(lastNotifiedRaw || 0);
        const newUids = uids.filter((u) => u > lastUid).sort((a, b) => b - a).slice(0, 10);
        if (newUids.length === 0) return;

        const items: Array<{ uid: number; from: string; subject: string; date: string; preview: string; urgency: UrgencyLevel }> = [];
        for await (const msg of client.fetch(newUids, { envelope: true, source: true }, { uid: true })) {
          const from = msg.envelope?.from?.[0]?.address || msg.envelope?.from?.[0]?.name || 'desconocido';
          const subject = msg.envelope?.subject || '(sin asunto)';
          const date = msg.envelope?.date ? new Date(msg.envelope.date).toLocaleString('es-ES') : '';
          const preview = extractPlainPreview(msg.source);
          items.push({
            uid: msg.uid,
            from,
            subject,
            date,
            preview,
            urgency: classifyUrgency(subject, preview, from),
          });
        }

        if (items.length === 0) return;
        items.sort((a, b) => b.uid - a.uid);

        const text = `📬 ¡Épale, Luis Guillermo! Tienes ${items.length} correo(s) nuevo(s) en Gmail, organizados por urgencia:\n\n${formatByUrgency(items)}`.slice(0, 3900);
        const res = await fetch(`https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: targetUserId, text }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) {
          throw new Error(`Telegram respondió HTTP ${res.status}`);
        }

        const maxUid = Math.max(...items.map((i) => i.uid));
        await memory.setMemory(targetUserId, 'system:lastNotifiedGmailUid', String(maxUid));
      } finally {
        lock.release();
      }
    });
  } catch (err) {
    console.warn('[Gmail Monitor] Error al revisar correos nuevos:', sanitizeTelegramError(err));
  }
}

export const gmailTools: ToolDefinition[] = [
  {
    name: 'list_gmail_folders',
    description:
      'Lista las carpetas y etiquetas disponibles en la cuenta Gmail de Luis Guillermo (por ejemplo INBOX, Spam, Papelera, Enviados, Borradores o Todos). Úsala solo cuando Luis Guillermo pregunte por sus carpetas o necesites confirmar el nombre exacto de una carpeta.',
    parameters: {
      type: 'object',
      properties: {},
    },
    execute: async () => {
      try {
        return await withImapClient(async (client) => {
          const mailboxes = await client.list();
          const selectable = mailboxes.filter(isSelectableMailbox);
          if (selectable.length === 0) {
            return 'ℹ️ No se encontraron carpetas seleccionables en Gmail.';
          }
          const lines = selectable.map((m) => {
            const tag = m.specialUse ? ` [${m.specialUse}]` : '';
            return `• ${m.path}${tag}`;
          });
          return `📁 Carpetas disponibles en Gmail (${selectable.length}):\n${lines.join('\n')}`;
        });
      } catch (err: any) {
        return `❌ Error al listar carpetas de Gmail: ${err.message}`;
      }
    },
  },
  {
    name: 'read_gmail',
    description:
      'Lee los correos más recientes (o solo los no leídos) de Gmail. Por defecto revisa solo INBOX; usa "folder" únicamente cuando Luis Guillermo pida revisar otra carpeta (ej: "spam", "papelera", "enviados", "todos" o "todas" para revisar todas las carpetas).',
    parameters: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          description: 'Cantidad máxima de correos a traer (por defecto 5, máximo 15).',
        },
        unreadOnly: {
          type: 'boolean',
          description: 'Si es true, devuelve solo correos no leídos.',
        },
        folder: {
          type: 'string',
          description:
            'Carpeta opcional a consultar solo cuando se pida explícitamente: "INBOX" (por defecto), "spam", "papelera", "enviados", "borradores", "todos", "todas" (todas las carpetas) o nombre de etiqueta.',
        },
      },
    },
    execute: async (args) => {
      try {
        const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 15);
        const folderArg = typeof args.folder === 'string' ? args.folder.trim() : undefined;

        return await withImapClient(async (client) => {
          const resolved = await resolveTargetMailboxes(client, folderArg);
          if (resolved.error) return resolved.error;

          const criteria = args.unreadOnly ? { seen: false } : { all: true };
          const items: Array<{
            uid: number;
            timestamp: number;
            from: string;
            subject: string;
            date: string;
            preview: string;
            urgency: UrgencyLevel;
            folder: string;
          }> = [];

          for (const mailboxPath of resolved.paths) {
            const lock = await client.getMailboxLock(mailboxPath);
            try {
              const uids = await client.search(criteria, { uid: true });
              const recentUids = [...(uids || [])].sort((a, b) => b - a).slice(0, limit);
              if (recentUids.length === 0) continue;

              for await (const msg of client.fetch(recentUids, { envelope: true, source: true }, { uid: true })) {
                const from = msg.envelope?.from?.[0]?.address || msg.envelope?.from?.[0]?.name || 'desconocido';
                const subject = msg.envelope?.subject || '(sin asunto)';
                const rawDate = msg.envelope?.date ? new Date(msg.envelope.date) : null;
                const date = rawDate ? rawDate.toLocaleString('es-ES') : '';
                const timestamp = rawDate ? rawDate.getTime() : 0;
                const preview = extractPlainPreview(msg.source);
                items.push({
                  uid: msg.uid,
                  timestamp,
                  from,
                  subject,
                  date,
                  preview,
                  urgency: classifyUrgency(subject, preview, from),
                  folder: mailboxPath,
                });
              }
            } finally {
              lock.release();
            }
          }

          if (items.length === 0) {
            const scope = resolved.isAllFolders ? 'ninguna carpeta de Gmail' : resolved.paths[0];
            return args.unreadOnly
              ? `📭 No tienes correos sin leer en ${scope}.`
              : `📭 No hay correos en ${scope}.`;
          }

          items.sort((a, b) => b.timestamp - a.timestamp || b.uid - a.uid);
          const sliced = items.slice(0, limit);
          const showFolder = resolved.isAllFolders || resolved.paths[0] !== 'INBOX';
          return formatByUrgency(sliced, showFolder);
        });
      } catch (err: any) {
        return `❌ Error al leer Gmail: ${err.message}`;
      }
    },
  },
  {
    name: 'search_gmail',
    description:
      'Busca correos en Gmail por remitente, asunto o palabra clave. Por defecto busca solo en INBOX; usa "folder" únicamente cuando Luis Guillermo pida buscar en Spam, otra carpeta o en todas las carpetas.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Texto, nombre, correo o palabra clave a buscar en Gmail.',
        },
        limit: {
          type: 'number',
          description: 'Máximo de resultados (por defecto 5, máximo 15).',
        },
        folder: {
          type: 'string',
          description:
            'Carpeta opcional donde buscar solo cuando se pida explícitamente: "INBOX" (por defecto), "spam", "papelera", "enviados", "borradores", "todos", "todas" (todas las carpetas) o nombre de etiqueta.',
        },
      },
      required: ['query'],
    },
    execute: async (args) => {
      try {
        const q = String(args.query || '').trim();
        if (!q) {
          return '⚠️ Debes indicar un texto o palabra clave para buscar en Gmail.';
        }
        const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 15);
        const folderArg = typeof args.folder === 'string' ? args.folder.trim() : undefined;

        return await withImapClient(async (client) => {
          const resolved = await resolveTargetMailboxes(client, folderArg);
          if (resolved.error) return resolved.error;

          const showFolder = resolved.isAllFolders || resolved.paths[0] !== 'INBOX';
          const results: Array<{ uid: number; timestamp: number; line: string }> = [];

          for (const mailboxPath of resolved.paths) {
            const lock = await client.getMailboxLock(mailboxPath);
            try {
              const uids = await client.search(
                { or: [{ subject: q }, { from: q }, { body: q }] },
                { uid: true },
              );
              const recentUids = [...(uids || [])].sort((a, b) => b - a).slice(0, limit);
              if (recentUids.length === 0) continue;

              for await (const msg of client.fetch(recentUids, { envelope: true, source: true }, { uid: true })) {
                const from = msg.envelope?.from?.[0]?.address || msg.envelope?.from?.[0]?.name || 'desconocido';
                const subject = msg.envelope?.subject || '(sin asunto)';
                const rawDate = msg.envelope?.date ? new Date(msg.envelope.date) : null;
                const date = rawDate ? rawDate.toLocaleString('es-ES') : '';
                const timestamp = rawDate ? rawDate.getTime() : 0;
                const preview = extractPlainPreview(msg.source);
                const folderTag = showFolder ? ` | Carpeta: ${mailboxPath}` : '';
                results.push({
                  uid: msg.uid,
                  timestamp,
                  line: `- De: ${from} | Fecha: ${date}${folderTag} | Asunto: ${subject}\n  Extracto: ${preview}`,
                });
              }
            } finally {
              lock.release();
            }
          }

          if (results.length === 0) {
            const scope = resolved.isAllFolders ? 'ninguna carpeta' : resolved.paths[0];
            return `ℹ️ No se encontraron correos que coincidan con "${q}" en ${scope}.`;
          }

          results.sort((a, b) => b.timestamp - a.timestamp || b.uid - a.uid);
          return results.slice(0, limit).map((r) => r.line).join('\n\n');
        });
      } catch (err: any) {
        return `❌ Error al buscar en Gmail: ${err.message}`;
      }
    },
  },
  {
    name: 'send_gmail',
    description:
      'Envía un correo electrónico desde la cuenta Gmail de Luis Guillermo a una dirección de email (o buscando el email de un contacto guardado en memoria).',
    parameters: {
      type: 'object',
      properties: {
        to: {
          type: 'string',
          description: 'Dirección de correo destino o nombre del contacto guardado en memoria.',
        },
        subject: {
          type: 'string',
          description: 'Asunto del correo.',
        },
        body: {
          type: 'string',
          description: 'Contenido del correo en texto limpio.',
        },
      },
      required: ['to', 'subject', 'body'],
    },
    execute: async (args, context) => {
      try {
        const { user, pass } = getGmailCredentials();
        let targetEmail = String(args.to || '').trim();
        const subject = String(args.subject || '').trim();
        const body = String(args.body || '').trim();

        if (!targetEmail) {
          return '⚠️ Debes indicar un destinatario (email o nombre de contacto).';
        }
        if (!subject) {
          return '⚠️ El asunto del correo no puede estar vacío.';
        }
        if (!body) {
          return '⚠️ El cuerpo del correo no puede estar vacío.';
        }

        if (!EMAIL_REGEX.test(targetEmail)) {
          const memory = getMemoryStore();
          const ownerId = getSharedMemoryUserId(context.userId);
          const matches = await memory.searchMemory(ownerId, targetEmail);
          let resolved: string | null = null;
          for (const entry of matches) {
            const m = entry.value.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
            if (m && EMAIL_REGEX.test(m[0])) {
              resolved = m[0];
              break;
            }
          }
          if (!resolved) {
            return `ℹ️ No encontré un correo electrónico válido guardado para "${args.to}". Pásame el email exacto o guárdalo primero en su ficha.`;
          }
          targetEmail = resolved;
        }

        const transporter = nodemailer.createTransport({
          service: 'gmail',
          auth: { user, pass },
        });

        try {
          await transporter.sendMail({
            from: user,
            to: targetEmail,
            subject,
            text: body,
          });
        } finally {
          transporter.close();
        }

        return `✅ Correo enviado exitosamente a ${targetEmail} con asunto "${subject}".`;
      } catch (err: any) {
        return `❌ Error al enviar correo por Gmail: ${err.message}`;
      }
    },
  },
  {
    name: 'delete_gmail',
    description:
      'Mueve a la papelera y luego elimina permanentemente exactamente la cantidad de correos solicitada por Luis Guillermo (por defecto en INBOX; usa "folder" únicamente si pide borrar de Spam, Papelera u otra carpeta específica), PROTEGIENDO SIEMPRE los marcados como Importantes (\\Important) o con Estrella/Destacados (\\Flagged).',
    parameters: {
      type: 'object',
      properties: {
        count: {
          type: 'number',
          description: 'Cantidad exacta de correos a borrar (ej: 5, 20, 50, hasta 200 por operación).',
        },
        query: {
          type: 'string',
          description: 'Filtro opcional de remitente, asunto o palabra clave. Si se omite, revisa los correos más recientes de la carpeta.',
        },
        folder: {
          type: 'string',
          description:
            'Carpeta opcional donde borrar solo cuando se pida explícitamente: "INBOX" (por defecto), "spam", "papelera" o nombre de etiqueta. No admite "todas".',
        },
      },
      required: ['count'],
    },
    execute: async (args) => {
      try {
        const requestedCount = Math.min(Math.max(Number(args.count ?? args.limit) || 1, 1), 200);
        const q = String(args.query || '').trim();
        const folderArg = typeof args.folder === 'string' ? args.folder.trim() : undefined;

        return await withImapClient(async (client) => {
          const resolved = await resolveTargetMailboxes(client, folderArg);
          if (resolved.error) return resolved.error;
          if (resolved.isAllFolders) {
            return '⚠️ Por seguridad, delete_gmail requiere una carpeta concreta (ej: "INBOX" o "spam"), no "todas".';
          }

          const targetPath = resolved.paths[0];
          const trashPath = resolved.trashPath;
          const isDirectTrashDelete = targetPath === trashPath;

          const lock = await client.getMailboxLock(targetPath);
          let deletedCount = 0;
          let trashUids: number[] = [];
          let permanentlyDeleted = 0;
          const protectedList: string[] = [];
          try {
            const criteria = q ? { or: [{ subject: q }, { from: q }, { body: q }] } : { all: true };
            const uids = (await client.search(criteria, { uid: true })) || [];
            if (uids.length === 0) {
              return q
                ? `ℹ️ No se encontraron correos que coincidan con "${q}" en ${targetPath}.`
                : `ℹ️ La carpeta ${targetPath} está vacía.`;
            }

            // Revisar desde los más recientes hacia atrás hasta completar la cantidad exacta pedida
            const orderedUids = [...uids].sort((a, b) => b - a);
            const toDelete: number[] = [];

            // Procesar en lotes drenando cada stream IMAP completo antes de ordenar y cortar
            const batchSize = Math.min(orderedUids.length, Math.max(requestedCount * 2, 30));
            for (let offset = 0; offset < orderedUids.length && toDelete.length < requestedCount; offset += batchSize) {
              const slice = orderedUids.slice(offset, offset + batchSize);
              const batchMessages: Array<{
                uid: number;
                isStarred: boolean;
                isImportant: boolean;
                subject: string;
              }> = [];

              for await (const msg of client.fetch(slice, { envelope: true, flags: true, labels: true }, { uid: true })) {
                const isStarred = msg.flags?.has('\\Flagged') ?? false;
                const isImportant =
                  (msg.labels?.has('\\Important') || msg.labels?.has('Important')) ?? false;
                const subject = msg.envelope?.subject || '(sin asunto)';
                batchMessages.push({ uid: msg.uid, isStarred, isImportant, subject });
              }

              batchMessages.sort((a, b) => b.uid - a.uid);

              for (const msg of batchMessages) {
                if (toDelete.length >= requestedCount) break;
                if (msg.isStarred || msg.isImportant) {
                  const reason =
                    msg.isStarred && msg.isImportant
                      ? 'estrella e importante'
                      : msg.isStarred
                        ? 'estrella/destacado'
                        : 'importante';
                  protectedList.push(`"${msg.subject}" (${reason})`);
                } else {
                  toDelete.push(msg.uid);
                }
              }
            }

            if (toDelete.length > 0) {
              if (isDirectTrashDelete) {
                await client.messageDelete(toDelete, { uid: true });
                deletedCount = toDelete.length;
                permanentlyDeleted = toDelete.length;
              } else {
                const moveRes = await client.messageMove(toDelete, trashPath, { uid: true });
                deletedCount = toDelete.length;
                if (moveRes && typeof moveRes === 'object' && 'uidMap' in moveRes && moveRes.uidMap instanceof Map) {
                  trashUids = Array.from(moveRes.uidMap.values()).filter(
                    (u): u is number => Number.isInteger(u) && u > 0,
                  );
                }
              }
            }
          } finally {
            lock.release();
          }

          // Eliminar permanentemente los correos recién movidos a la papelera
          if (!isDirectTrashDelete && trashUids.length > 0) {
            const trashLock = await client.getMailboxLock(trashPath);
            try {
              await client.messageDelete(trashUids, { uid: true });
              permanentlyDeleted = trashUids.length;
            } finally {
              trashLock.release();
            }
          }

          const protectedSummary = `Protegidos y omitidos (importantes o con estrella): ${protectedList.length}${protectedList.length > 0 ? `\n  Ejemplos protegidos: ${protectedList.slice(0, 5).join(', ')}` : ''}`;

          if (deletedCount > 0 && permanentlyDeleted === 0) {
            return `🗑️ Limpieza parcial en ${targetPath}${q ? ` para "${q}"` : ''}:\n- Solicitados: ${requestedCount} | Movidos a papelera (${trashPath}): ${deletedCount} correo(s) | Eliminados permanentemente: 0 (no se obtuvieron UIDs válidos en papelera).\n- ${protectedSummary}`;
          }

          return `🗑️ Limpieza permanente completada en ${targetPath}${q ? ` para "${q}"` : ''}:\n- Solicitados: ${requestedCount} | Movidos a papelera: ${isDirectTrashDelete ? 0 : deletedCount} correo(s) | Eliminados permanentemente: ${permanentlyDeleted} correo(s).\n- ${protectedSummary}`;
        });
      } catch (err: any) {
        return `❌ Error al borrar correos en Gmail: ${err.message}`;
      }
    },
  },
];

