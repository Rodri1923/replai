// Test de integración liviano: levanta la app real (el mismo router de
// routes/api.js, montado en un express() propio del test — no requiere
// server.js directo porque ese archivo tiene el efecto secundario de
// escuchar en el PORT del .env y arrancar el polling de Gmail, ninguno de
// los dos hace falta ni conviene acá) en un puerto efímero, y le pega con
// fetch (incluido desde Node 18, sin agregar supertest ni ninguna otra
// dependencia nueva).
//
// Cubre puntualmente los tres bugs de "doble procesamiento" encontrados y
// corregidos en la sesión anterior (aprobar/rechazar/procesar dos veces el
// mismo mensaje) — son los que más se benefician de un test que los proteja
// de un regreso accidental, porque el síntoma (un segundo envío real) no se
// nota en desarrollo con el envío simulado.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { usarStoreTemporal } = require("./helpers");

usarStoreTemporal();
delete process.env.ANTHROPIC_API_KEY;
delete process.env.GMAIL_ENVIO_REAL;
delete process.env.WHATSAPP_ENVIO_REAL;

const apiRoutes = require("../src/routes/api");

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

async function post(path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const texto = await res.text();
  let datos;
  try { datos = JSON.parse(texto); } catch { datos = texto; }
  return { status: res.status, body: datos };
}

async function crearMensajeDePrueba(overrides = {}) {
  const { body } = await post("/api/messages", {
    remitente_nombre: "Cliente Test",
    remitente_email: `cliente-${Date.now()}-${Math.random()}@test.com`,
    asunto: "Consulta",
    cuerpo: "necesito precio de 4 kg de jamon",
    ...overrides,
  });
  return body;
}

test("POST /messages/:id/process — funciona la primera vez, da 409 la segunda", async () => {
  const message = await crearMensajeDePrueba();
  const primero = await post(`/api/messages/${message.id}/process`);
  assert.equal(primero.status, 200);
  assert.ok(primero.body.classification);

  const segundo = await post(`/api/messages/${message.id}/process`);
  assert.equal(segundo.status, 409);
});

test("POST /messages/:id/draft/approve — funciona la primera vez, da 409 la segunda (evita un segundo envío)", async () => {
  const message = await crearMensajeDePrueba();
  await post(`/api/messages/${message.id}/process`);

  const primero = await post(`/api/messages/${message.id}/draft/approve`, {});
  assert.equal(primero.status, 200);
  assert.equal(primero.body.draft.estado, "enviado");

  const segundo = await post(`/api/messages/${message.id}/draft/approve`, {});
  assert.equal(segundo.status, 409);
});

test("POST /messages/:id/draft/reject — da 409 sobre un borrador ya aprobado (no lo pisa)", async () => {
  const message = await crearMensajeDePrueba();
  await post(`/api/messages/${message.id}/process`);
  await post(`/api/messages/${message.id}/draft/approve`, {});

  const rechazo = await post(`/api/messages/${message.id}/draft/reject`);
  assert.equal(rechazo.status, 409);
});

test("POST /messages/:id/draft/approve — 404 si el mensaje no existe", async () => {
  const res = await post("/api/messages/no-existe-este-id/draft/approve", {});
  assert.equal(res.status, 404);
});

test("GET /auditoria?messageId= — refleja el historial completo de un mensaje aprobado", async () => {
  const message = await crearMensajeDePrueba();
  await post(`/api/messages/${message.id}/process`);
  await post(`/api/messages/${message.id}/draft/approve`, {});

  const res = await fetch(`${baseUrl}/api/auditoria?messageId=${message.id}`);
  const entradas = await res.json();
  const tipos = entradas.map((e) => e.tipo);
  assert.ok(tipos.includes("mensaje_importado"));
  assert.ok(tipos.includes("clasificado"));
  assert.ok(tipos.includes("aprobado_y_enviado"));
});

test("POST /categorias — no deja crear dos categorías con el mismo id (409)", async () => {
  const primera = await post("/api/categorias", { id: "cat_duplicada_test", descripcion: "primera" });
  assert.equal(primera.status, 201);
  const segunda = await post("/api/categorias", { id: "cat_duplicada_test", descripcion: "segunda" });
  assert.equal(segunda.status, 409);
});

test("POST /whatsapp/webhook — sin credenciales de Twilio configuradas, responde 503 (no procesa el mensaje a ciegas)", async () => {
  const res = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ From: "whatsapp:+59899000000", Body: "hola", MessageSid: "SMtest" }),
  });
  assert.equal(res.status, 503);
});

test("POST /whatsapp/test-incoming — crea un mensaje de WhatsApp sin necesitar Twilio configurado", async () => {
  const { status, body } = await post("/api/whatsapp/test-incoming", {
    remitente_telefono: "+59899777888",
    cuerpo: "hola, necesito ayuda",
  });
  assert.equal(status, 201);
  assert.equal(body.canal, "whatsapp");
  assert.equal(body.remitente_email, "+59899777888");
});
