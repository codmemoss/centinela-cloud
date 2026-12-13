import { Bot, Context, InputFile } from 'grammy';
import { GoogleGenAI } from '@google/genai';
import {
  config,
  hasActiveGmailConfig,
  hasActiveN8nConfig,
  isCloudEnvironment,
} from '../config/env.js';
import { whitelistMiddleware } from './middlewares/whitelist.js';
import { runAgenticLoop, ConfirmationRequiredError, executeToolByName } from '../agent/loop.js';
import {
  clearPendingAction,
  formatConfirmationMessage,
  getPendingAction,
  isAffirmation,
  isNegation,
  takePendingAction,
  type PendingAction,
} from '../services/confirmations.js';
import { answerCrmRequest, detectCrmReportRequest } from '../services/crm_intent.js';
import { transcribeAudio } from '../voice/stt.js';
import { synthesizeSpeech } from '../voice/tts.js';
import { getMemoryStore } from '../memory/memory.js';
import { mcpManager } from '../mcp/manager.js';
import { agentRegistry } from '../agents/registry.js';
import fs from 'fs';
import path from 'path';
import https from 'https';
import os from 'os';
import { pipeline } from 'stream/promises';

// utils
function cleanFormatting(text: string): string {
  if (!text) return '';
  return text
    .replace(/\*\*/g, '')
    .replace(/^\s*\*\s+/gm, '- ')
    .replace(/\*/g, '')
    .trim();
}

