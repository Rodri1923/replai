// Capa de datos del MVP.
// En esta fase usamos un archivo JSON como "base de datos" para no depender
// de una instalación de Postgres solo para probar el flujo. El modelo de
// datos (mensajes, clasificación, datos extraídos, borrador, estado) es el
// mismo que se documentó en la especificación técnica — cuando se conecte
// Gmail real, esta capa se reemplaza por PostgreSQL sin tocar el resto del
// código, porque todo el resto habla con las funciones de este archivo,
// nunca con el JSON directamente.

const fs = require("fs");
const path = require("path");

// Configurable por REPLAI_DB_PATH para que los tests automatizados (ver
// carpeta tests/) corran contra un store.json temporal propio, sin tocar ni
// tener que hacer backup/restore a mano del store.json real de desarrollo
// (que es justo lo que había que hacer antes de esto para probar cualquier
// cosa sin ensuciar los datos de prueba de Distribuidora Demo). En producción, sin
// definir la variable, se comporta exactamente igual que antes.
const DB_PATH = process.env.REPLAI_DB_PATH ? path.resolve(process.env.REPLAI_DB_PATH) : path.join(__dirname, "data", "store.json");

// Categorías de arranque: mismas seis que antes vivían fijas en
// classifier.js (CATEGORIAS_POR_DEFECTO). Ahora son datos editables desde el
// panel (Configuración → Categorías), no código — ver db.js sección
// "categorias" más abajo. Esta lista solo se usa para poblar un store.json
// que todavía no tenía la colección (compatibilidad hacia atrás); una vez
// que existe, el panel manda.
// Son deliberadamente genéricas: sirven para cualquier rubro y están
// pensadas para que el usuario las reemplace por las suyas apenas corra
// "Proponer categorías desde mis mensajes" (Configuración → Categorías), que
// las deduce leyendo lo que esa empresa recibe de verdad. Antes esta lista
// describía el negocio de una distribuidora de alimentos, lo que obligaba a
// cualquier otro rubro a borrarlas una por una antes de empezar.
const CATEGORIAS_INICIALES = [
  { id: "cotizacion", descripcion: "Pide información, precio, disponibilidad o un presupuesto", genera_borrador: true, deriva_a: "Ventas" },
  { id: "reclamo", descripcion: "Algo salió mal con un producto o servicio ya entregado", genera_borrador: true, deriva_a: "Atención al cliente" },
  { id: "seguimiento", descripcion: "Pregunta por el estado o la fecha de algo ya en curso", genera_borrador: true, deriva_a: "Operaciones" },
  { id: "administrativo", descripcion: "Facturas, trámites, contaduría — no necesita respuesta comercial", genera_borrador: false, deriva_a: "Administración" },
  { id: "descartar", descripcion: "Spam, phishing, newsletters, publicidad no solicitada, cadenas — no requiere acción ni respuesta", genera_borrador: false, deriva_a: null },
  { id: "otro", descripcion: "No encaja claramente en ninguna categoría anterior — requiere que una persona lo revise a mano", genera_borrador: false, deriva_a: "Revisión manual" },
];

// Perfil de la empresa que usa ReplAI. Antes esto estaba fijo en el código
// (la firma "Distribuidora Demo" en drafter.js y el "para una
// distribuidora de alimentos" del prompt del clasificador), lo que ataba el
// producto a un solo cliente y a un solo rubro. Ahora son datos que el
// usuario carga desde Configuración → Tu empresa.
//
// "base_conocimiento" es el campo que más cambia la calidad de los
// borradores: es texto libre donde la empresa pega sus precios, horarios,
// plazos, políticas y respuestas habituales. Sin esto el borrador solo puede
// escribir cortesías ("te confirmamos a la brevedad"); con esto puede
// contestar de verdad. Se inyecta en el prompt del generador de borradores.
const EMPRESA_INICIAL = {
  nombre: "",
  rubro: "",
  firma: "",
  tono: "informal",
  base_conocimiento: "",
};

