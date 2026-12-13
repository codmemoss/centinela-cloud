/**
 * services/reports.ts
 * Reportes de ganancias bajo demanda y digest periódico.
 *
 * Objetivo: responder a "¿cuánto he ganado?" con datos reales de Supabase
 * para cualquier periodo (hoy, ayer, semana, mes, año, histórico o rango
 * personalizado), sin LLM y sin Gmail.
 *
 * Zona horaria de negocio: America/Caracas (UTC-4 fijo, sin horario de verano).
 */

import { selectRows } from './supabase_rest.js';

const CARACAS_OFFSET_MS = 4 * 60 * 60 * 1000;

export interface ProfitRow {
  order_ref: string;
  company_net_margin_usd: number;
  tax_reserve_usd: number;
  founder_vital_usd: number;
  contingency_usd: number;
  infra_reserve_usd: number;
  created_at: string;
}

export interface PurchaseRow {
  total_usd: number;
  status: string;
}

export type ReportPeriod = 'today' | 'yesterday' | 'week' | 'month' | 'year' | 'all' | 'days' | 'custom';
export type GroupBy = 'day' | 'week' | 'month' | 'order' | 'none';

export interface ProfitQuery {
  period?: ReportPeriod;
  days?: number;
  from?: string;
  to?: string;
  orderId?: string;
  groupBy?: GroupBy;
  limit?: number;
}

export interface ProfitTotals {
  count: number;
  totalUsd: number;
  averageUsd: number;
  taxReserveUsd: number;
  founderVitalUsd: number;
  contingencyUsd: number;
  infraReserveUsd: number;
  bestOrder: { orderRef: string; amountUsd: number } | null;
}

export interface ReportWindow {
  from: Date | null;
  to: Date;
  label: string;
  groupBy: GroupBy;
}

export interface DigestTotals {
  windowCount: number;
  windowProfitUsd: number;
  lifetimeProfitUsd: number;
  lifetimeTaxReserveUsd: number;
  pendingPurchasesCount: number;
  pendingPurchasesUsd: number;
  lastProfitAt: string | null;
  supabaseOk: boolean;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function money(value: number): string {
  return `$${round2(value).toFixed(2)} USD`;
}

/** Fecha YYYY-MM-DD en horario de Caracas. */
function caracasYmd(date: Date): string {
  return new Date(date.getTime() - CARACAS_OFFSET_MS).toISOString().slice(0, 10);
}

/** Inicio del día en Caracas a partir de YYYY-MM-DD. */
function caracasStart(ymd: string): Date {
  return new Date(`${ymd}T00:00:00-04:00`);
}

function shiftYmd(ymd: string, days: number): string {
  return caracasYmd(new Date(caracasStart(ymd).getTime() + days * 86_400_000));
}

function parseDateInput(value: string | undefined, fallback: Date): Date {
  if (!value) return fallback;
  const raw = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return caracasStart(raw);
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
}

/**
 * Traduce el periodo pedido a una ventana concreta.
 * `days` usa una ventana móvil; `custom` acepta from/to en ISO o YYYY-MM-DD.
 */
export function resolveWindow(query: ProfitQuery = {}): ReportWindow {
  const now = new Date();
  const today = caracasYmd(now);
  const period = query.period ?? (query.days ? 'days' : 'month');

  switch (period) {
    case 'today':
      return { from: caracasStart(today), to: now, label: 'hoy', groupBy: query.groupBy ?? 'none' };
    case 'yesterday':
      return {
        from: caracasStart(shiftYmd(today, -1)),
        to: caracasStart(today),
        label: 'ayer',
        groupBy: query.groupBy ?? 'none',
      };
    case 'week': {
      // Lunes de la semana en curso (0=domingo).
      const weekday = new Date(caracasStart(today)).getUTCDay();
      const mondayOffset = weekday === 0 ? -6 : 1 - weekday;
      const from = caracasStart(shiftYmd(today, mondayOffset));
      return { from, to: now, label: 'esta semana', groupBy: query.groupBy ?? 'day' };
    }
    case 'month':
      return {
        from: caracasStart(`${today.slice(0, 7)}-01`),
        to: now,
        label: 'este mes',
        groupBy: query.groupBy ?? 'day',
      };
    case 'year':
      return {
        from: caracasStart(`${today.slice(0, 4)}-01-01`),
        to: now,
        label: 'este año',
        groupBy: query.groupBy ?? 'month',
      };
    case 'all':
      return { from: null, to: now, label: 'histórico completo', groupBy: query.groupBy ?? 'month' };
    case 'custom': {
      const from = query.from ? parseDateInput(query.from, now) : null;
      const to = query.to ? parseDateInput(query.to, now) : now;
      const label =
        from === null
          ? 'rango personalizado (sin inicio)'
          : `${caracasYmd(from)} a ${caracasYmd(to)}`;
      return { from, to, label, groupBy: query.groupBy ?? 'day' };
    }
    case 'days':
    default: {
      const days = Math.min(Math.max(Math.trunc(Number(query.days)) || 30, 1), 3650);
      const from = new Date(now.getTime() - days * 86_400_000);
      return { from, to: now, label: `últimos ${days} día(s)`, groupBy: query.groupBy ?? (days <= 2 ? 'none' : 'day') };
    }
  }
}

/** Umbrales de mejora configurables (USD), ordenados y sin duplicados. */
export function parseThresholds(raw?: string): number[] {
  const source = raw ?? process.env.CENTINELA_IMPROVEMENT_THRESHOLDS_USD ?? '25,100,500,1000';
  const values = source
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isFinite(value) && value > 0)
    .sort((a, b) => a - b);
  return [...new Set(values)];
}

