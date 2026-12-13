/**
 * services/verification.ts
 * Capa de verificación de datos antes de presentarlos o actuar.
 *
 * Principio: nunca devolver información sin comprobar que es consistente
 * y real. Si algo no cuadra, se avisa y no se ejecuta.
 */

import { selectRows } from './supabase_rest.js';

export interface VerificationResult {
  ok: boolean;
  checks: VerificationCheck[];
  message?: string;
}

export interface VerificationCheck {
  name: string;
  passed: boolean;
  detail?: string;
  severity: 'info' | 'warning' | 'critical';
}

/**
 * Verifica la integridad de los datos de ganancias antes de un reporte.
 * Comprueba:
 * 1. Que la tabla responda y tenga filas.
 * 2. Que los montos sean números finitos y no negativos donde no procede.
 * 3. Que no haya duplicados de order_ref en la ventana.
 * 4. Que la suma de reservas no supere el margen neto (consistencia contable).
 * 5. Que created_at sea parseable y esté en orden descendente.
 */
export async function verifyProfitData(
  windowStart: Date | null,
  windowEnd: Date,
): Promise<VerificationResult> {
  const checks: VerificationCheck[] = [];

  // 1. Conexión y lectura básica
  const result = await selectRows<Record<string, unknown>>(
    'accounting_profit_splits?select=order_ref,company_net_margin_usd,tax_reserve_usd,founder_vital_usd,contingency_usd,infra_reserve_usd,created_at&order=created_at.desc&limit=5000',
  );

  if (!result.ok) {
    checks.push({
      name: 'conexion_supabase',
      passed: false,
      detail: `No se pudo leer accounting_profit_splits: ${result.reason}`,
      severity: 'critical',
    });
    return { ok: false, checks, message: 'Fallo crítico: Sin conexión a Supabase.' };
  }
  checks.push({ name: 'conexion_supabase', passed: true, detail: `${result.rows.length} filas leídas`, severity: 'info' });

  if (result.rows.length === 0) {
    checks.push({ name: 'datos_vacios', passed: true, detail: 'Tabla vacía (sin operaciones)', severity: 'info' });
    return { ok: true, checks, message: 'Sin datos que verificar.' };
  }

  const rows = result.rows.map((row) => ({
    order_ref: String(row.order_ref ?? ''),
    company_net_margin_usd: Number(row.company_net_margin_usd ?? 0),
    tax_reserve_usd: Number(row.tax_reserve_usd ?? 0),
    founder_vital_usd: Number(row.founder_vital_usd ?? 0),
    contingency_usd: Number(row.contingency_usd ?? 0),
    infra_reserve_usd: Number(row.infra_reserve_usd ?? 0),
    created_at: String(row.created_at ?? ''),
  }));

  // 2. Ventana temporal
  const inWindow = rows.filter((row) => {
    const ts = Date.parse(row.created_at);
    if (Number.isNaN(ts)) return false;
    const afterStart = !windowStart || ts >= windowStart.getTime();
    const beforeEnd = ts <= windowEnd.getTime();
    return afterStart && beforeEnd;
  });

  checks.push({
    name: 'ventana_temporal',
    passed: true,
    detail: `${inWindow.length} operaciones en la ventana solicitada`,
    severity: 'info',
  });

  // 3. Validación de tipos y rangos
  let badNumbers = 0;
  let negativeMargin = 0;
  for (const row of inWindow) {
    const margin = row.company_net_margin_usd;
    if (!Number.isFinite(margin) || Number.isNaN(margin)) badNumbers++;
    if (margin < 0) negativeMargin++;
  }
  checks.push({
    name: 'montos_validos',
    passed: badNumbers === 0 && negativeMargin === 0,
    detail: badNumbers > 0 ? `${badNumbers} montos no finitos` : negativeMargin > 0 ? `${negativeMargin} márgenes negativos` : 'Todos los montos son números finitos y ≥ 0',
    severity: badNumbers > 0 || negativeMargin > 0 ? 'critical' : 'info',
  });

  // 4. Duplicados de order_ref en la ventana
  const seen = new Set<string>();
  const dupes = new Set<string>();
  for (const row of inWindow) {
    if (seen.has(row.order_ref)) dupes.add(row.order_ref);
    else seen.add(row.order_ref);
  }
  checks.push({
    name: 'sin_duplicados_order_ref',
    passed: dupes.size === 0,
    detail: dupes.size > 0 ? `Duplicados: ${[...dupes].slice(0, 5).join(', ')}` : 'Sin order_ref repetidos en la ventana',
    severity: dupes.size > 0 ? 'warning' : 'info',
  });

  // 5. Consistencia contable: suma de reservas ≤ margen neto (por fila)
  let inconsistent = 0;
  for (const row of inWindow) {
    const sumReserves = row.tax_reserve_usd + row.founder_vital_usd + row.contingency_usd + row.infra_reserve_usd;
    if (sumReserves - row.company_net_margin_usd > 0.02) {
      // tolerancia 2 céntimos por redondeo
      inconsistent++;
    }
  }
  checks.push({
    name: 'consistencia_reservas_vs_margen',
    passed: inconsistent === 0,
    detail: inconsistent > 0 ? `${inconsistent} fila(s) con reservas > margen neto` : 'Reservas ≤ margen neto en todas las filas',
    severity: inconsistent > 0 ? 'warning' : 'info',
  });

  // 6. Orden descendente de created_at (la API lo garantiza, pero verificamos)
  let outOfOrder = 0;
  let lastTs = Infinity;
  for (const row of inWindow) {
    const ts = Date.parse(row.created_at);
    if (!Number.isNaN(ts)) {
      if (ts > lastTs) outOfOrder++;
      lastTs = ts;
    }
  }
  checks.push({
    name: 'orden_cronologico_desc',
    passed: outOfOrder === 0,
    detail: outOfOrder > 0 ? `${outOfOrder} fila(s) fuera de orden` : 'created_at descendente correcto',
    severity: outOfOrder > 0 ? 'warning' : 'info',
  });

  // 7. Al menos una operación en la ventana si se pidió un periodo específico
  if (windowStart && inWindow.length === 0) {
    checks.push({
      name: 'ventana_con_datos',
      passed: false,
      detail: 'La ventana solicitada no tiene operaciones registradas',
      severity: 'warning',
    });
  } else if (windowStart) {
    checks.push({ name: 'ventana_con_datos', passed: true, detail: 'Ventana con datos', severity: 'info' });
  }

  const critical = checks.filter((c) => c.severity === 'critical' && !c.passed).length;
  const warnings = checks.filter((c) => c.severity === 'warning' && !c.passed).length;

  return {
    ok: critical === 0,
    checks,
    message: critical > 0
      ? '❌ Verificación fallida: hay problemas críticos en los datos.'
      : warnings > 0
      ? '⚠️ Verificación con advertencias: los datos tienen anomalías menores.'
      : '✅ Verificación pasada: los datos son consistentes y reales.',
  };
}

