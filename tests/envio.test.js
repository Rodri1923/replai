// Tests del punto más sensible de toda la sesión anterior: services/envio.js
// es lo único que decide si un borrador sale real o simulado. Estos tests
// existen sobre todo para que un cambio futuro no pueda aflojar por
// accidente ninguna de las guardas de seguridad sin que un test se rompa.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { usarStoreTemporal, mockearMetodo } = require("./helpers");

usarStoreTemporal();
const { enviarBorrador, envioRealActivado } = require("../src/services/envio");
const gmailService = require("../src/services/gmail");
const whatsappService = require("../src/services/whatsapp");
const { listAuditoria } = require("../src/db");

function mensajeEmailDePrueba({ conHilo = false } = {}) {
  return {
    id: "m-test-email",
    canal: "email",
    remitente_email: "cliente@test.com",
    remitente_nombre: "Cliente Test",
    asunto: "Consulta",
    gmail_thread_id: conHilo ? "thread-123" : undefined,
    draft: { texto: "borrador original", texto_editado: null, estado: "pendiente", automatico: false, regla_aplicada: null },
  };
}

function mensajeWhatsappDePrueba({ conSid = false } = {}) {
  return {
    id: "m-test-wa",
    canal: "whatsapp",
    remitente_email: "+59899123456",
    remitente_nombre: "Cliente WA",
    whatsapp_message_sid: conSid ? "SM-real-123" : undefined,
    draft: { texto: "borrador wa", texto_editado: null, estado: "pendiente", automatico: false, regla_aplicada: null },
  };
}

test("envioRealActivado: false por defecto para ambos canales (sin las variables de entorno)", () => {
  delete process.env.GMAIL_ENVIO_REAL;
  delete process.env.WHATSAPP_ENVIO_REAL;
  assert.equal(envioRealActivado("email"), false);
  assert.equal(envioRealActivado("whatsapp"), false);
});

test("envioRealActivado: cada canal depende SOLO de su propia variable", () => {
  process.env.GMAIL_ENVIO_REAL = "true";
  process.env.WHATSAPP_ENVIO_REAL = "";
  assert.equal(envioRealActivado("email"), true);
  assert.equal(envioRealActivado("whatsapp"), false, "activar Gmail no debería activar WhatsApp");
  delete process.env.GMAIL_ENVIO_REAL;
});

test("enviarBorrador (email): sin GMAIL_ENVIO_REAL, queda simulado aunque el mensaje tenga un hilo real de Gmail", async () => {
  delete process.env.GMAIL_ENVIO_REAL;
  const deshacerMock = mockearMetodo(gmailService, "enviarRespuesta", async () => {
    throw new Error("no debería llamarse a enviarRespuesta con el envío real desactivado");
  });
  try {
    const message = mensajeEmailDePrueba({ conHilo: true });
    const resultado = await enviarBorrador(message, { actor: "humano" });
    assert.equal(resultado.draft.enviado_real, false);
    assert.equal(resultado.draft.estado, "enviado");
  } finally {
    deshacerMock();
  }
});

test("enviarBorrador (email): con GMAIL_ENVIO_REAL=true pero SIN gmail_thread_id (mensaje de prueba), sigue simulado", async () => {
  process.env.GMAIL_ENVIO_REAL = "true";
  const deshacerMock = mockearMetodo(gmailService, "enviarRespuesta", async () => {
    throw new Error("no debería llamarse a enviarRespuesta para un mensaje sin hilo real");
  });
  try {
    const message = mensajeEmailDePrueba({ conHilo: false });
    const resultado = await enviarBorrador(message, { actor: "humano" });
    assert.equal(resultado.draft.enviado_real, false);
  } finally {
    deshacerMock();
    delete process.env.GMAIL_ENVIO_REAL;
  }
});

test("enviarBorrador (email): con GMAIL_ENVIO_REAL=true Y gmail_thread_id, llama a gmailService.enviarRespuesta y marca enviado_real=true", async () => {
  process.env.GMAIL_ENVIO_REAL = "true";
  let llamadoCon = null;
  const deshacerMock = mockearMetodo(gmailService, "enviarRespuesta", async (message, texto) => {
    llamadoCon = { message, texto };
    return { id: "gmail-msg-999" };
  });
  try {
    const message = mensajeEmailDePrueba({ conHilo: true });
    const resultado = await enviarBorrador(message, { actor: "humano" });
    assert.equal(resultado.draft.enviado_real, true);
    assert.equal(resultado.draft.referencia_envio_real, "gmail-msg-999");
    assert.ok(llamadoCon, "gmailService.enviarRespuesta tendría que haberse llamado");
    assert.equal(llamadoCon.texto, "borrador original");
  } finally {
    deshacerMock();
    delete process.env.GMAIL_ENVIO_REAL;
  }
});