/** Etiqueta legible de lo que habilita cada umbral. */
export function describeTier(tier: number): string {
  if (tier <= 25) return 'mejorar el modelo de IA o ampliar la API';
  if (tier <= 100) return 'subir la infraestructura (Render Starter + dominio)';
  if (tier <= 500) return 'correo corporativo + respaldos automáticos';
  return 'ampliación de infraestructura y pruebas pagas controladas';
}

export async function fetchProfitRows(limit = 5000): Promise<{ ok: boolean; rows: ProfitRow[] }> {
  const result = await selectRows<Record<string, unknown>>(
    'accounting_profit_splits?select=order_ref,company_net_margin_usd,tax_reserve_usd,founder_vital_usd,contingency_usd,infra_reserve_usd,created_at&order=created_at.desc&limit=' +
      Math.min(Math.max(Math.trunc(limit) || 1000, 1), 10_000),
  );
  if (!result.ok) return { ok: false, rows: [] };

  return {
    ok: true,
    rows: result.rows.map((row) => ({
      order_ref: String(row.order_ref ?? ''),
      company_net_margin_usd: Number(row.company_net_margin_usd ?? 0),
      tax_reserve_usd: Number(row.tax_reserve_usd ?? 0),
      founder_vital_usd: Number(row.founder_vital_usd ?? 0),
      contingency_usd: Number(row.contingency_usd ?? 0),
      infra_reserve_usd: Number(row.infra_reserve_usd ?? 0),
      created_at: String(row.created_at ?? ''),
    })),
  };
}

export async function fetchPendingPurchases(): Promise<{ ok: boolean; rows: PurchaseRow[] }> {
  const result = await selectRows<Record<string, unknown>>(
    'purchase_ledger?select=total_usd,status&status=in.(NEEDED,AWAITING_HITL,APPROVED)&limit=200',
  );
  if (!result.ok) return { ok: false, rows: [] };
  return {
    ok: true,
    rows: result.rows.map((row) => ({
      total_usd: Number(row.total_usd ?? 0),
      status: String(row.status ?? ''),
    })),
  };
}

function filterRows(rows: ProfitRow[], from: Date | null, to: Date, orderId?: string): ProfitRow[] {
  const toMs = to.getTime();
  const fromMs = from ? from.getTime() : -Infinity;
  const needle = orderId?.trim().toLowerCase();
  return rows.filter((row) => {
    if (needle && !row.order_ref.toLowerCase().includes(needle)) return false;
    const ts = Date.parse(row.created_at);
    if (Number.isNaN(ts)) return false;
    return ts >= fromMs && ts <= toMs;
  });
}

