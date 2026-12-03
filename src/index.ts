import https from 'node:https';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { webhookCallback } from 'grammy';
import { config, isConfigValid, missingRequired } from './config/env.js';
import { createTelegramBot } from './telegram/bot.js';
import { getMemoryStore } from './memory/memory.js';
import { runAgenticLoop } from './agent/loop.js';
import { checkNewUnreadEmailsAndNotify } from './tools/gmail_tools.js';

// utils
function cleanFormatting(text: string): string {
  if (!text) return '';
  return text
    .replace(/\*\*/g, '')
    .replace(/^\s*\*\s+/gm, '- ')
    .replace(/\*/g, '')
    .trim();
}

// --- Tarea autónoma en segundo plano ---
/**
 * Ejecuta tareas periódicas de autonomía mientras el bot está activo.
 * Se ejecuta cada intervalo configurable y solo interactúa con el usuario
 * autorizado (whitelist).
 */
async function runAutonomousRoutine(memory: ReturnType<typeof getMemoryStore>) {
  const AUTHORIZED_IDS = config.ALLOWED_TELEGRAM_USER_ID;

  // 1. Al iniciar: saludo proactivo (solo primera vez al arrancar)
  // Usar memory.getMemory (el interfaz IMemoryStore usa getMemory, no get)
  const firstAuthorizedId = AUTHORIZED_IDS[0];
  const firstRunKey = 'autonomous:firstRun';
  const firstRunDone = await memory.getMemory(firstAuthorizedId || '0', firstRunKey);
  if (!firstRunDone) {
    const welcome = `🛡️ *Centinela Autónomo Activo*\n\n` +
      `Soy Centinela, tu agente IA soberano. Estoy operando en la nube gratuita ($0.00 USD).\n\n` +
      `📋 *Estado actual:*` +
      `\n• Memoria: ${config.DATABASE_PROVIDER.toUpperCase()} (` + (config.DATABASE_PROVIDER === 'memory' ? 'RAM' : 'Supabase') + `)` +
      `\n• Modelo: ${config.DEFAULT_MODEL || config.GEMINI_MODEL}` +
      `\n• Whitelist: ${AUTHORIZED_IDS.length} ID(s) autorizado(s)` +
      `\n• Chequeos de salud: cada 5 minutos`;

    // Registrar en consola (enviar por Telegram requiere el bot instance ya en ejecución)
    console.log(`[Autonomía] Primer arranque: mensaje de bienvenida para usuario ${firstAuthorizedId}`);
    // Guardar en KV usando memory.setMemory (interfaz: 3 args, persistencia interna)
    await memory.setMemory(firstAuthorizedId || '0', firstRunKey, '1');
  }

  // 2. Chequeo de salud cada 5 minutos
  //    Valida que las APIs clave respondan y registra issues en consola
  const healthCheckInterval = 5 * 60 * 1000; // 5 min
  setInterval(async () => {
    const healthIssues: string[] = [];

    // Verificar OPENROUTER_API_KEY configurada
    if (!config.OPENROUTER_API_KEY) {
      healthIssues.push('❌ OPENROUTER_API_KEY no configurada en .env');
    }

    // Verificar TELEGRAM_BOT_TOKEN
    if (!config.TELEGRAM_BOT_TOKEN) {
      healthIssues.push('❌ TELEGRAM_BOT_TOKEN ausente en .env');
    }

    // Verificar memoria: intentar leer historial del usuario autorizado
    try {
      const userId = AUTHORIZED_IDS[0];
      if (userId) {
        const hist = await memory.getHistory(userId, 3);
        if (hist.length === 0) {
          healthIssues.push('⚠️ Sin historial de conversación en esta sesión');
        }
      }
    } catch {
      healthIssues.push('⚠️ No se pudo leer el historial de memoria');
    }

    // Si hay problemas, registrarlos en consola (no enviar por Telegram para evitar spam)
    // El usuario puede usar /status para diagnóstico completo
    if (healthIssues.length > 0) {
      console.log(`[Autonomía → Salud] ${healthIssues.join(' | ')}`);
    }

    // Revisar si hay correos nuevos en Gmail y avisar por urgencia en Telegram
    await checkNewUnreadEmailsAndNotify(memory);
  }, healthCheckInterval);

  // 3. Resumen de memoria cada 30 minutos
  //    Registra cuántos mensajes hay en el historial actual (solo consola, sin spam)
  const summaryInterval = 30 * 60 * 1000; // 30 min
  setInterval(async () => {
    const userId = AUTHORIZED_IDS[0];
    if (!userId) return;

    try {
      const history = await memory.getHistory(userId, 20); // últimos 20 mensajes
      if (history.length === 0) return; // Nada que resumir

      // Contar mensajes de usuario en el historial
      const userMessages = history.filter((m) => m.role === 'user').length;

      // Si hubo muchas intervenciones, registrar resumen en consola
      if (userMessages >= 3) {
        console.log(`[Autonomía → Resumen] Sesión tiene ${userMessages} mensajes (últimos ${history.length} total)`);
      }
    } catch (error: any) {
      console.error('❌ Error en resumen autónomo:', error.message);
    }
  }, summaryInterval);
}