test("enviarBorrador (email): si gmailService.enviarRespuesta falla, no marca el draft como enviado (propaga el error)", async () => {
  process.env.GMAIL_ENVIO_REAL = "true";
  const deshacerMock = mockearMetodo(gmailService, "enviarRespuesta", async () => {
    throw new Error("Gmail devolvió 401");
  });
  try {
    const message = mensajeEmailDePrueba({ conHilo: true });
    await assert.rejects(() => enviarBorrador(message, { actor: "humano" }), /Gmail devolvió 401/);
    // El draft no se tiene que haber tocado — sigue "pendiente".
    assert.equal(message.draft.estado, "pendiente");
  } finally {
    deshacerMock();
    delete process.env.GMAIL_ENVIO_REAL;
  }
});

test("enviarBorrador (whatsapp): con WHATSAPP_ENVIO_REAL=true pero sin whatsapp_message_sid (mensaje simulado), sigue simulado", async () => {
  process.env.WHATSAPP_ENVIO_REAL = "true";
  const deshacerMock = mockearMetodo(whatsappService, "enviarMensaje", async () => {
    throw new Error("no debería llamarse sin un whatsapp_message_sid real");
  });
  try {
    const message = mensajeWhatsappDePrueba({ conSid: false });
    const resultado = await enviarBorrador(message, { actor: "humano" });
    assert.equal(resultado.draft.enviado_real, false);
  } finally {
    deshacerMock();
    delete process.env.WHATSAPP_ENVIO_REAL;
  }
});

test("enviarBorrador (whatsapp): con WHATSAPP_ENVIO_REAL=true Y whatsapp_message_sid real, llama a whatsappService.enviarMensaje", async () => {
  process.env.WHATSAPP_ENVIO_REAL = "true";
  let llamado = false;
  const deshacerMock = mockearMetodo(whatsappService, "enviarMensaje", async () => {
    llamado = true;
    return { sid: "SM-enviado-456" };
  });
  try {
    const message = mensajeWhatsappDePrueba({ conSid: true });
    const resultado = await enviarBorrador(message, { actor: "humano" });
    assert.equal(llamado, true);
    assert.equal(resultado.draft.enviado_real, true);
    assert.equal(resultado.draft.referencia_envio_real, "SM-enviado-456");
  } finally {
    deshacerMock();
    delete process.env.WHATSAPP_ENVIO_REAL;
  }
});

test("enviarBorrador: automatico=true guarda regla_aplicada, automatico=false (o ausente) lo deja en null", async () => {
  const m1 = mensajeEmailDePrueba();
  await enviarBorrador(m1, { actor: "sistema", automatico: true, regla_aplicada: "Cliente de confianza" });
  assert.equal(m1.draft.automatico, true);
  assert.equal(m1.draft.regla_aplicada, "Cliente de confianza");

  const m2 = mensajeEmailDePrueba();
  await enviarBorrador(m2, { actor: "humano" });
  assert.equal(m2.draft.automatico, false);
  assert.equal(m2.draft.regla_aplicada, null);
});

test("enviarBorrador: usa texto_editado por sobre texto cuando está presente", async () => {
  process.env.GMAIL_ENVIO_REAL = "true";
  let textoUsado = null;
  const deshacerMock = mockearMetodo(gmailService, "enviarRespuesta", async (message, texto) => {
    textoUsado = texto;
    return { id: "x" };
  });
  try {
    const message = mensajeEmailDePrueba({ conHilo: true });
    message.draft.texto_editado = "el humano editó esto antes de aprobar";
    await enviarBorrador(message, { actor: "humano" });
    assert.equal(textoUsado, "el humano editó esto antes de aprobar");
  } finally {
    deshacerMock();
    delete process.env.GMAIL_ENVIO_REAL;
  }
});

test("enviarBorrador: cada envío (real o simulado) deja una entrada en auditoría con el resultado correcto", async () => {
  const message = mensajeEmailDePrueba();
  message.id = "m-auditoria-test";
  await enviarBorrador(message, { actor: "humano", automatico: false });
  const entradas = listAuditoria({ messageId: "m-auditoria-test" });
  assert.equal(entradas.length, 1);
  assert.equal(entradas[0].tipo, "aprobado_y_enviado");
  assert.match(entradas[0].detalle, /Simulado/);
});
