import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  // Telegram Bot
  TELEGRAM_BOT_TOKEN: z.string().min(1, 'TELEGRAM_BOT_TOKEN es obligatorio'),
  ALLOWED_TELEGRAM_USER_ID: z
    .string()
    .min(1, 'ALLOWED_TELEGRAM_USER_ID es obligatorio')
    .transform((val) => val.split(',').map((id) => id.trim()).filter(Boolean)),

  // Inferencia en la nube: OpenRouter (preferente) o Gemini directo
  OPENROUTER_API_KEY: z.string().optional(),
  DEFAULT_MODEL: z.string().default('google/gemini-2.5-flash'),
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
      ALLOWED_TELEGRAM_USER_ID: (process.env.ALLOWED_TELEGRAM_USER_ID || '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean),
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
      DEFAULT_MODEL: process.env.DEFAULT_MODEL || 'google/gemini-2.5-flash',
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