// --- Función principal de arranque ---

export async function bootstrap() {
  console.log('================================================================');
  console.log('🛡️  CENTINELA — AGENTE AUTÓNOMO DE INTELIGENCIA ARTIFICIAL');
  console.log('================================================================');
  console.log(`• Entorno: Node.js ${process.version} (${process.platform})`);
  console.log(`• Directorio: ${process.cwd()}`);
  console.log(`• Arquitectura: Cloud Free-Tier ($0.00 USD)`);
  console.log(`• Coordinación: AntiGravity CLI + OpenCode (Obsidian Memory Bank)`);
  console.log('----------------------------------------------------------------');

  // Inicializar capa de memoria híbrida persistente
  const memory = getMemoryStore();

  if (!config.TELEGRAM_BOT_TOKEN) {
    console.error('❌ TELEGRAM_BOT_TOKEN es obligatorio en .env para iniciar.');
    process.exit(1);
  }

  // Fail-closed: sin whitelist no se arranca. Nunca auto-registrar al primero que escriba.
  if (config.ALLOWED_TELEGRAM_USER_ID.length === 0) {
    console.error('❌ ALLOWED_TELEGRAM_USER_ID está vacío: el bot no arranca sin whitelist.');
    console.error('   Añade tu ID numérico de Telegram en .env y vuelve a ejecutar.');
    process.exit(1);
  }

  console.log(`\n🚀 Iniciando Centinela en Telegram...`);
  console.log(`🔒 IDs Autorizados en Whitelist: ${config.ALLOWED_TELEGRAM_USER_ID.join(', ')}`);

  console.log(`🧠 Inferencia LLM: ${config.DEFAULT_MODEL || config.GEMINI_MODEL}`);
  console.log(`🎙️  STT Transcriptor: Groq Whisper (${config.GROQ_MODEL})`);
  console.log(`🔊 TTS Sintetizador: ${config.ELEVENLABS_API_KEY ? 'ElevenLabs Habilitado' : 'Desactivado (Solo Texto)'}`);

  const bot = createTelegramBot();

  // --- Servidor de diagnóstico (HTTPS en local, HTTP plano detrás del proxy de nube) ---
  const healthPort = Number(process.env.PORT || config.PORT || 7860);

  // Carga de opciones TLS desde el almacén de certificados (opcional en producción cloud)
  const getTlsOptions = (): https.ServerOptions | null => {
    const pfxPath = path.resolve(process.cwd(), 'certs', 'server.pfx');
    if (fs.existsSync(pfxPath)) {
      return {
        pfx: fs.readFileSync(pfxPath),
        passphrase: 'centinela123',
      };
    }
    const fallbackPath = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '../certs/server.pfx');
    if (fs.existsSync(fallbackPath)) {
      return {
        pfx: fs.readFileSync(fallbackPath),
        passphrase: 'centinela123',
      };
    }
    return null;
  };

  const tlsOptions = getTlsOptions();

  // Detección de nube: NODE_ENV=production (Dockerfile) o marcadores del proveedor.
  const isCloudProd =
    config.NODE_ENV === 'production' ||
    !!process.env.SPACE_ID ||
    !!process.env.RENDER ||
    !!process.env.FLY_APP_NAME ||
    !!process.env.KOYEB_APP_NAME ||
    process.env.CENTINELA_TLS === '0';

  const webhookSecret = crypto
    .createHmac('sha256', config.TELEGRAM_BOT_TOKEN)
    .update('centinela-webhook')
    .digest('hex')
    .slice(0, 32);

  const webhookHandler = isCloudProd
    ? webhookCallback(bot, 'http', {
        secretToken: webhookSecret,
        onTimeout: 'return',
        timeoutMilliseconds: 9000,
      })
    : null;

  // Handler unificado de peticiones de diagnóstico, salud y Webhook de Telegram
  const healthHandler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    if (webhookHandler && req.method === 'POST' && req.url === '/telegram-webhook') {
      webhookHandler(req, res).catch((err) => {
        console.error('❌ Error procesando webhook de Telegram:', err);
        if (!res.headersSent) {
          res.writeHead(500);
          res.end();
        }
      });
      return;
    }

    if (req.url === '/' || req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'ok',
        agent: 'Centinela',
        uptime: Math.floor(process.uptime()),
        tls: !isCloudProd,
        protocol: isCloudProd ? 'http' : 'https',
        runtime: isCloudProd ? 'cloud' : 'local',
        telegramMode: isCloudProd ? 'webhook' : 'polling',
      }));
    } else {
      res.writeHead(404);
      res.end();
    }
  };

  if (!isCloudProd && !tlsOptions) {
    throw new Error('Certificado TLS (certs/server.pfx) requerido en modo local HTTPS.');
  }

  const healthServer = isCloudProd
    ? http.createServer(healthHandler)
    : https.createServer(tlsOptions!, healthHandler);

  const secondaryPort = healthPort === 7860 ? 7861 : (healthPort + 1);
  const secondaryServer: http.Server | https.Server | null = isCloudProd
    ? (tlsOptions ? https.createServer(tlsOptions, healthHandler) : null)
    : http.createServer((req, res) => {
        const host = req.headers.host?.split(':')[0] || 'localhost';
        res.writeHead(301, { Location: `https://${host}:${healthPort}${req.url || '/'}` });
        res.end();
      });

  healthServer.listen(healthPort, '0.0.0.0', () => {
    if (isCloudProd) {
      console.log(`🌐 Servidor Cloud HTTP de salud activo en puerto ${healthPort} (proxy HTTPS externo)`);
    } else {
      console.log(`🔒 Servidor HTTPS de diagnóstico activo en puerto ${healthPort} (TLS activado)`);
      console.log(`   Acceso local: https://localhost:${healthPort}/health`);
    }
  });

  if (secondaryServer) {
    secondaryServer.listen(secondaryPort, '0.0.0.0', () => {
      if (isCloudProd) {
        console.log(`🔒 Servidor HTTPS interno activo en puerto ${secondaryPort}`);
      } else {
        console.log(`🔄 Redireccionador HTTP → HTTPS activo en puerto ${secondaryPort}`);
      }
    });
  }

  if (isCloudProd) {
    const baseUrl = (process.env.RENDER_EXTERNAL_URL || 'https://centinela-asistente.onrender.com').replace(/\/$/, '');
    const webhookUrl = `${baseUrl}/telegram-webhook`;
    await bot.init();
    await bot.api.setWebhook(webhookUrl, {
      secret_token: webhookSecret,
      drop_pending_updates: false,
    });
    console.log(`\n✅ Centinela en línea (Webhook Cloud) como @${bot.botInfo.username}`);
    console.log(`🔗 Webhook registrado en: ${webhookUrl}`);
  } else {
    bot.start({
      onStart: (botInfo) => {
        console.log(`\n✅ Centinela en línea y escuchando activamente como @${botInfo.username}`);
        console.log(`📲 Abre Telegram y envía /start a @${botInfo.username} para comenzar.`);
      },
    });
  }

  // --- NUEVO: Iniciar rutina autónoma después de que el bot está listo ---
  runAutonomousRoutine(memory).catch((err) => {
    console.error('⚠️ Error al iniciar rutina autónoma (no bloquea el bot):', err);
  });

  const shutdown = async () => {
    console.log('\n🛑 Deteniendo Centinela de forma segura...');
    healthServer.close();
    secondaryServer?.close();
    await bot.stop();
    process.exit(0);
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

// Ejecutar arranque
bootstrap().catch((err) => {
  console.error('❌ Error fatal al arrancar Centinela:', err);
  process.exit(1);
});