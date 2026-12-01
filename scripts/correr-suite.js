'use strict';
/**
 * BE-184 — Corre una suite de tests con un límite de tiempo.
 *
 * Una suite que no termina (un servidor abierto, un setInterval vivo, un hijo
 * que no muere) colgaba el runner hasta el timeout del job de la CI (60 min):
 * el job se cancelaba sin log y sin saber cuál fue. Acá, al pasarse del
 * límite, se mata el árbol entero. spawnSync + timeout no alcanza: en Windows
 * mata al hijo y a sus descendientes normales (el job object de libuv), pero
 * no a uno `detached`, y uno así con stdio heredado deja abierto el pipe de
 * gates.mjs. taskkill /T lo alcanza por el pid padre.
 *
 * LAGRANGE_TEST_LIMITE_S: segundos por suite; 0 = sin límite; vacío = el valor por defecto.
 */
const { spawn, spawnSync } = require('node:child_process');

const LIMITE_POR_DEFECTO_S = 300;
// setTimeout baja a 1 ms cualquier espera que no entra en 32 bits: mataría cada suite al arrancar.
const MAXIMO_MS = 2 ** 31 - 1;

function limiteDeSuite(env = process.env) {
  const crudo = String(env.LAGRANGE_TEST_LIMITE_S ?? '').trim();
  if (crudo === '') return LIMITE_POR_DEFECTO_S * 1000;
  const n = Number(crudo);
  if (!Number.isFinite(n) || n < 0 || n * 1000 > MAXIMO_MS) {
    throw new Error(`LAGRANGE_TEST_LIMITE_S inválido: «${crudo}» (segundos entre 0 y ${Math.floor(MAXIMO_MS / 1000)}; 0 = sin límite)`);
  }
  return n * 1000;
}

function matarArbol(hijo) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(hijo.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    hijo.kill('SIGKILL');
  }
}

function correrSuite(archivo, { env, limiteMs }) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let vencida = false;
    let listo = false;
    const terminar = (r) => {
      if (listo) return;
      listo = true;
      clearTimeout(reloj);
      resolve({ ...r, segundos: (Date.now() - t0) / 1000 });
    };
    const hijo = spawn(process.execPath, [archivo], { stdio: 'inherit', env });
    const reloj = limiteMs > 0 ? setTimeout(() => { vencida = true; matarArbol(hijo); }, limiteMs) : null;
    hijo.on('error', (err) => terminar({ codigo: 1, motivo: err.message }));
    hijo.on('exit', (code, signal) => {
      if (vencida) return terminar({ codigo: 1, motivo: `se pasó del límite de ${limiteMs / 1000} s` });
      terminar({ codigo: code ?? 1, motivo: signal ? `signal ${signal}` : `exit ${code}` });
    });
  });
}

/** «a.test.js 41.2 s, b.test.js 12.0 s, …»: las `n` más lentas. */
function masLentas(tiempos, n = 5) {
  return [...tiempos].sort((a, b) => b[1] - a[1]).slice(0, n).map(([f, s]) => `${f} ${s.toFixed(1)} s`).join(', ');
}

module.exports = { LIMITE_POR_DEFECTO_S, limiteDeSuite, correrSuite, masLentas };
