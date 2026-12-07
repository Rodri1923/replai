// Servicio de clasificación + extracción.
//
// LIMITACIÓN QUE ESTO RESUELVE: un set fijo de categorías por palabra clave
// nunca va a cubrir "cualquier cosa que le pida el usuario" ni va a detectar
// basura/spam de forma confiable — eso requiere un modelo de lenguaje real,
// no más reglas. Este archivo ahora:
//   1) permite definir las categorías por CLIENTE (no hardcodeadas en el código),
//   2) incluye una categoría "descartar" para spam/newsletters/phishing,
//   3) llama a un LLM real si hay ANTHROPIC_API_KEY configurada,
//   4) si no hay API key (por ejemplo, corriendo el MVP local sin credenciales),
//      cae a una simulación por reglas — solo para poder probar el flujo sin
//      configurar nada todavía, NUNCA pensado para producción.

const Anthropic = (() => {
  try { return require("@anthropic-ai/sdk"); } catch (e) { return null; }
})();

// Categorías por defecto de la firma de classifyAndExtract. En la práctica
// nunca se usan: pipeline.js siempre pasa las que están guardadas en la base
// (db.js → listCategorias, editables desde Configuración → Categorías).
// Quedan como un default razonable y neutro para quien llame a esta función
// suelta, sin atarlas a ningún rubro.
const CATEGORIAS_POR_DEFECTO = [
  { id: "cotizacion", descripcion: "Pide información, precio, disponibilidad o un presupuesto" },
  { id: "reclamo", descripcion: "Algo salió mal con un producto o servicio ya entregado" },
  { id: "seguimiento", descripcion: "Pregunta por el estado o la fecha de algo ya en curso" },
  { id: "administrativo", descripcion: "Facturas, trámites, contaduría — no necesita respuesta comercial" },
  { id: "descartar", descripcion: "Spam, phishing, newsletters, publicidad no solicitada, cadenas — no requiere acción ni respuesta" },
  { id: "otro", descripcion: "No encaja claramente en ninguna categoría anterior — requiere que una persona lo revise a mano" },
];

// El perfil de la empresa (nombre y rubro) se le pasa al clasificador porque
// mejora bastante la precisión: el mismo mensaje puede ser una consulta de
// precio en una empresa y un reclamo en otra, según a qué se dedique. Si no
// hay perfil cargado, se clasifica igual sin ese contexto.
function construirPrompt(message, categorias, empresa) {
  const listaCategorias = categorias.map((c) => `- ${c.id}: ${c.descripcion}`).join("\n");
  const quienEs =
    empresa && (empresa.nombre || empresa.rubro)
      ? `los mensajes que recibe ${empresa.nombre || "una empresa"}${empresa.rubro ? `, que se dedica a: ${empresa.rubro}` : ""}`
      : "los mensajes que recibe una empresa de sus clientes";

  return `Sos un clasificador de ${quienEs}. Categorías disponibles:
${listaCategorias}

Mensaje a clasificar:
Asunto: ${message.asunto}
Cuerpo: ${message.cuerpo}

Respondé ÚNICAMENTE con un JSON válido, sin texto adicional, con esta forma exacta:
{"categoria": "<id de categoría>", "urgencia": "alta|normal", "motivo": "...", "datos_extraidos": [{"cantidad": "...", "unidad": "...", "producto": "..."}]}
"motivo" es UNA frase corta explicando por qué elegiste esa categoría, dirigida a la persona que va a revisar el mensaje (ej. "pide precio de un trabajo puntual"). Sirve para que, cuando te equivoques, sepa si el problema fue el mensaje o la descripción de su categoría.
"datos_extraidos" es para cantidades y productos/servicios concretos que el mensaje mencione; si no hay ninguno, debe ser un array vacío.`;
}

async function clasificarConLLM(message, categorias, empresa) {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const respuesta = await client.messages.create({
    model: "claude-sonnet-5",
    max_tokens: 300,
    messages: [{ role: "user", content: construirPrompt(message, categorias, empresa) }],
  });
  const texto = respuesta.content.find((b) => b.type === "text")?.text || "{}";
  return JSON.parse(texto);
}

