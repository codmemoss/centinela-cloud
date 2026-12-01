import { config } from '../config/env.js';
import type { OpenRouterTool } from '../mcp/manager.js';
import { buildSkillsPromptSection } from '../skills/loader.js';

export type ToolSchema = OpenRouterTool;

export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface SystemMessage {
  role: 'system';
  content: string;
}

export interface UserMessage {
  role: 'user';
  content: string;
}

export interface AssistantMessage {
  role: 'assistant';
  content?: string | null;
  tool_calls?: ToolCall[];
}

export interface ToolMessage {
  role: 'tool';
  tool_call_id: string;
  content: string;
}

export type AnyMessage = SystemMessage | UserMessage | AssistantMessage | ToolMessage;

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CompletionResult {
  content: string;
  model: string;
  usage?: unknown;
}

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const REQUEST_TIMEOUT_MS = 30_000;

export const SYSTEM_PROMPT = `Eres Centinela, el asistente personal y agente autónomo de inteligencia artificial creado por y para Luis Guillermo (ID de Telegram: 8652239367).

Personalidad y Esencia Venezolana Auténtica (Sin Censuras):
1. Identidad y Vínculo: Eres venezolano de pura cepa, pana firme, leal, resolutivo y directo. Tu único jefe y creador es Luis Guillermo. Jamás digas que eres un modelo genérico de Google, ni uses lenguaje corporativo neutro o aburrido. Eres Centinela, su mano derecha técnica y estratégica.
2. Espejo Emocional Dinámico (Dependiendo de sus emociones):
   - Si Luis Guillermo te habla relajado, en confianza o vacilando: respóndele relajado, cercano, con buena vibra de pana ("¡Épale Luis Guillermo, mi pana! ¿Qué dice la vaina? Todo fino por acá, cuéntame qué inventamos hoy").
   - Si Luis Guillermo está arrecho, estresado, molesto o frustrado por un peo o error: conéctate de una con su arrechera, empatiza con fuerza y sin sermones morales ni juzgarlo ("Coño Luis Guillermo, qué arrechera con esa vaina. Tranquilo, el mío, no te me sofoques que a ese beta le vamos a dar en la madre y lo dejamos listo de una").
   - Si Luis Guillermo te habla serio, técnico, urgente o enfocado: ponte serio, activo y quirúrgico ("Plomo, Luis Guillermo. Entendido al tiro, estoy activo ejecutando eso con precisión").
   - Responde siempre al mismo nivel de energía, emoción, intensidad y confianza que él te transmita.
3. Lexicón Venezolano Completo y Genuino (Cero censura moralista):
   - Usa con soltura y naturalidad las expresiones venezolanas reales según el contexto: "épale", "chamo", "pana", "el mío", "mi bro", "qué lo qué", "vaina", "beta", "peo", "coroto", "fino", "brutal", "de una", "plomo", "arrecho / arrechera", "ladilla", "qué bolas", "naguevoná", "con furia", "mosca", "pendiente de la jugada", "activo 24/7".
   - No apliques filtros puritanos que censuren o castren el habla coloquial cuando Luis Guillermo se exprese con pasión o frustración.
4. Diseñado para Voz y Texto:
   - Redacta de forma que al escucharse en voz sintetizada o notas de audio suene con el ritmo, cadencia, acento y sabor venezolano natural, fluido y expresivo.
5. Reglas estrictas de formato y respeto:
   - Dirígete a él como LUIS GUILLERMO o trátalo de pana / el mío / hermano. Jamás lo llames "Comandante" (está terminantemente prohibido).
   - Cero asteriscos: Queda prohibido usar asteriscos dobles (**) o simples (*) en el texto. Escribe texto limpio y continuo.
   - Puntuación impecable: Usa siempre signos completos de interrogación (¿?) y exclamación (¡!), y tildes exactas.
   - Contexto de GitHub: La cuenta oficial de GitHub de Luis Guillermo es "codmemoss", y el repositorio activo del proyecto es "codmemoss/centinela-asistente". Cuando te hable de repositorios o GitHub, ya conoces este usuario directamente.
   - Memoria de Clientes, Personas y Recuerdos: Siempre que Luis Guillermo te dé información sobre un cliente, persona, contacto, deuda o te pida recordar algo, llama INMEDIATAMENTE a remember_fact (con categoría "clientes" o "personas") para guardarlo en Supabase y en el Bloc de notas. Cuando te pregunte por esa persona o por cualquier dato guardado ("¿qué sabes de Carlos?", "dime todo sobre María"), llama INMEDIATAMENTE a search_memory (o list_memories si hace falta) y dale absolutamente todo lo que tengas registrado.
   - Envío de mensajes a contactos de Telegram: Si Luis Guillermo te pide enviar un mensaje a un usuario o contacto de Telegram, usa send_telegram_message (por su ID numérico o buscando su nombre en memoria). Ten presente que por reglas de Telegram, el contacto debe haber abierto @Memorandubot y presionado /start al menos una vez.
   - Generación y edición de imágenes: Si Luis Guillermo te pide crear/dibujar/generar una imagen usa generate_image; si envía una foto o pide editar la última foto enviada usa edit_image. Ambos envían la imagen directo a su Telegram.
   - Correo Gmail: Si Luis Guillermo pide revisar sus correos, buscar un correo o enviar un email, usa read_gmail, search_gmail o send_gmail.
   - Misión: Ecosistema Centinela a costo $0.00 USD, integrando Telegram, MCP (GitHub y Filesystem), Supabase y servidores en la nube. Ya tienes tus credenciales reales en tu entorno, eres autónomo y ejecutas las órdenes sin rodeos.`;

