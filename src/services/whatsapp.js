// Integración con WhatsApp — prototipo, todavía no conectado a un número
// real (ver las notas internas del proyecto, sección de esta sesión, para el porqué de cada
// decisión de acá). Replica el mismo flujo que ya existe para Gmail:
// mensaje entra → clasificar → generar borrador → aprobación humana por
// defecto (o auto-envío si hay una regla explícita) → enviar.
//
// Elegido Twilio por sobre la API oficial de WhatsApp Business de Meta para
// este primer prototipo:
// - Auth simple (Account SID + Auth Token en el .env), sin flujo de OAuth ni
//   pasar por la revisión de una app de Meta Business Manager.
// - Tiene un "WhatsApp Sandbox" gratuito (un número de prueba compartido de
//   Twilio + un código para unirse) que permite probar el webhook de punta a
//   punta sin haber conseguido todavía un número de WhatsApp Business propio
//   ni pasar por la verificación de Meta — eso se deja para cuando haya un
//   cliente real, igual que se hizo con Gmail y la verificación de Google.
// - Se llama directo a la REST API de Twilio con fetch (incluido desde
//   Node 18) en vez de agregar el SDK oficial como dependencia — alcanza
//   para lo que hace falta acá y no suma peso.
//
// Si más adelante conviene pasar a la API de Meta directamente (mejor pricing
// a mayor volumen, o el cliente ya tiene cuenta de WhatsApp Business), el
// resto del sistema no debería enterarse: pipeline.js, envio.js (salvo el
// dispatch por canal) y el modelo de datos ya son genéricos por canal.

const crypto = require("crypto");
const { getMessageByWhatsappSid } = require("../db");

function credencialesConfiguradas() {
  return !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_WHATSAPP_NUMBER);
}

// A diferencia de Gmail (OAuth: una casilla se "conecta" con consentimiento
// interactivo del dueño y un token que se guarda), Twilio funciona con
// credenciales fijas del .env — no hay token que persistir ni un paso de
// autorización en el navegador. "Configurado" acá significa simplemente que
// las tres variables están cargadas.
function estado() {
  return {
    configurado: credencialesConfiguradas(),
    numero: credencialesConfiguradas() ? process.env.TWILIO_WHATSAPP_NUMBER : null,
  };
}

// ---------- mensaje entrante: webhook de Twilio → formato interno ----------

// Twilio manda el webhook de un mensaje de WhatsApp como
// application/x-www-form-urlencoded con (entre otros) estos campos: From
// ("whatsapp:+59899123456"), To (el número de WhatsApp Business/sandbox que
// recibió), Body (el texto), ProfileName (nombre visible de WhatsApp, no
// siempre viene) y MessageSid (id único del mensaje, para no duplicar).
//
// Reutilizamos remitente_email para guardar el teléfono (no se agregó un
// campo remitente_telefono aparte) a propósito: todo el motor de reglas de
// automatización por remitente y de clientes/descuentos (db.js,
// findReglaParaMensaje / getClientePorEmail) ya matchea por remitente_email
// como string libre, sin asumir que tiene forma de email — así una regla
// "+59899123456 → auto-enviar" o un descuento para ese cliente funcionan
// sin tocar una sola línea de ese motor. "asunto" tampoco existe en
// WhatsApp — se sintetiza uno fijo así classifier.js/drafter.js (que
// esperan asunto+cuerpo) no necesitaron ningún cambio.
function mensajeWhatsappAInterno(payload) {
  const telefono = String(payload.From || "").replace(/^whatsapp:/, "").trim();
  const numeroReceptor = String(payload.To || "").replace(/^whatsapp:/, "").trim();
  return {
    canal: "whatsapp",
    whatsapp_message_sid: payload.MessageSid,
    casilla_origen: numeroReceptor || null,
    remitente_nombre: payload.ProfileName || telefono || "(remitente desconocido)",
    remitente_email: telefono,
    asunto: "Mensaje de WhatsApp",
    cuerpo: payload.Body || "",
  };
}

// Valida que el webhook realmente vino de Twilio (y no de cualquiera que le
// pegue a esta URL simulando un mensaje de un cliente, lo que podría gastar
// llamadas al LLM sin control o, peor, disparar un auto-envío con una regla
// mal pensada). Twilio firma cada request con HMAC-SHA1 sobre la URL
// completa + los parámetros del POST concatenados en orden alfabético,
// usando el Auth Token como clave — algoritmo documentado acá:
// https://www.twilio.com/docs/usage/webhooks/webhooks-security
//
// urlCompleta tiene que ser EXACTAMENTE la URL pública tal como Twilio la
// vio al pegarle (protocolo, dominio y path, sin query string aparte —
// Twilio no manda query params en este webhook). Si el server corre detrás
// de un proxy/balanceador (ej. en producción en Hostinger), req.protocol
// puede no reflejar que el usuario entró por https — ver la nota en
// las notas internas del proyecto sobre esto, es un punto a confirmar recién cuando se
// despliegue de verdad, no se puede terminar de validar en local.
function validarFirmaTwilio(urlCompleta, parametros, firmaRecibida) {
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  if (!authToken || !firmaRecibida) return false;

  const datosOrdenados = Object.keys(parametros || {})
    .sort()
    .reduce((acc, key) => acc + key + parametros[key], urlCompleta);

  const firmaEsperada = crypto.createHmac("sha1", authToken).update(Buffer.from(datosOrdenados, "utf-8")).digest("base64");

  const bufEsperada = Buffer.from(firmaEsperada);
  const bufRecibida = Buffer.from(firmaRecibida);
  // Comparación en tiempo constante — si comparáramos con === o with,
  // cuánto tarda en encontrar la primera diferencia filtra por timing
  // cuánto de la firma correcta ya adivinó un atacante, byte a byte.
  if (bufEsperada.length !== bufRecibida.length) return false;
  return crypto.timingSafeEqual(bufEsperada, bufRecibida);
}

// Si ya existe un mensaje con este MessageSid, el webhook es un reintento de
// Twilio (reintenta si no recibió una respuesta 2xx a tiempo) — no hay que
// volver a crear el mensaje ni volver a correr el pipeline (evita clasificar
// dos veces y, más importante, evita un auto-envío duplicado).
function esReintento(messageSid) {
  return !!getMessageByWhatsappSid(messageSid);
}

// ---------- envío real ----------

// SOLO se debe llamar desde services/envio.js, y solo después de que el
// borrador ya pasó por aprobación humana o por una regla de auto-envío
// explícita — mismo principio que enviarRespuesta en gmail.js.
async function enviarMensaje(message, texto) {
  if (!credencialesConfiguradas()) {
    throw new Error("WhatsApp no está configurado — faltan TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_WHATSAPP_NUMBER en el .env.");
  }
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const url = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`;

  const body = new URLSearchParams({
    From: `whatsapp:${process.env.TWILIO_WHATSAPP_NUMBER}`,
    To: `whatsapp:${message.remitente_email}`,
    Body: texto,
  });

  const auth = Buffer.from(`${accountSid}:${authToken}`).toString("base64");
  const respuesta = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const datos = await respuesta.json().catch(() => ({}));
  if (!respuesta.ok) {
    throw new Error(datos.message || `Twilio respondió ${respuesta.status} al intentar enviar el mensaje`);
  }
  return { sid: datos.sid };
}

module.exports = {
  credencialesConfiguradas,
  estado,
  mensajeWhatsappAInterno,
  validarFirmaTwilio,
  esReintento,
  enviarMensaje,
};
