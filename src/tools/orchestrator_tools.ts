import { AgentProtocol, agentRegistry, maskSecret } from '../agents/registry.js';
import { ToolDefinition } from './types.js';

export const orchestratorTools: ToolDefinition[] = [
  {
    name: 'register_cloud_agent',
    description:
      'Registra o actualiza un agente o proyecto futuro en la nube bajo la jerarquía de mando de Luis Guillermo y Centinela (guarda URL, salud y secreto cifrado en Supabase).',
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Nombre identificador único del agente o proyecto (ej: "agente-ventas", "crm-nube").',
        },
        role: {
          type: 'string',
          description: 'Rol o responsabilidad principal del agente.',
        },
        endpointUrl: {
          type: 'string',
          description: 'URL HTTPS pública en la nube donde el agente recibe órdenes por POST.',
        },
        healthUrl: {
          type: 'string',
          description: 'URL opcional de healthcheck GET (ej: "https://mi-agente.onrender.com/health").',
        },
        protocol: {
          type: 'string',
          description: 'Protocolo de comunicación del agente.',
          enum: ['http_webhook', 'mcp_http', 'n8n_workflow'],
        },
        authHeader: {
          type: 'string',
          description: 'Cabecera HTTP de autenticación (por defecto "x-centinela-secret"; opcional "Authorization").',
        },
        authSecret: {
          type: 'string',
          description: 'Token o secreto compartido cifrado en Supabase (o referencia "env:NOMBRE_VARIABLE").',
        },
      },
      required: ['name', 'role', 'endpointUrl'],
    },
    execute: async (args) => {
      try {
        const saved = await agentRegistry.upsertAgent({
          name: String(args.name || ''),
          role: String(args.role || ''),
          endpointUrl: String(args.endpointUrl || ''),
          healthUrl: args.healthUrl ? String(args.healthUrl) : undefined,
          protocol: (args.protocol as AgentProtocol) || 'http_webhook',
          authHeader: args.authHeader ? String(args.authHeader) : 'x-centinela-secret',
          authSecret: args.authSecret ? String(args.authSecret) : undefined,
        });
        return (
          `✅ Agente "${saved.displayName}" (${saved.name}) registrado bajo el mando de Luis Guillermo y Centinela.\n` +
          `- Rol: ${saved.role}\n` +
          `- Endpoint: ${saved.endpointUrl}\n` +
          `- Protocolo: ${saved.protocol}\n` +
          `- Seguridad: cabecera ${saved.authHeader} (${maskSecret(saved.authSecretEnc)}) + firma HMAC de autoridad`
        );
      } catch (err: any) {
        return `❌ No se pudo registrar el agente: ${err?.message || err}`;
      }
    },
  },
  {
    name: 'list_cloud_agents',
    description:
      'Lista todos los agentes y proyectos subordinados registrados actualmente bajo el control de Centinela.',
    parameters: {
      type: 'object',
      properties: {},
    },
    execute: async () => {
      const agents = await agentRegistry.listAgents();
      if (agents.length === 0) {
        return 'ℹ️ Todavía no hay proyectos ni agentes subordinados registrados bajo Centinela. Cuando despliegues uno en la nube, dime su nombre, rol, URL HTTPS y secreto para darlo de alta.';
      }
      return agents
        .map(
          (a) =>
            `- [${a.status.toUpperCase()}] ${a.displayName} (${a.name}) | ${a.role} | ${a.protocol} | ${a.endpointUrl} | secreto: ${maskSecret(a.authSecretEnc)}`,
        )
        .join('\n');
    },
  },
  {
    name: 'check_cloud_agents_health',
    description:
      'Comprueba en vivo el estado de salud (/health o endpoint) de uno o todos los agentes registrados en la nube.',
    parameters: {
      type: 'object',
      properties: {
        agentName: {
          type: 'string',
          description: 'Nombre del agente a verificar, o "all" / omitido para revisar todos los registrados.',
        },
      },
    },
    execute: async (args) => {
      const target = String(args.agentName || 'all').trim();
      const agents =
        !target || target.toLowerCase() === 'all' || target.toLowerCase() === 'todos'
          ? await agentRegistry.listAgents()
          : [await agentRegistry.getAgent(target)].filter((a): a is NonNullable<typeof a> => Boolean(a));

      if (agents.length === 0) {
        return target && target.toLowerCase() !== 'all' && target.toLowerCase() !== 'todos'
          ? `ℹ️ No existe ningún agente registrado llamado "${target}".`
          : 'ℹ️ Todavía no hay agentes subordinados registrados para revisar.';
      }

      const results = await Promise.all(
        agents.map(async (a) => {
          const check = await agentRegistry.checkHealth(a);
          return `- ${check.ok ? '🟢' : '🔴'} ${a.displayName} (${a.name}): HTTP ${check.statusCode} -> ${check.detail}`;
        }),
      );
      return `📡 Estado de salud de agentes en la nube (${results.length}):\n${results.join('\n')}`;
    },
  },
  {
    name: 'command_cloud_agent',
    description:
      'Envía una orden directa autenticada y firmada en nombre de Luis Guillermo y Centinela a un agente específico o a todos los agentes activos ("all").',
    parameters: {
      type: 'object',
      properties: {
        agentName: {
          type: 'string',
          description: 'Nombre del agente objetivo, o "all" para enviar la orden a todos los agentes activos.',
        },
        command: {
          type: 'string',
          description: 'Instrucción u orden concreta que el agente debe obedecer y ejecutar.',
        },
        payloadJson: {
          type: 'string',
          description: 'Datos adicionales opcionales en formato JSON serializado (por defecto "{}").',
        },
      },
      required: ['agentName', 'command'],
    },
    execute: async (args, context) => {
      const target = String(args.agentName || '').trim();
      const command = String(args.command || '').trim();
      if (!target || !command) {
        return '❌ Debes indicar el agente objetivo y la orden.';
      }

      let payload: unknown = {};
      if (args.payloadJson && String(args.payloadJson).trim()) {
        try {
          payload = JSON.parse(String(args.payloadJson));
        } catch {
          return '❌ payloadJson no es un JSON válido.';
        }
      }

      const isBroadcast = target.toLowerCase() === 'all' || target.toLowerCase() === 'todos';
      const targets = isBroadcast
        ? (await agentRegistry.listAgents()).filter((a) => a.status !== 'paused')
        : [await agentRegistry.getAgent(target)].filter((a): a is NonNullable<typeof a> => Boolean(a));

      if (targets.length === 0) {
        return isBroadcast
          ? 'ℹ️ No hay agentes activos registrados todavía para recibir órdenes.'
          : `ℹ️ No encontré ningún agente registrado llamado "${target}".`;
      }

      const results = await Promise.all(
        targets.map((a) => agentRegistry.dispatchCommand(a, command, payload, context.userId)),
      );

      return results
        .map((r) => `${r.ok ? '✅' : '❌'} [${r.displayName} (${r.name}) | HTTP ${r.statusCode}]: ${r.responseText}`)
        .join('\n\n');
    },
  },
  {
    name: 'set_cloud_agent_status',
    description:
      'Pausa, reactiva o elimina un agente subordinado del registro de control de Centinela.',
    parameters: {
      type: 'object',
      properties: {
        agentName: {
          type: 'string',
          description: 'Nombre del agente registrado.',
        },
        action: {
          type: 'string',
          description: 'Acción a aplicar sobre el agente.',
          enum: ['activate', 'pause', 'remove'],
        },
      },
      required: ['agentName', 'action'],
    },
    execute: async (args) => {
      const name = String(args.agentName || '').trim();
      const action = String(args.action || '').trim();
      if (!name) return '❌ Falta agentName.';

      if (action === 'remove') {
        const deleted = await agentRegistry.removeAgent(name);
        return deleted
          ? `🗑️ Agente "${name}" eliminado del registro de mando.`
          : `ℹ️ No existía ningún agente registrado llamado "${name}".`;
      }

      const nextStatus = action === 'pause' ? 'paused' : 'active';
      const updated = await agentRegistry.updateAgentState(name, { status: nextStatus });
      return updated
        ? `✅ Agente "${updated.displayName}" (${updated.name}) actualizado a estado: ${updated.status.toUpperCase()}.`
        : `ℹ️ No encontré ningún agente llamado "${name}".`;
    },
  },
];

