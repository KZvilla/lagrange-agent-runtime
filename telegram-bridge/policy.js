/**
 * Política de permisos y evaluación de rutas prohibidas.
 *
 * Vive en su propio módulo, y no en executor.js, por una razón concreta:
 * `executor.js` resuelve el binario de `agy` en su cuerpo de módulo
 * (`const AGY_BIN = resolveAgyBin()`), lo que dispara un `execFileSync` de
 * `where.exe` en cada carga. `notify.js` es un proceso efímero que el servidor
 * MCP lanza por spawn en cada notificación: importar el executor solo para leer
 * la política le añadiría ese subproceso síncrono a cada invocación, y rompería
 * su promesa de cabecera de no arrastrar dependencias.
 *
 * Este módulo no tiene efectos al cargarse.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// IMPORTANTE — qué se aplica de verdad y qué no:
//
//   `agy --help` (v1.1.22) NO expone ningún flag de política por ruta ni por
//   comando. Los únicos controles reales del CLI son `--sandbox` (restricciones
//   de terminal) y `--mode plan` (sesión de solo lectura). `deny_paths` y
//   `deny_commands` se inyectan como texto delante del prompt: son una
//   instrucción al modelo, no un control que el sistema pueda hacer cumplir.
//
// La excepción es `isPathDenied()`, que SÍ es exigible: la aplica el bridge
// sobre las rutas que él mismo sube a Telegram (adjuntos de `telegram_notify` y
// audios de `telegram_send_voice`), donde quien decide es Node y no el modelo.

// BE-186 — Copia de `rutaConfigGlobal` de `mcp-server/lib/ruta-config-global.js` (la ruta del archivo global y la
// guarda de los tests). Este módulo es ESM puro a propósito (ver abajo, BE-032): no la importa, y
// `test/be-186-config-real.test.js` verifica que las dos copias den lo mismo.
function homeRealCopia() {
  try {
    return os.userInfo().homedir || os.homedir();
  } catch {
    return os.homedir();
  }
}

function mismoDirectorioCopia(a, b, plataforma) {
  if (!a || !b) return false;
  const p = plataforma === 'win32' ? path.win32 : path.posix;
  const n = (x) => (plataforma === 'win32' ? p.resolve(x).toLowerCase() : p.resolve(x));
  return n(String(a)) === n(String(b));
}

export function rutaConfigGlobal(home, { env = process.env, real = homeRealCopia, plataforma = process.platform } = {}) {
  const desvio = String((env && env.LAGRANGE_TESTS_HOME_CONFIG) || '').trim();
  const base = desvio && home && mismoDirectorioCopia(home, typeof real === 'function' ? real() : real, plataforma) ? desvio : home;
  return path.join(base || '', '.claude', 'antigravity.json');
}

// BE-032 — Copia de `mcp-server/lib/higiene-procesos.js`. Este módulo es ESM
// puro a propósito (notify.js lo carga sin arrastrar mcp-server), así que no la
// importa: un test verifica que las dos copias no se separen.
export const REGLA_PROCESOS = '- PROCESS HYGIENE: Every process you start (tests, servers, watchers, builds) is yours to finish. ' +
  'Prefer commands that end on their own and give long ones a timeout; if you must stop one, stop it by the PID you started. ' +
  'Everything else on this machine belongs to the user — including other node, python or agy processes such as their bot daemon, MCP servers and editors — ' +
  'so leave it running, and if something you did not start is in your way, report it instead of stopping it.';
export const REGLA_DATOS = '- USER DATA: When you run project code to check how it behaves, point it at a fresh temporary directory ' +
  "(the project's test setup shows how, e.g. the TELEGRAM_BRIDGE_STATE_FILE and LAGRANGE_ALMAS_DIR variables). " +
  "The user's real state — under %LOCALAPPDATA%, ~/.claude, ~/.gemini — is live data that another process is using: " +
  'read it if you need to, write to it only when the task asks for it.';
export const DENY_MATAR_POR_NOMBRE = Object.freeze(['Stop-Process -Name*', 'kill -Name*', 'taskkill /IM*', 'taskkill /F /IM*', 'pkill*', 'killall*']);

export const DEFAULT_DENY_COMMANDS = ['git push*', 'git reset --hard*', 'npm publish*', 'rm -rf /*', ...DENY_MATAR_POR_NOMBRE];
export const DEFAULT_DENY_PATHS = ['.env*', '**/*.key', '**/*.pem'];

/**
 * Variables de entorno que NUNCA se heredan al proceso hijo de `agy`.
 *
 * `agy` corre con `--dangerously-skip-permissions` y puede ejecutar comandos de
 * terminal: cualquier secreto en su entorno es un secreto que el modelo puede
 * leer con un `echo` y devolver en su respuesta, que a su vez se reenvía al chat
 * de Telegram. El token no se pierde para las herramientas salientes:
 * `notify.js` lo lee del `.env` en disco, no del entorno heredado.
 */
