// Servicio de generación de borradores.
//
// Mismo patrón que classifier.js: llama a un LLM real si hay
// ANTHROPIC_API_KEY configurada, y si no (o si la llamada falla), cae a una
// plantilla simple — solo para poder probar el flujo completo (clasificar →
// generar → aprobar) sin necesidad de una API key todavía, nunca pensado
// para producción.
//
// De dónde sale el contenido del borrador, en orden de importancia:
//
// 1. PERFIL DE LA EMPRESA (db.js → getEmpresa, editable en Configuración →
//    Tu empresa). Nombre, rubro, firma y sobre todo la BASE DE CONOCIMIENTO:
//    precios, horarios, plazos, políticas y respuestas habituales en texto
//    libre. Esto es lo que separa un borrador que contesta de verdad ("el
//    monoambiente está disponible, son 24.000 más gastos") de uno que solo
//    escribe cortesías ("te confirmamos a la brevedad"). Antes de que
//    existiera, el generador no tenía de dónde sacar un solo dato del
//    negocio; era la limitación más grande del producto.
//
// 2. CONTEXTO COMERCIAL del remitente (ver pipeline.js#construirContextoComercial),
//    con dos partes de alcance distinto:
//    - descuento_pct/ofertas: solo en una cotización.
//    - tono/firma/frases_habituales: el perfil por cliente, aplica a
//      cualquier categoría que genere borrador. Cargado desde Configuración →
//      Clientes, por remitente_email (que, desde que existe WhatsApp, también
//      puede ser un teléfono — funciona igual para los dos canales).
//
// Nada acá está atado a un rubro ni a un cliente en particular: si el perfil
// de empresa está vacío, el borrador sale genérico pero correcto.

const { getEmpresa } = require("../db");

const Anthropic = (() => {
  try { return require("@anthropic-ai/sdk"); } catch (e) { return null; }
})();

function describirContextoComercial(contextoComercial) {
  if (!contextoComercial) return "";
  const partes = [];
  if (contextoComercial.descuento_pct) {
    const antiguedad = contextoComercial.cliente_desde ? ` (cliente desde ${contextoComercial.cliente_desde})` : "";
    partes.push(`Este cliente tiene un descuento vigente del ${contextoComercial.descuento_pct}%${antiguedad}.`);
  }
  if (contextoComercial.ofertas && contextoComercial.ofertas.length) {
    const listado = contextoComercial.ofertas
      .map((o) => `${o.nombre} (${o.descuento_pct}% — ${o.descripcion})`)
      .join("; ");
    partes.push(`Ofertas activas que le pueden interesar: ${listado}.`);
  }
  return partes.join(" ");
}

// Describe el perfil de tono para que el LLM lo tenga en cuenta al redactar
// — separado de describirContextoComercial porque esto aplica siempre que
// hay un perfil cargado, no solo en cotizaciones. El tono del cliente pisa
// al tono por defecto de la empresa cuando está definido.
function describirPerfilTono(contextoComercial, empresa) {
  const partes = [];
  const tono = (contextoComercial && contextoComercial.tono) || (empresa && empresa.tono);
  if (tono === "formal") {
    partes.push("El tono tiene que ser FORMAL: de usted, sin tutear, más protocolar que lo habitual.");
  } else if (tono === "informal") {
    partes.push("El tono es informal y cercano (tuteo).");
  }
  if (contextoComercial && contextoComercial.frases_habituales) {
    partes.push(`Costumbres/frases habituales con este cliente, a tener en cuenta si vienen al caso (sin forzarlas): ${contextoComercial.frases_habituales}.`);
  }
  return partes.join(" ");
}

// La firma del cliente puntual gana sobre la de la empresa; si no hay
// ninguna de las dos, se devuelve null y el borrador no firma con nada
// inventado (mejor sin firma que con la de otra empresa).
function firmaParaCliente(contextoComercial, empresa) {
  if (contextoComercial && contextoComercial.firma) return contextoComercial.firma;
  if (empresa && empresa.firma) return empresa.firma;
  if (empresa && empresa.nombre) return empresa.nombre;
  return null;
}

