// Tests de la corrección manual de categoría. La regla más importante que
// protegen: corregir a mano NUNCA auto-envía, aunque la categoría nueva
// tenga una regla de auto_enviar para ese remitente — la aprobación humana
// obligatoria no se saltea por haber corregido algo a mano.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { usarStoreTemporal } = require("./helpers");

usarStoreTemporal();
delete process.env.ANTHROPIC_API_KEY; // fallback por plantillas, determinista
delete process.env.GMAIL_ENVIO_REAL;

const { procesarMensaje, reclasificarMensaje } = require("../src/services/pipeline");
const { upsertRegla, upsertCategoria, listAuditoria, addMessage } = require("../src/db");
const apiRoutes = require("../src/routes/api");

let contador = 0;
function mensajeDePrueba(overrides = {}) {
  contador += 1;
  return {
    id: `m-reclasif-${contador}`,
    remitente_nombre: "Cliente Prueba",
    remitente_email: `reclasif-${contador}@test.com`,
    asunto: "Consulta",
    cuerpo: "les reenviamos la liquidación de IVA del mes",
    fecha: new Date().toISOString(),
    classification: null,
    draft: null,
    ...overrides,
  };
}

test("reclasificarMensaje: cambia la categoría, recalcula el routing y regenera el borrador", async () => {
  const message = await procesarMensaje(mensajeDePrueba());
  assert.equal(message.classification.categoria, "administrativo");
  assert.equal(message.draft, null, "administrativo no genera borrador");

  const corregido = await reclasificarMensaje(message, "cotizacion");
  assert.equal(corregido.classification.categoria, "cotizacion");
  assert.equal(corregido.routing_sugerido, "Ventas", "el routing tiene que salir de la categoría nueva");
  assert.ok(corregido.draft, "cotizacion sí genera borrador, tiene que aparecer uno");
  assert.equal(corregido.draft.estado, "pendiente");
});

test("reclasificarMensaje: conserva urgencia y datos_extraidos de la clasificación original", async () => {
  const message = await procesarMensaje(mensajeDePrueba({ cuerpo: "necesito urgente 10 kg de queso" }));
  const urgenciaOriginal = message.classification.urgencia;
  const datosOriginales = message.classification.datos_extraidos;
  assert.equal(urgenciaOriginal, "alta");
  assert.ok(datosOriginales.length > 0);

  const corregido = await reclasificarMensaje(message, "reclamo");
  assert.equal(corregido.classification.urgencia, urgenciaOriginal, "la urgencia no depende de la categoría, no se toca");
  assert.deepEqual(corregido.classification.datos_extraidos, datosOriginales, "los datos extraídos tampoco");
});

test("reclasificarMensaje: a una categoría sin borrador, deja el mensaje sin draft", async () => {
  const message = await procesarMensaje(mensajeDePrueba({ cuerpo: "necesito precio de 5 kg de queso" }));
  assert.ok(message.draft, "arranca como cotizacion, con borrador");

  const corregido = await reclasificarMensaje(message, "descartar");
  assert.equal(corregido.draft, null, "descartar no genera borrador — el viejo no puede quedar colgado");
});

test("reclasificarMensaje: NUNCA auto-envía, aunque la categoría nueva tenga una regla de auto_enviar", async () => {
  const email = "auto-reclasif@test.com";
  upsertRegla({ remitente_email: email, categorias: ["seguimiento"], auto_enviar: true, nota: "regla que NO se debe aplicar acá" });

  const message = await procesarMensaje(mensajeDePrueba({ remitente_email: email }));
  const corregido = await reclasificarMensaje(message, "seguimiento");

  assert.equal(corregido.draft.estado, "pendiente", "corregir a mano no puede disparar un envío automático");
  assert.equal(corregido.draft.automatico, false);
  assert.equal(corregido.draft.regla_aplicada, null);
});

test("reclasificarMensaje: rechaza una categoría que no existe", async () => {
  const message = await procesarMensaje(mensajeDePrueba());
  await assert.rejects(() => reclasificarMensaje(message, "categoria_inventada"), /no existe/);
});

test("reclasificarMensaje: deja el rastro en auditoría con la categoría vieja y la nueva", async () => {
  const message = await procesarMensaje(mensajeDePrueba());
  await reclasificarMensaje(message, "cotizacion");

  const entrada = listAuditoria({ messageId: message.id }).find((e) => e.tipo === "reclasificado_manualmente");
  assert.ok(entrada, "tiene que quedar registrado");
  assert.equal(entrada.actor, "humano");
  assert.match(entrada.detalle, /administrativo/);
  assert.match(entrada.detalle, /cotizacion/);
});

test("reclasificarMensaje: funciona con una categoría personalizada creada desde el panel", async () => {
  upsertCategoria({ id: "urgencia_calidad", descripcion: "reclamos urgentes de hotelería", genera_borrador: true, deriva_a: "Depósito / Calidad" });
  const message = await procesarMensaje(mensajeDePrueba());
  const corregido = await reclasificarMensaje(message, "urgencia_calidad");
  assert.equal(corregido.classification.categoria, "urgencia_calidad");
  assert.equal(corregido.routing_sugerido, "Depósito / Calidad");
  assert.ok(corregido.draft);
});

// --- guardas a nivel de la ruta HTTP ---

const app = express();
app.use(express.json());
app.use("/api", apiRoutes);
let server;
let baseUrl;

test.before(async () => {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function postJson(path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

test("POST /reclassify: 400 si el mensaje todavía no se clasificó", async () => {
  const sinClasificar = addMessage({ remitente_nombre: "X", remitente_email: "sin@test.com", asunto: "x", cuerpo: "x" });
  const res = await postJson(`/api/messages/${sinClasificar.id}/reclassify`, { categoria: "cotizacion" });
  assert.equal(res.status, 400);
});

test("POST /reclassify: 409 si el mensaje ya se envió (no se puede deshacer un envío)", async () => {
  const message = await procesarMensaje(mensajeDePrueba({ cuerpo: "necesito precio de 3 kg de jamón" }));
  await postJson(`/api/messages/${message.id}/draft/approve`, {});
  const res = await postJson(`/api/messages/${message.id}/reclassify`, { categoria: "reclamo" });
  assert.equal(res.status, 409);
});

test("POST /reclassify: 404 si el mensaje no existe", async () => {
  const res = await postJson("/api/messages/no-existe/reclassify", { categoria: "cotizacion" });
  assert.equal(res.status, 404);
});
