/**
 * FEAT-223 — «Abrir la ubicación»: el Explorador de Windows en la carpeta de una imagen, con el archivo seleccionado.
 *
 * Lo lanza el daemon y no Desktop, porque la API v2 nunca devuelve rutas. Lo medido en S0
 * (`docs/future-implementations/feat-223-auditorias/s0-medicion.md`, en el repo de Desktop):
 * - `/select,"<ruta>"` va con `windowsVerbatimArguments: true`. Sin eso, Node encierra el argumento entero entre comillas y
 *   el explorador no abre la carpeta de la imagen.
 * - El `explorer.exe` que se lanza delega la ventana por COM en un `explorer.exe /factory,… -Embedding` y sale solo, con
 *   código 1 aunque abra bien. La ventana no es del árbol del daemon: sobrevive a reiniciarlo.
 *
 * `spawn` no tira cuando no puede lanzar: emite `error` un tick después y, sin listener, eso tumba el daemon. Por eso
 * la promesa resuelve con `spawn` o con `error`, y el listener de `error` queda puesto siempre.
 */

import path from 'node:path';
import { spawn as spawnReal } from 'node:child_process';

/** El explorador, por ruta absoluta: nunca otro `explorer.exe` que esté en el `PATH`. */
export const exeExplorador = (env = process.env) => path.join(env.SystemRoot || 'C:\\Windows', 'explorer.exe');

/**
 * `mostrarEnCarpeta(ruta, { exe, spawn })` → `{ ok: true }` si arrancó, o `{ ok: false, code }`.
 * `code: 'ERUTA'` es una ruta que no es absoluta o trae comillas, un salto de línea o un NUL: no se lanza. Nunca rechaza.
 */
export function mostrarEnCarpeta(ruta, { exe = exeExplorador(), spawn = spawnReal } = {}) {
  if (typeof ruta !== 'string' || !ruta || /["\r\n\0]/.test(ruta) || !path.isAbsolute(ruta)) return Promise.resolve({ ok: false, code: 'ERUTA' });
  return new Promise((resolver) => {
    let listo = false;
    const fin = (r) => { if (!listo) { listo = true; resolver(r); } };
    let hijo;
    try {
      hijo = spawn(exe, [`/select,"${ruta}"`], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' });
    } catch (err) {
      fin({ ok: false, code: codigoDe(err) });
      return;
    }
    // Primero los listeners y recién después `unref()`, que devuelve `undefined`: encadenado a `spawn(…)`, el hijo se pierde.
    hijo.on('error', (err) => fin({ ok: false, code: codigoDe(err) }));
    hijo.once('spawn', () => fin({ ok: true }));
    hijo.unref();
  });
}

/** Solo el código: el error entero trae `spawnargs`, con la ruta. */
const codigoDe = (err) => (err && typeof err.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(err.code) ? err.code : 'ESPAWN');
