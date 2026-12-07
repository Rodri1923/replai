// Conexión con la casilla real de Gmail (piloto: la propia casilla de la
// empresa, antes de tocar la de un cliente — ver las notas internas del proyecto sección 6.1).
//
// Trae correos reales de la bandeja de entrada, los mete en el mismo
// pipeline que ya usa los datos simulados de seed.js (clasificar + generar
// borrador) y los marca como leídos en Gmail (para no ensuciar la bandeja
// real con no-leídos que ya procesó la app).
//
// El envío real del borrador aprobado (ver enviarRespuesta más abajo) queda
// detrás de una doble guarda a propósito — ver "GMAIL_ENVIO_REAL" — porque
// nunca debe salir un correo real por error mientras se está probando esto:
//   1) GMAIL_ENVIO_REAL=true en el .env (por defecto está apagado: sin esta
//      variable, TODO sigue simulado como hasta ahora, sin llamar a la API).
//   2) El mensaje tiene que venir de un sync real de Gmail (gmail_thread_id
//      presente) — un correo de prueba cargado a mano en el panel no tiene
//      un hilo real al que responder, así que nunca se envía de verdad,
//      pase lo que pase con la variable de entorno.
//
// Requiere GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REDIRECT_URI en
// el .env (ver .env.example) — se consiguen en Google Cloud Console con el
// proyecto en modo "Testing", sin costo.

const crypto = require("crypto");
const { google } = require("googleapis");
const { getGmailToken, setGmailToken, getMessageByGmailId } = require("../db");

// Guarda el "state" de la autorización de OAuth en curso (ver getAuthUrl /
// manejarCallback más abajo) — de un solo uso, en memoria, alcanza porque
// este panel lo usa una persona a la vez para conectar UNA casilla, no hace
// falta una sesión por usuario para esto.
let estadoOAuthPendiente = null;

// gmail.modify: leer + marcar como leído. gmail.send: mandar un correo nuevo
// o una respuesta — se suma ahora para poder activar el envío real (ver
// arriba), pero el permiso concedido por Google no distingue "solo se usa
// después de aprobar": eso lo garantiza el código (enviarRespuesta es la
// ÚNICA función de este archivo que llama a messages.send, y la ÚNICA que la
// llama a ella es envio.js, desde las dos rutas que ya pasaron por
// aprobación humana o por una regla de auto-envío explícita — nunca desde el
// sync). Sumar este scope requiere volver a autorizar la casilla
// (Configuración → Desconectar → Conectar Gmail de nuevo): un token viejo
// que solo tenía gmail.modify no alcanza para enviar.
const SCOPES = ["https://www.googleapis.com/auth/gmail.modify", "https://www.googleapis.com/auth/gmail.send"];

// Cuántos correos trae como máximo una sincronización. El MVP no hace sync
// incremental por historyId (esa API además requiere sincronizar seguido o
// el historial vence) — cada sync simplemente pide los más recientes y
// descarta los que ya se importaron antes (por gmail_id). Un número chico
// alcanza para la prueba y evita traer años de correo viejo de una sola vez.
const MAX_RESULTS_POR_SYNC = 20;

function credencialesConfiguradas() {
  return !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REDIRECT_URI);
}

function crearOAuthClient() {
  if (!credencialesConfiguradas()) {
    throw new Error(
      "Faltan GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REDIRECT_URI en el .env — ver .env.example"
    );
  }
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI
  );
}

// URL a la que mandamos al navegador para que el dueño de la casilla
// autorice la app. access_type=offline + prompt=consent son los que
// garantizan que Google mande un refresh_token (si no, solo da un
// access_token que expira en 1 hora y hay que reautorizar a mano).
//
// "state" es el parámetro estándar de OAuth2 para evitar CSRF de login: sin
// esto, alguien podría arrancar SU PROPIO flujo de autorización con Google
// (consiguiendo un "code" válido pero de SU cuenta), y después hacer que el
// navegador de un operador del panel navegue a
// /api/gmail/oauth/callback?code=<ese code> — el panel terminaría
// "conectado" a la casilla del atacante en vez de a la propia, sin que
// nadie lo pidiera. Se genera un valor random de un solo uso acá, y
// manejarCallback lo exige de vuelta antes de aceptar el code.
function getAuthUrl() {
  const client = crearOAuthClient();
  estadoOAuthPendiente = crypto.randomBytes(16).toString("hex");
  return client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: SCOPES,
    state: estadoOAuthPendiente,
  });
}

