/**
 * BE-183 -- La guarda de BE-182 para las suites que no usan lib/assert.js.
 *
 * run.js y gates solo miran el codigo de salida. Una suite asincronica cuyo
 * bucle se vacia con una promesa sin resolver salia en 0 sin llegar a su final.
 * `terminar(promesa)` envuelve la expresion final de la suite: si el bucle se
 * vacia antes de que la promesa se resuelva o rechace, avisa y sale en 1.
 *
 * `beforeExit` se dispara solo en el cierre natural: un process.exit()
 * explicito (el camino de las opencode-*) no lo dispara. El `once` y la bandera
 * `avisado` impiden que el aviso se repita si el console.log rearma el bucle.
 */

// BE-187 — Las suites que usan este arnés en lugar de assert.js tampoco tienen home real.
require('./home-falso').asegurarHomeFalso();

function terminar(promesa) {
  let cerrada = false;
  let avisado = false;
  process.once('beforeExit', () => {
    if (cerrada || avisado) return;
    avisado = true;
    console.log('\n[cierre] La suite terminó sin llegar a su final: el bucle se vació con una promesa sin resolver.');
    process.exitCode = 1;
  });
  return Promise.resolve(promesa).then(
    () => { cerrada = true; },
    // Un rechazo ya es un fallo con su propio error: no suma el aviso de «promesa sin resolver».
    (err) => { cerrada = true; console.error(err); process.exitCode = 1; }
  );
}

module.exports = { terminar };
