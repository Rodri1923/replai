// Tests de la lógica de la vista Bandeja: el resumen de métricas (los "stat
// tiles" de arriba) y el filtro "requieren acción". Los dos se calculan en
// el navegador a partir de /api/messages, así que se testean cargando el
// <script> de public/index.html en un vm, igual que
// tests/frontend-escaping.test.js.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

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

function mensaje({ categoria = "cotizacion", estado = null, automatico = false, canal = "email", fecha, enviado_en } = {}) {
  return {
    id: `m-${Math.random()}`,
    canal,
    fecha: fecha || new Date().toISOString(),
    classification: categoria ? { categoria, urgencia: "normal", datos_extraidos: [] } : null,
    draft: estado ? { texto: "x", texto_editado: null, estado, automatico, enviado_en } : null,
  };
}

test("formatearDuracion: elige la unidad legible según el tamaño", () => {
  const panel = cargarPanel();
  assert.equal(panel.formatearDuracion(30 * 1000), "<1 min");
  assert.equal(panel.formatearDuracion(5 * 60 * 1000), "5 min");
  assert.equal(panel.formatearDuracion(90 * 60 * 1000), "1.5 h");
  assert.equal(panel.formatearDuracion(48 * 60 * 60 * 1000), "2.0 días");
});

test("renderResumen: cuenta mensajes, borradores y pendientes", () => {
  const panel = cargarPanel();
  panel.renderResumen([
    mensaje({ estado: "pendiente" }),
    mensaje({ estado: "pendiente" }),
    mensaje({ categoria: "descartar" }), // sin borrador
  ]);
  const html = panel.__elementos["resumen-bandeja"].innerHTML;
  assert.match(html, /<div class="stat-value">3<\/div>\s*<div class="stat-label">Mensajes procesados/);
  assert.match(html, /<div class="stat-value">2<\/div>\s*<div class="stat-label">Borradores generados/);
  assert.match(html, /<div class="stat-value">2<\/div>\s*<div class="stat-label">Pendientes de revisión/);
});

test("renderResumen: el % de automatización se calcula sobre lo enviado, no sobre el total", () => {
  const panel = cargarPanel();
  panel.renderResumen([
    mensaje({ estado: "enviado", automatico: true }),
    mensaje({ estado: "enviado", automatico: false }),
    mensaje({ estado: "pendiente" }), // no cuenta: todavía no se envió
    mensaje({ estado: "rechazado" }), // tampoco
  ]);
  const html = panel.__elementos["resumen-bandeja"].innerHTML;
  // 1 de 2 enviados fue automático = 50%
  assert.match(html, /<div class="stat-value">50%<\/div>/);
});

test("renderResumen: sin nada enviado todavía, el % es 0 y el tiempo promedio es '—' (no NaN)", () => {
  const panel = cargarPanel();
  panel.renderResumen([mensaje({ estado: "pendiente" })]);
  const html = panel.__elementos["resumen-bandeja"].innerHTML;
  assert.match(html, /<div class="stat-value">0%<\/div>/);
  assert.match(html, /<div class="stat-value">—<\/div>/);
  assert.doesNotMatch(html, /NaN/);
});

test("renderResumen: el tiempo promedio sale de fecha → draft.enviado_en", () => {
  const panel = cargarPanel();
  const t0 = new Date("2026-09-01T10:00:00Z");
  const t1 = new Date("2026-09-01T10:30:00Z"); // 30 min después
  panel.renderResumen([
    mensaje({ estado: "enviado", fecha: t0.toISOString(), enviado_en: t1.toISOString() }),
  ]);
  const html = panel.__elementos["resumen-bandeja"].innerHTML;
  assert.match(html, /30 min/);
});

