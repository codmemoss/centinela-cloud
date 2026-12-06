import { ToolDefinition } from './types.js';
import { config } from '../config/env.js';
import { getMemoryStore, getSharedMemoryUserId } from '../memory/memory.js';

/** Extrae un ID numérico de Telegram (ej: 8652239367 o -1001234567890) de un texto. */
function extractTelegramId(text: string): string | null {
  const match = text.match(/-?\d{6,15}/);
  return match ? match[0] : null;
}

export const telegramTools: ToolDefinition[] = [
  {
    name: 'send_telegram_message',
    description:
      'Envía un mensaje de Telegram desde Centinela (@Memorandubot) a un usuario, contacto o grupo usando su ID numérico de Telegram (o buscando el nombre del contacto en la memoria de clientes). Requiere que el usuario haya iniciado @Memorandubot con /start previamente.',
    parameters: {
      type: 'object',
      properties: {
        recipient: {
          type: 'string',
          description:
            'ID numérico de Telegram (ej: "123456789") o nombre del contacto guardado en memoria (ej: "Carlos Pérez").',
        },
        message: {
          type: 'string',
          description: 'Texto del mensaje a enviar.',
        },
      },
      required: ['recipient', 'message'],
    },
    execute: async (args, context) => {
      if (!config.TELEGRAM_BOT_TOKEN) {
        return '❌ TELEGRAM_BOT_TOKEN no está configurado.';
      }

      let chatId = args.recipient.trim();

      // Si no es un ID numérico ni @canal, buscar el ID de Telegram del contacto en memoria
      if (!/^-?\d+$/.test(chatId) && !chatId.startsWith('@')) {
        const memory = getMemoryStore();
        const ownerId = getSharedMemoryUserId(context.userId);
        const matches = await memory.searchMemory(ownerId, chatId);
        let resolvedId: string | null = null;
        for (const entry of matches) {
          const id = extractTelegramId(entry.value);
          if (id) {
            resolvedId = id;
            break;
          }
        }
        if (!resolvedId) {
          return `ℹ️ No encontré un ID numérico de Telegram guardado para "${args.recipient}". Pídele a esa persona que abra @Memorandubot, presione /start y guárdame su ID de Telegram en su ficha primero.`;
        }
        chatId = resolvedId;
      }

      const cleanText = String(args.message || '')
        .replace(/\*\*/g, '')
        .replace(/^\s*\*\s+/gm, '- ')
        .replace(/\*/g, '')
        .trim();

      if (!cleanText) {
        return '⚠️ El mensaje está vacío.';
      }

      try {
        const res = await fetch(`https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, text: cleanText }),
          signal: AbortSignal.timeout(15_000),
        });

        const data = (await res.json()) as { ok?: boolean; description?: string };
        if (!res.ok || !data.ok) {
          const desc = data.description || `HTTP ${res.status}`;
          if (desc.includes('chat not found') || desc.includes('blocked') || desc.includes('initiate conversation')) {
            return `⚠️ Telegram rechazó el envío a ${chatId} (${desc}). Por privacidad de Telegram, esa persona debe abrir @Memorandubot y presionar /start al menos una vez antes de poder recibir mensajes del bot.`;
          }
          return `❌ Error al enviar mensaje por Telegram: ${desc}`;
        }

        return `✅ Mensaje enviado correctamente por Telegram al destinatario ${chatId}.`;
      } catch (err: any) {
        return `❌ Excepción al enviar mensaje por Telegram: ${err.message}`;
      }
    },
  },
];
