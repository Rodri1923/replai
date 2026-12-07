const express = require("express");
const {
  getAllMessages,
  addMessage,
  getMessageById,
  saveMessage,
  listClientes,
  upsertCliente,
  deleteCliente,
  listOfertas,
  upsertOferta,
  deleteOferta,
  listReglas,
  upsertRegla,
  deleteRegla,
  listCategorias,
  getCategoria,
  upsertCategoria,
  deleteCategoria,
  getEmpresa,
  saveEmpresa,
  replaceAllMessages,
  listAuditoria,
  registrarAuditoria,
} = require("../db");
const { procesarMensaje, reclasificarMensaje, regenerarBorrador } = require("../services/pipeline");
const { enviarBorrador, envioRealActivado } = require("../services/envio");
const { ajustarBorrador, AJUSTES } = require("../services/drafter");
const { proponerCategorias } = require("../services/descubridor");
const { parsearArchivo } = require("../services/importador");
const gmailService = require("../services/gmail");
const { sincronizarGmail } = require("../services/syncService");
const whatsappService = require("../services/whatsapp");

const router = express.Router();

// GET /api/messages — lista todos los mensajes con su clasificación y borrador (si tiene).
router.get("/messages", (req, res) => {
  res.json(getAllMessages());
});

// GET /api/messages/:id — detalle de un mensaje puntual.
router.get("/messages/:id", (req, res) => {
  const message = getMessageById(req.params.id);
  if (!message) return res.status(404).json({ error: "Mensaje no encontrado" });
  res.json(message);
});

// POST /api/messages — carga un correo de prueba nuevo, sin clasificar
// todavía. En producción esto lo reemplaza el sync con Gmail; hasta que esa
// conexión exista, es la forma de probar con un caso propio en vez de
// depender solo de los 6 de seed.js.
router.post("/messages", (req, res) => {
  const { remitente_nombre, remitente_email, asunto, cuerpo, casilla_origen } = req.body || {};
  if (!remitente_nombre || !remitente_email || !asunto || !cuerpo) {
    return res.status(400).json({ error: "remitente_nombre, remitente_email, asunto y cuerpo son obligatorios" });
  }
  const message = addMessage({ remitente_nombre, remitente_email, asunto, cuerpo, casilla_origen });
  registrarAuditoria({ tipo: "mensaje_importado", message_id: message.id, actor: "humano", detalle: "Correo de prueba cargado a mano desde el panel" });
  res.status(201).json(message);
});

// POST /api/messages/:id/process — corre clasificación + generación de borrador
// (y, si hay una regla de automatización para el remitente, el auto-envío).
// En producción esto lo dispara automáticamente el servicio de sync al llegar
// un correo nuevo; acá queda como acción manual para poder probarlo en la demo.
router.post("/messages/:id/process", async (req, res) => {
  const message = getMessageById(req.params.id);
  if (!message) return res.status(404).json({ error: "Mensaje no encontrado" });
  // Sin este chequeo, procesar dos veces el mismo mensaje (doble clic, una
  // llamada repetida a la API) volvía a correr el pipeline completo — y si
  // había una regla de auto-envío para ese remitente, volvía a auto-enviar
  // el borrador una segunda vez. El panel nunca muestra el botón de procesar
  // sobre un mensaje ya clasificado, pero la API en sí no lo impedía (mismo
  // tipo de bug que el de approve/reject, ver las notas internas del proyecto).
  if (message.classification) {
    return res.status(409).json({ error: "Este mensaje ya fue procesado — no se puede volver a clasificar/generar borrador desde acá." });
  }
  const actualizado = await procesarMensaje(message);
  res.json(actualizado);
});

