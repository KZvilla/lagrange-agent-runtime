'use strict';

/**
 * FEAT-242 D2 — Las herramientas de las almas: nombres, tipos, topes, lo que ve el modelo y su forma en texto. En un solo
 * lugar y sin dependencias: lo cargan `web-config.js` (y por él la puerta de agy), el hilo local, el bucle y el bot.
 *
 * `nombre` es lo que ve el modelo; `tipo`, lo que viaja hacia afuera del bucle (el bot, el diario, la v2 y Desktop): los
 * tipos de FEAT-172. `porTurno` y `porVuelta` son topes: el modelo pide dos `buscar_web` casi iguales juntas, antes de ver
 * nada (S0), y cada una es un lanzamiento de agy.
 */

const fn = (name, description, properties, required) => Object.freeze({
  type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } }
});

const MAX_CONSULTA = 300;
const MAX_URL = 2000;

const texto = (v, max) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
const numero = (v) => {
  const n = typeof v === 'string' && /^\s*r?\d{1,4}\s*$/i.test(v) ? Number(v.replace(/\D/g, '')) : v;
  return Number.isInteger(n) && n > 0 && n < 10000 ? n : null;
};
/** FEAT-242 D8 — Hasta 900 caracteres, cortados en una palabra: el tope de la línea `imagen:` (`bloque.MAX_IMAGEN`). */
const MAX_IMAGEN = 900;
const deImagen = (v) => {
  const t = texto(v, MAX_IMAGEN + 1);
  if (t.length <= MAX_IMAGEN) return t;
  const corte = t.lastIndexOf(' ');
  return (corte > MAX_IMAGEN / 2 ? t.slice(0, corte) : t.slice(0, MAX_IMAGEN)).trimEnd();
};
/** De qué parte un cambio: `'foto'`, `'anterior'` o los números; `null` si no se entiende. */
const desdeDe = (v) => {
  if (typeof v === 'string' && /^\s*(foto|anterior)\s*$/i.test(v)) return v.trim().toLowerCase();
  const crudos = Array.isArray(v) ? v : typeof v === 'string' ? v.match(/\d{1,6}/g) || [] : [v];
  const nums = [...new Set(crudos.map((x) => Number(typeof x === 'string' ? x.replace(/^\s*#?\s*/, '') : x)))].filter((n) => Number.isInteger(n) && n > 0 && n < 1000000);
  return nums.length ? nums.slice(0, 8) : null;
};
/** Lo primero que dice el resultado de un `pedir_imagen` aceptado: por esto se sabe, al releer el hilo, cuál se hizo. */
const ANOTADA = '[Anotada: la imagen se hace después de tu respuesta.';

const conConsulta = (a) => { const consulta = texto(a.consulta, MAX_CONSULTA); return consulta ? { consulta } : null; };

const HERRAMIENTAS = Object.freeze({
  buscar_memoria: Object.freeze({
    tipo: 'archivo', porTurno: 3, porVuelta: 3, falta: 'falta la consulta',
    limpiar: conConsulta,
    linea: (a) => `buscar: ${a.consulta}`,
    definicion: fn('buscar_memoria', 'Busca en tu archivo de recuerdos: lo que guardaste de charlas anteriores y ya no tenés a la vista. Usala si el usuario habla de algo que pasó antes y no lo recordás.',
      { consulta: { type: 'string', description: 'Palabras de lo que buscás.' } }, ['consulta'])
  }),
  buscar_web: Object.freeze({
    tipo: 'web', porTurno: 2, porVuelta: 1, falta: 'falta la consulta',
    limpiar: conConsulta,
    linea: (a) => `buscar-web: ${a.consulta}`,
    definicion: fn('buscar_web', 'Busca en internet. Para lo actual o lo que no sabés con seguridad. Una sola búsqueda por vez: mirá lo que trae antes de pedir otra. La consulta se le muestra al usuario. Devuelve resultados numerados (r1, r2…).',
      { consulta: { type: 'string', description: 'Hasta 12 palabras.' } }, ['consulta'])
  }),
  leer_link: Object.freeze({
    tipo: 'link', porTurno: 2, porVuelta: 2, falta: 'falta el número del resultado o el link',
    // Con los dos, gana el número: la URL de un resultado el alma no la ve entera.
    limpiar: (a) => {
      const resultado = numero(a.resultado);
      if (resultado) return { resultado };
      const url = texto(a.url, MAX_URL);
      const comoNumero = numero(url);
      return comoNumero ? { resultado: comoNumero } : url ? { url } : null;
    },
    linea: (a) => `leer-link: ${a.resultado ? `r${a.resultado}` : a.url}`,
    definicion: fn('leer_link', 'Lee una página entera: un resultado de buscar_web por su número, o un link que escribió el usuario.', {
      resultado: { type: 'integer', description: 'El número del resultado (3 para r3).' },
      url: { type: 'string', description: 'Un link que escribió el usuario, tal cual.' }
    }, [])
  }),
  // D8 — Una por respuesta: lo cuenta quien ejecuta, porque un rechazo se puede corregir. Los topes de acá son el techo.
  pedir_imagen: Object.freeze({
    tipo: 'imagen', porTurno: 4, porVuelta: 4, falta: 'falta `escena`, o `cambio` con `desde`',
    limpiar: (a) => {
      const escena = deImagen(a.escena);
      const cambio = deImagen(a.cambio);
      const conDesde = a.desde !== undefined && a.desde !== null && a.desde !== '' && !(Array.isArray(a.desde) && !a.desde.length);
      const desde = conDesde ? desdeDe(a.desde) : null;
      if (conDesde && !desde) return null;
      // Con `desde`, es un cambio aunque lo haya escrito en `escena`; un `cambio` sin `desde` sale de la última.
      if (desde || (cambio && !escena)) return cambio || escena ? { cambio: cambio || escena, desde: desde || 'anterior' } : null;
      return escena ? { escena } : null;
    },
    linea: (a) => (a.escena ? `imagen: ${a.escena}` : Array.isArray(a.desde) ? `imagen-desde ${a.desde.map((n) => `#${n}`).join(' ')}: ${a.cambio}` : `imagen-desde-${a.desde}: ${a.cambio}`),
    definicion: fn('pedir_imagen', 'Hace UNA imagen, que llega después de tu respuesta. Cuando el usuario te la pide, o cuando suma de verdad; nunca por costumbre. Para una nueva, `escena`: quién o qué, dónde, cómo se ve, el estilo y lo que no tiene que aparecer (quien la dibuja no lee esta charla ni ve tus otras imágenes). Para cambiar una que ya existe, `cambio` (solo lo que cambia, sin repetir lo que se conserva) y `desde`.', {
      escena: { type: 'string', description: 'La escena entera de una imagen nueva, en tus palabras.' },
      cambio: { type: 'string', description: 'Qué cambiar de una que ya existe.' },
      desde: { description: '"anterior" (la última de esta charla), "foto" (la que mandó el usuario en este mensaje) o los números de las tuyas, p. ej. [7].', anyOf: [{ type: 'string', enum: ['anterior', 'foto'] }, { type: 'array', items: { type: 'integer' } }] }
    }, [])
  }),
  ver_imagen: Object.freeze({
    tipo: 'ver-imagen', porTurno: 2, porVuelta: 2, falta: 'falta el número de la imagen',
    limpiar: (a) => {
      const n = typeof a.numero === 'string' && /^\s*#?\d{1,6}\s*$/.test(a.numero) ? Number(a.numero.replace(/\D/g, '')) : a.numero;
      return Number.isInteger(n) && n > 0 && n < 1000000 ? { numero: n } : null;
    },
    linea: (a) => `ver-imagen: #${a.numero}`,
    definicion: fn('ver_imagen', 'Mirás de nuevo una imagen tuya, por su número. Para contar cómo salió o compararla, si ya no la tenés a la vista.',
      { numero: { type: 'integer', description: 'El número de la imagen (7 para la #7).' } }, ['numero'])
  })
});

/** FEAT-242 S2 (H2) — Con `leer_link` apagada y la web prendida, buscar no reemplaza a leer: el alma lo tiene que saber. */
const SIN_LEER = 'No podés abrir páginas: leer links está apagado en Ajustes. Si el usuario te pasa un link, decíselo; una búsqueda trae fragmentos, no la página.';

const NOMBRES = Object.freeze(Object.keys(HERRAMIENTAS));
/** Lo que se puede apagar en Ajustes. */
const APAGABLES = NOMBRES;
/** Las de imágenes: solo existen como herramienta nativa, y solo si las imágenes están prendidas para esa alma. */
const DE_IMAGEN = Object.freeze(['imagen', 'ver-imagen']);

const definida = (nombre) => (typeof nombre === 'string' && Object.hasOwn(HERRAMIENTAS, nombre) ? HERRAMIENTAS[nombre] : null);
const nombreDeTipo = (tipo) => NOMBRES.find((n) => HERRAMIENTAS[n].tipo === tipo) || null;

/** Los argumentos con sus tipos y topes, o `null` si falta lo necesario (o la herramienta no existe). */
function limpiarArgs(nombre, args) {
  const h = definida(nombre);
  return h && args && typeof args === 'object' && !Array.isArray(args) ? h.limpiar(args) : null;
}

/** Cómo se lee ese pedido en un hilo en texto: la línea de FEAT-172. */
function lineaDe(nombre, args) {
  const h = definida(nombre);
  return h ? h.linea(args || {}) : '';
}

/** `['pedir_imagen', …]` sin repetidos y en orden fijo, o `undefined` si algo no es un nombre de la lista. */
function normalizarFuera(v) {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v) || v.some((n) => !APAGABLES.includes(n))) return undefined;
  return APAGABLES.filter((n) => v.includes(n));
}

/**
 * D5 — Los tipos que ofrece la config, siempre en el mismo orden: depende solo de los ajustes, nunca del turno, para que la
 * lista no cambie en medio de un hilo y tire la caché. `imagenes`: si están prendidas para esa alma en la config.
 */
function tiposDeLaConfig(config, { imagenes = false } = {}) {
  const fuera = (config && config.almasHerramientasFuera) || [];
  const sinWeb = Boolean(config && config.almasWeb === 'apagada');
  return NOMBRES.filter((n) => !fuera.includes(n)).map((n) => HERRAMIENTAS[n].tipo).filter((t) => !(sinWeb && (t === 'web' || t === 'link')) && (imagenes || !DE_IMAGEN.includes(t)));
}

/** Las definiciones de esos tipos, como van en `tools`. */
const definicionesDe = (tipos) => NOMBRES.filter((n) => tipos.includes(HERRAMIENTAS[n].tipo)).map((n) => {
  const d = HERRAMIENTAS[n].definicion;
  return n === 'buscar_web' && !tipos.includes('link') ? { ...d, function: { ...d.function, description: `${d.function.description} ${SIN_LEER}` } } : d;
});

/** D8 — Los argumentos de `pedir_imagen` en la forma de `bloque.parsearImagen`: de ahí en más corre el código de siempre. */
const imagenDeArgs = ({ escena, cambio, desde }) => ({
  texto: escena || cambio, desdeFoto: desde === 'foto', desdeAnterior: desde === 'anterior', ...(Array.isArray(desde) ? { nums: desde } : {})
});
/** La inversa, para un pedido que el alma escribió en texto (D4.6). */
const argsDeImagen = (l) => (l.nums || l.desdeFoto || l.desdeAnterior ? { cambio: l.texto, desde: l.nums || (l.desdeFoto ? 'foto' : 'anterior') } : { escena: l.texto });

module.exports = { HERRAMIENTAS, NOMBRES, APAGABLES, DE_IMAGEN, MAX_CONSULTA, MAX_IMAGEN, ANOTADA, SIN_LEER, imagenDeArgs, argsDeImagen, definida, nombreDeTipo, limpiarArgs, lineaDe, normalizarFuera, tiposDeLaConfig, definicionesDe };
