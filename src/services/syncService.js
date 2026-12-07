// Sincronización con Gmail: antes solo pasaba cuando alguien apretaba
// "Sincronizar ahora" en el panel. Ahora, además, corre sola en segundo
// plano por polling (setInterval) mientras el server esté prendido y haya
// una casilla conectada — así los correos nuevos se procesan sin que
// dependa de que una persona se acuerde de apretar el botón.
//
// Se eligió polling y no un webhook de Gmail (Cloud Pub/Sub + watch()) a
// propósito para este MVP: un webhook necesita un endpoint público con
// HTTPS verificado por Google y una suscripción de Pub/Sub que se renueva
// cada 7 días — mucha infraestructura extra para el volumen de correo real
// de un solo piloto. Con polling cada pocos minutos alcanza y es mucho más
// simple de operar; queda anotado en las notas internas del proyecto como decisión a
// revisar si algún día el volumen de correo lo justifica.

const gmailService = require("./gmail");
const { procesarMensaje } = require("./pipeline");
const { saveMessage, registrarAuditoria } = require("../db");

// Evita que dos sincronizaciones corran en simultáneo (ej. el polling
// automático dispara justo cuando alguien aprieta "Sincronizar ahora" a
// mano) — sin esto, podrían pisarse al escribir el mismo store.json.
let sincronizando = false;

async function sincronizarGmail({ origen = "manual" } = {}) {
  if (sincronizando) {
    return { importados: 0, omitido: "Ya hay una sincronización en curso, se ignora este pedido." };
  }
  sincronizando = true;
  try {
    const nuevos = await gmailService.traerCorreosNuevos();
    for (const message of nuevos) {
      saveMessage(message);
      registrarAuditoria({
        tipo: "mensaje_importado",
        message_id: message.id,
        actor: "sistema",
        detalle: `Importado de Gmail (sync ${origen}) — de ${message.remitente_email}`,
      });
      await procesarMensaje(message);
    }
    return { importados: nuevos.length };
  } finally {
    sincronizando = false;
  }
}

// Se llama una sola vez al arrancar el server. GMAIL_SYNC_AUTO=false lo
// desactiva (por si alguna vez conviene volver a solo manual);
// GMAIL_SYNC_INTERVAL_MINUTOS controla cada cuánto (por defecto 5 minutos —
// suficiente para un piloto de bajo volumen, sin golpear la cuota de la
// Gmail API).
function iniciarSincronizacionAutomatica() {
  const activo = process.env.GMAIL_SYNC_AUTO !== "false";
  if (!activo) {
    console.log("Sync automático de Gmail desactivado (GMAIL_SYNC_AUTO=false) — solo manual.");
    return null;
  }
  const minutos = Number(process.env.GMAIL_SYNC_INTERVAL_MINUTOS) || 5;
  const intervaloMs = minutos * 60 * 1000;

  const tick = async () => {
    if (!gmailService.estado().conectado) return; // nada conectado: no hay nada que hacer
    try {
      const resultado = await sincronizarGmail({ origen: "automático" });
      if (resultado.importados) {
        console.log(`[sync automático] ${resultado.importados} correo(s) nuevo(s) importado(s) de Gmail.`);
      }
    } catch (err) {
      // Un fallo del sync automático (token vencido, sin red, etc.) no debe
      // tirar abajo el servidor — se loguea y se reintenta en el próximo tick.
      console.error("[sync automático] Falló la sincronización:", err.message);
    }
  };

  const handle = setInterval(tick, intervaloMs);
  console.log(`Sync automático de Gmail activado — cada ${minutos} minuto(s) (si hay una casilla conectada).`);
  return handle;
}

module.exports = { sincronizarGmail, iniciarSincronizacionAutomatica };
