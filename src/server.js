require("dotenv").config();
const express = require("express");
const path = require("path");
const apiRoutes = require("./routes/api");
const { iniciarSincronizacionAutomatica } = require("./services/syncService");
const { exigirHeaderPropio } = require("./middleware/csrf");

const app = express();
const PORT = process.env.PORT || 3001;

// Contraseña compartida para los socios que usan el panel. Solo se exige si
// PANEL_PASSWORD está configurada en el .env — pensado para cuando esto se
// publica en un dominio real (Hostinger) y ya no corre solo en localhost;
// en local, sin esa variable, sigue sin pedir nada (como hasta ahora).
function requiereAuth(req, res, next) {
  const passwordEsperada = process.env.PANEL_PASSWORD;
  if (!passwordEsperada) return next();

  const header = req.headers.authorization || "";
  const [esquema, credenciales] = header.split(" ");
  if (esquema === "Basic" && credenciales) {
    const [, password] = Buffer.from(credenciales, "base64").toString("utf-8").split(":");
    if (password === passwordEsperada) return next();
  }
  res.set("WWW-Authenticate", 'Basic realm="replai"');
  res.status(401).send("Acceso restringido.");
}

app.use(requiereAuth);
app.use(exigirHeaderPropio);
// El límite por defecto de express.json() son 100kb, que alcanza para todo
// el panel menos para una cosa: importar un .mbox de Google Takeout, que con
// unos cientos de correos reales pesa varios MB (ver services/importador.js).
// Sin esto, esa importación falla con un 413 poco claro.
app.use(express.json({ limit: "25mb" }));
app.use("/api", apiRoutes);
app.use(express.static(path.join(__dirname, "..", "public")));

app.listen(PORT, () => {
  console.log(`ReplAI corriendo en http://localhost:${PORT}`);
  console.log(`Panel de aprobación: http://localhost:${PORT}/index.html`);
  iniciarSincronizacionAutomatica();
});
