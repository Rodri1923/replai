const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { usarStoreTemporal } = require("./helpers");

usarStoreTemporal();
const whatsappService = require("../src/services/whatsapp");
const { addMessage, saveMessage } = require("../src/db");

// Reimplementación independiente del algoritmo de firma de Twilio (para no
// probar la función contra sí misma) — HMAC-SHA1 sobre la URL completa más
// los parámetros ordenados alfabéticamente y concatenados, en base64. Ver
// https://www.twilio.com/docs/usage/webhooks/webhooks-security
function firmarComoLoHariaTwilio(url, params, authToken) {
  const datos = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], url);
  return crypto.createHmac("sha1", authToken).update(Buffer.from(datos, "utf-8")).digest("base64");
}

test("credencialesConfiguradas: false si falta cualquiera de las tres variables", () => {
  delete process.env.TWILIO_ACCOUNT_SID;
  delete process.env.TWILIO_AUTH_TOKEN;
  delete process.env.TWILIO_WHATSAPP_NUMBER;
  assert.equal(whatsappService.credencialesConfiguradas(), false);

  process.env.TWILIO_ACCOUNT_SID = "ACxxx";
  process.env.TWILIO_AUTH_TOKEN = "token";
  assert.equal(whatsappService.credencialesConfiguradas(), false, "falta TWILIO_WHATSAPP_NUMBER");

  process.env.TWILIO_WHATSAPP_NUMBER = "+14155238886";
  assert.equal(whatsappService.credencialesConfiguradas(), true);
});

test("validarFirmaTwilio: acepta una firma correcta calculada con el mismo algoritmo que Twilio", () => {
  process.env.TWILIO_AUTH_TOKEN = "mi-auth-token-secreto";
  const url = "https://ejemplo.com/api/whatsapp/webhook";
  const params = { From: "whatsapp:+59899123456", Body: "hola", MessageSid: "SM123" };
  const firma = firmarComoLoHariaTwilio(url, params, "mi-auth-token-secreto");
  assert.equal(whatsappService.validarFirmaTwilio(url, params, firma), true);
});

test("validarFirmaTwilio: rechaza una firma inventada", () => {
  process.env.TWILIO_AUTH_TOKEN = "mi-auth-token-secreto";
  const url = "https://ejemplo.com/api/whatsapp/webhook";
  const params = { From: "whatsapp:+59899123456", Body: "hola", MessageSid: "SM123" };
  assert.equal(whatsappService.validarFirmaTwilio(url, params, "firma-inventada-cualquiera"), false);
});

test("validarFirmaTwilio: rechaza si cualquier parámetro cambió después de firmar (protege integridad, no solo autenticidad)", () => {
  process.env.TWILIO_AUTH_TOKEN = "mi-auth-token-secreto";
  const url = "https://ejemplo.com/api/whatsapp/webhook";
  const paramsOriginales = { From: "whatsapp:+59899123456", Body: "hola", MessageSid: "SM123" };
  const firma = firmarComoLoHariaTwilio(url, paramsOriginales, "mi-auth-token-secreto");

  const paramsAlterados = { ...paramsOriginales, Body: "mensaje distinto al firmado" };
  assert.equal(whatsappService.validarFirmaTwilio(url, paramsAlterados, firma), false);
});

test("validarFirmaTwilio: sin TWILIO_AUTH_TOKEN configurado, siempre rechaza (nunca valida a ciegas)", () => {
  delete process.env.TWILIO_AUTH_TOKEN;
  assert.equal(whatsappService.validarFirmaTwilio("https://x.com/webhook", { a: "1" }, "cualquier-firma"), false);
});

test("mensajeWhatsappAInterno: parsea From/To/Body/ProfileName/MessageSid del formato de Twilio", () => {
  const interno = whatsappService.mensajeWhatsappAInterno({
    From: "whatsapp:+59899123456",
    To: "whatsapp:+14155238886",
    Body: "Necesito precio de 5 kg de queso",
    ProfileName: "Juan Pérez",
    MessageSid: "SMabc123",
  });
  assert.equal(interno.canal, "whatsapp");
  assert.equal(interno.remitente_email, "+59899123456", "el prefijo whatsapp: se saca, y se reutiliza remitente_email para el teléfono");
  assert.equal(interno.remitente_nombre, "Juan Pérez");
  assert.equal(interno.casilla_origen, "+14155238886");
  assert.equal(interno.whatsapp_message_sid, "SMabc123");
  assert.equal(interno.cuerpo, "Necesito precio de 5 kg de queso");
});

test("mensajeWhatsappAInterno: sin ProfileName, usa el teléfono como nombre visible (nunca queda vacío)", () => {
  const interno = whatsappService.mensajeWhatsappAInterno({
    From: "whatsapp:+59899999999",
    Body: "hola",
    MessageSid: "SMxyz",
  });
  assert.equal(interno.remitente_nombre, "+59899999999");
});

test("esReintento: detecta un MessageSid ya guardado, y no uno nuevo", () => {
  const msg = addMessage({ canal: "whatsapp", remitente_nombre: "T", remitente_email: "+59899000000", asunto: "Mensaje de WhatsApp", cuerpo: "hola" });
  msg.whatsapp_message_sid = "SM-ya-existe";
  saveMessage(msg);

  assert.equal(whatsappService.esReintento("SM-ya-existe"), true);
  assert.equal(whatsappService.esReintento("SM-nunca-visto"), false);
});

test("enviarMensaje: tira un error claro si faltan credenciales, sin intentar la llamada de red", async () => {
  delete process.env.TWILIO_ACCOUNT_SID;
  delete process.env.TWILIO_AUTH_TOKEN;
  delete process.env.TWILIO_WHATSAPP_NUMBER;
  await assert.rejects(
    () => whatsappService.enviarMensaje({ remitente_email: "+59899123456" }, "texto"),
    /no está configurado/
  );
});