test("renderResumen: el desglose por categoría cuenta solo los clasificados y ordena de mayor a menor", () => {
  const panel = cargarPanel();
  panel.renderResumen([
    mensaje({ categoria: "reclamo", estado: "pendiente" }),
    mensaje({ categoria: "reclamo", estado: "pendiente" }),
    mensaje({ categoria: "cotizacion", estado: "pendiente" }),
    mensaje({ categoria: null }), // sin clasificar: no entra en el desglose
  ]);
  const html = panel.__elementos["resumen-bandeja"].innerHTML;
  assert.match(html, /reclamo · 2/);
  assert.match(html, /cotizacion · 1/);
  assert.ok(html.indexOf("reclamo · 2") < html.indexOf("cotizacion · 1"), "el más frecuente va primero");
});

test("renderResumen: sin mensajes no dibuja nada (no deja tiles en cero ocupando lugar)", () => {
  const panel = cargarPanel();
  panel.renderResumen([]);
  assert.equal(panel.__elementos["resumen-bandeja"].innerHTML, "");
});

test("renderResumen: una categoría con nombre malicioso queda escapada (no rompe el escapado ya existente)", () => {
  const panel = cargarPanel();
  panel.renderResumen([mensaje({ categoria: '<img src=x onerror=alert(1)>', estado: "pendiente" })]);
  const html = panel.__elementos["resumen-bandeja"].innerHTML;
  assert.equal(/<img[ >]/.test(html), false);
});

/* ---------------- filtro "requieren acción" ---------------- */

test("requiereAccion: un borrador pendiente de aprobación requiere acción", () => {
  const panel = cargarPanel();
  assert.equal(panel.requiereAccion(mensaje({ estado: "pendiente" })), true);
});

test("requiereAccion: un mensaje sin clasificar requiere acción (hay que procesarlo)", () => {
  const panel = cargarPanel();
  assert.equal(panel.requiereAccion(mensaje({ categoria: null })), true);
});

test("requiereAccion: lo ya enviado, rechazado o descartado sin borrador NO requiere acción", () => {
  const panel = cargarPanel();
  assert.equal(panel.requiereAccion(mensaje({ estado: "enviado" })), false);
  assert.equal(panel.requiereAccion(mensaje({ estado: "rechazado" })), false);
  assert.equal(panel.requiereAccion(mensaje({ categoria: "descartar" })), false, "spam clasificado y sin borrador ya está resuelto");
});

test("renderLista: con el filtro por defecto muestra solo lo que espera una decisión", () => {
  const panel = cargarPanel();
  panel.renderLista([
    mensaje({ estado: "pendiente" }),
    mensaje({ estado: "enviado" }),
    mensaje({ estado: "enviado" }),
  ], "accion");
  const html = panel.__elementos["list"].innerHTML;
  assert.equal((html.match(/class="msg"/g) || []).length, 1);
});

test("renderLista: con filtro 'todos' muestra todo", () => {
  const panel = cargarPanel();
  panel.renderLista([mensaje({ estado: "pendiente" }), mensaje({ estado: "enviado" })], "todos");
  const html = panel.__elementos["list"].innerHTML;
  assert.equal((html.match(/class="msg"/g) || []).length, 2);
});

test("renderLista: si no queda nada por revisar, lo dice y ofrece ver todos (no una lista vacía muda)", () => {
  const panel = cargarPanel();
  panel.renderLista([mensaje({ estado: "enviado" })], "accion");
  const html = panel.__elementos["list"].innerHTML;
  assert.match(html, /Nada esperando tu revisión/);
  assert.match(html, /cambiarFiltro\('todos'\)/);
});

test("renderFiltros: muestra el conteo de cada filtro y marca el activo", () => {
  const panel = cargarPanel();
  panel.renderFiltros([mensaje({ estado: "pendiente" }), mensaje({ estado: "enviado" })], "accion");
  const html = panel.__elementos["filtros-bandeja"].innerHTML;
  assert.match(html, /Requieren acción · 1/);
  assert.match(html, /Todos · 2/);
  assert.match(html, /class="filtro-btn active"[^>]*aria-pressed="true"/);
});
