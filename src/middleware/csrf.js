// Protección CSRF liviana — encontrada al revisar el propio código de la
// sesión anterior, ahora que existe el envío real (GMAIL_ENVIO_REAL /
// WHATSAPP_ENVIO_REAL): HTTP Basic Auth tiene un problema conocido que no
// evita solo — el navegador reenvía las credenciales guardadas para este
// origen en CUALQUIER request a ese origen, incluida una que dispare un
// <form> oculto armado por una página maliciosa (eso no necesita permiso de
// CORS: un <form> HTML común nunca pasa por CORS, solo lo hace fetch/XHR).
// Sin esto, alguien con el panel ya autenticado en el navegador que visite
// una página con un <form action="…/draft/approve" method="POST"> oculto y
// auto-enviado podría terminar aprobando (y, con el envío real activado,
// mandando de verdad) un correo o mensaje de WhatsApp sin haber tocado el
// panel para nada.
//
// La defensa: exigir un header propio en todo lo que no sea GET/HEAD/OPTIONS
// — un <form> HTML no puede agregar headers custom, así que esto alcanza
// para bloquear ese vector sin necesitar tokens ni sesiones. Se excluye el
// webhook de WhatsApp (servidor a servidor, Twilio no manda este header, y
// de todos modos ya tiene su propia verificación por firma).
function exigirHeaderPropio(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  if (req.path === "/api/whatsapp/webhook") return next();
  if (req.header("X-ReplAI-Panel") !== "1") {
    return res.status(403).json({ error: "Falta el header esperado del panel (protección CSRF)." });
  }
  next();
}

module.exports = { exigirHeaderPropio };
