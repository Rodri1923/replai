// Tests del importador de mensajes desde archivo (services/importador.js).
//
// Es la pieza que permite probar ReplAI con mensajes propios sin conectar
// una casilla por OAuth: se exporta el correo con Google Takeout (.mbox) o
// se pegan unos pocos a mano. Lo que más importa cubrir acá es el parseo de
// casos reales feos — asuntos con acentos codificados, cuerpos en
// quoted-printable, multipart con HTML — porque un asunto ilegible arruina
// tanto la clasificación como la propuesta de categorías.

const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  parsearArchivo,
  parsearMbox,
  parsearTextoPlano,
  decodificarPalabrasCodificadas,
  limpiarCuerpo,
  quitarHtml,
} = require("../src/services/importador");

// Un .mbox mínimo pero realista: dos mensajes, uno con asunto codificado en
// base64 (como manda Gmail cuando hay acentos) y otro en quoted-printable.
const MBOX = `From 1234567890@xxx Mon Apr 10 09:12:33 2023
Message-ID: <abc@mail.gmail.com>
Date: Mon, 10 Apr 2023 09:12:33 -0300
From: Juan Perez <juan@constructora.com>
Subject: =?UTF-8?B?UHJlc3VwdWVzdG8gaW5zdGFsYWNpw7NuIGVsw6ljdHJpY2E=?=
Content-Type: text/plain; charset="UTF-8"

Hola, necesito presupuesto para la instalacion electrica de un local
de 80 metros. Son 12 bocas y un tablero nuevo.

Gracias.

From 9876543210@xxx Tue Apr 11 15:40:00 2023
Message-ID: <def@mail.gmail.com>
Date: Tue, 11 Apr 2023 15:40:00 -0300
From: "Ana Gomez" <ana@hotel.example.com>
Subject: =?UTF-8?Q?Consulta_por_manteni=C3=B3n?=
Content-Type: text/plain; charset="UTF-8"
Content-Transfer-Encoding: quoted-printable

Buenas, quer=C3=ADa saber si hacen mantenimiento mensual.

> El mensaje anterior citado no deber=C3=ADa contar
> como parte del cuerpo

--=20
Ana Gomez
Hotel Costa
`;

test("mbox: separa los mensajes y extrae remitente, nombre y fecha original", () => {
  const mensajes = parsearMbox(MBOX);
  assert.equal(mensajes.length, 2);

  assert.equal(mensajes[0].remitente_nombre, "Juan Perez");
  assert.equal(mensajes[0].remitente_email, "juan@constructora.com");
  assert.match(mensajes[0].fecha, /^2023-04-10T/);

  assert.equal(mensajes[1].remitente_nombre, "Ana Gomez", "las comillas del nombre se sacan");
  assert.equal(mensajes[1].remitente_email, "ana@hotel.example.com");
});

test("mbox: decodifica asuntos codificados en base64 y en quoted-printable", () => {
  const mensajes = parsearMbox(MBOX);
  assert.equal(mensajes[0].asunto, "Presupuesto instalación eléctrica");
  assert.equal(mensajes[1].asunto, "Consulta por mantenión");
});

test("mbox: decodifica el cuerpo quoted-printable y saca la cita y la firma", () => {
  const mensajes = parsearMbox(MBOX);
  const cuerpo = mensajes[1].cuerpo;
  assert.match(cuerpo, /quería saber si hacen mantenimiento mensual/);
  assert.doesNotMatch(cuerpo, /mensaje anterior citado/, "las líneas con > no son parte del mensaje");
  assert.doesNotMatch(cuerpo, /Hotel Costa/, "lo que sigue al separador de firma se descarta");
});

test("mbox: el cuerpo conserva el contenido real del primer mensaje", () => {
  const mensajes = parsearMbox(MBOX);
  assert.match(mensajes[0].cuerpo, /12 bocas y un tablero nuevo/);
});