// Describe quién es la empresa para el prompt. Sin perfil cargado devuelve
// una descripción neutra: el producto tiene que funcionar igual el primer
// día, antes de que nadie haya llenado Configuración.
function describirEmpresa(empresa) {
  if (!empresa || (!empresa.nombre && !empresa.rubro)) {
    return "una empresa que atiende consultas de sus clientes";
  }
  if (empresa.nombre && empresa.rubro) return `${empresa.nombre} (${empresa.rubro})`;
  return empresa.nombre || empresa.rubro;
}

function construirPrompt(message, classification, contextoComercial, empresa) {
  const { categoria, urgencia, datos_extraidos } = classification;
  const nombreCliente = message.remitente_nombre.split(" ")[0];
  const detalle = datos_extraidos.length
    ? datos_extraidos
        .map((d) => `${d.cantidad}${d.unidad !== "unidad" ? " " + d.unidad : ""} de ${d.producto}`)
        .join(", ")
    : "(no se mencionan productos o cantidades específicas)";
  const contexto = describirContextoComercial(contextoComercial);
  const perfilTono = describirPerfilTono(contextoComercial, empresa);
  const firma = firmaParaCliente(contextoComercial, empresa);
  const quienEs = describirEmpresa(empresa);
  const conocimiento = (empresa && empresa.base_conocimiento || "").trim();

  return `Sos quien redacta las respuestas a los mensajes que recibe ${quienEs}. Escribí un borrador de respuesta breve, cordial y directo, en español rioplatense, dirigido a ${nombreCliente}${firma ? ` y firmado como "${firma}"` : " y sin firma al pie"}.

Mensaje recibido:
Asunto: ${message.asunto}
Cuerpo: ${message.cuerpo}

Categoría: ${categoria}
Urgencia: ${urgencia}
Datos extraídos: ${detalle}
${conocimiento ? `
INFORMACIÓN DE LA EMPRESA — usala para contestar con datos concretos cuando el mensaje lo pida (precios, plazos, horarios, condiciones). Es la única fuente válida: si algo no está acá, NO lo inventes; decí que se confirma a la brevedad.
"""
${conocimiento}
"""
` : ""}${contexto ? `
Contexto comercial de este cliente (mencionalo si corresponde, sin inventar condiciones que no estén acá):
${contexto}
` : ""}${perfilTono ? `
Tono:
${perfilTono}
` : ""}
Respondé ÚNICAMENTE con el texto de la respuesta (sin asunto ni explicaciones adicionales), listo para que una persona lo revise antes de enviarlo.`;
}

async function generarBorradorConLLM(message, classification, contextoComercial, empresa) {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const respuesta = await client.messages.create({
    model: "claude-sonnet-5",
    max_tokens: 500,
    messages: [{ role: "user", content: construirPrompt(message, classification, contextoComercial, empresa) }],
  });
  const texto = respuesta.content.find((b) => b.type === "text")?.text?.trim();
  if (!texto) throw new Error("El LLM no devolvió texto de borrador");
  return texto;
}

// --- Plantilla: SOLO para poder correr el MVP sin API key todavía ---
//
// Antes había una plantilla distinta por categoría ("cotizacion", "reclamo",
// "seguimiento"), pero esas categorías son de una distribuidora: en un
// producto donde cada empresa define las suyas desde Configuración, escribir
// texto a medida de tres ids fijos no tiene sentido — a una inmobiliaria o a
// un taller no le sirve ninguna. Queda una sola plantilla neutra que usa lo
// que sí es universal: el saludo con el tono correcto, la firma configurada,
// y el contexto comercial si viene.
//
// El fallback por plantilla es mucho más limitado que el LLM: no puede usar
// la base de conocimiento para contestar de verdad (redactar a partir de
// texto libre requiere un modelo de lenguaje). Sirve para probar el flujo
// sin credenciales, no para trabajar.
function saludoYCierre(nombreCliente, contextoComercial, empresa) {
  const firma = firmaParaCliente(contextoComercial, empresa);
  const tono = (contextoComercial && contextoComercial.tono) || (empresa && empresa.tono);
  if (tono === "formal") {
    return { saludo: `Estimado/a ${nombreCliente}:`, cierre: firma ? `Saludos cordiales,\n${firma}` : "Saludos cordiales." };
  }
  return { saludo: `Hola ${nombreCliente}, buen día.`, cierre: firma ? `Saludos,\n${firma}` : "Saludos." };
}