// POST /api/messages/:id/draft/approve — aprueba el borrador (con o sin
// edición) y lo envía. El envío en sí (real vía Gmail API, o simulado en modo
// de prueba) lo decide services/envio.js — ver la nota grande ahí y en
// services/gmail.js sobre GMAIL_ENVIO_REAL.
router.post("/messages/:id/draft/approve", async (req, res) => {
  const message = getMessageById(req.params.id);
  if (!message || !message.draft) {
    return res.status(404).json({ error: "No hay borrador para este mensaje" });
  }
  // Sin este chequeo, aprobar dos veces el mismo borrador (doble clic, una
  // pestaña vieja del panel, o una llamada repetida a la API) volvía a pasar
  // por enviarBorrador() y — con GMAIL_ENVIO_REAL activado — podía disparar
  // un segundo envío real del mismo correo. Bug encontrado y corregido en
  // esta sesión, ver las notas internas del proyecto.
  if (message.draft.estado !== "pendiente") {
    return res.status(409).json({ error: `Este borrador ya está en estado "${message.draft.estado}", no se puede volver a aprobar.` });
  }
  const { texto_editado } = req.body || {};
  if (texto_editado) {
    message.draft.texto_editado = texto_editado;
  }
  try {
    await enviarBorrador(message, { actor: "humano", automatico: false });
  } catch (err) {
    // No se marca como enviado si el envío real falló — la persona ve el
    // error y puede reintentar (el borrador sigue "pendiente").
    return res.status(502).json({ error: `No se pudo enviar el correo: ${err.message}` });
  }
  saveMessage(message);
  res.json(message);
});

// POST /api/messages/:id/draft/reject — rechaza el borrador generado.
router.post("/messages/:id/draft/reject", (req, res) => {
  const message = getMessageById(req.params.id);
  if (!message || !message.draft) {
    return res.status(404).json({ error: "No hay borrador para este mensaje" });
  }
  if (message.draft.estado !== "pendiente") {
    return res.status(409).json({ error: `Este borrador ya está en estado "${message.draft.estado}", no se puede volver a rechazar.` });
  }
  message.draft.estado = "rechazado";
  saveMessage(message);
  registrarAuditoria({ tipo: "rechazado", message_id: message.id, actor: "humano", detalle: null });
  res.json(message);
});