// Intercambia el "code" que Google manda al callback por los tokens, trae el
// email de la casilla autorizada (para mostrarlo en el panel) y los guarda.
async function manejarCallback(code, state) {
  if (!estadoOAuthPendiente || state !== estadoOAuthPendiente) {
    throw new Error("El estado de la autorización no coincide o ya venció — volvé a hacer clic en \"Conectar Gmail\" desde el panel.");
  }
  estadoOAuthPendiente = null; // de un solo uso: ni un reintento con el mismo state debería volver a funcionar

  const client = crearOAuthClient();
  const { tokens } = await client.getToken(code);
  client.setCredentials(tokens);

  const gmail = google.gmail({ version: "v1", auth: client });
  const perfil = await gmail.users.getProfile({ userId: "me" });

  const token = { ...tokens, email: perfil.data.emailAddress };
  setGmailToken(token);
  return token;
}

// Arma un cliente OAuth ya autenticado con el token guardado. Si googleapis
// refresca el access_token solo (porque venció), el evento "tokens" nos
// avisa para persistir el nuevo y no perderlo al reiniciar el server.
function getAuthorizedClient() {
  const token = getGmailToken();
  if (!token) return null;
  const client = crearOAuthClient();
  client.setCredentials(token);
  client.on("tokens", (nuevos) => {
    setGmailToken({ ...token, ...nuevos, email: token.email });
  });
  return client;
}

function estado() {
  const token = getGmailToken();
  return {
    conectado: !!token,
    email: token ? token.email : null,
    credenciales_configuradas: credencialesConfiguradas(),
  };
}

function desconectar() {
  setGmailToken(null);
}

// ---------- parseo de un mensaje de Gmail al formato interno ----------

