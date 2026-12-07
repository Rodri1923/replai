// Corre el pipeline completo sobre un mensaje: clasificar + extraer, aplicar
// reglas de automatización por remitente, y si corresponde, generar el
// borrador (con el contexto comercial del cliente si es una cotización) y
// auto-enviarlo. Esto es lo que en producción dispara el servicio de sync
// apenas llega un correo nuevo (ver arquitectura, sección 2).

const { classifyAndExtract } = require("./classifier");
const agente = require("../agent/agent");
const { generarBorrador } = require("./drafter");
const { enviarBorrador } = require("./envio");
const {
  saveMessage,
  getClientePorEmail,
  listOfertas,
  findReglaParaMensaje,
  listCategorias,
  getEmpresa,
  registrarAuditoria,
} = require("../db");

// Arma el contexto que se le pasa al generador de borradores — dos partes
// con reglas distintas:
// - descuento_pct/ofertas: solo tienen sentido en una cotización (no se
//   calculan para el resto de las categorías, "categoria" define esto).
// - tono/firma/frases_habituales: el perfil de tono del cliente (ver
//   Configuración → Clientes y descuentos), aplica a CUALQUIER categoría que
//   termine generando un borrador — un reclamo o un seguimiento también se
//   tienen que redactar con el tono correcto para ese cliente, no solo una
//   cotización.
function construirContextoComercial(message, categoria) {
  const cliente = getClientePorEmail(message.remitente_email);
  const esCotizacion = categoria === "cotizacion";
  const ofertasActivas = esCotizacion ? listOfertas().filter((o) => o.activa) : [];
  if (!cliente && !ofertasActivas.length) return null;
  return {
    descuento_pct: esCotizacion && cliente ? cliente.descuento_pct : null,
    cliente_desde: cliente ? cliente.cliente_desde : null,
    ofertas: ofertasActivas,
    tono: cliente ? cliente.tono : null,
    firma: cliente ? cliente.firma : null,
    frases_habituales: cliente ? cliente.frases_habituales : null,
  };
}

async function procesarMensaje(message) {
  // Las categorías (y sus reglas: si generan borrador, a dónde se derivan)
  // ya no están fijas en el código — se leen de la base cada vez, así que un
  // cambio hecho desde Configuración → Categorías aplica al siguiente
  // correo sin tocar código ni reiniciar el servidor (ver db.js).
  const categorias = listCategorias();

  // El perfil de la empresa (Configuración → Tu empresa) le da al
  // clasificador el contexto de a qué se dedica quien recibe el mensaje: el
  // mismo texto puede ser una consulta de precio en un rubro y un reclamo en
  // otro. Si está vacío, clasifica igual sin ese contexto.
  //
  // Con ANTHROPIC_API_KEY, un agente con tool calling (src/agent/) hace
  // clasificación y borrador consultando herramientas (historial, categorías,
  // base de conocimiento). Si no hay key, está apagado (REPLAI_AGENTE=false) o
  // falla, se usa el camino de siempre: LLM por prompt o reglas. Todo lo que
  // sigue (reglas por remitente, auto-envío, aprobación humana, auditoría) es
  // idéntico en los dos caminos: el agente solo PROPONE.
  let classification = null;
  let borradorDelAgente = null;
  if (agente.agenteHabilitado()) {
    try {
      const r = await agente.ejecutarAgente(message, { empresa: getEmpresa() });
      classification = r.classification;
      borradorDelAgente = r.borrador;
      registrarAuditoria({
        tipo: "agente_ejecutado",
        message_id: message.id,
        actor: "agente",
        detalle: `Herramientas: ${r.trazas.map((t) => t.herramienta + (t.ok ? "" : " (error)")).join(" → ") || "ninguna"}`,
      });
    } catch (err) {
      console.error("Falló el agente, usando el camino por prompt/reglas:", err.message);
    }
  }
  if (!classification) {
    classification = await classifyAndExtract(
      { asunto: message.asunto, cuerpo: message.cuerpo },
      categorias,
      getEmpresa()
    );
  }
  const categoriaDelAgente = classification.categoria;

  // Una regla de automatización puede forzar la categoría (ej. "los correos
  // de tal empresa son siempre seguimiento"), pero la extracción de datos y
  // la urgencia siguen saliendo del análisis real del correo.
  const regla = findReglaParaMensaje(message);
  if (regla && regla.categoria_forzada) {
    classification.categoria = regla.categoria_forzada;
  }

  const categoriaInfo = categorias.find((c) => c.id === classification.categoria) || null;

  message.classification = classification;
  message.routing_sugerido = categoriaInfo ? categoriaInfo.deriva_a : null;

  registrarAuditoria({
    tipo: "clasificado",
    message_id: message.id,
    actor: "sistema",
    detalle: `Categoría: ${classification.categoria} (urgencia: ${classification.urgencia})${
      regla && regla.categoria_forzada ? ` — forzada por regla "${regla.remitente_email}"` : ""
    }`,
  });

  // Si la categoría no existe (fue borrada desde Configuración después de
  // clasificar, o el LLM devolvió algo raro) tratamos como "no genera
  // borrador" en vez de romper — mejor un mensaje sin borrador esperando
  // revisión manual que un error 500.
  const generaBorrador = categoriaInfo ? !!categoriaInfo.genera_borrador : false;
  const contextoComercial = construirContextoComercial(message, classification.categoria);
  // El borrador del agente solo sirve si la categoría final es la que él
  // eligió (una regla por remitente pudo haberla forzado a otra). Si no,
  // se genera de nuevo con la categoría correcta.
  const usarBorradorDelAgente = !!borradorDelAgente && classification.categoria === categoriaDelAgente;
  const textoBorrador = generaBorrador
    ? (usarBorradorDelAgente ? borradorDelAgente : await generarBorrador(message, classification, contextoComercial))
    : null;

  if (textoBorrador) {
    registrarAuditoria({ tipo: "borrador_generado", message_id: message.id, actor: "sistema", detalle: null });
  }

  message.draft = textoBorrador
    ? { texto: textoBorrador, texto_editado: null, estado: "pendiente", automatico: false, regla_aplicada: null }
    : null;

  // Auto-envío: SOLO si hay una regla explícita para este remitente que lo
  // habilite, y (si la regla restringe categorías) la categoría de este
  // mensaje está en esa lista. Sin regla, se mantiene siempre la aprobación
  // humana — el auto-envío es una excepción que se activa a propósito por
  // remitente, nunca el comportamiento por defecto. El envío en sí (real o
  // simulado según GMAIL_ENVIO_REAL) lo decide services/envio.js, el mismo
  // punto único que usa la aprobación manual — ver services/gmail.js para el
  // porqué del interruptor de seguridad.
  const reglaAplicaCategoria = !!regla && (!regla.categorias || !regla.categorias.length || regla.categorias.includes(classification.categoria));
  const autoEnviar = !!(regla && regla.auto_enviar && reglaAplicaCategoria && textoBorrador);

  if (autoEnviar) {
    try {
      await enviarBorrador(message, { actor: "sistema", automatico: true, regla_aplicada: regla.nota || regla.id });
    } catch (err) {
      // Si el envío real falla (ej. token vencido, error de red), dejamos el
      // borrador pendiente de aprobación humana en vez de perder el correo o
      // fingir que se mandó — mejor que una persona lo vea y lo mande a mano.
      console.error(`Falló el auto-envío del mensaje ${message.id}, queda pendiente de aprobación:`, err.message);
      registrarAuditoria({
        tipo: "auto_envio_fallido",
        message_id: message.id,
        actor: "sistema",
        detalle: `Regla "${regla.remitente_email}" — error: ${err.message}`,
      });
    }
  }

  return saveMessage(message);
}

