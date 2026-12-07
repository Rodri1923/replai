// Carga datos ficticios en la "base de datos" (store.json), simulando lo que
// en producción traería el servicio de sync de Gmail más la configuración
// comercial que carga el dueño de Distribuidora Demo. Sirve para probar todo el
// pipeline (clasificar → generar borrador → aprobar/auto-enviar) sin
// necesidad de credenciales de Gmail todavía.

const { replaceAllMessages, replaceAllClientes, replaceAllOfertas, replaceAllReglas } = require("../db");

const mensajesFicticios = [
  {
    id: "m1",
    casilla_origen: "casilla@distribuidora-demo.example",
    remitente_nombre: "Lucía Ejemplo",
    remitente_email: "cliente.restaurante@ejemplo.example",
    asunto: "Consulta pedido para el fin de semana",
    cuerpo:
      "Hola, buen día. Necesitamos precio de 10 kg de muzzarella Marca A y 5 kg de jamón cocido Marca B para el fin de semana, tenemos un evento el sábado. ¿Nos confirman disponibilidad y entrega para el viernes?",
    fecha: "2026-09-11T09:05:00-03:00",
    classification: null,
    draft: null,
  },
  {
    id: "m2",
    casilla_origen: "casilla@distribuidora-demo.example",
    remitente_nombre: "Recepción Hotel Uno",
    remitente_email: "recepcion@hotel-uno.example",
    asunto: "Problema con el pedido de ayer",
    cuerpo:
      "El pedido de ayer llegó con la caja de fiambres sin frío, algunos productos parecen haber roto la cadena de frío. Necesitamos que lo revisen urgente.",
    fecha: "2026-09-11T08:41:00-03:00",
    classification: null,
    draft: null,
  },
  {
    id: "m3",
    casilla_origen: "casilla@distribuidora-demo.example",
    remitente_nombre: "Almacén Ejemplo",
    remitente_email: "almacen@ejemplo.example",
    asunto: "Reparto de esta semana",
    cuerpo:
      "¿Cómo va el seguimiento del reparto de esta semana? Nos estamos quedando con poco stock, quisiéramos confirmar cuándo pasa el camión.",
    fecha: "2026-09-11T08:22:00-03:00",
    classification: null,
    draft: null,
  },
  {
    id: "m4",
    casilla_origen: "casilla@distribuidora-demo.example",
    remitente_nombre: "Hotel Dos",
    remitente_email: "compras@hotel-dos.example",
    asunto: "Nuevo proveedor - lista de precios",
    cuerpo:
      "Estamos evaluando cambiar de proveedor de fiambres y quesos. ¿Nos pueden mandar lista de precios y marcas que manejan?",
    fecha: "2026-09-11T08:03:00-03:00",
    classification: null,
    draft: null,
  },
  {
    id: "m5",
    casilla_origen: "casilla@distribuidora-demo.example",
    remitente_nombre: "Estudio Contable Ejemplo",
    remitente_email: "contacto@estudio-contable.example",
    asunto: "Liquidación de IVA - septiembre",
    cuerpo: "Les reenviamos la liquidación de IVA del mes para su archivo contable.",
    fecha: "2026-09-11T07:20:00-03:00",
    classification: null,
    draft: null,
  },
  {
    id: "m6",
    casilla_origen: "casilla@distribuidora-demo.example",
    remitente_nombre: "Promociones Exclusivas",
    remitente_email: "noreply@ofertasmayoristas-web.com",
    asunto: "¡GANE un viaje! Haga click acá para su oferta exclusiva",
    cuerpo: "Usted fue seleccionado para una oferta exclusiva. Haga click en el siguiente enlace para reclamar su premio. Para dejar de recibir estos correos, unsubscribe acá.",
    fecha: "2026-09-11T06:50:00-03:00",
    classification: null,
    draft: null,
  },
];

// Condición comercial ya negociada con cada cliente — el borrador de una
// cotización la menciona solo, sin que el vendedor tenga que acordarse.
const clientesFicticios = [
  {
    remitente_email: "compras@hotel-dos.example",
    nombre: "Hotel Dos",
    descuento_pct: 10,
    cliente_desde: "2024",
    notas: "Cliente nuevo, está comparando proveedores — no subir el descuento sin autorización.",
  },
  {
    remitente_email: "recepcion@hotel-uno.example",
    nombre: "Hotel Uno",
    descuento_pct: 25,
    cliente_desde: "2019",
    notas: "Cliente de muchos años, alto volumen mensual.",
  },
];

// Promociones generales, no atadas a un cliente puntual.
const ofertasFicticias = [
  {
    id: "of-fiambres-temporada",
    nombre: "Combo fiambres de temporada",
    descripcion: "10% adicional en fiambres Marca A comprando más de 10 kg.",
    descuento_pct: 10,
    activa: true,
  },
];

// Reglas de automatización por remitente. auto_enviar salta la aprobación
// humana para ese remitente — se activa a propósito, caso por caso, nunca
// por defecto (ver las notas internas del proyecto).
const reglasFicticias = [
  {
    id: "regla-almacen-seguimiento",
    remitente_email: "almacen@ejemplo.example",
    categorias: ["seguimiento"],
    categoria_forzada: null,
    auto_enviar: true,
    nota: "Cliente de confianza: solo pregunta por el reparto semanal, se responde solo.",
  },
];

replaceAllMessages(mensajesFicticios);
replaceAllClientes(clientesFicticios);
replaceAllOfertas(ofertasFicticias);
replaceAllReglas(reglasFicticias);
console.log(
  `Cargados ${mensajesFicticios.length} mensajes, ${clientesFicticios.length} clientes con descuento, ` +
    `${ofertasFicticias.length} oferta(s) y ${reglasFicticias.length} regla(s) de automatización en store.json`
);
