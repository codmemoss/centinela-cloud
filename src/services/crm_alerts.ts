/**
 * services/crm_alerts.ts
 * Canal determinista CRM -> Centinela -> Telegram para eventos de ganancia.
 *
 * Reglas de diseño:
 * - No usa LLM: el formato de la alerta es fijo y se genera en < 1 ms.
 * - El envío a Telegram tiene timeout corto (1.5 s) para sobrevivir a cold starts.
 * - El payload se valida y se sanea; nunca se reenvían campos desconocidos.
 * - El secreto compartido se compara en tiempo constante (`x-centinela-secret`).
 */

import crypto from 'node:crypto';
import { config } from '../config/env.js';

export const PROFIT_EVENT_TYPE = 'PROFIT_RECORDED';

export interface ProfitEvent {
  eventType: string;
  amountUsd: number;
  orderId: string;
  timestamp: string;
  traceId: string;
  breakdown: {
    companyNetMarginUsd?: number;
    taxReserveUsd?: number;
    founderVitalUsd?: number;
    contingencyUsd?: number;
    infraReserveUsd?: number;
  };
}

export interface ProfitDeliveryResult {
  ok: boolean;
  delivered: boolean;
  reason?: string;
  chatId?: string;
  messageId?: number;
  statusCode?: number;
  latencyMs: number;
  text?: string;
}

function toFiniteNumber(value: unknown): number | null {
  const parsed = typeof value === 'string' ? Number(value.replace(',', '.')) : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function pick(body: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (body[key] !== undefined && body[key] !== null && body[key] !== '') return body[key];
  }
  return undefined;
}

/**
 * Normaliza el payload entrante. Acepta el contrato estándar en snake_case
 * y las variantes camelCase usadas por el CRM local.
 */
export function parseProfitEvent(raw: unknown): ProfitEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const body = raw as Record<string, unknown>;

  const eventType = String(pick(body, 'event_type', 'eventType') ?? '').trim().toUpperCase();
  if (eventType && eventType !== PROFIT_EVENT_TYPE) return null;

  const amount = toFiniteNumber(pick(body, 'amount_usd', 'amountUsd', 'company_net_margin_usd', 'companyNetMarginUsd'));
  if (amount === null) return null;

  const breakdownRaw = (body.data && typeof body.data === 'object' ? body.data : body) as Record<string, unknown>;

  return {
    eventType: PROFIT_EVENT_TYPE,
    amountUsd: Math.round(amount * 100) / 100,
    orderId: String(pick(body, 'order_id', 'orderId', 'order_ref', 'orderRef') ?? 'SIN-PEDIDO')
      .replace(/[<>\r\n\t]/g, '')
      .slice(0, 80) || 'SIN-PEDIDO',
    timestamp: String(pick(body, 'timestamp', 'created_at', 'createdAt') ?? new Date().toISOString()),
    traceId: String(pick(body, 'trace_id', 'traceId') ?? ''),
    breakdown: {
      companyNetMarginUsd: toFiniteNumber(pick(breakdownRaw, 'company_net_margin_usd', 'companyNetMarginUsd')) ?? undefined,
      taxReserveUsd: toFiniteNumber(pick(breakdownRaw, 'tax_reserve_usd', 'taxReserveUsd')) ?? undefined,
      founderVitalUsd: toFiniteNumber(pick(breakdownRaw, 'founder_vital_usd', 'founderVitalUsd')) ?? undefined,
      contingencyUsd: toFiniteNumber(pick(breakdownRaw, 'contingency_usd', 'contingencyUsd')) ?? undefined,
      infraReserveUsd: toFiniteNumber(pick(breakdownRaw, 'infra_reserve_usd', 'infraReserveUsd')) ?? undefined,
    },
  };
}

function money(value: number | undefined): string | null {
  if (value === undefined) return null;
  return `$${value.toFixed(2)} USD`;
}

