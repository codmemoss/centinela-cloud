import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { ToolDefinition } from './types.js';
import { config } from '../config/env.js';
import { getMemoryStore } from '../memory/memory.js';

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

function decodeQuotedPrintable(input: string): string {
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
  return Buffer.from(bytes).toString('utf8');
}

function extractPlainPreview(rawSource: Buffer | undefined): string {
  if (!rawSource) return '';
  const text = rawSource.toString('utf8');
  const bodyIdx = text.search(/\r?\n\r?\n/);
  let body = bodyIdx >= 0 ? text.slice(bodyIdx + 2) : text;

  // Intentar extraer la parte text/plain si es multipart
  const plainMatch = body.match(/Content-Type:\s*text\/plain[^\r\n]*[\s\S]*?\r?\n\r?\n([\s\S]*?)(?=\r?\n--[^\r\n]+|$)/i);
  if (plainMatch && plainMatch[1]) {
    const headerBlock = body.slice(Math.max(0, (plainMatch.index ?? 0)), (plainMatch.index ?? 0) + 300);
    body = /base64/i.test(headerBlock)
      ? Buffer.from(plainMatch[1].replace(/\s+/g, ''), 'base64').toString('utf8')
      : decodeQuotedPrintable(plainMatch[1]);
  } else {
    body = decodeQuotedPrintable(body);
  }

  const cleaned = body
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
  items: Array<{ uid: number; from: string; subject: string; date: string; preview: string; urgency: UrgencyLevel }>,
): string {
  const groups: Record<UrgencyLevel, typeof items> = {
    URGENTE: items.filter((i) => i.urgency === 'URGENTE'),
    MEDIA: items.filter((i) => i.urgency === 'MEDIA'),
    BAJA: items.filter((i) => i.urgency === 'BAJA'),
  };

  const sections: string[] = [];
  if (groups.URGENTE.length > 0) {
    sections.push(
      `🔴 URGENTE (${groups.URGENTE.length}):\n` +
        groups.URGENTE.map((m) => `• De: ${m.from} (${m.date})\n  Asunto: ${m.subject}\n  Resumen: ${m.preview}`).join('\n\n'),
    );
  }
  if (groups.MEDIA.length > 0) {
    sections.push(
      `🟡 PRIORIDAD MEDIA (${groups.MEDIA.length}):\n` +
        groups.MEDIA.map((m) => `• De: ${m.from} (${m.date})\n  Asunto: ${m.subject}\n  Resumen: ${m.preview}`).join('\n\n'),
    );
  }
  if (groups.BAJA.length > 0) {
    sections.push(
      `🟢 BAJA / INFORMATIVO (${groups.BAJA.length}):\n` +
        groups.BAJA.map((m) => `• De: ${m.from} (${m.date})\n  Asunto: ${m.subject}\n  Resumen: ${m.preview}`).join('\n\n'),
    );
  }
  return sections.join('\n\n');
}