function summarize(rows: ProfitRow[]): ProfitTotals {
  const totals: ProfitTotals = {
    count: rows.length,
    totalUsd: 0,
    averageUsd: 0,
    taxReserveUsd: 0,
    founderVitalUsd: 0,
    contingencyUsd: 0,
    infraReserveUsd: 0,
    bestOrder: null,
  };
  for (const row of rows) {
    totals.totalUsd += row.company_net_margin_usd;
    totals.taxReserveUsd += row.tax_reserve_usd;
    totals.founderVitalUsd += row.founder_vital_usd;
    totals.contingencyUsd += row.contingency_usd;
    totals.infraReserveUsd += row.infra_reserve_usd;
    if (!totals.bestOrder || row.company_net_margin_usd > totals.bestOrder.amountUsd) {
      totals.bestOrder = { orderRef: row.order_ref, amountUsd: row.company_net_margin_usd };
    }
  }
  totals.totalUsd = round2(totals.totalUsd);
  totals.averageUsd = rows.length > 0 ? round2(totals.totalUsd / rows.length) : 0;
  totals.taxReserveUsd = round2(totals.taxReserveUsd);
  totals.founderVitalUsd = round2(totals.founderVitalUsd);
  totals.contingencyUsd = round2(totals.contingencyUsd);
  totals.infraReserveUsd = round2(totals.infraReserveUsd);
  if (totals.bestOrder) totals.bestOrder.amountUsd = round2(totals.bestOrder.amountUsd);
  return totals;
}

function bucketKey(iso: string, groupBy: GroupBy): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'sin fecha';
  const ymd = caracasYmd(date);
  if (groupBy === 'month') return ymd.slice(0, 7);
  if (groupBy === 'week') {
    const weekday = new Date(caracasStart(ymd)).getUTCDay();
    const mondayOffset = weekday === 0 ? -6 : 1 - weekday;
    return shiftYmd(ymd, mondayOffset);
  }
  return ymd;
}

