import { ToolDefinition } from './types.js';
import { listEnabledSkills, readSkillContent } from '../skills/loader.js';

export const skillTools: ToolDefinition[] = [
  {
    name: 'read_skill',
    description: 'Carga las instrucciones completas (SKILL.md) de una habilidad (skill) instalada en Centinela.',
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Nombre de la habilidad a consultar (ej: "memoria-clientes", "n8n-asistente", "generacion-edicion-imagenes").',
        },
      },
      required: ['name'],
    },
    execute: async (args) => {
      const content = readSkillContent(args.name);
      if (content) {
        return content;
      }
      const available = listEnabledSkills().map((s) => s.name).join(', ') || 'ninguna';
      return `⚠️ No se encontró la skill "${args.name}". Habilidades disponibles: ${available}`;
    },
  },
];
