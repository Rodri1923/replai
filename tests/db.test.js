const { test } = require("node:test");
const assert = require("node:assert/strict");
const { usarStoreTemporal } = require("./helpers");

usarStoreTemporal(); // tiene que ir ANTES de requerir ../src/db
const db = require("../src/db");

test("categorías: arranca con las 6 categorías por defecto en un store nuevo", () => {
  const categorias = db.listCategorias();
  assert.equal(categorias.length, 6);
  assert.ok(categorias.some((c) => c.id === "descartar"));
  assert.ok(categorias.some((c) => c.id === "otro"));
});

test("categorías: upsertCategoria crea y después edita sin perder los campos no tocados", () => {
  db.upsertCategoria({ id: "test_cat", descripcion: "una categoría de prueba", genera_borrador: true, deriva_a: "Ventas" });
  let cat = db.getCategoria("test_cat");
  assert.equal(cat.descripcion, "una categoría de prueba");
  assert.equal(cat.genera_borrador, true);

  // Editar solo genera_borrador — deriva_a tiene que sobrevivir intacto.
  db.upsertCategoria({ id: "test_cat", genera_borrador: false });
  cat = db.getCategoria("test_cat");
  assert.equal(cat.genera_borrador, false);
  assert.equal(cat.deriva_a, "Ventas", "un upsert parcial no debería borrar deriva_a");

  db.deleteCategoria("test_cat");
  assert.equal(db.getCategoria("test_cat"), null);
});

test("auditoría: registrarAuditoria agrega y listAuditoria devuelve más nuevo primero", async () => {
  db.registrarAuditoria({ tipo: "clasificado", message_id: "m1", actor: "sistema", detalle: "primero" });
  // Separamos por un instante para no depender de que Date.now() con
  // milisegundos distintos alcance como único criterio de orden — el propio
  // array de auditoria.push ya conserva el orden de inserción, pero este
  // await deja explícito que estamos probando "más nuevo primero" con dos
  // entradas creadas en momentos distintos, no coincidentes.
  await new Promise((r) => setTimeout(r, 2));
  db.registrarAuditoria({ tipo: "rechazado", message_id: "m1", actor: "humano", detalle: "segundo" });

  const entradas = db.listAuditoria({ messageId: "m1" });
  assert.equal(entradas.length, 2);
  assert.equal(entradas[0].detalle, "segundo", "la más nueva tiene que aparecer primero");
  assert.equal(entradas[1].detalle, "primero");
});

test("auditoría: listAuditoria con messageId filtra correctamente y no mezcla mensajes", () => {
  db.registrarAuditoria({ tipo: "clasificado", message_id: "m-otro", actor: "sistema" });
  const soloM1 = db.listAuditoria({ messageId: "m1" });
  assert.ok(soloM1.every((e) => e.message_id === "m1"));
});

test("auditoría: limit acota la cantidad devuelta", () => {
  for (let i = 0; i < 5; i++) db.registrarAuditoria({ tipo: "clasificado", message_id: "m-limit", actor: "sistema" });
  const limitadas = db.listAuditoria({ messageId: "m-limit", limit: 2 });
  assert.equal(limitadas.length, 2);
});

test("clientes: upsertCliente matchea por email sin importar mayúsculas/minúsculas", () => {
  db.upsertCliente({ remitente_email: "Compras@Hotel.example", nombre: "Hotel Test", descuento_pct: 15 });
  const cliente = db.getClientePorEmail("compras@hotel.example");
  assert.ok(cliente);
  assert.equal(cliente.descuento_pct, 15);
});

test("reglas: findReglaParaMensaje matchea por email exacto antes que por dominio", () => {
  db.upsertRegla({ remitente_email: "@dominio-generico.com", auto_enviar: true, categorias: [], nota: "regla de dominio" });
  db.upsertRegla({ remitente_email: "puntual@dominio-generico.com", auto_enviar: false, categorias: [], nota: "regla puntual" });

  const reglaEncontrada = db.findReglaParaMensaje({ remitente_email: "puntual@dominio-generico.com" });
  assert.equal(reglaEncontrada.nota, "regla puntual", "el match exacto por email tiene que ganarle al match por dominio");

  const reglaPorDominio = db.findReglaParaMensaje({ remitente_email: "otro@dominio-generico.com" });
  assert.equal(reglaPorDominio.nota, "regla de dominio");
});

test("reglas: findReglaParaMensaje no rompe con un remitente sin arroba (caso WhatsApp)", () => {
  // Un teléfono como "+59899123456" no tiene "@" — dominio queda undefined,
  // el patrón "@undefined" no debería matchear ninguna regla real ni tirar
  // una excepción.
  const regla = db.findReglaParaMensaje({ remitente_email: "+59899123456" });
  assert.equal(regla, null);
});

test("reglas: una regla cargada con el teléfono como remitente_email SÍ aplica a un mensaje de WhatsApp", () => {
  db.upsertRegla({ remitente_email: "+59899000111", auto_enviar: true, categorias: ["seguimiento"], nota: "cliente de WhatsApp de confianza" });
  const regla = db.findReglaParaMensaje({ remitente_email: "+59899000111" });
  assert.ok(regla);
  assert.equal(regla.auto_enviar, true);
});

