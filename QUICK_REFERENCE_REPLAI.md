# ReplAI — Quick Reference / Cheat Sheet

Una guía rápida para tareas comunes sin tener que leer todo el manual.

---

## ARRANCAR EN LOCAL (primeras 2 veces)

```bash
cd /ruta/al/proyecto/ReplAI

# 1. Instalar dependencias (solo primera vez)
npm install

# 2. Cargar datos ficticios (solo primera vez o si quieres reset)
npm run seed

# 3. Arrancar servidor
npm start

# 4. Abrir panel en navegador
# http://localhost:3001/index.html
```

---

## CONECTAR GMAIL (PILOTO)

**Prerequisito:** Credenciales en Google Cloud Console (lo hace quien administra el proyecto de Google Cloud)

```bash
# 1. Copiar .env.example a .env
cp .env.example .env

# 2. Editar .env y llenar:
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
GOOGLE_REDIRECT_URI=http://localhost:3001/api/gmail/oauth/callback
# (También ANTHROPIC_API_KEY si queres LLM real)

# 3. Reiniciar servidor
npm start

# 4. En el panel: [Configuración] → [GMAIL] → [Conectar Gmail]
# → Se abre pantalla de consentimiento de Google
# → Autorizas → Vuelve al panel diciendo "Conectado como correos@..."

# 5. Click en [Sincronizar ahora] para traer correos reales
```

---

## AGREGAR UN CLIENTE CON DESCUENTO

**En el panel:**
```
[CONFIGURACIÓN] → [CLIENTES]
  ↓
[+ Agregar cliente]
  ↓
Email: juan@cliente.com
Nombre: Juan García
Descuento: 15
Cliente desde: 2024-01-15
Notas: (opcional)
  ↓
[Guardar]
```

**Si lo haces desde código/curl:**
```bash
curl -X PUT http://localhost:3001/api/clientes/juan@cliente.com \
  -H "Content-Type: application/json" \
  -d '{
    "nombre": "Juan García",
    "descuento_pct": 15,
    "cliente_desde": "2024-01-15",
    "notas": ""
  }'
```

---

## CREAR UNA OFERTA

**En el panel:**
```
[CONFIGURACIÓN] → [OFERTAS]
  ↓
[+ Agregar oferta]
  ↓
Nombre: Black Friday 2026
Descripción: Descuento en lácteos
Descuento: 25
Activa: ✓
  ↓
[Guardar]
```

**Nota:** Las ofertas solo aparecen en los borradores de COTIZACIONES si están marcadas como activas.

---

## DEFINIR AUTO-ENVÍO (regla de automatización)

**Caso:** Quiero que los correos de "seguimiento" de `automatico@logistica.com` se envíen solos sin revisión.

**En el panel:**
```
[CONFIGURACIÓN] → [REGLAS DE AUTOMATIZACIÓN]
  ↓
[+ Agregar regla]
  ↓
Remitente email: automatico@logistica.com
Categoría forzada: seguimiento
Auto-enviar: ✓
Categorías permitidas: seguimiento
Nota: Logística: auto-enviar seguimientos
  ↓
[Guardar]
```

**Resultado:**
- Cualquier correo de `automatico@logistica.com` se clasifica como "seguimiento" (forzado)
- Se genera borrador automáticamente
- Se envía sin pasar por el panel (estado = "enviado", automatico = true)
- Aparece en el panel con badge "Automático" para auditoría

---

## VER LO QUE PASÓ (bandeja del panel)

```
Abre: http://localhost:3001/index.html

Verás una lista de correos con:
├─ De: (nombre + email)
├─ Asunto
├─ Tag: [categoría en color]
├─ Borrador (si se generó)
├─ Estado: Pendiente | Enviado | Rechazado
└─ Botones: [Procesar] [Aprobar] [Rechazar] [Editar]

Cómo leer estados:
• Pendiente = esperando tu aprobación en el panel
• Enviado = ya aprobado (o auto-enviado, véase badge)
• Rechazado = descartado, no se envía
• Automático = se envió por regla, sin revisión (badge verde)
```

---

## PROCESAR UN CORREO (clasificar + generar borrador)

**En el panel:**
```
1. Selecciona un correo "sin procesar" (no tiene tag aún)
2. Click [Procesar] o botón equivalente
3. Espera 2-3 segundos (si hay LLM, tarda más; si es reglas, instantáneo)
4. El correo se clasifica (aparece tag) y genera borrador
```

