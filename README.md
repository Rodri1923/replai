# ReplAI — MVP del módulo de automatización de correo con IA

[![CI](https://github.com/Rodri1923/replai/actions/workflows/ci.yml/badge.svg)](https://github.com/Rodri1923/replai/actions/workflows/ci.yml)

MVP funcional (no solo maqueta) del primer módulo de una plataforma para distribuidoras: clasifica correos, extrae datos, genera un borrador de respuesta y lo deja pendiente de aprobación humana antes de "enviarlo". Usa datos ficticios de Distribuidora Demo para poder probar el flujo completo sin depender todavía de credenciales reales de Gmail ni de una API de LLM.

Ver `docs/AGENTE_RESUMEN.md` para cómo funciona el agente.

## Categorías configurables y descarte de spam

Las categorías **no están fijas en el código** — viven en la colección `categorias` de `src/db.js`, editables desde el panel (Configuración → Categorías) sin tocar código ni reiniciar el servidor. Cada una define: la descripción que lee el clasificador, si genera un borrador de respuesta automático, y a qué área interna se deriva. Así cada distribuidora puede pedir categorías propias — este es el "motor de reglas de negocio" del panel.

Por defecto incluye dos categorías que no generan borrador:
- **`descartar`** — spam, phishing, newsletters, publicidad no solicitada. No se le da bola: sin borrador, sin derivación.
- **`otro`** — no encajó con confianza en ninguna categoría conocida. Tampoco genera un borrador automático — se deriva para revisión manual en vez de arriesgar una respuesta mal encaminada.

## Clasificación real (LLM) vs. simulación por reglas

Si hay una variable de entorno `ANTHROPIC_API_KEY` configurada, `classifier.js` llama a un modelo real con las categorías del cliente en el prompt — ahí es donde realmente se resuelve "clasificar cualquier cosa que pida el usuario", algo que un set de palabras clave nunca cubre del todo. **Sin esa variable configurada, cae automáticamente a una simulación por reglas** (la misma idea que la versión anterior, ahora also cubriendo un caso de spam) — solo para poder probar el flujo sin configurar nada. Para usar el LLM real: copiar `.env.example` a `.env` y completar la key.

## Agente con tool calling y servidor MCP

Con `ANTHROPIC_API_KEY`, el procesamiento de cada mensaje lo hace un **agente** (`src/agent/`): el modelo decide qué herramientas llamar (historial del cliente, categorías, base de conocimiento, ofertas), registra la clasificación y deja un borrador **pendiente**. No existe ninguna herramienta de envío: el envío sigue siendo solo por `services/envio.js`, con aprobación humana y `GMAIL_ENVIO_REAL` apagado por defecto. Sin key, o con `REPLAI_AGENTE=false`, o si el agente falla, se usa el camino anterior (LLM por prompt / reglas).

- **MCP:** `npm run mcp` levanta un servidor MCP (stdio) con las mismas herramientas (lectura + `guardar_borrador` pendiente). Config para Claude Desktop: `{"mcpServers":{"replai":{"command":"node","args":["/ruta/a/replai/src/mcp/server.js"]}}}`.
- **Eval:** `npm run eval` (baseline por reglas, offline) y `npm run eval -- --live` (agente real, mide categoría, datos de la base y que no se inventen precios).

## Cómo correrlo

```bash
npm install
npm run seed      # carga 5 correos ficticios de Distribuidora Demo en src/data/store.json
npm start         # levanta el servidor en http://localhost:3001
```

Abrir `http://localhost:3001/index.html` — ahí está el panel de aprobación, conectado a la API real (no son botones que no hacen nada).

## Tests

```bash
npm test
```

Corre la suite completa (`tests/`, con `node --test`, sin dependencias nuevas) contra un `store.json` temporal propio — nunca toca `src/data/store.json`. Cubre lo más sensible: el envío real vs. simulado (`services/envio.js`), el sync automático de Gmail, el motor de reglas de negocio (categorías), la auditoría, la integración con WhatsApp, y el escapado de HTML del panel.

## Qué es real y qué es un stand-in

| Parte | Estado en este MVP | Qué cambia para producción |
|---|---|---|
| Datos de entrada | 5 correos ficticios cargados a mano (`src/data/seed.js`) | Servicio de sync leyendo la Gmail API real (`history.list` / `messages.get`) |
| Clasificación + extracción | Reglas por palabra clave (`src/services/classifier.js`) | Llamada a un LLM con salida en JSON estructurado — la función tiene la misma firma, se reemplaza el contenido |
| Generación de borrador | Plantillas de texto por categoría (`src/services/drafter.js`) | Llamada a un LLM con el tono de cada cliente — misma firma de función |
| Envío del borrador aprobado | Ya llama a `gmail.users.messages.send` (`src/services/envio.js`), pero solo si `GMAIL_ENVIO_REAL=true` en el `.env` — sin esa variable, sigue simulado (modo de prueba por defecto) | Nada más que activar `GMAIL_ENVIO_REAL` cuando haya confianza para hacerlo |
| Base de datos | Archivo JSON en disco (`src/data/store.json`) | PostgreSQL — toda la app habla con `src/db.js`, no con el JSON directamente, así que el cambio queda contenido ahí |

## Estructura del proyecto

```
src/
  server.js                 punto de entrada (Express)
  db.js                     capa de datos (hoy: JSON en disco, ver REPLAI_DB_PATH para tests)
  middleware/csrf.js        protección CSRF (header propio en todo lo que no sea GET)
  routes/api.js             todos los endpoints
  services/classifier.js    clasificación + extracción (LLM real, con fallback por reglas)
  services/drafter.js       generación de borrador (LLM real, con fallback por plantillas)
  services/pipeline.js      conecta clasificación + borrador + categorías + reglas + envío
  services/envio.js         punto único de envío real/simulado, por canal (email/WhatsApp)
  services/gmail.js         OAuth + sync + envío real de Gmail
  services/whatsapp.js      integración con WhatsApp vía Twilio (webhook + envío)
  services/syncService.js   sync automático de Gmail (polling)
  data/seed.js              datos ficticios de arranque
tests/                      node:test — ver "Tests" más abajo
public/index.html           panel de aprobación (frontend, sin frameworks)
```

El código está comentado en español con el porqué de cada decisión.

## Próximo paso real
Migrar `db.js` de JSON a PostgreSQL cuando se conecte una casilla real de un cliente pago. El resto del código (rutas, panel, pipeline) no debería necesitar cambios — todo habla con las funciones de `db.js`, nunca con el JSON directamente.
