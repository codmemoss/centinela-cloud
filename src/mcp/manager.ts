import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { loadMcpConfig, McpServerConfig } from './config.js';

export interface McpToolInfo {
  server: string;
  name: string;
  qualifiedName: string;
  description: string;
  inputSchema: unknown;
}

export interface OpenRouterTool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: unknown;
  };
}

interface ConnectedServer {
  name: string;
  client: Client;
  tools: McpToolInfo[];
}

const CONNECT_TIMEOUT_MS = 20_000;
const CALL_TIMEOUT_MS = 60_000;
const MAX_TOOL_NAME = 64;

function sanitizeToolName(server: string, tool: string): string {
  return `${server}__${tool}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, MAX_TOOL_NAME);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) =>
      setTimeout(() => reject(new Error(`Timeout de ${ms} ms en ${label}`)), ms).unref(),
    ),
  ]);
}

class McpManager {
  private servers = new Map<string, ConnectedServer>();
  private tools: McpToolInfo[] = [];
  private allow: string[] = ['*'];
  private deny: string[] = [];
  private serverPolicies = new Map<string, { allow?: string[]; deny?: string[] }>();
  private initPromise: Promise<void> | null = null;

  private patternMatches(pattern: string, toolName: string): boolean {
    const regex = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
    return regex.test(toolName);
  }

  private isAllowed(tool: McpToolInfo): boolean {
    // 1) Denegación global (afecta a todos los servidores).
    if (this.deny.some((pattern) => this.patternMatches(pattern, tool.name))) return false;

    // 2) Política del servidor: `allow` actúa como lista blanca cerrada.
    const serverPolicy = this.serverPolicies.get(tool.server);
    if (serverPolicy) {
      if (serverPolicy.deny?.some((pattern) => this.patternMatches(pattern, tool.name))) return false;
      if (serverPolicy.allow && !serverPolicy.allow.includes('*')) {
        if (!serverPolicy.allow.some((pattern) => this.patternMatches(pattern, tool.name))) return false;
      }
    }

    // 3) Lista blanca global.
    if (this.allow.includes('*')) return true;
    return this.allow.some((pattern) => this.patternMatches(pattern, tool.name));
  }

  async init(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.connectAll();
    }
    return this.initPromise;
  }

  private async connectAll(): Promise<void> {
    const config = loadMcpConfig();
    this.allow = config.policy?.allow ?? ['*'];
    this.deny = config.policy?.deny ?? [];

    const entries = Object.entries(config.servers);
    if (entries.length === 0) {
      console.log('[MCP] Sin servidores configurados.');
      return;
    }

    for (const [name, serverConfig] of entries) {
      if (serverConfig.policy) this.serverPolicies.set(name, serverConfig.policy);
    }

    await Promise.all(
      entries.map(async ([name, serverConfig]) => {
        try {
          const connected = await this.connectServer(name, serverConfig);
          this.servers.set(name, connected);
          this.tools.push(...connected.tools);
          console.log(`[MCP] ${name}: ${connected.tools.length} herramienta(s) disponibles.`);
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          console.error(`[MCP] Fallo al conectar "${name}": ${detail}`);
        }
      }),
    );

    console.log(`[MCP] Total herramientas: ${this.tools.length}`);
  }

  private async connectServer(name: string, config: McpServerConfig): Promise<ConnectedServer> {
    const client = new Client({ name: 'centinela', version: '1.0.0' }, { capabilities: {} });

    let transport;
    if (config.type === 'stdio') {
      if (!config.command) throw new Error('Falta "command" para servidor stdio');
      transport = new StdioClientTransport({
        command: config.command,
        args: config.args ?? [],
        env: { ...(process.env as Record<string, string>), ...(config.env ?? {}) },
      });
    } else {
      if (!config.url) throw new Error('Falta "url" para servidor http');
      transport = new StreamableHTTPClientTransport(new URL(config.url), {
        requestInit: { headers: config.headers ?? {} },
      });
    }

    await withTimeout(client.connect(transport), CONNECT_TIMEOUT_MS, `conexión a ${name}`);

    const listed = await withTimeout(client.listTools(), CONNECT_TIMEOUT_MS, `listTools de ${name}`);
    const tools: McpToolInfo[] = (listed.tools ?? []).map((tool) => ({
      server: name,
      name: tool.name,
      qualifiedName: sanitizeToolName(name, tool.name),
      description: tool.description ?? '',
      inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
    }));

    return { name, client, tools };
  }

  async listTools(): Promise<McpToolInfo[]> {
    await this.init();
    return this.tools;
  }

  /** Herramientas en formato OpenRouter/OpenAI, filtradas por la política. */
  async getOpenRouterTools(): Promise<OpenRouterTool[]> {
    const tools = await this.listTools();
    return tools.filter((tool) => this.isAllowed(tool)).map((tool) => ({
      type: 'function' as const,
      function: {
        name: tool.qualifiedName,
        description: `[${tool.server}] ${tool.description}`.slice(0, 1024),
        parameters: tool.inputSchema,
      },
    }));
  }

  /** Ejecuta una herramienta por su nombre cualificado y devuelve texto plano. */
  async callTool(qualifiedName: string, args: Record<string, unknown>): Promise<string> {
    await this.init();

    const tool = this.tools.find((item) => item.qualifiedName === qualifiedName);
    if (!tool) return `ERROR: herramienta desconocida "${qualifiedName}".`;

    if (!this.isAllowed(tool)) {
      console.warn(`[MCP] Herramienta bloqueada por política: ${tool.server}/${tool.name}`);
      return `ERROR: la herramienta "${tool.name}" está bloqueada por la política de seguridad.`;
    }

    const server = this.servers.get(tool.server);
    if (!server) return `ERROR: servidor "${tool.server}" no conectado.`;

    try {
      const result = await withTimeout(
        server.client.callTool({ name: tool.name, arguments: args }),
        CALL_TIMEOUT_MS,
        `callTool ${tool.name}`,
      );

      const content = (result.content ?? []) as Array<{ type: string; text?: string }>;
      const text = content
        .map((block) => (block.type === 'text' ? (block.text ?? '') : `[${block.type}]`))
        .join('\n')
        .trim();

      const output = text || '(sin contenido)';
      return result.isError ? `ERROR: ${output}` : output;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      console.error(`[MCP] Fallo en ${qualifiedName}:`, detail);
      return `ERROR al ejecutar "${tool.name}": ${detail}`;
    }
  }

  /** Herramientas permitidas por la política (diagnóstico y conteo real del bucle). */
  async listAllowedTools(): Promise<McpToolInfo[]> {
    const tools = await this.listTools();
    return tools.filter((tool) => this.isAllowed(tool));
  }

  async close(): Promise<void> {
    for (const server of this.servers.values()) {
      await server.client.close().catch(() => undefined);
    }
    this.servers.clear();
    this.tools = [];
    this.serverPolicies.clear();
    this.initPromise = null;
  }
}

export const mcpManager = new McpManager();
