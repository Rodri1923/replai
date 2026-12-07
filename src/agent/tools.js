// Herramientas (tools) que el agente puede llamar.
//
// QUÉ ES TOOL CALLING: en vez de pedirle al modelo "devolveme un JSON", le
// describimos funciones (nombre + descripción + esquema de parámetros) y el
// modelo decide cuáles llamar y con qué argumentos. Nosotros ejecutamos la
// función de verdad y le devolvemos el resultado; el modelo sigue razonando
// con eso hasta que termina. Acá viven esas funciones y sus descripciones.
//
// GUARDRAILS (a propósito, por diseño):
// - Ninguna herramienta envía nada. No existe "enviar_mensaje": el agente
//   NO PUEDE mandar un correo aunque se lo pidan o lo alucine. El envío sigue
//   pasando solo por services/envio.js, con aprobación humana y el
//   interruptor GMAIL_ENVIO_REAL apagado por defecto.
// - Los borradores que se crean quedan siempre en estado "pendiente".
// - Las herramientas de lectura devuelven solo lo que hace falta (no se
//   vuelca la base entera al modelo).

const db = require("../db");

const MAX_HISTORIAL = 5;

// --- Definiciones en el formato de la API de Anthropic ---
const DEFINICIONES = {
  buscar_historial_cliente: {
    name: "buscar_historial_cliente",
    description:
      "Busca lo que ya sabemos de un cliente por su email o teléfono: su perfil (tono, descuento, antigüedad) y sus últimos mensajes con categoría y estado del borrador. Usala cuando el mensaje se refiera a algo previo ('lo de la semana pasada', 'sigo esperando') o para ajustar tono y descuento.",
    input_schema: {
      type: "object",
      properties: { remitente: { type: "string", description: "Email o teléfono del remitente" } },
      required: ["remitente"],
    },
  },
  listar_categorias: {
    name: "listar_categorias",
    description:
      "Lista las categorías vigentes de esta empresa (id, descripción, si genera borrador y a qué área se deriva). Son editables por el usuario, así que no asumas ids: consultalas.",
    input_schema: { type: "object", properties: {} },
  },
  consultar_info_empresa: {
    name: "consultar_info_empresa",
    description:
      "Devuelve el perfil de la empresa y su base de conocimiento (precios, horarios, plazos, políticas). Es la ÚNICA fuente válida para datos concretos en un borrador: si algo no está acá, no se inventa.",
    input_schema: { type: "object", properties: {} },
  },
  consultar_ofertas_y_descuento: {
    name: "consultar_ofertas_y_descuento",
    description:
      "Devuelve las ofertas activas y, si se pasa el remitente, el descuento negociado de ese cliente. Útil en cotizaciones.",
    input_schema: {
      type: "object",
      properties: { remitente: { type: "string", description: "Email o teléfono del cliente (opcional)" } },
    },
  },
  // Solo para el pipeline: el agente declara su veredicto de clasificación.
  registrar_clasificacion: {
    name: "registrar_clasificacion",
    description:
      "Registra la clasificación final del mensaje. Llamala exactamente una vez. 'categoria' tiene que ser un id que exista en listar_categorias.",
    input_schema: {
      type: "object",
      properties: {
        categoria: { type: "string" },
        urgencia: { type: "string", enum: ["alta", "normal"] },
        motivo: { type: "string", description: "Una frase corta para la persona que revisa" },
        datos_extraidos: {
          type: "array",
          items: {
            type: "object",
            properties: { cantidad: { type: "string" }, unidad: { type: "string" }, producto: { type: "string" } },
            required: ["cantidad", "producto"],
          },
        },
      },
      required: ["categoria", "urgencia", "motivo"],
    },
  },
  // Solo para el pipeline: el texto queda en el resultado; el pipeline lo
  // guarda como borrador "pendiente" (o lo descarta si una regla cambia la
  // categoría). No se envía nada.
  crear_borrador: {
    name: "crear_borrador",
    description:
      "Deja listo el borrador de respuesta (solo el texto, sin asunto). Queda pendiente de revisión humana: no se envía. Usala solo si la categoría genera borrador.",
    input_schema: {
      type: "object",
      properties: { texto: { type: "string" } },
      required: ["texto"],
    },
  },
  // Solo para MCP: guarda un borrador pendiente en un mensaje ya guardado.
  guardar_borrador: {
    name: "guardar_borrador",
    description:
      "Guarda un borrador PENDIENTE de aprobación humana en un mensaje existente. No envía nada. Falla si el mensaje ya tiene un borrador enviado o rechazado.",
    input_schema: {
      type: "object",
      properties: { message_id: { type: "string" }, texto: { type: "string" } },
      required: ["message_id", "texto"],
    },
  },
  obtener_mensaje: {
    name: "obtener_mensaje",
    description: "Devuelve un mensaje guardado (asunto, cuerpo, clasificación y estado del borrador) por su id.",
    input_schema: { type: "object", properties: { message_id: { type: "string" } }, required: ["message_id"] },
  },
  listar_mensajes_pendientes: {
    name: "listar_mensajes_pendientes",
    description: "Lista mensajes que todavía no tienen borrador pendiente ni enviado (id, remitente, asunto).",
    input_schema: { type: "object", properties: {} },
  },
};