**Si lo haces desde curl:**
```bash
curl -X POST http://localhost:3001/api/messages/msg-001/process \
  -H "Content-Type: application/json"

# Respuesta:
{
  "classification": { "categoria": "cotizacion", "urgencia": "normal", ... },
  "draft": { "texto": "Hola Juan...", "estado": "pendiente", ... }
}
```

---

## REVISAR / EDITAR UN BORRADOR

**En el panel:**
```
1. Localizas el mensaje con borrador (estado "Pendiente")
2. Ves el texto del borrador en un área
3. Opciones:
   a. Si está bien: click [Aprobar]
   b. Si quieres cambiar: editas el textarea, luego [Aprobar]
   c. Si está mal: click [Rechazar]
```

**Aprobar sin editar:**
```bash
curl -X POST http://localhost:3001/api/messages/msg-001/draft/approve \
  -H "Content-Type: application/json" \
  -d '{}'
```

**Aprobar editando:**
```bash
curl -X POST http://localhost:3001/api/messages/msg-001/draft/approve \
  -H "Content-Type: application/json" \
  -d '{
    "texto_editado": "Hola Juan, buen día.\n\nAcá va mi versión mejorada..."
  }'
```

---

## RECHAZAR UN BORRADOR

**En el panel:**
```
Click [Rechazar]
↓
El estado pasa a "Rechazado"
↓
No se envía nada, puedes revisarlo después
```

**Desde curl:**
```bash
curl -X POST http://localhost:3001/api/messages/msg-001/draft/reject \
  -H "Content-Type: application/json" \
  -d '{}'
```

---

## AGREGAR UN CORREO DE PRUEBA

**En el panel:**
```
(Actualmente no está en la UI, necesita código)
```

**Desde curl:**
```bash
curl -X POST http://localhost:3001/api/messages \
  -H "Content-Type: application/json" \
  -d '{
    "remitente_nombre": "María López",
    "remitente_email": "maria@hotel.com",
    "asunto": "Reclamo: quesos blandos",
    "cuerpo": "Ayer llegaron blandos por el calor, no los vendimos.",
    "casilla_origen": "casilla@distribuidora-demo.example"
  }'
```

---

## CONFIGURAR CONTRASEÑA (para producción)

**Para que no cualquiera entre al panel:**

```bash
# 1. Editar .env y agregar:
PANEL_PASSWORD=micontraseña123

# 2. Reiniciar servidor
npm start

# 3. Acceso al panel:
# http://user:micontraseña123@localhost:3001/index.html
# O el navegador pide contraseña automáticamente
```

---

## ACTIVAR LLM REAL (Claude)

