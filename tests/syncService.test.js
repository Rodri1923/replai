const { test } = require("node:test");
const assert = require("node:assert/strict");
const { usarStoreTemporal, mockearMetodo } = require("./helpers");

usarStoreTemporal();
// Sin API keys: pipeline.js usa los fallbacks por reglas (deterministas, sin
// red) tanto para clasificar como para generar el borrador.
delete process.env.ANTHROPIC_API_KEY;

const { sincronizarGmail } = require("../src/services/syncService");
const gmailService = require("../src/services/gmail");
const { getAllMessages, listAuditoria } = require("../src/db");

function mensajeGmailFalso(id) {
  return {
    id: `gmail-${id}`,
    gmail_id: id,
    gmail_thread_id: `thread-${id}`,
    casilla_origen: "test@empresa.com",
    remitente_nombre: "Cliente de Prueba",
    remitente_email: "cliente@prueba.com",
    asunto: "Consulta",
    cuerpo: "necesito precio de 3 kg de queso",
    fecha: new Date().toISOString(),
    classification: null,
    draft: null,
  };
}

test("sincronizarGmail: guarda cada mensaje nuevo, lo audita y lo corre por el pipeline (queda clasificado)", async () => {
  const deshacerMock = mockearMetodo(gmailService, "traerCorreosNuevos", async () => [mensajeGmailFalso("abc1")]);
  try {
    const resultado = await sincronizarGmail({ origen: "manual" });
    assert.equal(resultado.importados, 1);

    const mensajes = getAllMessages();
    const importado = mensajes.find((m) => m.gmail_id === "abc1");
    assert.ok(importado, "el mensaje tendría que estar guardado");
    assert.ok(importado.classification, "el pipeline tendría que haberlo clasificado");

    const auditoria = listAuditoria({ messageId: importado.id });
    assert.ok(auditoria.some((e) => e.tipo === "mensaje_importado"), "tiene que haber un registro de auditoría de importación");
  } finally {
    deshacerMock();
  }
});

test("sincronizarGmail: con cero mensajes nuevos, no rompe y devuelve importados=0", async () => {
  const deshacerMock = mockearMetodo(gmailService, "traerCorreosNuevos", async () => []);
  try {
    const resultado = await sincronizarGmail({ origen: "manual" });
    assert.equal(resultado.importados, 0);
  } finally {
    deshacerMock();
  }
});

test("sincronizarGmail: no deja corriendo dos sincronizaciones en simultáneo (guarda de concurrencia)", async () => {
  // traerCorreosNuevos con una demora artificial, para poder disparar una
  // segunda sincronización MIENTRAS la primera todavía está en curso.
  let resolverPrimera;
  const promesaControlada = new Promise((r) => { resolverPrimera = r; });
  const deshacerMock = mockearMetodo(gmailService, "traerCorreosNuevos", async () => {
    await promesaControlada;
    return [mensajeGmailFalso("lenta1")];
  });
  try {
    const primeraLlamada = sincronizarGmail({ origen: "automático" });
    // Esta segunda llamada arranca mientras la primera sigue "colgada" en el
    // await de arriba — tiene que detectar que ya hay una en curso y salir
    // enseguida, sin esperar a que la primera termine.
    const segundaLlamada = await sincronizarGmail({ origen: "manual" });
    assert.equal(segundaLlamada.importados, 0);
    assert.ok(segundaLlamada.omitido, "la segunda llamada tendría que avisar que se omitió");

    resolverPrimera();
    const resultadoPrimera = await primeraLlamada;
    assert.equal(resultadoPrimera.importados, 1, "la primera sí tenía que completarse normalmente");
  } finally {
    deshacerMock();
  }
});

test("sincronizarGmail: si traerCorreosNuevos falla, el error sube pero no deja la guarda de concurrencia trabada", async () => {
  const deshacerMockFalla = mockearMetodo(gmailService, "traerCorreosNuevos", async () => {
    throw new Error("Gmail no está conectado");
  });
  try {
    await assert.rejects(() => sincronizarGmail({ origen: "manual" }), /Gmail no está conectado/);
  } finally {
    deshacerMockFalla();
  }

  // Si la guarda hubiera quedado trabada en `true`, esta segunda llamada
  // (ya sin el mock que falla) devolvería "omitido" en vez de sincronizar de verdad.
  const deshacerMockOk = mockearMetodo(gmailService, "traerCorreosNuevos", async () => [mensajeGmailFalso("despues-del-error")]);
  try {
    const resultado = await sincronizarGmail({ origen: "manual" });
    assert.equal(resultado.importados, 1);
    assert.equal(resultado.omitido, undefined, "no debería seguir omitiendo después de que el error anterior ya terminó");
  } finally {
    deshacerMockOk();
  }
});