function generarBorradorConReglas(message, classification, contextoComercial, empresa) {
  const nombreCliente = message.remitente_nombre.split(" ")[0];
  const { saludo, cierre } = saludoYCierre(nombreCliente, contextoComercial, empresa);

  let extra = "";
  if (contextoComercial?.descuento_pct) {
    const antiguedad = contextoComercial.cliente_desde ? ` desde ${contextoComercial.cliente_desde}` : "";
    extra += ` Como cliente${antiguedad}, tenés un descuento del ${contextoComercial.descuento_pct}% aplicado.`;
  }
  if (contextoComercial?.ofertas?.length) {
    const listado = contextoComercial.ofertas.map((o) => `${o.nombre} (${o.descuento_pct}%)`).join(", ");
    extra += ` Además tenés vigente: ${listado}.`;
  }

  return `${saludo}\n\nRecibimos tu mensaje y te respondemos a la brevedad.${extra}\n\n${cierre}`;
}

// El llamador (pipeline.js) es quien decide, según el flag "genera_borrador"
// de la categoría (editable desde Configuración → Categorías), si corresponde
// llamar a esta función — acá ya no se vuelve a filtrar por categoría.
async function generarBorrador(message, classification, contextoComercial = null) {
  const empresa = getEmpresa();

  if (Anthropic && process.env.ANTHROPIC_API_KEY) {
    try {
      return await generarBorradorConLLM(message, classification, contextoComercial, empresa);
    } catch (err) {
      console.error("Falló la llamada al LLM para generar el borrador, usando fallback por plantilla:", err.message);
      return generarBorradorConReglas(message, classification, contextoComercial, empresa);
    }
  }
  return generarBorradorConReglas(message, classification, contextoComercial, empresa);
}

// --- Ajustar un borrador ya generado ---
//
// QUÉ RESUELVE: la queja número uno de los usuarios de todos los productos
// de esta categoría es que el borrador "casi sirve" y termina siendo
// reescribirlo a mano. Pero el modelo está acá mismo: pedirle que lo acorte
// o lo formalice cuesta una llamada más y evita que la persona reescriba un
// párrafo entero. El texto de partida es el que la persona está viendo
// (editado si lo tocó), no el original, para que los ajustes se encadenen.
const AJUSTES = {
  corto: "Acortalo: dejá solo lo imprescindible, sin perder ningún dato concreto que ya tenga.",
  formal: "Pasalo a un registro más formal: de usted, sin tutear, más protocolar.",
  cercano: "Pasalo a un registro más cercano e informal, tuteando, sin volverlo descuidado.",
  rehacer: "Reescribilo de cero con otro enfoque, manteniendo la misma información.",
};

async function ajustarBorrador(textoActual, tipoAjuste, message, contextoComercial = null) {
  const instruccion = AJUSTES[tipoAjuste];
  if (!instruccion) throw new Error(`Ajuste desconocido: "${tipoAjuste}"`);

  if (!Anthropic || !process.env.ANTHROPIC_API_KEY) {
    throw new Error(
      "Ajustar un borrador necesita ANTHROPIC_API_KEY configurada: reescribir un texto conservando su contenido no se puede hacer con plantillas. Se consigue gratis en console.anthropic.com."
    );
  }

  const empresa = getEmpresa();
  const conocimiento = (empresa && empresa.base_conocimiento || "").trim();
  const firma = firmaParaCliente(contextoComercial, empresa);

  const prompt = `Este es un borrador de respuesta a un mensaje de un cliente:

"""
${textoActual}
"""

${instruccion}

Reglas:
- No inventes datos que no estén en el borrador actual${conocimiento ? " ni en la información de la empresa de más abajo" : ""}.
- ${firma ? `Mantené la firma "${firma}" al pie.` : "No agregues firma al pie."}
- Mantené el español rioplatense.
${conocimiento ? `
Información de la empresa (por si necesitás confirmar un dato que ya aparece en el borrador):
"""
${conocimiento}
"""
` : ""}
Respondé ÚNICAMENTE con el texto nuevo, sin explicaciones.`;

  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const respuesta = await client.messages.create({
    model: "claude-sonnet-5",
    max_tokens: 500,
    messages: [{ role: "user", content: prompt }],
  });
  const texto = respuesta.content.find((b) => b.type === "text")?.text?.trim();
  if (!texto) throw new Error("El modelo no devolvió texto");
  return texto;
}

module.exports = { generarBorrador, ajustarBorrador, AJUSTES };
