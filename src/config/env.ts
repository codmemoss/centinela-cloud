import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  // Telegram Bot
  TELEGRAM_BOT_TOKEN: z.string().min(1, 'TELEGRAM_BOT_TOKEN es obligatorio'),
  TELEGRAM_LOCAL_BOT_TOKEN: z.string().optional(),
  ALLOW_LOCAL_WEBHOOK_OVERRIDE: z.string().optional(),
  RENDER_EXTERNAL_URL: z.string().optional(),
  ALLOWED_TELEGRAM_USER_ID: z
    .string()
    .min(1, 'ALLOWED_TELEGRAM_USER_ID es obligatorio')
    .transform((val) => val.split(',').map((id) => id.trim()).filter(Boolean)),

  // Inferencia en la nube: OpenRouter (preferente) o Gemini directo
  OPENROUTER_API_KEY: z.string().optional(),
  DEFAULT_MODEL: z.string().default('nvidia/nemotron-3.5-lightning:free'),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-3-flash-preview'),

  // Groq Whisper API (STT)
  GROQ_API_KEY: z.string().optional(),
  GROQ_MODEL: z.string().default('whisper-large-v3'),

  // ElevenLabs API (TTS)
  ELEVENLABS_API_KEY: z.string().optional(),
  ELEVENLABS_VOICE_ID: z.string().default('21m00Tcm4TlvDq8ikWAM'),

  // Memoria y Base de Datos
  DATABASE_PROVIDER: z.enum(['memory', 'supabase', 'firestore']).default('supabase'),
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),
  SUPABASE_KEY: z.string().optional(),

  // MCP / Herramientas
  GITHUB_PERSONAL_ACCESS_TOKEN: z.string().optional(),
  GMAIL_USER: z.string().optional(),
  GMAIL_APP_PASSWORD: z.string().optional(),
  N8N_MCP_URL: z.string().optional(),
  N8N_MCP_TOKEN: z.string().optional(),
  N8N_BASE_URL: z.string().optional(),
  N8N_API_KEY: z.string().optional(),
  N8N_WEBHOOK_SECRET: z.string().optional(),

  // Alertas CRM -> Centinela (webhook determinista de ganancias)
  CENTINELA_SHARED_SECRET: z.string().optional().default(''),
  CENTINELA_ALERT_CHAT_ID: z.string().optional().default(''),

  // App
  PORT: z.coerce.number().default(3000),
  NODE_ENV: z.string().default('development'),
});

export type Config = z.infer<typeof envSchema>;

const result = envSchema.safeParse(process.env);

/** Claves obligatorias que faltan en el entorno (vacío si todo está correcto). */
export const missingKeys: string[] = result.success
  ? []
  : result.error.issues.map((issue) => issue.path.join('.'));

/** Hay un proveedor de inferencia configurado (OpenRouter o Gemini directo). */
const hasInference = !!process.env.OPENROUTER_API_KEY || !!process.env.GEMINI_API_KEY;

export const isConfigValid = result.success && hasInference;

/**
 * Configuración tolerante: si falta algo, se usan valores vacíos para que el
 * arranque pueda mostrar un diagnóstico en lugar de romper el proceso.
 */
