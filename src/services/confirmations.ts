/**
 * services/confirmations.ts
 * Puerta de confirmación obligatoria antes de ejecutar cualquier acción.
 *
 * Regla del operador: Centinela puede ejecutar lo que se le pida, pero SIEMPRE
 * debe pedir permiso primero. Las herramientas de solo lectura (reportes,
 * búsquedas, listados) no requieren permiso; todo lo demás sí (fail-closed).
 *
 * La acción pendiente se guarda en memoria y en Supabase para sobrevivir a un
 * reinicio de Render, con caducidad de 10 minutos.
 */

import { deleteRow, selectRows, upsertRow } from './supabase_rest.js';

const STATE_TABLE = 'centinela_notification_state';
const TTL_MS = 10 * 60 * 1000;
const keyFor = (chatId: string) => `pending_action:${chatId}`;

export interface PendingAction {
  tool: string;
  args: Record<string, unknown>;
  chatId: string;
  createdAt: string;
  expiresAt: string;
  summary: string;
}

const memory = new Map<string, PendingAction>();

/**
 * Herramientas que solo leen datos y nunca modifican nada externo.
 * Cualquier herramienta que no esté aquí (o no empiece por un prefijo de
 * lectura) se considera acción y exige confirmación explícita.
 */
const READ_ONLY_TOOLS = new Set([
  'check_crm_profits',
  'preview_profit_alert',
  'read_gmail',
  'search_gmail',
  'list_gmail_folders',
  'search_memory',
  'list_memories',
  'read_skill',
  'list_skills',
  'n8n_list_workflows',
  'n8n_get_workflow',
  'get_weather',
]);

/** Prefijos que identifican lecturas aunque la herramienta sea nueva. */
const READ_ONLY_PREFIXES = ['read_', 'search_', 'list_', 'get_', 'preview_', 'check_', 'consultar_', 'ver_'];

export function toolRequiresConfirmation(toolName: string): boolean {
  const name = (toolName || '').trim();
  if (!name) return true;
  if (READ_ONLY_TOOLS.has(name)) return false;
  if (READ_ONLY_PREFIXES.some((prefix) => name.startsWith(prefix))) return false;
  return true;
}

const ACTION_LABELS: Record<string, string> = {
  send_gmail: 'enviar un correo electrónico',
  delete_gmail: 'borrar correos',
  send_telegram_message: 'enviar un mensaje de Telegram a un contacto',
  generate_image: 'generar una imagen',
  edit_image: 'editar una imagen',
  remember_fact: 'guardar un dato en la memoria persistente',
  forget_fact: 'borrar un dato de la memoria persistente',
  n8n_create_workflow: 'crear un flujo en n8n',
  n8n_activate_workflow: 'activar un flujo en n8n',
  n8n_deactivate_workflow: 'desactivar un flujo en n8n',
  n8n_trigger_webhook: 'ejecutar un flujo de n8n',
  read_skill: 'leer una habilidad',
};

function compactArgs(args: Record<string, unknown>, max = 260): string {
  try {
    const text = JSON.stringify(args);
    return text.length > max ? `${text.slice(0, max)}…` : text;
  } catch {
    return '(argumentos no serializables)';
  }
}

export function describeAction(tool: string, args: Record<string, unknown>): string {
  const label = ACTION_LABELS[tool] ?? `ejecutar la acción "${tool}"`;
  const detail = compactArgs(args);
  return `${label} (${tool}). Detalle: ${detail}`;
}

export function formatConfirmationMessage(action: PendingAction): string {
  return [
    '🔐 PERMISO REQUERIDO',
    '',
    `Quieres que ${action.summary}.`,
    '',
    'Responde "Sí" para ejecutarlo o "No" para cancelar.',
    'Caduca en 10 minutos.',
  ].join('\n');
}

export async function savePendingAction(
  chatId: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<PendingAction> {
  const now = Date.now();
  const action: PendingAction = {
    tool,
    args,
    chatId,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + TTL_MS).toISOString(),
    summary: describeAction(tool, args),
  };

  memory.set(chatId, action);
  await upsertRow(
    STATE_TABLE,
    { id: keyFor(chatId), value: action, updated_at: new Date(now).toISOString() },
    'id',
  );
  return action;
}

export async function takePendingAction(chatId: string): Promise<PendingAction | null> {
  let action = memory.get(chatId) ?? null;

  if (!action) {
    const result = await selectRows<{ value?: PendingAction }>(
      `${STATE_TABLE}?id=eq.${encodeURIComponent(keyFor(chatId))}&select=value`,
    );
    action = result.ok ? (result.rows[0]?.value ?? null) : null;
  }

  memory.delete(chatId);
  await deleteRow(STATE_TABLE, 'id', keyFor(chatId));

  if (!action) return null;

  const expires = Date.parse(action.expiresAt);
  if (Number.isNaN(expires) || expires < Date.now()) {
    return null;
  }
  return action;
}

/** Consulta la acción pendiente sin consumirla (para pedir Sí/No). */
export async function getPendingAction(chatId: string): Promise<PendingAction | null> {
  const cached = memory.get(chatId);
  const action =
    cached ??
    (await (async () => {
      const result = await selectRows<{ value?: PendingAction }>(
        `${STATE_TABLE}?id=eq.${encodeURIComponent(keyFor(chatId))}&select=value`,
      );
      return result.ok ? (result.rows[0]?.value ?? null) : null;
    })());

  if (!action) return null;
  const expires = Date.parse(action.expiresAt);
  if (Number.isNaN(expires) || expires < Date.now()) {
    await clearPendingAction(chatId);
    return null;
  }
  memory.set(chatId, action);
  return action;
}

export async function clearPendingAction(chatId: string): Promise<void> {
  memory.delete(chatId);
  await deleteRow(STATE_TABLE, 'id', keyFor(chatId));
}

function normalize(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[¡!¿?.,;:]/g, '')
    .replace(/\s+/g, ' ');
}

const AFFIRMATIVE = new Set([
  'si', 'sii', 'siii', 'dale', 'ejecuta', 'ejecutalo', 'adelante', 'ok', 'okay', 'confirmo', 'confirmado',
  'hazlo', 'hazlo ya', 'de acuerdo', 'vale', 'yes', 'y', '1', 'acepto', 'aprobado', 'autorizo',
]);

const NEGATIVE = new Set([
  'no', 'nop', 'cancela', 'cancelar', 'cancelalo', 'nada', 'mejor no', 'stop', 'detente', 'olvidalo',
  '0', 'rechazo', 'denegado', 'no autorizo',
]);

export function isAffirmation(text: string): boolean {
  const value = normalize(text);
  if (AFFIRMATIVE.has(value)) return true;
  return /^(si|dale|ejecuta|adelante|confirmo|hazlo|ok)\b/.test(value) && !/^no\b/.test(value);
}

export function isNegation(text: string): boolean {
  const value = normalize(text);
  if (NEGATIVE.has(value)) return true;
  return /^(no|cancela|mejor no|detente|olvidalo)\b/.test(value);
}