/** Plantilla fija (sin LLM) para que la alerta salga en menos de 2 segundos. */
export function formatProfitAlert(event: ProfitEvent): string {
  const lines = [
    `[CENTINELA | GANANCIA] ${PROFIT_EVENT_TYPE}`,
    `Pedido: ${event.orderId}`,
    `Ganancia neta: ${money(event.amountUsd)}`,
  ];

  const parts = [
    ['Reserva fiscal', event.breakdown.taxReserveUsd],
    ['Fondo fundador', event.breakdown.founderVitalUsd],
    ['Contingencia', event.breakdown.contingencyUsd],
    ['Infraestructura', event.breakdown.infraReserveUsd],
  ]
    .filter(([, value]) => value !== undefined)
    .map(([label, value]) => `${label}: ${money(value as number)}`);

  if (parts.length > 0) lines.push(parts.join(' | '));
  lines.push(`Registrado: ${event.timestamp}`);
  if (event.traceId) lines.push(`Trace: ${event.traceId}`);

  return lines.join('\n').slice(0, 3500);
}

/** Comparación en tiempo constante del secreto `x-centinela-secret`. */
export function isValidSharedSecret(provided: string, expected: string): boolean {
  if (!expected) return false;
  const a = Buffer.from(provided ?? '', 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function resolveChatId(): string {
  return (config.CENTINELA_ALERT_CHAT_ID || config.ALLOWED_TELEGRAM_USER_ID[0] || '').trim();
}

async function postToTelegram(text: string): Promise<Omit<ProfitDeliveryResult, 'latencyMs' | 'text'>> {
  const token = config.TELEGRAM_BOT_TOKEN;
  const chatId = resolveChatId();
  if (!token || !chatId) {
    return { ok: false, delivered: false, reason: 'TELEGRAM_NOT_CONFIGURED' };
  }
  if (process.env.CENTINELA_ALERT_DRY_RUN === '1') {
    return { ok: true, delivered: false, reason: 'DRY_RUN', chatId };
  }

  const endpoint = `https://api.telegram.org/bot${token}/sendMessage`;
  const body = JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true });

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(1500),
      });
      const json = (await res.json().catch(() => null)) as
        | { ok?: boolean; result?: { message_id?: number }; description?: string }
        | null;

      if (res.ok && json?.ok) {
        return {
          ok: true,
          delivered: true,
          chatId,
          messageId: json.result?.message_id,
          statusCode: res.status,
        };
      }

      // 4xx de validación: reintentar no ayuda (salvo 429 rate-limit).
      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        return {
          ok: false,
          delivered: false,
          chatId,
          statusCode: res.status,
          reason: json?.description || `HTTP_${res.status}`,
        };
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'ERROR_RED_TELEGRAM';
      if (attempt === 2) return { ok: false, delivered: false, chatId, reason };
    }
    if (attempt === 1) await new Promise((resolve) => setTimeout(resolve, 120));
  }

  return { ok: false, delivered: false, chatId, reason: 'TELEGRAM_DELIVERY_FAILED' };
}

/**
 * Entrega la alerta de ganancia por Telegram sin pasar por el LLM.
 * Se espera como máximo ~1.7 s (dos intentos de 1.5 s con 120 ms de pausa).
 */
export async function deliverProfitAlert(raw: unknown, force = false): Promise<ProfitDeliveryResult> {
  const startedAt = Date.now();
  const event = parseProfitEvent(raw);
  if (!event) {
    return { ok: false, delivered: false, reason: 'PAYLOAD_INVALIDO', latencyMs: Date.now() - startedAt };
  }
  if (event.amountUsd <= 0) {
    return { ok: false, delivered: false, reason: 'GANANCIA_NO_POSITIVA', latencyMs: Date.now() - startedAt };
  }

  // Política anti-ruido: por debajo del mínimo se acumula en el reporte de 5 h.
  const minUsd = Number(process.env.CENTINELA_INSTANT_ALERT_MIN_USD ?? 0);
  if (!force && Number.isFinite(minUsd) && minUsd > 0 && event.amountUsd < minUsd) {
    return {
      ok: true,
      delivered: false,
      reason: `ACUMULADO_EN_DIGEST(<${minUsd}USD)`,
      latencyMs: Date.now() - startedAt,
    };
  }

  const text = formatProfitAlert(event);
  const result = await postToTelegram(text);
  return { ...result, latencyMs: Date.now() - startedAt, text };
}