**Prerequisito:** Tener API key de Anthropic (https://console.anthropic.com)

```bash
# 1. Editar .env:
ANTHROPIC_API_KEY=sk-ant-v0-...

# 2. Reiniciar servidor
npm start

# 3. Ahora:
#    • La clasificación usará Claude (mucho mejor que reglas)
#    • La generación de borrador usará Claude (más natural)
#    • Los borradores mencionarán descuentos/ofertas mejor
```

**Costo:** ~USD 0.001–0.01 por correo procesado (muy barato)

---

## RESETEAR TODO A DATOS FICTICIOS

```bash
npm run seed
npm start
```

**Cuidado:** Borra TODOS los mensajes, clientes, ofertas y reglas que hayas cargado y vuelve a cargar los 6 ficticios. Solo hacerlo si quieres empezar de cero.

---

## FLUJO TÍPICO DE UN DÍA

### Para el vendedor (usa el panel):
```
09:00  Abre http://localhost:3001/index.html

09:05  Sincroniza Gmail: [Configuración] → [Gmail] → [Sincronizar ahora]
       (Si no tienes Gmail conectado, saltea este paso)

09:10  Procesa correos nuevos: ve la bandeja con las entradas
       • Clickea [Procesar] en cada uno

09:15  Revisa borradores generados:
       • Aprueba los que están bien
       • Edita + aprueba los que necesitan ajuste
       • Rechaza los que están mal

10:00  Descubre que un cliente importante sale muchas veces
       → Crea descuento: [Configuración] → [Clientes]

11:00  Carga una oferta especial:
       → [Configuración] → [Ofertas] → [+ Agregar]

18:00 Quiere automatizar seguimientos de logística:
       → [Configuración] → [Reglas] → [+ Agregar]
       → Auto-enviar solo "seguimiento" de @logistica.com
```

### Para el developer (ustedes):
```
09:00  npm start

09:05  Edito código (classifier.js, drafter.js, etc)

09:15  Testeo en http://localhost:3001/index.html

09:30  Hago commit + Push a GitHub (rama de feature)

10:00  Abro PR, pido review a otro socio

14:00 Se aprueba el PR, merge a main

14:05 Deploy a staging / producción (en Hostinger o donde sea)
```

---

## TROUBLESHOOTING RÁPIDO

### El panel dice "Acceso restringido"
```
→ Olvidaste la contraseña o no configuraste PANEL_PASSWORD
→ Si .env tiene PANEL_PASSWORD=algo, necesitas autorización
→ Si local sin credenciales, borra PANEL_PASSWORD del .env
```

### Gmail no aparece en la UI
```
→ GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET no están en .env
→ O no tiene GOOGLE_REDIRECT_URI correcto
→ Verifica en Google Cloud Console que el OAuth esté configurado
```

### Los borradores no incluyen descuento
```
→ El cliente no está cargado (el email no coincide)
→ O la oferta está desactiva (requiere "activa": true)
→ O la categoría no es "cotizacion" (solo ahí se incluye contexto)
```

### Los correos no se clasifican bien
```
→ Si no tienes ANTHROPIC_API_KEY, usa las reglas por palabra clave
→ Estas son limitadas (ej. "cadena" choca con "cadena de frío")
→ Solución: agrega la API key, es barato y funciona mucho mejor
```

### Sincronizar Gmail trae 0 correos
```
→ No hay correos nuevos en INBOX desde el último sync
→ O está conectado a otra casilla de la esperada
→ Revisa [Configuración] → [GMAIL] → qué email aparece
```

### Borrador de cotización menciona "yogur" pero no incluye precio
```
→ Esto es esperado en MVP (no tenemos base de precios)
→ El borrador solo menciona "confirmamos disponibilidad"
→ El precio real lo agrega el vendedor editando, o va en un sistema separado
```

---

## ARCHIVOS IMPORTANTES PARA EDITAR

```
src/server.js
  • Puerto (ahora 3001)
  • Middleware de autenticación

src/services/classifier.js
  • Cambiar categorías
  • Ajustar LLM vs. reglas

src/services/drafter.js
  • Cambiar templates de borradores
  • Cambiar firma

src/services/pipeline.js
  • Cambiar reglas de derivación
  • Lógica de auto-envío

src/services/gmail.js
  • OAuth2, sincronización

public/index.html
  • UI del panel
  • Cambiar colores, layout

.env.example
  • Variables de entorno posibles
```

---

## COMANDOS ÚTILES

```bash
# Ver logs en vivo
npm start

# Reiniciar servidor (Ctrl+C, luego npm start)

# Limpiar node_modules (si algo se jode)
rm -rf node_modules package-lock.json
npm install

# Ver estructura del proyecto
ls -la src/

# Editar en VSCode
code .

# Hacer un commit
git add .
git commit -m "Descripción del cambio"
git push origin nombre-de-rama
```

---

## LINKS ÚTILES

| Recurso | URL |
|---|---|
| Panel local | http://localhost:3001/index.html |
| API REST | http://localhost:3001/api |
| Google Cloud Console | https://console.cloud.google.com |
| Anthropic Console | https://console.anthropic.com |

---

## CHECKLISTA ANTES DE PASAR A PRODUCCIÓN

- [ ] Hay ANTHROPIC_API_KEY configurada (no solo reglas)
- [ ] Hay PANEL_PASSWORD configurada
- [ ] Hay GOOGLE_CLIENT_ID/SECRET configuradas
- [ ] GOOGLE_REDIRECT_URI apunta al dominio real
- [ ] Se probó el flujo completo (sync → clasificar → borrador → aprobar)
- [ ] Se probó Gmail real (no solo ficticios)
- [ ] Se probó con un cliente real con descuento
- [ ] Hay al menos una oferta activa para probar
- [ ] Se probó una regla de auto-envío
- [ ] La base de datos (JSON) tiene respaldo
- [ ] Hay contrato de encargado de tratamiento (Ley 18.331)
- [ ] Se planificó cómo se verá la auditoría de auto-envíos

---

**Fin. Con esto tenés lo esencial para trabajar en ReplAI sin estar leyendo 50 páginas.**