test("mensajes: addMessage con canal 'whatsapp' guarda casilla_origen null por defecto (no el valor fijo de Gmail)", () => {
  const msg = db.addMessage({ canal: "whatsapp", remitente_nombre: "Test", remitente_email: "+59899222333", asunto: "Mensaje de WhatsApp", cuerpo: "hola" });
  assert.equal(msg.canal, "whatsapp");
  assert.equal(msg.casilla_origen, null);
});

test("mensajes: addMessage sin canal sigue comportándose como 'email' (compatibilidad hacia atrás)", () => {
  const msg = db.addMessage({ remitente_nombre: "Test", remitente_email: "test@test.com", asunto: "asunto", cuerpo: "cuerpo" });
  assert.equal(msg.canal, "email");
  // Antes acá se esperaba la casilla de Distribuidora Demo, que estaba fija en el
  // código. Ya no: el producto no asume la casilla de ningún cliente en
  // particular. Un mensaje cargado a mano queda sin casilla de origen; los
  // que llegan por sync la toman del token de Gmail conectado.
  assert.equal(msg.casilla_origen, null);
});

test("mensajes: addMessage respeta la fecha original y el origen (mensajes importados de un archivo)", () => {
  const fechaVieja = "2023-04-11T10:00:00.000Z";
  const msg = db.addMessage({
    remitente_nombre: "Cliente Viejo",
    remitente_email: "viejo@test.com",
    asunto: "Presupuesto tablero",
    cuerpo: "hola",
    fecha: fechaVieja,
    origen: "importado",
  });
  assert.equal(msg.fecha, fechaVieja);
  assert.equal(msg.origen, "importado");
});

test("mensajes: addMessage sin origen queda marcado como 'manual'", () => {
  const msg = db.addMessage({ remitente_nombre: "Test", remitente_email: "t@test.com", asunto: "a", cuerpo: "c" });
  assert.equal(msg.origen, "manual");
});

test("empresa: el perfil arranca vacío y saveEmpresa mezcla sin pisar lo no tocado", () => {
  const inicial = db.getEmpresa();
  assert.equal(inicial.nombre, "");
  assert.equal(inicial.base_conocimiento, "");

  db.saveEmpresa({ nombre: "Electricidad del Sur", rubro: "instalaciones eléctricas" });
  db.saveEmpresa({ base_conocimiento: "Visita de diagnóstico: 1.500 pesos." });

  const empresa = db.getEmpresa();
  assert.equal(empresa.nombre, "Electricidad del Sur");
  assert.equal(empresa.rubro, "instalaciones eléctricas");
  assert.match(empresa.base_conocimiento, /1\.500 pesos/);
});

test("mensajes: getMessageByWhatsappSid encuentra por whatsapp_message_sid y no por id", () => {
  const msg = db.addMessage({ canal: "whatsapp", remitente_nombre: "Test", remitente_email: "+59899333444", asunto: "Mensaje de WhatsApp", cuerpo: "hola" });
  msg.whatsapp_message_sid = "SM-unico-123";
  db.saveMessage(msg);
  const encontrado = db.getMessageByWhatsappSid("SM-unico-123");
  assert.equal(encontrado.id, msg.id);
  assert.equal(db.getMessageByWhatsappSid("no-existe"), null);
});

// Regresión de un bug real que se encontró de casualidad en esta sesión:
// generar el id con SOLO Date.now() puede colisionar cuando dos registros
// se crean en el mismo milisegundo (nada raro en una máquina rápida) — la
// segunda creación terminaba pisando silenciosamente a la primera en vez de
// sumar un registro nuevo. Se arregló centralizando la generación de ids en
// idUnico() (prefijo + Date.now() + sufijo random), igual que ya hacía
// registrarAuditoria. Estos tests crean muchos registros seguidos, sin
// ningún await entre medio, a propósito — es el escenario que dispara el bug.
test("regresión: crear muchas reglas seguidas (mismo tick) nunca pisa una con otra por id repetido", () => {
  const creadas = [];
  for (let i = 0; i < 30; i++) {
    creadas.push(db.upsertRegla({ remitente_email: `regresion-${i}@test.com`, auto_enviar: false, categorias: [], nota: `regla ${i}` }));
  }
  const idsUnicos = new Set(creadas.map((r) => r.id));
  assert.equal(idsUnicos.size, 30, "cada regla tiene que tener un id distinto");
  // No comparamos contra el total de listReglas(): el store ya tiene reglas
  // de tests anteriores en este mismo archivo — lo que importa acá es que
  // las 30 que creamos ahora sigan estando, todas, sin que ninguna haya
  // pisado a otra.
  const idsGuardados = new Set(db.listReglas().map((r) => r.id));
  for (const id of idsUnicos) assert.ok(idsGuardados.has(id), `la regla ${id} debería seguir guardada`);
});

test("regresión: crear muchos mensajes seguidos (mismo tick) nunca pisa uno con otro por id repetido", () => {
  const creados = [];
  for (let i = 0; i < 30; i++) {
    creados.push(db.addMessage({ remitente_nombre: `Cliente ${i}`, remitente_email: `regresion-msg-${i}@test.com`, asunto: "test", cuerpo: "test" }));
  }
  const idsUnicos = new Set(creados.map((m) => m.id));
  assert.equal(idsUnicos.size, 30, "cada mensaje tiene que tener un id distinto — una colisión acá perdería un correo de un cliente");
});