// POST /api/messages/:id/reclassify — corrige a mano la categoría de un
// mensaje ya clasificado y regenera el borrador con la categoría nueva.
// Pensado para cuando la IA se equivocó: antes de esto, la única salida era
// rechazar el borrador y responder a mano por fuera del sistema.
//
// El borrador regenerado queda SIEMPRE pendiente de aprobación (nunca se
// auto-envía por una regla, ver services/pipeline.js) — corregir a mano no
// saltea la aprobación humana.
router.post("/messages/:id/reclassify", async (req, res) => {
  const message = getMessageById(req.params.id);
  if (!message) return res.status(404).json({ error: "Mensaje no encontrado" });
  if (!message.classification) {
    return res.status(400).json({ error: "Este mensaje todavía no se clasificó — usá \"Clasificar y generar borrador\" primero." });
  }
  // Una vez enviado no se puede deshacer el envío, así que cambiar la
  // categoría después solo dejaría el registro inconsistente con lo que
  // realmente salió — mismo criterio que los guards de approve/reject.
  if (message.draft && message.draft.estado === "enviado") {
    return res.status(409).json({ error: "Este mensaje ya se envió — no se puede reclasificar después del envío." });
  }
  const { categoria } = req.body || {};
  if (!categoria) return res.status(400).json({ error: "categoria es obligatoria" });

  try {
    const actualizado = await reclasificarMensaje(message, categoria);
    res.json(actualizado);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ---------- clientes: condición comercial (descuento negociado) ----------

// GET /api/clientes — lista los clientes con su descuento.
router.get("/clientes", (req, res) => {
  res.json(listClientes());
});

// PUT /api/clientes/:email — crea o actualiza el descuento (y el perfil de
// tono, opcional) de un cliente. "tono" es "formal", "informal" o vacío
// (sin preferencia — el borrador usa el tono por defecto); "firma" y
// "frases_habituales" son opcionales, libres.
router.put("/clientes/:email", (req, res) => {
  const { nombre, descuento_pct, cliente_desde, notas, tono, firma, frases_habituales } = req.body || {};
  const descuento = Number(descuento_pct);
  if (descuento_pct === undefined || descuento_pct === "" || Number.isNaN(descuento)) {
    return res.status(400).json({ error: "descuento_pct es obligatorio y debe ser un número" });
  }
  if (tono && !["formal", "informal"].includes(tono)) {
    return res.status(400).json({ error: 'tono, si se manda, tiene que ser "formal" o "informal"' });
  }
  const cliente = upsertCliente({
    remitente_email: req.params.email,
    nombre: nombre || req.params.email,
    descuento_pct: descuento,
    cliente_desde: cliente_desde || null,
    notas: notas || "",
    tono: tono || null,
    firma: firma || null,
    frases_habituales: frases_habituales || null,
  });
  res.json(cliente);
});

// DELETE /api/clientes/:email — saca la condición comercial especial de un cliente.
router.delete("/clientes/:email", (req, res) => {
  deleteCliente(req.params.email);
  res.status(204).end();
});

// ---------- ofertas: promociones generales ----------

// GET /api/ofertas — lista todas las ofertas (activas e inactivas).
router.get("/ofertas", (req, res) => {
  res.json(listOfertas());
});

// POST /api/ofertas — crea una oferta nueva.
router.post("/ofertas", (req, res) => {
  const { nombre, descripcion, descuento_pct, activa } = req.body || {};
  const descuento = Number(descuento_pct);
  if (!nombre || descuento_pct === undefined || Number.isNaN(descuento)) {
    return res.status(400).json({ error: "nombre y descuento_pct son obligatorios" });
  }
  const oferta = upsertOferta({
    nombre,
    descripcion: descripcion || "",
    descuento_pct: descuento,
    activa: activa !== false,
  });
  res.status(201).json(oferta);
});

// PUT /api/ofertas/:id — edita una oferta existente (ej. activarla/desactivarla).
router.put("/ofertas/:id", (req, res) => {
  const { nombre, descripcion, descuento_pct, activa } = req.body || {};
  const oferta = upsertOferta({
    id: req.params.id,
    nombre,
    descripcion,
    descuento_pct: descuento_pct !== undefined ? Number(descuento_pct) : undefined,
    activa,
  });
  res.json(oferta);
});

// DELETE /api/ofertas/:id — elimina una oferta.
router.delete("/ofertas/:id", (req, res) => {
  deleteOferta(req.params.id);
  res.status(204).end();
});

// ---------- reglas de automatización por remitente ----------

// GET /api/reglas — lista las reglas configuradas.
router.get("/reglas", (req, res) => {
  res.json(listReglas());
});

// POST /api/reglas — crea una regla nueva.
router.post("/reglas", (req, res) => {
  const { remitente_email, categorias, categoria_forzada, auto_enviar, nota } = req.body || {};
  if (!remitente_email) {
    return res.status(400).json({ error: 'remitente_email es obligatorio (email exacto o "@dominio.com")' });
  }
  const regla = upsertRegla({
    remitente_email,
    categorias: Array.isArray(categorias) ? categorias : [],
    categoria_forzada: categoria_forzada || null,
    auto_enviar: !!auto_enviar,
    nota: nota || "",
  });
  res.status(201).json(regla);
});

// PUT /api/reglas/:id — edita una regla existente.
router.put("/reglas/:id", (req, res) => {
  const { remitente_email, categorias, categoria_forzada, auto_enviar, nota } = req.body || {};
  const regla = upsertRegla({
    id: req.params.id,
    remitente_email,
    categorias: Array.isArray(categorias) ? categorias : undefined,
    categoria_forzada: categoria_forzada !== undefined ? categoria_forzada : undefined,
    auto_enviar,
    nota,
  });
  res.json(regla);
});

// DELETE /api/reglas/:id — elimina una regla de automatización.
router.delete("/reglas/:id", (req, res) => {
  deleteRegla(req.params.id);
  res.status(204).end();
});

// ---------- Gmail real (piloto de prueba, ver las notas internas del proyecto sección 6.1) ----------

// GET /api/gmail/status — si hay una casilla conectada (y con qué email),
// si el .env tiene las credenciales de Google Cloud cargadas, y si el envío
// real está activado (GMAIL_ENVIO_REAL). El panel usa esto para mostrar
// "Conectar Gmail" o "Conectado como tal@mail.com" y el aviso de modo prueba.
router.get("/gmail/status", (req, res) => {
  res.json({ ...gmailService.estado(), envio_real_activado: envioRealActivado() });
});

// GET /api/gmail/auth — redirige al navegador a la pantalla de consentimiento
// de Google. Se navega directo a esta URL (no es un fetch), para que el
// usuario pueda iniciar sesión y aprobar los permisos.
router.get("/gmail/auth", (req, res) => {
  try {
    res.redirect(gmailService.getAuthUrl());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/gmail/oauth/callback — a donde Google redirige después de que el
// usuario autoriza (o cancela). Intercambia el "code" por los tokens y vuelve
// al panel.
router.get("/gmail/oauth/callback", async (req, res) => {
  const { code, error, state } = req.query;
  if (error) return res.redirect(`/index.html?gmail_error=${encodeURIComponent(error)}`);
  try {
    await gmailService.manejarCallback(code, state);
    res.redirect("/index.html?gmail=conectado");
  } catch (err) {
    res.redirect(`/index.html?gmail_error=${encodeURIComponent(err.message)}`);
  }
});

// POST /api/gmail/disconnect — olvida el token guardado (para volver a
// autorizar con otra casilla, o cortar la prueba).
router.post("/gmail/disconnect", (req, res) => {
  gmailService.desconectar();
  res.status(204).end();
});

// POST /api/gmail/sync — trae los correos nuevos de la bandeja real y los
// corre por el pipeline completo (clasificar + generar borrador), igual que
// el sync automático (ver services/syncService.js) — esta ruta es la versión
// manual del mismo código, para poder forzarlo sin esperar al próximo tick.
router.post("/gmail/sync", async (req, res) => {
  try {
    const resultado = await sincronizarGmail({ origen: "manual" });
    res.json(resultado);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ---------- WhatsApp (prototipo, ver las notas internas del proyecto) ----------
// Mismo flujo que Gmail: mensaje entra → clasificar → generar borrador →
// aprobación humana por defecto (o auto-envío si hay una regla explícita).
// A diferencia de Gmail no hay un paso de "conectar" interactivo — Twilio
// funciona con credenciales fijas del .env, ver services/whatsapp.js.

// GET /api/whatsapp/status — si las credenciales de Twilio están cargadas y
// si el envío real está activado (WHATSAPP_ENVIO_REAL). El panel usa esto
// para mostrar el estado en Configuración, igual que con Gmail.
router.get("/whatsapp/status", (req, res) => {
  res.json({ ...whatsappService.estado(), envio_real_activado: envioRealActivado("whatsapp") });
});

// POST /api/whatsapp/webhook — a donde Twilio manda cada mensaje entrante de
// WhatsApp. Requiere validar la firma (X-Twilio-Signature) antes de confiar
// en el contenido — sin esto, cualquiera que conozca esta URL podría
// simular mensajes de un cliente. express.urlencoded() acá mismo porque
// Twilio manda application/x-www-form-urlencoded, no JSON (el resto de la
// API usa express.json(), montado global en server.js).
router.post("/whatsapp/webhook", express.urlencoded({ extended: false }), async (req, res) => {
  if (!whatsappService.credencialesConfiguradas()) {
    return res.status(503).send("WhatsApp no configurado en este servidor.");
  }
  const firma = req.header("X-Twilio-Signature");
  const urlCompleta = `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  if (!whatsappService.validarFirmaTwilio(urlCompleta, req.body, firma)) {
    return res.status(403).send("Firma de Twilio inválida.");
  }

  const messageSid = req.body.MessageSid;
  // Twilio reintenta el webhook si no recibió una respuesta 2xx a tiempo —
  // si ya proceamos este MessageSid, respondemos OK sin volver a correr el
  // pipeline (evita clasificar/auto-enviar dos veces el mismo mensaje).
  if (whatsappService.esReintento(messageSid)) {
    return res.type("text/xml").send("<Response></Response>");
  }

  const datosMensaje = whatsappService.mensajeWhatsappAInterno(req.body);
  const message = addMessage(datosMensaje);
  // addMessage no guarda whatsapp_message_sid (es un campo propio de este
  // canal, no del modelo genérico) — se suma acá y se persiste de nuevo.
  message.whatsapp_message_sid = messageSid;
  saveMessage(message);

  registrarAuditoria({
    tipo: "mensaje_importado",
    message_id: message.id,
    actor: "sistema",
    detalle: `Importado de WhatsApp — de ${message.remitente_email}`,
  });

  try {
    await procesarMensaje(message);
  } catch (err) {
    // Si el pipeline falla, respondemos igual con 200: preferimos que el
    // mensaje quede guardado sin clasificar (recuperable a mano desde el
    // panel) a que Twilio reintente y probablemente vuelva a fallar igual,
    // o peor, duplique el guardado si esGetMessageByWhatsappSid no llegó a
    // correr por el error.
    console.error(`Falló el pipeline para el mensaje de WhatsApp ${message.id}:`, err.message);
  }

  // TwiML vacío: no respondemos nada automático desde acá — la respuesta
  // real (el borrador, aprobado o auto-enviado) sale por
  // whatsappService.enviarMensaje cuando corresponda, nunca desde este
  // webhook directamente.
  res.type("text/xml").send("<Response></Response>");
});

// POST /api/whatsapp/test-incoming — simula un mensaje entrante de WhatsApp
// sin necesitar Twilio real conectado, para poder probar el flujo completo
// en desarrollo — el equivalente de "Agregar correo de prueba" para Gmail.
// A propósito NO genera un whatsapp_message_sid real: un mensaje creado acá
// nunca puede disparar el envío real (ver services/envio.js), pase lo que
// pase con WHATSAPP_ENVIO_REAL.
router.post("/whatsapp/test-incoming", (req, res) => {
  const { remitente_nombre, remitente_telefono, cuerpo } = req.body || {};
  if (!remitente_telefono || !cuerpo) {
    return res.status(400).json({ error: "remitente_telefono y cuerpo son obligatorios" });
  }
  const message = addMessage({
    canal: "whatsapp",
    remitente_nombre: remitente_nombre || remitente_telefono,
    remitente_email: remitente_telefono,
    asunto: "Mensaje de WhatsApp",
    cuerpo,
    casilla_origen: whatsappService.estado().numero || "whatsapp-prueba",
  });
  registrarAuditoria({
    tipo: "mensaje_importado",
    message_id: message.id,
    actor: "humano",
    detalle: "Mensaje de WhatsApp de prueba cargado a mano desde el panel",
  });
  res.status(201).json(message);
});

// ---------- categorías: el motor de reglas de negocio editable ----------
// Reemplaza lo que antes era un array fijo en classifier.js. Cada categoría
// define si genera un borrador automático y a qué área se deriva — editable
// acá, sin tocar código (ver las notas internas del proyecto y las notas internas del proyecto).

// GET /api/categorias — lista las categorías configuradas.
router.get("/categorias", (req, res) => {
  res.json(listCategorias());
});

// POST /api/categorias — crea una categoría nueva. El id es el identificador
// que usa el clasificador (ej. "cotizacion") — no se puede repetir uno ya
// existente, para eso está PUT.
router.post("/categorias", (req, res) => {
  const { id, descripcion, genera_borrador, deriva_a } = req.body || {};
  if (!id || !descripcion) {
    return res.status(400).json({ error: "id y descripcion son obligatorios" });
  }
  if (getCategoria(id)) {
    return res.status(409).json({ error: `Ya existe una categoría con id "${id}" — usá editar en vez de crear` });
  }
  const categoria = upsertCategoria({
    id,
    descripcion,
    genera_borrador: genera_borrador !== false,
    deriva_a: deriva_a || null,
  });
  res.status(201).json(categoria);
});

// PUT /api/categorias/:id — edita descripción / si genera borrador / a dónde
// deriva. El id no se puede cambiar (es la clave que ya pueden estar usando
// mensajes ya clasificados y reglas de automatización con categoria_forzada).
router.put("/categorias/:id", (req, res) => {
  if (!getCategoria(req.params.id)) {
    return res.status(404).json({ error: "Categoría no encontrada" });
  }
  const { descripcion, genera_borrador, deriva_a } = req.body || {};
  const categoria = upsertCategoria({
    id: req.params.id,
    descripcion,
    genera_borrador,
    deriva_a,
  });
  res.json(categoria);
});

// DELETE /api/categorias/:id — elimina una categoría. Sin guardas especiales
// a propósito (motor genérico) — pero ojo: borrar "descartar" u "otro" deja
// sin esa red de seguridad a los correos de spam o sin clasificar con
// confianza, ver el aviso en el panel.
router.delete("/categorias/:id", (req, res) => {
  deleteCategoria(req.params.id);
  res.status(204).end();
});

// POST /api/categorias/descubrir — lee los mensajes que ya hay guardados y
// propone las categorías de ESTE negocio, en vez de que alguien tenga que
// escribirlas a mano adivinando. No guarda nada: devuelve la propuesta para
// que una persona la revise y confirme con /categorias/aplicar.
//
// Necesita ANTHROPIC_API_KEY sí o sí (ver services/descubridor.js para el
// porqué: no hay forma de deducir patrones con reglas por palabra clave).
router.post("/categorias/descubrir", async (req, res) => {
  const { solo_importados } = req.body || {};
  let mensajes = getAllMessages();
  if (solo_importados) mensajes = mensajes.filter((m) => m.origen === "importado");

  if (!mensajes.length) {
    return res.status(400).json({
      error: solo_importados
        ? "No hay mensajes importados para analizar. Importá un archivo primero desde Configuración → Importar mensajes."
        : "No hay mensajes para analizar. Importá un archivo, sincronizá Gmail o cargá alguno de prueba.",
    });
  }

  try {
    const propuesta = await proponerCategorias(mensajes, getEmpresa());
    registrarAuditoria({
      tipo: "categorias_propuestas",
      actor: "sistema",
      detalle: `Se analizaron ${propuesta.analizados} mensajes y se propusieron ${propuesta.categorias.length} categorías`,
    });
    res.json(propuesta);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// POST /api/categorias/aplicar — guarda las categorías que la persona
// confirmó (vengan de la propuesta automática o editadas a mano).
// "reemplazar: true" borra las que había antes; si no, se suman a las
// existentes. Los mensajes ya clasificados con una categoría que desaparece
// no se rompen: pipeline.js los trata como "sin categoría conocida" y el
// panel permite reclasificarlos a mano.
router.post("/categorias/aplicar", (req, res) => {
  const { categorias, reemplazar } = req.body || {};
  if (!Array.isArray(categorias) || !categorias.length) {
    return res.status(400).json({ error: "Hay que mandar al menos una categoría" });
  }

  const invalida = categorias.find((c) => !c || !c.id || !c.descripcion);
  if (invalida) {
    return res.status(400).json({ error: "Cada categoría necesita id y descripcion" });
  }

  if (reemplazar) {
    for (const vieja of listCategorias()) deleteCategoria(vieja.id);
  }
  const guardadas = categorias.map((c) =>
    upsertCategoria({
      id: String(c.id).trim().toLowerCase().replace(/\s+/g, "_"),
      descripcion: c.descripcion,
      genera_borrador: c.genera_borrador !== false,
      deriva_a: c.deriva_a || null,
    })
  );

  registrarAuditoria({
    tipo: "categorias_aplicadas",
    actor: "humano",
    detalle: `${guardadas.length} categorías ${reemplazar ? "reemplazaron a las anteriores" : "agregadas a las existentes"}`,
  });
  res.json(guardadas);
});

// POST /api/messages/:id/draft/ajustar — pide al modelo que reescriba el
// borrador (más corto, más formal, más cercano o de cero) en vez de que la
// persona lo reescriba a mano. Parte del texto que está viendo (el editado
// si lo tocó), así los ajustes se encadenan.
router.post("/messages/:id/draft/ajustar", async (req, res) => {
  const message = getMessageById(req.params.id);
  if (!message || !message.draft) {
    return res.status(404).json({ error: "No hay borrador para este mensaje" });
  }
  if (message.draft.estado !== "pendiente") {
    return res.status(409).json({ error: "Solo se puede ajustar un borrador que todavía está pendiente" });
  }

  const { tipo, texto_actual } = req.body || {};
  if (!AJUSTES[tipo]) {
    return res.status(400).json({ error: `Ajuste desconocido. Opciones: ${Object.keys(AJUSTES).join(", ")}` });
  }

  const punto = texto_actual || message.draft.texto_editado || message.draft.texto;
  try {
    const nuevo = await ajustarBorrador(punto, tipo, message);
    message.draft.texto_editado = nuevo;
    saveMessage(message);
    registrarAuditoria({ tipo: "borrador_ajustado", message_id: message.id, actor: "humano", detalle: `Ajuste: ${tipo}` });
    res.json(message);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// POST /api/borradores/regenerar-pendientes — rehace todos los borradores
// que están esperando aprobación, con la información actual de la empresa.
// Es lo que se ofrece después de guardar el perfil: ver el mismo mensaje
// contestado mejor que hace un minuto es la demostración más directa de
// para qué servía llenar la base de conocimiento.
router.post("/borradores/regenerar-pendientes", async (req, res) => {
  const pendientes = getAllMessages().filter((m) => m.draft && m.draft.estado === "pendiente");
  let regenerados = 0;
  const fallidos = [];

  for (const message of pendientes) {
    try {
      await regenerarBorrador(message);
      regenerados += 1;
    } catch (err) {
      fallidos.push({ id: message.id, error: err.message });
    }
  }
  res.json({ regenerados, pendientes: pendientes.length, fallidos });
});

// GET /api/consumo — estimación de lo que se gastó en el modelo este mes.
// No es una factura: es un orden de magnitud contado desde la auditoría,
// para que el costo variable deje de ser una incógnita. Alguien que
// desconfía del gasto de la IA sufre más por no poder mirarlo que por el
// gasto en sí.
router.get("/consumo", (req, res) => {
  const desde = new Date();
  desde.setDate(1);
  desde.setHours(0, 0, 0, 0);

  const delMes = listAuditoria({ limit: 10000 }).filter((e) => new Date(e.fecha) >= desde);
  const clasificados = delMes.filter((e) => e.tipo === "clasificado").length;
  const borradores = delMes.filter((e) => e.tipo === "borrador_generado" || e.tipo === "borrador_regenerado").length;
  const ajustes = delMes.filter((e) => e.tipo === "borrador_ajustado").length;
  const descubrimientos = delMes.filter((e) => e.tipo === "categorias_propuestas").length;

  // Precios de Claude Sonnet 5 (USD 2 por millón de tokens de entrada, 10 de
  // salida) sobre el tamaño típico de cada prompt de este código. Si se
  // cambia de modelo hay que actualizar estas constantes.
  const COSTO = { clasificacion: 0.0022, borrador: 0.0038, ajuste: 0.004, descubrimiento: 0.17 };
  const estimado =
    clasificados * COSTO.clasificacion +
    borradores * COSTO.borrador +
    ajustes * COSTO.ajuste +
    descubrimientos * COSTO.descubrimiento;

  res.json({
    desde: desde.toISOString(),
    con_ia: !!process.env.ANTHROPIC_API_KEY,
    clasificados,
    borradores,
    ajustes,
    descubrimientos,
    estimado_usd: Math.round(estimado * 100) / 100,
  });
});

// ---------- perfil de la empresa ----------
// Quién es la empresa, cómo firma y — lo más importante — qué sabe
// (base_conocimiento). Es lo que permite que el borrador conteste con datos
// concretos en vez de cortesías genéricas. Ver services/drafter.js.

// GET /api/empresa — el perfil actual (vacío si nunca se configuró).
router.get("/empresa", (req, res) => {
  res.json(getEmpresa());
});

// PUT /api/empresa — guarda el perfil. Todos los campos son opcionales: el
// producto funciona sin perfil cargado, solo que con borradores más pobres.
router.put("/empresa", (req, res) => {
  const { nombre, rubro, firma, tono, base_conocimiento } = req.body || {};
  if (tono !== undefined && tono !== null && !["formal", "informal"].includes(tono)) {
    return res.status(400).json({ error: 'tono tiene que ser "formal" o "informal"' });
  }
  const empresa = saveEmpresa({ nombre, rubro, firma, tono, base_conocimiento });
  registrarAuditoria({ tipo: "empresa_actualizada", actor: "humano", detalle: "Perfil de la empresa modificado desde Configuración" });
  res.json(empresa);
});

// ---------- importar mensajes desde un archivo ----------

// POST /api/mensajes/importar — mete en la base mensajes de un .mbox
// (Google Takeout) o de texto pegado, para poder probar el producto con
// mensajes propios sin conectar la casilla por OAuth. NO los clasifica: eso
// gastaría una llamada al modelo por mensaje sin que nadie lo haya pedido.
// Lo normal es importar y después correr "Proponer categorías".
router.post("/mensajes/importar", (req, res) => {
  const { contenido, formato } = req.body || {};
  if (!contenido || typeof contenido !== "string") {
    return res.status(400).json({ error: "Falta el contenido del archivo" });
  }

  let parseados;
  try {
    parseados = parsearArchivo(contenido, { formato: formato || "auto" });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  const guardados = parseados.map((m) => addMessage({ ...m, origen: "importado" }));
  registrarAuditoria({
    tipo: "mensajes_importados",
    actor: "humano",
    detalle: `${guardados.length} mensajes importados de un archivo (sin clasificar)`,
  });
  res.status(201).json({ importados: guardados.length, total_en_archivo: parseados.length });
});

// DELETE /api/mensajes/importados — borra de una sola vez todo lo que se
// importó para probar, sin tocar lo que llegó por Gmail o WhatsApp. Sin
// esto, limpiar 300 mensajes de prueba es imposible desde el panel.
router.delete("/mensajes/importados", (req, res) => {
  const todos = getAllMessages();
  const quedan = todos.filter((m) => m.origen !== "importado");
  const borrados = todos.length - quedan.length;
  replaceAllMessages(quedan);
  registrarAuditoria({ tipo: "mensajes_importados_borrados", actor: "humano", detalle: `${borrados} mensajes importados eliminados` });
  res.json({ borrados });
});

// ---------- auditoría: qué hizo el sistema con cada correo ----------

// GET /api/auditoria — últimas entradas (más nueva primero). Filtro opcional
// ?messageId= para ver solo el historial de un mensaje puntual, ?limit= para
// pedir más o menos de las 200 por defecto.
router.get("/auditoria", (req, res) => {
  const { messageId, limit } = req.query;
  res.json(listAuditoria({ messageId: messageId || null, limit: limit ? Number(limit) : undefined }));
});

module.exports = router;
