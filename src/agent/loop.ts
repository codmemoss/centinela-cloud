import { GoogleGenAI } from '@google/genai';
import { config, getActiveN8nBaseUrl, hasActiveGmailConfig } from '../config/env.js';
import { getMemoryStore } from '../memory/memory.js';
import {
  chatCompletion,
  groqChatCompletion,
  generateCompletion,
  buildSystemPrompt,
  AnyMessage,
  ChatMessage,
  ToolSchema,
} from '../services/ai.js';
import { mcpManager } from '../mcp/manager.js';
import { memoryTools } from '../tools/memory_tools.js';
import { skillTools } from '../tools/skill_tools.js';
import { telegramTools } from '../tools/telegram_tools.js';
import { imageTools } from '../tools/image_tools.js';
import { gmailTools } from '../tools/gmail_tools.js';
import { n8nTools } from '../tools/n8n_tools.js';
import { orchestratorTools } from '../tools/orchestrator_tools.js';
import { crmTools } from '../tools/crm_tools.js';
import { savePendingAction, toolRequiresConfirmation, type PendingAction } from '../services/confirmations.js';
import { verifyActionArgs } from '../services/verification.js';
import type { ToolDefinition } from '../tools/types.js';

function getActiveLocalTools(): ToolDefinition[] {
  const base: ToolDefinition[] = [
    ...memoryTools,
    ...skillTools,
    ...telegramTools,
    ...imageTools,
    ...orchestratorTools,
    // CRM/Supabase siempre disponible: es la fuente de verdad de ganancias.
    ...crmTools,
  ];
  if (hasActiveGmailConfig()) {
    base.push(...gmailTools);
  }
  if (getActiveN8nBaseUrl()) {
    if (config.N8N_API_KEY?.trim()) {
      base.push(...n8nTools);
    } else {
      base.push(...n8nTools.filter((t) => t.name === 'n8n_trigger_webhook'));
    }
  }
  return base;
}

const LOCAL_TOOLS: ToolDefinition[] = getActiveLocalTools();
const LOCAL_TOOL_MAP = new Map<string, ToolDefinition>(LOCAL_TOOLS.map((t) => [t.name, t]));
const LOCAL_TOOL_SCHEMAS: ToolSchema[] = LOCAL_TOOLS.map((t) => ({
  type: 'function',
  function: {
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  },
}));

/** Se lanza cuando una herramienta de acción necesita permiso explícito. */
export class ConfirmationRequiredError extends Error {
  constructor(public readonly action: PendingAction) {
    super('CONFIRMACION_REQUERIDA');
    this.name = 'ConfirmationRequiredError';
  }
}

/**
 * Ejecuta una herramienta por nombre sin pasar por el LLM ni por el gate.
 * Se usa al confirmar una acción pendiente (el permiso ya se concedió).
 * Vuelve a verificar los argumentos por seguridad.
 */
export async function executeToolByName(
  name: string,
  args: Record<string, unknown>,
  userId: string,
): Promise<string> {
  // Doble verificación: aunque ya se verificó al pedir permiso, re-chequeamos
  const verification = verifyActionArgs(name, args);
  if (!verification.ok) {
    const detail = verification.checks
      .filter((c: { passed: boolean }) => !c.passed)
      .map((c: { name: string; detail?: string }) => `  ❌ ${c.name}: ${c.detail}`)
      .join('\n');
    throw new Error(`Argumentos inválidos al ejecutar ${name}:\n${detail}`);
  }

  const localTool = LOCAL_TOOL_MAP.get(name);
  const output = localTool
    ? await localTool.execute(args, { userId })
    : await mcpManager.callTool(name, args);
  const trimmed = output.length > MAX_TOOL_OUTPUT ? `${output.slice(0, MAX_TOOL_OUTPUT)}\n…(truncado)` : output;
  return trimmed;
}

/** Gate único: lectura pasa; cualquier acción exige confirmación del operador. */
async function guardToolExecution(name: string, args: Record<string, unknown>, userId: string): Promise<void> {
  if (!toolRequiresConfirmation(name)) return;

  // Verificar argumentos antes de pedir permiso
  const verification = verifyActionArgs(name, args);
  if (!verification.ok) {
    const detail = verification.checks
      .filter((c: { passed: boolean }) => !c.passed)
      .map((c: { name: string; detail?: string }) => `  ❌ ${c.name}: ${c.detail}`)
      .join('\n');
    throw new Error(`Argumentos inválidos para ${name}:\n${detail}`);
  }

  const action = await savePendingAction(userId, name, args);
  throw new ConfirmationRequiredError(action);
}