// --- Simulación por reglas: SOLO para poder correr el MVP sin API key todavía ---
//
// Las palabras clave apuntan a los ids de las categorías de arranque. Desde
// que cada empresa define las suyas (Configuración → Categorías), una regla
// puede apuntar a una categoría que en esta instalación no existe — antes
// eso devolvía un id fantasma, pipeline.js no lo encontraba y el mensaje
// quedaba sin borrador sin explicación. Ahora toda categoría devuelta se
// valida contra la lista real antes de salir de acá (ver elegirCategoria).
const REGLAS_SIMULADAS = [
  { categoria: "descartar", palabras: ["gane", "premio", "haga click", "oferta exclusiva", "cadena de mensajes", "reenviar a todos", "unsubscribe", "no responder a este correo"] },
  { categoria: "cotizacion", palabras: ["precio", "cotiza", "necesito", "disponibilidad", "presupuesto", "lista de precios", "cuánto sale", "cuanto sale"] },
  { categoria: "consulta", palabras: ["precio", "cotiza", "presupuesto", "disponibilidad", "consulta", "información", "informacion"] },
  { categoria: "reclamo", palabras: ["reclamo", "faltante", "rompi", "rota", "mal estado", "no funciona", "error en el pedido", "queja"] },
  { categoria: "seguimiento", palabras: ["seguimiento", "confirmar", "cuando", "cómo va", "como va", "entrega", "estado de"] },
];

// Devuelve el primer id que exista de verdad entre los candidatos. El último
// recurso es "otro" (o, si tampoco existe, la primera categoría que no
// genere borrador, y si no hay ninguna, la primera de la lista) — nunca un
// id inventado, para que pipeline.js siempre encuentre la categoría.
function elegirCategoria(candidatos, categorias) {
  const existentes = new Set(categorias.map((c) => c.id));
  const valido = candidatos.find((id) => existentes.has(id));
  if (valido) return valido;
  if (existentes.has("otro")) return "otro";
  const sinBorrador = categorias.find((c) => !c.genera_borrador);
  return (sinBorrador || categorias[0] || { id: "otro" }).id;
}

function clasificarConReglas(message, categorias) {
  const texto = `${message.asunto} ${message.cuerpo}`.toLowerCase();
  const candidatos = [];
  for (const regla of REGLAS_SIMULADAS) {
    if (regla.palabras.some((p) => texto.includes(p))) candidatos.push(regla.categoria);
  }
  candidatos.push("administrativo");

  const urgencia = ["hoy", "urgente", "ya", "cuanto antes"].some((p) => texto.includes(p)) ? "alta" : "normal";
  const datos_extraidos = [];
  const patron = /(\d+)\s?(kg|unidades|cajas|bolsas|metros|horas)?\s+de\s+([^,.\n]+?)(?=\s+y\s+\d|\s+para\s|\s*[,.]|$)/gi;
  let m;
  while ((m = patron.exec(message.cuerpo)) !== null) {
    datos_extraidos.push({ cantidad: m[1], unidad: m[2] || "unidad", producto: m[3].trim() });
  }
  const elegida = elegirCategoria(candidatos, categorias);
  return {
    categoria: elegida,
    urgencia,
    // El fallback dice la verdad sobre cómo decidió: por palabra clave. Que
    // el panel lo muestre tal cual deja claro, sin que nadie tenga que
    // preguntar, por qué las clasificaciones son pobres sin API key.
    motivo: "Clasificado por palabra clave (sin IA configurada)",
    datos_extraidos,
  };
}

async function classifyAndExtract(message, categorias = CATEGORIAS_POR_DEFECTO, empresa = null) {
  if (Anthropic && process.env.ANTHROPIC_API_KEY) {
    try {
      const resultado = await clasificarConLLM(message, categorias, empresa);
      // Aun con LLM: si devolvió una categoría que no está en la lista (pasa
      // si alucina un id o si alguien borró la categoría entre el prompt y
      // la respuesta), la corregimos acá en vez de dejar pasar un id que
      // nadie más abajo va a poder resolver.
      resultado.categoria = elegirCategoria([resultado.categoria], categorias);
      return resultado;
    } catch (err) {
      console.error("Falló la llamada al LLM, usando fallback por reglas:", err.message);
      return clasificarConReglas(message, categorias);
    }
  }
  return clasificarConReglas(message, categorias);
}

module.exports = { classifyAndExtract, CATEGORIAS_POR_DEFECTO };
