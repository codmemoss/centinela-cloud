import { ToolDefinition } from './types.js';
import { getMemoryStore } from '../memory/memory.js';

export const memoryTools: ToolDefinition[] = [
  {
    name: 'remember_fact',
    description: 'Guarda un dato, preferencia, regla o información clave de Luis Guillermo en la memoria persistente de Centinela.',
    parameters: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          description: 'Identificador corto del dato (ej: "horario_trabajo", "proyecto_principal", "metodo_pago")',
        },
        value: {
          type: 'string',
          description: 'El contenido exacto o descripción de lo que se debe recordar.',
        },
        category: {
          type: 'string',
          description: 'Categoría opcional (ej: "preferencias", "proyectos", "negocio", "reglas")',
        },
      },
      required: ['key', 'value'],
    },
    execute: async (args, context) => {
      const memory = getMemoryStore();
      const category = args.category || 'general';
      try {
        await memory.setMemory(context.userId, args.key, `${args.value} [categoría: ${category}]`);
        return `✅ Dato recordado exitosamente: "${args.key}" = "${args.value}".`;
      } catch (err: any) {
        return `❌ Error al guardar en memoria: ${err.message}`;
      }
    },
  },
  {
    name: 'recall_fact',
    description: 'Recupera un dato o preferencia guardada previamente en la memoria de Centinela.',
    parameters: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          description: 'El identificador o clave del dato que se desea recuperar.',
        },
      },
      required: ['key'],
    },
    execute: async (args, context) => {
      const memory = getMemoryStore();
      try {
        const val = await memory.getMemory(context.userId, args.key);
        if (val) {
          return `📌 Memoria encontrada para "${args.key}": ${val}`;
        }
        return `ℹ️ No se encontró ningún dato registrado bajo la clave "${args.key}".`;
      } catch (err: any) {
        return `❌ Error al consultar memoria: ${err.message}`;
      }
    },
  },
];