/**
 * Verificación rápida antes de ejecutar una acción (p. ej. enviar Telegram, crear workflow).
 * Confirma que los argumentos mínimos son sensatos.
 */
export function verifyActionArgs(tool: string, args: Record<string, unknown>): VerificationResult {
  const checks: VerificationCheck[] = [];

  switch (tool) {
    case 'send_telegram_message':
      checks.push({
        name: 'chat_id_presente',
        passed: typeof args.chat_id === 'string' && args.chat_id.trim().length > 0,
        detail: 'chat_id requerido',
        severity: 'critical',
      });
      checks.push({
        name: 'texto_presente',
        passed: typeof args.text === 'string' && args.text.trim().length > 0,
        detail: 'texto del mensaje requerido',
        severity: 'critical',
      });
      checks.push({
        name: 'longitud_texto_segura',
        passed: typeof args.text === 'string' && args.text.length <= 4096,
        detail: 'Telegram limita a 4096 caracteres',
        severity: 'warning',
      });
      break;

    case 'send_gmail':
      checks.push({
        name: 'destinatario_presente',
        passed: typeof args.to === 'string' && args.to.includes('@'),
        detail: 'to debe ser un email válido',
        severity: 'critical',
      });
      checks.push({
        name: 'asunto_presente',
        passed: typeof args.subject === 'string' && args.subject.trim().length > 0,
        detail: 'subject requerido',
        severity: 'critical',
      });
      break;

    case 'generate_image':
      checks.push({
        name: 'prompt_presente',
        passed: typeof args.prompt === 'string' && args.prompt.trim().length >= 3,
        detail: 'prompt mínimo 3 caracteres',
        severity: 'critical',
      });
      break;

    case 'remember_fact':
      checks.push({
        name: 'categoria_valida',
        passed: ['clientes', 'personas', 'negocio', 'tareas', 'recordatorios'].includes(String(args.category ?? '')),
        detail: 'categoría debe ser una de las permitidas',
        severity: 'critical',
      });
      checks.push({
        name: 'contenido_presente',
        passed: typeof args.content === 'string' && args.content.trim().length > 0,
        detail: 'content requerido',
        severity: 'critical',
      });
      break;

    default:
      // Para herramientas desconocidas, solo comprobación básica
      checks.push({
        name: 'args_no_vacios',
        passed: args && Object.keys(args).length > 0,
        detail: 'la herramienta requiere argumentos',
        severity: 'info',
      });
  }

  const critical = checks.filter((c) => c.severity === 'critical' && !c.passed).length;
  return {
    ok: critical === 0,
    checks,
    message: critical > 0 ? '❌ Argumentos inválidos para la acción.' : '✅ Argumentos válidos.',
  };
}