/** Divide respuestas largas en fragmentos seguros bajo el límite de 4096 caracteres de Telegram. */
export function splitMessageChunks(text: string, maxLen = 4000): string[] {
  const cleaned = cleanFormatting(text);
  if (!cleaned) return [];
  if (cleaned.length <= maxLen) return [cleaned];

  const chunks: string[] = [];
  let remaining = cleaned;
  while (remaining.length > maxLen) {
    let splitIdx = remaining.lastIndexOf('\n', maxLen);
    if (splitIdx < Math.floor(maxLen * 0.4)) {
      splitIdx = remaining.lastIndexOf(' ', maxLen);
    }
    if (splitIdx <= 0) {
      splitIdx = maxLen;
    }
    chunks.push(remaining.slice(0, splitIdx).trim());
    remaining = remaining.slice(splitIdx).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

async function replyCleanInChunks(ctx: Context, text: string): Promise<string> {
  const chunks = splitMessageChunks(text, 4000);
  if (chunks.length === 0) {
    const fallback = '⚠️ Recibí una respuesta vacía; intenta reformular tu mensaje.';
    await ctx.reply(fallback);
    return fallback;
  }
  for (const chunk of chunks) {
    await ctx.reply(chunk);
  }
  return chunks.join('\n');
}

// Map de preferencia de modo de respuesta por usuario (texto o voz+texto)
const userVoiceMode: Map<string, boolean> = new Map();

// Interruptor de modo manual (Kill-Switch)
let isBotPaused = false;

// --- Análisis de imágenes y videos ---

/**
 * Descarga un archivo de Telegram a un path temporal.
 */
async function downloadTelegramFile(
  fileUrl: string,
  destinationPath: string,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const req = https.get(fileUrl, { timeout: 20_000 }, (response) => {
      if ((response.statusCode ?? 0) >= 400) {
        response.resume();
        reject(new Error(`Error HTTP ${response.statusCode} al descargar archivo de Telegram`));
        return;
      }
      const fileStream = fs.createWriteStream(destinationPath);
      response.pipe(fileStream);
      fileStream.on('finish', () => {
        fileStream.close();
        resolve();
      });
      fileStream.on('error', (err) => {
        fileStream.close();
        reject(err);
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('Timeout al descargar archivo de Telegram'));
    });
    req.on('error', reject);
  });
}

/**
 * Convierte una imagen a base64 para enviar al modelo LLM.
 */
async function imageToBase64(imagePath: string): Promise<string> {
  const imageBuffer = fs.readFileSync(imagePath);
  return imageBuffer.toString('base64');
}

/**
 * Analiza una imagen usando OpenRouter + Gemini Flash 2.5 (visión).
 * @param base64Image Imagen en base64 (sin el header de datos)
 * @param prompt Prompt para el modelo
 */
async function analyzeImageWithGeminiFallback(base64Image: string, prompt: string): Promise<string | null> {
  if (!config.GEMINI_API_KEY) return null;
  try {
    const ai = new GoogleGenAI({ apiKey: config.GEMINI_API_KEY, httpOptions: { apiVersion: 'v1beta' } });
    const gemRes = await ai.models.generateContent({
      model: config.GEMINI_MODEL || 'gemini-3-flash-preview',
      contents: [
        {
          role: 'user',
          parts: [
            { text: prompt },
            { inlineData: { mimeType: 'image/jpeg', data: base64Image } },
          ],
        },
      ],
    });
    return gemRes.text?.trim() || null;
  } catch (err) {
    console.warn('⚠️ Gemini Visión falló:', err instanceof Error ? err.message : err);
    return null;
  }
}

async function analyzeImageWithOpenRouter(
  base64Image: string,
  prompt: string,
): Promise<string> {
  if (!config.OPENROUTER_API_KEY) {
    const gemText = await analyzeImageWithGeminiFallback(base64Image, prompt);
    return gemText || '⚠️ OPENROUTER_API_KEY no configurada: no puedo analizar la imagen.';
  }

  const url = 'https://openrouter.ai/api/v1/chat/completions';

  const payload = {
    model: config.DEFAULT_MODEL || 'google/gemini-2.5-flash',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          {
            type: 'image_url',
            image_url: { url: `data:image/jpeg;base64,${base64Image}` },
          },
        ],
      },
    ],
    temperature: 0.7,
    max_tokens: 1000,
  };

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://github.com/centinela-asistente',
        'X-Title': 'Centinela Asistente',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30_000),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'sin detalle');
      console.warn('⚠️ OpenRouter visión falló, intentando Gemini Visión:', response.status, errorText.slice(0, 150));
      const gemText = await analyzeImageWithGeminiFallback(base64Image, prompt);
      if (gemText) return gemText;
      return `⚠️ Error al analizar imagen (HTTP ${response.status}).`;
    }

    const data = (await response.json()) as any;
    const message = data.choices?.[0]?.message;
    if (!message || !message.content) {
      const gemText = await analyzeImageWithGeminiFallback(base64Image, prompt);
      return gemText || '⚠️ El modelo no devolvió análisis de imagen.';
    }

    return String(message.content);
  } catch (error) {
    console.error('❌ Excepción al analizar imagen:', error);
    const gemText = await analyzeImageWithGeminiFallback(base64Image, prompt);
    return gemText || '⚠️ Excepción inesperada al procesar la imagen.';
  }
}

/**
 * Analiza un video usando OpenRouter (extrae frames o usa descripción).
 * Por simplicidad, descargamos el video y pedimos al modelo que describa qué contiene.
 * @param videoPath Path local del video
 */
async function analyzeVideoWithOpenRouter(videoPath: string): Promise<string> {
  if (!config.OPENROUTER_API_KEY) {
    return '⚠️ OPENROUTER_API_KEY no configurada: no puedo analizar el video.';
  }

  // Por ahora, leemos el video como base64 (solo primeros frames conceptuales)
  // Los modelos de visión de texto-entrada pueden describir "lo que ven" en un video clave
  const imageBuffer = fs.readFileSync(videoPath);
  const base64Video = imageBuffer.toString('base64');

  const url = 'https://openrouter.ai/api/v1/chat/completions';

  const payload = {
    model: config.DEFAULT_MODEL || 'google/gemini-2.5-flash',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Describe detalladamente qué hay en este video. Qué personas, acciones, objetos y entorno aparecen. Sé conciso pero completo.' },
          {
            type: 'video',
            video: base64Video,
            // Algunos accept types permiten 'video', pero Gemini flash espera image;
            // incluimos como base64 embebido en mensaje de texto con descripción de petición.
          },
        ],
      },
    ],
    temperature: 0.7,
    max_tokens: 500,
  };

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://github.com/centinela-asistente',
        'X-Title': 'Centinela Asistente',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(60_000),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'sin detalle');
      console.error('❌ Error OpenRouter al analizar video:', response.status, errorText);
      return `⚠️ Error al analizar video (HTTP ${response.status}).`;
    }

    const data = (await response.json()) as any;
    const message = data.choices?.[0]?.message;
    if (!message || !message.content) {
      return '⚠️ El modelo no devolvió análisis de video.';
    }

    return String(message.content);
  } catch (error) {
    console.error('❌ Excepción al analizar video:', error);
    return '⚠️ Excepción inesperada al procesar el video.';
  }
}

