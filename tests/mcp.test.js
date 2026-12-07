const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { usarStoreTemporal } = require("./helpers");

usarStoreTemporal();

const db = require("../src/db");
const { crearServidorMcp } = require("../src/mcp/server");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = require("@modelcontextprotocol/sdk/inMemory.js");

db.saveEmpresa({ nombre: "Empresa MCP", base_conocimiento: "Horario: 9 a 18." });

let cliente;
async function conectar() {
  if (cliente) return cliente;
  const [a, b] = InMemoryTransport.createLinkedPair();
  await crearServidorMcp().connect(a);
  cliente = new Client({ name: "test", version: "1" });
  await cliente.connect(b);
  return cliente;
}
after(async () => { if (cliente) await cliente.close(); });

const texto = (r) => JSON.parse(r.content[0].text);

test("MCP: tools/list expone las herramientas y ninguna envía", async () => {
  const c = await conectar();
  const { tools } = await c.listTools();
  const nombres = tools.map((t) => t.name);
  for (const esperado of ["listar_categorias", "consultar_info_empresa", "buscar_historial_cliente", "guardar_borrador"]) {
    assert.ok(nombres.includes(esperado), `falta ${esperado}`);
  }
  assert.ok(!nombres.some((n) => /envi|send/i.test(n)));
  assert.ok(tools.every((t) => t.inputSchema.type === "object" && t.description));
});

test("MCP: tools/call ejecuta una herramienta de lectura", async () => {
  const c = await conectar();
  const r = texto(await c.callTool({ name: "consultar_info_empresa", arguments: {} }));
  assert.equal(r.nombre, "Empresa MCP");
  assert.match(r.base_conocimiento, /9 a 18/);
});

test("MCP: guardar_borrador deja el borrador pendiente y audita", async () => {
  const c = await conectar();
  const m = db.addMessage({ remitente_nombre: "X", remitente_email: "x@x.com", asunto: "Hola", cuerpo: "horario?" });
  const r = texto(await c.callTool({ name: "guardar_borrador", arguments: { message_id: m.id, texto: "Atendemos de 9 a 18." } }));
  assert.equal(r.estado, "pendiente");
  assert.equal(db.getMessageById(m.id).draft.estado, "pendiente");
  assert.ok(db.listAuditoria({ limit: 20, messageId: m.id }).some((e) => e.actor === "agente-mcp"));
});

test("MCP: no pisa un borrador ya enviado", async () => {
  const c = await conectar();
  const m = db.addMessage({ remitente_nombre: "Y", remitente_email: "y@y.com", asunto: "Hola", cuerpo: "hola" });
  m.draft = { texto: "ya salió", texto_editado: null, estado: "enviado" };
  db.saveMessage(m);
  const r = await c.callTool({ name: "guardar_borrador", arguments: { message_id: m.id, texto: "otro" } });
  assert.equal(r.isError, true);
  assert.equal(db.getMessageById(m.id).draft.texto, "ya salió");
});

test("MCP: herramienta desconocida devuelve error, no tira el servidor", async () => {
  const c = await conectar();
  const r = await c.callTool({ name: "enviar_mensaje", arguments: {} });
  assert.equal(r.isError, true);
});
