#!/usr/bin/env node
/**
 * BE-176 — Runner de la suite del bridge.
 *
 * Ejecuta cada `test/*.test.js` (o los del directorio que se le pase) en su
 * propio proceso, en orden alfabético. Cada archivo arma su propio entorno
 * temporal con `crearEntorno()`, así que no comparten estado entre grupos.
 *
 * BE-184 — Con el mismo límite por suite que `test/run.js` (LAGRANGE_TEST_LIMITE_S).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// BE-187 — Un home falso para toda la corrida (o el del runner de afuera, si viene): lo heredan las 19 suites, así
// también lo ven los módulos que una suite importa antes de llamar a `crearEntorno()`. Se borra al salir.
createRequire(import.meta.url)('../../test/lib/home-falso.js').asegurarHomeFalso();
const { limiteDeSuite, correrSuite, masLentas } = createRequire(import.meta.url)('../../scripts/correr-suite.js');

const dir = process.argv[2] ? path.resolve(process.argv[2]) : import.meta.dirname;
const archivos = fs.readdirSync(dir).filter((f) => f.endsWith('.test.js')).sort();
let limiteMs;
try { limiteMs = limiteDeSuite(process.env); } catch (err) { console.error(err.message); process.exit(1); }
let fallos = 0;
const tiempos = [];

for (const archivo of archivos) {
  console.log(`\n=== ${archivo} ===`);
  // BE-180 — El preflight de cuota no lanza agy real durante la suite del bridge.
  // FEAT-237 D3 — Y el buscador del archivo de las almas no llama a Go: la búsqueda léxica.
  const env = { ...process.env, LAGRANGE_SIN_REFRESCO_CUOTA: process.env.LAGRANGE_SIN_REFRESCO_CUOTA || '1', LAGRANGE_BUSCADOR: 'lexico' };
  const r = await correrSuite(path.join(dir, archivo), { env, limiteMs });
  tiempos.push([archivo, r.segundos]);
  if (r.codigo !== 0) {
    fallos += 1;
    console.error(`\nFALLÓ ${archivo} (${r.motivo})`);
  }
}

console.log(`\n${archivos.length - fallos}/${archivos.length} archivos en verde`);
if (tiempos.length) console.log(`Más lentas: ${masLentas(tiempos)}`);
process.exit(fallos ? 1 : 0);
