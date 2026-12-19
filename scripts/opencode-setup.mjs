#!/usr/bin/env node
/**
 * FEAT-177 — Track H de `lagrange:setup`: opencode nativo (plugin global y MCP).
 * BE-167: también dentro del clon; ahí el plugin del repo es un addon con otro id.
 * FEAT-267 S5: también copia los comandos (`/lagrange-*`) y las skills (`lagrange-*`) a la config global.
 *
 * Diagnostica dónde está parado el usuario (¿su cwd está en el clon?, ¿qué
 * versión de Lagrange corre este script?, ¿qué config de opencode manda?, ¿el
 * plugin global está al día?) y dice qué falta con acciones cerradas. Sin
 * dependencias: solo built-ins de Node.
 *
 *   node scripts/opencode-setup.mjs --diagnose [--json] [--probe]
 *
 * `--diagnose` no escribe nada. `--probe` agrega lo que consulta el servicio de
 * fondo de opencode (`mcp list`, `plugin list`) o crea directorios
 * (`debug paths`), así que es opt-in.
 *
 * El script exporta `diagnose(options)`: el CLI es una cáscara. Los tests
 * inyectan `spawn`, `resolveBin`, `version`, `cwd`, `home`, `configDir`, `env`
 * y `sourceRoot` para no depender de un opencode real.
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

// D9: la fuente es la raíz del plugin que ejecuta este script. No se usa
// `import.meta.dirname`: es Node 20.11+ y el repo soporta Node >= 18.
const RAIZ_DEL_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const TIMEOUT_MS = 1_800_000;
const TIMEOUT_SERVICIO = { startup: 10_000, catalog: 10_000, execution: TIMEOUT_MS };
// BE-167: la fuente vive fuera de `.opencode/plugins/`, que opencode carga solo;
// si no, el clon tendría dos plugins con el id `lagrange`.
const RELATIVO_PLUGIN = path.join('.opencode', 'lagrange-plugin.js');
// FEAT-267: la parte TUI (el puente con Lagrange Terminal). Se instala como un plugin aparte con solo `tui.js`,
// en `<configDir>/plugins/lagrange-tui/`; si falta en la fuente (una copia vieja), el resto del setup sigue igual.
const RELATIVO_PLUGIN_TUI = path.join('.opencode', 'lagrange-tui.js');
const RELATIVO_MCP = path.join('mcp-server', 'index.js');
// FEAT-267 S5: los comandos (`/lagrange-*`) y las skills (`lagrange-*`) que el setup copia a la config global, para
// que opencode los tenga en cualquier proyecto y no solo parado en el clon.
const RELATIVO_COMANDOS = path.join('.opencode', 'commands');
const RELATIVO_SKILLS = path.join('.opencode', 'skills');
const NOMBRE_COMANDO = /^lagrange-[a-z0-9-]+\.md$/;
const NOMBRE_SKILL = /^lagrange-[a-z0-9-]+$/;
const MAX_SALIDA_PROBE = 4000;

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

const esObjeto = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const esAbsoluta = (p) => path.win32.isAbsolute(p) || path.posix.isAbsolute(p);

/** Normaliza separadores para comparar rutas de cualquier plataforma. */
const normalizar = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');

function leerTexto(ruta) {
  try { return fs.readFileSync(ruta, 'utf8'); } catch { return null; }
}

function sha256(ruta) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(ruta)).digest('hex'); } catch { return null; }
}

/** Semver completo: `1.56.0-beta.1` es anterior a `1.56.0` y no es estable. */
export function parsearSemver(texto) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(texto).trim());
  if (!m) return null;
  return {
    mayor: Number(m[1]),
    menor: Number(m[2]),
    parche: Number(m[3]),
    pre: m[4] ? m[4].split('.') : []
  };
}

/** <0, 0 o >0 según a < b, a = b, a > b. Devuelve 0 si alguno no es semver. */
export function compararSemver(a, b) {
  const x = parsearSemver(a);
  const y = parsearSemver(b);
  if (!x || !y) return 0;
  for (const k of ['mayor', 'menor', 'parche']) {
    if (x[k] !== y[k]) return x[k] - y[k];
  }
  if (!x.pre.length && !y.pre.length) return 0;
  if (!x.pre.length) return 1;
  if (!y.pre.length) return -1;
  const largo = Math.max(x.pre.length, y.pre.length);
  for (let i = 0; i < largo; i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pNum = /^\d+$/.test(p);
    const qNum = /^\d+$/.test(q);
    if (pNum && qNum) {
      if (Number(p) !== Number(q)) return Number(p) - Number(q);
    } else if (pNum !== qNum) {
      return pNum ? -1 : 1;
    } else if (p !== q) {
      return p < q ? -1 : 1;
    }
  }
  return 0;
}

const esEstable = (v) => {
  const s = parsearSemver(v);
  return Boolean(s) && s.pre.length === 0;
};

