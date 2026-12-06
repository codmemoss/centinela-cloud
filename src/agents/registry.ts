import crypto from 'node:crypto';
import { config, isCloudEnvironment, isLocalhostUrl, supabaseKey } from '../config/env.js';
import { getMemoryStore, getSharedMemoryUserId, getSupabaseServiceClient } from '../memory/memory.js';

export type AgentProtocol = 'http_webhook' | 'mcp_http' | 'n8n_workflow';
export type AgentStatus = 'active' | 'paused' | 'error' | 'offline';

export interface CloudAgentRecord {
  name: string;
  displayName: string;
  role: string;
  protocol: AgentProtocol;
  endpointUrl: string;
  healthUrl?: string;
  authHeader: string;
  authSecretEnc?: string | null;
  allowedOwners: string[];
  status: AgentStatus;
  lastHealthAt?: string | null;
  lastHealthOk?: boolean | null;
  metadata?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

export interface AgentDispatchResult {
  name: string;
  displayName: string;
  ok: boolean;
  statusCode: number;
  responseText: string;
}

const FALLBACK_KV_KEY = 'system:agents_registry';
const REQUEST_TIMEOUT_MS = 35_000;

/** Normaliza el identificador único de agente/proyecto a slug minúsculo seguro. */
export function normalizeAgentSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

/** Valida que una URL sea HTTP/HTTPS pública cuando Centinela opera en la nube. */
export function validateAgentUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`URL inválida: "${rawUrl}".`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Protocolo no permitido (${parsed.protocol}); usa https:// o http://.`);
  }
  if (isCloudEnvironment() && isLocalhostUrl(trimmed)) {
    throw new Error(
      'En modo nube 24/7 no se permiten URLs locales (localhost/127.0.0.1); despliega el agente en la nube y usa su URL HTTPS pública.',
    );
  }
  return parsed.toString().replace(/\/+$/, '');
}

function deriveCipherKey(): Buffer {
  const seed = supabaseKey || config.TELEGRAM_BOT_TOKEN || 'centinela-default-seed';
  return crypto.createHash('sha256').update(`centinela-agents:${seed}`).digest();
}