export const config: Config = result.success
  ? result.data
  : {
      TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN || '',
      TELEGRAM_LOCAL_BOT_TOKEN: process.env.TELEGRAM_LOCAL_BOT_TOKEN,
      ALLOW_LOCAL_WEBHOOK_OVERRIDE: process.env.ALLOW_LOCAL_WEBHOOK_OVERRIDE,
      RENDER_EXTERNAL_URL: process.env.RENDER_EXTERNAL_URL,
      ALLOWED_TELEGRAM_USER_ID: (process.env.ALLOWED_TELEGRAM_USER_ID || '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean),
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
      DEFAULT_MODEL: process.env.DEFAULT_MODEL || 'nvidia/nemotron-3.5-lightning:free',
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      GEMINI_MODEL: process.env.GEMINI_MODEL || 'gemini-3-flash-preview',
      GROQ_API_KEY: process.env.GROQ_API_KEY,
      GROQ_MODEL: process.env.GROQ_MODEL || 'whisper-large-v3',
      ELEVENLABS_API_KEY: process.env.ELEVENLABS_API_KEY,
      ELEVENLABS_VOICE_ID: process.env.ELEVENLABS_VOICE_ID || '21m00Tcm4TlvDq8ikWAM',
      DATABASE_PROVIDER:
        (process.env.DATABASE_PROVIDER as 'memory' | 'supabase' | 'firestore') || 'supabase',
      SUPABASE_URL: process.env.SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
      SUPABASE_KEY: process.env.SUPABASE_KEY,
      GITHUB_PERSONAL_ACCESS_TOKEN: process.env.GITHUB_PERSONAL_ACCESS_TOKEN,
      GMAIL_USER: process.env.GMAIL_USER,
      GMAIL_APP_PASSWORD: process.env.GMAIL_APP_PASSWORD,
      N8N_MCP_URL: process.env.N8N_MCP_URL,
      N8N_MCP_TOKEN: process.env.N8N_MCP_TOKEN,
      N8N_BASE_URL: process.env.N8N_BASE_URL,
      N8N_API_KEY: process.env.N8N_API_KEY,
      N8N_WEBHOOK_SECRET: process.env.N8N_WEBHOOK_SECRET,
      CENTINELA_SHARED_SECRET: process.env.CENTINELA_SHARED_SECRET || '',
      CENTINELA_ALERT_CHAT_ID: process.env.CENTINELA_ALERT_CHAT_ID || '',
      PORT: Number(process.env.PORT ?? 3000),
      NODE_ENV: process.env.NODE_ENV || 'development',
    };

/** Clave de Supabase normalizada (soporta el formato antiguo y el nuevo `sb_secret_`). */
export const supabaseKey: string | undefined =
  config.SUPABASE_SERVICE_ROLE_KEY ?? config.SUPABASE_KEY;

export const missingRequired: string[] = [
  ...(config.TELEGRAM_BOT_TOKEN ? [] : ['TELEGRAM_BOT_TOKEN']),
  ...(config.ALLOWED_TELEGRAM_USER_ID.length > 0 ? [] : ['ALLOWED_TELEGRAM_USER_ID']),
  ...(hasInference ? [] : ['OPENROUTER_API_KEY | GEMINI_API_KEY']),
];

/** Determina de forma centralizada si el proceso corre en producción cloud (Render, HF, Docker prod). */
export function isCloudEnvironment(): boolean {
  return (
    config.NODE_ENV === 'production' ||
    Boolean(process.env.SPACE_ID) ||
    Boolean(process.env.RENDER) ||
    Boolean(process.env.FLY_APP_NAME) ||
    Boolean(process.env.KOYEB_APP_NAME) ||
    process.env.CENTINELA_TLS === '0'
  );
}

/** Detecta si una URL apunta a una instancia local inaccesible desde la nube. */
export function isLocalhostUrl(url?: string): boolean {
  const trimmed = url?.trim() ?? '';
  if (!trimmed) return false;
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0|host\.docker\.internal)(?::\d+)?(?:\/|$)/i.test(
    trimmed,
  );
}

/** Indica si Gmail está configurado para operar en el entorno actual. */
export function hasActiveGmailConfig(): boolean {
  return Boolean(config.GMAIL_USER?.trim() && config.GMAIL_APP_PASSWORD?.trim());
}

/** Indica si n8n (MCP o REST API) está configurado con una URL accesible en el entorno actual. */
export function hasActiveN8nConfig(): boolean {
  const baseUrl = getActiveN8nBaseUrl();
  if (!baseUrl) return false;
  const hasMcp = Boolean(config.N8N_MCP_URL?.trim() && config.N8N_MCP_TOKEN?.trim());
  const hasRest = Boolean(config.N8N_API_KEY?.trim());
  return hasMcp || hasRest;
}

/**
 * Devuelve la URL base de n8n segura para el entorno actual (null si falta o si
 * apunta a localhost/127.0.0.1 estando Centinela desplegado en la nube).
 */
export function getActiveN8nBaseUrl(): string | null {
  const explicit = config.N8N_BASE_URL?.trim();
  const mcpUrl = config.N8N_MCP_URL?.trim();
  let candidate = explicit || '';
  if (!candidate && mcpUrl) {
    candidate = mcpUrl.replace(/\/mcp-server\/http\/?$/i, '');
  }
  const normalized = candidate.replace(/\/+$/, '');
  if (!normalized) return null;
  if (isCloudEnvironment() && isLocalhostUrl(normalized)) return null;
  return normalized;
}