function seriesLines(rows: ProfitRow[], groupBy: GroupBy, maxLines = 12): string[] {
  if (groupBy === 'none') return [];
  if (groupBy === 'order') {
    const byOrder = new Map<string, number>();
    for (const row of rows) {
      byOrder.set(row.order_ref || 'SIN-PEDIDO', (byOrder.get(row.order_ref || 'SIN-PEDIDO') ?? 0) + row.company_net_margin_usd);
    }
    return [...byOrder.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, maxLines)
      .map(([order, amount]) => `  • ${order}: ${money(amount)}`);
  }

  const buckets = new Map<string, { total: number; count: number }>();
  for (const row of rows) {
    const key = bucketKey(row.created_at, groupBy);
    const current = buckets.get(key) ?? { total: 0, count: 0 };
    current.total += row.company_net_margin_usd;
    current.count += 1;
    buckets.set(key, current);
  }
  return [...buckets.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .slice(-maxLines)
    .map(([key, value]) => `  • ${key}: ${money(value.total)} (${value.count} op.)`);
}

/**
 * Reporte completo y legible de ganancias para la ventana pedida.
 * Incluye total, promedio, desglose de reservas, mejor pedido, serie temporal
 * y comparación con el periodo inmediatamente anterior.
 */
export async function buildProfitReport(
  query: ProfitQuery = {},
): Promise<{ text: string; totals: ProfitTotals; window: ReportWindow; ok: boolean }> {
  const window = resolveWindow(query);
  const snapshot = await fetchProfitRows(query.limit ?? 5000);

  if (!snapshot.ok) {
    return {
      ok: false,
      window,
      totals: summarize([]),
      text: 'No pude consultar Supabase ahora mismo. El CRM no respondió; reintenta en unos segundos.',
    };
  }

  const rows = filterRows(snapshot.rows, window.from, window.to, query.orderId);
  const totals = summarize(rows);

  // Comparación con el periodo anterior de igual duración.
  let comparison = '';
  if (window.from) {
    const span = window.to.getTime() - window.from.getTime();
    const prevFrom = new Date(window.from.getTime() - span);
    const prevRows = filterRows(snapshot.rows, prevFrom, window.from, query.orderId);
    const prevTotal = summarize(prevRows).totalUsd;
    if (prevTotal > 0) {
      const delta = totals.totalUsd - prevTotal;
      const pct = round2((delta / prevTotal) * 100);
      comparison = `Comparación: ${delta >= 0 ? '+' : ''}${money(delta)} (${pct >= 0 ? '+' : ''}${pct}%) vs periodo anterior (${money(prevTotal)}).`;
    } else if (totals.totalUsd > 0) {
      comparison = `Comparación: sin ganancias registradas en el periodo anterior.`;
    }
  }

  const lines = [
    `[CENTINELA | GANANCIAS] ${window.label}`,
    `Total ganado: ${money(totals.totalUsd)} en ${totals.count} operación(es).`,
  ];

  if (totals.count > 0) {
    lines.push(`Promedio por operación: ${money(totals.averageUsd)}.`);
    if (totals.bestOrder) {
      lines.push(`Mejor pedido: ${totals.bestOrder.orderRef} → ${money(totals.bestOrder.amountUsd)}.`);
    }
    lines.push(
      `Desglose reservado: fiscal ${money(totals.taxReserveUsd)} · fundador ${money(
        totals.founderVitalUsd,
      )} · contingencia ${money(totals.contingencyUsd)} · infra ${money(totals.infraReserveUsd)}.`,
    );
  } else {
    lines.push('No hay ganancias registradas en ese periodo.');
  }
  if (comparison) lines.push(comparison);

  const series = seriesLines(rows, window.groupBy);
  if (series.length > 0) {
    const groupLabel =
      window.groupBy === 'day' ? 'día' : window.groupBy === 'month' ? 'mes' : window.groupBy === 'week' ? 'semana' : 'pedido';
    lines.push(window.groupBy === 'order' ? 'Top pedidos:' : `Detalle por ${groupLabel}:`);
    lines.push(...series);
  }

  return { ok: true, text: lines.join('\n').slice(0, 3500), totals, window };
}

/**
 * Construye el digest periódico. `windowStartIso` marca el inicio de la ventana
 * (normalmente el último digest enviado).
 */
export async function buildDigestReport(
  windowStartIso: string,
  unlockedTiers: number[],
  thresholds: number[],
): Promise<{ text: string; totals: DigestTotals }> {
  const [profits, purchases] = await Promise.all([fetchProfitRows(), fetchPendingPurchases()]);
  const windowStart = Date.parse(windowStartIso);
  const inWindow = profits.rows.filter((row) => {
    const ts = Date.parse(row.created_at);
    return !Number.isNaN(ts) && (Number.isNaN(windowStart) || ts >= windowStart);
  });

  const lifetimeProfitUsd = profits.rows.reduce((sum, row) => sum + row.company_net_margin_usd, 0);
  const lifetimeTaxReserveUsd = profits.rows.reduce((sum, row) => sum + row.tax_reserve_usd, 0);
  const windowProfitUsd = inWindow.reduce((sum, row) => sum + row.company_net_margin_usd, 0);
  const pendingPurchasesUsd = purchases.rows.reduce((sum, row) => sum + row.total_usd, 0);

  const totals: DigestTotals = {
    windowCount: inWindow.length,
    windowProfitUsd: round2(windowProfitUsd),
    lifetimeProfitUsd: round2(lifetimeProfitUsd),
    lifetimeTaxReserveUsd: round2(lifetimeTaxReserveUsd),
    pendingPurchasesCount: purchases.rows.length,
    pendingPurchasesUsd: round2(pendingPurchasesUsd),
    lastProfitAt: profits.rows[0]?.created_at ?? null,
    supabaseOk: profits.ok && purchases.ok,
  };

  const nextTier = thresholds.find((tier) => !unlockedTiers.includes(tier)) ?? null;
  const missingToNext = nextTier === null ? null : Math.max(0, round2(nextTier - totals.lifetimeProfitUsd));

  const now = new Date();
  const lines = [
    `[CENTINELA | REPORTE ${process.env.CENTINELA_DIGEST_HOURS ?? '5'}H] ${caracasYmd(now)} ${new Date(
      now.getTime() - CARACAS_OFFSET_MS,
    )
      .toISOString()
      .slice(11, 16)} (Caracas)`,
    `Ventana: ${inWindow.length} operación(es) · ganancia ${money(totals.windowProfitUsd)}.`,
    `Acumulado histórico: ${money(totals.lifetimeProfitUsd)} · reserva fiscal ${money(totals.lifetimeTaxReserveUsd)}.`,
    `Compras pendientes: ${totals.pendingPurchasesCount} (${money(totals.pendingPurchasesUsd)}).`,
    nextTier === null
      ? 'Mejoras: todos los umbrales configurados ya están desbloqueados.'
      : `Siguiente mejora: ${money(nextTier)} (faltan ${money(missingToNext ?? 0)}) · ${describeTier(nextTier)}.`,
    `Backend: ${totals.supabaseOk ? 'Supabase OK' : 'sin conexión a Supabase'}.`,
  ];

  return { text: lines.join('\n').slice(0, 3500), totals };
}
