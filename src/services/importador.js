// Importación de mensajes desde un archivo, sin pasar por Gmail.
//
// QUÉ RESUELVE: para evaluar si ReplAI le sirve, una empresa necesita verlo
// clasificando SUS mensajes, no seis de ejemplo. Pero conectar la casilla por
// OAuth antes de haber decidido nada es mucho pedir — y para probar el
// descubrimiento de categorías ni siquiera hace falta una casilla viva:
// alcanza con correo histórico. Esto permite arrancar con un archivo
// exportado y decidir después.
//
// Formatos que acepta:
//
// 1. .mbox — lo que devuelve Google Takeout al exportar Gmail. Es el camino
//    normal para traer correo real de una casilla propia.
// 2. Texto plano con mensajes separados por una línea de tres guiones o más,
//    para pegar unos pocos a mano sin exportar nada.
//
// El parser de mbox es deliberadamente pragmático: extrae remitente, asunto,
// fecha y el primer texto legible del cuerpo, que es todo lo que necesitan
// el clasificador y el descubridor. No pretende ser un cliente de correo
// completo (no reconstruye adjuntos ni multipart anidado).

const MAX_MENSAJES_POR_IMPORTACION = 500;

// ---------- decodificadores ----------

// Los headers con acentos vienen codificados como =?UTF-8?B?...?= (base64) o
// =?UTF-8?Q?...?= (quoted-printable). Sin esto, los asuntos en español
// llegan ilegibles y arruinan tanto la clasificación como la propuesta de
// categorías.
function decodificarPalabrasCodificadas(texto) {
  return (texto || "").replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, charset, tipo, contenido) => {
    try {
      if (tipo.toUpperCase() === "B") {
        return Buffer.from(contenido, "base64").toString("utf-8");
      }
      const qp = contenido.replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
      return Buffer.from(qp, "binary").toString("utf-8");
    } catch {
      return contenido;
    }
  });
}

function decodificarCuerpo(cuerpo, encoding) {
  const enc = (encoding || "").toLowerCase();
  try {
    if (enc === "base64") {
      return Buffer.from(cuerpo.replace(/\s+/g, ""), "base64").toString("utf-8");
    }
    if (enc === "quoted-printable") {
      return Buffer.from(
        cuerpo
          .replace(/=\r?\n/g, "")
          .replace(/=([0-9A-Fa-f]{2})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16))),
        "binary"
      ).toString("utf-8");
    }
  } catch {
    // Si falla el decodificado, devolvemos el crudo: preferimos texto feo a
    // perder el mensaje entero.
  }
  return cuerpo;
}

// ---------- limpieza del cuerpo ----------

