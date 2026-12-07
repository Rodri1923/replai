// Punto único por el que un borrador pasa a "enviado" — lo usan tanto la
// aprobación manual (routes/api.js) como el auto-envío por regla
// (services/pipeline.js), para que ambos caminos apliquen exactamente la
// misma lógica de seguridad y dejen el mismo rastro en la auditoría (ver
// las notas internas del proyecto sección 6.7 y las notas internas del proyecto), sin importar el canal del
// mensaje (email o WhatsApp — ver la sección "WhatsApp" de las notas internas del proyecto).
//
// Por defecto todo queda SIMULADO (mismo comportamiento que antes: el
// estado pasa a "enviado" en el JSON, pero no se llama a ninguna API real).
// El envío real de cada canal se activa por separado, con su propia
// variable de entorno (GMAIL_ENVIO_REAL / WHATSAPP_ENVIO_REAL) — un cliente
// puede querer activar uno sin el otro. Y aun con la variable activada, solo
// para mensajes que vinieron de una fuente real (sync de Gmail o webhook de
// WhatsApp) — ver la nota grande en services/gmail.js y services/whatsapp.js.

const gmailService = require("./gmail");
const whatsappService = require("./whatsapp");
const { registrarAuditoria } = require("../db");

function envioRealActivado(canal = "email") {
  if (canal === "whatsapp") return process.env.WHATSAPP_ENVIO_REAL === "true";
  return process.env.GMAIL_ENVIO_REAL === "true";
}

// message: el mensaje completo (con message.draft ya con el texto final en
// texto_editado o texto). opciones.actor: "humano" (aprobó desde el panel) o
// "sistema" (regla de auto-envío). opciones.automatico + regla_aplicada: se
// guardan en el draft para que el panel siga mostrando el aviso distinto que
// ya mostraba para auto-envíos.
//
// Devuelve el mensaje actualizado. NO lo persiste (saveMessage) — eso queda
// a cargo de quien llama, igual que antes, para no acoplar esta función a
// cuándo conviene guardar.
async function enviarBorrador(message, { actor, automatico = false, regla_aplicada = null } = {}) {
  const textoFinal = message.draft.texto_editado || message.draft.texto;
  // Los mensajes de antes de que existiera "canal" no lo tienen guardado —
  // todos eran de Gmail en ese momento, así que "email" es el valor
  // correcto por compatibilidad, no una elección arbitraria.
  const canal = message.canal || "email";

  let enviado_real = false;
  let motivo_simulado = null;
  let referencia_envio_real = null;

  if (!envioRealActivado(canal)) {
    const variable = canal === "whatsapp" ? "WHATSAPP_ENVIO_REAL" : "GMAIL_ENVIO_REAL";
    motivo_simulado = `Envío real desactivado (${variable} no está en "true") — modo de prueba.`;
  } else if (canal === "whatsapp") {
    if (!message.whatsapp_message_sid) {
      motivo_simulado = "Mensaje de prueba (no llegó por el webhook real de WhatsApp): no hay un número real al que responder.";
    } else {
      // Mismo principio que con Gmail: a partir de acá sí se intenta el
      // envío real — si falla, no marcamos el draft como enviado.
      const resultado = await whatsappService.enviarMensaje(message, textoFinal);
      enviado_real = true;
      referencia_envio_real = resultado.sid;
    }
  } else {
    if (!message.gmail_thread_id) {
      motivo_simulado = "Mensaje de prueba (no importado de Gmail): no tiene un hilo real al que responder.";
    } else {
      const resultado = await gmailService.enviarRespuesta(message, textoFinal);
      enviado_real = true;
      referencia_envio_real = resultado.id;
    }
  }

  message.draft.estado = "enviado";
  message.draft.automatico = !!automatico;
  message.draft.regla_aplicada = automatico ? regla_aplicada : null;
  message.draft.enviado_real = enviado_real;
  message.draft.enviado_en = new Date().toISOString();
  if (referencia_envio_real) message.draft.referencia_envio_real = referencia_envio_real;

  registrarAuditoria({
    tipo: automatico ? "auto_enviado" : "aprobado_y_enviado",
    message_id: message.id,
    actor: actor || (automatico ? "sistema" : "humano"),
    detalle: enviado_real
      ? `Enviado realmente vía ${canal === "whatsapp" ? "WhatsApp (Twilio)" : "Gmail API"}.`
      : `Simulado (no se llamó a ninguna API real) — ${motivo_simulado}`,
  });

  return message;
}

module.exports = { enviarBorrador, envioRealActivado };
