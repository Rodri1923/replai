// Tests del parámetro "state" de OAuth2 agregado en la auto-revisión de
// esta sesión — sin esto, alguien podía arrancar su propio flujo de
// autorización con Google y hacer que el navegador de un operador del panel
// terminara "conectando" la casilla del atacante en vez de la propia
// (CSRF de login, ver la nota grande en src/services/gmail.js).

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { usarStoreTemporal } = require("./helpers");

usarStoreTemporal();
process.env.GOOGLE_CLIENT_ID = "test-client-id";
process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";
process.env.GOOGLE_REDIRECT_URI = "http://localhost:3001/api/gmail/oauth/callback";

const gmailService = require("../src/services/gmail");

test("getAuthUrl: la URL generada incluye un parámetro state", () => {
  const url = new URL(gmailService.getAuthUrl());
  const state = url.searchParams.get("state");
  assert.ok(state, "tiene que venir un state en la URL de autorización");
  assert.ok(state.length >= 16, "tiene que ser lo bastante largo como para no adivinarlo");
});

test("manejarCallback: rechaza si no hay ningún state pendiente (nadie llamó a getAuthUrl antes)", async () => {
  await assert.rejects(
    () => gmailService.manejarCallback("code-cualquiera", "state-cualquiera"),
    /estado de la autorización/
  );
});

test("manejarCallback: rechaza un state que no coincide con el que se generó", async () => {
  gmailService.getAuthUrl(); // genera y guarda un state pendiente real
  await assert.rejects(
    () => gmailService.manejarCallback("code-cualquiera", "un-state-inventado-por-un-atacante"),
    /estado de la autorización/
  );
});

test("manejarCallback: el state es de un solo uso — reusarlo (aunque sea el correcto) la segunda vez falla", async () => {
  const url = new URL(gmailService.getAuthUrl());
  const stateReal = url.searchParams.get("state");

  // Primer intento: el code en sí es inválido (no hay un Google real acá),
  // así que va a fallar más adelante en el intercambio — lo que nos importa
  // es que llegue a intentarlo, o sea que la validación de state en sí no
  // tire. Se descarta el resultado de este primer intento a propósito.
  await gmailService.manejarCallback("code-invalido", stateReal).catch(() => {});

  // Segundo intento con el MISMO state ya usado: tiene que rechazar antes
  // de llegar siquiera a intentar el intercambio con Google.
  await assert.rejects(
    () => gmailService.manejarCallback("otro-code", stateReal),
    /estado de la autorización/
  );
});