export const SECRET_ENV_KEYS = [
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_NOTIFY_CHAT_ID',
  'ALLOWED_USER_IDS',
  // Credencial del servicio de memoria de los agentes persistidos (FEAT-022).
  // La usa el proceso del bot para rehidratar y cerrar sesión; el hijo `agy`
  // no la necesita, y con ella podría leer o escribir la memoria de cualquier
  // agente.
  'LAGRANGE_MEMORY_TOKEN',
  // FEAT-166 — La key del motor deepseek.
  'DEEPSEEK_API_KEY',
  // La key del motor opencode-go (FEAT-173).
  'OPENCODE_GO_API_KEY'
];

/**
 * SEC-027 — Los tokens de los bots extra (FEAT-091) y de las almas:
 * `TELEGRAM_BOT_<NOMBRE>_TOKEN`. Antes solo se quitaba `TELEGRAM_BOT_TOKEN`, y
 * los demás llegaban al agy interactivo.
 *
 * `SECRET_ENV_KEYS` y este patrón son una copia de `mcp-server/lib/secretos-lagrange.js`
 * (este módulo es ESM puro a propósito, como `REGLA_PROCESOS`): un test verifica
 * que las dos copias no se separen.
 */
export const RE_TOKEN_DE_BOT = /^TELEGRAM_BOT_[A-Z0-9_]+_TOKEN$/i;

/**
 * FEAT-039 — Marcas de host que tampoco deben heredar los hijos. No son
 * secretos; `LAGRANGE_HOST=opencode` lo pone la config de opencode. Copia de
 * `MARCAS_DE_HOST` en `mcp-server/lib/secretos-lagrange.js`.
 */
export const HOST_MARKER_ENV_KEYS = ['LAGRANGE_HOST'];

export function sinMarcasDeHost(env = process.env) {
  const quitar = new Set(HOST_MARKER_ENV_KEYS.map((k) => String(k).toUpperCase()));
  const limpio = {};
  for (const [key, value] of Object.entries(env || {})) {
    if (quitar.has(key.toUpperCase())) continue;
    limpio[key] = value;
  }
  return limpio;
}

export function parseBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(value).trim());
}

/**
 * Copia del entorno sin los secretos del bridge, para pasársela a un hijo. Sin
 * distinguir mayúsculas: Windows no las distingue.
 */
export function sanitizeEnv(env = process.env, extraKeys = []) {
  const quitar = new Set([...SECRET_ENV_KEYS, ...extraKeys].map((k) => String(k).toUpperCase()));
  const limpio = {};
  for (const [key, value] of Object.entries(env || {})) {
    const n = key.toUpperCase();
    if (quitar.has(n) || RE_TOKEN_DE_BOT.test(n)) continue;
    limpio[key] = value;
  }
  return sinMarcasDeHost(limpio);
}

/**
 * Directorio de trabajo de las tareas. Fuente única de verdad: `bot.js` lo usa
 * para el banner y el executor para lanzar `agy`, que antes discrepaban — el
 * banner resolvía la raíz del repo y el executor usaba `process.cwd()`, que con
 * `npm --prefix telegram-bridge start` es la carpeta del bridge.
 */
export function resolveWorkspace() {
  return path.resolve(process.env.WORKSPACE_DIR || process.cwd());
}

/**
 * Directorios extra que `agy` puede leer y escribir, de `AGY_ADD_DIRS`.
 * Permite acotar `WORKSPACE_DIR` a un sandbox y abrir un repo concreto solo
 * cuando hace falta, en lugar de ampliar el workspace entero.
 */
