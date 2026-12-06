'use strict';

/**
 * FEAT-236 (D4) — La etiqueta de imagen del alma: la sección `## Etiqueta de imagen` de su `alma.md` (una sola línea, por
 * ejemplo `alisa mikhailovna kujou (roshidere)`) y el nombre del título (`# Alya`). Sin ella, el refinador no sabía quién
 * era el alma y escribía su nombre de cinco formas distintas (FEAT-235 §7).
 *
 * El `alma.md` es del usuario, pero puede haber llegado de otra máquina: el nombre y la etiqueta se sanean y, si no pasan,
 * se ignoran (el motivo, a `log`). Van al refinador como datos, en el mensaje; en la consigna va solo la regla fija.
 */

const fs = require('node:fs');
const rutas = require('./rutas.js');
const { sanearParaInyeccion, hallazgosDeOrden } = require('./escaneo.js');

const TOPE_NOMBRE = 60;
const TOPE_ETIQUETA = 120;
const SECCION = /^##\s+etiqueta de imagen\s*$/i;

/** `{ texto }` o `{ motivo }`. Sin comillas dobles ni «»; el apóstrofo queda (`jeanne d'arc (fate)`). */
function limpiar(crudo, tope) {
  const t = sanearParaInyeccion(String(crudo || '')).replace(/["«»“”]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return { motivo: 'no tiene texto' };
  if (t.length > tope) return { motivo: `tiene más de ${tope} caracteres` };
  if (/\{\{|\}\}/.test(t)) return { motivo: 'trae {{ o }}' };
  if (hallazgosDeOrden(t).length) return { motivo: 'parece una orden' };
  return { texto: t };
}

/** La etiqueta sin el `(…)` final de la serie: el nombre para los perfiles que escriben oraciones. */
const nombreCompletoDe = (etiqueta) => etiqueta.replace(/\s*\([^()]*\)\s*$/, '').trim() || etiqueta;

/**
 * Del texto de un `alma.md`: `{ nombre, etiqueta, nombreCompleto }`, `null` si no tiene la sección, o `{ motivo }` si la
 * tiene y no vale.
 */
function deTexto(texto) {
  const lineas = String(texto || '').split(/\r?\n/);
  const i = lineas.findIndex((l) => SECCION.test(l.trim()));
  if (i < 0) return null;
  const cuerpo = [];
  for (let j = i + 1; j < lineas.length && !/^#/.test(lineas[j].trim()); j++) if (lineas[j].trim()) cuerpo.push(lineas[j]);
  if (cuerpo.length !== 1) return { motivo: cuerpo.length ? 'la sección «Etiqueta de imagen» tiene más de una línea' : 'la sección «Etiqueta de imagen» está vacía' };
  const etiqueta = limpiar(cuerpo[0], TOPE_ETIQUETA);
  if (etiqueta.motivo) return { motivo: `la etiqueta de imagen ${etiqueta.motivo}` };
  const titulo = lineas.find((l) => /^#\s+\S/.test(l.trim()));
  const nombre = limpiar(titulo ? titulo.trim().replace(/^#\s+/, '') : '', TOPE_NOMBRE);
  if (nombre.motivo) return { motivo: `el nombre del título ${nombre.motivo}` };
  return { nombre: nombre.texto, etiqueta: etiqueta.texto, nombreCompleto: nombreCompletoDe(etiqueta.texto) };
}

/** La de esa alma: `{ nombre, etiqueta, nombreCompleto }` o `null` (sin `alma.md`, sin la sección o si no vale). */
function etiquetaDeImagen(clave, { env = process.env, log = () => {} } = {}) {
  if (!clave) return null;
  let texto;
  try {
    texto = fs.readFileSync(rutas.rutasDe(clave, env).alma, 'utf8');
  } catch {
    return null;
  }
  const r = deTexto(texto);
  if (r && r.motivo) {
    log(`${r.motivo}: se ignora`);
    return null;
  }
  return r;
}

module.exports = { TOPE_NOMBRE, TOPE_ETIQUETA, deTexto, etiquetaDeImagen, nombreCompletoDe };