// Qué herramientas ve cada modo.
const MODOS = {
  pipeline: [
    "buscar_historial_cliente",
    "listar_categorias",
    "consultar_info_empresa",
    "consultar_ofertas_y_descuento",
    "registrar_clasificacion",
    "crear_borrador",
  ],
  mcp: [
    "buscar_historial_cliente",
    "listar_categorias",
    "consultar_info_empresa",
    "consultar_ofertas_y_descuento",
    "obtener_mensaje",
    "listar_mensajes_pendientes",
    "guardar_borrador",
  ],
};

function definicionesPara(modo) {
  const nombres = MODOS[modo];
  if (!nombres) throw new Error(`Modo de herramientas desconocido: ${modo}`);
  return nombres.map((n) => DEFINICIONES[n]);
}

function normalizar(s) {
  return (s || "").toString().trim().toLowerCase();
}

// --- Implementaciones ---
const HANDLERS = {
  buscar_historial_cliente({ remitente }, ctx) {
    const clave = normalizar(remitente);
    if (!clave) throw new Error("Falta 'remitente'");
    const cliente = db.getClientePorEmail(clave);
    const previos = db
      .getAllMessages()
      .filter((m) => normalizar(m.remitente_email) === clave && (!ctx.message || m.id !== ctx.message.id))
      .slice(0, MAX_HISTORIAL)
      .map((m) => ({
        id: m.id,
        fecha: m.fecha,
        asunto: m.asunto,
        categoria: m.classification ? m.classification.categoria : null,
        borrador: m.draft ? m.draft.estado : null,
      }));
    return {
      cliente: cliente
        ? { nombre: cliente.nombre || null, tono: cliente.tono || null, descuento_pct: cliente.descuento_pct || 0, cliente_desde: cliente.cliente_desde || null, frases_habituales: cliente.frases_habituales || null }
        : null,
      mensajes_previos: previos,
    };
  },

  listar_categorias() {
    return db.listCategorias().map((c) => ({
      id: c.id,
      descripcion: c.descripcion,
      genera_borrador: !!c.genera_borrador,
      deriva_a: c.deriva_a || null,
    }));
  },

  consultar_info_empresa() {
    const e = db.getEmpresa() || {};
    return {
      nombre: e.nombre || null,
      rubro: e.rubro || null,
      firma: e.firma || null,
      tono: e.tono || null,
      base_conocimiento: (e.base_conocimiento || "").trim() || null,
    };
  },

  consultar_ofertas_y_descuento({ remitente } = {}) {
    const cliente = remitente ? db.getClientePorEmail(normalizar(remitente)) : null;
    return {
      descuento_pct: cliente ? cliente.descuento_pct || 0 : null,
      ofertas: db
        .listOfertas()
        .filter((o) => o.activa)
        .map((o) => ({ nombre: o.nombre, descuento_pct: o.descuento_pct, descripcion: o.descripcion })),
    };
  },

  registrar_clasificacion(input, ctx) {
    if (!ctx.resultado) throw new Error("registrar_clasificacion solo funciona dentro del pipeline");
    const existe = db.getCategoria(input.categoria);
    if (!existe) {
      // Se le devuelve el error al modelo para que se corrija solo.
      throw new Error(`La categoría "${input.categoria}" no existe. Usá un id de listar_categorias.`);
    }
    if (!["alta", "normal"].includes(input.urgencia)) throw new Error('urgencia debe ser "alta" o "normal"');
    ctx.resultado.classification = {
      categoria: input.categoria,
      urgencia: input.urgencia,
      motivo: String(input.motivo || "").slice(0, 300),
      datos_extraidos: Array.isArray(input.datos_extraidos)
        ? input.datos_extraidos.map((d) => ({ cantidad: String(d.cantidad), unidad: d.unidad || "unidad", producto: String(d.producto) }))
        : [],
    };
    return { ok: true, genera_borrador: !!existe.genera_borrador };
  },

  crear_borrador({ texto }, ctx) {
    if (!ctx.resultado) throw new Error("crear_borrador solo funciona dentro del pipeline");
    const limpio = (texto || "").trim();
    if (!limpio) throw new Error("El borrador está vacío");
    ctx.resultado.borrador = limpio;
    return { ok: true, estado: "pendiente", nota: "Queda pendiente de aprobación humana. No se envía." };
  },

  obtener_mensaje({ message_id }) {
    const m = db.getMessageById(message_id);
    if (!m) throw new Error(`No existe el mensaje ${message_id}`);
    return {
      id: m.id,
      canal: m.canal || "email",
      remitente: m.remitente_email,
      nombre: m.remitente_nombre,
      asunto: m.asunto,
      cuerpo: m.cuerpo,
      categoria: m.classification ? m.classification.categoria : null,
      borrador: m.draft ? { estado: m.draft.estado, texto: m.draft.texto_editado || m.draft.texto } : null,
    };
  },

  listar_mensajes_pendientes() {
    return db
      .getAllMessages()
      .filter((m) => !m.draft)
      .slice(0, 20)
      .map((m) => ({ id: m.id, remitente: m.remitente_email, asunto: m.asunto }));
  },

  guardar_borrador({ message_id, texto }, ctx) {
    const m = db.getMessageById(message_id);
    if (!m) throw new Error(`No existe el mensaje ${message_id}`);
    if (m.draft && m.draft.estado !== "pendiente") {
      throw new Error(`El mensaje ya tiene un borrador ${m.draft.estado}: no se puede pisar.`);
    }
    const limpio = (texto || "").trim();
    if (!limpio) throw new Error("El borrador está vacío");
    m.draft = { texto: limpio, texto_editado: null, estado: "pendiente", automatico: false, regla_aplicada: null };
    db.saveMessage(m);
    db.registrarAuditoria({
      tipo: "borrador_generado",
      message_id,
      actor: (ctx && ctx.actor) || "agente-mcp",
      detalle: "Borrador creado por un cliente MCP (pendiente de aprobación humana)",
    });
    return { ok: true, estado: "pendiente", nota: "Falta que una persona lo apruebe en el panel. No se envía." };
  },
};

// Ejecuta una herramienta por nombre. Devuelve siempre {ok, resultado|error}
// en vez de tirar: el agente le pasa el error al modelo como tool_result con
// is_error, y el modelo se puede corregir.
function ejecutarHerramienta(nombre, input, ctx = {}, modo = "pipeline") {
  if (!MODOS[modo] || !MODOS[modo].includes(nombre)) {
    return { ok: false, error: `Herramienta desconocida o no permitida: ${nombre}` };
  }
  try {
    return { ok: true, resultado: HANDLERS[nombre](input || {}, ctx) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

module.exports = { definicionesPara, ejecutarHerramienta, DEFINICIONES, MODOS };
