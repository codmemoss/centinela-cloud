/**
 * services/notification_policy.ts
 * Política de notificaciones para minimizar ruido:
 *
 *  1. Un único reporte general cada N horas (por defecto 5).
 *  2. Una alerta solo cuando el acumulado cruza un umbral de mejora
 *     (25 / 100 / 500 / 1000 USD por defecto), una vez por umbral.
 *  3. Las ganancias pequeñas no generan mensajes sueltos: se acumulan en el
 *     siguiente reporte (ver `deliverProfitAlert` y `CENTINELA_INSTANT_ALERT_MIN_USD`).
 *
 * El estado vive en Supabase (`centinela_notification_state`) para que un
 * reinicio de Render no repita reportes ni reinicie los umbrales.
 */

import { sendTelegramText } from './crm_alerts.js';
import { buildDigestReport, describeTier, fetchProfitRows, parseThresholds } from './reports.js';
import { selectRows, upsertRow } from './supabase_rest.js';

const STATE_ID = 'notification_policy';
const CHECK_EVERY_MS = 5 * 60 * 1000;

interface PolicyState {
  lastDigestAt: string | null;
  unlockedTiers: number[];
  lastThresholdAt: string | null;
}

const memoryState: PolicyState = {
  lastDigestAt: null,
  unlockedTiers: [],
  lastThresholdAt: null,
};

function digestHours(): number {
  const raw = Number(process.env.CENTINELA_DIGEST_HOURS ?? 5);
  return Number.isFinite(raw) && raw > 0 ? Math.min(raw, 168) : 5;
}

function notificationsDisabled(): boolean {
  return process.env.CENTINELA_NOTIFICATIONS === '0';
}

async function loadState(): Promise<PolicyState> {
  const result = await selectRows<{ value?: Partial<PolicyState> }>(
    `centinela_notification_state?id=eq.${STATE_ID}&select=value`,
  );
  const stored = result.ok ? result.rows[0]?.value : undefined;
  if (stored) {
    memoryState.lastDigestAt = stored.lastDigestAt ?? memoryState.lastDigestAt;
    memoryState.unlockedTiers = Array.isArray(stored.unlockedTiers)
      ? stored.unlockedTiers.filter((tier): tier is number => typeof tier === 'number' && tier > 0)
      : memoryState.unlockedTiers;
    memoryState.lastThresholdAt = stored.lastThresholdAt ?? memoryState.lastThresholdAt;
  }
  return { ...memoryState, unlockedTiers: [...memoryState.unlockedTiers] };
}

async function saveState(state: PolicyState): Promise<void> {
  memoryState.lastDigestAt = state.lastDigestAt;
  memoryState.unlockedTiers = [...state.unlockedTiers];
  memoryState.lastThresholdAt = state.lastThresholdAt;
  await upsertRow(
    'centinela_notification_state',
    { id: STATE_ID, value: state, updated_at: new Date().toISOString() },
    'id',
  );
}

export interface NotificationCycleResult {
  ok: boolean;
  skipped?: string;
  digestSent: boolean;
  thresholdsSent: number[];
  lifetimeProfitUsd?: number;
}

/**
 * Ejecuta un ciclo: envía el digest si toca y alerta de umbrales nuevos.
 * `force` ignora la ventana horaria (solo para pruebas o petición explícita).
 */
export async function runNotificationCycle(force = false): Promise<NotificationCycleResult> {
  if (notificationsDisabled()) {
    return { ok: true, skipped: 'DESACTIVADAS', digestSent: false, thresholdsSent: [] };
  }

  const state = await loadState();
  const thresholds = parseThresholds();
  const hours = digestHours();
  const now = Date.now();
  const lastDigest = state.lastDigestAt ? Date.parse(state.lastDigestAt) : NaN;
  const digestDue = force || Number.isNaN(lastDigest) || now - lastDigest >= hours * 3_600_000;

  let digestSent = false;
  let lifetimeProfitUsd: number | undefined;

  if (digestDue) {
    const windowStartIso = Number.isNaN(lastDigest)
      ? new Date(now - hours * 3_600_000).toISOString()
      : new Date(lastDigest).toISOString();
    const digest = await buildDigestReport(windowStartIso, state.unlockedTiers, thresholds);
    lifetimeProfitUsd = digest.totals.lifetimeProfitUsd;
    const delivery = await sendTelegramText(digest.text);
    // DRY_RUN cuenta como entregado para no reenviar en bucle.
    if (delivery.delivered || delivery.reason === 'DRY_RUN') {
      state.lastDigestAt = new Date(now).toISOString();
      digestSent = true;
    }
  }

  // Alertas de umbral: independientes del digest, una sola vez por umbral.
  let thresholdsSent: number[] = [];
  if (lifetimeProfitUsd === undefined) {
    const snapshot = await fetchProfitRows();
    lifetimeProfitUsd = snapshot.rows.reduce((sum, row) => sum + row.company_net_margin_usd, 0);
  }
  const crossed = thresholds.filter(
    (tier) => lifetimeProfitUsd !== undefined && lifetimeProfitUsd >= tier && !state.unlockedTiers.includes(tier),
  );
  if (crossed.length > 0) {
    const top = crossed[crossed.length - 1];
    const lines = [
      `[CENTINELA | UMBRAL DE MEJORA] Acumulado ${Math.round((lifetimeProfitUsd ?? 0) * 100) / 100} USD.`,
      crossed.length === 1
        ? `Cruzaste el umbral de $${top} USD.`
        : `Cruzaste ${crossed.length} umbrales: ${crossed.map((tier) => `$${tier}`).join(', ')} USD.`,
      `Siguiente paso sugerido: ${describeTier(top)}.`,
      'Las compras siguen requiriendo tu aprobación (HITL) antes de ejecutarse.',
    ];
    const delivery = await sendTelegramText(lines.join('\n'));
    if (delivery.delivered || delivery.reason === 'DRY_RUN') {
      state.unlockedTiers = [...new Set([...state.unlockedTiers, ...crossed])].sort((a, b) => a - b);
      state.lastThresholdAt = new Date(now).toISOString();
      thresholdsSent = crossed;
    }
  }

  if (digestSent || thresholdsSent.length > 0) {
    await saveState(state);
  }

  return { ok: true, digestSent, thresholdsSent, lifetimeProfitUsd };
}

let started = false;

/** Arranca el planificador: primer chequeo a los 20 s y luego cada 5 min. */
export function startNotificationScheduler(): void {
  if (started) return;
  started = true;

  const run = () => {
    runNotificationCycle().catch((err: unknown) => {
      console.error('[NotificationPolicy] Error en ciclo:', err instanceof Error ? err.message : err);
    });
  };

  setTimeout(run, 20_000);
  setInterval(run, CHECK_EVERY_MS);
  console.log(
    `[NotificationPolicy] Activo: reporte cada ${digestHours()} h · umbrales ${parseThresholds().join('/')} USD · chequeo cada 5 min.`,
  );
}
