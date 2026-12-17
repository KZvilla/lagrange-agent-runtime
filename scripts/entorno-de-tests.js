'use strict';
/**
 * BE-066 — El entorno de los hijos de los runners de tests (`scripts/gates.mjs`
 * y `test/run.js`).
 *
 * Corridos desde una sesión de Claude Code, los tests heredaban su
 * `CLAUDE_CODE_SESSION_ID` y el directorio de datos real: cada MCP que
 * levantaban encontraba el daemon vivo, se daba de alta con el id de la sesión
 * verdadera y, al cerrarse, la daba de baja. Después la sesión ya no podía
 * mandar ni recibir mensajes.
 *
 * Acá los hijos pierden las variables de sesión y usan un directorio de datos
 * temporal propio, así ningún test toca el daemon real. Si el runner ya corre
 * aislado (las puertas lanzan `test/run.js`), se reutiliza lo que armó el de
 * afuera.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
// BE-187 — Los hijos tampoco tienen home real (HOME, USERPROFILE, LOCALAPPDATA y APPDATA en un temporal).
const { armarHomeFalso, sinClaves, temporalDe, MARCA: MARCA_HOME } = require('../test/lib/home-falso.js');

// FEAT-261 — Y las del pane de Lagrange Terminal: un test que corre más de 3 s no le avisa al host real.
const VARIABLES_DE_SESION = ['CLAUDE_CODE_SESSION_ID', 'CLAUDE_PID', 'LAGRANGE_TERM_PIPE', 'LAGRANGE_PANE_ID', 'LAGRANGE_PANE_TOKEN'];
const XDG = ['XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME'];
const MARCA = 'LAGRANGE_TESTS_AISLADOS';

/** Si `env` ya es un entorno armado acá: la marca, un temporal de esta forma y sin variables de sesión. */
function yaAislado(env) {
  if (env[MARCA] !== '1') return false;
  if (Object.keys(env).some((k) => VARIABLES_DE_SESION.includes(k.toUpperCase()))) return false;
  const dir = String(env.TELEGRAM_BRIDGE_DATA_DIR || '');
  const raiz = path.dirname(dir);
  return path.basename(dir) === 'antigravity-telegram-bridge'
    // BE-188 — Contra el temporal de `env`, no el del proceso que pregunta: gates arma la raíz en el temporal del home
    // de la corrida, que es el que ven sus hijos.
    && path.dirname(raiz) === temporalDe(env)
    && path.basename(raiz).startsWith('lagrange-tests-')
    && fs.existsSync(dir)
    // BE-187 — Y con su home falso: un entorno aislado sin él se vuelve a armar.
    && Boolean(String(env[MARCA_HOME] || '').trim()) && fs.existsSync(String(env[MARCA_HOME]));
}

/**
 * `{ env, limpiar }`: el entorno para los hijos y cómo borrar lo temporal.
 * Con `respetarDataDir` (el helper de un test puntual), un
 * `TELEGRAM_BRIDGE_DATA_DIR` que ya viene fijado se conserva: lo eligió el test.
 * Las variables de sesión se sacan siempre.
 */
