/**
 * tools/crm_tools.ts
 * Herramientas de lectura directa del estado del CRM (Supabase).
 * Su objetivo es evitar que el agente confunda "monitorear el CRM" con
 * "revisar Gmail": las consultas de ventas/ganancias se responden con datos
 * reales de `accounting_profit_splits`.
 */

import { fetchProfitSummary, formatProfitAlert, parseProfitEvent } from '../services/crm_alerts.js';
import type { ToolDefinition } from './types.js';

export const crmTools: ToolDefinition[] = [
  {
    name: 'check_crm_profits',
    description:
      'Consulta en vivo las ganancias registradas en el CRM/Supabase (accounting_profit_splits). ' +
      'Úsala SIEMPRE que Luis Guillermo pregunte por ganancias, utilidades, ventas, comisiones, ' +
      'resultados del CRM o pida "monitorear el CRM". Nunca uses Gmail para esto.',
    parameters: {
      type: 'object',
      properties: {
        days: {
          type: 'number',
          description: 'Ventana en días a resumir (por defecto 30, máximo 365).',
        },
        limit: {
          type: 'number',
          description: 'Cantidad de operaciones recientes a listar (por defecto 10, máximo 50).',
        },
      },
    },
    execute: async (args) => {
      const summary = await fetchProfitSummary(Number(args.days) || 30, Number(args.limit) || 10);

      if (!summary.ok) {
        if (summary.reason === 'SUPABASE_NO_CONFIGURADO') {
          return 'No puedo leer el CRM: falta SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY en el entorno.';
        }
        return `No pude consultar las ganancias del CRM ahora mismo (${summary.reason ?? 'error desconocido'}).`;
      }

      if (summary.count === 0) {
        return `CRM sin ganancias registradas en los últimos ${summary.days} días. Total: $0.00 USD.`;
      }

      const lines = [
        `Ganancias del CRM (últimos ${summary.days} días):`,
        `- Operaciones: ${summary.count}`,
        `- Ganancia neta acumulada: $${summary.totalUsd.toFixed(2)} USD`,
        `- Promedio por operación: $${summary.averageUsd.toFixed(2)} USD`,
        `- Última ganancia: ${summary.lastProfitAt ?? 'sin fecha'}`,
        'Detalle reciente:',
      ];

      for (const row of summary.recent.slice(0, 8)) {
        const event = parseProfitEvent({
          event_type: 'PROFIT_RECORDED',
          amount_usd: row.company_net_margin_usd,
          order_id: row.order_ref,
          timestamp: row.created_at,
          tax_reserve_usd: row.tax_reserve_usd,
        });
        if (event) {
          lines.push(`• ${event.orderId} → $${event.amountUsd.toFixed(2)} USD (${event.timestamp})`);
        }
      }

      return lines.join('\n');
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