test("multipart: prefiere text/plain sobre text/html", () => {
  const multipart = `From x@y Mon Apr 10 09:12:33 2023
From: Test <test@test.com>
Subject: Multipart
Content-Type: multipart/alternative; boundary="LIMITE"

--LIMITE
Content-Type: text/plain; charset="UTF-8"

Esta es la version en texto plano.
--LIMITE
Content-Type: text/html; charset="UTF-8"

<html><body><p>Esta es la version HTML</p></body></html>
--LIMITE--
`;
  const [mensaje] = parsearMbox(multipart);
  assert.match(mensaje.cuerpo, /version en texto plano/);
  assert.doesNotMatch(mensaje.cuerpo, /version HTML/);
});

test("multipart: si solo hay HTML, lo convierte a texto legible", () => {
  const soloHtml = `From x@y Mon Apr 10 09:12:33 2023
From: Test <test@test.com>
Subject: Solo HTML
Content-Type: text/html; charset="UTF-8"

<html><body><p>Hola,</p><p>nos interesa el servicio &amp; queremos presupuesto.</p></body></html>
`;
  const [mensaje] = parsearMbox(soloHtml);
  assert.match(mensaje.cuerpo, /nos interesa el servicio & queremos presupuesto/);
  assert.doesNotMatch(mensaje.cuerpo, /<p>/, "no deben quedar etiquetas");
});

test("texto plano: separa por líneas de tres guiones y reconoce headers en español", () => {
  const pegado = `De: Carlos <carlos@taller.com>
Asunto: Cambio de tablero

Necesito cambiar el tablero de mi casa, cuanto sale?
---
De: Marta <marta@empresa.com>
Asunto: Factura de marzo

Les paso la factura del mes pasado.`;

  const mensajes = parsearTextoPlano(pegado);
  assert.equal(mensajes.length, 2);
  assert.equal(mensajes[0].remitente_email, "carlos@taller.com");
  assert.equal(mensajes[0].asunto, "Cambio de tablero");
  assert.match(mensajes[0].cuerpo, /cuanto sale/);
  assert.equal(mensajes[1].asunto, "Factura de marzo");
});

test("texto plano: un bloque sin headers usa la primera línea como asunto", () => {
  const [mensaje] = parsearTextoPlano("Consulta por instalacion\nQuiero saber si trabajan en Colonia.");
  assert.equal(mensaje.asunto, "Consulta por instalacion");
  assert.match(mensaje.cuerpo, /trabajan en Colonia/);
});

test("parsearArchivo: detecta solo el formato mbox y no confunde texto pegado", () => {
  assert.equal(parsearArchivo(MBOX).length, 2);
  const pegado = parsearArchivo("Primer mensaje suelto\ncuerpo\n---\nSegundo mensaje\ncuerpo");
  assert.equal(pegado.length, 2);
});

test("parsearArchivo: error claro con un archivo vacío o irreconocible", () => {
  assert.throws(() => parsearArchivo(""), /vacío/);
  assert.throws(() => parsearArchivo("   \n  \n "), /vacío/);
});

test("decodificarPalabrasCodificadas: deja intacto un asunto normal", () => {
  assert.equal(decodificarPalabrasCodificadas("Presupuesto urgente"), "Presupuesto urgente");
});

test("limpiarCuerpo: corta en 'El ... escribió:' (respuesta encadenada de Gmail)", () => {
  const texto = "Perfecto, quedamos así.\n\nEl 10 de abril de 2023, Juan escribió:\nTexto viejo que no importa";
  const limpio = limpiarCuerpo(texto);
  assert.match(limpio, /quedamos así/);
  assert.doesNotMatch(limpio, /Texto viejo/);
});

test("quitarHtml: no toca un texto que ya es plano", () => {
  const plano = "Hola, esto no tiene etiquetas.";
  assert.equal(quitarHtml(plano), plano);
});
