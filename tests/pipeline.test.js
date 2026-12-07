const { test } = require("node:test");
const assert = require("node:assert/strict");
const { usarStoreTemporal, mockearMetodo } = require("./helpers");

usarStoreTemporal();
delete process.env.ANTHROPIC_API_KEY; // fuerza el fallback por reglas, determinista

const { procesarMensaje } = require("../src/services/pipeline");
const { upsertCategoria, deleteCategoria, upsertRegla, getMessageById } = require("../src/db");
const gmailService = require("../src/services/gmail");

let contadorId = 0;
function mensajeDePrueba(overrides = {}) {
  contadorId += 1;
  return {
    id: `m-pipeline-test-${contadorId}`,
    remitente_nombre: "Cliente Prueba",
    remitente_email: `cliente${contadorId}@prueba.com`,
    asunto: "Consulta",
    cuerpo: "necesito precio de 5 kg de queso",
    fecha: new Date().toISOString(),
    classification: null,
    draft: null,
    ...overrides,
  };
}

test("procesarMensaje: usa routing_sugerido (deriva_a) de la categoría asignada, no un valor fijo en código", async () => {
  const message = mensajeDePrueba();
  const actualizado = await procesarMensaje(message);
  assert.equal(actualizado.classification.categoria, "cotizacion");
  assert.equal(actualizado.routing_sugerido, "Ventas", "tiene que salir de la categoría 'cotizacion' cargada en la base, no de un mapa fijo");
});

test("procesarMensaje: una categoría con genera_borrador=false no genera draft, aunque el fallback la reconozca", async () => {
  // "administrativo" ya viene con genera_borrador=false por defecto.
  const message = mensajeDePrueba({ cuerpo: "les reenviamos la liquidación de IVA del mes" });
  const actualizado = await procesarMensaje(message);
  assert.equal(actualizado.classification.categoria, "administrativo");
  assert.equal(actualizado.draft, null);
});

test("procesarMensaje: si la categoría asignada no existe en la base (fue borrada), no rompe — trata como sin borrador", async () => {
  upsertCategoria({ id: "temporal_borrable", descripcion: "cat de prueba", genera_borrador: true, deriva_a: "Ventas" });
  upsertRegla({ remitente_email: "forzado@prueba.com", categoria_forzada: "temporal_borrable", categorias: [], auto_enviar: false });
  deleteCategoria("temporal_borrable"); // se borra DESPUÉS de crear la regla que la referencia, a propósito

  const message = mensajeDePrueba({ remitente_email: "forzado@prueba.com" });
  const actualizado = await procesarMensaje(message);
  assert.equal(actualizado.classification.categoria, "temporal_borrable", "la regla igual fuerza el id, aunque ya no exista como categoría");
  assert.equal(actualizado.routing_sugerido, null);
  assert.equal(actualizado.draft, null, "sin la categoría, no debería intentar generar un borrador");
});

test("procesarMensaje: una categoría personalizada con genera_borrador=true SÍ genera un borrador (plantilla genérica de respaldo)", async () => {
  upsertCategoria({ id: "duda_producto_test", descripcion: "pregunta técnica sobre un producto", genera_borrador: true, deriva_a: "Ventas" });
  upsertRegla({ remitente_email: "duda@prueba.com", categoria_forzada: "duda_producto_test", categorias: [], auto_enviar: false });

  const message = mensajeDePrueba({ remitente_email: "duda@prueba.com", cuerpo: "el queso tiene lactosa?" });
  const actualizado = await procesarMensaje(message);
  assert.equal(actualizado.classification.categoria, "duda_producto_test");
  assert.ok(actualizado.draft, "una categoría personalizada con genera_borrador=true tiene que producir un borrador, aunque no haya plantilla específica");
  assert.equal(actualizado.draft.estado, "pendiente");
});

test("procesarMensaje: sin regla de automatización, el draft queda pendiente de aprobación humana (comportamiento por defecto)", async () => {
  const message = mensajeDePrueba();
  const actualizado = await procesarMensaje(message);
  assert.equal(actualizado.draft.estado, "pendiente");
  assert.equal(actualizado.draft.automatico, false);
});

test("procesarMensaje: con una regla de auto_enviar que aplica a la categoría, se auto-envía (queda simulado sin GMAIL_ENVIO_REAL)", async () => {
  delete process.env.GMAIL_ENVIO_REAL;
  upsertRegla({ remitente_email: "autoenvio@prueba.com", auto_enviar: true, categorias: ["cotizacion"], nota: "regla de test" });
  const message = mensajeDePrueba({ remitente_email: "autoenvio@prueba.com" });
  const actualizado = await procesarMensaje(message);
  assert.equal(actualizado.draft.automatico, true);
  assert.equal(actualizado.draft.estado, "enviado");
  assert.equal(actualizado.draft.enviado_real, false, "sin GMAIL_ENVIO_REAL, el auto-envío tiene que quedar simulado igual que uno manual");
});

test("procesarMensaje: una regla de auto_enviar que NO incluye la categoría del mensaje no se aplica — queda pendiente", async () => {
  upsertRegla({ remitente_email: "soloseguimiento@prueba.com", auto_enviar: true, categorias: ["seguimiento"], nota: "solo seguimiento" });
  // El cuerpo clasifica como "cotizacion", no "seguimiento" — la regla no debería aplicar.
  const message = mensajeDePrueba({ remitente_email: "soloseguimiento@prueba.com" });
  const actualizado = await procesarMensaje(message);
  assert.equal(actualizado.draft.estado, "pendiente", "la regla está acotada a 'seguimiento', no debería auto-enviar una cotización");
});

test("procesarMensaje: si el envío automático falla, el mensaje queda con draft pendiente en vez de perderse (no relanza el error)", async () => {
  // GMAIL_ENVIO_REAL=true + gmail_thread_id presente para que envio.js tome
  // la rama de envío real de verdad (y ahí sí llame a
  // gmailService.enviarRespuesta, que es lo que mockeamos para que falle) —
  // mockear services/envio directamente NO serviría acá: pipeline.js lo
  // importa con destructuring (`const { enviarBorrador } = require("./envio")`),
  // que copia la referencia a la función en el momento del require y ya no
  // se entera de que después mockeamos la propiedad del objeto módulo.
  process.env.GMAIL_ENVIO_REAL = "true";
  upsertRegla({ remitente_email: "fallaenvio@prueba.com", auto_enviar: true, categorias: ["cotizacion"], nota: "test de falla" });
  const deshacerMock = mockearMetodo(gmailService, "enviarRespuesta", async () => {
    throw new Error("Gmail no está conectado — no se puede enviar.");
  });
  try {
    const message = mensajeDePrueba({ remitente_email: "fallaenvio@prueba.com", gmail_thread_id: "thread-falla-test" });
    const actualizado = await procesarMensaje(message);
    assert.ok(actualizado, "procesarMensaje no debería tirar aunque el auto-envío falle");
    assert.equal(actualizado.draft.estado, "pendiente", "el draft tiene que quedar pendiente de aprobación humana, no perderse");
  } finally {
    deshacerMock();
    delete process.env.GMAIL_ENVIO_REAL;
  }
});

test("procesarMensaje: guarda el mensaje actualizado en la base (getMessageById lo encuentra ya clasificado)", async () => {
  const message = mensajeDePrueba();
  await procesarMensaje(message);
  const guardado = getMessageById(message.id);
  assert.ok(guardado.classification, "tiene que estar persistido con su clasificación");
});
