// Tests del perfil de tono por cliente (formal/informal, firma, frases
// habituales) — lo que las notas internas del proyecto tenía anotado como "lo que falta" desde
// la especificación original y se implementó en esta sesión. Cubre que
// aplique a CUALQUIER categoría con borrador (no solo cotizaciones, que es
// donde vive el descuento/ofertas) y que funcione igual para un cliente de
// email que de WhatsApp (mismo campo remitente_email reutilizado).

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { usarStoreTemporal } = require("./helpers");

usarStoreTemporal();
delete process.env.ANTHROPIC_API_KEY; // fuerza el fallback por plantillas, determinista

const { procesarMensaje } = require("../src/services/pipeline");
const { upsertCliente, saveEmpresa } = require("../src/db");

let contador = 0;
function mensajeDePrueba(overrides = {}) {
  contador += 1;
  return {
    id: `m-tono-test-${contador}`,
    remitente_nombre: "Cliente Prueba",
    remitente_email: `cliente-tono-${contador}@test.com`,
    asunto: "Consulta",
    cuerpo: "necesito precio de 5 kg de queso",
    fecha: new Date().toISOString(),
    classification: null,
    draft: null,
    ...overrides,
  };
}

// Antes existía una firma fija en el código ("Distribuidora Demo") que
// se usaba cuando no había nada configurado. Se sacó al volver el producto
// horizontal: firmar los correos de cualquier empresa con el nombre de otra
// es peor que no firmar. Ahora la jerarquía es: firma del cliente puntual →
// firma de la empresa → nombre de la empresa → sin firma.
test("sin perfil de empresa ni de cliente, el borrador saluda bien y NO inventa ninguna firma", async () => {
  const message = mensajeDePrueba();
  const actualizado = await procesarMensaje(message);
  assert.match(actualizado.draft.texto, /^Hola Cliente, buen día\./);
  assert.match(actualizado.draft.texto, /Saludos\.$/);
  assert.doesNotMatch(actualizado.draft.texto, /Distribuidora Demo/);
});

test("con perfil de empresa cargado, el borrador firma con la firma de la empresa", async () => {
  saveEmpresa({ nombre: "Electricidad del Sur", firma: "Equipo Electricidad del Sur" });
  const message = mensajeDePrueba();
  const actualizado = await procesarMensaje(message);
  assert.match(actualizado.draft.texto, /Equipo Electricidad del Sur$/);
  saveEmpresa({ nombre: "", firma: "" }); // no ensuciar los tests que siguen
});

test("si la empresa tiene nombre pero no firma, se firma con el nombre", async () => {
  saveEmpresa({ nombre: "Taller Rivera", firma: "" });
  const message = mensajeDePrueba();
  const actualizado = await procesarMensaje(message);
  assert.match(actualizado.draft.texto, /Taller Rivera$/);
  saveEmpresa({ nombre: "", firma: "" });
});

test("tono: formal cambia el saludo y el cierre de la plantilla", async () => {
  const email = "formal@test.com";
  upsertCliente({ remitente_email: email, nombre: "Cliente Formal", descuento_pct: 0, tono: "formal" });
  const message = mensajeDePrueba({ remitente_email: email });
  const actualizado = await procesarMensaje(message);
  assert.match(actualizado.draft.texto, /^Estimado\/a Cliente:/);
  // Sin firma configurada el cierre formal termina en punto ("Saludos
  // cordiales."); con firma lleva coma y la firma abajo. Lo que se prueba
  // acá es el registro formal, no la puntuación.
  assert.match(actualizado.draft.texto, /Saludos cordiales/);
});

test("firma personalizada reemplaza la firma por defecto", async () => {
  const email = "firmapersonalizada@test.com";
  upsertCliente({ remitente_email: email, nombre: "Cliente X", descuento_pct: 0, firma: "Atención VIP" });
  const message = mensajeDePrueba({ remitente_email: email });
  const actualizado = await procesarMensaje(message);
  assert.match(actualizado.draft.texto, /Atención VIP$/);
  assert.doesNotMatch(actualizado.draft.texto, /Saludos\.$/);
});

test("el tono aplica a un reclamo y a un seguimiento, no solo a una cotización", async () => {
  const email = "formal-reclamo@test.com";
  upsertCliente({ remitente_email: email, nombre: "Cliente Reclamo", descuento_pct: 0, tono: "formal" });

  const reclamo = mensajeDePrueba({ remitente_email: email, cuerpo: "el pedido llegó con la caja rota, mal estado" });
  const actualizadoReclamo = await procesarMensaje(reclamo);
  assert.equal(actualizadoReclamo.classification.categoria, "reclamo");
  assert.match(actualizadoReclamo.draft.texto, /^Estimado\/a Cliente:/);

  const seguimiento = mensajeDePrueba({ remitente_email: email, cuerpo: "quisiera confirmar el reparto de esta semana" });
  const actualizadoSeguimiento = await procesarMensaje(seguimiento);
  assert.equal(actualizadoSeguimiento.classification.categoria, "seguimiento");
  assert.match(actualizadoSeguimiento.draft.texto, /^Estimado\/a Cliente:/);
});

test("el descuento/ofertas de una cotización y el tono conviven sin pisarse", async () => {
  const email = "formal-con-descuento@test.com";
  upsertCliente({ remitente_email: email, nombre: "Cliente Completo", descuento_pct: 20, cliente_desde: "2020", tono: "formal" });
  const message = mensajeDePrueba({ remitente_email: email, cuerpo: "necesito precio de 10 kg de jamon" });
  const actualizado = await procesarMensaje(message);
  assert.equal(actualizado.classification.categoria, "cotizacion");
  assert.match(actualizado.draft.texto, /^Estimado\/a Cliente:/, "tiene que quedar el tono formal");
  assert.match(actualizado.draft.texto, /20%/, "y también tiene que quedar el descuento");
});

test("perfil de tono funciona igual para un cliente identificado por teléfono (WhatsApp)", async () => {
  const telefono = "+59899777666";
  upsertCliente({ remitente_email: telefono, nombre: "Cliente WhatsApp", descuento_pct: 0, tono: "formal", firma: "Atención WhatsApp" });
  const message = mensajeDePrueba({ canal: "whatsapp", remitente_email: telefono, asunto: "Mensaje de WhatsApp" });
  const actualizado = await procesarMensaje(message);
  assert.match(actualizado.draft.texto, /^Estimado\/a Cliente:/);
  assert.match(actualizado.draft.texto, /Atención WhatsApp$/);
});

test("tono inválido en el PUT de clientes se rechaza (solo 'formal'/'informal'/vacío)", async () => {
  // Validado a nivel de ruta HTTP, no de db.js directo — se prueba acá con
  // un require directo del router para no depender de un server real.
  const express = require("express");
  const apiRoutes = require("../src/routes/api");
  const app = express();
  app.use(express.json());
  app.use("/api", apiRoutes);
  const http = require("node:http");
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/clientes/tonoinvalido@test.com`;
    const res = await fetch(url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ descuento_pct: 0, tono: "agresivo" }),
    });
    assert.equal(res.status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