let aiClient: GoogleGenAI | null = null;

const MAX_TOOL_ROUNDS = 8;
const MAX_TOOL_OUTPUT = 8000;

function getGeminiClient(): GoogleGenAI {
  if (!aiClient) {
    if (!config.GEMINI_API_KEY) {
      throw new Error('GEMINI_API_KEY no está configurada.');
    }
    aiClient = new GoogleGenAI({
      apiKey: config.GEMINI_API_KEY,
      httpOptions: { apiVersion: 'v1beta' },
    });
  }
  return aiClient;
}

type HistoryMessage = { role: 'user' | 'model' | 'system'; content: string };

function toChatMessages(history: HistoryMessage[], userPrompt: string): ChatMessage[] {
  return [
    ...history.map((m) => ({
      role: (m.role === 'model' ? 'assistant' : m.role) as ChatMessage['role'],
      content: m.content,
    })),
    { role: 'user', content: userPrompt },
  ];
}

/** Limpia y normaliza JSON Schema con lista blanca estricta para Gemini functionDeclarations. */
export function sanitizeSchemaForGemini(schema: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!schema || typeof schema !== 'object') return { type: 'object' };

  const union = (schema.anyOf ?? schema.oneOf) as Array<Record<string, unknown>> | undefined;
  if (Array.isArray(union) && union.length > 0) {
    const nonNull = union.find((u) => u && u.type !== 'null') ?? union[0];
    return sanitizeSchemaForGemini(nonNull);
  }

  const clean: Record<string, unknown> = {};
  if (Array.isArray(schema.type)) {
    clean.type = schema.type.find((t) => t !== 'null') ?? 'string';
  } else if (typeof schema.type === 'string') {
    clean.type = schema.type;
  }

  if (typeof schema.description === 'string') {
    clean.description = schema.description;
  }
  if (Array.isArray(schema.enum)) {
    clean.enum = schema.enum;
  }
  if (Array.isArray(schema.required)) {
    clean.required = schema.required;
  }

  if (schema.properties && typeof schema.properties === 'object') {
    const props: Record<string, unknown> = {};
    for (const [pk, pv] of Object.entries(schema.properties as Record<string, unknown>)) {
      if (pv && typeof pv === 'object') {
        props[pk] = sanitizeSchemaForGemini(pv as Record<string, unknown>);
      }
    }
    if (Object.keys(props).length > 0) {
      clean.properties = props;
      if (Array.isArray(clean.required)) {
        clean.required = (clean.required as string[]).filter((r) => r in props);
      }
    } else {
      delete clean.required;
    }
  }

  if (schema.items && typeof schema.items === 'object') {
    clean.items = sanitizeSchemaForGemini(schema.items as Record<string, unknown>);
  }

  if (!clean.type) clean.type = clean.properties ? 'object' : 'string';
  if (clean.type === 'array' && !clean.items) clean.items = { type: 'string' };
  return clean;
}

const GEMINI_TIMEOUT_MS = 30_000;

function withGeminiTimeout<T>(promise: Promise<T>, ms = GEMINI_TIMEOUT_MS): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) =>
      setTimeout(() => reject(new Error(`Timeout de ${ms} ms en Gemini`)), ms).unref(),
    ),
  ]);
}

