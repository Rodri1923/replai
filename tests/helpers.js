// Helper común para los tests. `node --test` corre cada archivo de test en
// su propio proceso (verificado a propósito antes de armar esto: dos
// archivos de test no comparten memoria ni módulos ya cargados) — por eso
// alcanza con que cada archivo de test llame a usarStoreTemporal() UNA VEZ,
// antes de requerir "../src/db" (o cualquier cosa que dependa de él, como
// pipeline.js o envio.js), para que ese archivo entero corra contra su
// propio store.json temporal y nunca toque src/data/store.json (los datos
// reales de desarrollo/demo).
//
// Antes de esto, probar cualquier cosa a mano significaba hacer
// cp store.json store.json.bak antes y cp de vuelta después — ver
// las notas internas del proyecto, sección de la sesión anterior. Este helper es lo que
// evita tener que seguir haciendo eso.

const fs = require("fs");
const os = require("os");
const path = require("path");

function usarStoreTemporal() {
  const tmpPath = path.join(
    os.tmpdir(),
    `replai-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`
  );
  process.env.REPLAI_DB_PATH = tmpPath;
  return tmpPath;
}

// Reemplaza temporalmente una función de un objeto/módulo (ej. un service
// completo, como gmailService o whatsappService) por un mock, y devuelve una
// función para restaurar el original — pensado para usar con t.after() en
// cada test, así el mock no se filtra a otros tests dentro del mismo
// archivo. Funciona porque require() de CommonJS cachea el módulo: todos los
// que lo importan comparten la misma referencia de objeto, así que mutar una
// propiedad acá se ve reflejado donde sea que se haya importado también.
function mockearMetodo(objeto, nombreMetodo, implementacionMock) {
  const original = objeto[nombreMetodo];
  objeto[nombreMetodo] = implementacionMock;
  return () => {
    objeto[nombreMetodo] = original;
  };
}

module.exports = { usarStoreTemporal, mockearMetodo };

// Cliente LLM falso para testear el agente sin red ni API key. Recibe una
// lista de respuestas guionadas (en el formato de la API de Anthropic) y las
// devuelve en orden; guarda cada llamada en .llamadas para poder inspeccionar
// qué le mandó el agente al modelo. Si se acaba el guion repite la última.
function clienteFalso(respuestas) {
  const llamadas = [];
  return {
    llamadas,
    messages: {
      async create(params) {
        // Copia profunda: el agente sigue mutando su array de mensajes.
        llamadas.push(JSON.parse(JSON.stringify(params)));
        return respuestas[Math.min(llamadas.length - 1, respuestas.length - 1)];
      },
    },
  };
}

let _toolId = 0;
function respuestaUsaHerramientas(...usos) {
  return {
    stop_reason: "tool_use",
    content: usos.map(([name, input]) => ({ type: "tool_use", id: `tu_${++_toolId}`, name, input })),
  };
}
function respuestaFinal(texto = "listo") {
  return { stop_reason: "end_turn", content: [{ type: "text", text: texto }] };
}

module.exports.clienteFalso = clienteFalso;
module.exports.respuestaUsaHerramientas = respuestaUsaHerramientas;
module.exports.respuestaFinal = respuestaFinal;
