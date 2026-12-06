import { ToolDefinition } from './types.js';
import { getMemoryStore, getSharedMemoryUserId } from '../memory/memory.js';

export const memoryTools: ToolDefinition[] = [
  {
    name: 'remember_fact',
    description:
      'Guarda o actualiza un recuerdo persistente sobre un cliente, persona, preferencia, deuda o dato clave de Luis Guillermo en Supabase y Bloc de notas. Si ya existe información bajo esa clave, la acumula para no perder datos previos.',
    parameters: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          description:
            'Identificador corto y claro (ej: "cliente_carlos_perez", "persona_maria_gomez", "horario_trabajo").',
        },
        value: {
          type: 'string',
          description: 'Información exacta o detalle a recordar sobre esa persona o tema.',
        },
        category: {
          type: 'string',
          description: 'Categoría opcional (ej: "clientes", "personas", "negocio", "preferencias").',
        },
        replace: {
          type: 'boolean',
          description: 'Si es true reemplaza el dato anterior; si es false u omitido (recomendado), acumula el nuevo dato.',
        },
      },
      required: ['key', 'value'],
    },
    execute: async (args, context) => {
      const memory = getMemoryStore();
      const ownerId = getSharedMemoryUserId(context.userId);
      const category = args.category || 'general';
      const dateLabel = new Date().toLocaleDateString('es-ES');
      const newEntry = `${args.value} [categoría: ${category} | ${dateLabel}]`;

      try {
        const existing = args.replace ? null : await memory.getMemory(ownerId, args.key);
        const finalValue = existing ? `${existing} ; ${newEntry}` : newEntry;
        await memory.setMemory(ownerId, args.key, finalValue);
        return `✅ Recuerdo guardado para "${args.key}": ${finalValue}`;
      } catch (err: any) {
        return `❌ Error al guardar en memoria: ${err.message}`;
      }
    },
  },
  {
    name: 'search_memory',
    description:
      'Busca recuerdos guardados por nombre de cliente, persona, apellido o palabra clave y devuelve toda la información registrada.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Nombre de la persona, cliente o palabra clave a buscar (ej: "Carlos", "Pérez", "deuda").',
        },
      },
      required: ['query'],
    },
    execute: async (args, context) => {
      const memory = getMemoryStore();
      const ownerId = getSharedMemoryUserId(context.userId);
      try {
        const matches = await memory.searchMemory(ownerId, args.query);
        if (matches.length === 0) {
          return `ℹ️ No encontré registros que coincidan con "${args.query}".`;
        }
        return matches.map((m) => `📌 [${m.key}]: ${m.value}`).join('\n');
      } catch (err: any) {
        return `❌ Error al buscar en memoria: ${err.message}`;
      }
    },
  },
  {
    name: 'recall_fact',
    description: 'Recupera un recuerdo por clave exacta o búsqueda aproximada.',
    parameters: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          description: 'Clave o nombre a consultar.',
        },
      },
      required: ['key'],
    },
    execute: async (args, context) => {
      const memory = getMemoryStore();
      const ownerId = getSharedMemoryUserId(context.userId);
      try {
        const val = await memory.getMemory(ownerId, args.key);
        if (val) {
          return `📌 Memoria encontrada para "${args.key}": ${val}`;
        }
        const fuzzy = await memory.searchMemory(ownerId, args.key);
        if (fuzzy.length > 0) {
          return fuzzy.map((m) => `📌 [${m.key}]: ${m.value}`).join('\n');
        }
        return `ℹ️ No se encontró ningún dato registrado para "${args.key}".`;
      } catch (err: any) {
        return `❌ Error al consultar memoria: ${err.message}`;
      }
    },
  },
  {
    name: 'list_memories',
    description: 'Lista todos los clientes, personas y datos clave guardados en la memoria persistente.',
    parameters: {
      type: 'object',
      properties: {},
    },
    execute: async (_args, context) => {
      const memory = getMemoryStore();
      const ownerId = getSharedMemoryUserId(context.userId);
      try {
        const all = await memory.listMemories(ownerId);
        const filtered = all.filter((e) => !e.key.startsWith('autonomous:') && !e.key.startsWith('system:'));
        if (filtered.length === 0) {
          return 'ℹ️ Todavía no hay clientes ni recuerdos personales guardados.';
        }
        return filtered.map((m) => `- [${m.key}]: ${m.value}`).join('\n');
      } catch (err: any) {
        return `❌ Error al listar memoria: ${err.message}`;
      }
    },
  },
];
