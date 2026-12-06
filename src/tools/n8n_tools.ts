import { config, getActiveN8nBaseUrl } from '../config/env.js';
import { ToolDefinition } from './types.js';

const N8N_HTTP_TIMEOUT_MS = 35_000;

async function callN8nApi(
  pathSuffix: string,
  options: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown } = {},
): Promise<{ ok: boolean; status: number; data: any; rawText: string }> {
  const baseUrl = getActiveN8nBaseUrl();
  if (!baseUrl) {
    throw new Error(
      'No hay una URL de n8n válida en la nube (configura N8N_BASE_URL o N8N_MCP_URL con HTTPS público, nunca localhost/127.0.0.1).',
    );
  }
  const apiKey = config.N8N_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'Falta N8N_API_KEY en las variables de entorno para administrar flujos vía REST API de n8n en la nube.',
    );
  }

  const cleanSuffix = pathSuffix.startsWith('/') ? pathSuffix : `/${pathSuffix}`;
  const res = await fetch(`${baseUrl}/api/v1${cleanSuffix}`, {
    method: options.method ?? 'GET',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-N8N-API-KEY': apiKey,
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(N8N_HTTP_TIMEOUT_MS),
  });

  const rawText = await res.text().catch(() => '');
  let data: any = null;
  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch {
    data = null;
  }

  return { ok: res.ok, status: res.status, data, rawText };
}

function summarizeWorkflows(items: any[]): string {
  if (!Array.isArray(items) || items.length === 0) {
    return 'No hay flujos registrados actualmente en n8n.';
  }
  return items
    .map((w) => {
      const state = w.active ? 'ACTIVO' : 'INACTIVO';
      const nodesCount = Array.isArray(w.nodes) ? w.nodes.length : 0;
      return `- [${state}] ${w.name || '(sin nombre)'} | ID: ${w.id} | nodos: ${nodesCount}`;
    })
    .join('\n');
}

function sanitizeWebhookPath(rawPath: string): string {
  const cleaned = rawPath.trim().replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('..') || /^https?:\/\//i.test(cleaned)) {
    throw new Error('Ruta de webhook inválida: indica solo el path relativo (ej: "centinela-alerta").');
  }
  return cleaned;
}

