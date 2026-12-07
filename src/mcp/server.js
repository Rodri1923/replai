// Servidor MCP (Model Context Protocol) de ReplAI.
//
// QUÉ ES MCP: un protocolo estándar para que una aplicación de IA (Claude
// Desktop, Claude Code, otro agente) descubra y use herramientas de otra
// aplicación, sin integración a medida. Acá ReplAI hace de "servidor": expone
// las MISMAS herramientas que usa el agente interno (src/agent/tools.js),
// en el modo "mcp". Un cliente MCP las lista (tools/list) y las llama
// (tools/call) por stdio.
//
// Guardrails: las herramientas expuestas son de lectura, más guardar_borrador,
// que deja el borrador "pendiente" de aprobación humana. No hay forma de
// enviar un mensaje por acá.
//
// Uso:  node src/mcp/server.js   (o: npm run mcp)
// Config de Claude Desktop (claude_desktop_config.json):
//   { "mcpServers": { "replai": { "command": "node", "args": ["/ruta/a/replai/src/mcp/server.js"] } } }

require("dotenv").config({ path: require("path").join(__dirname, "..", "..", ".env") });

const { Server } = require("@modelcontextprotocol/sdk/server/index.js");
const { ListToolsRequestSchema, CallToolRequestSchema } = require("@modelcontextprotocol/sdk/types.js");
const { definicionesPara, ejecutarHerramienta } = require("../agent/tools");

function crearServidorMcp() {
  const server = new Server({ name: "replai", version: "0.1.0" }, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: definicionesPara("mcp").map((d) => ({
      name: d.name,
      description: d.description,
      inputSchema: d.input_schema,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args } = req.params;
    const r = ejecutarHerramienta(name, args, { actor: "agente-mcp" }, "mcp");
    return {
      content: [{ type: "text", text: JSON.stringify(r.ok ? r.resultado : { error: r.error }, null, 2) }],
      ...(r.ok ? {} : { isError: true }),
    };
  });

  return server;
}

async function main() {
  const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");
  const server = crearServidorMcp();
  await server.connect(new StdioServerTransport());
  // stdout es del protocolo: los logs van a stderr.
  console.error("ReplAI MCP listo (stdio)");
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { crearServidorMcp };
