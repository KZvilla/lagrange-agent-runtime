/**
 * BE-033 — Opciones para lanzar agy sin ventana de consola en Windows.
 *
 * agy.exe es un programa de consola. Si lo lanza un proceso que no tiene consola
 * —`consolidar.js`, que corre `detached`—, Windows le crea una nueva y visible: con
 * Windows Terminal como terminal predeterminada, una pestaña que roba el foco
 * mientras agy trabaja. Medido el 2026-09-18.
 *
 * `windowsHide` con stdio en pipes hace que Node lo lance con `CREATE_NO_WINDOW`:
 * una consola sin ventana, no «ninguna consola». Los comandos que agy ejecute la
 * heredan y tampoco abren ventanas (también medido). Fuera de Windows, Node lo
 * ignora.
 *
 * BE-034 — `AGY_CLI_DISABLE_AUTO_UPDATE=true` apaga el actualizador de agy. Sin
 * ella, el primer agy tras 15 minutos quietos lanza `agy --bg-updater`, que sí
 * roba el foco (medido el 2026-09-18), y además agy cambia de versión debajo de
 * Lagrange. Solo sirve el valor exacto `true` (`1`, `TRUE` y `yes` no). El agy
 * que el usuario corre a mano no se toca: actualizar es decisión suya
 * (`agy update`), y la consola le avisa.
 *
 * `shell`, `windowsHide` y la variable van después del spread: un llamador no
 * los apaga por error. Sin `env` se parte de `process.env`, como haría Node. Todo lanzamiento de agy pasa por acá (lo fija
 * `test/opciones-agy.test.js`); `telegram-bridge/executor.js` lo carga con
 * `createRequire`.
 *
 * SEC-027 — Y por eso es acá donde se quitan los secretos de Lagrange: agy corre
 * con skip-permissions y un `echo` bastaría para devolverlos al chat.
 *
 * FEAT-191 — Y por eso es acá la guardia del modo manual: con `agy_modo: "manual"` lanza
 * `ErrorModoManual` y agy no arranca. Solo `{ local: true }` pasa, reservado a
 * `--version` y `help`, que no invocan al modelo (`test/opciones-agy.test.js` fija
 * cuáles llamadas lo llevan). Fail-closed: una llamada nueva sin la marca queda frenada.
 *
 * FEAT-240 D2 — La marca `{ webAlmas: true }` es la única excepción al modo manual: la búsqueda web de las almas
 * (`almas/web-agy.js`, el único que la usa; lo fija `test/opciones-agy.test.js`). Pasa solo con `almas_web: "agy"` en
 * la config global y sin `LAGRANGE_AGY_MODO=manual` (`modo.js#exigirWebAlmas`), y se exige siempre, también en modo
 * auto. Ni `local` ni `webAlmas` llegan a `spawn`. No es una tool: no pasa por `despacharAgy` ni está en
 * `EXCEPCIONES_AGY`.
 */
const { sinMarcasDeHost, sinSecretosDeLagrange } = require('../../lib/secretos-lagrange.js');
const { exigirAgyAutomatico, exigirWebAlmas } = require('./modo.js');

function opcionesDeAgy({ local = false, webAlmas = false, ...opciones } = {}) {
  // BE-185: sin excepción para el lanzador de contenedores (se retiró en 3.0.0); solo `local` pasa.
  // impl R2 F10 — La marca webAlmas se exige siempre: combinada con local no se descarta.
  if (webAlmas || !local) {
    // impl R1 F11 — Con el mismo env que va a ver el lanzamiento.
    if (webAlmas) exigirWebAlmas(opciones.env || process.env);
    else exigirAgyAutomatico();
  }
  return {
    ...opciones,
    shell: false,
    windowsHide: true,
    env: {
      ...sinMarcasDeHost(sinSecretosDeLagrange(opciones.env || process.env)),
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true'
    }
  };
}

module.exports = { opcionesDeAgy };
