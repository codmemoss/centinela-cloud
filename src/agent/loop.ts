import { GoogleGenAI } from '@google/genai';
import { config } from '../config/env.js';
import { getMemoryStore } from '../memory/memory.js';
import {
  chatCompletion,
  generateCompletion,
  AnyMessage,
  ChatMessage,
  ToolSchema,
  SYSTEM_PROMPT,
} from '../services/ai.js';
import { mcpManager } from '../mcp/manager.js';
import { memoryTools } from '../tools/memory_tools.js';
import { skillTools } from '../tools/skill_tools.js';
import { telegramTools } from '../tools/telegram_tools.js';
import type { ToolDefinition } from '../tools/types.js';

const LOCAL_TOOLS: ToolDefinition[] = [...memoryTools, ...skillTools, ...telegramTools];
const LOCAL_TOOL_MAP = new Map<string, ToolDefinition>(LOCAL_TOOLS.map((t) => [t.name, t]));
const LOCAL_TOOL_SCHEMAS: ToolSchema[] = LOCAL_TOOLS.map((t) => ({
  type: 'function',
  function: {
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  },
}));

let aiClient: GoogleGenAI | null = null;

const MAX_TOOL_ROUNDS = 8;
const MAX_TOOL_OUTPUT = 8000;

function getGeminiClient(): GoogleGenAI {
  if (!aiClient) {
    if (!config.GEMINI_API_KEY) {
      throw new Error('GEMINI_API_KEY no está configurada.');
    }
    aiClient = new GoogleGenAI({ apiKey: config.GEMINI_API_KEY });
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

async function replyWithGemini(history: HistoryMessage[], userPrompt: string): Promise<string> {
  const contents = history.map((m) => ({
    role: m.role === 'model' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));
  contents.push({ role: 'user', parts: [{ text: userPrompt }] });

  const response = await getGeminiClient().models.generateContent({
    model: config.GEMINI_MODEL,
    contents,
    config: { systemInstruction: SYSTEM_PROMPT, temperature: 0.7 },
  });

  return response.text?.trim() || 'No se obtuvo una respuesta válida del modelo.';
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
): Promise<string> {
  const messages: AnyMessage[] = toChatMessages(history, userPrompt);

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    const { message } = await chatCompletion(messages, { tools });

    if (!message.tool_calls || message.tool_calls.length === 0) {
      const content = message.content?.trim();
      if (content) {
        return content;
      }

      // Si el modelo con 60 herramientas devolvió contenido vacío, reintentamos en modo conversacional directo
      console.log('[Bucle] Respuesta vacía con herramientas; reintentando en modo conversacional directo...');
      const direct = await generateCompletion(toChatMessages(history, userPrompt));
      if (direct.content?.trim()) {
        return direct.content.trim();
      }

      return '¡Épale, Luis Guillermo! Tuve un pestañeo con la conexión hace un segundo, mi pana. Vuelve a tirarme la pregunta o dime qué necesitas y le damos plomo.';
    }

    messages.push(message);

    for (const call of message.tool_calls) {
      const args = parseArguments(call.function.arguments);
      console.log(`[Tool] → ${call.function.name} ${JSON.stringify(args).slice(0, 200)}`);

      const localTool = LOCAL_TOOL_MAP.get(call.function.name);
      const output = localTool
        ? await localTool.execute(args, { userId })
        : await mcpManager.callTool(call.function.name, args);
      const trimmed = output.length > MAX_TOOL_OUTPUT ? `${output.slice(0, MAX_TOOL_OUTPUT)}\n…(truncado)` : output;

      console.log(`[Tool] ← ${call.function.name}: ${trimmed.slice(0, 160)}`);
      messages.push({ role: 'tool', tool_call_id: call.id, content: trimmed });
    }
  }

  // Si se completaron las rondas máximas de herramientas, generamos una respuesta que sintetice el resultado
  try {
    const finalSummary = await generateCompletion(
      messages.filter((m) => m.role === 'user' || m.role === 'assistant') as ChatMessage[],
    );
    if (finalSummary.content) {
      return finalSummary.content;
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
    if (config.OPENROUTER_API_KEY) {
      const mcpTools = await mcpManager.getOpenRouterTools().catch((error: unknown) => {
        console.error('[MCP] No se pudieron cargar herramientas:', error);
        return [];
      });
      tools = [...LOCAL_TOOL_SCHEMAS, ...mcpTools];
    }

    let responseText: string;
    if (tools.length > 0) {
      responseText = await replyWithTools(userId, history, userPrompt, tools);
    } else if (config.GEMINI_API_KEY) {
      responseText = await replyWithGemini(history, userPrompt);
    } else {
      const result = await generateCompletion(toChatMessages(history, userPrompt));
      responseText = result.content;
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
