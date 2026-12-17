'use strict';

/**
 * FEAT-266 S2 — El grupo «Voz»: Voicebox, OmniVoice y los modelos de la caché de Hugging Face que pide cada voz
 * configurada. Ubica todo con lo que ya usa el plugin (`voicebox-server.voiceboxDataDir`/`resolverEjecutable`,
 * `omnivoice.rutasOmni`). No consulta Voicebox ni OmniVoice (§7): mira el disco. El venv y el backend no se recorren
 * (decenas de miles de archivos): solo si existen.
 */

const fs = require('node:fs');
const path = require('node:path');
const vb = require('../voicebox-server.js');
const omni = require('../omnivoice.js');
const { esCarpeta, esArchivo, tamanoDe, elemento, grupo } = require('./comun.js');

const G = 'voz';

/** El repo de Hugging Face de un motor de Voicebox (`ttsModelName`: `qwen-tts-<t>` / `qwen-custom-voice-<t>`). */
function repoDeMotor(engine, tamano) {
  const t = /^\d+(\.\d+)?B$/.test(String(tamano || '')) ? tamano : '1.7B';
  if (engine === 'qwen') return `Qwen/Qwen3-TTS-12Hz-${t}-Base`;
  if (engine === 'qwen_custom_voice') return `Qwen/Qwen3-TTS-12Hz-${t}-CustomVoice`;
  return null;
}

/** La caché de Hugging Face: `HF_HUB_CACHE`, `HF_HOME\hub` o `~\.cache\huggingface\hub`. */
function cacheHf(env, home) {
  if (env.HF_HUB_CACHE) return path.resolve(env.HF_HUB_CACHE);
  if (env.HF_HOME) return path.join(path.resolve(env.HF_HOME), 'hub');
  return path.join(home, '.cache', 'huggingface', 'hub');
}

/** Los repos de la caché: `models--org--nombre` → `{ id, ruta }` (solo carpetas, sin enlaces). */
function reposEn(cache) {
  let es;
  try { es = fs.readdirSync(cache, { withFileTypes: true }); } catch { return []; }
  return es
    .filter((e) => e.isDirectory() && !e.isSymbolicLink() && e.name.startsWith('models--'))
    .map((e) => ({ id: e.name.slice('models--'.length).split('--').join('/'), ruta: path.join(cache, e.name) }));
}

/** ¿El repo tiene algún archivo bajado (`snapshots/<rev>/…`)? */
function bajado(ruta) {
  const snaps = path.join(ruta, 'snapshots');
  let revs;
  try { revs = fs.readdirSync(snaps); } catch { return false; }
  return revs.some((r) => { try { return fs.readdirSync(path.join(snaps, r)).length > 0; } catch { return false; } });
}

/** Las voces configuradas: `{ proveedor, motor, tamano, perfil, uso }`. */
function vocesDe(config) {
  const vs = config && config.voice_setup && typeof config.voice_setup === 'object' ? config.voice_setup : {};
  const salida = [];
  for (const [l, d] of Object.entries(vs.defaults || {})) {
    const a = d && d.audio;
    if (a && a.provider) salida.push({ proveedor: a.provider, motor: a.engine || null, tamano: a.model_size || null, perfil: a.profile || null, uso: `voz ${l}` });
  }
  for (const [l, lista] of Object.entries(vs.fallbacks || {})) {
    for (const f of Array.isArray(lista) ? lista : []) {
      if (f && f.provider) salida.push({ proveedor: f.provider, motor: f.engine || null, tamano: f.model_size || null, perfil: f.profile || null, uso: `voz ${l} (respaldo)` });
    }
  }
  for (const [perfil, proveedor] of Object.entries(config && config.voz_por_perfil && typeof config.voz_por_perfil === 'object' ? config.voz_por_perfil : {})) {
    if (typeof proveedor === 'string') salida.push({ proveedor, motor: null, tamano: null, perfil, uso: `perfil ${perfil}` });
  }
  return salida;
}

