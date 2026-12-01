#!/usr/bin/env node
/**
 * BE-176 — Runner de la suite del bridge.
 *
 * Ejecuta cada `test/*.test.js` en su propio proceso, en orden alfabético. Cada
 * archivo arma su propio entorno temporal con `crearEntorno()`, así que no
 * comparten estado entre grupos.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const dir = import.meta.dirname;
const archivos = fs.readdirSync(dir).filter((f) => f.endsWith('.test.js')).sort();
let fallos = 0;
// BE-184 S0 -- MEDICION, no se mergea: la duracion de cada suite.
const duraciones = [];

for (const archivo of archivos) {
  console.log(`\n=== ${archivo} ===`);
  // BE-180 — El preflight de cuota no lanza agy real durante la suite del bridge.
  const env = { ...process.env, LAGRANGE_SIN_REFRESCO_CUOTA: process.env.LAGRANGE_SIN_REFRESCO_CUOTA || '1' };
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [path.join(dir, archivo)], { stdio: 'inherit', env });
  duraciones.push([archivo, (Date.now() - t0) / 1000]);
  if (r.status !== 0) {
    fallos += 1;
    console.error(`\nFALLÓ ${archivo} (exit ${r.status ?? 'señal'})`);
  }
}

console.log(`\n${archivos.length - fallos}/${archivos.length} archivos en verde`);
console.log('\n[S0] duraciones (s), de mayor a menor:');
for (const [f, s] of duraciones.sort((a, b) => b[1] - a[1])) console.log(`[S0] ${s.toFixed(1).padStart(7)}  ${f}`);
// A proposito: la puerta en rojo hace que la CI suba el log completo.
process.exit(1);
