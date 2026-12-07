// Test de regresión para el fix de XSS almacenado corregido en la sesión
// anterior (ver las notas internas del proyecto): el panel (public/index.html) no tenía
// ningún test — esto evita que alguien vuelva a interpolar
// remitente_nombre/asunto/cuerpo/etc. directo en innerHTML sin darse cuenta
// de que rompe la protección.
//
// public/index.html no es un módulo require-able (es HTML con un <script>
// adentro, sin build step) — se extrae ese bloque de texto y se corre en un
// vm.Context con los stubs mínimos de DOM que el código necesita para no
// tirar al cargar (document.getElementById, etc.), igual que se hizo a mano
// para verificar el fix en la sesión anterior, ahora como test automatizado.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Algunas funciones (renderAuditoria, entre otras) no devuelven el HTML
// armado — lo asignan directo a `elemento.innerHTML`, como en el código
// real del panel. Se les da un elemento "vivo" (el mismo objeto siempre que
// se pida el mismo id) para poder inspeccionar qué le terminaron asignando.
function cargarPanel() {
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf-8");
  const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
  const elementos = {};
  const sandbox = {
    document: {
      getElementById: (id) => {
        if (!elementos[id]) elementos[id] = { innerHTML: "" };
        return elementos[id];
      },
    },
    console,
    fetch: () => {},
    URLSearchParams,
    location: { search: "", pathname: "/" },
    history: { replaceState: () => {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox);
  sandbox.__elementos = elementos;
  return sandbox;
}

test("escapeHtml: neutraliza los 5 caracteres con significado especial en HTML", () => {
  const panel = cargarPanel();
  assert.equal(panel.escapeHtml(`<>&"'`), "&lt;&gt;&amp;&quot;&#39;");
});

test("escapeHtml: null/undefined no rompen (devuelven string vacío, no 'null'/'undefined' literal)", () => {
  const panel = cargarPanel();
  assert.equal(panel.escapeHtml(null), "");
  assert.equal(panel.escapeHtml(undefined), "");
});

test("renderMessage: un correo con remitente_nombre/asunto/cuerpo maliciosos no produce ningún tag HTML crudo", () => {
  const panel = cargarPanel();
  const mensajeMalicioso = {
    id: "m1",
    remitente_nombre: "<img src=x onerror=alert(1)>",
    asunto: "</textarea><script>alert(2)</script>",
    cuerpo: '"><svg onload=alert(3)>',
    classification: { categoria: 'cotizacion"><script>alert(4)</script>', datos_extraidos: [] },
    draft: { texto: "texto </textarea><script>alert(5)</script>", texto_editado: null, estado: "pendiente", automatico: false },
  };
  const html = panel.renderMessage(mensajeMalicioso);

  assert.equal(/<img[ >]/.test(html), false, "no debería quedar un <img> crudo");
  assert.equal(html.includes("<script>"), false, "no debería quedar un <script> crudo");
  assert.equal(/<svg[ >]/.test(html), false, "no debería quedar un <svg> crudo");
  assert.equal((html.match(/<\/textarea>/g) || []).length, 1, "el </textarea> malicioso no puede cerrar el textarea antes de tiempo — solo el real");
});

test("attrJs: un id con comilla simple pensado para escapar del onclick round-tripea exacto y no permite inyectar JS", () => {
  const panel = cargarPanel();
  const idMalicioso = "x');alert(1);//";
  const atributo = panel.attrJs(idMalicioso);

  // Simula lo que hace el navegador: decodifica las entidades HTML del
  // atributo ANTES de tratarlo como código JS del handler.
  const decodificado = atributo
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'");

  let recibidoPorLaFuncion = null;
  const fn = new Function("miFuncion", `miFuncion('${decodificado}')`);
  fn((valor) => { recibidoPorLaFuncion = valor; });
  assert.equal(recibidoPorLaFuncion, idMalicioso, "tiene que llegar el string original completo, como un solo argumento");
});

test("renderAuditoria: el asunto/remitente de un mensaje relacionado también se escapa (no solo la Bandeja)", () => {
  const panel = cargarPanel();
  const entradas = [{ id: "a1", tipo: "clasificado", message_id: "m1", actor: "sistema", detalle: null, fecha: new Date().toISOString() }];
  const mensajesPorId = { m1: { remitente_nombre: "<b>negrita</b>", asunto: "<i>cursiva</i>" } };
  panel.renderAuditoria(entradas, mensajesPorId);
  const html = panel.__elementos["lista-auditoria"].innerHTML;
  assert.equal(html.includes("<b>"), false);
  assert.equal(html.includes("<i>"), false);
});