export const n8nTools: ToolDefinition[] = [
  {
    name: 'n8n_list_workflows',
    description:
      'Lista todos los flujos de trabajo disponibles en la instancia de n8n en la nube (activos o inactivos), mostrando nombre, ID y estado. Requiere N8N_API_KEY.',
    parameters: {
      type: 'object',
      properties: {
        activeOnly: {
          type: 'boolean',
          description: 'Si es true, lista únicamente los flujos activos.',
        },
        limit: {
          type: 'number',
          description: 'Cantidad máxima de flujos a devolver (por defecto 25).',
        },
      },
    },
    execute: async (args) => {
      try {
        const limit = Math.min(Math.max(Number(args.limit) || 25, 1), 100);
        const query = new URLSearchParams({ limit: String(limit) });
        if (args.activeOnly === true) {
          query.set('active', 'true');
        }
        const res = await callN8nApi(`/workflows?${query.toString()}`);
        if (!res.ok) {
          return `❌ Error consultando flujos en n8n (HTTP ${res.status}): ${res.data?.message || res.rawText.slice(0, 300)}`;
        }
        const items = Array.isArray(res.data?.data) ? res.data.data : [];
        return `📋 Flujos en n8n (${items.length}):\n${summarizeWorkflows(items)}`;
      } catch (err: any) {
        return `❌ ${err.message}`;
      }
    },
  },
  {
    name: 'n8n_create_workflow',
    description:
      'Crea un nuevo flujo de trabajo en n8n en la nube usando JSON válido (name, nodes, connections, settings) vía API REST y opcionalmente lo activa. Requiere N8N_API_KEY.',
    parameters: {
      type: 'object',
      properties: {
        workflowJson: {
          type: 'string',
          description:
            'JSON serializado del flujo n8n con al menos name (string), nodes (array), connections (object) y settings (object).',
        },
        activate: {
          type: 'boolean',
          description: 'Si es true, activa el flujo inmediatamente tras crearlo.',
        },
      },
      required: ['workflowJson'],
    },
    execute: async (args) => {
      let parsed: Record<string, any>;
      try {
        parsed = JSON.parse(String(args.workflowJson || ''));
      } catch {
        return '❌ workflowJson no es un JSON válido.';
      }
      if (!parsed || typeof parsed !== 'object' || !parsed.name || !Array.isArray(parsed.nodes)) {
        return '❌ El JSON del flujo debe incluir al menos "name" y el arreglo "nodes".';
      }
      if (!parsed.connections || typeof parsed.connections !== 'object') {
        parsed.connections = {};
      }
      if (!parsed.settings || typeof parsed.settings !== 'object') {
        parsed.settings = {};
      }

      try {
        const created = await callN8nApi('/workflows', { method: 'POST', body: parsed });
        if (!created.ok) {
          return `❌ Error creando flujo en n8n (HTTP ${created.status}): ${created.data?.message || created.rawText.slice(0, 400)}`;
        }
        const id = created.data?.id;
        let statusLine = 'Creado en estado INACTIVO.';
        if (args.activate === true && id) {
          const act = await callN8nApi(`/workflows/${encodeURIComponent(String(id))}/activate`, { method: 'POST' });
          statusLine = act.ok
            ? 'Activado correctamente.'
            : `Creado, pero falló al activar (HTTP ${act.status}): ${act.data?.message || act.rawText.slice(0, 200)}`;
        }
        return `✅ Flujo "${created.data?.name || parsed.name}" creado en n8n en la nube (ID: ${id}). ${statusLine}`;
      } catch (err: any) {
        return `❌ ${err.message}`;
      }
    },
  },
  {
    name: 'n8n_activate_workflow',
    description:
      'Activa o desactiva un flujo de trabajo existente en n8n en la nube por su ID. Requiere N8N_API_KEY.',
    parameters: {
      type: 'object',
      properties: {
        workflowId: {
          type: 'string',
          description: 'ID del flujo de trabajo en n8n.',
        },
        active: {
          type: 'boolean',
          description: 'true para activar el flujo, false para desactivarlo (por defecto true).',
        },
      },
      required: ['workflowId'],
    },
    execute: async (args) => {
      const id = String(args.workflowId || '').trim();
      if (!id) return '❌ Falta workflowId.';
      const shouldActivate = args.active !== false;
      const endpoint = `/workflows/${encodeURIComponent(id)}/${shouldActivate ? 'activate' : 'deactivate'}`;
      try {
        const res = await callN8nApi(endpoint, { method: 'POST' });
        if (!res.ok) {
          return `❌ No se pudo ${shouldActivate ? 'activar' : 'desactivar'} el flujo ${id} (HTTP ${res.status}): ${res.data?.message || res.rawText.slice(0, 300)}`;
        }
        return `✅ Flujo ${id} ${shouldActivate ? 'activado' : 'desactivado'} correctamente en n8n.`;
      } catch (err: any) {
        return `❌ ${err.message}`;
      }
    },
  },
  {
    name: 'n8n_trigger_webhook',
    description:
      'Dispara un webhook publicado en n8n en la nube (ruta relativa bajo /webhook/ o /webhook-test/) enviando un payload JSON y devolviendo la respuesta.',
    parameters: {
      type: 'object',
      properties: {
        webhookPath: {
          type: 'string',
          description: 'Ruta relativa del webhook en n8n (ej: "nuevo-cliente" o "resumen-diario").',
        },
        payloadJson: {
          type: 'string',
          description: 'Objeto JSON serializado a enviar en el cuerpo del POST (por defecto "{}").',
        },
        isTest: {
          type: 'boolean',
          description: 'Si es true usa /webhook-test/ en lugar de /webhook/.',
        },
      },
      required: ['webhookPath'],
    },
    execute: async (args) => {
      const baseUrl = getActiveN8nBaseUrl();
      if (!baseUrl) {
        return '❌ No hay URL HTTPS pública de n8n configurada (N8N_BASE_URL o N8N_MCP_URL).';
      }
      let relPath: string;
      try {
        relPath = sanitizeWebhookPath(String(args.webhookPath || ''));
      } catch (err: any) {
        return `❌ ${err.message}`;
      }

      let bodyPayload: unknown = {};
      if (args.payloadJson && String(args.payloadJson).trim()) {
        try {
          bodyPayload = JSON.parse(String(args.payloadJson));
        } catch {
          return '❌ payloadJson no es un JSON válido.';
        }
      }

      const prefix = args.isTest === true ? 'webhook-test' : 'webhook';
      const targetUrl = `${baseUrl}/${prefix}/${relPath}`;
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/plain;q=0.9',
      };
      if (config.N8N_WEBHOOK_SECRET?.trim()) {
        headers['x-centinela-secret'] = config.N8N_WEBHOOK_SECRET.trim();
      }

      try {
        const res = await fetch(targetUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(bodyPayload),
          signal: AbortSignal.timeout(N8N_HTTP_TIMEOUT_MS),
        });
        const text = await res.text().catch(() => '');
        if (!res.ok) {
          return `❌ El webhook de n8n respondió HTTP ${res.status}: ${text.slice(0, 400)}`;
        }
        return `✅ Webhook /${prefix}/${relPath} ejecutado (HTTP ${res.status}):\n${text.slice(0, 3000) || '(sin cuerpo de respuesta)'}`;
      } catch (err: any) {
        return `❌ Error al invocar webhook de n8n en la nube: ${err.message}`;
      }
    },
  },
];
