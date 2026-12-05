/**
 * FEAT-233 — La línea de imagen: `pideCambio` (D1) reconoce los pedidos de cambio que `pideImagen` no contaba, y
 * `pideImagen`, el detector estricto que decide los hilos con contenido de afuera, no cambia.
 *
 * Los 11 mensajes son los de la tanda de Alya del 2026-12-04, donde el alma contó la edición sin escribir la línea.
 */
require('./lib/home-falso').asegurarHomeFalso();
const { check, group, report } = require('./lib/assert');
const { pideImagen, pideCambio } = require('../mcp-server/almas/pide-imagen.js');

const TANDA = [
  'Bien primero en la imagen. vamos a colocar un ornamentacion con forma de una flor roja, sobre el cabello, del lado izquierdo.',
  'ahora que la tasa, la que esta en la mesa(la mas cercana al personaje), sea de color roja, no debemos afectar el plato ni el diseño de la tasa.',
  'puedes generar el retoque',
  'para finalizar cambiamos los guantes del personaje a color rojo.',
  'mmm bien reinicio mental, vamos a probar de nuevo, cambia el color de la flor roja a azul, intentemos no cambiar nada mas',
  'Bien ahora, cambia el color de la tasa (la que esta en frente del personaje) a color rojo, solo la tasa, no el plato.',
  'Retoca ambos guantes, que sean de color rojo',
  'Retoca la tasa, que sea de color roja.',
  'Bien sobre  la imagen #119 cambia la taza de la mesa roja, solo la taza, no el plato.',
  'Ahora edita los guantes del personaje, que sean rojos',
  'Ahora edita los guantes del personaje (esta vez sobre la #29 que es la original), que sean rojos'
];
const OTROS_SI = [
  'quiero que retoques la taza',
  'quiero que me la retoques',
  '¿me retocás la taza?',
  '¿me editás la foto?',
  '¿Retocás la taza?',
  'sobre la #29 generá la variante de noche',
  'con la #29 generala de nuevo',
  'haceme una edición con la taza roja',
  'edita la #46 a ver que sale',
  'Me parece bien tu propuesta, puedes generar la edición',
  'Bien ahora editemos esta imagen, cambiemos por un cielo nocturno con luna llena'
];
const NO = [
  'Cambiamos el color y quedó genial.',
  'El retoque quedó genial.',
  'Este color me encanta.',
  'Quiero que generes un resumen del hilo.',
  'Cambiá el texto del mail.',
  'Cambiamos el plan.',
  'cambiemos el tema',
  'Retocamos la taza y quedó genial.',
  'Los retoques quedaron geniales.',
  'las líneas generales del dibujo',
  'esto genera la duda de siempre',
  'Me encanta que la taza sea de color rojo.',
  'Retocá el texto del mail',
  'cambiamos de tema',
  'editá el texto del mail',
  'generá un resumen',
  'puedes generar el informe',
  'no lo retoques',
  '¿qué te parece la idea?',
  'hola, cómo estás'
];
// Lo que `pideImagen` decía antes de FEAT-233, con y sin `respondeImagen` (no cambia).
const ANTES = [5, 6].map((n) => TANDA[n - 1]);

group('pideCambio: los pedidos de la tanda', () => {
  for (const t of TANDA) check(`«${t.slice(0, 50)}…»`, pideCambio(t) === true);
  for (const t of OTROS_SI) check(`«${t.slice(0, 50)}»`, pideCambio(t) === true);
});

group('pideCambio: lo que no es un pedido', () => {
  for (const t of NO) check(`«${t}» no`, pideCambio(t) === false);
});

group('pideImagen no cambia', () => {
  check('sin respondeImagen: ninguno de la tanda', TANDA.every((t) => !pideImagen(t)));
  check('con respondeImagen: solo los dos que ya detectaba', TANDA.filter((t) => pideImagen(t, { respondeImagen: true })).join('|') === ANTES.join('|'));
  // «Cambiá …» al abrir la cláusula ya lo contaba `pideImagen` con `respondeImagen` (FEAT-213): no es de FEAT-233.
  check('los negativos, como antes', NO.every((t) => !pideImagen(t)) && NO.filter((t) => pideImagen(t, { respondeImagen: true })).join() === 'Cambiá el texto del mail.');
});

report();
