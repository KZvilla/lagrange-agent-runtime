/**
 * `bridge:daemon:update`: `stop` → `start` → confirmar que arrancó un daemon
 * nuevo. Separado de `daemon.mjs` para poder probarlo sin gestor de servicios.
 *
 * La confirmación es el link nuevo de la consola: cambia en cada
 * arranque (el token es del proceso), así que se espera a uno de OTRO pid —el
 * archivo del daemon viejo puede quedar si lo cerró un kill forzado—.
 */

/** Lo que espera `update` a que el daemon nuevo publique su link. */
export const ESPERA_WEB_MS = 30_000;
/** Si la consola no estaba activa antes, casi seguro sigue apagada: no hace falta esperar tanto. */
export const ESPERA_SIN_WEB_MS = 8_000;

/**
 * @param {object} d
 * @param {(verbo: string) => Promise<number>} d.correrVerbo  `stop`/`start` del gestor de servicios
 * @param {() => Promise<number>} d.mostrarLink               imprime el link de la consola (`web/link.mjs`)
 * @param {() => object|null} d.leerAccesoWeb
 */
export async function actualizarDaemon({
  correrVerbo,
  mostrarLink,
  leerAccesoWeb,
  log = console.log,
  ahora = () => Date.now(),
  dormir = (ms) => new Promise((r) => setTimeout(r, ms)),
  pasoMs = 500
}) {
  const previo = leerAccesoWeb();
  const pidPrevio = previo?.pid ?? null;

  if (await correrVerbo('stop') !== 0) return 1;
  if (await correrVerbo('start') !== 0) return 1;

  const espera = previo ? ESPERA_WEB_MS : ESPERA_SIN_WEB_MS;
  const limite = ahora() + espera;
  while (ahora() < limite) {
    const acceso = leerAccesoWeb();
    if (acceso?.vivo && acceso.login && acceso.pid !== pidPrevio) {
      log(`\n[bridge] Daemon nuevo (PID ${acceso.pid}). Consola web:`);
      return mostrarLink();
    }
    await dormir(pasoMs);
  }
  log(previo
    ? `\n[bridge] Daemon reiniciado, pero la consola no publicó un link nuevo en ${espera / 1000} s. Mirá npm run bridge:daemon:logs.`
    : '\n[bridge] Daemon reiniciado. La consola web no está activa (BRIDGE_WEB=1 en el .env para prenderla).');
  return 0;
}
