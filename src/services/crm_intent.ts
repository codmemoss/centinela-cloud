/**
 * services/crm_intent.ts
 * Atajo determinista para las consultas de CRM/ganancias.
 *
 * Cuando el operador escribe "revisa el CRM", "¿cuánto he ganado este mes?" o
 * "mándame el reporte de ayer", Centinela responde con datos reales de Supabase
 * SIN pasar por el LLM. Así el reporte llega siempre, incluso si el modelo falla,
 * y no se confunde con Gmail.
 */

import { buildProfitReport, type ProfitQuery, resolveWindow } from './reports.js';
import { verifyProfitData } from './verification.js';

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const SUBJECT = /\b(crm|ganancia|ganancias|ganado|gane|utilidad|utilidades|venta|ventas|comision|comisiones|facturacion|ingreso|ingresos|negocio|pedido|pedidos)\b/;
const INTENT = /\b(revisa|revisar|reporte|reportes|resumen|estado|como va|como vamos|cuanto|cuanta|cuantos|dime|mandame|manda|envia|enviame|pasa|pasame|informe|balance|total|detalle)\b/;
const MUTATION = /\b(registra|registrar|crea|crear|borra|borrar|edita|editar|cambia|cambiar|elimina|eliminar|actualiza|actualizar|envia un correo|manda un correo)\b/;

/**
 * Devuelve la consulta de reporte si el mensaje es una petición de estado del
 * CRM. Devuelve null si es una acción (debe pasar por el LLM y pedir permiso)
 * o si no tiene relación con el CRM.
 */
export function detectCrmReportRequest(text: string): ProfitQuery | null {
  const value = normalize(text);
  if (!value) return null;
  if (!SUBJECT.test(value)) return null;
  if (!INTENT.test(value)) return null;
  if (MUTATION.test(value) && !/\brevisa|reporte|resumen|estado|cuanto|balance|informe\b/.test(value)) return null;

  const query: ProfitQuery = { period: 'month' };

  if (/\bhistorico\b|\btotal\b|\bacumulado\b|\btodo\b/.test(value)) query.period = 'all';
  else if (/\bano\b|\banual\b|\beste ano\b/.test(value)) query.period = 'year';
  else if (/\bsemana\b|\bsemanal\b/.test(value)) query.period = 'week';
  else if (/\bmes\b|\bmensual\b|\beste mes\b/.test(value)) query.period = 'month';
  else if (/\bayer\b/.test(value)) query.period = 'yesterday';
  else if (/\bhoy\b|\bahora\b/.test(value)) query.period = 'today';

  const lastDays = value.match(/ultimos?\s+(\d{1,4})\s+dias?/);
  if (lastDays) {
    query.period = 'days';
    query.days = Number(lastDays[1]);
  }

  // Rango explícito YYYY-MM-DD ... YYYY-MM-DD
  const isoDates = value.match(/\d{4}-\d{2}-\d{2}/g);
  if (isoDates && isoDates.length >= 1) {
    query.period = 'custom';
    query.from = isoDates[0];
    query.to = isoDates[1] ?? undefined;
  }

  const order = value.match(/\b(ord-[a-z0-9-]+)\b/);
  if (order) query.orderId = order[1].toUpperCase();
  else {
    const pedido = value.match(/\bpedido\s+([a-z0-9-]{3,})\b/);
    if (pedido) query.orderId = pedido[1].toUpperCase();
  }

  if (/\bpor pedido\b|\bpor pedidos\b|\btop pedidos\b/.test(value)) query.groupBy = 'order';
  else if (/\bpor mes\b|\bmensual\b/.test(value)) query.groupBy = 'month';
  else if (/\bpor dia\b|\bdiario\b/.test(value)) query.groupBy = 'day';

  return query;
}

/** Responde la consulta con el reporte formateado (sin LLM), tras verificar los datos. */
export async function answerCrmRequest(query: ProfitQuery): Promise<string> {
  const window = resolveWindow(query);
  const verification = await verifyProfitData(window.from, window.to);
  if (!verification.ok) {
    const lines = [
      '🔍 VERIFICACIÓN DE DATOS FALLIDA',
      '',
      verification.message,
      '',
      'Detalle:',
      ...verification.checks
        .filter((c) => !c.passed || c.severity !== 'info')
        .map((c) => `  ${c.passed ? '✅' : c.severity === 'critical' ? '❌' : '⚠️'} ${c.name}: ${c.detail ?? ''}`),
      '',
      'No se muestra el reporte hasta que los datos sean consistentes.',
    ];
    return lines.join('\n');
  }

  const report = await buildProfitReport(query);
  const lines = [
    report.text,
    '',
    '🔍 Verificación: ✅ Datos validados (consistentes y reales).',
  ];
  return lines.join('\n');
}