export function resolveExtraDirs() {
  return (process.env.AGY_ADD_DIRS || '')
    .split(',')
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => path.resolve(d));
}

/**
 * Carga la política efectiva con la misma precedencia que el servidor MCP:
 * defaults < ~/.claude/antigravity.json < <cwd>/.claude/antigravity.json < entorno.
 * Así el bridge y el MCP no divergen cuando el usuario ajusta su política.
 */
export function loadPolicy(cwd = resolveWorkspace()) {
  const policy = {
    denyCommands: [...DEFAULT_DENY_COMMANDS],
    denyPaths: [...DEFAULT_DENY_PATHS],
    // Inactivo por defecto, y NO es un límite de rutas. `agy --help` lo describe
    // como «terminal restrictions», y medido en Windows:
    //   - la herramienta de escritura de archivos escribe fuera del workspace
    //     igual con `--sandbox` que sin él;
    //   - los comandos de terminal pasan por ShellExecute con elevación, o sea
    //     un UAC por comando: si se cancela el comando falla, y si se acepta se
    //     ejecuta como administrador.
    // Activarlo por defecto sería peor que no hacerlo: no añade frontera y
    // entrena al usuario a conceder admin a algo disparado desde Telegram.
    // Se deja configurable, pero el límite real sigue siendo `--mode plan`.
    sandbox: false,
    configFile: null
  };

  const homeDir = process.env.HOME || process.env.USERPROFILE || os.homedir();
  const candidates = [
    homeDir ? rutaConfigGlobal(homeDir) : null,
    path.join(cwd, '.claude', 'antigravity.json')
  ].filter(Boolean);

  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const perms = JSON.parse(fs.readFileSync(file, 'utf8')).permissions;
      if (!perms) continue;
      if (Array.isArray(perms.deny_commands)) policy.denyCommands = perms.deny_commands;
      if (Array.isArray(perms.deny_paths)) policy.denyPaths = perms.deny_paths;
      if (perms.sandbox !== undefined) policy.sandbox = Boolean(perms.sandbox);
      policy.configFile = file;
    } catch (err) {
      console.error(`[policy] No se pudo leer ${file}: ${err.message}. Se ignora.`);
    }
  }

  // El entorno gana: permite endurecer el bridge sin tocar la política del MCP.
  policy.sandbox = parseBool(process.env.AGY_SANDBOX, policy.sandbox);

  return policy;
}

// ==============================================================================
// Evaluación de patrones de ruta
// ==============================================================================

/**
 * Traduce un glob a expresión regular. Se implementa aquí, y no con
 * `minimatch`/`picomatch`, para no añadir dependencias a un módulo que tiene que
 * poder cargarse desde `notify.js` en cualquier entorno.
 *
 * Semántica soportada, la mínima que cubre los patrones reales de `deny_paths`:
 *   `*`   cualquier cosa menos el separador
 *   `**`  cualquier cosa, separadores incluidos
 *   `?`   un carácter que no sea separador
 *
 * Un patrón no absoluto puede coincidir a cualquier profundidad, como en
 * `.gitignore`: `.env*` casa con `C:/proj/sub/.env.local`, y `secrets/**` casa
 * con `C:/proj/secrets/api.txt`. Sin esa regla, un patrón relativo comparado
 * contra una ruta absoluta no casaría jamás y la política sería decorativa.
 */