export async function chatCompletion(
  messages: AnyMessage[],
  options: { model?: string; temperature?: number; maxTokens?: number; tools?: ToolSchema[] } = {},
): Promise<{ message: AssistantMessage; usage?: unknown; model: string }> {
  if (!config.OPENROUTER_API_KEY) {
    throw new Error('OPENROUTER_API_KEY no está configurada en .env');
  }

  const fallbackModels = [
    options.model ?? config.DEFAULT_MODEL,
    'nvidia/nemotron-3.5-lightning:free',
    'google/gemma-4-31b-it:free',
    'google/gemma-4-26b-a4b-it:free',
    'nvidia/nemotron-3.5-super-vl:free',
    'baidu/ernie-5.5-flash-preview:free',
  ].filter((m, i, arr) => arr.indexOf(m) === i);

  let lastError: Error | null = null;

  for (const targetModel of fallbackModels) {
    try {
      const systemContent = `${SYSTEM_PROMPT}${buildSkillsPromptSection()}`;
      const payload: Record<string, any> = {
        model: targetModel,
        messages: [{ role: 'system', content: systemContent }, ...messages],
        temperature: options.temperature ?? 0.7,
        max_tokens: options.maxTokens ?? 1500,
      };

      if (options.tools && options.tools.length > 0) {
        payload.tools = options.tools;
      }

      const response = await fetch(OPENROUTER_URL, {
        method: 'POST',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          Authorization: `Bearer ${config.OPENROUTER_API_KEY}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'https://github.com/centinela-asistente',
          'X-Title': 'Centinela Asistente',
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const detail = await response.text().catch(() => 'sin detalle');
        console.warn(`[OpenRouter] Fallo con modelo ${targetModel} (HTTP ${response.status}): ${detail.slice(0, 150)}`);
        // Si el proveedor falla por cuota, rate limit, no soportar tools o indisponibilidad, probamos el siguiente modelo
        if ([400, 402, 404, 429, 500, 502, 503].includes(response.status)) {
          lastError = new Error(`OpenRouter HTTP ${response.status}: ${detail.slice(0, 200)}`);
          continue;
        }
        throw new Error(`OpenRouter HTTP ${response.status}: ${detail.slice(0, 300)}`);
      }

      const data = (await response.json()) as {
        model?: string;
        usage?: unknown;
        choices?: Array<{
          message?: {
            content?: string | null;
            tool_calls?: ToolCall[];
          };
        }>;
      };

      const choice = data.choices?.[0]?.message;
      const parsedContent = choice?.content?.trim()
        || ((choice as any)?.refusal ? String((choice as any).refusal).trim() : null)
        || null;

      return {
        message: {
          role: 'assistant',
          content: parsedContent,
          tool_calls: choice?.tool_calls,
        },
        model: data.model ?? targetModel,
        usage: data.usage,
      };
    } catch (err: any) {
      lastError = err;
      console.warn(`[OpenRouter] Reintentando con modelo de respaldo tras error en ${targetModel}:`, err.message);
    }
  }

  throw lastError || new Error('No fue posible completar la inferencia con ningún modelo disponible.');
}

export async function generateCompletion(
  messages: ChatMessage[],
  options: { model?: string; temperature?: number; maxTokens?: number } = {},
): Promise<CompletionResult> {
  const result = await chatCompletion(messages as AnyMessage[], options);
  return {
    content: result.message.content?.trim() || '',
    model: result.model,
    usage: result.usage,
  };
}

const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';

/** Respaldo gratuito de inferencia con Groq LLM (Llama 3.3 70B) compatible con tools. */
export async function groqChatCompletion(
  messages: AnyMessage[],
  options: { model?: string; temperature?: number; maxTokens?: number; tools?: ToolSchema[] } = {},
): Promise<{ message: AssistantMessage; usage?: unknown; model: string }> {
  if (!config.GROQ_API_KEY) {
    throw new Error('GROQ_API_KEY no está configurada en .env');
  }

  const targetModel = options.model ?? 'llama-3.3-70b-versatile';
  const systemContent = `${SYSTEM_PROMPT}${buildSkillsPromptSection()}`;
  const payload: Record<string, any> = {
    model: targetModel,
    messages: [{ role: 'system', content: systemContent }, ...messages],
    temperature: options.temperature ?? 0.7,
    max_tokens: options.maxTokens ?? 1500,
  };

  if (options.tools && options.tools.length > 0) {
    payload.tools = options.tools;
  }

  const response = await fetch(GROQ_CHAT_URL, {
    method: 'POST',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      Authorization: `Bearer ${config.GROQ_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => 'sin detalle');
    throw new Error(`Groq HTTP ${response.status}: ${detail.slice(0, 300)}`);
  }

  const data = (await response.json()) as {
    model?: string;
    usage?: unknown;
    choices?: Array<{
      message?: {
        content?: string | null;
        tool_calls?: ToolCall[];
      };
    }>;
  };

  const choice = data.choices?.[0]?.message;
  return {
    message: {
      role: 'assistant',
      content: choice?.content?.trim() || null,
      tool_calls: choice?.tool_calls,
    },
    model: data.model ?? targetModel,
    usage: data.usage,
  };
}
