# Marca ReplAI

El símbolo es **el lazo que se cumple**: un trazo que vuelve sobre sí mismo —el
mensaje que entra— y se resuelve en una marca de aprobación —la respuesta que
sale revisada—. Dos tramos del mismo recorrido, una sola idea.

## Lo esencial

| | |
|---|---|
| **Color de marca** | `#0056D6` |
| **Tinta del nombre** | `#1A1D21` (la parte "Repl") |
| **Tamaño mínimo del símbolo** | 16 px |
| **Zona de resguardo** | Libre alrededor, la mitad del alto del símbolo |

El azul es el único color de la identidad. Convive a propósito con la paleta
cálida del panel: es lo que identifica al producto, no un color más de la
interfaz. Nunca se usa para estados (aprobado, error, urgente).

## Qué archivo usar

| Archivo | Para qué |
|---|---|
| `simbolo.svg` | El símbolo suelto. Usa `currentColor`, el color se define desde CSS |
| `lockup.svg` | Símbolo + nombre. Sitio web, propuestas, firma de correo |
| `simbolo-1000.png` | Símbolo en alta, fondo transparente, para cuando no se puede usar SVG |
| `lockup-2000.png` | Lockup en alta, para presentaciones y PDF |
| `avatar-1000.png` | Redes sociales: el símbolo en blanco sobre el círculo azul |
| `../favicon.svg` | Favicon del panel (ya enlazado en `index.html`) |
| `../favicon-16/32/48.png` | Respaldo para navegadores viejos |
| `../apple-touch-icon.png` | Cuando alguien guarda el panel en la pantalla de un iPhone |

## Dos cosas para tener en cuenta

**El favicon lleva el círculo relleno, el símbolo suelto no.** En la barra de
pestañas el logo compite con los favicons de todas las otras pestañas
abiertas, y una forma sólida se distingue mucho mejor que un trazo al aire.
En cualquier otro lugar va el símbolo solo.

**El nombre en `lockup.svg` está como texto, no como curvas.** En pantalla
funciona, pero antes de mandar algo a imprimir hay que abrir ese archivo en
Figma o Illustrator y convertir el texto a contornos — si no, el impresor va a
ver otra tipografía. El nombre está en Archivo semibold con el tracking un
poco cerrado.

## Si hay que rehacer un tamaño

Los PNG salieron de los SVG con Chrome en modo headless. Para regenerarlos o
sacar medidas nuevas, la forma más simple es abrir el SVG en
[Figma](https://figma.com) (gratis) y exportar al tamaño que haga falta, o
subir `../favicon.svg` a [realfavicongenerator.net](https://realfavicongenerator.net)
si hiciera falta el paquete completo de iconos para todas las plataformas.
