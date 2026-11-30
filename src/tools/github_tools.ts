import { ToolDefinition } from './types.js';
import { config } from '../config/env.js';

export const githubTools: ToolDefinition[] = [
  {
    name: 'github_get_repo',
    description: 'Obtiene información de un repositorio de GitHub (ramas, descripción, commits recientes).',
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Dueño o usuario del repositorio en GitHub' },
        repo: { type: 'string', description: 'Nombre del repositorio' },
      },
      required: ['owner', 'repo'],
    },
    execute: async (args) => {
      const token = config.GITHUB_PERSONAL_ACCESS_TOKEN;
      const headers: Record<string, string> = {
        'User-Agent': 'Centinela-Agent',
        'Accept': 'application/vnd.github.v3+json',
      };
      if (token) {
        headers['Authorization'] = `token ${token}`;
      }

      try {
        const res = await fetch(`https://api.github.com/repos/${args.owner}/${args.repo}`, { headers });
        if (!res.ok) {
          return `❌ Error GitHub (${res.status}): ${await res.text()}`;
        }
        const data = (await res.json()) as any;
        return JSON.stringify({
          nombre: data.full_name,
          descripcion: data.description,
          estrellas: data.stargazers_count,
          rama_principal: data.default_branch,
          url: data.html_url,
        }, null, 2);
      } catch (err: any) {
        return `❌ Error al consultar GitHub: ${err.message}`;
      }
    },
  },
];
