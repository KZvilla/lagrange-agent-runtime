'use strict';
/**
 * BE-187 — Los tests corren sin home real.
 *
 * BE-186 aisló la configuración global, BE-066 la carpeta de datos, FEAT-179 el uso… cada fuga se tapaba cuando
 * alguien la encontraba rota. Acá se tapa la causa: el proceso de test no tiene home real. `HOME`, `USERPROFILE`,
 * `LOCALAPPDATA` y `APPDATA` apuntan a un temporal de la corrida, así que cualquier respaldo a `os.homedir()` (en
 * Windows sale de `USERPROFILE`) o a `%LOCALAPPDATA%` cae ahí, también el de un módulo que todavía no existe.
 *
 * - `XDG_CONFIG_HOME`, `XDG_STATE_HOME` y `XDG_DATA_HOME` se borran: derivan del home falso y no pisan la prioridad que
 *   el producto les da sobre `--home` (opencode-setup).
 * - Si `LAGRANGE_TESTS_HOME` ya viene, se hereda: no se crea otro ni se tocan las raíces, porque la suite pudo
 *   haberlas movido encima a su propio fixture. Los `XDG_*` se borran igual.
 * - Python (S0 §3): en Windows, `python` es el gestor de instalaciones, que guarda sus runtimes en
 *   `%LOCALAPPDATA%\Python`. Sin ellos descarga e instala ~168 MB por corrida. Una junction a la carpeta real se lo
 *   evita; `limpiar()` la quita (sin recursión) antes de borrar el home.
 * - BE-188 D1: `TEMP`, `TMP` y `TMPDIR` apuntan a `<home>/Temp`. Todo `mkdtemp` de una suite cae ahí y se borra con
 *   el home, la limpie la suite o no. El propio `lagrange-home-*` se crea en el temporal de quien lo arma. La rama
 *   heredada no los toca: valen los de la corrida, o los que la suite movió encima.
 *
 * Solo `node:fs`, `node:os` y `node:path`: lo cargan `assert.js`, `cierre.js`, `mcp-client.js`, el harness ESM del
 * bridge (con `createRequire`) y `scripts/entorno-de-tests.js` antes que cualquier módulo de producción.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MARCA = 'LAGRANGE_TESTS_HOME';
const RAICES = ['HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA'];
const XDG = ['XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME'];
const TEMPORALES = ['TEMP', 'TMP', 'TMPDIR'];

/** El home del usuario según el sistema operativo, no según el env. Solo para la excepción declarada (D5). */
function homeRealDelUsuario() {
  try { return os.userInfo().homedir || os.homedir(); } catch { return os.homedir(); }
}

/** Copia de `env` sin esas claves, sin distinguir mayúsculas (en Windows `LocalAppData` y `LOCALAPPDATA` son la misma). */
function sinClaves(env, claves) {
  const fuera = new Set(claves.map((c) => c.toUpperCase()));
  const salida = {};
  for (const [k, v] of Object.entries(env)) if (!fuera.has(k.toUpperCase())) salida[k] = v;
  return salida;
}

function valor(env, clave) {
  const k = Object.keys(env).find((x) => x.toUpperCase() === clave);
  return k ? String(env[k] || '').trim() : '';
}

/**
 * BE-188 — El temporal que `os.tmpdir()` daría con este `env` (no con el del proceso), con el mismo orden que Node:
 * en Windows `TEMP`, `TMP` (sin distinguir mayúsculas); en POSIX `TMPDIR`, `TMP`, `TEMP` (con la clave exacta). Sin
 * ninguna, el del proceso.
 */
function temporalDe(env, plataforma = process.platform) {
  const orden = plataforma === 'win32' ? ['TEMP', 'TMP'] : ['TMPDIR', 'TMP', 'TEMP'];
  for (const k of orden) {
    // Auditoría b2a6ab F2 — En POSIX la clave tiene que ser exacta, como la lee Node.
    const v = plataforma === 'win32' ? valor(env, k) : String(env[k] || '').trim();
    if (v) return path.resolve(v);
  }
  return path.resolve(os.tmpdir());
}

/** La carpeta real de runtimes de Python, o `null`. Solo Windows. */
function pythonDelUsuario(env, plataforma) {
  if (plataforma !== 'win32') return null;
  const local = valor(env, 'LOCALAPPDATA') || path.join(homeRealDelUsuario(), 'AppData', 'Local');
  const dir = path.join(local, 'Python');
  try { return fs.statSync(dir).isDirectory() ? dir : null; } catch { return null; }
}

/**
 * `{ env, home, limpiar }`. Con `LAGRANGE_TESTS_HOME` en `env`, hereda: `env` sin `XDG_*` y `limpiar` vacío.
 * Si no, crea `lagrange-home-*` con `AppData/Local` y `AppData/Roaming`, y devuelve `env` con las raíces movidas.
 * `opciones.pythonReal` (o `null`) reemplaza la búsqueda de Python, para probarlo sin tocar la instalación real.
 */
function armarHomeFalso(env = process.env, { plataforma = process.platform, pythonReal } = {}) {
  const heredado = valor(env, MARCA);
  if (heredado) return { env: sinClaves(env, XDG), home: heredado, limpiar: () => {} };

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lagrange-home-'));
  const local = path.join(home, 'AppData', 'Local');
  const roaming = path.join(home, 'AppData', 'Roaming');
  fs.mkdirSync(local, { recursive: true });
  fs.mkdirSync(roaming, { recursive: true });
  const temp = path.join(home, 'Temp');
  fs.mkdirSync(temp);

  let enlace = null;
  const origen = pythonReal !== undefined ? pythonReal : pythonDelUsuario(env, plataforma);
  if (origen) {
    try {
      fs.symlinkSync(origen, path.join(local, 'Python'), 'junction');
      enlace = path.join(local, 'Python');
    } catch {}
  }

  const nuevo = sinClaves(env, [...RAICES, ...XDG, ...TEMPORALES, MARCA]);
  Object.assign(nuevo, { HOME: home, USERPROFILE: home, LOCALAPPDATA: local, APPDATA: roaming, TEMP: temp, TMP: temp, TMPDIR: temp, [MARCA]: home });
  let limpio = false;
  return {
    env: nuevo,
    home,
    limpiar: () => {
      if (limpio) return;
      limpio = true;
      // Primero el enlace, sin recursión: lo que hay del otro lado es la instalación real.
      if (enlace) { try { fs.unlinkSync(enlace); } catch { try { fs.rmdirSync(enlace); } catch {} } }
      try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 }); } catch {}
    }
  };
}

/**
 * Aplica el home falso sobre `process.env` (una suite corrida suelta) y lo borra al salir. Idempotente: si ya hay
 * uno (un runner o una entrada anterior), solo borra los `XDG_*`.
 */
function asegurarHomeFalso() {
  const r = armarHomeFalso(process.env);
  for (const k of Object.keys(process.env)) {
    const K = k.toUpperCase();
    if (XDG.includes(K) || (!valor(process.env, MARCA) && (RAICES.includes(K) || TEMPORALES.includes(K)))) delete process.env[k];
  }
  Object.assign(process.env, r.env);
  process.once('exit', r.limpiar);
  return r.home;
}

module.exports = { armarHomeFalso, asegurarHomeFalso, homeRealDelUsuario, sinClaves, temporalDe, MARCA };
