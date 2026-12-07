// Tests del descubrimiento de categorías y de los endpoints nuevos
// (perfil de empresa, importación, aplicar categorías).
//
// El descubridor es la única función del producto sin fallback por reglas:
// necesita ANTHROPIC_API_KEY sí o sí. Lo que se puede cubrir sin gastar
// llamadas reales al modelo es todo lo de alrededor, que es donde están los
// errores que sufre el usuario: el mensaje de error cuando falta la key, la
// validación de la propuesta antes de guardarla, y que aplicar categorías
// no deje la base en un estado raro.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { usarStoreTemporal } = require("./helpers");

usarStoreTemporal();
delete process.env.ANTHROPIC_API_KEY;

const express = require("express");
const http = require("node:http");
const apiRoutes = require("../src/routes/api");
const { proponerCategorias } = require("../src/services/descubridor");
const db = require("../src/db");

async function conServidor(fn) {
  const app = express();
  app.use(express.json({ limit: "25mb" }));
  app.use("/api", apiRoutes);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function pedir(base, ruta, opciones = {}) {
  return fetch(`${base}${ruta}`, {
    ...opciones,
    headers: { "Content-Type": "application/json", ...(opciones.headers || {}) },
  });
}

// ---------- descubridor ----------

test("descubridor: sin API key explica por qué no puede y dónde conseguirla", async () => {
  await assert.rejects(
    () => proponerCategorias([{ asunto: "a", cuerpo: "b" }], null),
    /ANTHROPIC_API_KEY.*console\.anthropic\.com/s
  );
});

test("descubridor: sin mensajes avisa que hay que importar primero", async () => {
  process.env.ANTHROPIC_API_KEY = "sk-ant-falsa-para-test";
  try {
    await assert.rejects(() => proponerCategorias([], null), /No hay mensajes/);
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
  }
});

test("POST /categorias/descubrir: sin mensajes en la base devuelve 400 con instrucción concreta", async () => {
  await conServidor(async (base) => {
    const res = await pedir(base, "/api/categorias/descubrir", { method: "POST", body: "{}" });
    assert.equal(res.status, 400);
    const { error } = await res.json();
    assert.match(error, /No hay mensajes/);
  });
});

// ---------- importación ----------

const MBOX_MINIMO = `From x@y Mon Apr 10 09:12:33 2023
From: Juan <juan@constructora.com>
Subject: Presupuesto tablero
Content-Type: text/plain

Necesito presupuesto para un tablero nuevo.
`;

test("POST /mensajes/importar: guarda los mensajes SIN clasificarlos", async () => {
  await conServidor(async (base) => {
    const res = await pedir(base, "/api/mensajes/importar", {
      method: "POST",
      body: JSON.stringify({ contenido: MBOX_MINIMO }),
    });
    assert.equal(res.status, 201);
    const { importados } = await res.json();
    assert.equal(importados, 1);

    const guardado = db.getAllMessages().find((m) => m.remitente_email === "juan@constructora.com");
    assert.ok(guardado, "el mensaje tiene que quedar en la base");
    assert.equal(guardado.origen, "importado");
    assert.equal(guardado.classification, null, "importar no debe gastar una llamada al modelo por mensaje");
    assert.equal(guardado.draft, null);
  });
});

test("POST /mensajes/importar: sin contenido devuelve 400", async () => {
  await conServidor(async (base) => {
    const res = await pedir(base, "/api/mensajes/importar", { method: "POST", body: "{}" });
    assert.equal(res.status, 400);
  });
});

test("DELETE /mensajes/importados: borra solo lo importado y respeta lo demás", async () => {
  await conServidor(async (base) => {
    db.addMessage({ remitente_nombre: "De Gmail", remitente_email: "real@x.com", asunto: "real", cuerpo: "x", origen: null });
    const antesReales = db.getAllMessages().filter((m) => m.origen !== "importado").length;

    await pedir(base, "/api/mensajes/importar", { method: "POST", body: JSON.stringify({ contenido: MBOX_MINIMO }) });
    const res = await pedir(base, "/api/mensajes/importados", { method: "DELETE" });
    assert.equal(res.status, 200);

    const quedan = db.getAllMessages();
    assert.equal(quedan.filter((m) => m.origen === "importado").length, 0);
    assert.equal(quedan.filter((m) => m.origen !== "importado").length, antesReales);
  });
});

// ---------- perfil de empresa ----------

test("GET/PUT /empresa: guarda el perfil y lo devuelve", async () => {
  await conServidor(async (base) => {
    const put = await pedir(base, "/api/empresa", {
      method: "PUT",
      body: JSON.stringify({
        nombre: "Electricidad del Sur",
        rubro: "instalaciones eléctricas",
        firma: "Equipo Electricidad del Sur",
        base_conocimiento: "Visita de diagnóstico: 1.500 pesos. Trabajamos en Colonia y San José.",
      }),
    });
    assert.equal(put.status, 200);

    const get = await pedir(base, "/api/empresa");
    const empresa = await get.json();
    assert.equal(empresa.nombre, "Electricidad del Sur");
    assert.match(empresa.base_conocimiento, /Colonia y San José/);
  });
});

test("PUT /empresa: rechaza un tono que no sea formal/informal", async () => {
  await conServidor(async (base) => {
    const res = await pedir(base, "/api/empresa", { method: "PUT", body: JSON.stringify({ tono: "canchero" }) });
    assert.equal(res.status, 400);
  });
});

// ---------- aplicar categorías ----------

test("POST /categorias/aplicar: con reemplazar=true deja exactamente las nuevas", async () => {
  await conServidor(async (base) => {
    const res = await pedir(base, "/api/categorias/aplicar", {
      method: "POST",
      body: JSON.stringify({
        reemplazar: true,
        categorias: [
          { id: "presupuesto", descripcion: "Pide precio de un trabajo", genera_borrador: true, deriva_a: "Ventas" },
          { id: "urgencia", descripcion: "Corte de luz o falla urgente", genera_borrador: true, deriva_a: "Guardia" },
          { id: "otro", descripcion: "No encaja", genera_borrador: false, deriva_a: "Revisión manual" },
        ],
      }),
    });
    assert.equal(res.status, 200);

    const ids = db.listCategorias().map((c) => c.id).sort();
    assert.deepEqual(ids, ["otro", "presupuesto", "urgencia"]);
  });
});

test("POST /categorias/aplicar: normaliza ids con mayúsculas y espacios", async () => {
  await conServidor(async (base) => {
    await pedir(base, "/api/categorias/aplicar", {
      method: "POST",
      body: JSON.stringify({
        reemplazar: true,
        categorias: [{ id: "Pedido De Visita", descripcion: "Quiere que vayan a ver", genera_borrador: true }],
      }),
    });
    assert.ok(db.listCategorias().some((c) => c.id === "pedido_de_visita"));
  });
});

test("POST /categorias/aplicar: rechaza una lista vacía o categorías sin descripción", async () => {
  await conServidor(async (base) => {
    const vacia = await pedir(base, "/api/categorias/aplicar", { method: "POST", body: JSON.stringify({ categorias: [] }) });
    assert.equal(vacia.status, 400);

    const incompleta = await pedir(base, "/api/categorias/aplicar", {
      method: "POST",
      body: JSON.stringify({ categorias: [{ id: "x" }] }),
    });
    assert.equal(incompleta.status, 400);
  });
});