// Corrige a mano la categoría de un mensaje ya clasificado — pensado para
// cuando el LLM (o el fallback por reglas) se equivocó y una persona lo
// nota al revisar el borrador. Mantiene urgencia/datos_extraidos tal como
// salieron de la clasificación original (esos no dependen de la categoría),
// pero recalcula routing_sugerido y regenera el borrador desde cero con la
// categoría nueva — el texto viejo ya no tiene sentido si cambió de qué se
// trataba el mensaje.
//
// A propósito, el resultado SIEMPRE queda "pendiente" — nunca se auto-envía
// solo porque la categoría nueva tenga una regla de auto_enviar asociada a
// ese remitente. Es una corrección manual: la aprobación humana obligatoria
// no se salta por haber corregido algo a mano, se sigue pidiendo revisión
// antes de que salga.
async function reclasificarMensaje(message, nuevaCategoria) {
  const categorias = listCategorias();
  const categoriaInfo = categorias.find((c) => c.id === nuevaCategoria);
  if (!categoriaInfo) {
    throw new Error(`La categoría "${nuevaCategoria}" no existe — puede haber sido borrada desde Configuración.`);
  }

  const categoriaAnterior = message.classification ? message.classification.categoria : null;

  message.classification = { ...message.classification, categoria: nuevaCategoria };
  message.routing_sugerido = categoriaInfo.deriva_a;

  const generaBorrador = !!categoriaInfo.genera_borrador;
  const contextoComercial = construirContextoComercial(message, nuevaCategoria);
  const textoBorrador = generaBorrador ? await generarBorrador(message, message.classification, contextoComercial) : null;

  message.draft = textoBorrador
    ? { texto: textoBorrador, texto_editado: null, estado: "pendiente", automatico: false, regla_aplicada: null }
    : null;

  registrarAuditoria({
    tipo: "reclasificado_manualmente",
    message_id: message.id,
    actor: "humano",
    detalle: `De "${categoriaAnterior}" a "${nuevaCategoria}"`,
  });

  return saveMessage(message);
}

// Vuelve a generar el borrador de un mensaje SIN reclasificarlo — la
// categoría ya asignada (o corregida a mano) se respeta. Pensado para
// después de cargar o cambiar la base de conocimiento: sin esto, el usuario
// llena el perfil de su empresa, guarda, y no ve ningún efecto sobre los
// mensajes que ya estaban esperando, que es justo la demostración de que
// eso servía para algo.
//
// Solo toca borradores en estado "pendiente": uno ya enviado no se puede
// deshacer, y uno rechazado lo descartó una persona a propósito.
async function regenerarBorrador(message) {
  if (!message.classification) throw new Error("El mensaje todavía no está clasificado");
  if (message.draft && message.draft.estado !== "pendiente") {
    throw new Error("Solo se pueden regenerar borradores pendientes");
  }

  const categorias = listCategorias();
  const categoriaInfo = categorias.find((c) => c.id === message.classification.categoria);
  if (!categoriaInfo || !categoriaInfo.genera_borrador) return message;

  const contextoComercial = construirContextoComercial(message, message.classification.categoria);
  const texto = await generarBorrador(message, message.classification, contextoComercial);
  if (!texto) return message;

  message.draft = { texto, texto_editado: null, estado: "pendiente", automatico: false, regla_aplicada: null };
  registrarAuditoria({
    tipo: "borrador_regenerado",
    message_id: message.id,
    actor: "humano",
    detalle: "Regenerado con la información actual de la empresa",
  });
  return saveMessage(message);
}

module.exports = { procesarMensaje, reclasificarMensaje, regenerarBorrador };