/** Envía texto plano por Telegram (usado por el digest y las alertas de umbral). */
export async function sendTelegramText(text: string): Promise<ProfitDeliveryResult> {
  const startedAt = Date.now();
  const result = await postToTelegram(text.slice(0, 3500));
  return { ...result, latencyMs: Date.now() - startedAt, text };
}

export interface ProfitSummaryRow {
  order_ref: string;
  company_net_margin_usd: number;
  tax_reserve_usd?: number;
  created_at: string;
}

export interface ProfitSummary {
  ok: boolean;
  reason?: string;
  days: number;
  count: number;
  totalUsd: number;
  averageUsd: number;
  lastProfitAt: string | null;
  recent: ProfitSummaryRow[];
}

function supabaseRestUrl(path: string): string | null {
  const base = (config.SUPABASE_URL || '').replace(/\/+$/, '');
  if (!base) return null;
  return `${base}/rest/v1/${path}`;
}

function supabaseHeaders(): Record<string, string> | null {
  const key = config.SUPABASE_SERVICE_ROLE_KEY || config.SUPABASE_KEY || '';
  if (!key) return null;
  return { apikey: key, Authorization: `Bearer ${key}`, Accept: 'application/json' };
}

/** Consulta directa del estado de ganancias en Supabase (sin LLM ni Gmail). */
export async function fetchProfitSummary(days = 30, limit = 10): Promise<ProfitSummary> {
  const windowDays = Math.min(Math.max(Math.trunc(days) || 30, 1), 365);
  const windowLimit = Math.min(Math.max(Math.trunc(limit) || 10, 1), 50);
  const empty: ProfitSummary = {
    ok: false,
    days: windowDays,
    count: 0,
    totalUsd: 0,
    averageUsd: 0,
    lastProfitAt: null,
    recent: [],
  };

  const url = supabaseRestUrl(
    `accounting_profit_splits?select=order_ref,company_net_margin_usd,tax_reserve_usd,created_at&order=created_at.desc&limit=${windowLimit}`,
  );
  const headers = supabaseHeaders();
  if (!url || !headers) return { ...empty, reason: 'SUPABASE_NO_CONFIGURADO' };

  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(2500) });
    if (!res.ok) return { ...empty, reason: `SUPABASE_HTTP_${res.status}` };
    const rows = (await res.json()) as Array<Record<string, unknown>>;
    if (!Array.isArray(rows) || rows.length === 0) {
      return { ...empty, ok: true };
    }

    const since = Date.now() - windowDays * 86_400_000;
    const recent: ProfitSummaryRow[] = rows.slice(0, windowLimit).map((row) => ({
      order_ref: String(row.order_ref ?? ''),
      company_net_margin_usd: Number(row.company_net_margin_usd ?? 0),
      tax_reserve_usd: row.tax_reserve_usd === undefined ? undefined : Number(row.tax_reserve_usd),
      created_at: String(row.created_at ?? ''),
    }));
    const inWindow = recent.filter((row) => {
      const ts = Date.parse(row.created_at);
      return Number.isNaN(ts) || ts >= since;
    });
    const totalUsd = inWindow.reduce((sum, row) => sum + row.company_net_margin_usd, 0);

    return {
      ok: true,
      days: windowDays,
      count: inWindow.length,
      totalUsd: Math.round(totalUsd * 100) / 100,
      averageUsd: inWindow.length > 0 ? Math.round((totalUsd / inWindow.length) * 100) / 100 : 0,
      lastProfitAt: inWindow[0]?.created_at ?? null,
      recent: inWindow,
    };
  } catch (err) {
    return { ...empty, reason: err instanceof Error ? err.message : 'SUPABASE_ERROR' };
  }
}