function entornoDeTests(env = process.env, { respetarDataDir = false } = {}) {
  // BE-180 — El preflight de cuota nunca lanza agy real en tests. Se fija antes
  // de los returns tempranos para que también lo hereden los runners que ya
  // vienen aislados o con un TELEGRAM_BRIDGE_DATA_DIR propio.
  const sinRefrescoCuota = String(env.LAGRANGE_SIN_REFRESCO_CUOTA || '').trim() || '1';
  // FEAT-191 — El `agy_modo` de la config real (manual en la máquina de quien lo usa) no
  // decide en los tests: config inexistente y sin la variable, salvo que el test fije la suya.
  const modoAgy = {
    LAGRANGE_AGY_MODO_CONFIG: String(env.LAGRANGE_AGY_MODO_CONFIG || '').trim()
      || path.join(os.tmpdir(), 'lagrange-tests-sin-config', 'antigravity.json'),
    LAGRANGE_AGY_MODO: '',
    // FEAT-237 D3 — El buscador del archivo nunca llama a Go en los tests: la búsqueda léxica, salvo que el test inyecte su doble.
    LAGRANGE_BUSCADOR: 'lexico'
  };
  if (yaAislado(env)) return { env: { ...sinClaves(env, XDG), LAGRANGE_SIN_REFRESCO_CUOTA: sinRefrescoCuota, ...modoAgy }, limpiar: () => {} };
  const propio = respetarDataDir ? String(env.TELEGRAM_BRIDGE_DATA_DIR || '').trim() : '';
  let hijo = {};
  hijo.LAGRANGE_SIN_REFRESCO_CUOTA = sinRefrescoCuota;
  for (const [clave, valor] of Object.entries(env)) {
    // En Windows las variables no distinguen mayúsculas.
    if (VARIABLES_DE_SESION.includes(clave.toUpperCase())) continue;
    if (clave.toUpperCase() === 'TELEGRAM_BRIDGE_DATA_DIR') continue;
    hijo[clave] = valor;
  }
  Object.assign(hijo, modoAgy);
  // BE-187 — Si ya viene un home falso (una suite suelta lo armó en assert.js), se hereda sin pisar el HOME que la
  // suite pudo haber movido encima; si no, uno nuevo que se borra con `limpiar`.
  const homeFalso = armarHomeFalso(hijo);
  hijo = homeFalso.env;
  // BE-186 — La configuración global real (`~/.claude/antigravity.json`) tampoco decide: con el home real, la ruta se
  // desvía a un directorio de la corrida (`mcp-server/lib/ruta-config-global.js`). Si ya viene fijado, se hereda.
  const homeConfigHeredado = String(env.LAGRANGE_TESTS_HOME_CONFIG || '').trim();
  if (propio) {
    hijo.TELEGRAM_BRIDGE_DATA_DIR = propio;
    if (homeConfigHeredado) return { env: hijo, limpiar: homeFalso.limpiar };
    // Auditoría a66cea F1 — El `dataDir` es del test: el directorio de la guarda va aparte y se borra en `limpiar`.
    // BE-188 — En el temporal del hijo (el del home de la corrida), que se borra con él.
    const propioHome = fs.mkdtempSync(path.join(temporalDe(hijo), 'lagrange-home-config-'));
    hijo.LAGRANGE_TESTS_HOME_CONFIG = propioHome;
    return {
      env: hijo,
      limpiar: () => {
        homeFalso.limpiar();
        try { fs.rmSync(propioHome, { recursive: true, force: true, maxRetries: 3 }); } catch {}
      }
    };
  }
  // Con el mismo nombre final que el real: hay tests que lo muestran o lo buscan.
  // BE-188 — En el temporal del hijo, el mismo contra el que `yaAislado` lo compara desde adentro.
  const raiz = fs.mkdtempSync(path.join(temporalDe(hijo), 'lagrange-tests-'));
  const dir = path.join(raiz, 'antigravity-telegram-bridge');
  fs.mkdirSync(dir);
  hijo.TELEGRAM_BRIDGE_DATA_DIR = dir;
  if (!homeConfigHeredado) {
    hijo.LAGRANGE_TESTS_HOME_CONFIG = path.join(raiz, 'home-config');
    fs.mkdirSync(hijo.LAGRANGE_TESTS_HOME_CONFIG);
  }
  // FEAT-129 — Un MCP de test que viva más de 10 s arma vistas: nunca en la base real.
  if (!String(env.LAGRANGE_CONOCIMIENTO_DIR || '').trim()) hijo.LAGRANGE_CONOCIMIENTO_DIR = path.join(raiz, 'lagrange-conocimiento');
  // FEAT-178 — Sin esto, en Windows los tests ven el Voicebox real de
  // %APPDATA%\sh.voicebox.app y, donde no está instalado (el runner de CI),
  // caen a la descarga por HTTP de BE-058, que los stubs no sirven.
  if (!String(env.VOICEBOX_DIR || '').trim()) {
    hijo.VOICEBOX_DIR = path.join(raiz, 'voicebox');
    fs.mkdirSync(path.join(hijo.VOICEBOX_DIR, 'generations'), { recursive: true });
  }
  hijo[MARCA] = '1';
  return {
    env: hijo,
    limpiar: () => {
      homeFalso.limpiar();
      try { fs.rmSync(raiz, { recursive: true, force: true, maxRetries: 3 }); } catch {}
    }
  };
}

module.exports = { entornoDeTests, VARIABLES_DE_SESION };
