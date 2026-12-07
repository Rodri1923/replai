# ReplAI — Ejemplos de API REST

Todos los endpoints están en `http://localhost:3001/api` (o `https://dominio.com/api` en producción).

Si el `PANEL_PASSWORD` está configurado, todos los requests necesitan HTTP Basic Auth:
```
Authorization: Basic base64(":password")
```

---

## ÍNDICE

1. [Mensajes / Correos](#1-mensajes--correos)
2. [Procesamiento](#2-procesamiento)
3. [Clientes (descuentos)](#3-clientes-descuentos)
4. [Ofertas](#4-ofertas)
5. [Reglas de automatización](#5-reglas-de-automatización)
6. [Gmail](#6-gmail)

---

## 1. Mensajes / Correos

### Listar todos los mensajes
```bash
GET /api/messages

# Respuesta:
[
  {
    "id": "msg-001",
    "gmail_id": null,
    "casilla_origen": "casilla@distribuidora-demo.example",
    "remitente_nombre": "Juan García",
    "remitente_email": "juan@cliente.com",
    "asunto": "Necesito presupuesto",
    "cuerpo": "Quiero 50 kg de yogur natural...",
    "fecha": "2026-09-14T10:30:00Z",
    "classification": {
      "categoria": "cotizacion",
      "urgencia": "normal",
      "datos_extraidos": [
        { "cantidad": "50", "unidad": "kg", "producto": "yogur natural" }
      ]
    },
    "routing_sugerido": "Ventas",
    "draft": {
      "texto": "Hola Juan, buen día.\n\nConfirmamos disponibilidad de 50 kg...",
      "texto_editado": null,
      "estado": "pendiente",
      "automatico": false,
      "regla_aplicada": null
    }
  }
]
```

### Obtener detalle de un mensaje
```bash
GET /api/messages/msg-001

# Respuesta: mismo objeto que arriba
```

### Agregar un correo de prueba (sin procesar)
```bash
POST /api/messages
Content-Type: application/json

{
  "remitente_nombre": "María López",
  "remitente_email": "maria@hotel.com",
  "asunto": "Reclamo: falta queso en ayer",
  "cuerpo": "Ayer hizo mucho calor y los quesos llegaron blandos. No los pudimos vender.",
  "casilla_origen": "casilla@distribuidora-demo.example"
}

# Respuesta: 201 Created
{
  "id": "msg-002",
  "classification": null,
  "draft": null,
  "...": "..."
}
```

---

## 2. Procesamiento

### Procesar un mensaje (clasificar + generar borrador)
```bash
POST /api/messages/msg-001/process

# Respuesta: mensaje procesado con classification + draft
{
  "id": "msg-001",
  "classification": {
    "categoria": "reclamo",
    "urgencia": "alta",
    "datos_extraidos": []
  },
  "routing_sugerido": "Depósito / Calidad",
  "draft": {
    "texto": "Hola María, buen día.\n\nLamentamos lo ocurrido con el pedido...",
    "estado": "pendiente",
    "automatico": false
  }
}
```

### Aprobar un borrador (sin edición)
```bash
POST /api/messages/msg-001/draft/approve
Content-Type: application/json

{}

# Respuesta: mensaje actualizado con draft.estado = "enviado"
{
  "draft": {
    "texto": "Hola María...",
    "texto_editado": null,
    "estado": "enviado",
    "automatico": false
  }
}
```

### Aprobar editando el borrador
```bash
POST /api/messages/msg-001/draft/approve
Content-Type: application/json

{
  "texto_editado": "Hola María, buen día.\n\nLamentamos lo ocurrido. Nuestro jefe de almacén revisará el pedido mañana a primera hora para darte una solución.\n\nSaludos,\nDistribuidora Demo"
}

# Respuesta:
{
  "draft": {
    "texto": "Hola María...",
    "texto_editado": "Hola María, buen día...",
    "estado": "enviado",
    "automatico": false
  }
}
```

### Rechazar un borrador
```bash
POST /api/messages/msg-001/draft/reject
Content-Type: application/json

{}

# Respuesta: mensaje con draft.estado = "rechazado"
{
  "draft": {
    "texto": "Hola María...",
    "estado": "rechazado",
    "automatico": false
  }
}
```

---

## 3. Clientes (descuentos)

### Listar clientes con descuentos
```bash
GET /api/clientes

# Respuesta:
[
  {
    "id": "cliente-001",
    "remitente_email": "juan@cliente.com",
    "nombre": "Juan García",
    "descuento_pct": 15,
    "cliente_desde": "2024-01-15",
    "notas": "Cliente VIP, 20 años en la ruta"
  },
  {
    "id": "cliente-002",
    "remitente_email": "maria@hotel.com",
    "nombre": "María López",
    "descuento_pct": 10,
    "cliente_desde": "2025-06-01",
    "notas": ""
  }
]
```

### Crear o actualizar descuento de un cliente
```bash
PUT /api/clientes/juan@cliente.com
Content-Type: application/json

{
  "nombre": "Juan García",
  "descuento_pct": 20,
  "cliente_desde": "2024-01-15",
  "notas": "Aumenté descuento a 20% por volumen"
}

# Respuesta: 200 OK
{
  "id": "cliente-001",
  "remitente_email": "juan@cliente.com",
  "nombre": "Juan García",
  "descuento_pct": 20,
  "cliente_desde": "2024-01-15",
  "notas": "Aumenté descuento a 20% por volumen"
}
```

### Eliminar descuento de un cliente
```bash
DELETE /api/clientes/juan@cliente.com

# Respuesta: 204 No Content (sin body)
```

---

## 4. Ofertas

### Listar ofertas
```bash
GET /api/ofertas

# Respuesta:
[
  {
    "id": "oferta-001",
    "nombre": "Black Friday 2026",
    "descripcion": "Descuento en lácteos",
    "descuento_pct": 25,
    "activa": true
  },
  {
    "id": "oferta-002",
    "nombre": "Liquidación Verano",
    "descripcion": "Todo debe irse",
    "descuento_pct": 30,
    "activa": false
  }
]
```

### Crear oferta nueva
```bash
POST /api/ofertas
Content-Type: application/json

{
  "nombre": "San Valentín 2027",
  "descripcion": "Para el sector gastronómico",
  "descuento_pct": 18,
  "activa": true
}

# Respuesta: 201 Created
{
  "id": "oferta-003",
  "nombre": "San Valentín 2027",
  "descripcion": "Para el sector gastronómico",
  "descuento_pct": 18,
  "activa": true
}
```

### Activar/desactivar oferta
```bash
PUT /api/ofertas/oferta-002
Content-Type: application/json

{
  "activa": true
}

# Respuesta:
{
  "id": "oferta-002",
  "nombre": "Liquidación Verano",
  "descripcion": "Todo debe irse",
  "descuento_pct": 30,
  "activa": true
}
```

### Editar oferta completa
```bash
PUT /api/ofertas/oferta-001
Content-Type: application/json

{
  "nombre": "Black Friday 2026 Extended",
  "descripcion": "Extendido hasta fin de mes",
  "descuento_pct": 22,
  "activa": true
}

# Respuesta: oferta actualizada
```

### Eliminar oferta
```bash
DELETE /api/ofertas/oferta-002

# Respuesta: 204 No Content
```

---

## 5. Reglas de automatización

### Listar reglas
```bash
GET /api/reglas

# Respuesta:
[
  {
    "id": "regla-001",
    "remitente_email": "automatico@proveedor.com",
    "categoria_forzada": "seguimiento",
    "auto_enviar": true,
    "categorias": ["seguimiento"],
    "nota": "Proveedor logístico automatizado"
  },
  {
    "id": "regla-002",
    "remitente_email": "@empresa-grande.com",
    "categoria_forzada": "cotizacion",
    "auto_enviar": false,
    "categorias": [],
    "nota": "Empresa grande: siempre cotizacion pero revisar antes"
  }
]
```

### Crear regla
```bash
POST /api/reglas
Content-Type: application/json

{
  "remitente_email": "automatico@logistica.com",
  "categoria_forzada": "seguimiento",
  "auto_enviar": true,
  "categorias": ["seguimiento"],
  "nota": "Logística: solo auto-enviar seguimientos"
}

# Respuesta: 201 Created
{
  "id": "regla-003",
  "remitente_email": "automatico@logistica.com",
  "categoria_forzada": "seguimiento",
  "auto_enviar": true,
  "categorias": ["seguimiento"],
  "nota": "Logística: solo auto-enviar seguimientos"
}
```

### Crear regla simple (solo forzar categoría, no auto-enviar)
```bash
POST /api/reglas
Content-Type: application/json

{
  "remitente_email": "@distribuidora-asociada.com",
  "categoria_forzada": "cotizacion",
  "auto_enviar": false,
  "nota": "Asociada: cotizaciones, pero revisar"
}

# Respuesta: regla creada
```

### Crear regla de auto-envío selectivo
```bash
POST /api/reglas
Content-Type: application/json

{
  "remitente_email": "soporte@delivery.com",
  "auto_enviar": true,
  "categorias": ["seguimiento", "administrativo"],
  "nota": "Delivery: solo auto-enviar seguimientos y admin"
}

# Respuesta: si no hay categorias forzadas, clasifica normal pero auto-envía si encaja
```

### Actualizar regla
```bash
PUT /api/reglas/regla-001
Content-Type: application/json

{
  "auto_enviar": false
}

# Respuesta: regla actualizada
```

### Eliminar regla
```bash
DELETE /api/reglas/regla-003

# Respuesta: 204 No Content
```

---

## 6. Gmail

### Obtener estado (conectado o no)
```bash
GET /api/gmail/status

# Respuesta si NO está conectado:
{
  "conectado": false,
  "email": null,
  "credenciales_configuradas": false
}

# Respuesta si SÍ está conectado:
{
  "conectado": true,
  "email": "casilla@distribuidora-demo.example",
  "credenciales_configuradas": true
}
```

### Iniciar flujo de autenticación
```bash
GET /api/gmail/auth

# Respuesta: 302 Redirect a Google Consent Screen
# (se hace en el navegador, no con curl)
```

**En el navegador:**
```javascript
// El panel lo hace automáticamente con:
window.location.href = '/api/gmail/auth';
```

### Callback de Google (automático)
```
GET /api/gmail/oauth/callback?code=4/abc123...

# Respuesta: 302 Redirect a /index.html?gmail=conectado
# (Google redirige al navegador después del login)
```

### Sincronizar correos nuevos
```bash
POST /api/gmail/sync
Content-Type: application/json

{}

# Respuesta:
{
  "importados": 3
}

# Esto significa que trajo 3 correos nuevos, los procesó
# (clasificó + generó borrador si corresponde) y los puso
# en la bandeja del panel.
```

### Desconectar Gmail
```bash
POST /api/gmail/disconnect
Content-Type: application/json

{}

# Respuesta: 204 No Content
# Se olvida el token, hay que reconectar si quieren sincronizar de nuevo
```

---

## EJEMPLOS CON CURL

### Listar mensajes
```bash
curl -X GET http://localhost:3001/api/messages
```

### Procesar un mensaje
```bash
curl -X POST http://localhost:3001/api/messages/msg-001/process \
  -H "Content-Type: application/json"
```

### Crear cliente con descuento
```bash
curl -X PUT http://localhost:3001/api/clientes/juan@cliente.com \
  -H "Content-Type: application/json" \
  -d '{
    "nombre": "Juan García",
    "descuento_pct": 15,
    "cliente_desde": "2024-01-15"
  }'
```

### Con autenticación (si PANEL_PASSWORD está configurado)
```bash
curl -X GET http://localhost:3001/api/messages \
  -H "Authorization: Basic OnBhc3N3b3JkMTIz"
  
# Donde "OnBhc3N3b3JkMTIz" es base64(":password123")
# Genera con: echo -n ":password123" | base64
```

---

## EJEMPLOS CON JAVASCRIPT (en el panel)

### Listar mensajes
```javascript
async function cargarMensajes() {
  const res = await fetch('/api/messages');
  const mensajes = await res.json();
  console.log(mensajes);
}
```

### Procesar un mensaje
```javascript
async function procesarMensaje(messageId) {
  const res = await fetch(`/api/messages/${messageId}/process`, {
    method: 'POST'
  });
  const mensaje = await res.json();
  console.log(mensaje);
}
```

### Aprobar un borrador
```javascript
async function aprobar(messageId, textoEditado = null) {
  const res = await fetch(`/api/messages/${messageId}/draft/approve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ texto_editado: textoEditado })
  });
  const mensaje = await res.json();
  console.log(mensaje);
}
```

### Crear cliente con descuento
```javascript
async function crearCliente() {
  const res = await fetch('/api/clientes/nuevo@cliente.com', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      nombre: "Nuevo Cliente",
      descuento_pct: 20,
      cliente_desde: "2026-09-14"
    })
  });
  const cliente = await res.json();
  console.log(cliente);
}
```

### Sincronizar Gmail
```javascript
async function sincronizarGmail() {
  const res = await fetch('/api/gmail/sync', {
    method: 'POST'
  });
  const resultado = await res.json();
  console.log(`Importados ${resultado.importados} correos`);
}
```

---

## CÓDIGOS HTTP ESPERADOS

| Código | Significado | Ejemplo |
|---|---|---|
| 200 | OK (datos devueltos) | GET /api/messages |
| 201 | Created (recurso creado) | POST /api/ofertas |
| 204 | No Content (OK, sin body) | DELETE /api/clientes/... |
| 302 | Redirect (Gmail auth) | GET /api/gmail/auth |
| 400 | Bad Request (falta campo) | PUT /api/clientes/... sin descuento_pct |
| 404 | Not Found (recurso no existe) | GET /api/messages/id-inexistente |
| 500 | Server Error (falló algo interno) | Si falla el LLM y no hay fallback |

---

## FLUJO TÍPICO EN EL PANEL

1. **Startup:** GET `/api/messages` → cargar bandeja
2. **Click en un correo sin procesar:** POST `/api/messages/{id}/process`
3. **Revisar borrador en el panel:** el JS lo muestra
4. **Click "Aprobar" (sin editar):** POST `/api/messages/{id}/draft/approve`
5. **O "Editar" + "Aprobar":** POST con `texto_editado`
6. **O "Rechazar":** POST `/api/messages/{id}/draft/reject`
7. **Configuración:** GET `/api/clientes`, `/api/ofertas`, `/api/reglas`
8. **Crear cliente:** PUT `/api/clientes/{email}` con los datos
9. **Gmail:** GET `/api/gmail/status`, POST `/api/gmail/sync`

---

**Fin. Con esto tenés todos los endpoints documentados con ejemplos reales.**