// El header "From" viene como 'Nombre Apellido <mail@dominio.com>' o solo
// 'mail@dominio.com' — separamos nombre visible de la dirección real.
function parsearFrom(headerFrom) {
  const match = /^(.*?)\s*<(.+)>$/.exec(headerFrom || "");
  if (match) {
    return { nombre: match[1].replace(/"/g, "").trim() || match[2], email: match[2].trim() };
  }
  return { nombre: (headerFrom || "").trim(), email: (headerFrom || "").trim() };
}

function getHeader(payload, nombre) {
  const header = (payload.headers || []).find((h) => h.name.toLowerCase() === nombre.toLowerCase());
  return header ? header.value : "";
}

// El cuerpo puede venir como una sola parte (text/plain) o multipart (texto +
// html + adjuntos anidados) — recorremos recursivamente buscando la primera
// parte de texto plano, que alcanza para clasificar y generar el borrador.
function extraerTexto(payload) {
  if (!payload) return "";
  if (payload.mimeType === "text/plain" && payload.body && payload.body.data) {
    return Buffer.from(payload.body.data, "base64").toString("utf-8");
  }
  for (const parte of payload.parts || []) {
    const texto = extraerTexto(parte);
    if (texto) return texto;
  }
  // Sin texto plano (ej. un correo solo-HTML): como fallback devolvemos el
  // body directo de este nivel si existe, aunque tenga tags HTML — mejor eso
  // que un correo vacío para clasificar.
  if (payload.body && payload.body.data) {
    return Buffer.from(payload.body.data, "base64").toString("utf-8");
  }
  return "";
}

function mensajeGmailAInterno(gmailMessage, casillaOrigen) {
  const payload = gmailMessage.payload || {};
  const { nombre, email } = parsearFrom(getHeader(payload, "From"));
  return {
    id: `gmail-${gmailMessage.id}`,
    gmail_id: gmailMessage.id,
    gmail_thread_id: gmailMessage.threadId,
    // Header "Message-ID" del correo original — lo necesitamos para armar
    // "In-Reply-To"/"References" cuando se envía la respuesta real, así
    // Gmail (y el cliente de correo del destinatario) lo agrupan en el
    // mismo hilo en vez de aparecer como un mensaje suelto.
    gmail_message_id_header: getHeader(payload, "Message-ID") || null,
    casilla_origen: casillaOrigen,
    remitente_nombre: nombre,
    remitente_email: email,
    asunto: getHeader(payload, "Subject") || "(sin asunto)",
    cuerpo: extraerTexto(payload).trim() || "(correo sin texto plano legible)",
    fecha: new Date(Number(gmailMessage.internalDate || Date.now())).toISOString(),
    classification: null,
    draft: null,
  };
}

// Trae los correos más recientes de la bandeja de entrada, arma el mensaje
// interno para los que todavía no se habían importado, y los deja listos
// para pasar por el pipeline (clasificar + generar borrador) — igual que en
// producción, donde el sync es el que dispara el pipeline apenas llega un
// correo nuevo (ver pipeline.js).
async function traerCorreosNuevos() {
  const client = getAuthorizedClient();
  if (!client) throw new Error("Gmail no está conectado todavía — autorizá la casilla primero.");
  const gmail = google.gmail({ version: "v1", auth: client });
  const token = getGmailToken();

  const lista = await gmail.users.messages.list({
    userId: "me",
    labelIds: ["INBOX"],
    maxResults: MAX_RESULTS_POR_SYNC,
  });
  const referencias = lista.data.messages || [];

  const nuevos = [];
  for (const ref of referencias) {
    if (getMessageByGmailId(ref.id)) continue; // ya se había importado en un sync anterior
    const detalle = await gmail.users.messages.get({ userId: "me", id: ref.id, format: "full" });
    nuevos.push(mensajeGmailAInterno(detalle.data, token.email));

    // Lo marcamos como leído recién ahora, una vez que ya lo importamos a
    // salvo en nuestra base — si esto fallara antes, preferimos que el
    // correo siga apareciendo no-leído en Gmail a que la app lo pierda.
    await gmail.users.messages.modify({ userId: "me", id: ref.id, requestBody: { removeLabelIds: ["UNREAD"] } });
  }
  return nuevos;
}

// Codifica un string a base64url (lo que pide la Gmail API para el campo
// "raw" de un mensaje) — distinto del base64 normal por los caracteres +/=.
function base64url(str) {
  return Buffer.from(str, "utf-8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Arma el mensaje RFC 2822 crudo de una respuesta y lo manda con
// messages.send, en el mismo hilo (threadId) que el correo original, con los
// headers de threading correctos para que quede agrupado como una respuesta
// real y no como un mensaje nuevo suelto.
//
// SOLO se debe llamar acá dentro desde envio.js, y solo después de que el
// borrador ya pasó por aprobación humana o por una regla de auto-envío
// explícita — ver la nota grande al principio de este archivo.
async function enviarRespuesta(message, textoCuerpo) {
  const client = getAuthorizedClient();
  if (!client) throw new Error("Gmail no está conectado — no se puede enviar.");
  const gmail = google.gmail({ version: "v1", auth: client });
  const token = getGmailToken();

  const asuntoOriginal = message.asunto || "";
  const asuntoRespuesta = /^re:/i.test(asuntoOriginal) ? asuntoOriginal : `Re: ${asuntoOriginal}`;
  const headersHilo = message.gmail_message_id_header
    ? `In-Reply-To: ${message.gmail_message_id_header}\r\nReferences: ${message.gmail_message_id_header}\r\n`
    : "";

  const crudo =
    `From: ${token.email}\r\n` +
    `To: ${message.remitente_email}\r\n` +
    `Subject: ${asuntoRespuesta}\r\n` +
    headersHilo +
    `Content-Type: text/plain; charset="UTF-8"\r\n\r\n` +
    textoCuerpo;

  const respuesta = await gmail.users.messages.send({
    userId: "me",
    requestBody: {
      raw: base64url(crudo),
      threadId: message.gmail_thread_id || undefined,
    },
  });
  return { id: respuesta.data.id, threadId: respuesta.data.threadId };
}

module.exports = {
  credencialesConfiguradas,
  getAuthUrl,
  manejarCallback,
  estado,
  desconectar,
  traerCorreosNuevos,
  enviarRespuesta,
};
