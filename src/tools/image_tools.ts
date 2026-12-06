import { GoogleGenAI } from '@google/genai';
import { ToolDefinition } from './types.js';
import { config } from '../config/env.js';
import { getMemoryStore } from '../memory/memory.js';

/** Envía un buffer de imagen directamente al chat del usuario en Telegram. */
async function sendTelegramPhoto(chatId: string, imageBuffer: Buffer, caption: string): Promise<void> {
  if (!config.TELEGRAM_BOT_TOKEN) {
    throw new Error('TELEGRAM_BOT_TOKEN no está configurado.');
  }
  const form = new FormData();
  form.append('chat_id', chatId);
  form.append('caption', caption.slice(0, 1000));
  form.append('photo', new Blob([new Uint8Array(imageBuffer)], { type: 'image/jpeg' }), 'centinela_imagen.jpg');

  const res = await fetch(`https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/sendPhoto`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(25_000),
  });

  const data = (await res.json()) as { ok?: boolean; description?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.description || `Error Telegram sendPhoto HTTP ${res.status}`);
  }
}

/** Genera una imagen usando el endpoint gratuito de Pollinations.ai ($0.00 USD). */
async function fetchGeneratedImage(prompt: string, width = 1024, height = 1024): Promise<Buffer> {
  const seed = Math.floor(Math.random() * 1_000_000);
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=${width}&height=${height}&nologo=true&seed=${seed}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(45_000) });
  if (!res.ok) {
    throw new Error(`Pollinations HTTP ${res.status}`);
  }
  const arr = await res.arrayBuffer();
  if (arr.byteLength < 1000) {
    throw new Error('La API devolvió una imagen vacía.');
  }
  return Buffer.from(arr);
}

/** Usa Gemini Visión para construir un prompt fiel que conserve el sujeto de la foto original y aplique la edición. */
async function buildEditedPromptFromPhoto(photoUrl: string, instruction: string): Promise<string> {
  if (!config.GEMINI_API_KEY) {
    return `${instruction}, high quality detailed photo`;
  }

  const imgRes = await fetch(photoUrl, { signal: AbortSignal.timeout(20_000) });
  if (!imgRes.ok) {
    return `${instruction}, high quality detailed photo`;
  }
  const base64 = Buffer.from(await imgRes.arrayBuffer()).toString('base64');

  const ai = new GoogleGenAI({
    apiKey: config.GEMINI_API_KEY,
    httpOptions: { apiVersion: 'v1beta' },
  });

  const response = await ai.models.generateContent({
    model: config.GEMINI_MODEL || 'gemini-3-flash-preview',
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: `Describe the main subject, pose, face/appearance, clothing and composition of this image in detail, and seamlessly apply this requested edit: "${instruction}". Return ONLY a single clean English image-generation prompt (max 90 words), no commentary.`,
          },
          {
            inlineData: {
              mimeType: 'image/jpeg',
              data: base64,
            },
          },
        ],
      },
    ],
  });

  return response.text?.trim() || `${instruction}, photorealistic, high quality`;
}

export const imageTools: ToolDefinition[] = [
  {
    name: 'generate_image',
    description:
      'Genera una imagen nueva a partir de una descripción de texto y la envía directamente al chat de Telegram de Luis Guillermo.',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Descripción visual detallada en inglés de la imagen a generar.',
        },
        caption: {
          type: 'string',
          description: 'Texto corto en español para acompañar la imagen en Telegram.',
        },
      },
      required: ['prompt'],
    },
    execute: async (args, context) => {
      try {
        const buffer = await fetchGeneratedImage(args.prompt);
        const caption = args.caption || '🎨 Imagen generada por Centinela';
        await sendTelegramPhoto(context.userId, buffer, caption);
        return '✅ Imagen generada y enviada directamente al chat de Telegram.';
      } catch (err: any) {
        return `❌ Error al generar imagen: ${err.message}`;
      }
    },
  },
  {
    name: 'edit_image',
    description:
      'Edita o transforma la última foto que Luis Guillermo envió por Telegram aplicando la instrucción solicitada, y envía el resultado por Telegram.',
    parameters: {
      type: 'object',
      properties: {
        instruction: {
          type: 'string',
          description: 'Instrucción de edición o transformación deseada sobre la imagen (ej: "cambia el fondo a una playa de noche", "estilo anime").',
        },
        caption: {
          type: 'string',
          description: 'Texto corto en español para acompañar la imagen editada.',
        },
      },
      required: ['instruction'],
    },
    execute: async (args, context) => {
      try {
        const memory = getMemoryStore();
        const lastPhotoPath = await memory.getMemory(context.userId, 'system:lastPhotoPath');
        const legacyPhotoUrl = lastPhotoPath
          ? null
          : await memory.getMemory(context.userId, 'system:lastPhotoUrl');
        const tokenForPhoto = config.TELEGRAM_LOCAL_BOT_TOKEN?.trim() || config.TELEGRAM_BOT_TOKEN;
        const lastPhotoUrl = lastPhotoPath
          ? `https://api.telegram.org/file/bot${tokenForPhoto}/${lastPhotoPath}`
          : legacyPhotoUrl;
        if (!lastPhotoUrl) {
          return '⚠️ No tengo ninguna foto reciente tuya guardada para editar. Mándame primero la foto por Telegram y dime qué cambio quieres hacerle.';
        }

        const editedPrompt = await buildEditedPromptFromPhoto(lastPhotoUrl, args.instruction);
        const buffer = await fetchGeneratedImage(editedPrompt);
        const caption = args.caption || `✨ Imagen editada: ${args.instruction}`;
        await sendTelegramPhoto(context.userId, buffer, caption);
        return `✅ Imagen editada y enviada por Telegram (prompt visual aplicado: ${editedPrompt.slice(0, 120)}).`;
      } catch (err: any) {
        return `❌ Error al editar imagen: ${err.message}`;
      }
    },
  },
];
