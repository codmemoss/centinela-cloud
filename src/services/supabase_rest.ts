/**
 * services/supabase_rest.ts
 * Acceso REST mínimo a Supabase para el runtime en la nube (sin SDK).
 * Usa las cabeceras `apikey` + `Authorization` con la service_role.
 */

import { config } from '../config/env.js';

function baseUrl(): string | null {
  const url = (config.SUPABASE_URL || '').replace(/\/+$/, '');
  return url || null;
}

function authHeaders(): Record<string, string> | null {
  const key = config.SUPABASE_SERVICE_ROLE_KEY || config.SUPABASE_KEY || '';
  if (!key) return null;
  return { apikey: key, Authorization: `Bearer ${key}`, Accept: 'application/json' };
}

export interface RestResult<T> {
  ok: boolean;
  rows: T[];
  reason?: string;
}

/** GET a `/rest/v1/<path>`. Devuelve filas o un motivo de fallo. */
export async function selectRows<T = Record<string, unknown>>(path: string): Promise<RestResult<T>> {
  const base = baseUrl();
  const headers = authHeaders();
  if (!base || !headers) return { ok: false, rows: [], reason: 'SUPABASE_NO_CONFIGURADO' };

  try {
    const res = await fetch(`${base}/rest/v1/${path}`, { headers, signal: AbortSignal.timeout(3000) });
    if (!res.ok) return { ok: false, rows: [], reason: `SUPABASE_HTTP_${res.status}` };
    const rows = (await res.json()) as T[];
    return { ok: true, rows: Array.isArray(rows) ? rows : [] };
  } catch (err) {
    return { ok: false, rows: [], reason: err instanceof Error ? err.message : 'SUPABASE_ERROR' };
  }
}

/** UPSERT de una fila JSON (PostgREST `Prefer: resolution=merge-duplicates`). */
export async function upsertRow(
  table: string,
  row: Record<string, unknown>,
  onConflict: string,
): Promise<boolean> {
  const base = baseUrl();
  const headers = authHeaders();
  if (!base || !headers) return false;

  try {
    const res = await fetch(`${base}/rest/v1/${table}?on_conflict=${encodeURIComponent(onConflict)}`, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify(row),
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Borra una fila por igualdad simple (`column=eq.value`). */
export async function deleteRow(table: string, column: string, value: string): Promise<boolean> {
  const base = baseUrl();
  const headers = authHeaders();
  if (!base || !headers) return false;

  try {
    const res = await fetch(`${base}/rest/v1/${table}?${encodeURIComponent(column)}=eq.${encodeURIComponent(value)}`, {
      method: 'DELETE',
      headers: { ...headers, Prefer: 'return=minimal' },
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
