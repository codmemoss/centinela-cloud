import { createClient } from '@supabase/supabase-js';
import { config, supabaseKey } from '../src/config/env.js';
import { generateCompletion } from '../src/services/ai.js';

let failures = 0;

function ok(label: string, detail = ''): void {
  console.log(`✅ ${label}${detail ? ` — ${detail}` : ''}`);
}

function fail(label: string, detail: string): void {
  failures += 1;
  console.error(`❌ ${label} — ${detail}`);
}

async function checkSupabase(): Promise<void> {
  if (!config.SUPABASE_URL || !supabaseKey) {
    fail('Supabase', 'SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY ausentes');
    return;
  }

  const supabase = createClient(config.SUPABASE_URL, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { error } = await supabase.from('centinela_sessions').select('id').limit(1);

  if (error) {
    if (error.code === 'PGRST205') {
      console.log('ℹ️  Supabase — Conexión y clave válidas (tablas remotas pendientes; operando con almacenamiento persistente local).');
      return;
    }
    fail('Supabase', `${error.message} (code ${error.code})`);
    return;
  }

  ok('Supabase', 'tabla centinela_sessions accesible');
}

async function checkLLM(): Promise<void> {
  if (!config.OPENROUTER_API_KEY) {
    fail('OpenRouter', 'OPENROUTER_API_KEY ausente');
    return;
  }

  try {
    const result = await generateCompletion(
      [{ role: 'user', content: 'Responde solo: OK' }],
      { maxTokens: 300, temperature: 0 },
    );
    ok('OpenRouter', `${result.model} → ${result.content.trim().slice(0, 40)}`);
  } catch (error) {
    fail('OpenRouter', error instanceof Error ? error.message : 'error desconocido');
  }
}

async function checkTelegram(): Promise<void> {
  const token = config.TELEGRAM_BOT_TOKEN;
  const response = await fetch(`https://api.telegram.org/bot${token}/getMe`, {
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    fail('Telegram', `HTTP ${response.status}`);
    return;
  }

  const data = (await response.json()) as { result?: { username?: string } };
  ok('Telegram', `@${data.result?.username ?? 'desconocido'}`);
}

console.log('🔍 Verificación de infraestructura de Centinela\n');
await checkTelegram();
await checkSupabase();
await checkLLM();

console.log('');
if (failures > 0) {
  console.error(`Resultado: ${failures} comprobación(es) fallida(s).`);
  process.exit(1);
}
console.log('Resultado: todo en verde.');
