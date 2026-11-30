/**
 * BE-183 -- Corre una puerta de `gates.mjs` y devuelve su codigo y su salida.
 *
 * Esta aparte para poder probarla sin lanzar las puertas, como
 * `gates-resumen.mjs`.
 *
 * `maxBuffer`: spawnSync guarda la salida en memoria y por defecto la corta en
 * 1 MiB con ENOBUFS. La de `npm test` ya andaba por 765 KB (73 %) y crece con
 * cada suite. 64 MiB son unas 85 veces eso; si algun dia se pasa, falla igual
 * que antes y a la vista: la puerta en rojo y «no se pudo ejecutar: ...».
 */
import { spawnSync } from 'node:child_process';

export const MAX_SALIDA = 64 * 1024 * 1024;

export function correrPuerta(puerta, { cwd, env }) {
  // stdio 'pipe': la salida se guarda y solo se imprime si la puerta falla.
  // Nada de pipes de shell -- `status` es el del proceso, sin intermediarios.
  const r = spawnSync(puerta.cmd, puerta.args, {
    cwd,
    encoding: 'utf8',
    shell: Boolean(puerta.shell),
    stdio: 'pipe',
    maxBuffer: MAX_SALIDA,
    env
  });
  return {
    codigo: r.status === null ? 1 : r.status,
    salida: `${r.stdout || ''}${r.stderr || ''}`.trim(),
    fallo: r.error ? r.error.message : null
  };
}