function grupoVoz({ config = {}, env = process.env, home } = {}) {
  const voces = vocesDe(config);
  const usa = (p) => voces.filter((v) => v.proveedor === p);
  const elementos = [];
  const carpetas = [];
  const avisos = [];

  // Voicebox
  const dataVb = vb.voiceboxDataDir(env);
  const exe = vb.resolverEjecutable({ env, config: { voiceboxServerExe: config.voicebox_server_exe || null }, dataDir: dataVb });
  const conVb = usa('voicebox');
  const usosVb = conVb.map((v) => `${v.uso}${v.perfil ? `: ${v.perfil}` : ''}`);
  elementos.push(elemento({
    grupo: G, clave: 'voicebox/backend', nombre: 'Voicebox (backend)', tipo: 'app', estado: exe.exe ? 'presente' : conVb.length ? 'falta' : 'no-configurado',
    ruta: exe.exe || (exe.buscado && exe.buscado[0]) || null, usos: usosVb, pista: 'B',
    detalle: exe.exe ? `Variante ${exe.variante}.` : 'Se instala la app de Voicebox (pista B de lagrange setup).'
  }));
  if (dataVb) {
    carpetas.push({ ruta: dataVb, existe: esCarpeta(dataVb) });
    let perfiles = 0;
    try { perfiles = fs.readdirSync(path.join(dataVb, 'profiles'), { withFileTypes: true }).filter((e) => e.isDirectory()).length; } catch {}
    elementos.push(elemento({
      grupo: G, clave: 'voicebox/perfiles', nombre: 'Voicebox (perfiles de voz)', tipo: 'carpeta', estado: esCarpeta(path.join(dataVb, 'profiles')) ? 'presente' : conVb.length ? 'falta' : 'no-configurado',
      ruta: path.join(dataVb, 'profiles'), tamano: (tamanoDe(path.join(dataVb, 'profiles')) || {}).bytes ?? null, usos: usosVb, pista: 'B',
      detalle: `${perfiles} perfiles; los nombres se ven en Voicebox (viven en su base).`
    }));
  }

  // Los modelos de la caché que pide cada voz de Voicebox.
  const cache = cacheHf(env, home);
  carpetas.push({ ruta: cache, existe: esCarpeta(cache) });
  const repos = reposEn(cache);
  const pedidos = new Map();
  for (const v of conVb) {
    const repo = repoDeMotor(v.motor || 'qwen', v.tamano);
    if (!repo) { avisos.push(`La voz «${v.uso}» usa el motor ${v.motor}: no se sabe qué modelo baja Voicebox para él.`); continue; }
    if (!pedidos.has(repo)) pedidos.set(repo, new Set());
    pedidos.get(repo).add(v.uso);
  }
  for (const [repo, usos] of pedidos) {
    const r = repos.find((x) => x.id.toLowerCase() === repo.toLowerCase());
    const esta = r && bajado(r.ruta);
    elementos.push(elemento({
      grupo: G, clave: `hf/${repo}`, nombre: repo, tipo: 'modelo-voz', estado: esta ? 'presente' : 'falta',
      ruta: r ? r.ruta : path.join(cache, `models--${repo.split('/').join('--')}`), tamano: r ? (tamanoDe(r.ruta) || {}).bytes ?? null : null,
      usos: [...usos], pista: 'B', detalle: esta ? null : 'Lo baja Voicebox la primera vez que usa ese motor y tamaño (o desde su app).'
    }));
  }

  // OmniVoice
  const ro = omni.rutasOmni(env, { omnivoiceDir: config.omnivoice_dir || null });
  const conOmni = usa('omnivoice');
  const usosOmni = conOmni.map((v) => `${v.uso}${v.perfil ? `: ${v.perfil}` : ''}`);
  carpetas.push({ ruta: ro.base, existe: esCarpeta(ro.base) });
  const instalar = 'Se instala con npm run omnivoice:install (pista B).';
  elementos.push(elemento({
    grupo: G, clave: 'omnivoice/entorno', nombre: 'OmniVoice (entorno de Python)', tipo: 'app', estado: esArchivo(ro.python) ? 'presente' : conOmni.length ? 'falta' : 'no-configurado',
    ruta: path.dirname(path.dirname(ro.python)), usos: usosOmni, pista: 'B', detalle: esArchivo(ro.python) ? 'El entorno no se mide (son decenas de miles de archivos).' : instalar
  }));
  elementos.push(elemento({
    grupo: G, clave: 'omnivoice/modelo', nombre: 'OmniVoice (modelo k2-fsa/OmniVoice)', tipo: 'modelo-voz', estado: esCarpeta(ro.modelos) ? 'presente' : conOmni.length ? 'falta' : 'no-configurado',
    ruta: ro.modelos, tamano: (tamanoDe(ro.modelos) || {}).bytes ?? null, usos: usosOmni, pista: 'B', detalle: esCarpeta(ro.modelos) ? null : instalar
  }));
  elementos.push(elemento({
    grupo: G, clave: 'omnivoice/servidor', nombre: 'OmniVoice (servidor del plugin)', tipo: 'archivo', estado: esArchivo(ro.servidor) ? 'presente' : 'falta',
    ruta: ro.servidor, usos: usosOmni, pista: 'B', detalle: esArchivo(ro.servidor) ? null : 'Falta en el plugin: reinstalá o actualizá Lagrange.'
  }));

  // «Lagrange no lo usa»: los repos de la caché que ninguna voz pide. La caché es compartida.
  const usados = new Set([...pedidos.keys()].map((x) => x.toLowerCase()));
  const sinUso = repos.filter((r) => !usados.has(r.id.toLowerCase())).map((r) => ({ ruta: r.ruta, tipo: `hf:${r.id}`, tamano: (tamanoDe(r.ruta) || {}).bytes ?? null }));
  if (sinUso.length) avisos.push('La caché de Hugging Face es compartida: lo que Lagrange no usa puede usarlo otro programa (Voicebox, el modo charla, otras herramientas).');
  return grupo({ id: G, nombre: 'Voz', carpetas, elementos, sinUso, avisos });
}

module.exports = { repoDeMotor, cacheHf, reposEn, bajado, vocesDe, grupoVoz };
