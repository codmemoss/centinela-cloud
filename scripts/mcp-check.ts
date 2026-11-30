import { mcpManager } from '../src/mcp/manager.js';

console.log('🔌 Verificación de servidores MCP\n');

const tools = await mcpManager.listTools();

if (tools.length === 0) {
  console.error('No se cargó ninguna herramienta. Revisa mcp.json y las variables de entorno.');
  await mcpManager.close();
  process.exit(1);
}

const allowed = await mcpManager.listAllowedTools();
const allowedNames = new Set(allowed.map((tool) => tool.qualifiedName));

const byServer = new Map<string, { total: number; allowed: number }>();
for (const tool of tools) {
  const entry = byServer.get(tool.server) ?? { total: 0, allowed: 0 };
  entry.total += 1;
  if (allowedNames.has(tool.qualifiedName)) entry.allowed += 1;
  byServer.set(tool.server, entry);
}

for (const [server, entry] of byServer) {
  const blocked = entry.total - entry.allowed;
  const extra = blocked > 0 ? ` (${blocked} bloqueada(s) por política)` : '';
  console.log(`• ${server}: ${entry.total} herramienta(s), ${entry.allowed} expuesta(s) al agente${extra}`);
}

console.log(`\nTotal expuesto al agente: ${allowed.length} de ${tools.length}`);

console.log('\nHerramientas expuestas:');
for (const tool of allowed) {
  console.log(`  - ${tool.qualifiedName}`);
}

await mcpManager.close();
console.log('\n✅ MCP operativo.');