export function encryptAgentSecret(plainSecret?: string | null): string | null {
  const trimmed = plainSecret?.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('env:')) return trimmed;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveCipherKey(), iv);
  const encrypted = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function resolveAgentSecret(stored?: string | null): string | null {
  if (!stored) return null;
  if (stored.startsWith('env:')) {
    const varName = stored.slice(4).trim();
    return varName && process.env[varName] ? process.env[varName]!.trim() : null;
  }
  if (!stored.startsWith('v1:')) return stored;
  const parts = stored.split(':');
  if (parts.length !== 4) return null;
  try {
    const iv = Buffer.from(parts[1], 'hex');
    const tag = Buffer.from(parts[2], 'hex');
    const encrypted = Buffer.from(parts[3], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveCipherKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export function maskSecret(stored?: string | null): string {
  if (!stored) return '(sin secreto propio; usa N8N_WEBHOOK_SECRET o firma Centinela)';
  if (stored.startsWith('env:')) return stored;
  const plain = resolveAgentSecret(stored);
  if (!plain) return '(cifrado)';
  return plain.length > 4 ? `***${plain.slice(-4)}` : '****';
}

function rowToRecord(row: any): CloudAgentRecord {
  return {
    name: String(row.name),
    displayName: String(row.display_name || row.name),
    role: String(row.role || 'Agente subordinado'),
    protocol: (row.protocol as AgentProtocol) || 'http_webhook',
    endpointUrl: String(row.endpoint_url),
    healthUrl: row.health_url ? String(row.health_url) : undefined,
    authHeader: String(row.auth_header || 'x-centinela-secret'),
    authSecretEnc: row.auth_secret_enc ?? null,
    allowedOwners: Array.isArray(row.allowed_owners) ? row.allowed_owners.map(String) : [],
    status: (row.status as AgentStatus) || 'active',
    lastHealthAt: row.last_health_at ? String(row.last_health_at) : null,
    lastHealthOk: typeof row.last_health_ok === 'boolean' ? row.last_health_ok : null,
    metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined,
  };
}

class AgentRegistryStore {
  private async readFallbackList(): Promise<CloudAgentRecord[]> {
    const memory = getMemoryStore();
    const owner = getSharedMemoryUserId(config.ALLOWED_TELEGRAM_USER_ID[0] || '0');
    const raw = await memory.getMemory(owner, FALLBACK_KV_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as CloudAgentRecord[]) : [];
    } catch {
      return [];
    }
  }

  private async writeFallbackList(list: CloudAgentRecord[]): Promise<void> {
    const memory = getMemoryStore();
    const owner = getSharedMemoryUserId(config.ALLOWED_TELEGRAM_USER_ID[0] || '0');
    await memory.setMemory(owner, FALLBACK_KV_KEY, JSON.stringify(list));
  }

  async audit(eventType: string, payload: Record<string, unknown>, severity: 'info' | 'warn' | 'error' = 'info'): Promise<void> {
    const client = getSupabaseServiceClient();
    if (!client) return;
    try {
      await client.from('centinela_audit_logs').insert({
        event_type: eventType,
        severity,
        payload,
      });
    } catch {
      // No interrumpir flujo principal por fallo de auditoría
    }
  }

  async upsertAgent(input: {
    name: string;
    role: string;
    endpointUrl: string;
    healthUrl?: string;
    protocol?: AgentProtocol;
    authHeader?: string;
    authSecret?: string;
    metadata?: Record<string, unknown>;
  }): Promise<CloudAgentRecord> {
    const slug = normalizeAgentSlug(input.name);
    if (!slug) throw new Error('El nombre del agente debe contener letras o números.');

    const endpointUrl = validateAgentUrl(input.endpointUrl);
    const healthUrl = input.healthUrl?.trim() ? validateAgentUrl(input.healthUrl) : undefined;
    const protocol: AgentProtocol = input.protocol || 'http_webhook';
    const authHeader = (input.authHeader || 'x-centinela-secret').trim();
    const authSecretEnc = encryptAgentSecret(input.authSecret);
    const allowedOwners = [...config.ALLOWED_TELEGRAM_USER_ID];
    const nowIso = new Date().toISOString();

    const record: CloudAgentRecord = {
      name: slug,
      displayName: input.name.trim(),
      role: input.role.trim() || 'Agente subordinado en la nube',
      protocol,
      endpointUrl,
      healthUrl,
      authHeader,
      authSecretEnc,
      allowedOwners,
      status: 'active',
      metadata: input.metadata ?? {},
      updatedAt: nowIso,
    };

    const client = getSupabaseServiceClient();
    if (client) {
      const { data, error } = await client
        .from('centinela_agents')
        .upsert(
          {
            name: record.name,
            display_name: record.displayName,
            role: record.role,
            protocol: record.protocol,
            endpoint_url: record.endpointUrl,
            health_url: record.healthUrl ?? null,
            auth_header: record.authHeader,
            ...(authSecretEnc !== null ? { auth_secret_enc: authSecretEnc } : {}),
            allowed_owners: record.allowedOwners,
            status: 'active',
            metadata: record.metadata,
            updated_at: nowIso,
          },
          { onConflict: 'name' },
        )
        .select('*')
        .single();

      if (!error && data) {
        await this.audit('agent_registered', { name: slug, protocol, endpointUrl });
        return rowToRecord(data);
      }
      if (error) {
        console.warn('[Orquestador] Fallback de registro por error Supabase:', error.message);
      }
    }

    const list = await this.readFallbackList();
    const idx = list.findIndex((a) => a.name === slug);
    if (idx >= 0) {
      list[idx] = {
        ...list[idx],
        ...record,
        authSecretEnc: authSecretEnc ?? list[idx].authSecretEnc,
      };
    } else {
      list.push({ ...record, createdAt: nowIso });
    }
    await this.writeFallbackList(list);
    await this.audit('agent_registered', { name: slug, protocol, endpointUrl, storage: 'fallback' });
    return list.find((a) => a.name === slug)!;
  }

  async listAgents(): Promise<CloudAgentRecord[]> {
    const client = getSupabaseServiceClient();
    if (client) {
      const { data, error } = await client
        .from('centinela_agents')
        .select('*')
        .order('name', { ascending: true });
      if (!error && data) {
        return data.map(rowToRecord);
      }
    }
    return (await this.readFallbackList()).sort((a, b) => a.name.localeCompare(b.name));
  }

  async getAgent(nameOrSlug: string): Promise<CloudAgentRecord | null> {
    const slug = normalizeAgentSlug(nameOrSlug);
    if (!slug) return null;
    const all = await this.listAgents();
    return all.find((a) => a.name === slug) ?? null;
  }

  async updateAgentState(
    nameOrSlug: string,
    patch: { status?: AgentStatus; lastHealthAt?: string; lastHealthOk?: boolean },
  ): Promise<CloudAgentRecord | null> {
    const slug = normalizeAgentSlug(nameOrSlug);
    const nowIso = new Date().toISOString();
    const client = getSupabaseServiceClient();
    if (client) {
      const dbPatch: Record<string, unknown> = { updated_at: nowIso };
      if (patch.status) dbPatch.status = patch.status;
      if (patch.lastHealthAt !== undefined) dbPatch.last_health_at = patch.lastHealthAt;
      if (patch.lastHealthOk !== undefined) dbPatch.last_health_ok = patch.lastHealthOk;

      const { data, error } = await client
        .from('centinela_agents')
        .update(dbPatch)
        .eq('name', slug)
        .select('*')
        .maybeSingle();

      if (!error && data) {
        return rowToRecord(data);
      }
    }

    const list = await this.readFallbackList();
    const idx = list.findIndex((a) => a.name === slug);
    if (idx < 0) return null;
    list[idx] = { ...list[idx], ...patch, updatedAt: nowIso };
    await this.writeFallbackList(list);
    return list[idx];
  }

  async removeAgent(nameOrSlug: string): Promise<boolean> {
    const slug = normalizeAgentSlug(nameOrSlug);
    const client = getSupabaseServiceClient();
    if (client) {
      const { error, count } = await client
        .from('centinela_agents')
        .delete({ count: 'exact' })
        .eq('name', slug);
      if (!error) {
        await this.audit('agent_removed', { name: slug });
        return (count ?? 0) > 0;
      }
    }

    const list = await this.readFallbackList();
    const filtered = list.filter((a) => a.name !== slug);
    if (filtered.length === list.length) return false;
    await this.writeFallbackList(filtered);
    await this.audit('agent_removed', { name: slug, storage: 'fallback' });
    return true;
  }

  /** Valida un secreto entrante contra cualquier agente activo registrado (para /agent-event). */
  async findAuthorizedAgentBySecret(providedSecret: string, agentName?: string): Promise<CloudAgentRecord | null> {
    if (!providedSecret) return null;
    const candidates = agentName
      ? [await this.getAgent(agentName)].filter((a): a is CloudAgentRecord => Boolean(a))
      : await this.listAgents();

    for (const agent of candidates) {
      if (agent.status === 'paused') continue;
      const secret = resolveAgentSecret(agent.authSecretEnc);
      if (!secret) continue;
      const a = Buffer.from(providedSecret, 'utf8');
      const b = Buffer.from(secret, 'utf8');
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        return agent;
      }
    }
    return null;
  }

  async checkHealth(agent: CloudAgentRecord): Promise<{ ok: boolean; statusCode: number; detail: string }> {
    const targetUrl = agent.healthUrl || agent.endpointUrl;
    if (isCloudEnvironment() && isLocalhostUrl(targetUrl)) {
      return { ok: false, statusCode: 0, detail: 'URL localhost bloqueada en modo nube' };
    }
    const nowIso = new Date().toISOString();
    try {
      const headers: Record<string, string> = { Accept: 'application/json, text/plain;q=0.9' };
      const secret = resolveAgentSecret(agent.authSecretEnc);
      if (secret) {
        headers[agent.authHeader] = /^authorization$/i.test(agent.authHeader) && !secret.startsWith('Bearer ')
          ? `Bearer ${secret}`
          : secret;
      }
      const res = await fetch(targetUrl, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const text = (await res.text().catch(() => '')).slice(0, 300);
      const ok = res.ok;
      await this.updateAgentState(agent.name, {
        status: ok ? 'active' : 'error',
        lastHealthAt: nowIso,
        lastHealthOk: ok,
      });
      return { ok, statusCode: res.status, detail: text || `HTTP ${res.status}` };
    } catch (err: any) {
      await this.updateAgentState(agent.name, {
        status: 'offline',
        lastHealthAt: nowIso,
        lastHealthOk: false,
      });
      return { ok: false, statusCode: 0, detail: err?.message || 'Sin conexión' };
    }
  }

  async dispatchCommand(
    agent: CloudAgentRecord,
    command: string,
    payload: unknown,
    requestedByUserId: string,
  ): Promise<AgentDispatchResult> {
    if (agent.status === 'paused') {
      return {
        name: agent.name,
        displayName: agent.displayName,
        ok: false,
        statusCode: 0,
        responseText: 'El agente está pausado actualmente (usa set_cloud_agent_status para reactivarlo).',
      };
    }

    if (isCloudEnvironment() && isLocalhostUrl(agent.endpointUrl)) {
      return {
        name: agent.name,
        displayName: agent.displayName,
        ok: false,
        statusCode: 0,
        responseText: 'URL localhost bloqueada en modo nube.',
      };
    }

    const sharedSecret =
      resolveAgentSecret(agent.authSecretEnc) || config.N8N_WEBHOOK_SECRET?.trim() || '';
    const envelope = {
      issuer: 'Centinela',
      authority: 'Luis-Guillermo->Centinela',
      authorizedOwners:
        agent.allowedOwners.length > 0 ? agent.allowedOwners : config.ALLOWED_TELEGRAM_USER_ID,
      requestedBy: requestedByUserId,
      targetAgent: agent.name,
      command,
      payload: payload ?? {},
      issuedAt: new Date().toISOString(),
    };
    const bodyString = JSON.stringify(envelope);
    const signature = sharedSecret
      ? crypto.createHmac('sha256', sharedSecret).update(bodyString).digest('hex')
      : '';

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/plain;q=0.9',
      'x-centinela-authority': 'Luis-Guillermo->Centinela',
      'x-centinela-owner-id': requestedByUserId,
    };
    if (sharedSecret) {
      headers[agent.authHeader] =
        /^authorization$/i.test(agent.authHeader) && !sharedSecret.startsWith('Bearer ')
          ? `Bearer ${sharedSecret}`
          : sharedSecret;
      headers['x-centinela-signature'] = signature;
    }

    try {
      const res = await fetch(agent.endpointUrl, {
        method: 'POST',
        headers,
        body: bodyString,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const text = await res.text().catch(() => '');
      await this.audit(
        'agent_command_dispatched',
        {
          targetAgent: agent.name,
          requestedBy: requestedByUserId,
          command: command.slice(0, 200),
          ok: res.ok,
          statusCode: res.status,
        },
        res.ok ? 'info' : 'warn',
      );
      if (res.ok) {
        await this.updateAgentState(agent.name, { status: 'active' });
      }
      return {
        name: agent.name,
        displayName: agent.displayName,
        ok: res.ok,
        statusCode: res.status,
        responseText: text.slice(0, 3000) || `HTTP ${res.status}`,
      };
    } catch (err: any) {
      await this.audit(
        'agent_command_error',
        { targetAgent: agent.name, command: command.slice(0, 200), error: err?.message },
        'error',
      );
      return {
        name: agent.name,
        displayName: agent.displayName,
        ok: false,
        statusCode: 0,
        responseText: err?.message || 'Error de conexión al enviar orden',
      };
    }
  }
}

export const agentRegistry = new AgentRegistryStore();