function globToRegExp(pattern) {
  const normalizado = String(pattern).replace(/\\/g, '/').trim();
  let out = '';

  for (let i = 0; i < normalizado.length; i++) {
    const c = normalizado[i];
    if (c === '*') {
      if (normalizado[i + 1] === '*') {
        if (normalizado[i + 2] === '/') {
          // `**/` consume su barra para poder casar con cero directorios.
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (c === '?') {
      out += '[^/]';
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }

  // Anclaje a cualquier profundidad salvo que el patrón sea explícitamente
  // absoluto (`/etc/...` o `C:/...`).
  const esAbsoluto = normalizado.startsWith('/') || /^[A-Za-z]:\//.test(normalizado);
  const prefijo = esAbsoluto ? '^' : '^(?:.*/)?';

  // Insensible a mayúsculas: Windows no las distingue en rutas, y en POSIX un
  // deny_path que falle por la caja de una letra falla en abierto, no en cerrado.
  return new RegExp(`${prefijo}${out}$`, 'i');
}

const regexCache = new Map();

function cachedRegExp(pattern) {
  let re = regexCache.get(pattern);
  if (!re) {
    re = globToRegExp(pattern);
    regexCache.set(pattern, re);
  }
  return re;
}

/**
 * ¿La ruta cae bajo algún patrón de `deny_paths`?
 *
 * Evalúa los patrones REALES de la política cargada, no una lista fija: si el
 * usuario declara `deny_paths: ["secrets/**"]` en su `antigravity.json`, se
 * respeta. Una versión que solo reconociera los tres patrones por defecto
 * devolvería `false` en silencio para todo lo demás.
 *
 * @param {string} targetPath ruta a comprobar (relativa o absoluta)
 * @param {string[]} [patterns] patrones; por defecto los de `loadPolicy()`
 * @returns {string|null} el patrón que la prohíbe, o `null` si está permitida
 */
export function matchDeniedPath(targetPath, patterns = null) {
  if (!targetPath) return null;
  const lista = patterns || loadPolicy().denyPaths;
  if (!Array.isArray(lista) || lista.length === 0) return null;

  // Se comprueban la ruta resuelta y la literal: si el llamante pasó una ruta
  // relativa, `path.resolve` la ancla al cwd del proceso, que no tiene por qué
  // ser aquel contra el que se escribió el patrón.
  const candidatos = [
    path.resolve(targetPath).replace(/\\/g, '/'),
    String(targetPath).replace(/\\/g, '/')
  ];

  for (const pattern of lista) {
    if (!pattern) continue;
    const re = cachedRegExp(pattern);
    if (candidatos.some((c) => re.test(c))) return pattern;
  }

  return null;
}

/**
 * Variante booleana de `matchDeniedPath`.
 */
export function isPathDenied(targetPath, patterns = null) {
  return matchDeniedPath(targetPath, patterns) !== null;
}

/**
 * Error de política, para distinguirlo de un fallo de red o de E/S.
 */
export class PolicyViolationError extends Error {
  constructor(targetPath, pattern) {
    super(
      `Ruta bloqueada por la politica de seguridad: "${targetPath}" coincide con deny_paths "${pattern}". ` +
      'El archivo NO se ha enviado a Telegram.'
    );
    this.name = 'PolicyViolationError';
    this.path = targetPath;
    this.pattern = pattern;
  }
}

/**
 * Lanza si la ruta está prohibida. Punto único de aplicación para todo lo que el
 * bridge suba a Telegram.
 */
export function assertPathAllowed(targetPath, patterns = null) {
  const pattern = matchDeniedPath(targetPath, patterns);
  if (pattern) throw new PolicyViolationError(targetPath, pattern);
  return targetPath;
}

// ==============================================================================
// Saneamiento de secretos
// ==============================================================================

/**
 * Enmascara tokens de bot de Telegram en texto arbitrario antes de imprimirlo.
 *
 * Cubre dos formas: la que aparece dentro de una URL de la API
 * (`api.telegram.org/bot<id>:<secreto>/...`) y el token suelto (`<id>:<secreto>`),
 * que es la que de verdad puede acabar en un log si algo vuelca el entorno o el
 * contenido del `.env`. Un enmascarado que solo contemple el prefijo `bot` deja
 * pasar la segunda, que es la más probable.
 */
export function redactSecrets(text) {
  if (text === null || text === undefined) return '';
  let out = String(text);
  out = out.replace(/(bot)(\d{6,}):[A-Za-z0-9_-]{20,}/g, '$1$2:[REDACTED]');
  out = out.replace(/(^|[^A-Za-z0-9_-])(\d{6,}):[A-Za-z0-9_-]{20,}/g, '$1$2:[REDACTED]');
  // SEC-027 — Las API keys con forma `sk-…` (DeepSeek, Anthropic), como las
  // reconoce `mcp-server/almas/escaneo.js`.
  out = out.replace(/\bsk-[A-Za-z0-9_-]{20,}/g, 'sk-[REDACTED]');
  return out;
}