/** Revisa si hay correos nuevos sin leer y envía un aviso organizado por urgencia a Telegram. */
export async function checkNewUnreadEmailsAndNotify(
  memory: ReturnType<typeof getMemoryStore>,
): Promise<void> {
  if (!config.GMAIL_USER || !config.GMAIL_APP_PASSWORD || !config.TELEGRAM_BOT_TOKEN) return;
  const targetUserId = config.ALLOWED_TELEGRAM_USER_ID[0];
  if (!targetUserId) return;

  try {
    const { user, pass } = getGmailCredentials();
    const client = createImapClient(user, pass);
    await client.connect();

    const lock = await client.getMailboxLock('INBOX');
    try {
      const uids = (await client.search({ seen: false }, { uid: true })) || [];
      if (uids.length === 0) return;

      const lastNotifiedRaw = await memory.getMemory(targetUserId, 'system:lastNotifiedGmailUid');
      const lastUid = Number(lastNotifiedRaw || 0);
      const newUids = uids.filter((u) => u > lastUid).slice(-10);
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
      const maxUid = Math.max(...items.map((i) => i.uid));
      await memory.setMemory(targetUserId, 'system:lastNotifiedGmailUid', String(maxUid));

      const text = `📬 ¡Épale, Luis Guillermo! Tienes ${items.length} correo(s) nuevo(s) en Gmail, organizados por urgencia:\n\n${formatByUrgency(items)}`.slice(0, 3900);
      await fetch(`https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: targetUserId, text }),
        signal: AbortSignal.timeout(15_000),
      });
    } finally {
      lock.release();
      await client.logout();
    }
  } catch (err) {
    console.warn('[Gmail Monitor] Error al revisar correos nuevos:', err instanceof Error ? err.message : err);
  }
}

export const gmailTools: ToolDefinition[] = [
  {
    name: 'read_gmail',
    description:
      'Lee los correos más recientes (o solo los no leídos) de la bandeja de entrada de Gmail de Luis Guillermo.',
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
      },
    },
    execute: async (args) => {
      try {
        const { user, pass } = getGmailCredentials();
        const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 15);
        const client = createImapClient(user, pass);
        await client.connect();

        // Detectar dinámicamente la ruta real de la papelera (ej. [Gmail]/Papelera o [Gmail]/Trash)
        const mailboxes = await client.list();
        const trashBox = mailboxes.find((m) => m.specialUse === '\\Trash')
          ?? mailboxes.find((m) => /papelera|trash/i.test(m.path));
        const trashPath = trashBox?.path || '[Gmail]/Papelera';

        const lock = await client.getMailboxLock('INBOX');
        try {
          const criteria = args.unreadOnly ? { seen: false } : { all: true };
          const uids = await client.search(criteria, { uid: true });
          const recentUids = (uids || []).slice(-limit).reverse();

          if (recentUids.length === 0) {
            return args.unreadOnly
              ? '📭 No tienes correos sin leer en tu bandeja de entrada.'
              : '📭 La bandeja de entrada está vacía.';
          }

          const items: Array<{ uid: number; from: string; subject: string; date: string; preview: string; urgency: UrgencyLevel }> = [];
          for await (const msg of client.fetch(recentUids, { envelope: true, source: true }, { uid: true })) {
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
          return formatByUrgency(items);
        } finally {
          lock.release();
          await client.logout();
        }
      } catch (err: any) {
        return `❌ Error al leer Gmail: ${err.message}`;
      }
    },
  },
  {
    name: 'search_gmail',
    description: 'Busca correos en Gmail por remitente, asunto o palabra clave.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Texto, nombre, correo o palabra clave a buscar en Gmail.',
        },
        limit: {
          type: 'number',
          description: 'Máximo de resultados (por defecto 5).',
        },
      },
      required: ['query'],
    },
    execute: async (args) => {
      try {
        const { user, pass } = getGmailCredentials();
        const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 15);
        const client = createImapClient(user, pass);
        await client.connect();

        // Detectar dinámicamente la ruta real de la papelera (ej. [Gmail]/Papelera o [Gmail]/Trash)
        const mailboxes = await client.list();
        const trashBox = mailboxes.find((m) => m.specialUse === '\\Trash')
          ?? mailboxes.find((m) => /papelera|trash/i.test(m.path));
        const trashPath = trashBox?.path || '[Gmail]/Papelera';

        const lock = await client.getMailboxLock('INBOX');
        try {
          const q = String(args.query || '').trim();
          const uids = await client.search(
            { or: [{ subject: q }, { from: q }, { body: q }] },
            { uid: true },
          );
          const recentUids = (uids || []).slice(-limit).reverse();
          if (recentUids.length === 0) {
            return `ℹ️ No se encontraron correos que coincidan con "${q}".`;
          }

          const lines: string[] = [];
          for await (const msg of client.fetch(recentUids, { envelope: true, source: true }, { uid: true })) {
            const from = msg.envelope?.from?.[0]?.address || 'desconocido';
            const subject = msg.envelope?.subject || '(sin asunto)';
            const date = msg.envelope?.date ? new Date(msg.envelope.date).toLocaleString('es-ES') : '';
            const preview = extractPlainPreview(msg.source);
            lines.push(`- De: ${from} | Fecha: ${date} | Asunto: ${subject}\n  Extracto: ${preview}`);
          }
          return lines.reverse().join('\n\n');
        } finally {
          lock.release();
          await client.logout();
        }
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

        if (!targetEmail.includes('@')) {
          const memory = getMemoryStore();
          const matches = await memory.searchMemory(context.userId, targetEmail);
          let resolved: string | null = null;
          for (const entry of matches) {
            const m = entry.value.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
            if (m) {
              resolved = m[0];
              break;
            }
          }
          if (!resolved) {
            return `ℹ️ No encontré un correo electrónico guardado para "${args.to}". Pásame el email exacto o guárdalo primero en su ficha.`;
          }
          targetEmail = resolved;
        }

        const transporter = nodemailer.createTransport({
          service: 'gmail',
          auth: { user, pass },
        });

        await transporter.sendMail({
          from: user,
          to: targetEmail,
          subject: String(args.subject || '').trim(),
          text: String(args.body || '').trim(),
        });

        return `✅ Correo enviado exitosamente a ${targetEmail} con asunto "${args.subject}".`;
      } catch (err: any) {
        return `❌ Error al enviar correo por Gmail: ${err.message}`;
      }
    },
  },
  {
    name: 'delete_gmail',
    description:
      'Mueve a la papelera y luego elimina permanentemente exactamente la cantidad de correos solicitada por Luis Guillermo (con o sin filtro de búsqueda), PROTEGIENDO SIEMPRE los marcados como Importantes (\\Important) o con Estrella/Destacados (\\Flagged).',
    parameters: {
      type: 'object',
      properties: {
        count: {
          type: 'number',
          description: 'Cantidad exacta de correos a borrar (ej: 5, 20, 50, hasta 200 por operación).',
        },
        query: {
          type: 'string',
          description: 'Filtro opcional de remitente, asunto o palabra clave. Si se omite, revisa los correos más recientes de INBOX.',
        },
      },
      required: ['count'],
    },
    execute: async (args) => {
      try {
        const { user, pass } = getGmailCredentials();
        const requestedCount = Math.min(Math.max(Number(args.count ?? args.limit) || 1, 1), 200);
        const q = String(args.query || '').trim();

        const client = createImapClient(user, pass);
        await client.connect();

        // Detectar dinámicamente la ruta real de la papelera (ej. [Gmail]/Papelera o [Gmail]/Trash)
        const mailboxes = await client.list();
        const trashBox = mailboxes.find((m) => m.specialUse === '\\Trash')
          ?? mailboxes.find((m) => /papelera|trash/i.test(m.path));
        const trashPath = trashBox?.path || '[Gmail]/Papelera';

        const lock = await client.getMailboxLock('INBOX');
        let deletedCount = 0;
        let trashUids: number[] = [];
        const protectedList: string[] = [];
        try {
          const criteria = q ? { or: [{ subject: q }, { from: q }, { body: q }] } : { all: true };
          const uids = (await client.search(criteria, { uid: true })) || [];
          if (uids.length === 0) {
            return q
              ? `ℹ️ No se encontraron correos que coincidan con "${q}".`
              : 'ℹ️ La bandeja de entrada está vacía.';
          }

          // Revisar desde los más recientes hacia atrás hasta completar la cantidad exacta pedida
          const orderedUids = [...uids].reverse();
          const toDelete: number[] = [];

          // Procesar en lotes para no descargar toda la bandeja si solo pidió pocos
          const batchSize = Math.min(orderedUids.length, Math.max(requestedCount * 2, 30));
          for (let offset = 0; offset < orderedUids.length && toDelete.length < requestedCount; offset += batchSize) {
            const slice = orderedUids.slice(offset, offset + batchSize);
            for await (const msg of client.fetch(slice, { envelope: true, flags: true, labels: true }, { uid: true })) {
              if (toDelete.length >= requestedCount) break;
              const isStarred = msg.flags?.has('\\Flagged') ?? false;
              const isImportant = msg.labels?.has('\\Important') ?? false;
              const subject = msg.envelope?.subject || '(sin asunto)';

              if (isStarred || isImportant) {
                const reason = isStarred && isImportant ? 'estrella e importante' : isStarred ? 'estrella/destacado' : 'importante';
                protectedList.push(`"${subject}" (${reason})`);
              } else {
                toDelete.push(msg.uid);
              }
            }
          }

          if (toDelete.length > 0) {
            const moveRes = await client.messageMove(toDelete, trashPath, { uid: true });
            deletedCount = toDelete.length;
            if (moveRes && typeof moveRes === 'object' && 'uidMap' in moveRes && moveRes.uidMap instanceof Map) {
              trashUids = Array.from(moveRes.uidMap.values());
            }
          }
        } finally {
          lock.release();
        }

        // Eliminar permanentemente los correos recién movidos a la papelera
        let permanentlyDeleted = 0;
        if (trashUids.length > 0) {
          const trashLock = await client.getMailboxLock(trashPath);
          try {
            await client.messageDelete(trashUids, { uid: true });
            permanentlyDeleted = trashUids.length;
          } finally {
            trashLock.release();
          }
        }

        await client.logout();

        return `🗑️ Limpieza permanente completada${q ? ` para "${q}"` : ''}:\n- Solicitados: ${requestedCount} | Movidos a papelera y eliminados permanentemente: ${permanentlyDeleted > 0 ? permanentlyDeleted : deletedCount} correo(s).\n- Protegidos y omitidos (importantes o con estrella): ${protectedList.length}${protectedList.length > 0 ? `\n  Ejemplos protegidos: ${protectedList.slice(0, 5).join(', ')}` : ''}`;
      } catch (err: any) {
        return `❌ Error al borrar correos en Gmail: ${err.message}`;
      }
    },
  },
];