// --- Handlers del bot ---

/** Envía la solicitud de permiso con botones Sí/No. */
async function sendConfirmationPrompt(ctx: Context, action: PendingAction): Promise<void> {
  await ctx.reply(formatConfirmationMessage(action), {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '✅ Ejecutar', callback_data: 'confirm:yes' },
          { text: '❌ Cancelar', callback_data: 'confirm:no' },
        ],
      ],
    },
  });
}

/** Si el error es una acción pendiente de permiso, la envía y devuelve true. */
async function handleActionError(ctx: Context, error: unknown): Promise<boolean> {
  if (error instanceof ConfirmationRequiredError) {
    await sendConfirmationPrompt(ctx, error.action);
    return true;
  }
  return false;
}

export function createTelegramBot(botToken: string = config.TELEGRAM_BOT_TOKEN): Bot<Context> {
  if (!botToken) {
    throw new Error('TELEGRAM_BOT_TOKEN es obligatorio para iniciar el bot.');
  }

  const bot = new Bot(botToken);

  // 0. Límite global de errores (indispensable en modo webhook donde bot.catch no se invoca)
  bot.use(async (ctx, next) => {
    try {
      await next();
    } catch (err) {
      console.error('❌ Error en handler de Telegram:', err);
      agentRegistry
        .audit(
          'telegram_handler_error',
          {
            userId: ctx.from?.id?.toString() || '0',
            error: err instanceof Error ? err.message : String(err),
          },
          'error',
        )
        .catch(() => {});
      if (ctx.chat?.id) {
        await ctx.reply('⚠️ Tuve un error interno procesando tu mensaje; intenta de nuevo.').catch(() => {});
      }
    }
  });

  // 1. Middleware de Lista Blanca (Seguridad primero)
  bot.use(whitelistMiddleware);

  // 2. Comandos Principales con Personalidad Venezolana Auténtica
  bot.command('start', async (ctx) => {
    const welcome = `🛡️ ¡Épale, Luis Guillermo! Habla Centinela\n\n` +
      `Tu asistente IA de confianza, activo 24/7 y operando fino en la nube con costo de $0.00 USD.\n\n` +
      `📌 Lo que podemos hacer de una:\n` +
      `- Mensajes de texto: Pregúntame lo que sea, planificamos código o resolvemos cualquier peo técnico.\n` +
      `- Notas de voz: Mándame un audio relajado y te lo transcribo al tiro con Groq Whisper.\n` +
      `- Respuestas con voz: Si activas /modo, te hablo de vuelta con nota de voz.\n` +
      `- Análisis visual: Pásame una foto o video y te canto la zona de qué hay ahí.\n` +
      `- Memoria persistente: Me acuerdo de todo lo que hablamos y lo guardo en Bloc de notas.\n` +
      `- Herramientas MCP: conectadas dinámicamente con GitHub, Supabase y n8n cloud.\n\n` +
      `⚙️ Comandos del sistema:\n` +
      `/status - Diagnóstico completo del sistema\n` +
      `/modo - Prender o apagar respuestas con audio\n` +
      `/pause - Freno de mano (pausar procesamiento)\n` +
      `/resume - Volver a la acción\n` +
      `/clear - Borrón y cuenta nueva en memoria\n` +
      `/help - Guía rápida de uso\n\n` +
      `¿Qué inventamos hoy, mi pana? Tírame la orden y le damos plomo.`;

    await ctx.reply(welcome);
  });

  bot.command('help', async (ctx) => {
    const help = `📖 Guía de Operación — Centinela\n\n` +
      `1. Mandados y tareas: Escríbeme cualquier orden o suelta una nota de voz con confianza.\n` +
      `2. Modo voz: Con /modo activas o desactivas que te responda hablando por audio.\n` +
      `3. Análisis visual: Sube cualquier foto o video y te digo con lujo de detalles qué se ve.\n` +
      `4. Control manual: Si necesitas frenar el bucle, dale /pause y cuando quieras seguir le das /resume.\n` +
      `5. Borrón y cuenta nueva: Escribe /clear para reiniciar la charla desde cero.\n` +
      `6. Diagnóstico: Con /status ves el modelo activo, la memoria y las herramientas activas.`;

    await ctx.reply(help);
  });

  bot.command('status', async (ctx) => {
    const userId = ctx.from?.id?.toString() || '0';
    const isVoice = userVoiceMode.get(userId) || false;
    const inCloud = isCloudEnvironment();
    const mcpTools = await mcpManager.listAllowedTools().catch(() => []);
    const hasGmail = hasActiveGmailConfig();
    const hasN8n = hasActiveN8nConfig();

    const statusMsg = `📊 Diagnóstico del Sistema Centinela\n\n` +
      `- Estado: ${isBotPaused ? '⏸️ Pausado (Modo manual activado)' : '▶️ 100% Activo'}\n` +
      `- Modo de operación: ${inCloud ? '☁️ Cloud Webhook 24/7' : '💻 Local Polling'}\n` +
      `- Plataforma: Node.js ${process.version} en ${process.platform}\n` +
      `- Modelo de lenguaje: ${config.DEFAULT_MODEL || config.GEMINI_MODEL}\n` +
      `- Transcripción de audio (STT): Groq Whisper (${config.GROQ_MODEL})\n` +
      `- Síntesis de voz (TTS): ${config.ELEVENLABS_API_KEY ? 'ElevenLabs activo' : 'Solo texto por ahora'}\n` +
      `- Memoria: ${config.DATABASE_PROVIDER.toUpperCase()}${inCloud ? ' (solo nube)' : ' + respaldo local'}\n` +
      `- Gmail: ${hasGmail ? (inCloud ? 'Conectado en la nube' : 'Conectado (local)') : 'Sin configurar en este entorno'}\n` +
      `- n8n Cloud: ${hasN8n ? 'Conectado' : 'Pendiente de configurar URL/token cloud'}\n` +
      `- Herramientas MCP activas: ${mcpTools.length}\n` +
      `- Modo de respuesta: ${isVoice ? '🎙️ Voz y texto prendido' : '💬 Solo texto'}\n` +
      `- Seguridad: Lista blanca activa (${config.ALLOWED_TELEGRAM_USER_ID.join(', ')})`;

    await ctx.reply(statusMsg);
  });

  bot.command('pause', async (ctx) => {
    isBotPaused = true;
    await ctx.reply('⏸️ Centinela pausado: Le metí freno de mano al agente, Luis Guillermo. No voy a procesar tareas automáticas hasta que me tires /resume.');
  });

  bot.command('resume', async (ctx) => {
    isBotPaused = false;
    await ctx.reply('▶️ ¡Activo otra vez! Centinela listo para la acción. ¿Qué hacemos ahora, Luis Guillermo?');
  });

  bot.command('modo', async (ctx) => {
    const userId = ctx.from?.id?.toString() || '0';
    const current = userVoiceMode.get(userId) || false;
    const nextState = !current;
    userVoiceMode.set(userId, nextState);

    await ctx.reply(
      nextState
        ? '🎙️ Modo voz prendido: Ahora te responderé con texto y te mando el audio también, mi pana.'
        : '💬 Modo texto activo: Te responderé solo por texto, fino.'
    );
  });

  bot.command('clear', async (ctx) => {
    const userId = ctx.from?.id?.toString() || '0';
    const memory = getMemoryStore();
    await memory.clearHistory(userId);
    await ctx.reply('🧹 Memoria reseteada, mi pana. Borrón y cuenta nueva, quedo activo para lo que venga.');
  });

  // 3. Receptor de Mensajes de Texto
  bot.on('message:text', async (ctx) => {
    const userId = ctx.from.id.toString();
    const userText = ctx.message.text;

    if (isBotPaused) {
      await ctx.reply('⏸️ Centinela está pausado actualmente. Envía /resume para reanudar el procesamiento automático.');
      return;
    }

    try {
      // 3.1. Confirmación de acciones: Sí/No antes de cualquier otra cosa.
      const pending = await getPendingAction(userId);
      if (pending) {
        if (isAffirmation(userText)) {
          const action = await takePendingAction(userId);
          if (action) {
            await ctx.replyWithChatAction('typing').catch(() => {});
            const output = await executeToolByName(action.tool, action.args, userId);
            await replyCleanInChunks(ctx, `✅ Ejecutado: ${action.summary}\n\n${output}`);
            return;
          }
        } else if (isNegation(userText)) {
          await clearPendingAction(userId);
          await ctx.reply('❌ Acción cancelada. No se ejecutó nada.');
          return;
        } else {
          await ctx.reply(
            `⏳ Tengo una acción pendiente: ${pending.summary}\n\nResponde "Sí" para ejecutarla o "No" para cancelarla.`,
          );
          return;
        }
      }

      // 3.2. Reporte del CRM bajo demanda, sin LLM: "revisa el CRM", "¿cuánto gané hoy?".
      const crmQuery = detectCrmReportRequest(userText);
      if (crmQuery) {
        await ctx.replyWithChatAction('typing').catch(() => {});
        const report = await answerCrmRequest(crmQuery);
        await replyCleanInChunks(ctx, report);
        return;
      }

      await ctx.replyWithChatAction('typing').catch(() => {});

      const response = await runAgenticLoop(userId, userText);
      const cleaned = await replyCleanInChunks(ctx, response);

      // Si el usuario tiene activo el modo voz y hay ElevenLabs configurado, sintetizar audio
      if (userVoiceMode.get(userId) && config.ELEVENLABS_API_KEY) {
        await ctx.replyWithChatAction('record_voice').catch(() => {});
        const voiceBuffer = await synthesizeSpeech(cleaned);
        if (voiceBuffer) {
          await ctx.replyWithVoice(new InputFile(voiceBuffer, 'centinela_respuesta.mp3'));
        }
      }
    } catch (error: any) {
      if (await handleActionError(ctx, error)) return;
      console.error('❌ Error al procesar mensaje de texto:', error);
      await ctx.reply(`⚠️ Error al responder: ${error?.message || 'Error desconocido'}`).catch(() => {});
    }
  });

  // 3.3. Botones de la solicitud de permiso.
  bot.callbackQuery(/^confirm:(yes|no)$/, async (ctx) => {
    const userId = ctx.from.id.toString();
    await ctx.answerCallbackQuery().catch(() => {});

    const action = await takePendingAction(userId);
    if (!action) {
      await ctx.reply('⚠️ No hay ninguna acción pendiente o ya caducó.');
      return;
    }

    if (ctx.match[1] === 'no') {
      await ctx
        .editMessageText('❌ Acción cancelada. No se ejecutó nada.')
        .catch(() => ctx.reply('❌ Acción cancelada. No se ejecutó nada.'));
      return;
    }

    await ctx.editMessageText(`⏳ Ejecutando: ${action.summary}`).catch(() => {});
    try {
      const output = await executeToolByName(action.tool, action.args, userId);
      await replyCleanInChunks(ctx, `✅ Acción ejecutada.\n\n${output}`);
    } catch (err) {
      await ctx.reply(`⚠️ Error al ejecutar la acción: ${err instanceof Error ? err.message : 'desconocido'}`);
    }
  });

  // 4. Receptor de Notas de Voz (Multimodal STT)
  bot.on('message:voice', async (ctx) => {
    const userId = ctx.from.id.toString();

    if (isBotPaused) {
      await ctx.reply('⏸️ Centinela está pausado actualmente. Envía /resume para reanudar el procesamiento automático.');
      return;
    }

    try {
      await ctx.replyWithChatAction('typing').catch(() => {});

      // Descargar archivo de voz de Telegram
      const file = await ctx.getFile();
      if (!file.file_path) {
        await ctx.reply('⚠️ No fue posible acceder al archivo de voz.');
        return;
      }

      const fileUrl = `https://api.telegram.org/file/bot${botToken}/${file.file_path}`;
      const tempDir = path.join(os.tmpdir(), 'centinela_audio');
      if (!fs.existsSync(tempDir)) {
        fs.mkdirSync(tempDir, { recursive: true });
      }

      const tempFilePath = path.join(tempDir, `${file.file_id}.ogg`);

      // Descargar stream a archivo local temporal
      await new Promise<void>((resolve, reject) => {
        const fileStream = fs.createWriteStream(tempFilePath);
        https.get(fileUrl, (response) => {
          response.pipe(fileStream);
          fileStream.on('finish', () => {
            fileStream.close();
            resolve();
          });
          fileStream.on('error', reject);
        }).on('error', reject);
      });

      // Transcribir audio con Groq Whisper
      const transcription = await transcribeAudio(tempFilePath);

      // Limpiar archivo temporal
      try {
        fs.unlinkSync(tempFilePath);
      } catch (_) {}

      if (!transcription) {
        await ctx.reply('⚠️ No se detectó voz clara o la nota de audio estaba vacía.');
        return;
      }

      // Notificar transcripción al usuario
      await ctx.reply(`🎙️ Escuchado: "${transcription}"`);

      // Procesar en el bucle agéntico
      await ctx.replyWithChatAction('typing').catch(() => {});
      const agentResponse = await runAgenticLoop(userId, transcription);
      const cleaned = await replyCleanInChunks(ctx, agentResponse);

      // Síntesis de voz de respuesta (siempre que se hable por audio o modo voz activo)
      if (config.ELEVENLABS_API_KEY) {
        await ctx.replyWithChatAction('record_voice').catch(() => {});
        const voiceBuffer = await synthesizeSpeech(cleaned);
        if (voiceBuffer) {
          await ctx.replyWithVoice(new InputFile(voiceBuffer, 'centinela_respuesta.mp3'));
        }
      }
    } catch (error: any) {
      if (await handleActionError(ctx, error)) return;
      console.error('❌ Error al procesar nota de voz:', error);
      await ctx.reply(`⚠️ Error al procesar audio: ${error?.message || 'Error desconocido'}`).catch(() => {});
    }
  });

  // 5. Receptor de FOTOS — Análisis visual con OpenRouter
  bot.on('message:photo', async (ctx) => {
    const userId = ctx.from.id.toString();

    if (isBotPaused) {
      await ctx.reply('⏸️ Centinela está pausado actualmente. Envía /resume para reanudar el procesamiento automático.');
      return;
    }

    try {
      await ctx.replyWithChatAction('typing').catch(() => {});

      // Telegram envía fotos como array de tamaños; tomamos el de mayor resolución
      const photo = ctx.message.photo[ctx.message.photo.length - 1];
      const file = await ctx.getFile();
      if (!file.file_path) {
        await ctx.reply('⚠️ No fue posible acceder a la foto.');
        return;
      }

      const fileUrl = `https://api.telegram.org/file/bot${botToken}/${file.file_path}`;
      const memory = getMemoryStore();
      await memory.setMemory(userId, 'system:lastPhotoPath', file.file_path);

      const caption = ctx.message.caption?.trim();
      if (caption) {
        const response = await runAgenticLoop(
          userId,
          `[El usuario envió una foto por Telegram con esta instrucción]: ${caption}`,
        );
        await replyCleanInChunks(ctx, response);
        return;
      }

      const tempDir = path.join(os.tmpdir(), 'centinela_images');
      if (!fs.existsSync(tempDir)) {
        fs.mkdirSync(tempDir, { recursive: true });
      }

      const tempFilePath = path.join(tempDir, `${photo.file_id}.jpg`);

      // Descargar la foto
      await downloadTelegramFile(fileUrl, tempFilePath);

      // Convertir a base64 para el modelo
      const base64Image = await imageToBase64(tempFilePath);

      // Prompt de análisis visual
      const prompt = 'Analiza esta imagen y describe: qué objetos, personas, acciones, texto y entorno aparecen. Sé conciso pero completo en español.';

      // Enviar al modelo OpenRouter
      await ctx.reply('🔍 Analizando imagen con OpenRouter... (puede tardar unos segundos)');

      const analysis = await analyzeImageWithOpenRouter(base64Image, prompt);

      // Limpiar archivo temporal
      try {
        fs.unlinkSync(tempFilePath);
      } catch (_) {}

      // Mostrar resultado
      if (analysis.startsWith('⚠️') || analysis.startsWith('❌')) {
        await ctx.reply(analysis);
      } else {
        await replyCleanInChunks(ctx, `📸 Análisis de la imagen:\n${analysis}`);
      }
    } catch (error: any) {
      if (await handleActionError(ctx, error)) return;
      console.error('❌ Error al procesar foto:', error);
      await ctx.reply(`⚠️ Error al procesar la foto: ${error?.message || 'Error desconocido'}`).catch(() => {});
    }
  });

  // 6. Receptor de VIDEOS — Análisis visual con OpenRouter
  bot.on('message:video', async (ctx) => {
    const userId = ctx.from.id.toString();

    if (isBotPaused) {
      await ctx.reply('⏸️ Centinela está pausado actualmente. Envía /resume para reanudar el procesamiento automático.');
      return;
    }

    try {
      await ctx.replyWithChatAction('typing').catch(() => {});

      const video = ctx.message.video;
      const file = await ctx.getFile();
      if (!file.file_path) {
        await ctx.reply('⚠️ No fue posible acceder al video.');
        return;
      }

      const fileUrl = `https://api.telegram.org/file/bot${botToken}/${file.file_path}`;
      const tempDir = path.join(os.tmpdir(), 'centinela_videos');
      if (!fs.existsSync(tempDir)) {
        fs.mkdirSync(tempDir, { recursive: true });
      }

      const tempFilePath = path.join(tempDir, `${video.file_id}.mp4`);

      // Descargar el video
      await downloadTelegramFile(fileUrl, tempFilePath);

      // Analizar video con OpenRouter
      await ctx.reply('🔍 Analizando video con OpenRouter... (puede tardar unos segundos)');

      const analysis = await analyzeVideoWithOpenRouter(tempFilePath);

      // Limpiar archivo temporal
      try {
        fs.unlinkSync(tempFilePath);
      } catch (_) {}

      // Mostrar resultado
      if (analysis.startsWith('⚠️') || analysis.startsWith('❌')) {
        await ctx.reply(analysis);
      } else {
        await replyCleanInChunks(ctx, `📹 Análisis del video:\n${analysis}`);
      }
    } catch (error: any) {
      if (await handleActionError(ctx, error)) return;
      console.error('❌ Error al procesar video:', error);
      await ctx.reply(`⚠️ Error al procesar el video: ${error?.message || 'Error desconocido'}`).catch(() => {});
    }
  });

  // Manejo global de errores en grammY
  bot.catch(async (err) => {
    console.error('❌ Error no capturado en Telegram Bot:', err.error);
    if (err.ctx?.chat?.id) {
      await err.ctx.reply('⚠️ Tuve un error interno procesando tu mensaje; intenta de nuevo.').catch(() => {});
    }
  });

  return bot;
}