async function replyWithGemini(
  userId: string,
  history: HistoryMessage[],
  userPrompt: string,
  tools: ToolSchema[] = [],
): Promise<string> {
  const baseContents: any[] = history.map((m) => ({
    role: m.role === 'model' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));
  baseContents.push({ role: 'user', parts: [{ text: userPrompt }] });

  const functionDeclarations = tools.map((t) => ({
    name: t.function.name,
    description: t.function.description.slice(0, 512),
    parameters: sanitizeSchemaForGemini(t.function.parameters as Record<string, unknown> | undefined),
  }));

  const candidates = [
    config.GEMINI_MODEL,
    'gemini-3-flash-preview',
    'gemini-flash-latest',
    'gemini-2.5-flash-lite',
    'gemini-3.1-flash-lite',
  ].filter((m, i, arr) => Boolean(m) && arr.indexOf(m) === i);

  let lastErr: unknown = null;
  for (const model of candidates) {
    try {
      const contents = [...baseContents];
      for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
        const response = await withGeminiTimeout(
          getGeminiClient().models.generateContent({
            model,
            contents,
            config: {
              systemInstruction: buildSystemPrompt(),
              temperature: 0.7,
              ...(functionDeclarations.length > 0 ? { tools: [{ functionDeclarations }] } : {}),
            },
          }),
        );

        const calls = response.functionCalls;
        if (!calls || calls.length === 0) {
          const text = response.text?.trim();
          if (text) return text;
          break;
        }

        const modelContent = response.candidates?.[0]?.content;
        if (modelContent) {
          contents.push(modelContent);
        }

        const responseParts: any[] = [];
        for (const call of calls) {
          const name = call.name || '';
          const args = (call.args ?? {}) as Record<string, unknown>;
          console.log(`[Gemini Tool] → ${name} ${JSON.stringify(args).slice(0, 200)}`);

          const localTool = LOCAL_TOOL_MAP.get(name);
          await guardToolExecution(name, args, userId);
          const output = localTool
            ? await localTool.execute(args, { userId })
            : await mcpManager.callTool(name, args);
          const trimmed = output.length > MAX_TOOL_OUTPUT ? `${output.slice(0, MAX_TOOL_OUTPUT)}\n…(truncado)` : output;

          console.log(`[Gemini Tool] ← ${name}: ${trimmed.slice(0, 160)}`);
          responseParts.push({
            functionResponse: {
              name,
              response: { output: trimmed },
            },
          });
        }
        contents.push({ role: 'user', parts: responseParts });
      }

      // Si agotó rondas de tools sin respuesta final, pedir resumen directo sin tools
      const synth = await withGeminiTimeout(
        getGeminiClient().models.generateContent({
          model,
          contents,
          config: {
            systemInstruction: buildSystemPrompt(),
            temperature: 0.7,
          },
        }),
      );
      if (synth.text?.trim()) return synth.text.trim();
    } catch (err) {
      lastErr = err;
      console.warn(`[Gemini] Fallo con ${model}:`, err instanceof Error ? err.message.slice(0, 150) : err);
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('No se obtuvo respuesta válida de Gemini.');
}

function parseArguments(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    console.warn('[MCP] Argumentos no válidos en tool_call:', raw.slice(0, 200));
    return {};
  }
}

/** Bucle agéntico real: razona, ejecuta herramientas internas/MCP y vuelve a razonar con el resultado. */
async function replyWithTools(
  userId: string,
  history: HistoryMessage[],
  userPrompt: string,
  tools: ToolSchema[],
  provider: 'openrouter' | 'groq' = 'openrouter',
): Promise<string> {
  const messages: AnyMessage[] = toChatMessages(history, userPrompt);
  const caller = provider === 'groq' ? groqChatCompletion : chatCompletion;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    const { message } = await caller(messages, { tools });

    if (!message.tool_calls || message.tool_calls.length === 0) {
      const content = message.content?.trim();
      if (content) {
        return content;
      }

      // Si el modelo con herramientas devolvió contenido vacío, reintentamos en modo conversacional directo con el mismo proveedor
      console.log('[Bucle] Respuesta vacía con herramientas; reintentando en modo conversacional directo...');
      try {
        const directContent =
          provider === 'groq'
            ? (await groqChatCompletion(toChatMessages(history, userPrompt))).message.content?.trim()
            : (await generateCompletion(toChatMessages(history, userPrompt))).content?.trim();
        if (directContent) {
          return directContent;
        }
      } catch (_) {}

      return '¡Épale, Luis Guillermo! Tuve un pestañeo con la conexión hace un segundo, mi pana. Vuelve a tirarme la pregunta o dime qué necesitas y le damos plomo.';
    }

    messages.push(message);

    for (const call of message.tool_calls) {
      const args = parseArguments(call.function.arguments);
      console.log(`[Tool] → ${call.function.name} ${JSON.stringify(args).slice(0, 200)}`);

      await guardToolExecution(call.function.name, args, userId);
      const trimmed = await executeToolByName(call.function.name, args, userId);

      console.log(`[Tool] ← ${call.function.name}: ${trimmed.slice(0, 160)}`);
      messages.push({ role: 'tool', tool_call_id: call.id, content: trimmed });
    }
  }

  // Si se completaron las rondas máximas de herramientas, generamos una respuesta que sintetice el resultado con el mismo proveedor
  try {
    const cleanMsgs: ChatMessage[] = messages
      .filter((m) => m.role === 'user' || (m.role === 'assistant' && Boolean(m.content?.trim())))
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: String(m.content) }));
    const toolOutputs = messages
      .filter((m) => m.role === 'tool')
      .slice(-4)
      .map((m) => String(m.content).slice(0, 1200))
      .join('\n---\n');
    if (toolOutputs) {
      cleanMsgs.push({
        role: 'user',
        content: `Resume de forma clara para Luis Guillermo estos últimos resultados obtenidos:\n${toolOutputs}`,
      });
    }
    const finalText =
      provider === 'groq'
        ? (await groqChatCompletion(cleanMsgs)).message.content?.trim()
        : (await generateCompletion(cleanMsgs)).content?.trim();
    if (finalText) {
      return finalText;
    }
  } catch (_) {}

  return '¡Épale, Luis Guillermo! Estuve revisando a fondo con las herramientas pero hay bastante información. Cuéntame con qué detalle específico te gustaría que siga, mi pana.';
}

