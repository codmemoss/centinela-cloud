import https from 'node:https';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { webhookCallback } from 'grammy';
import { config, isCloudEnvironment, isConfigValid, missingRequired } from './config/env.js';
import { createTelegramBot, splitMessageChunks } from './telegram/bot.js';
import { getMemoryStore } from './memory/memory.js';
import { runAgenticLoop } from './agent/loop.js';
import { checkNewUnreadEmailsAndNotify } from './tools/gmail_tools.js';
import { mcpManager } from './mcp/manager.js';
import { agentRegistry } from './agents/registry.js';
import { deliverProfitAlert } from './services/crm_alerts.js';
import { buildProfitReport } from './services/reports.js';
import { runNotificationCycle, startNotificationScheduler } from './services/notification_policy.js';

// utils
function cleanFormatting(text: string): string {
  if (!text) return '';
  return text
    .replace(/\*\*/g, '')
    .replace(/^\s*\*\s+/gm, '- ')
    .replace(/\*/g, '')
    .trim();
}

function isValidSharedSecret(provided: string | string[] | undefined, expected: string): boolean {
  const token = Array.isArray(provided) ? provided[0] : provided;
  if (!token) return false;
  const a = Buffer.from(token, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function readJsonBody(req: http.IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        reject(Object.assign(new Error('Payload demasiado grande'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch {
        reject(Object.assign(new Error('JSON inválido'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

// --- Tarea autónoma en segundo plano ---
/**
 * Ejecuta tareas periódicas de autonomía mientras el bot está activo.
 * Se ejecuta cada intervalo configurable y solo interactúa con el usuario
 * autorizado (whitelist).
 */
async function runAutonomousRoutine(
  memory: ReturnType<typeof getMemoryStore>,
  ensureWebhook?: () => Promise<void>,
) {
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

    // Auto-reparar webhook en modo nube por si alguna instancia externa lo borró
    if (ensureWebhook) {
      await ensureWebhook().catch((err) => {
        console.warn('⚠️ [Webhook Self-Heal] No se pudo verificar/reparar el webhook:', err);
      });
    }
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

  const isCloudProd = isCloudEnvironment();
  const localDedicatedToken = config.TELEGRAM_LOCAL_BOT_TOKEN?.trim();
  const activeBotToken = isCloudProd ? config.TELEGRAM_BOT_TOKEN : (localDedicatedToken || config.TELEGRAM_BOT_TOKEN);

  console.log(`\n🚀 Iniciando Centinela en Telegram (${isCloudProd ? 'Cloud Webhook 24/7' : 'Local'})...`);
  console.log(`🔒 IDs Autorizados en Whitelist: ${config.ALLOWED_TELEGRAM_USER_ID.join(', ')}`);

  console.log(`🧠 Inferencia LLM: ${config.DEFAULT_MODEL || config.GEMINI_MODEL}`);
  console.log(`🎙️  STT Transcriptor: Groq Whisper (${config.GROQ_MODEL})`);
  console.log(`🔊 TTS Sintetizador: ${config.ELEVENLABS_API_KEY ? 'ElevenLabs Habilitado' : 'Desactivado (Solo Texto)'}`);

  const bot = createTelegramBot(activeBotToken);

  // --- Servidor de diagnóstico (HTTPS en local, HTTP plano detrás del proxy de nube) ---
  const healthPort = Number(process.env.PORT || config.PORT || 7860);

  // Carga de opciones TLS desde el almacén de certificados (solo en local)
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

  const tlsOptions = isCloudProd ? null : getTlsOptions();

  const webhookSecret = crypto
    .createHmac('sha256', config.TELEGRAM_BOT_TOKEN)
    .update('centinela-webhook')
    .digest('hex')
    .slice(0, 32);

  const cloudBaseUrl = (config.RENDER_EXTERNAL_URL || 'https://centinela-asistente.onrender.com').replace(/\/$/, '');
  const cloudWebhookUrl = `${cloudBaseUrl}/telegram-webhook`;
  let lastWebhookCheckMs = 0;

  const ensureCloudWebhook = async (force = false): Promise<void> => {
    if (!isCloudProd) return;
    const now = Date.now();
    if (!force && now - lastWebhookCheckMs < 5 * 60 * 1000) return;
    lastWebhookCheckMs = now;
    const info = await bot.api.getWebhookInfo();
    if (info.url !== cloudWebhookUrl) {
      await bot.api.setWebhook(cloudWebhookUrl, {
        secret_token: webhookSecret,
        drop_pending_updates: false,
      });
      console.log(`🔧 [Webhook Self-Heal] Webhook restaurado en ${cloudWebhookUrl}`);
    }
  };

  const webhookHandler = isCloudProd
    ? webhookCallback(bot, 'http', {
        secretToken: webhookSecret,
        onTimeout: 'return',
        timeoutMilliseconds: 9000,
      })
    : null;

  // Handler unificado de peticiones de diagnóstico, salud, eventos n8n y Webhook de Telegram
  const healthHandler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    const reqPath = (req.url || '/').split('?')[0];

    if (webhookHandler && req.method === 'POST' && reqPath === '/telegram-webhook') {
      webhookHandler(req, res).catch((err) => {
        console.error('❌ Error procesando webhook de Telegram:', err);
        if (!res.headersSent) {
          res.writeHead(500);
          res.end();
        }
      });
      return;
    }

    if (req.method === 'POST' && (reqPath === '/n8n-event' || reqPath === '/agent-event')) {
      const isAgentRoute = reqPath === '/agent-event';
      const providedHeader = req.headers['x-centinela-secret'];
      const providedSecret = Array.isArray(providedHeader) ? providedHeader[0] : (providedHeader || '');
      const n8nSecret = config.N8N_WEBHOOK_SECRET?.trim() || '';

      if (!providedSecret) {
        if (!n8nSecret && !isAgentRoute) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'N8N_WEBHOOK_SECRET no configurado' }));
          return;
        }
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'No autorizado' }));
        return;
      }

      readJsonBody(req)
        .then(async (payload) => {
          const agentName = typeof payload.agent === 'string' ? payload.agent.trim() : '';
          let authorizedSource = 'n8n';
          let secretMatches = Boolean(n8nSecret && isValidSharedSecret(providedSecret, n8nSecret));

          if (!secretMatches && isAgentRoute && providedSecret) {
            const matchedAgent = await agentRegistry.findAuthorizedAgentBySecret(providedSecret, agentName || undefined);
            if (matchedAgent) {
              secretMatches = true;
              authorizedSource = `${matchedAgent.displayName} (${matchedAgent.name})`;
            }
          }

          if (!secretMatches) {
            if (!n8nSecret && !isAgentRoute) {
              res.writeHead(503, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false, error: 'N8N_WEBHOOK_SECRET no configurado' }));
              return;
            }
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'No autorizado' }));
            return;
          }

          const requestedId = typeof payload.chatId === 'string' ? payload.chatId.trim() : '';
          const targetId =
            requestedId && config.ALLOWED_TELEGRAM_USER_ID.includes(requestedId)
              ? requestedId
              : config.ALLOWED_TELEGRAM_USER_ID[0];

          if (!targetId) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Sin destinatario autorizado' }));
            return;
          }

          const mode = payload.mode === 'agent' ? 'agent' : 'notify';
          const title = typeof payload.title === 'string' ? cleanFormatting(payload.title) : '';
          const rawMessage =
            typeof payload.message === 'string'
              ? payload.message
              : typeof payload.prompt === 'string'
                ? payload.prompt
                : '';
          const bodyText = cleanFormatting(rawMessage);

          if (!bodyText) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Falta el campo message o prompt' }));
            return;
          }

          let finalMessage = title ? `${title}\n\n${bodyText}` : bodyText;
          if (mode === 'agent') {
            const prefix = isAgentRoute ? `Reporte del agente ${agentName || authorizedSource}` : 'Evento automático desde n8n';
            finalMessage = cleanFormatting(await runAgenticLoop(targetId, `[${prefix}] ${finalMessage}`));
          } else if (isAgentRoute && agentName) {
            finalMessage = `🤖 [${agentName}]\n${finalMessage}`;
          }

          await agentRegistry.audit('inbound_event', {
            route: reqPath,
            source: agentName || authorizedSource,
            mode,
            targetId,
          });

          const chunks = splitMessageChunks(finalMessage, 4000);
          for (const chunk of chunks.length > 0 ? chunks : [finalMessage.slice(0, 4000)]) {
            await bot.api.sendMessage(targetId, chunk);
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, mode, targetId }));
        })
        .catch((err: unknown) => {
          const status =
            err && typeof err === 'object' && 'statusCode' in err && typeof (err as any).statusCode === 'number'
              ? (err as any).statusCode
              : 500;
          const message = err instanceof Error ? err.message : 'Error procesando evento entrante';
          if (!res.headersSent) {
            res.writeHead(status, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: message }));
          }
        });
      return;
    }

    // Webhook determinista de ganancias: CRM/Supabase -> Centinela -> Telegram.
    // No pasa por el LLM ni por Gmail: plantilla fija y respuesta en < 2 s.
    if (req.method === 'POST' && (reqPath === '/webhooks/profit' || reqPath === '/api/webhooks/centinela')) {
      const providedHeader = req.headers['x-centinela-secret'];
      const providedSecret = Array.isArray(providedHeader) ? providedHeader[0] : (providedHeader || '');
      if (!isValidSharedSecret(providedSecret, config.CENTINELA_SHARED_SECRET)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'SECRETO_INVALIDO' }));
        return;
      }

      readJsonBody(req, 32 * 1024)
        .then(async (body) => {
          const startedAt = Date.now();
          const force = !isCloudProd && (req.url || '').includes('force=1');
          const result = await deliverProfitAlert(body, force);
          console.log(
            `[Alerta ganancia] delivered=${result.delivered} latency=${result.latencyMs}ms reason=${result.reason ?? 'ok'}`,
          );
          res.writeHead(result.ok ? 200 : 502, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              ok: result.ok,
              delivered: result.delivered,
              event_type: 'PROFIT_RECORDED',
              latency_ms: Date.now() - startedAt,
              message_id: result.messageId ?? null,
              reason: result.reason ?? null,
            }),
          );
        })
        .catch((err: unknown) => {
          const status =
            err && typeof err === 'object' && 'statusCode' in err && typeof (err as any).statusCode === 'number'
              ? (err as any).statusCode
              : 500;
          if (!res.headersSent) {
            res.writeHead(status, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'PROFIT_ALERT_ERROR' }));
          }
        });
      return;
    }

    // Reporte de ganancias bajo demanda: GET /reports/profit?period=month&group_by=day
    if (req.method === 'GET' && reqPath === '/reports/profit') {
      const url = new URL(req.url || '/', 'http://localhost');
      const providedHeader = req.headers['x-centinela-secret'];
      const providedSecret =
        (Array.isArray(providedHeader) ? providedHeader[0] : providedHeader) || url.searchParams.get('secret') || '';
      if (!isValidSharedSecret(providedSecret, config.CENTINELA_SHARED_SECRET)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'SECRETO_INVALIDO' }));
        return;
      }

      buildProfitReport({
        period: (url.searchParams.get('period') as any) || undefined,
        days: Number(url.searchParams.get('days')) || undefined,
        from: url.searchParams.get('from') || undefined,
        to: url.searchParams.get('to') || undefined,
        orderId: url.searchParams.get('order_id') || undefined,
        groupBy: (url.searchParams.get('group_by') as any) || undefined,
      })
        .then((report) => {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: report.ok, window: report.window.label, totals: report.totals, text: report.text }));
        })
        .catch(() => {
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'REPORT_ERROR' }));
          }
        });
      return;
    }

    // Dispara el digest (y la revisión de umbrales) bajo demanda.
    if (req.method === 'POST' && reqPath === '/reports/digest') {
      const url = new URL(req.url || '/', 'http://localhost');
      const providedHeader = req.headers['x-centinela-secret'];
      const providedSecret = Array.isArray(providedHeader) ? providedHeader[0] : (providedHeader || '');
      if (!isValidSharedSecret(providedSecret, config.CENTINELA_SHARED_SECRET)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'SECRETO_INVALIDO' }));
        return;
      }

      const force = url.searchParams.get('force') === '1';
      runNotificationCycle(force)
        .then((result) => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        })
        .catch((err: unknown) => {
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : 'DIGEST_ERROR' }));
          }
        });
      return;
    }

    if (reqPath === '/' || reqPath === '/health') {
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
  const secondaryServer: http.Server | null = isCloudProd
    ? null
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
      console.log(`🔄 Redireccionador HTTP → HTTPS activo en puerto ${secondaryPort}`);
    });
  }

  let pollingStarted = false;
  if (isCloudProd) {
    await bot.init();
    await ensureCloudWebhook(true);
    console.log(`\n✅ Centinela en línea (Webhook Cloud 24/7) como @${bot.botInfo.username}`);
    console.log(`🔗 Webhook registrado en: ${cloudWebhookUrl}`);
  } else {
    const usingDedicatedLocalBot = Boolean(localDedicatedToken);
    let canStartPolling = true;
    if (!usingDedicatedLocalBot) {
      try {
        const wh = await bot.api.getWebhookInfo();
        if (wh.url && config.ALLOW_LOCAL_WEBHOOK_OVERRIDE !== 'true') {
          canStartPolling = false;
          console.warn(
            `⚠️ [Protección 24/7] El bot ya tiene webhook activo en "${wh.url}". No se iniciará polling local para evitar dejar el bot muerto al apagar la PC.`,
          );
          console.warn(
            '   Usa TELEGRAM_LOCAL_BOT_TOKEN en .env (segundo bot para PC) o ALLOW_LOCAL_WEBHOOK_OVERRIDE=true si quieres tomar control temporal en local.',
          );
        }
      } catch (err) {
        console.warn('⚠️ No se pudo consultar getWebhookInfo antes de polling:', err);
      }
    }

    if (canStartPolling) {
      pollingStarted = true;
      bot.start({
        onStart: (botInfo) => {
          console.log(`\n✅ Centinela en línea (Polling Local) como @${botInfo.username}`);
          console.log(`📲 Abre Telegram y envía /start a @${botInfo.username} para comenzar.`);
        },
      }).catch((err) => {
        console.error('❌ El polling local de Telegram se detuvo:', err instanceof Error ? err.message : err);
      });
    }
  }

  // --- NUEVO: Pre-calentar MCP e iniciar rutina autónoma después de que el bot está listo ---
  mcpManager.init().catch((err) => {
    console.warn('⚠️ Error al pre-calentar MCP:', err);
  });
  runAutonomousRoutine(memory, isCloudProd ? () => ensureCloudWebhook(false) : undefined).catch((err) => {
    console.error('⚠️ Error al iniciar rutina autónoma (no bloquea el bot):', err);
  });

  // Reporte general cada 5 h + alertas de umbral (una sola vez por umbral).
  startNotificationScheduler();

  const shutdown = async () => {
    console.log('\n🛑 Deteniendo Centinela de forma segura...');
    healthServer.close();
    secondaryServer?.close();
    if (pollingStarted) {
      await bot.stop();
    }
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