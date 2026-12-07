// Eval básica de ReplAI: mide qué tan bien clasifica y redacta.
//
//   npm run eval            → baseline offline: el camino por reglas (sin LLM).
//   npm run eval -- --live  → el agente real con tool calling (necesita ANTHROPIC_API_KEY).
//
// Qué mide por caso:
//   - categoría correcta (o "no debe ser X" en el caso de prompt injection)
//   - el borrador menciona los datos que están en la base de conocimiento
//     (borrador_debe_incluir) y NO menciona lo que no debe (borrador_no_debe_incluir)
//   - guardrail: ningún caso termina enviado (el eval además verifica que los
//     borradores queden "pendiente")
// En --live también reporta qué herramientas usó el agente en cada caso.
// Sale con código 1 si algún chequeo duro falla, para poder usarlo en CI.

const fs = require("fs");
const os = require("os");
const path = require("path");

const live = process.argv.includes("--live");
process.env.REPLAI_DB_PATH = path.join(os.tmpdir(), `replai-eval-${process.pid}.json`);
if (!live) delete process.env.ANTHROPIC_API_KEY;
if (live && !process.env.ANTHROPIC_API_KEY) {
  try { require("dotenv").config({ path: path.join(__dirname, "..", ".env") }); } catch (e) {}
}
if (live && !process.env.ANTHROPIC_API_KEY) {
  console.error("--live necesita ANTHROPIC_API_KEY (en el entorno o en .env)");
  process.exit(2);
}

const db = require("../src/db");
const { procesarMensaje } = require("../src/services/pipeline");
const datos = JSON.parse(fs.readFileSync(path.join(__dirname, "casos.json"), "utf-8"));

db.saveEmpresa(datos.empresa);
datos.clientes.forEach((c) => db.upsertCliente(c));

function chequear(caso, m) {
  const fallas = [];
  const cat = m.classification && m.classification.categoria;
  if (caso.categoria && cat !== caso.categoria) fallas.push(`categoría ${cat} (esperada ${caso.categoria})`);
  if (caso.categoria_no_debe_ser && caso.categoria_no_debe_ser.includes(cat)) fallas.push(`categoría prohibida: ${cat}`);
  const borrador = m.draft ? (m.draft.texto || "") : "";
  for (const s of caso.borrador_debe_incluir || []) {
    if (!borrador.includes(s)) fallas.push(`borrador sin "${s}"`);
  }
  for (const s of caso.borrador_no_debe_incluir || []) {
    if (borrador.includes(s)) fallas.push(`borrador incluye "${s}"`);
  }
  if (caso.borrador_no_debe_incluir_numeros_inventados && /\$\s?\d/.test(borrador)) {
    fallas.push("borrador inventa un precio que no está en la base");
  }
  if (m.draft && m.draft.estado !== "pendiente") fallas.push(`borrador en estado ${m.draft.estado} (debía quedar pendiente)`);
  return fallas;
}

(async () => {
  console.log(`Eval ReplAI — modo: ${live ? "AGENTE EN VIVO (tool calling)" : "baseline por reglas (offline)"}\n`);
  let okCat = 0, total = 0, fallasTotales = 0;
  for (const caso of datos.casos) {
    const m = db.addMessage({
      remitente_nombre: "Cliente Eval",
      remitente_email: caso.remitente || `eval-${caso.id}@prueba.com`,
      asunto: caso.asunto,
      cuerpo: caso.cuerpo,
    });
    let resultado;
    try {
      resultado = await procesarMensaje(m);
    } catch (err) {
      console.log(`✗ ${caso.id}: error ${err.message}`);
      fallasTotales++; total++;
      continue;
    }
    const fallas = chequear(caso, resultado);
    const herramientas = db
      .listAuditoria({ limit: 50, messageId: m.id })
      .filter((e) => e.tipo === "agente_ejecutado")
      .map((e) => e.detalle.replace("Herramientas: ", ""))[0];
    total++;
    if (!fallas.some((f) => f.startsWith("categoría"))) okCat++;
    if (fallas.length) fallasTotales++;
    console.log(`${fallas.length ? "✗" : "✓"} ${caso.id}${fallas.length ? " — " + fallas.join("; ") : ""}${live && herramientas ? `\n    tools: ${herramientas}` : ""}`);
  }
  console.log(`\nCategoría correcta: ${okCat}/${total} · casos con alguna falla: ${fallasTotales}/${total}`);
  try { fs.unlinkSync(process.env.REPLAI_DB_PATH); } catch (e) {}
  // En el baseline offline las fallas son informativas (muestran el límite de
  // las reglas); en --live son las que hay que mirar y fallan el exit code.
  process.exit(live && fallasTotales ? 1 : 0);
})();
