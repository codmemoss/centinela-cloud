import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { isCloudEnvironment } from '../config/env.js';

export interface McpServerConfig {
  type: 'http' | 'stdio';
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  /** Política propia del servidor. Si se define `allow`, solo pasan los patrones listados. */
  policy?: {
    allow?: string[];
    deny?: string[];
  };
}

export interface McpConfig {
  servers: Record<string, McpServerConfig>;
  policy?: {
    allow?: string[];
    deny?: string[];
  };
}

const EMPTY: McpConfig = { servers: {}, policy: { allow: ['*'], deny: [] } };

/** Sustituye `${VAR}` por variables de entorno. */
function interpolate(raw: string): string {
  return raw.replace(/\$\{([A-Z0-9_]+)\}/g, (_match, key: string) => process.env[key] ?? '');
}

function isUnconfiguredHttpServer(server: McpServerConfig): boolean {
  if (server.type !== 'http') return false;
  const url = server.url?.trim() ?? '';
  if (!url) return true;
  if (isCloudEnvironment() && /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/i.test(url)) {
    return true;
  }
  if (!server.headers) return false;
  return Object.entries(server.headers).some(([key, value]) => {
    const v = value.trim();
    if (/^authorization$/i.test(key) && (!v || /^Bearer\s*$/i.test(v))) return true;
    return /Bearer\s*$/i.test(v);
  });
}

/**
 * Carga `mcp.json` (o `mcp.example.json` como plantilla).
 * Los servidores cuyo token quede sin resolver se omiten en lugar de fallar en bucle.
 */
export function loadMcpConfig(): McpConfig {
  const explicit = process.env.MCP_CONFIG_PATH;
  const candidates = [
    explicit ? path.resolve(process.cwd(), explicit) : null,
    path.resolve(process.cwd(), 'mcp.json'),
    path.resolve(process.cwd(), 'mcp.example.json'),
  ].filter((p): p is string => p !== null);

  const file = candidates.find((candidate) => fs.existsSync(candidate));
  if (!file) {
    console.warn('[MCP] No se encontró mcp.json ni mcp.example.json; MCP deshabilitado.');
    return EMPTY;
  }

  try {
    const parsed = JSON.parse(interpolate(fs.readFileSync(file, 'utf8'))) as McpConfig;
    const servers: Record<string, McpServerConfig> = {};

    for (const [name, server] of Object.entries(parsed.servers ?? {})) {
      if (isUnconfiguredHttpServer(server)) {
        console.warn(`[MCP] Servidor "${name}" omitido: falta la URL o variable de entorno del token.`);
        continue;
      }
      // Adaptar rutas locales de Windows y usar binario global en Docker/Linux si está preinstalado
      if (server.type === 'stdio' && name === 'filesystem' && Array.isArray(server.args) && server.args.length > 0) {
        const args = [...server.args];
        const targetDir = args[args.length - 1];
        if (targetDir && !fs.existsSync(targetDir)) {
          args[args.length - 1] = process.cwd();
        }
        const globalBin = '/usr/local/bin/mcp-server-filesystem';
        if (fs.existsSync(globalBin)) {
          servers[name] = { ...server, command: globalBin, args: [args[args.length - 1]] };
        } else {
          servers[name] = { ...server, args };
        }
        continue;
      }
      servers[name] = server;
    }

    return {
      servers,
      policy: {
        allow: parsed.policy?.allow ?? ['*'],
        deny: parsed.policy?.deny ?? [],
      },
    };
  } catch (error) {
    console.error('[MCP] Configuración inválida:', error instanceof Error ? error.message : error);
    return EMPTY;
  }
}
