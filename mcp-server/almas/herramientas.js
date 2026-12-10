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
  })
});

const NOMBRES = Object.freeze(Object.keys(HERRAMIENTAS));
/** Lo que se puede apagar en Ajustes: también las de S2, para que una config guardada valga en las dos versiones (R2, D1). */
const APAGABLES = Object.freeze([...NOMBRES, 'pedir_imagen', 'ver_imagen']);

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
 * lista no cambie en medio de un hilo y tire la caché.
 */
function tiposDeLaConfig(config) {
  const fuera = (config && config.almasHerramientasFuera) || [];
  const sinWeb = Boolean(config && config.almasWeb === 'apagada');
  return NOMBRES.filter((n) => !fuera.includes(n)).map((n) => HERRAMIENTAS[n].tipo).filter((t) => !(sinWeb && (t === 'web' || t === 'link')));
}

/** Las definiciones de esos tipos, como van en `tools`. */
const definicionesDe = (tipos) => NOMBRES.filter((n) => tipos.includes(HERRAMIENTAS[n].tipo)).map((n) => HERRAMIENTAS[n].definicion);

module.exports = { HERRAMIENTAS, NOMBRES, APAGABLES, MAX_CONSULTA, definida, nombreDeTipo, limpiarArgs, lineaDe, normalizarFuera, tiposDeLaConfig, definicionesDe };
