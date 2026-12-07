// Descubrimiento automático de categorías.
//
// QUÉ RESUELVE: hasta acá, para que ReplAI sirviera había que sentarse a
// escribir a mano las categorías del negocio ("¿qué tipos de mensaje
// recibís?"), que es exactamente el trabajo de configuración que en los
// productos de la competencia queda sin hacer — y por eso terminan
// clasificando con categorías de fábrica que no le sirven a nadie. Acá se
// da vuelta el problema: en vez de pedirle al usuario que describa lo que
// recibe, el sistema lee lo que ya recibió y propone las categorías.
//
// Es la única función del producto que NO tiene fallback por reglas, y no
// por falta de ganas: las palabras clave resuelven el problema inverso
// (necesitan que ya sepas qué buscar para poder escribirlas). Deducir
// patrones de un montón de mensajes que nadie leyó antes requiere
// comprensión de lenguaje. Sin ANTHROPIC_API_KEY esto devuelve un error
// explicando eso, en vez de fingir un resultado pobre.
//
// La propuesta NO se guarda sola: se devuelve para que una persona la revise,
// edite y confirme desde el panel. Misma disciplina que con los borradores.

const { listCategorias } = require("../db");

const Anthropic = (() => {
  try { return require("@anthropic-ai/sdk"); } catch (e) { return null; }
})();

// Cuántos mensajes se mandan como muestra y cuánto de cada uno. Mandar el
// cuerpo entero de cientos de correos gasta tokens sin mejorar el resultado:
// para reconocer de qué se trata un mensaje alcanza con el asunto y el
// arranque del cuerpo, que es donde la gente dice a qué viene.
const MAX_MENSAJES = 300;
const MAX_CARACTERES_POR_MENSAJE = 600;

function resumirMensaje(m, i) {
  const cuerpo = (m.cuerpo || "").replace(/\s+/g, " ").trim().slice(0, MAX_CARACTERES_POR_MENSAJE);
  const asunto = (m.asunto || "(sin asunto)").replace(/\s+/g, " ").trim();
  return `[${i + 1}] Asunto: ${asunto}\n    Cuerpo: ${cuerpo}`;
}

function construirPrompt(mensajes, empresa, categoriasActuales) {
  const muestra = mensajes.map(resumirMensaje).join("\n\n");
  const quienEs =
    empresa && (empresa.nombre || empresa.rubro)
      ? `${empresa.nombre || "una empresa"}${empresa.rubro ? `, que se dedica a: ${empresa.rubro}` : ""}`
      : "una empresa (no se indicó a qué se dedica; deducilo de los mensajes)";

  const actuales = categoriasActuales.length
    ? `\nCategorías que la empresa tiene configuradas hoy (podés proponer reemplazarlas, conservar las que sirvan o agregar nuevas — usá el mismo id si una propuesta equivale a una existente):\n${categoriasActuales
        .map((c) => `- ${c.id}: ${c.descripcion}`)
        .join("\n")}\n`
    : "";

  return `Analizá esta muestra real de mensajes que recibe ${quienEs} y deducí en qué tipos se agrupan, para configurar un sistema que los clasifique automáticamente.
${actuales}
MUESTRA (${mensajes.length} mensajes):

${muestra}

Reglas para la propuesta:
- Entre 4 y 8 categorías. Que cubran lo que hay en la muestra, sin inventar tipos que no aparecen.
- Los ids en minúscula, sin espacios ni acentos (ej. "pedido_presupuesto").
- Incluí SIEMPRE una categoría "descartar" para spam, newsletters y publicidad, y una "otro" para lo que no encaje con confianza. Ninguna de las dos genera borrador.
- "genera_borrador": true solo si ese tipo de mensaje amerita una respuesta escrita al remitente.
- "deriva_a": el área interna que debería ocuparse (ej. "Ventas", "Administración", "Taller"), o null si no aplica.
- "porcentaje": qué proporción aproximada de la muestra cae en esa categoría (números enteros que sumen cerca de 100).
- "ejemplo": el asunto de un mensaje real de la muestra que caiga ahí, copiado textual.

Respondé ÚNICAMENTE con un JSON válido, sin texto adicional ni bloque de código, con esta forma exacta:
{"categorias": [{"id": "...", "descripcion": "...", "genera_borrador": true, "deriva_a": "...", "porcentaje": 0, "ejemplo": "..."}], "observaciones": "una o dos frases sobre lo que llamó la atención de la muestra"}`;
}

// Tolera que el modelo devuelva el JSON envuelto en un bloque de código,
// que es el desvío más común cuando se le pide JSON puro.
function parsearRespuesta(texto) {
  const limpio = texto.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return JSON.parse(limpio);
}

function validarPropuesta(propuesta) {
  if (!propuesta || !Array.isArray(propuesta.categorias) || !propuesta.categorias.length) {
    throw new Error("El modelo no devolvió ninguna categoría — probá de nuevo o con más mensajes.");
  }
  const vistos = new Set();
  propuesta.categorias = propuesta.categorias
    .filter((c) => c && typeof c.id === "string" && c.id.trim())
    .map((c) => ({
      id: c.id.trim().toLowerCase().replace(/\s+/g, "_"),
      descripcion: (c.descripcion || "").trim(),
      genera_borrador: !!c.genera_borrador,
      deriva_a: c.deriva_a || null,
      porcentaje: Number(c.porcentaje) || 0,
      ejemplo: (c.ejemplo || "").trim(),
    }))
    .filter((c) => {
      if (vistos.has(c.id)) return false;
      vistos.add(c.id);
      return true;
    });
  return propuesta;
}

// mensajes: array de objetos con {asunto, cuerpo} (los de la base sirven tal
// cual). empresa: el perfil, para darle contexto al análisis.
async function proponerCategorias(mensajes, empresa) {
  if (!Anthropic || !process.env.ANTHROPIC_API_KEY) {
    throw new Error(
      "Esta función necesita ANTHROPIC_API_KEY configurada en el .env: deducir categorías a partir de mensajes que nadie leyó antes requiere un modelo de lenguaje, no hay forma de aproximarlo con reglas. Se consigue gratis en console.anthropic.com."
    );
  }
  if (!mensajes || !mensajes.length) {
    throw new Error("No hay mensajes para analizar. Importá o sincronizá algunos primero.");
  }

  const muestra = mensajes.slice(0, MAX_MENSAJES);
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const respuesta = await client.messages.create({
    model: "claude-sonnet-5",
    max_tokens: 2000,
    messages: [{ role: "user", content: construirPrompt(muestra, empresa, listCategorias()) }],
  });

  const texto = respuesta.content.find((b) => b.type === "text")?.text;
  if (!texto) throw new Error("El modelo no devolvió ninguna respuesta.");

  let propuesta;
  try {
    propuesta = parsearRespuesta(texto);
  } catch (err) {
    throw new Error(`No se pudo leer la respuesta del modelo como JSON: ${err.message}`);
  }

  const validada = validarPropuesta(propuesta);
  validada.analizados = muestra.length;
  validada.total_disponibles = mensajes.length;
  return validada;
}

module.exports = { proponerCategorias, MAX_MENSAJES };