function loadStore() {
  if (!fs.existsSync(DB_PATH)) {
    return { messages: [], clientes: [], ofertas: [], reglas: [], categorias: CATEGORIAS_INICIALES, empresa: { ...EMPRESA_INICIAL }, auditoria: [], gmailToken: null };
  }
  const raw = fs.readFileSync(DB_PATH, "utf-8");
  const store = JSON.parse(raw);
  // Compatibilidad con un store.json guardado antes de sumar estas colecciones.
  store.clientes = store.clientes || [];
  store.ofertas = store.ofertas || [];
  store.reglas = store.reglas || [];
  store.categorias = store.categorias || CATEGORIAS_INICIALES;
  store.empresa = { ...EMPRESA_INICIAL, ...(store.empresa || {}) };
  store.auditoria = store.auditoria || [];
  store.gmailToken = store.gmailToken || null;
  return store;
}

function saveStore(store) {
  fs.writeFileSync(DB_PATH, JSON.stringify(store, null, 2), "utf-8");
}

// Genera un id único con un prefijo legible (ej. "m-", "regla-"). Usar SOLO
// Date.now() para esto tiene un bug real y no tan raro como parece: dos
// llamadas sincrónicas seguidas (ej. crear dos reglas una atrás de la otra
// en el mismo request, o en un test) pueden caer en el mismo milisegundo en
// una máquina rápida, generar el MISMO id, y la segunda upsert termina
// pisando silenciosamente a la primera en vez de crear un registro nuevo —
// se encontró así, de casualidad, al correr la suite de tests completa (un
// test que pasaba solo, fallaba de forma intermitente corriendo junto a los
// demás). registrarAuditoria ya evitaba esto agregando un sufijo random;
// esta función generaliza esa misma idea para el resto de los ids.
function idUnico(prefijo) {
  return `${prefijo}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

// Quita las claves en undefined de un objeto antes de mezclarlo con uno
// existente — si no, un PUT parcial ({ nombre: undefined }) pisaría con
// undefined un valor que ya estaba guardado.
function quitarIndefinidos(obj) {
  const limpio = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) limpio[k] = v;
  }
  return limpio;
}

// ---------- mensajes ----------
function getAllMessages() {
  return loadStore().messages;
}
// Crea un correo de prueba nuevo (sin clasificar todavía) — lo que usa el
// botón "Agregar correo de prueba" del panel para no depender solo de los
// datos fijos de seed.js. Va al principio de la lista para verlo enseguida.
// "canal" distingue de dónde vino el mensaje ("email" | "whatsapp") — es la
// interfaz común (MessageSource) que ya estaba anotada como pendiente en
// las notas internas del proyecto, para poder sumar canales nuevos sin tocar clasificación,
// generación de borrador ni aprobación (ver services/pipeline.js y
// services/envio.js, ninguno de los dos necesitó cambiarse por esto). Los
// mensajes viejos (de antes de que existiera este campo) no tienen "canal"
// guardado — se tratan como "email" en todos lados por compatibilidad.
function addMessage(datos) {
  const store = loadStore();
  const canal = datos.canal || "email";
  const message = {
    id: idUnico("m"),
    canal,
    // La casilla de origen sale del token de Gmail conectado cuando el
    // mensaje llega por sync. Para un correo de prueba cargado a mano puede
    // quedar en null: no se fuerza ninguna dirección concreta, porque el
    // producto no está atado a la casilla de ningún cliente en particular.
    casilla_origen: datos.casilla_origen || null,
    remitente_nombre: datos.remitente_nombre,
    remitente_email: datos.remitente_email,
    asunto: datos.asunto,
    cuerpo: datos.cuerpo,
    // Los mensajes importados de un archivo traen su fecha original (ver
    // services/importador.js); los cargados a mano en el panel usan "ahora".
    fecha: datos.fecha || new Date().toISOString(),
    // "manual" (cargado en el panel), "importado" (de un .mbox o texto) o
    // null para los que vinieron por sync. Sirve para poder analizar o
    // limpiar por separado lo que se trajo solo para probar.
    origen: datos.origen || "manual",
    classification: null,
    draft: null,
  };
  store.messages.unshift(message);
  saveStore(store);
  return message;
}
function getMessageById(id) {
  return loadStore().messages.find((m) => m.id === id);
}
function saveMessage(message) {
  const store = loadStore();
  const idx = store.messages.findIndex((m) => m.id === message.id);
  if (idx >= 0) store.messages[idx] = message;
  else store.messages.push(message);
  saveStore(store);
  return message;
}
function replaceAllMessages(messages) {
  const store = loadStore();
  store.messages = messages;
  saveStore(store);
}
// Usado por el sync de Gmail para no volver a importar un correo que ya se
// trajo en una sincronización anterior (el id de Gmail queda guardado en
// message.gmail_id).
function getMessageByGmailId(gmailId) {
  return loadStore().messages.find((m) => m.gmail_id === gmailId) || null;
}
// Mismo propósito que getMessageByGmailId pero para WhatsApp — además de
// evitar duplicados, esto es lo que hace posible responder de forma segura
// (con 200 OK vacío) cuando Twilio reintenta el mismo webhook porque no
// recibió respuesta a tiempo la primera vez, sin volver a correr el
// pipeline completo ni arriesgar un auto-envío duplicado.
function getMessageByWhatsappSid(sid) {
  return loadStore().messages.find((m) => m.whatsapp_message_sid === sid) || null;
}

// ---------- clientes: condición comercial por casilla de cliente ----------
// Cada cliente se identifica por el email desde el que escribe. El descuento
// es el que ya tiene negociado (ej. por antigüedad) — el borrador de una
// cotización lo menciona automáticamente cuando corresponde.
function listClientes() {
  return loadStore().clientes;
}
function getClientePorEmail(email) {
  const objetivo = (email || "").toLowerCase();
  return loadStore().clientes.find((c) => c.remitente_email.toLowerCase() === objetivo) || null;
}
function upsertCliente(cliente) {
  const store = loadStore();
  const objetivo = cliente.remitente_email.toLowerCase();
  const idx = store.clientes.findIndex((c) => c.remitente_email.toLowerCase() === objetivo);
  if (idx >= 0) store.clientes[idx] = { ...store.clientes[idx], ...quitarIndefinidos(cliente) };
  else store.clientes.push(cliente);
  saveStore(store);
  return getClientePorEmail(cliente.remitente_email);
}
function deleteCliente(email) {
  const store = loadStore();
  const objetivo = (email || "").toLowerCase();
  store.clientes = store.clientes.filter((c) => c.remitente_email.toLowerCase() !== objetivo);
  saveStore(store);
}
function replaceAllClientes(clientes) {
  const store = loadStore();
  store.clientes = clientes;
  saveStore(store);
}

// ---------- ofertas: promociones generales, no atadas a un cliente puntual ----------
function listOfertas() {
  return loadStore().ofertas;
}
function upsertOferta(oferta) {
  const store = loadStore();
  const id = oferta.id || idUnico("of");
  const idx = store.ofertas.findIndex((o) => o.id === id);
  if (idx >= 0) store.ofertas[idx] = { ...store.ofertas[idx], ...quitarIndefinidos({ ...oferta, id }) };
  else store.ofertas.push({ ...oferta, id });
  saveStore(store);
  return store.ofertas.find((o) => o.id === id);
}
function deleteOferta(id) {
  const store = loadStore();
  store.ofertas = store.ofertas.filter((o) => o.id !== id);
  saveStore(store);
}
function replaceAllOfertas(ofertas) {
  const store = loadStore();
  store.ofertas = ofertas;
  saveStore(store);
}

// ---------- reglas de automatización ----------
// Por remitente (email exacto o "@dominio.com") definen si un correo se
// clasifica con una categoría forzada y/o si el borrador se envía sin
// esperar aprobación humana. "categorias" vacío = aplica a cualquier
// categoría que le toque a ese mensaje.
function listReglas() {
  return loadStore().reglas;
}
function upsertRegla(regla) {
  const store = loadStore();
  const id = regla.id || idUnico("regla");
  const idx = store.reglas.findIndex((r) => r.id === id);
  if (idx >= 0) store.reglas[idx] = { ...store.reglas[idx], ...quitarIndefinidos({ ...regla, id }) };
  else store.reglas.push({ ...regla, id });
  saveStore(store);
  return store.reglas.find((r) => r.id === id);
}
function deleteRegla(id) {
  const store = loadStore();
  store.reglas = store.reglas.filter((r) => r.id !== id);
  saveStore(store);
}
function replaceAllReglas(reglas) {
  const store = loadStore();
  store.reglas = reglas;
  saveStore(store);
}
function findReglaParaMensaje(message) {
  const email = (message.remitente_email || "").toLowerCase();
  const dominio = email.split("@")[1];
  const reglas = loadStore().reglas;
  return (
    reglas.find((r) => r.remitente_email.toLowerCase() === email) ||
    reglas.find((r) => r.remitente_email.toLowerCase() === `@${dominio}`) ||
    null
  );
}

// ---------- categorías: el motor de reglas de negocio editable ----------
// Reemplaza lo que antes era un array fijo en el código (classifier.js). Cada
// categoría define: si el LLM la puede asignar (descripcion, para el prompt),
// si genera un borrador de respuesta automático o no (genera_borrador), y a
// qué área interna se deriva sugerido (deriva_a, o null si no aplica). Editar
// esto desde Configuración → Categorías no requiere tocar código ni reiniciar
// el servidor — pipeline.js relee la lista en cada mensaje que procesa.
function listCategorias() {
  return loadStore().categorias;
}
function getCategoria(id) {
  return loadStore().categorias.find((c) => c.id === id) || null;
}
function upsertCategoria(categoria) {
  const store = loadStore();
  const idx = store.categorias.findIndex((c) => c.id === categoria.id);
  if (idx >= 0) store.categorias[idx] = { ...store.categorias[idx], ...quitarIndefinidos(categoria) };
  else store.categorias.push(categoria);
  saveStore(store);
  return store.categorias.find((c) => c.id === categoria.id);
}
function deleteCategoria(id) {
  const store = loadStore();
  store.categorias = store.categorias.filter((c) => c.id !== id);
  saveStore(store);
}

// ---------- perfil de la empresa ----------
// Un solo registro (no una colección): la empresa que usa ReplAI. Define
// quién firma los borradores, a qué se dedica y — lo más importante — qué
// sabe (base_conocimiento). Ver EMPRESA_INICIAL arriba para el porqué.
function getEmpresa() {
  return loadStore().empresa;
}
function saveEmpresa(datos) {
  const store = loadStore();
  store.empresa = { ...store.empresa, ...quitarIndefinidos(datos) };
  saveStore(store);
  return store.empresa;
}

// ---------- auditoría: qué hizo el sistema con cada correo, cuándo y quién ----------
// Un registro de solo-agregado (nunca se edita ni se borra una entrada ya
// escrita) para poder reconstruir qué pasó con un mensaje: cuándo se
// clasificó, si se generó borrador, si lo aprobó una persona o si se
// auto-envió por una regla, y si el envío fue real o simulado. Ver
// las notas internas del proyecto sección 6.7 — esto es lo que faltaba para poder ofrecer
// auto-envío a un cliente real con confianza.
function registrarAuditoria({ tipo, message_id = null, actor = "sistema", detalle = null }) {
  const store = loadStore();
  const entrada = {
    id: idUnico("aud"),
    tipo,
    message_id,
    actor,
    detalle,
    fecha: new Date().toISOString(),
  };
  store.auditoria.push(entrada);
  saveStore(store);
  return entrada;
}
// Más nuevo primero; limit acota cuántas devolver (el panel no necesita
// cargar miles de filas), messageId filtra la auditoría de un solo mensaje.
function listAuditoria({ limit = 200, messageId = null } = {}) {
  let entradas = loadStore().auditoria.slice().reverse();
  if (messageId) entradas = entradas.filter((e) => e.message_id === messageId);
  return entradas.slice(0, limit);
}

// ---------- token de Gmail (una sola casilla conectada, para el MVP) ----------
// Guarda el resultado del intercambio OAuth (access_token, refresh_token,
// expiry_date, y el email de la casilla autorizada) para no tener que
// reautorizar en cada sync. Cuando googleapis refresca el access_token solo,
// gmail.js vuelve a llamar a esta misma función para persistir el nuevo.
function getGmailToken() {
  return loadStore().gmailToken;
}
function setGmailToken(token) {
  const store = loadStore();
  store.gmailToken = token;
  saveStore(store);
}

module.exports = {
  getAllMessages,
  addMessage,
  getMessageById,
  saveMessage,
  replaceAllMessages,
  getMessageByGmailId,
  getMessageByWhatsappSid,
  getGmailToken,
  setGmailToken,
  listClientes,
  getClientePorEmail,
  upsertCliente,
  deleteCliente,
  replaceAllClientes,
  listOfertas,
  upsertOferta,
  deleteOferta,
  replaceAllOfertas,
  listReglas,
  upsertRegla,
  deleteRegla,
  replaceAllReglas,
  findReglaParaMensaje,
  listCategorias,
  getCategoria,
  upsertCategoria,
  deleteCategoria,
  getEmpresa,
  saveEmpresa,
  registrarAuditoria,
  listAuditoria,
};
