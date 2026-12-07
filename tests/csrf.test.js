// Test del middleware de protección CSRF (src/middleware/csrf.js), agregado
// durante la auto-revisión de esta sesión: HTTP Basic Auth reenvía
// credenciales guardadas del navegador en cualquier request al origen, así
// que sin este header un <form> HTML oculto en una página externa podría
// disparar una acción real del panel (aprobar/enviar) con solo que la
// víctima la visite. Se testea con mocks de req/res, sin levantar un
// servidor real — el middleware es una función pura (req, res, next).

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { exigirHeaderPropio } = require("../src/middleware/csrf");

function mockReq({ method = "POST", path = "/api/messages/m1/draft/approve", headers = {} } = {}) {
  return {
    method,
    path,
    header: (nombre) => headers[nombre.toLowerCase()] || headers[nombre],
  };
}

function mockRes() {
  const res = { statusCode: null, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
}

test("exigirHeaderPropio: deja pasar GET/HEAD/OPTIONS sin exigir el header (nunca cambian estado)", () => {
  for (const method of ["GET", "HEAD", "OPTIONS"]) {
    let llamadoNext = false;
    exigirHeaderPropio(mockReq({ method }), mockRes(), () => { llamadoNext = true; });
    assert.equal(llamadoNext, true, `${method} debería pasar sin el header`);
  }
});

test("exigirHeaderPropio: bloquea un POST sin el header X-ReplAI-Panel (403)", () => {
  let llamadoNext = false;
  const res = mockRes();
  exigirHeaderPropio(mockReq({ method: "POST", headers: {} }), res, () => { llamadoNext = true; });
  assert.equal(llamadoNext, false, "next() no debería llamarse");
  assert.equal(res.statusCode, 403);
});

test("exigirHeaderPropio: deja pasar un POST CON el header X-ReplAI-Panel: 1", () => {
  let llamadoNext = false;
  exigirHeaderPropio(mockReq({ method: "POST", headers: { "x-replai-panel": "1" } }), mockRes(), () => { llamadoNext = true; });
  assert.equal(llamadoNext, true);
});

test("exigirHeaderPropio: un valor distinto de '1' en el header NO alcanza (no es solo 'está presente')", () => {
  let llamadoNext = false;
  const res = mockRes();
  exigirHeaderPropio(mockReq({ method: "POST", headers: { "x-replai-panel": "cualquier-cosa" } }), res, () => { llamadoNext = true; });
  assert.equal(llamadoNext, false);
  assert.equal(res.statusCode, 403);
});

test("exigirHeaderPropio: el webhook de WhatsApp queda exceptuado (Twilio no manda este header)", () => {
  let llamadoNext = false;
  exigirHeaderPropio(mockReq({ method: "POST", path: "/api/whatsapp/webhook", headers: {} }), mockRes(), () => { llamadoNext = true; });
  assert.equal(llamadoNext, true);
});

test("exigirHeaderPropio: la excepción es SOLO para el webhook, no para todo /api/whatsapp/*", () => {
  let llamadoNext = false;
  const res = mockRes();
  exigirHeaderPropio(mockReq({ method: "POST", path: "/api/whatsapp/test-incoming", headers: {} }), res, () => { llamadoNext = true; });
  assert.equal(llamadoNext, false, "test-incoming SÍ es una acción del panel, tiene que exigir el header");
  assert.equal(res.statusCode, 403);
});