// Saca del cuerpo lo que ensucia el análisis sin aportar: la cita del correo
// anterior (todo lo que arranca con ">") y las firmas automáticas largas.
// El clasificador y el descubridor trabajan mucho mejor con el texto que la
// persona realmente escribió.
function limpiarCuerpo(texto) {
  const lineas = (texto || "").split(/\r?\n/);
  const utiles = [];
  for (const linea of lineas) {
    if (/^\s*>/.test(linea)) continue;
    if (/^\s*-{2,}\s*$/.test(linea)) break; // separador de firma estándar
    if (/^\s*(El .* escribió:|On .* wrote:)\s*$/.test(linea)) break;
    utiles.push(linea);
  }
  return utiles.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function quitarHtml(texto) {
  if (!/<\w+[^>]*>/.test(texto)) return texto;
  return texto
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ---------- parseo ----------

function parsearFrom(headerFrom) {
  const valor = decodificarPalabrasCodificadas(headerFrom || "").trim();
  const match = /^(.*?)\s*<([^>]+)>$/.exec(valor);
  if (match) {
    const nombre = match[1].replace(/^["']|["']$/g, "").trim();
    const email = match[2].trim();
    return { nombre: nombre || email, email };
  }
  return { nombre: valor, email: valor };
}

// Separa headers de cuerpo y desdobla los headers partidos en varias líneas
// (RFC 822: una línea que empieza con espacio continúa la anterior).
function separarHeadersYCuerpo(crudo) {
  const corte = crudo.search(/\r?\n\r?\n/);
  const zonaHeaders = corte === -1 ? crudo : crudo.slice(0, corte);
  const cuerpo = corte === -1 ? "" : crudo.slice(corte).replace(/^\r?\n\r?\n/, "");

  const headers = {};
  const lineas = zonaHeaders.split(/\r?\n/);
  let actual = null;
  for (const linea of lineas) {
    if (/^\s/.test(linea) && actual) {
      headers[actual] += " " + linea.trim();
      continue;
    }
    const m = /^([A-Za-z-]+):\s*(.*)$/.exec(linea);
    if (m) {
      actual = m[1].toLowerCase();
      headers[actual] = m[2];
    }
  }
  return { headers, cuerpo };
}

// De un cuerpo multipart saca la primera parte de texto legible, prefiriendo
// text/plain sobre text/html (misma lógica que gmail.js con la API real).
function extraerTextoDeCuerpo(cuerpo, headers) {
  const contentType = headers["content-type"] || "";
  const boundaryMatch = /boundary="?([^";\s]+)"?/i.exec(contentType);

  if (!boundaryMatch) {
    const texto = decodificarCuerpo(cuerpo, headers["content-transfer-encoding"]);
    return /html/i.test(contentType) ? quitarHtml(texto) : texto;
  }

  const partes = cuerpo.split(new RegExp(`--${boundaryMatch[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:--)?\\s*\\n`));
  let respaldoHtml = null;

  for (const parte of partes) {
    if (!parte.trim()) continue;
    const { headers: hp, cuerpo: cp } = separarHeadersYCuerpo(parte);
    const tipo = hp["content-type"] || "";
    if (/multipart\//i.test(tipo)) {
      const anidado = extraerTextoDeCuerpo(cp, hp);
      if (anidado) return anidado;
      continue;
    }
    const texto = decodificarCuerpo(cp, hp["content-transfer-encoding"]);
    if (/text\/plain/i.test(tipo)) return texto;
    if (/text\/html/i.test(tipo) && !respaldoHtml) respaldoHtml = quitarHtml(texto);
  }
  return respaldoHtml || "";
}

function parsearMensajeCrudo(crudo) {
  const { headers, cuerpo } = separarHeadersYCuerpo(crudo);
  if (!headers.from && !headers.subject) return null;

  const { nombre, email } = parsearFrom(headers.from);
  const texto = limpiarCuerpo(extraerTextoDeCuerpo(cuerpo, headers));
  const fecha = headers.date ? new Date(headers.date) : null;

  return {
    remitente_nombre: nombre || email || "(desconocido)",
    remitente_email: email || "(sin dirección)",
    asunto: decodificarPalabrasCodificadas(headers.subject || "").trim() || "(sin asunto)",
    cuerpo: texto || "(mensaje sin texto legible)",
    fecha: fecha && !isNaN(fecha) ? fecha.toISOString() : null,
  };
}

// Un archivo mbox es una concatenación de mensajes, cada uno precedido por
// una línea "From remitente fecha" (sin dos puntos, distinta del header
// "From:"). Ese es el separador.
function parsearMbox(contenido) {
  const bloques = contenido.split(/^From \S+.*$/m).filter((b) => b.trim());
  return bloques.map((b) => parsearMensajeCrudo(b.replace(/^\r?\n/, ""))).filter(Boolean);
}

// Formato simple para pegar unos pocos mensajes a mano, separados por una
// línea de tres guiones o más. Cada bloque puede traer headers estilo correo
// (De:/Asunto:) o ser texto suelto, en cuyo caso se usa la primera línea
// como asunto.
function parsearTextoPlano(contenido) {
  return contenido
    .split(/^\s*-{3,}\s*$/m)
    .map((bloque) => bloque.trim())
    .filter(Boolean)
    .map((bloque) => {
      const conHeaders = /^(de|from|remitente)\s*:/im.test(bloque);
      if (conHeaders) {
        const normalizado = bloque
          .replace(/^de\s*:/im, "From:")
          .replace(/^remitente\s*:/im, "From:")
          .replace(/^asunto\s*:/im, "Subject:")
          .replace(/^fecha\s*:/im, "Date:");
        const parseado = parsearMensajeCrudo(normalizado);
        if (parseado) return parseado;
      }
      const lineas = bloque.split(/\r?\n/);
      const asunto = lineas[0].slice(0, 120);
      return {
        remitente_nombre: "(importado a mano)",
        remitente_email: "(sin dirección)",
        asunto: asunto || "(sin asunto)",
        cuerpo: limpiarCuerpo(lineas.slice(1).join("\n")) || bloque,
        fecha: null,
      };
    });
}

function pareceMbox(contenido) {
  return /^From \S+.*$/m.test(contenido) || /^(Message-ID|Subject|From):/im.test(contenido.slice(0, 2000));
}

// Devuelve mensajes en el formato interno, SIN guardarlos: quien llama
// decide si los persiste y si los pasa por el pipeline.
function parsearArchivo(contenido, { formato = "auto" } = {}) {
  if (!contenido || !contenido.trim()) {
    throw new Error("El archivo está vacío.");
  }
  const usarMbox = formato === "mbox" || (formato === "auto" && pareceMbox(contenido));
  const mensajes = usarMbox ? parsearMbox(contenido) : parsearTextoPlano(contenido);

  if (!mensajes.length) {
    throw new Error(
      "No se reconoció ningún mensaje. Si es un archivo de Google Takeout tiene que terminar en .mbox; si estás pegando texto, separá cada mensaje con una línea de tres guiones (---)."
    );
  }
  return mensajes.slice(0, MAX_MENSAJES_POR_IMPORTACION);
}

module.exports = {
  parsearArchivo,
  parsearMbox,
  parsearTextoPlano,
  MAX_MENSAJES_POR_IMPORTACION,
  // exportados para los tests
  decodificarPalabrasCodificadas,
  limpiarCuerpo,
  quitarHtml,
};
