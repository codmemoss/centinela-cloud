import { ToolDefinition } from './types.js';
import { memoryTools } from './memory_tools.js';
import { systemTools } from './system_tools.js';
import { githubTools } from './github_tools.js';

class ToolRegistry {
  private tools: Map<string, ToolDefinition> = new Map();

  constructor() {
    this.registerAll(memoryTools);
    this.registerAll(systemTools);
    this.registerAll(githubTools);
  }

  public register(tool: ToolDefinition) {
    this.tools.set(tool.name, tool);
  }

  public registerAll(tools: ToolDefinition[]) {
    for (const tool of tools) {
      this.register(tool);
    }
  }

  public get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  public getAll(): ToolDefinition[] {
    return Array.from(this.tools.values());
  }

  /**
   * Genera el esquema de herramientas compatible con OpenRouter y Gemini
   */
  public getOpenRouterToolsSchema() {
    return this.getAll().map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }));
  }

  public async executeTool(name: string, args: Record<string, any>, context: { userId: string }): Promise<string> {
    const tool = this.get(name);
    if (!tool) {
      return `❌ Error: Herramienta "${name}" no está registrada en el ecosistema Centinela.`;
    }
    try {
      console.log(`🔧 [Tool Call] Ejecutando: ${name} con args:`, JSON.stringify(args));
      const result = await tool.execute(args, context);
      console.log(`✅ [Tool Call] Resultado de ${name}:`, result.slice(0, 150));
      return result;
    } catch (err: any) {
      console.error(`❌ [Tool Call Error] en ${name}:`, err.message);
      return `❌ Error ejecutando herramienta ${name}: ${err.message}`;
    }
  }
}

export const toolRegistry = new ToolRegistry();