/** Quita los comentarios de línea y de bloque de un .jsonc, respetando las cadenas. */
function quitarComentarios(texto) {
  let salida = '';
  let i = 0;
  let enCadena = false;
  while (i < texto.length) {
    const c = texto[i];
    const n = texto[i + 1];
    if (enCadena) {
      salida += c;
      if (c === '\\') { salida += n ?? ''; i += 2; continue; }
      if (c === '"') enCadena = false;
      i++;
      continue;
    }
    if (c === '"') { enCadena = true; salida += c; i++; continue; }
    if (c === '/' && n === '/') {
      while (i < texto.length && texto[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && n === '*') {
      i += 2;
      while (i < texto.length && !(texto[i] === '*' && texto[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    salida += c;
    i++;
  }
  return salida;
}

/**
 * FEAT-267 S4 — Como `quitarComentarios`, pero cambia cada carácter de un comentario por un espacio (los saltos de
 * línea quedan): el texto conserva el largo, así una posición vale también en el original con comentarios.
 */
function enmascararComentarios(texto) {
  // Unidades UTF-16, no puntos de código: un emoji en un comentario cambiaría el largo (auditoría S4, F1).
  const c = texto.split('');
  let i = 0;
  let enCadena = false;
  const blanco = (j) => { if (c[j] !== '\n' && c[j] !== '\r') c[j] = ' '; };
  while (i < c.length) {
    if (enCadena) {
      if (c[i] === '\\') { i += 2; continue; }
      if (c[i] === '"') enCadena = false;
      i++;
      continue;
    }
    if (c[i] === '"') { enCadena = true; i++; continue; }
    if (c[i] === '/' && c[i + 1] === '/') {
      while (i < c.length && c[i] !== '\n') blanco(i++);
      continue;
    }
    if (c[i] === '/' && c[i + 1] === '*') {
      blanco(i++); blanco(i++);
      while (i < c.length && !(c[i] === '*' && c[i + 1] === '/')) blanco(i++);
      if (i < c.length) { blanco(i++); blanco(i++); }
      continue;
    }
    i++;
  }
  return c.join('');
}

/** El fin de la cadena JSON que empieza en `i` (la comilla de apertura): la posición después de la de cierre. */
function finDeCadena(t, i) {
  let j = i + 1;
  while (j < t.length && t[j] !== '"') j += t[j] === '\\' ? 2 : 1;
  return j + 1;
}

/** La posición del cierre (`}` o `]`) que corresponde a la apertura en `i`, respetando cadenas; -1 si no cierra. */
function cierre(t, i) {
  let nivel = 0;
  for (let j = i; j < t.length;) {
    const ch = t[j];
    if (ch === '"') { j = finDeCadena(t, j); continue; }
    if (ch === '{' || ch === '[') nivel++;
    else if (ch === '}' || ch === ']') { nivel--; if (nivel === 0) return j; }
    j++;
  }
  return -1;
}

/**
 * FEAT-267 S4 — La entrada `lagrange` de un `.jsonc` sin parser: el arreglo `command` (de primer nivel dentro de la
 * entrada) y dónde está, en el texto original, la cadena del script. `null` si no hay una sola entrada o no se
 * entiende. Las posiciones salen del texto enmascarado, que mide lo mismo que el original.
 */
function entradaJsonc(texto) {
  const t = enmascararComentarios(texto);
  const claves = [...t.matchAll(/"lagrange"\s*:\s*\{/g)];
  if (claves.length !== 1) return null;
  const abre = claves[0].index + claves[0][0].length - 1;
  const fin = cierre(t, abre);
  if (fin < 0) return null;
  // La clave `command` a primer nivel de la entrada.
  let nivel = 0;
  let arreglo = -1;
  for (let j = abre; j < fin;) {
    const ch = t[j];
    if (ch === '"') {
      const f = finDeCadena(t, j);
      if (nivel === 1 && t.slice(j, f) === '"command"') {
        const m = /^\s*:\s*\[/.exec(t.slice(f));
        if (m) { arreglo = f + m[0].length - 1; break; }
      }
      j = f;
      continue;
    }
    if (ch === '{' || ch === '[') nivel++;
    else if (ch === '}' || ch === ']') nivel--;
    j++;
  }
  if (arreglo < 0) return null;
  const cierraArreglo = cierre(t, arreglo);
  if (cierraArreglo < 0) return null;
  let command;
  try { command = JSON.parse(t.slice(arreglo, cierraArreglo + 1).replace(/,(\s*)\]$/, '$1]')); } catch { return null; }
  const script = scriptDelComando(command);
  if (!script) return null;
  // La cadena del script (no la del ejecutable): la primera después de la primera que decodifica igual.
  let vistas = 0;
  for (let j = arreglo + 1; j < cierraArreglo;) {
    if (t[j] === '"') {
      const f = finDeCadena(t, j);
      let valor = null;
      try { valor = JSON.parse(texto.slice(j, f)); } catch { return null; }
      if (vistas > 0 && valor === script) return { command, script, span: [j, f] };
      vistas++;
      j = f;
      continue;
    }
    j++;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Fuente, clon y directorios
// ---------------------------------------------------------------------------

/** La raíz del plugin que ejecuta el script, o null si le falta algo (`no-source`). */
function detectarFuente(raiz) {
  const plugin = path.join(raiz, RELATIVO_PLUGIN);
  const mcpServer = path.join(raiz, RELATIVO_MCP);
  if (!fs.existsSync(plugin) || !fs.existsSync(mcpServer)) return null;
  let version = null;
  try { version = JSON.parse(fs.readFileSync(path.join(raiz, 'package.json'), 'utf8')).version ?? null; } catch { /* sin package.json */ }
  if (!version || !parsearSemver(version)) return null;
  const tui = path.join(raiz, RELATIVO_PLUGIN_TUI);
  const { commands, skills } = instalablesDe(raiz);
  return { root: raiz, version, plugin, pluginTui: fs.existsSync(tui) ? tui : null, mcpServer, commands, skills };
}

/** FEAT-267 S5 — Los archivos comunes bajo `dir`, recursivos y sin seguir enlaces, como rutas relativas con `/`. */
function archivosComunes(dir, rel = '') {
  let entradas = [];
  try { entradas = fs.readdirSync(rel ? path.join(dir, ...rel.split('/')) : dir, { withFileTypes: true }); } catch { return []; }
  const salida = [];
  for (const e of entradas) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) salida.push(...archivosComunes(dir, r));
    else if (e.isFile()) salida.push(r);
  }
  return salida.sort();
}

/**
 * FEAT-267 S5 — Lo que la fuente instala en la config global: `commands` (`<config>/commands/lagrange-*.md`) y
 * `skills` (cada archivo de `<config>/skills/lagrange-*`), con `rel` relativo a esa carpeta. Una copia vieja (con
 * `.opencode/commands/lagrange/`) da listas vacías.
 */
function instalablesDe(raiz) {
  const dirComandos = path.join(raiz, RELATIVO_COMANDOS);
  const commands = archivosComunes(dirComandos)
    .filter((f) => !f.includes('/') && NOMBRE_COMANDO.test(f))
    .map((f) => ({ rel: f, path: path.join(dirComandos, f) }));
  const dirSkills = path.join(raiz, RELATIVO_SKILLS);
  let entradas = [];
  try { entradas = fs.readdirSync(dirSkills, { withFileTypes: true }); } catch { /* sin skills */ }
  const skills = [];
  for (const e of entradas.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.isSymbolicLink() || !e.isDirectory() || !NOMBRE_SKILL.test(e.name)) continue;
    const archivos = archivosComunes(path.join(dirSkills, e.name));
    if (!archivos.includes('SKILL.md')) continue;
    for (const f of archivos) skills.push({ rel: `${e.name}/${f}`, path: path.join(dirSkills, e.name, ...f.split('/')) });
  }
  return { commands, skills };
}

/** FEAT-267 S5 — Qué archivos de `lista` faltan o difieren en `dir`. */
function estadoDeCopias(dir, lista) {
  const r = { dir, missing: [], stale: [] };
  for (const a of lista ?? []) {
    const destino = path.join(dir, ...a.rel.split('/'));
    if (!fs.existsSync(destino)) r.missing.push(a.rel);
    else if (sha256(destino) !== sha256(a.path)) r.stale.push(a.rel);
  }
  return r;
}

const tieneArchivosDeLagrange = (dir) =>
  fs.existsSync(path.join(dir, RELATIVO_MCP)) && fs.existsSync(path.join(dir, RELATIVO_PLUGIN));

/**
 * D12: ¿el cwd del usuario está dentro de un clon de Lagrange? Se mide sobre el
 * cwd, nunca sobre la raíz del script: el setup corre desde la caché aunque el
 * usuario esté parado en el clon.
 */
function estaDentroDelClon(cwd) {
  const git = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', timeout: 3000, windowsHide: true });
  if (git.status === 0 && git.stdout.trim()) return tieneArchivosDeLagrange(path.resolve(git.stdout.trim()));
  // Sin git: caminar hacia arriba buscando `.git` junto a los dos archivos.
  let dir = path.resolve(cwd);
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git')) && tieneArchivosDeLagrange(dir)) return true;
    const padre = path.dirname(dir);
    if (padre === dir) return false;
    dir = padre;
  }
}

/** Precedencia de la config global de opencode (§5.1). */
function resolverConfigDir({ configDir, env, home, cwd }) {
  if (configDir) return path.resolve(cwd, configDir);
  if (env.OPENCODE_CONFIG_DIR) return path.resolve(cwd, env.OPENCODE_CONFIG_DIR);
  if (env.XDG_CONFIG_HOME) return path.join(env.XDG_CONFIG_HOME, 'opencode');
  return path.join(home, '.config', 'opencode');
}

/** Lo que `plugins/cache/<mercado>/lagrange/<versión>/` tiene instalado, de la más nueva a la más vieja. */
function leerCache(claudeDir) {
  const versiones = [];
  const cache = path.join(claudeDir, 'plugins', 'cache');
  let mercados = [];
  try { mercados = fs.readdirSync(cache, { withFileTypes: true }); } catch { /* sin caché */ }
  for (const mercado of mercados) {
    if (!mercado.isDirectory()) continue;
    let dirs = [];
    try { dirs = fs.readdirSync(path.join(cache, mercado.name, 'lagrange'), { withFileTypes: true }); } catch { continue; }
    for (const d of dirs) {
      if (d.isDirectory() && parsearSemver(d.name) && !versiones.includes(d.name)) versiones.push(d.name);
    }
  }
  versiones.sort((a, b) => compararSemver(b, a));
  return { latest: versiones.find(esEstable) ?? null, versions: versiones };
}

// ---------------------------------------------------------------------------
// Config de opencode
// ---------------------------------------------------------------------------

/** La versión que codifica la ruta `.../<versión>/mcp-server/index.js`, o null. */
function versionDelComando(script) {
  if (!script || !esAbsoluta(script)) return null;
  const partes = normalizar(script).split('/');
  const n = partes.length;
  if (n < 3 || partes[n - 1] !== 'index.js' || partes[n - 2] !== 'mcp-server') return null;
  return parsearSemver(partes[n - 3]) ? partes[n - 3] : null;
}

/** El elemento del `command` que es el script (el primero después del ejecutable que no es un flag). */
function scriptDelComando(command) {
  if (!Array.isArray(command)) return null;
  return command.slice(1).find((x) => typeof x === 'string' && !x.startsWith('-')) ?? null;
}

function describirEntrada(entrada) {
  const command = Array.isArray(entrada.command) ? entrada.command : null;
  const script = scriptDelComando(command);
  const timeout = esObjeto(entrada.timeout)
    ? (typeof entrada.timeout.execution === 'number' ? entrada.timeout.execution : null)
    : (typeof entrada.timeout === 'number' ? entrada.timeout : null);
  return {
    command,
    absolute: script === null ? null : esAbsoluta(script),
    hostMarker: esObjeto(entrada.environment) && typeof entrada.environment.LAGRANGE_HOST === 'string'
      ? entrada.environment.LAGRANGE_HOST
      : null,
    timeout,
    commandVersion: versionDelComando(script),
    entryType: typeof entrada.type === 'string' ? entrada.type : null
  };
}

/**
 * Lee la config efectiva de `configDir`. Cuando hay `.json` y `.jsonc`, opencode
 * lee el último existente y gana el `.jsonc` (D5): el `.json` queda tapado.
 */
function leerConfig(configDir) {
  const json = path.join(configDir, 'opencode.json');
  const jsonc = path.join(configDir, 'opencode.jsonc');
  const hayJson = fs.existsSync(json);
  const hayJsonc = fs.existsSync(jsonc);
  const config = {
    dir: configDir,
    file: null,
    format: 'none',
    shadowed: hayJson && hayJsonc,
    shape: 'none',
    problem: null,
    ambiguous: false,
    command: null,
    absolute: null,
    hostMarker: null,
    timeout: null,
    commandVersion: null,
    entryType: null,
    text: null,
    scan: null,
    entradaJsonc: null
  };
  if (!hayJson && !hayJsonc) return config;

  const archivo = hayJsonc ? jsonc : json;
  config.file = path.basename(archivo);
  const texto = leerTexto(archivo);
  if (texto === null) {
    config.format = 'invalid';
    config.problem = 'unreadable';
    return config;
  }

  if (hayJsonc) {
    // Sin parser JSONC: escaneo de texto, solo para decidir qué fragmento mostrar.
    config.format = 'jsonc';
    config.text = texto;
    const limpio = quitarComentarios(texto);
    const lagrange = (limpio.match(/"lagrange"\s*:/g) ?? []).length;
    const tieneMcp = /"mcp"\s*:/.test(limpio);
    const tieneServers = /"servers"\s*:/.test(limpio);
    config.scan = { mcp: tieneMcp, servers: tieneServers };
    if (lagrange === 0) config.shape = 'none';
    else if (lagrange === 1 && tieneMcp && tieneServers) config.shape = 'servers';
    else if (lagrange === 1 && tieneMcp) config.shape = 'legacy';
    else { config.shape = 'both'; config.ambiguous = true; }
    config.hostMarker = /"LAGRANGE_HOST"\s*:\s*"([^"]*)"/.exec(limpio)?.[1] ?? null;
    // FEAT-267 S4: el `command` de la entrada, para saber de dónde sale el MCP y poder cambiar solo su ruta.
    if (config.shape === 'servers' || config.shape === 'legacy') {
      config.entradaJsonc = entradaJsonc(texto);
      if (config.entradaJsonc) {
        config.command = config.entradaJsonc.command;
        config.absolute = esAbsoluta(config.entradaJsonc.script);
        config.commandVersion = versionDelComando(config.entradaJsonc.script);
      }
    }
    return config;
  }

  let datos;
  try { datos = JSON.parse(texto); } catch {
    config.format = 'invalid';
    config.problem = 'invalid-json';
    return config;
  }
  config.format = 'json';
  if (!esObjeto(datos)) { config.problem = 'not-object'; return config; }
  if (datos.mcp !== undefined && !esObjeto(datos.mcp)) { config.problem = 'mcp-not-object'; return config; }
  const mcp = datos.mcp ?? {};
  if (mcp.servers !== undefined && !esObjeto(mcp.servers)) { config.problem = 'servers-not-object'; return config; }

  const nueva = esObjeto(mcp.servers) && esObjeto(mcp.servers.lagrange) ? mcp.servers.lagrange : null;
  const legacy = esObjeto(mcp.lagrange) ? mcp.lagrange : null;
  config.shape = nueva && legacy ? 'both' : nueva ? 'servers' : legacy ? 'legacy' : 'none';
  const entrada = nueva ?? legacy;
  if (entrada) Object.assign(config, describirEntrada(entrada));
  return config;
}

// ---------------------------------------------------------------------------
// opencode
// ---------------------------------------------------------------------------

/** Las funciones reales de `opencode-session.js`, cargadas solo si hacen falta (el script puede estar sin `mcp-server/`). */
function cargarHelpers() {
  return require(path.join(RAIZ_DEL_SCRIPT, 'mcp-server', 'opencode-session.js'));
}

/** El entorno con el que se lanza opencode: la misma config y el mismo HOME que usa el diagnóstico. */
function entornoDeOpencode(env, configDir, home, homeExplicito) {
  const hijo = { ...env, OPENCODE_CONFIG_DIR: configDir };
  if (homeExplicito) {
    if (process.platform === 'win32') hijo.USERPROFILE = home;
    else hijo.HOME = home;
  }
  return hijo;
}

const recortar = (s) => String(s ?? '').trim().slice(0, MAX_SALIDA_PROBE);

async function sondear(opencode, { helpers, spawn, cwd, env }) {
  opencode.probed = true;
  const correr = async (args) => {
    const r = await helpers.runProcess(opencode.bin, args, { spawnImpl: spawn, env, cwd, timeoutMs: 20_000 });
    return { code: r.code, output: recortar(r.stdout || r.stderr) };
  };
  for (const [clave, args] of [
    ['mcpList', ['mcp', 'list']],
    ['pluginList', ['plugin', 'list']],
    ['debugPaths', ['debug', 'paths', 'config']]
  ]) {
    try { opencode[clave] = await correr(args); } catch (e) { opencode[clave] = { code: null, output: e.message }; }
  }
}

// ---------------------------------------------------------------------------
// diagnose
// ---------------------------------------------------------------------------

/** Qué le falta a una config `.json` efectiva para que apunte a esta copia de Lagrange (D6/D7). */
function motivosDeMerge(config, fuente) {
  const motivos = [];
  const esperado = normalizar(fuente.mcpServer);
  if (config.shape === 'none') return ['la entrada «lagrange» no existe'];
  const script = scriptDelComando(config.command);
  if (!config.command || config.command[0] !== 'node' || !script || normalizar(script) !== esperado) {
    motivos.push(`update-command: el command debe ser node ${fuente.mcpServer}`);
  }
  if (config.hostMarker !== 'opencode') motivos.push('add-host-marker: falta LAGRANGE_HOST=opencode');
  if (config.timeout === null || config.timeout < TIMEOUT_MS) motivos.push(`update-timeout: el timeout de ejecución debe ser ${TIMEOUT_MS} ms`);
  return motivos;
}

/**
 * El informe de §5.2 más la config interna (texto del .jsonc, qué claves
 * existen) que `apply` necesita y el informe público no expone. No escribe
 * nada; con `probe` consulta el servicio de fondo de opencode. Nunca lanza por
 * falta de opencode: lo reporta.
 */
async function analizar(options = {}) {
  const env = options.env ?? process.env;
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const homeExplicito = Boolean(options.home);
  const home = path.resolve(options.home ?? os.homedir());
  const configDir = resolverConfigDir({ configDir: options.configDir, env, home, cwd });
  const claudeDir = env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(home, '.claude');

  const warnings = [];
  const actions = [];

  const fuente = detectarFuente(path.resolve(options.sourceRoot ?? RAIZ_DEL_SCRIPT));
  const insideClone = estaDentroDelClon(cwd);
  const config = leerConfig(configDir);
  const cache = leerCache(claudeDir);

  // FEAT-267 S4: de dónde sale hoy el MCP, y a dónde tiene que apuntar (`--mcp-server`, o la fuente).
  config.mcpPath = scriptDelComando(config.command);
  config.mcpOrigen = origenDelMcp(config.mcpPath, fuente);
  let destinoMcp = fuente?.mcpServer ?? null;
  // Un `--mcp-server ""` también se rechaza, no se ignora (auditoría S4, F5).
  const hayMcpPedido = options.mcpServer !== undefined && options.mcpServer !== null;
  const mcpPedido = hayMcpPedido ? mcpServerValido(options.mcpServer) : null;
  if (hayMcpPedido && !mcpPedido) {
    actions.push({ id: 'bad-mcp-server', reason: `--mcp-server ${options.mcpServer} no es el mcp-server/index.js de un árbol de Lagrange` });
  } else if (mcpPedido) {
    destinoMcp = mcpPedido;
  }
  const objetivo = fuente ? { ...fuente, mcpServer: destinoMcp } : null;

  const rutaPluginTui = path.join(configDir, 'plugins', 'lagrange-tui', 'tui.js');
  const existeTui = fs.existsSync(rutaPluginTui);
  const globalPluginTui = {
    path: rutaPluginTui,
    exists: existeTui,
    stale: Boolean(fuente?.pluginTui) && existeTui && sha256(rutaPluginTui) !== sha256(fuente.pluginTui),
    // FEAT-267 S3: `lagrange.json` junto a la TUI, con la raíz del plugin (avisos de fondo, freno de contexto, handoff).
    raiz: estadoRaizTui(path.join(path.dirname(rutaPluginTui), 'lagrange.json'), fuente?.root ?? null)
  };

  const rutaPlugin = path.join(configDir, 'plugins', 'lagrange.js');
  const existe = fs.existsSync(rutaPlugin);
  const globalPlugin = {
    path: rutaPlugin,
    exists: existe,
    stale: Boolean(fuente) && existe && sha256(rutaPlugin) !== sha256(fuente.plugin)
  };

  // FEAT-267 S5: los comandos y las skills globales, archivo por archivo.
  const globalCommands = estadoDeCopias(path.join(configDir, 'commands'), fuente?.commands);
  const globalSkills = estadoDeCopias(path.join(configDir, 'skills'), fuente?.skills);

  const host = env.OPENCODE === '1' || env.OPENCODE_SESSION_ID
    ? { detected: 'opencode', reason: env.OPENCODE === '1' ? 'OPENCODE=1' : 'OPENCODE_SESSION_ID' }
    : Object.keys(env).some((k) => k.toUpperCase().startsWith('CLAUDE_CODE_'))
      ? { detected: 'claude', reason: 'CLAUDE_CODE_*' }
      // BE-209: al final, porque un opencode o un Claude dentro de un pane de Lagrange Terminal también la tienen.
      : env.LAGRANGE_PANE_ID
        ? { detected: 'lagrange-terminal', reason: 'LAGRANGE_PANE_ID' }
        : { detected: 'unknown', reason: 'unknown' };

  // D3: `versionOpencode` corre siempre y nunca propaga: sin binario, con shim o
  // con opencode 1.x el setup tiene que seguir funcionando.
  const opencode = { probed: false, bin: null, version: null, ok: false, error: null, mcpList: null, pluginList: null, debugPaths: null };
  const entornoHijo = entornoDeOpencode(env, configDir, home, homeExplicito);
  let helpers = null;
  try {
    helpers = options.resolveBin && options.version ? null : cargarHelpers();
    const resolveBin = options.resolveBin ?? helpers.resolveOpencodeBin;
    const versionDe = options.version ?? helpers.versionOpencode;
    const explicito = options.opencodeBin ? { ...entornoHijo, OPENCODE_BIN: options.opencodeBin } : entornoHijo;
    opencode.bin = resolveBin({ env: explicito });
    opencode.version = await versionDe(opencode.bin, { env: explicito, spawnImpl: options.spawn });
    opencode.ok = true;
  } catch (e) {
    opencode.error = e instanceof Error ? e.message : String(e);
    const vieja = /found (\d+\.\d+\.\d+)/.exec(opencode.error);
    if (vieja) opencode.version = vieja[1];
    warnings.push(vieja || /\bopencode >= 2\b/.test(opencode.error)
      ? `upgrade-opencode: ${opencode.error}`
      : `install-opencode: ${opencode.error}`);
  }
  if (options.probe && opencode.ok) {
    await sondear(opencode, { helpers: helpers ?? cargarHelpers(), spawn: options.spawn, cwd, env: entornoHijo });
  }

  if (!fuente) {
    actions.push({ id: 'no-source', reason: 'este script no está dentro de un plugin de Lagrange completo (falta mcp-server/index.js, .opencode/lagrange-plugin.js o package.json): no hay qué copiar; usá el clon' });
  } else {
    if (!globalPlugin.exists) actions.push({ id: 'copy-plugin', reason: `falta ${rutaPlugin}` });
    else if (globalPlugin.stale) actions.push({ id: 'copy-plugin', reason: `${rutaPlugin} difiere de la copia ${fuente.version}` });
    if (fuente.pluginTui) {
      if (!globalPluginTui.exists) actions.push({ id: 'copy-plugin-tui', reason: `falta ${rutaPluginTui}` });
      else if (globalPluginTui.stale) actions.push({ id: 'copy-plugin-tui', reason: `${rutaPluginTui} difiere de la copia ${fuente.version}` });
      if (!globalPluginTui.raiz.ok) actions.push({ id: 'write-tui-root', reason: `${globalPluginTui.raiz.path} ${globalPluginTui.raiz.exists ? 'no apunta a' : 'falta; apunta a'} ${fuente.root}` });
    }
    const faltan = (g) => `${g.missing.length} faltan y ${g.stale.length} difieren de la copia ${fuente.version}, en ${g.dir}`;
    if (globalCommands.missing.length || globalCommands.stale.length) actions.push({ id: 'install-commands', reason: `comandos /lagrange-*: ${faltan(globalCommands)}` });
    if (globalSkills.missing.length || globalSkills.stale.length) actions.push({ id: 'install-skills', reason: `archivos de las skills lagrange-*: ${faltan(globalSkills)}` });

    if (config.format === 'invalid') {
      actions.push({ id: 'manual-merge', reason: `${config.file} no se puede leer (${config.problem}); arreglalo a mano` });
      warnings.push(`config-invalid: ${path.join(configDir, config.file)} (${config.problem})`);
    } else if (config.problem) {
      actions.push({ id: 'manual-merge', reason: `la forma del config no es la esperada (${config.problem})` });
    } else if (config.shape === 'both') {
      actions.push({ id: 'manual-merge', reason: 'hay una entrada «lagrange» en mcp.servers y otra en mcp (legacy): elegí una a mano' });
    } else if (config.entryType !== null && config.entryType !== 'local') {
      actions.push({ id: 'manual-merge', reason: `la entrada «lagrange» es de tipo ${config.entryType}, no local: no se convierte sola` });
    } else if (config.format === 'jsonc') {
      const apunta = config.mcpPath
        ? normalizar(config.mcpPath) === normalizar(objetivo.mcpServer)
        // En un JSON la barra invertida de una ruta de Windows va escapada (`C:\\x`): se deshace antes de comparar.
        : normalizar(config.text.replace(/\\\\/g, '\\')).includes(normalizar(objetivo.mcpServer));
      const listo = config.shape !== 'none' && apunta && config.hostMarker === 'opencode';
      // FEAT-267 S4: con `--mcp-server` explícito y una entrada entendible a la que solo le falta la ruta, se cambia
      // solo el texto de la ruta. Sin `--mcp-server` el .jsonc sigue sin tocarse (D5).
      const reescribible = Boolean(mcpPedido) && config.hostMarker === 'opencode' && config.entradaJsonc?.command[0] === 'node';
      if (!listo && reescribible) actions.push({ id: 'rewrite-jsonc-mcp', reason: `en ${config.file} se cambia solo la ruta del MCP a ${objetivo.mcpServer}` });
      else if (!listo) actions.push({ id: 'manual-jsonc', reason: `${config.file} es JSONC y no se reescribe: pegá el fragmento de merge` });
    } else {
      const motivos = config.format === 'none' ? [`${path.join(configDir, 'opencode.json')} no existe: se crea`] : motivosDeMerge(config, objetivo);
      if (motivos.length) actions.push({ id: 'merge-config', reason: motivos.join('; ') });
    }
    if (actions.some((a) => ['copy-plugin', 'copy-plugin-tui', 'install-commands', 'install-skills', 'write-tui-root', 'merge-config', 'rewrite-jsonc-mcp'].includes(a.id))) {
      actions.push({ id: 'restart-opencode', reason: 'después de aplicar, reiniciá opencode o corré `opencode reload`; verificá en una corrida posterior' });
    }
    if (cache.latest && compararSemver(cache.latest, fuente.version) > 0) {
      warnings.push(`copia-vieja: este script es ${fuente.version} y la caché tiene ${cache.latest}; corré el setup desde la última`);
    }
  }
  if (config.shadowed) warnings.push('shadowed: opencode.jsonc tapa a opencode.json; el .json no se toca');

  const { text, scan, problem, ambiguous, entryType, entradaJsonc: _entrada, ...configPublica } = config;
  const reporte = {
    host,
    cwd,
    insideClone,
    source: fuente,
    mcpTarget: destinoMcp,
    config: { ...configPublica, ...(problem ? { problem } : {}), ...(ambiguous ? { ambiguous } : {}), entryType },
    globalPlugin,
    globalPluginTui,
    globalCommands,
    globalSkills,
    cache,
    opencode,
    actions,
    warnings
  };
  return { reporte, config, objetivo };
}

/**
 * FEAT-267 S4 — De dónde sale el MCP: `fuente` (la copia que corre el script), `clon` (un clon de Lagrange: `.git`
 * junto al MCP y al plugin) u `otro`; `null` sin entrada.
 */
function origenDelMcp(script, fuente) {
  if (!script) return null;
  if (fuente && normalizar(script) === normalizar(fuente.mcpServer)) return 'fuente';
  if (!esAbsoluta(script)) return 'otro';
  const raiz = path.dirname(path.dirname(path.resolve(script)));
  return fs.existsSync(path.join(raiz, '.git')) && tieneArchivosDeLagrange(raiz) ? 'clon' : 'otro';
}

/** FEAT-267 S4 — `--mcp-server`: una ruta absoluta a `mcp-server/index.js` de un árbol de Lagrange; si no, null. */
function mcpServerValido(ruta) {
  if (typeof ruta !== 'string' || !esAbsoluta(ruta)) return null;
  const r = path.resolve(ruta);
  if (path.basename(r) !== 'index.js' || path.basename(path.dirname(r)) !== 'mcp-server') return null;
  return tieneArchivosDeLagrange(path.dirname(path.dirname(r))) ? r : null;
}

/** El informe de §5.2: lo que ve el usuario y lo que serializa `--json`. */
export async function diagnose(options = {}) {
  return (await analizar(options)).reporte;
}

// ---------------------------------------------------------------------------
// apply
// ---------------------------------------------------------------------------

const ESQUEMA = 'https://opencode.ai/config.json';
const MAX_BACKUPS = 5;

const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function asegurarDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/** Escritura atómica: a un temporal vecino y rename sobre el destino (D4). */
function escribirAtomico(destino, contenido) {
  const tmp = `${destino}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmp, contenido);
    fs.renameSync(tmp, destino);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ya no está */ }
    throw e;
  }
}

/** FEAT-267 S5 — Copia atómica: a un temporal vecino y rename sobre el destino. */
function copiarAtomico(origen, destino) {
  const tmp = `${destino}.tmp-${process.pid}`;
  try {
    fs.copyFileSync(origen, tmp);
    fs.renameSync(tmp, destino);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ya no está */ }
    throw e;
  }
}

/** FEAT-267 S3 — El `lagrange.json` de la TUI: si existe y si su `raiz` es la de esta copia. */
function estadoRaizTui(ruta, raiz) {
  let actual = null;
  const existe = fs.existsSync(ruta);
  try { actual = JSON.parse(fs.readFileSync(ruta, 'utf8'))?.raiz ?? null; } catch { actual = null; }
  return { path: ruta, exists: existe, ok: Boolean(raiz) && existe && actual === raiz };
}

/** Copia `origen` a `<configDir>/.backups/<prefijo>-<fecha><ext>` y rota los propios hasta MAX_BACKUPS por tipo. */
function respaldar(origen, backupsDir, prefijo, extension, ahora) {
  asegurarDir(backupsDir);
  const marca = ahora().toISOString().replace(/[:.]/g, '-');
  let destino = path.join(backupsDir, `${prefijo}-${marca}${extension}`);
  for (let i = 1; fs.existsSync(destino); i++) destino = path.join(backupsDir, `${prefijo}-${marca}-${i}${extension}`);
  fs.copyFileSync(origen, destino);
  const propios = fs.readdirSync(backupsDir)
    .filter((f) => f.startsWith(`${prefijo}-`) && f.endsWith(extension))
    .sort();
  for (const viejo of propios.slice(0, Math.max(0, propios.length - MAX_BACKUPS))) {
    try { fs.rmSync(path.join(backupsDir, viejo), { force: true }); } catch { /* el siguiente apply lo reintenta */ }
  }
  return destino;
}

/** La entrada `mcp.servers.lagrange` que se escribe (D6/D7). `legacy` conserva el timeout numérico de `mcp.lagrange`. */
function entradaNueva(fuente, { legacy = false } = {}) {
  return {
    type: 'local',
    command: ['node', fuente.mcpServer],
    environment: { LAGRANGE_HOST: 'opencode' },
    timeout: legacy ? TIMEOUT_MS : { ...TIMEOUT_SERVICIO }
  };
}

/** Fusiona la entrada en `datos` (el .json ya parseado) y devuelve la forma resultante. */
function fusionarEntrada(datos, fuente) {
  const mcp = esObjeto(datos.mcp) ? datos.mcp : (datos.mcp = {});
  const legacy = esObjeto(mcp.lagrange) && !(esObjeto(mcp.servers) && esObjeto(mcp.servers.lagrange));
  let entrada;
  if (legacy) {
    entrada = mcp.lagrange;
  } else {
    if (!esObjeto(mcp.servers)) mcp.servers = {};
    entrada = esObjeto(mcp.servers.lagrange) ? mcp.servers.lagrange : (mcp.servers.lagrange = { type: 'local' });
  }
  if (typeof entrada.type !== 'string') entrada.type = 'local';
  entrada.command = ['node', fuente.mcpServer];
  entrada.environment = { ...(esObjeto(entrada.environment) ? entrada.environment : {}), LAGRANGE_HOST: 'opencode' };
  if (typeof entrada.timeout === 'number') {
    entrada.timeout = Math.max(entrada.timeout, TIMEOUT_MS);
  } else if (esObjeto(entrada.timeout)) {
    const actual = typeof entrada.timeout.execution === 'number' ? entrada.timeout.execution : 0;
    entrada.timeout = { startup: TIMEOUT_SERVICIO.startup, catalog: TIMEOUT_SERVICIO.catalog, ...entrada.timeout, execution: Math.max(actual, TIMEOUT_MS) };
  } else {
    entrada.timeout = legacy ? TIMEOUT_MS : { ...TIMEOUT_SERVICIO };
  }
  return legacy ? 'legacy' : 'servers';
}

/** El fragmento que el usuario pega en su .jsonc (§5.3.8): siempre con `"type": "local"`. */
function fragmentoJsonc(config, fuente) {
  const sangrar = (obj, n) => JSON.stringify(obj, null, 2).split('\n').map((l, i) => (i === 0 ? l : ' '.repeat(n) + l)).join('\n');
  const servidor = entradaNueva(fuente);
  if (config.ambiguous || config.shape === 'both') {
    return {
      where: 'el config está ambiguo: dejá una sola entrada «lagrange» y borrá la otra',
      text: `"mcp": {\n  "servers": {\n    "lagrange": ${sangrar(servidor, 4)}\n  }\n}`
    };
  }
  if (config.shape === 'legacy') {
    return { where: 'reemplazá la entrada «mcp.lagrange» (legacy)', text: `"lagrange": ${sangrar(entradaNueva(fuente, { legacy: true }), 0)}` };
  }
  if (config.shape === 'servers') {
    return { where: 'reemplazá la entrada «mcp.servers.lagrange»', text: `"lagrange": ${sangrar(servidor, 0)}` };
  }
  if (!config.scan?.mcp) {
    return { where: 'agregá en la raíz del objeto', text: `"mcp": {\n  "servers": {\n    "lagrange": ${sangrar(servidor, 4)}\n  }\n}` };
  }
  if (!config.scan.servers) {
    return { where: 'agregá dentro de «mcp»', text: `"servers": {\n  "lagrange": ${sangrar(servidor, 2)}\n}` };
  }
  return { where: 'agregá dentro de «mcp.servers»', text: `"lagrange": ${sangrar(servidor, 0)}` };
}

/**
 * §5.3: aplica lo que el diagnóstico encontró. Exige `yes: true`. Todos los
 * abortos se resuelven antes de escribir nada (preflight); después se copia el
 * plugin y se fusiona la config `.json`. Un `.jsonc` nunca se reescribe, salvo con `--mcp-server`, que cambia solo la
 * ruta del `command` de la entrada `lagrange` (FEAT-267 S4).
 *
 * Devuelve `{ status, abort, changes, fragment, notes, report }`; `status` es
 * `aborted`, `applied` o `noop`.
 */
export async function apply(options = {}) {
  if (options.yes !== true) throw new Error('apply necesita yes: true (--yes): no se escribe nada sin confirmación');
  const ahora = options.now ?? (() => new Date());
  const { reporte, config, objetivo } = await analizar(options);
  const fuente = reporte.source;
  const resultado = { status: 'noop', abort: null, changes: [], fragment: null, notes: [], report: reporte };
  const abortar = (id, reason, fragment = null) => {
    resultado.status = 'aborted';
    resultado.abort = { id, reason };
    resultado.fragment = fragment;
    return resultado;
  };

  if (!fuente) return abortar('no-source', reporte.actions.find((a) => a.id === 'no-source')?.reason ?? 'sin fuente');

  // BE-167: dentro del clon también se instala el global (el repo solo trae el
  // addon `lagrange-addon`); `insideClone` queda como dato del reporte.
  if (reporte.insideClone) {
    resultado.notes.push(`El cwd está dentro de un clon de Lagrange: el plugin global y el MCP apuntan a ${fuente.root}. Si esa ruta es el clon y no querés que dependan de él, corré el setup desde la caché instalada de Claude Code.`);
  }

  // El gate de versión usa el reporte de diagnose(): no se vuelve a llamar a versionOpencode.
  const op = reporte.opencode;
  const mayor = op.version ? Number(op.version.split('.')[0]) : null;
  if (!op.ok || (mayor !== null && mayor < 2)) {
    const vieja = Boolean(op.version) || /\bopencode >= 2\b/.test(op.error ?? '');
    return abortar(vieja ? 'upgrade-opencode' : 'install-opencode', op.error ?? `opencode >= 2 required (found ${op.version})`);
  }

  // Preflight: nada se copia antes de resolver estos abortos.
  const malMcp = reporte.actions.find((a) => a.id === 'bad-mcp-server');
  if (malMcp) return abortar('bad-mcp-server', malMcp.reason);
  const bloqueo = reporte.actions.find((a) => a.id === 'manual-merge');
  if (bloqueo) {
    const fragment = config.format === 'jsonc' && (config.ambiguous || config.shape === 'both') ? fragmentoJsonc(config, objetivo) : null;
    return abortar('manual-merge', bloqueo.reason, fragment);
  }
  if (reporte.cache.latest && compararSemver(reporte.cache.latest, fuente.version) > 0) {
    if (options.force !== true) {
      return abortar('downgrade', `este script es ${fuente.version} y la caché tiene ${reporte.cache.latest}: re-ejecutá el setup desde la última versión (o usá --force)`);
    }
    resultado.notes.push(`--force: se aplica ${fuente.version} aunque la caché tiene ${reporte.cache.latest}.`);
  }

  const configDir = reporte.config.dir;
  const backupsDir = path.join(configDir, '.backups');
  try {
    // 7. El plugin global.
    const destinoPlugin = reporte.globalPlugin.path;
    if (!reporte.globalPlugin.exists || reporte.globalPlugin.stale) {
      asegurarDir(path.dirname(destinoPlugin));
      const antes = reporte.globalPlugin.exists ? sha256(destinoPlugin) : null;
      const respaldo = reporte.globalPlugin.exists ? respaldar(destinoPlugin, backupsDir, 'lagrange', '.js', ahora) : null;
      const tmp = `${destinoPlugin}.tmp-${process.pid}`;
      try {
        fs.copyFileSync(fuente.plugin, tmp);
        fs.renameSync(tmp, destinoPlugin);
      } catch (e) {
        try { fs.rmSync(tmp, { force: true }); } catch { /* ya no está */ }
        throw e;
      }
      resultado.changes.push({ what: 'plugin', path: destinoPlugin, backup: respaldo, from: antes?.slice(0, 12) ?? null, to: sha256(destinoPlugin).slice(0, 12) });
    }

    // 7b. FEAT-267: la parte TUI, igual que el plugin (backup con otro prefijo: `lagrange-` rota los del plugin).
    const tui = reporte.globalPluginTui;
    if (fuente.pluginTui && (!tui.exists || tui.stale)) {
      asegurarDir(path.dirname(tui.path));
      const antes = tui.exists ? sha256(tui.path) : null;
      const respaldo = tui.exists ? respaldar(tui.path, backupsDir, 'tui-lagrange', '.js', ahora) : null;
      const tmp = `${tui.path}.tmp-${process.pid}`;
      try {
        fs.copyFileSync(fuente.pluginTui, tmp);
        fs.renameSync(tmp, tui.path);
      } catch (e) {
        try { fs.rmSync(tmp, { force: true }); } catch { /* ya no está */ }
        throw e;
      }
      resultado.changes.push({ what: 'plugin-tui', path: tui.path, backup: respaldo, from: antes?.slice(0, 12) ?? null, to: sha256(tui.path).slice(0, 12) });
    }

    // 7b'. FEAT-267 S5: los comandos y las skills globales. Van antes de la raíz, que se escribe al final: una raíz al
    // día implica que las copias salieron de esa versión. Lo que se reemplaza se respalda con `cmd-*` / `skill-*`
    // (no `lagrange-*`, que rota los respaldos del plugin). No se borra nada que la copia ya no traiga.
    for (const [what, g, lista, prefijo] of [
      ['commands', reporte.globalCommands, fuente.commands, 'cmd'],
      ['skills', reporte.globalSkills, fuente.skills, 'skill']
    ]) {
      const tocar = new Set([...g.missing, ...g.stale]);
      if (!tocar.size) continue;
      // Se informa recién con el primer archivo copiado: un fallo antes no figura como «ya se hizo» (auditoría F1).
      const cambio = { what, path: g.dir, files: [], backups: [] };
      for (const a of lista) {
        if (!tocar.has(a.rel)) continue;
        const destino = path.join(g.dir, ...a.rel.split('/'));
        asegurarDir(path.dirname(destino));
        if (g.stale.includes(a.rel)) {
          const ext = path.extname(a.rel);
          cambio.backups.push(respaldar(destino, backupsDir, `${prefijo}-${a.rel.slice(0, a.rel.length - ext.length).replace(/\//g, '-')}`, ext, ahora));
        }
        copiarAtomico(a.path, destino);
        if (!cambio.files.length) resultado.changes.push(cambio);
        cambio.files.push(a.rel);
      }
    }

    // 8. La config.
    if (config.format === 'jsonc') {
      if (reporte.actions.some((a) => a.id === 'manual-jsonc')) resultado.fragment = fragmentoJsonc(config, objetivo);
      // FEAT-267 S4: solo el texto de la ruta; comentarios y formato quedan como estaban.
      if (reporte.actions.some((a) => a.id === 'rewrite-jsonc-mcp')) {
        const destino = path.join(configDir, config.file);
        const [inicio, fin] = config.entradaJsonc.span;
        const nuevo = `${config.text.slice(0, inicio)}${JSON.stringify(objetivo.mcpServer)}${config.text.slice(fin)}`;
        const respaldo = respaldar(destino, backupsDir, 'opencode', '.jsonc', ahora);
        escribirAtomico(destino, nuevo);
        resultado.changes.push({ what: 'config', path: destino, backup: respaldo, created: false, mcp: objetivo.mcpServer });
      }
    } else if (config.format === 'none') {
      const nueva = { $schema: ESQUEMA, mcp: { servers: { lagrange: entradaNueva(objetivo) } } };
      asegurarDir(configDir);
      const destino = path.join(configDir, 'opencode.json');
      escribirAtomico(destino, `${JSON.stringify(nueva, null, 2)}\n`);
      resultado.changes.push({ what: 'config', path: destino, backup: null, created: true });
    } else {
      const destino = path.join(configDir, config.file);
      const datos = JSON.parse(fs.readFileSync(destino, 'utf8'));
      const original = JSON.parse(JSON.stringify(datos));
      fusionarEntrada(datos, objetivo);
      if (!igual(original, datos)) {
        const respaldo = respaldar(destino, backupsDir, 'opencode', '.json', ahora);
        escribirAtomico(destino, `${JSON.stringify(datos, null, 2)}\n`);
        resultado.changes.push({ what: 'config', path: destino, backup: respaldo, created: false });
      }
    }

    // 9. FEAT-267 S3: `lagrange.json` con la raíz de esta copia, junto a la TUI. S5: va al final de todo, así una raíz al
    // día implica que el plugin, la TUI, los comandos, las skills y la config de esta copia ya se escribieron.
    if (fuente.pluginTui && !tui.raiz.ok) {
      asegurarDir(path.dirname(tui.raiz.path));
      const respaldo = tui.raiz.exists ? respaldar(tui.raiz.path, backupsDir, 'tui-raiz', '.json', ahora) : null;
      const tmp = `${tui.raiz.path}.tmp-${process.pid}`;
      try {
        fs.writeFileSync(tmp, `${JSON.stringify({ raiz: fuente.root }, null, 2)}\n`);
        fs.renameSync(tmp, tui.raiz.path);
      } catch (e) {
        try { fs.rmSync(tmp, { force: true }); } catch { /* ya no está */ }
        throw e;
      }
      resultado.changes.push({ what: 'tui-root', path: tui.raiz.path, backup: respaldo, created: !tui.raiz.exists });
    }
  } catch (e) {
    return abortar('write-failed', `${e instanceof Error ? e.message : e}${resultado.changes.length ? ` (ya se hizo: ${resultado.changes.map((c) => c.what).join(', ')})` : ''}`);
  }

  // 10. No se verifica «connected» en el acto: el servicio de fondo puede tener la config vieja.
  if (resultado.changes.length) {
    resultado.status = 'applied';
    resultado.notes.push('Reiniciá opencode o corré `opencode reload`; verificá en una corrida posterior con `opencode mcp list` y `opencode plugin list`.');
  }
  if (options.probe) resultado.notes.push('Los resultados de --probe son el estado previo a la escritura: no reflejan lo que se aplicó.');
  return resultado;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parsearArgumentos(argv) {
  const opciones = {};
  const valor = (i, nombre) => {
    if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new Error(`${nombre} necesita un valor`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--diagnose') opciones.diagnose = true;
    else if (a === '--apply') opciones.apply = true;
    else if (a === '--yes') opciones.yes = true;
    else if (a === '--force') opciones.force = true;
    else if (a === '--json') opciones.json = true;
    else if (a === '--probe') opciones.probe = true;
    else if (a === '--cwd') opciones.cwd = valor(i++, a);
    else if (a === '--home') opciones.home = valor(i++, a);
    else if (a === '--config-dir') opciones.configDir = valor(i++, a);
    else if (a === '--opencode-bin') opciones.opencodeBin = valor(i++, a);
    else if (a === '--mcp-server') opciones.mcpServer = valor(i++, a);
    else throw new Error(`argumento desconocido: ${a}`);
  }
  return opciones;
}

export function informe(r) {
  const l = [];
  l.push(`Host: ${r.host.detected} (${r.host.reason})`);
  l.push(`cwd: ${r.cwd}${r.insideClone ? '  — dentro de un clon de Lagrange' : ''}`);
  l.push(r.source ? `Fuente: Lagrange ${r.source.version} en ${r.source.root}` : 'Fuente: ninguna (no-source)');
  const c = r.config;
  l.push(`Config de opencode: ${c.dir}`);
  l.push(c.file
    ? `  efectiva: ${c.file} (${c.format}${c.shadowed ? ', tapa a opencode.json' : ''}); forma: ${c.shape}`
    : '  sin opencode.json ni opencode.jsonc');
  if (c.command) l.push(`  command: ${c.command.join(' ')}${c.absolute === false ? '  (ruta relativa)' : ''}${c.commandVersion ? `  [v${c.commandVersion}]` : ''}`);
  if (c.hostMarker !== null || c.timeout !== null) l.push(`  LAGRANGE_HOST: ${c.hostMarker ?? '—'}; timeout: ${c.timeout ?? '—'}`);
  if (c.mcpOrigen) l.push(`  MCP desde: ${({ fuente: 'esta copia', clon: 'un clon', otro: 'otra ruta' })[c.mcpOrigen]} (${c.mcpPath})`);
  l.push(`Plugin global: ${r.globalPlugin.exists ? (r.globalPlugin.stale ? 'desactualizado' : 'al día') : 'no está'} (${r.globalPlugin.path})`);
  if (r.globalPluginTui) l.push(`Plugin TUI (puente con Lagrange Terminal): ${r.globalPluginTui.exists ? (r.globalPluginTui.stale ? 'desactualizado' : 'al día') : 'no está'} (${r.globalPluginTui.path})`);
  for (const [nombre, g, lista] of [['Comandos globales (/lagrange-*)', r.globalCommands, r.source?.commands], ['Skills globales (lagrange-*)', r.globalSkills, r.source?.skills]]) {
    if (!g || !r.source) continue;
    const pendientes = g.missing.length + g.stale.length;
    l.push(`${nombre}: ${!lista?.length ? 'esta copia no los trae' : pendientes ? `${g.missing.length} faltan, ${g.stale.length} desactualizados` : 'al día'} (${g.dir})`);
  }
  if (r.globalPluginTui?.raiz) l.push(`Raíz del plugin para la TUI: ${r.globalPluginTui.raiz.ok ? 'al día' : r.globalPluginTui.raiz.exists ? 'apunta a otra copia' : 'no está'} (${r.globalPluginTui.raiz.path})`);
  const vistas = r.cache.versions.slice(0, 5).join(', ') + (r.cache.versions.length > 5 ? `, … (${r.cache.versions.length} en total)` : '');
  l.push(`Caché de Claude Code: ${r.cache.versions.length ? `${vistas}; última estable ${r.cache.latest ?? '—'}` : 'vacía'}`);
  const o = r.opencode;
  l.push(o.ok ? `opencode: ${o.version} (${o.bin})` : `opencode: no disponible${o.version ? ` (versión ${o.version})` : ''} — ${o.error}`);
  if (o.probed) {
    for (const k of ['mcpList', 'pluginList', 'debugPaths']) {
      if (o[k]) l.push(`  ${k}: exit ${o[k].code}\n${o[k].output.split('\n').map((x) => `    ${x}`).join('\n')}`);
    }
  }
  l.push('');
  l.push(r.actions.length ? 'Acciones:' : 'Acciones: ninguna, todo está al día.');
  for (const a of r.actions) l.push(`  - ${a.id}: ${a.reason}`);
  if (r.warnings.length) {
    l.push('Avisos:');
    for (const w of r.warnings) l.push(`  - ${w}`);
  }
  return l.join('\n');
}

const USO = `Uso:
  node scripts/opencode-setup.mjs --diagnose [--json] [--probe]
  node scripts/opencode-setup.mjs --apply --yes [--json] [--probe] [--force] [--mcp-server <ruta>]
Opciones: --cwd <dir> --home <dir> --config-dir <dir> --opencode-bin <path>
  --mcp-server: el mcp-server/index.js que usa el MCP (por defecto, el de esta copia); con un .jsonc, cambia solo esa ruta`;

function informeDeApply(r) {
  const l = [];
  const estados = { applied: 'aplicado', noop: 'nada que cambiar', aborted: 'abortado' };
  l.push(`Resultado: ${estados[r.status]}`);
  if (r.abort) l.push(`  ${r.abort.id}: ${r.abort.reason}`);
  for (const c of r.changes) {
    if (c.files) {
      l.push(`  ${c.what === 'commands' ? 'comandos' : 'skills'}: ${c.files.join(', ')} en ${c.path}${c.backups.length ? `\n    backups: ${c.backups.join(', ')}` : ''}`);
      continue;
    }
    l.push(`  ${({ plugin: 'plugin', 'plugin-tui': 'plugin TUI', 'tui-root': 'raíz de la TUI', config: 'config' })[c.what] ?? c.what}: ${c.created ? 'creado' : 'escrito'} ${c.path}${c.from || c.to ? ` (${c.from ?? 'nuevo'} → ${c.to})` : ''}${c.backup ? `\n    backup: ${c.backup}` : ''}`);
  }
  if (r.fragment) l.push(`\nFragmento para tu opencode.jsonc (${r.fragment.where}):\n${r.fragment.text}`);
  for (const n of r.notes) l.push(`  ${n}`);
  return l.join('\n');
}

async function main(argv) {
  let opciones;
  try { opciones = parsearArgumentos(argv); } catch (e) {
    console.error(`${e.message}\n${USO}`);
    return 2;
  }
  if (opciones.diagnose === opciones.apply) {
    console.error(`Hay que elegir exactamente uno: --diagnose o --apply.\n${USO}`);
    return 2;
  }
  if (opciones.apply && opciones.yes !== true) {
    console.error(`--apply escribe en tu config global de opencode y exige --yes. No se escribió nada.\n${USO}`);
    return 2;
  }
  if (opciones.diagnose) {
    const reporte = await diagnose(opciones);
    console.log(opciones.json ? JSON.stringify(reporte, null, 2) : informe(reporte));
    return 0;
  }
  const resultado = await apply(opciones);
  // V19: el resumen del diagnóstico sale siempre, aunque haya early-return.
  console.log(opciones.json ? JSON.stringify(resultado, null, 2) : `${informe(resultado.report)}\n\n${informeDeApply(resultado)}`);
  return resultado.status === 'aborted' ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((codigo) => { process.exitCode = codigo; }, (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
