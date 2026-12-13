/**
 * tools/crm_tools.ts
 * Herramientas de lectura directa del estado del CRM (Supabase).
 * Su objetivo es evitar que el agente confunda "monitorear el CRM" con
 * "revisar Gmail": las consultas de ventas/ganancias se responden con datos
 * reales de `accounting_profit_splits`.
 */

import { buildProfitReport, type GroupBy, type ReportPeriod } from '../services/reports.js';
import { formatProfitAlert, parseProfitEvent } from '../services/crm_alerts.js';
import type { ToolDefinition } from './types.js';

const PERIODS: ReportPeriod[] = ['today', 'yesterday', 'week', 'month', 'year', 'all', 'days', 'custom'];
const GROUPS: GroupBy[] = ['day', 'week', 'month', 'order', 'none'];

function normalizePeriod(value: unknown): ReportPeriod {
  const raw = String(value ?? '').trim().toLowerCase();
  return (PERIODS as string[]).includes(raw) ? (raw as ReportPeriod) : 'month';
}

function normalizeGroup(value: unknown, fallback: GroupBy): GroupBy {
  const raw = String(value ?? '').trim().toLowerCase();
  return (GROUPS as string[]).includes(raw) ? (raw as GroupBy) : fallback;
}

export const crmTools: ToolDefinition[] = [
  {
    name: 'check_crm_profits',
    description:
      'Consulta en vivo cuánto se ha ganado en el CRM/Supabase (accounting_profit_splits). ' +
      'Úsala SIEMPRE que Luis Guillermo pregunte por ganancias, utilidades, ventas, comisiones, ' +
      'resultados, reportes o pida "monitorear el CRM". Acepta periodo: today, yesterday, week, ' +
      'month, year, all, days (con days=N) o custom (con from/to). Devuelve total, promedio, ' +
      'desglose de reservas, mejor pedido, serie temporal y comparación con el periodo anterior. ' +
      'Nunca uses Gmail para esto.',
    parameters: {
      type: 'object',
      properties: {
        period: {
          type: 'string',
          description: 'Periodo del reporte: today, yesterday, week, month, year, all, days o custom.',
          enum: PERIODS,
        },
        days: {
          type: 'number',
          description: 'Cantidad de días hacia atrás cuando period=days (por defecto 30, máximo 3650).',
        },
        from: {
          type: 'string',
          description: 'Fecha inicial para period=custom (YYYY-MM-DD o ISO 8601).',
        },
        to: {
          type: 'string',
          description: 'Fecha final para period=custom (YYYY-MM-DD o ISO 8601). Por defecto, ahora.',
        },
        order_id: {
          type: 'string',
          description: 'Filtra por un pedido concreto (coincidencia parcial en order_ref).',
        },
        group_by: {
          type: 'string',
          description: 'Agrupación del detalle: day, week, month, order o none.',
          enum: GROUPS,
        },
        limit: {
          type: 'number',
          description: 'Máximo de filas a leer de Supabase (por defecto 5000, máximo 10000).',
        },
      },
    },
    execute: async (args) => {
      const period = normalizePeriod(args.period);
      const fallbackGroup: GroupBy = period === 'today' || period === 'yesterday' ? 'none' : period === 'year' || period === 'all' ? 'month' : 'day';
      const report = await buildProfitReport({
        period,
        days: Number(args.days) || undefined,
        from: args.from ? String(args.from) : undefined,
        to: args.to ? String(args.to) : undefined,
        orderId: args.order_id ? String(args.order_id) : undefined,
        groupBy: normalizeGroup(args.group_by, fallbackGroup),
        limit: Number(args.limit) || undefined,
      });
      return report.text;
    },
  },
  {
    name: 'preview_profit_alert',
    description:
      'Genera el texto exacto de la alerta de ganancia que Centinela enviaría a Telegram. ' +
      'Úsala solo para diagnóstico o cuando Luis Guillermo pida ver la plantilla de la alerta.',
    parameters: {
      type: 'object',
      properties: {
        amount_usd: { type: 'number', description: 'Monto de ganancia neta en USD.' },
        order_id: { type: 'string', description: 'Identificador del pedido.' },
      },
      required: ['amount_usd'],
    },
    execute: async (args) => {
      const event = parseProfitEvent({
        event_type: 'PROFIT_RECORDED',
        amount_usd: args.amount_usd,
        order_id: args.order_id ?? 'DEMO',
        timestamp: new Date().toISOString(),
      });
      if (!event) return 'Monto inválido: envía un número mayor a 0.';
      return formatProfitAlert(event);
    },
  },
];
