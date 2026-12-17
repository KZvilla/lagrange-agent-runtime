'use strict';

/**
 * FEAT-266 S2 — El grupo «Motores y cuentas»: agy, Claude Code, opencode, las cuentas de Claude con su versión del
 * plugin (`instalaciones.versionesInstaladas`), los roles y lo que cada uno necesita, y las claves y tokens.
 *
 * §8 F1: ningún secreto se lee. El estado sale de `secretos.estadoDeVariable` y `ultimaResolucion` (lo que este
 * proceso ya resolvió), sin abrir KeePassXC. Los valores del `.env` se usan solo para saber si hay literal o
 * referencia, y no salen de esta función.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const secretos = require('../lib/secretos.js');
const instalaciones = require('../lib/instalaciones.js');
const { esCarpeta, esArchivo, elemento, grupo } = require('./comun.js');

const G = 'motores';

/** Claves y tokens: variable → `{ nombre, motor, referencia por defecto, pista }`. */
const SECRETOS = Object.freeze({
  OPENCODE_GO_API_KEY: { nombre: 'Clave de OpenCode Go', motor: 'opencode-go', pista: 'G' },
  DEEPSEEK_API_KEY: { nombre: 'Clave de DeepSeek', motor: 'deepseek', pista: 'G' },
  HF_TOKEN: { nombre: 'Token de Hugging Face (descargas)', defecto: 'keepassxc:huggingface', pista: 'desktop' },
  CIVITAI_TOKEN: { nombre: 'Token de Civitai (descargas)', defecto: 'keepassxc:civitai', pista: 'desktop' }
});

/** El estado de un secreto sin leerlo: `{ estado, detalle }`. */
function estadoSecreto(variable, crudo, defecto = null) {
  const valor = typeof crudo === 'string' && crudo.trim() ? crudo : defecto;
  const ev = secretos.estadoDeVariable(valor, variable);
  if (!ev.key) return { estado: 'falta', detalle: 'No está en el .env del bridge.' };
  if (ev.origen === 'literal') return { estado: 'presente', detalle: 'En el .env del bridge.' };
  const u = secretos.ultimaResolucion(variable);
  const donde = `En KeePassXC (${valor.trim()})`;
  if (!u) return { estado: 'desconocido', detalle: `${donde}: se lee cuando se usa${defecto && valor === defecto ? ' (referencia por defecto)' : ''}.` };
  if (u.estado === 'ok') return { estado: 'presente', detalle: `${donde}: leída en este proceso.` };
  if (u.codigo === 'sin-entrada') return { estado: 'falta', detalle: `${donde}: no está la entrada.` };
  return { estado: 'desconocido', detalle: `${donde}: ${u.motivo || u.codigo || 'no se pudo leer'}.` };
}

/** La versión más alta de Claude Code en `~\.local\share\claude\versions` (como FEAT-265 en Rust). */
function versionClaudeEn(home) {
  let es;
  try { es = fs.readdirSync(path.join(home, '.local', 'share', 'claude', 'versions')); } catch { return null; }
  const v = es.filter((n) => /^\d+\.\d+\.\d+$/.test(n)).map((n) => [n, n.split('.').map(Number)]);
  v.sort((a, b) => b[1][0] - a[1][0] || b[1][1] - a[1][1] || b[1][2] - a[1][2]);
  return v.length ? v[0][0] : null;
}

