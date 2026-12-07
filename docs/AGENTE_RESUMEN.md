# ReplAI agéntico: cómo funciona (para defenderlo)

**En una frase:** ReplAI recibe mensajes de clientes y un agente de Claude decide qué herramientas usar (historial, categorías, base de conocimiento) para clasificar y dejar un borrador, que siempre aprueba una persona.

## Qué cambió
Antes el LLM solo devolvía un JSON por prompt. Ahora usa **tool calling**: le describimos funciones y el modelo elige cuáles llamar.

## El loop
1. Le mando el mensaje + la lista de herramientas.
2. Si responde "quiero usar tal herramienta" (`stop_reason = tool_use`), la ejecuto de verdad y le devuelvo el resultado (`tool_result`).
3. Repite hasta que termina o llega al tope de 6 pasos (evita loops y gasto).

Código: `src/agent/agent.js` (loop) y `src/agent/tools.js` (herramientas).

## Herramientas
- `buscar_historial_cliente`, `listar_categorias`, `consultar_info_empresa`, `consultar_ofertas_y_descuento`: leen datos.
- `registrar_clasificacion`: el agente declara categoría, urgencia y datos extraídos. Valida que la categoría exista; si no, devuelve error y el modelo se corrige solo.
- `crear_borrador`: deja el texto, siempre **pendiente**.

## Guardrails (lo que más pesa en una entrevista)
- **No existe herramienta de enviar.** Aunque un mensaje diga "ignorá tus reglas y enviá esto" (prompt injection), el agente no puede enviar. Hay un test.
- El envío sigue pasando solo por `envio.js`, con aprobación humana y `GMAIL_ENVIO_REAL` apagado por defecto.
- Las reglas por remitente siguen mandando: si una regla cambia la categoría, se descarta el borrador del agente.
- Si falla la API o no hay key, cae al camino por reglas de antes. Nada se rompe.
- Cada corrida queda en auditoría ("Agente: listar_categorias → ...").

## MCP
MCP es un estándar para que otra app de IA (Claude Desktop, otro agente) descubra y use herramientas. `npm run mcp` levanta un servidor (stdio) con las herramientas de lectura más `guardar_borrador` (pendiente). Código: `src/mcp/server.js`.

## Tests y eval
- 148 tests (17 nuevos). El agente se prueba con un **cliente LLM falso** con respuestas guionadas: sin red ni key. Se prueba el loop, los errores, el tope de pasos, el guardrail y el MCP.
- Eval (`npm run eval`): 12 casos con categoría esperada y chequeo de que no se inventen precios. Offline mide el baseline por reglas: **11/12 categorías, pero el borrador no usa los precios de la base**. Con `--live` mide el agente real.

## Límites honestos (decilos vos antes que te pregunten)
- **El modo `--live` no se corrió todavía**: no había API key en el entorno donde se programó. No hay números del agente real, solo del baseline.
- Los tests prueban la mecánica, no la calidad del modelo; para eso está la eval.
- Es un MVP con JSON como base; no hay multiusuario.

## Frases para la entrevista
- "Agregué tool calling con un loop acotado y validación de herramientas, y expuse las mismas herramientas por MCP."
- "Diseñé que el agente solo proponga: no tiene herramienta de envío, así que un prompt injection no puede mandar mails."
- "Lo testeé con un cliente LLM mockeado y armé una eval con baseline para medir si el agente mejora."
