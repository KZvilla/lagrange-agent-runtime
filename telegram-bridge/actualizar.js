/**
 * `bridge:daemon:update`: `stop` → `start` → confirmar que arrancó un daemon
 * nuevo. Separado de `daemon.mjs` para poder probarlo sin gestor de servicios.
 *
 * La confirmación es `api-v2.json`, la credencial de la API que usa Lagrange
 * Desktop: cada daemon escribe la suya al escuchar, así que se espera a una de
 * OTRO pid —el archivo del daemon viejo puede quedar si lo cerró un kill
 * forzado—.
 */

/** Lo que espera `update` a que el daemon nuevo publique su API. */
export const ESPERA_API_MS = 30_000;

/**
 * @param {object} d
 * @param {(verbo: string) => Promise<number>} d.correrVerbo  `stop`/`start` del gestor de servicios
 * @param {() => object|null} d.leerApi                       `{ url, pid, vivo }` o `null` (`estadoDeApi` de web/v2/credencial.js)
 */
export async function actualizarDaemon({
  correrVerbo,
  leerApi,
  log = console.log,
  ahora = () => Date.now(),
  dormir = (ms) => new Promise((r) => setTimeout(r, ms)),
  pasoMs = 500
}) {
  const pidPrevio = leerApi()?.pid ?? null;

  if (await correrVerbo('stop') !== 0) return 1;
  if (await correrVerbo('start') !== 0) return 1;

  const limite = ahora() + ESPERA_API_MS;
  while (ahora() < limite) {
    const api = leerApi();
    if (api?.vivo && api.pid !== pidPrevio) {
      log(`\n[bridge] Daemon nuevo (PID ${api.pid}), API en ${api.url}.`);
      return 0;
    }
    await dormir(pasoMs);
  }
  log(`\n[bridge] Daemon reiniciado, pero su API no apareció en ${ESPERA_API_MS / 1000} s. Mirá npm run bridge:daemon:logs.`);
  return 0;
}