/** El primer `<nombre>` del PATH (`where.exe`), o `null`. Una sola llamada, al armar. */
function enPath(nombre, { ejecutar = execFileSync, plataforma = process.platform } = {}) {
  try {
    const s = ejecutar(plataforma === 'win32' ? 'where.exe' : 'which', [nombre], { encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    return String(s || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || null;
  } catch {
    return null;
  }
}

/** Las cuentas de Claude: la principal, `motores.cuentas` y las `~\.claude-*` (FEAT-265 v0.81.1), sin repetir. */
function cuentasDe(config, home) {
  const lista = [{ nombre: 'principal', dir: path.join(home, '.claude') }];
  const expandir = (d) => (typeof d === 'string' ? path.resolve(d.replace(/^~(?=$|[\\/])/, home)) : null);
  const cuentas = config && config.motores && config.motores.cuentas && typeof config.motores.cuentas === 'object' ? config.motores.cuentas : {};
  for (const [nombre, c] of Object.entries(cuentas)) {
    const dir = expandir(c && c.configDir);
    if (dir) lista.push({ nombre, dir });
  }
  try {
    for (const e of fs.readdirSync(home, { withFileTypes: true })) {
      if (e.isDirectory() && !e.isSymbolicLink() && /^\.claude-.+/.test(e.name)) lista.push({ nombre: e.name.slice(1), dir: path.join(home, e.name) });
    }
  } catch {}
  const vistas = new Set();
  return lista.filter((c) => { const k = c.dir.toLowerCase(); if (vistas.has(k)) return false; vistas.add(k); return true; });
}

/**
 * `envBridge`: los valores del `.env` del bridge (literal o referencia), para el estado de los secretos.
 * `resolverAgy`, `resolverClaude` y `enPath` se inyectan en los tests.
 */
function grupoMotores({ config = {}, home, envBridge = {}, resolverAgy = null, resolverClaude = null, buscar = enPath } = {}) {
  const elementos = [];
  const roles = config && config.motores && config.motores.roles && typeof config.motores.roles === 'object' ? config.motores.roles : {};
  const usosDe = (motor) => Object.entries(roles).filter(([, r]) => r && r.motor === motor).map(([id]) => `rol ${id}`);

  // agy
  const agy = (resolverAgy || (() => require('../motores/antigravity/bin.js').resolveAgyBin()))();
  const agyOk = typeof agy === 'string' && path.isAbsolute(agy) && esArchivo(agy);
  const usosAgy = usosDe('agy');
  elementos.push(elemento({ grupo: G, clave: 'agy', nombre: 'Antigravity CLI (agy)', tipo: 'app', estado: agyOk ? 'presente' : usosAgy.length ? 'falta' : 'no-configurado', ruta: agyOk ? agy : null, usos: usosAgy, pista: 'A', detalle: agyOk ? null : 'No está en el PATH ni en %LOCALAPPDATA%\\agy\\bin.' }));

  // Claude Code
  const cl = (resolverClaude || ((c) => require('../motores/claude-ejecutar.js').resolverBinario(c)))(config);
  const ver = versionClaudeEn(home);
  elementos.push(elemento({ grupo: G, clave: 'claude', nombre: `Claude Code${ver ? ` ${ver}` : ''}`, tipo: 'app', estado: cl.ok ? 'presente' : 'falta', ruta: cl.ok ? cl.bin : null, usos: usosDe('claude'), pista: 'F', detalle: cl.ok ? null : cl.motivo }));

  // opencode (solo la pista H; el motor opencode-go va por HTTP y no lo necesita)
  const oc = buscar('opencode');
  elementos.push(elemento({ grupo: G, clave: 'opencode', nombre: 'opencode', tipo: 'app', estado: oc ? 'presente' : 'no-configurado', ruta: oc, usos: [], pista: 'H', detalle: oc ? null : 'Opcional: solo para usar Lagrange desde opencode (pista H).' }));

  // Cuentas de Claude y su versión del plugin
  const cuentas = cuentasDe(config, home);
  const versiones = instalaciones.versionesInstaladas({ todas: cuentas });
  for (const c of cuentas) {
    const v = versiones.find((x) => x.dir === c.dir) || {};
    const existe = esCarpeta(c.dir);
    elementos.push(elemento({
      grupo: G, clave: `cuenta/${c.nombre}`, nombre: `Cuenta ${c.nombre}`, tipo: 'cuenta', estado: existe ? 'presente' : 'falta', ruta: c.dir, pista: 'F',
      detalle: !existe ? 'La carpeta de la cuenta no existe.' : v.version ? `Lagrange ${v.version} instalado.` : 'Lagrange no está instalado en esta cuenta.'
    }));
  }

  // Claves y tokens (sin leerlos)
  const usosSecreto = (s) => (s.motor ? usosDe(s.motor) : ['descargas del inventario']);
  for (const [variable, s] of Object.entries(SECRETOS)) {
    const e = estadoSecreto(variable, envBridge[variable], s.defecto || null);
    const usos = usosSecreto(s);
    const estado = e.estado === 'falta' && s.motor && !usos.length ? 'no-configurado' : e.estado;
    elementos.push(elemento({ grupo: G, clave: `secreto/${variable}`, nombre: s.nombre, tipo: 'secreto', estado, usos, pista: s.pista, detalle: `${variable}: ${e.detalle}` }));
  }

  // Los roles y si su motor tiene lo que necesita
  const necesita = { agy: () => agyOk, claude: () => cl.ok, 'opencode-go': () => estadoSecreto('OPENCODE_GO_API_KEY', envBridge.OPENCODE_GO_API_KEY).estado, deepseek: () => estadoSecreto('DEEPSEEK_API_KEY', envBridge.DEEPSEEK_API_KEY).estado };
  for (const [id, r] of Object.entries(roles)) {
    if (!r || typeof r.motor !== 'string') continue;
    const n = necesita[r.motor] ? necesita[r.motor]() : null;
    const estado = n === true || n === 'presente' ? 'presente' : n === false || n === 'falta' ? 'falta' : 'desconocido';
    elementos.push(elemento({ grupo: G, clave: `rol/${id}`, nombre: `Rol ${id}`, tipo: 'rol', estado, usos: [], pista: r.motor === 'agy' ? 'A' : 'G', detalle: `${r.motor}${r.modelo ? ` · ${r.modelo}` : ''}${r.esfuerzo ? ` · ${r.esfuerzo}` : ''}` }));
  }
  return grupo({ id: G, nombre: 'Motores y cuentas', carpetas: [], elementos });
}

module.exports = { SECRETOS, estadoSecreto, versionClaudeEn, enPath, cuentasDe, grupoMotores };