/**
 * Procesa la instrucción del usuario: usa MCP si hay herramientas disponibles,
 * Gemini si está configurado, o OpenRouter en modo simple.
 */
export async function runAgenticLoop(userId: string, userPrompt: string): Promise<string> {
  const memory = getMemoryStore();

  try {
    const history = await memory.getHistory(userId, 10);

    let tools: ToolSchema[] = [];
    if (config.OPENROUTER_API_KEY || config.GROQ_API_KEY || config.GEMINI_API_KEY) {
      const mcpTools = await mcpManager.getOpenRouterTools().catch((error: unknown) => {
        console.error('[MCP] No se pudieron cargar herramientas:', error);
        return [];
      });
      tools = [...LOCAL_TOOL_SCHEMAS, ...mcpTools];
    }

    let responseText = '';
    let lastErr: unknown = null;

    // 1. Proveedor principal: OpenRouter (:free)
    if (config.OPENROUTER_API_KEY) {
      try {
        responseText = tools.length > 0
          ? await replyWithTools(userId, history, userPrompt, tools, 'openrouter')
          : (await generateCompletion(toChatMessages(history, userPrompt))).content;
      } catch (err) {
        lastErr = err;
        console.warn('[Failover] OpenRouter falló o alcanzó su límite diario, intentando respaldo gratuito...', err instanceof Error ? err.message : err);
      }
    }

    // 2. Primer respaldo gratuito ($0.00): Groq Free Tier (conserva todas las herramientas)
    if (!responseText && config.GROQ_API_KEY) {
      try {
        responseText = await replyWithTools(userId, history, userPrompt, tools, 'groq');
      } catch (err) {
        lastErr = err;
        console.warn('[Failover] Groq falló, intentando Gemini Free Tier...', err instanceof Error ? err.message : err);
      }
    }

    // 3. Segundo respaldo gratuito ($0.00): Google Gemini API directa (con herramientas completas)
    if (!responseText && config.GEMINI_API_KEY) {
      try {
        responseText = await replyWithGemini(userId, history, userPrompt, tools);
      } catch (err) {
        lastErr = err;
        console.warn('[Failover] Gemini falló:', err instanceof Error ? err.message : err);
      }
    }

    if (!responseText) {
      const errMsg = lastErr instanceof Error ? lastErr.message : 'Sin proveedores disponibles';
      if (errMsg.includes('429') && !config.GROQ_API_KEY && !config.GEMINI_API_KEY) {
        return '⚠️ Mi pana, OpenRouter llegó a su límite gratuito de 50 mensajes por hoy y aún no tienes cargada una clave de respaldo (GEMINI_API_KEY o GROQ_API_KEY). Pásame una clave gratuita de Google AI Studio o Groq para seguir activo de una vez.';
      }
      throw lastErr instanceof Error ? lastErr : new Error(errMsg);
    }

    // Limpiar asteriscos y formateos residuales antes de persistir y enviar
    const cleaned = responseText
      .replace(/\*\*/g, '')
      .replace(/^\s*\*\s+/gm, '- ')
      .replace(/\*/g, '')
      .trim();

    await memory.addMessage(userId, 'user', userPrompt);
    await memory.addMessage(userId, 'model', cleaned);

    return cleaned;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : 'Error desconocido';
    console.error('❌ Error en el bucle agéntico:', detail);
    return `⚠️ Ocurrió un error en el razonamiento agéntico: ${detail}`;
  }
}
