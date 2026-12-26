/**
 * OmniVoice: segundo proveedor de voz, al lado de Voicebox.
 *
 * Plan: docs/future-implementations/FEAT/plan-omnivoice.md (v3, auditado).
 *
 * El servidor (omnivoice-server/servidor.py) corre con el Python del venv que
 * instala `npm run omnivoice:install` y tiene su propio ciclo de vida. Este
 * módulo lo levanta, le pide audio, guarda la caché de voces y decide qué
 * proveedor usa cada narración.
 *
 * Voicebox sigue siendo la fuente de verdad de las voces: de ahí salen los
 * perfiles y las muestras que OmniVoice clona. La caché solo sirve para seguir
 * narrando con OmniVoice cuando Voicebox no levanta.
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const vb = require('./voicebox-server.js');

const PUERTO_OMNI = 17494;
// Dos oraciones a la vez (voice-chat) se serializan en el lock de la GPU: la
// segunda espera a la primera. 90 s, como waitForGenerationFile.
const TIMEOUT_GENERAR_MS = 90000;
const ESPERA_ARRANQUE_MS = 60000;
const MUESTRA_LARGA_S = 20;
// BE-043 — El toque es opcional: nunca demora mucho una narración.
const TIMEOUT_TOCAR_MS = 2000;
// BE-220 — El reemplazo de un servidor viejo. Todo sale de ESPERA_ARRANQUE_MS, para no pasar START_LOCK_STALE_MS.
const TIMEOUT_ESTADO_VIEJO_MS = 1000;
const TIMEOUT_APAGAR_MS = 2000;
const ESPERA_CIERRE_MS = 10000;
const SONDEO_CIERRE_MS = 200;
const SONDEO_RELEVO_MS = 500;
const RUTA_SERVIDOR = path.join(__dirname, '..', 'omnivoice-server', 'servidor.py');

function baseOmni(env = process.env, config = {}) {
  if (env.OMNIVOICE_DIR) return path.resolve(env.OMNIVOICE_DIR);
  if (config.omnivoiceDir) return path.resolve(config.omnivoiceDir);
  const local = env.LOCALAPPDATA || path.join(env.USERPROFILE || env.HOME || os.homedir(), 'AppData', 'Local');
  return path.join(local, 'lagrange-omnivoice');
}

function rutasOmni(env = process.env, config = {}) {
  const base = baseOmni(env, config);
  const estado = vb.rutasEstado(env);
  return {
    base,
    python: path.join(base, 'venv', 'Scripts', 'python.exe'),
    modelos: path.join(base, 'models', 'OmniVoice'),
    servidor: RUTA_SERVIDOR,
    log: path.join(estado.dir, 'omnivoice-server.log'),
    lock: path.join(estado.dir, 'omnivoice-start.lock'),
    estado: path.join(estado.dir, 'omnivoice-estado.json'),
    cacheVoces: path.join(estado.dir, 'voces-cache.json')
  };
}

function omniInstalado({ env = process.env, config = {}, platform = process.platform, existe = fs.existsSync } = {}) {
  if (platform !== 'win32') return false;
  const r = rutasOmni(env, config);
  return existe(r.python) && existe(path.join(r.modelos, 'config.json')) && existe(r.servidor);
}

function urlOmni(config = {}) {
  return `http://127.0.0.1:${Number(config.omnivoicePort) || PUERTO_OMNI}`;
}

const dormir = (ms) => new Promise(r => setTimeout(r, ms));

/**
 * BE-220 — El número de `servidor.py`, leído del archivo que se levantaría. No se guarda: el daemon corre desde un
 * checkout que puede avanzar con él vivo. `null` si no se puede leer: entonces no se reemplaza nada.
 */
function versionServidor(ruta = RUTA_SERVIDOR) {
  try {
    const m = /^VERSION = (\d+)\s*(#.*)?$/m.exec(fs.readFileSync(ruta, 'utf8'));
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

/** La versión que dice un servidor; 0 si es anterior a BE-220. */
const versionDe = (info) => (info && Number.isInteger(info.version) ? info.version : 0);
/** Solo uno más viejo: con «distinto», una sesión vieja y una nueva se lo apagarían por turnos. */
const esViejo = (info, version) => Number.isInteger(version) && Boolean(info) && info.backend === 'omnivoice' && versionDe(info) < version;

/** Uno anterior a BE-220 no sabe negarse a apagar. Ante cualquier duda, no está libre. */
async function libreSinVersion(url) {
  try {
    const r = await vb.pedir(`${url}/models/status`, { timeout: TIMEOUT_ESTADO_VIEJO_MS });
    const d = r.status === 200 ? JSON.parse(r.body) : null;
    return Boolean(d) && d.cargando === false && d.generando === false;
  } catch {
    return false;
  }
}

/** ¿Alguien escucha? Solo un rechazo dice que no: el proceso que se cierra todavía acepta conexiones. */
function puertoAbierto(url) {
  const { hostname, port } = new URL(url);
  return new Promise((resolve) => {
    const s = net.connect({ host: hostname, port: Number(port) });
    const fin = (abierto) => { s.destroy(); resolve(abierto); };
    s.setTimeout(1000, () => fin(true));
    s.once('connect', () => fin(true));
    s.once('error', (err) => fin(err.code !== 'ECONNREFUSED'));
  });
}

/**
 * BE-220 — Apaga el servidor viejo, con el candado de arranque tomado. `null`: el puerto quedó libre y hay que levantar el
 * nuevo. Si no, lo que `ensureOmniVoice` devuelve: otro ya lo reemplazó, o este sigue porque está ocupado.
 * No alcanza con que deje de contestar: en Windows dos servidores pueden escuchar en el mismo puerto.
 */
async function retirarViejo(url, { version, cierreMs }) {
  const h = await vb.salud(url);
  if (h.ok) {
    const elDeAhora = { ok: true, info: h.info, started: false };
    if (!esViejo(h.info, version)) return elDeAhora;
    if (versionDe(h.info) === 0 && !(await libreSinVersion(url))) return elDeAhora;
    let status = null;
    try { status = (await vb.pedir(`${url}/shutdown`, { method: 'POST', timeout: TIMEOUT_APAGAR_MS, body: { si_libre: true } })).status; } catch {}
    // Sin respuesta puede estar cerrándose igual: lo dice el puerto.
    if (status !== null && status !== 200) return elDeAhora;
  }
  const limite = Date.now() + cierreMs;
  while (await puertoAbierto(url)) {
    if (Date.now() >= limite) {
      const h2 = await vb.salud(url);
      return h2.ok
        ? { ok: true, info: h2.info, started: false }
        : { ok: false, error: `El servidor anterior de OmniVoice no terminó de cerrarse en ${Math.round(cierreMs / 1000)} s.` };
    }
    await dormir(SONDEO_CIERRE_MS);
  }
  return null;
}

/** BE-220 — Otro proceso tiene el candado y puede estar reemplazando al viejo: hasta que esté el nuevo o lo suelte. */
async function esperarRelevo(url, { version, lock, totalMs }) {
  const limite = Date.now() + totalMs;
  let h;
  do {
    h = await vb.salud(url, 2000);
    if (h.ok && !esViejo(h.info, version)) return h;
    if (!fs.existsSync(lock)) return vb.salud(url);
    await dormir(SONDEO_RELEVO_MS);
  } while (Date.now() < limite);
  return h;
}

/**
 * Levanta el servidor de OmniVoice si no responde, y reemplaza al que
 * quedó de antes de actualizar el plugin (BE-220). Mismo patrón que
 * ensureVoicebox (lock entre procesos, spawn desacoplado sin heredar el stdio
 * del MCP), pero **sin** --parent-pid: su padre sería el MCP y moriría al
 * cerrar Claude Code, cortando la descarga por inactividad.
 */
/**
 * BE-043 — "Voy a usarte": reinicia el reloj de inactividad del servidor sin
 * cargar el modelo. Sin esto, un server sano en el borde de los 30 min se
 * apagaba entre este chequeo y el /generate. Un server viejo contesta 404 y
 * cualquier fallo se ignora: el toque mejora, no condiciona.
 */
async function tocarOmni(url, timeout = TIMEOUT_TOCAR_MS) {
  try {
    const r = await vb.pedir(`${url}/tocar`, { method: 'POST', timeout, body: {} });
    return r.status >= 200 && r.status < 300;
  } catch {
    return false;
  }
}

async function ensureOmniVoice(url, opts = {}) {
  const { config = {}, env = process.env, platform = process.platform, spawnFn = spawn, tiempos = {}, existe = fs.existsSync } = opts;
  const tocar = opts.tocar || tocarOmni;
  const listo = async (res) => {
    if (res.ok) await tocar(url);
    return res;
  };
  // `version` se puede inyectar (tests); un `null` es «no se pudo leer».
  const version = 'version' in opts ? opts.version : versionServidor();
  const h = await vb.salud(url);
  const instalado = () => omniInstalado({ env, config, platform, existe });
  const renovar = h.ok && esViejo(h.info, version) && instalado();
  if (h.ok && !renovar) return listo({ ok: true, info: h.info, started: false });

  if (!renovar && !instalado()) {
    return { ok: false, error: 'OmniVoice no está instalado (npm run omnivoice:install).' };
  }
  const r = rutasOmni(env, config);
  vb.asegurarDirEstado(env);
  const lock = vb.tomarLock(r.lock, { staleMs: vb.START_LOCK_STALE_MS });
  if (!lock) {
    const totalMs = tiempos.lockAjeno ?? vb.ESPERA_LOCK_AJENO_MS;
    const h2 = renovar ? await esperarRelevo(url, { version, lock: r.lock, totalMs }) : await vb.esperarSalud(url, totalMs);
    return listo(h2.ok ? { ok: true, info: h2.info, started: false } : { ok: false, error: `Otro proceso está levantando OmniVoice y no respondió. Log: ${r.log}` });
  }
  const limite = Date.now() + (tiempos.arranque ?? ESPERA_ARRANQUE_MS);
  try {
    if (renovar) {
      const sigue = await retirarViejo(url, { version, cierreMs: tiempos.cierre ?? ESPERA_CIERRE_MS });
      if (sigue) return await listo(sigue);
    }
    const fd = fs.openSync(r.log, 'a');
    try {
      const puerto = String(new URL(url).port || PUERTO_OMNI);
      const hijo = spawnFn(r.python, [r.servidor, '--port', puerto, '--models-dir', r.modelos], {
        detached: true,
        windowsHide: true,
        stdio: ['ignore', fd, fd],
        env
      });
      if (hijo && typeof hijo.unref === 'function') hijo.unref();
    } finally {
      fs.closeSync(fd);
    }
    // Lo que queda del plazo: retirar al viejo ya gastó una parte.
    const resta = Math.max(0, limite - Date.now());
    const h2 = await vb.esperarSalud(url, resta);
    return listo(h2.ok
      ? { ok: true, info: h2.info, started: true }
      : { ok: false, error: `Se lanzó OmniVoice pero no respondió en ${Math.round(resta / 1000)} s. Revisá ${r.log}.` });
  } finally {
    vb.soltarLock(lock);
  }
}

async function sintetizarOmni(url, { texto, refAudio, refText = null, classTemperature = null }) {
  const body = { text: texto, ref_audio: refAudio, ref_text: refText };
  if (Number.isFinite(classTemperature)) body.class_temperature = classTemperature;
  const r = await vb.pedir(`${url}/generate`, { method: 'POST', timeout: TIMEOUT_GENERAR_MS, body });
  let d = {};
  try { d = JSON.parse(r.body); } catch {}
  if (r.status < 200 || r.status >= 300) throw new Error(`OmniVoice respondió HTTP ${r.status}: ${d.detail || r.body.slice(0, 200)}`);
  return { id: d.id, audioPath: d.audio_path, duracion: d.duration, segundos: d.seconds };
}

// ==============================================================================
// Caché de voces (un solo escritor lógico: el MCP)
// ==============================================================================

function estadoCacheVoces(env = process.env) {
  try {
    const c = JSON.parse(fs.readFileSync(rutasOmni(env).cacheVoces, 'utf8'));
    return c && typeof c === 'object' && !Array.isArray(c)
      ? { datos: c, ilegible: false, existe: true }
      : { datos: null, ilegible: true, existe: true };
  } catch (err) {
    return { datos: null, ilegible: err.code !== 'ENOENT', existe: err.code !== 'ENOENT' };
  }
}

function leerCacheVoces(env = process.env) {
  return estadoCacheVoces(env).datos;
}

/**
 * `completa` (BE-215): `{ desde, muestras }` de una lectura entera de Voicebox, con la hora en que empezó. Reemplaza las
 * muestras, así una que se quitó no queda. Es lo único que mueve `leida`, la fecha que mira `cacheVocesAlDia`.
 */
function guardarCacheVoces({ perfiles = null, muestra = null, completa = null }, env = process.env) {
  try {
    vb.asegurarDirEstado(env);
    const actual = leerCacheVoces(env) || { perfiles: [], muestras: {} };
    if (Array.isArray(perfiles)) actual.perfiles = perfiles;
    if (muestra && muestra.profileId) {
      actual.muestras = actual.muestras || {};
      actual.muestras[muestra.profileId] = { audioPath: muestra.audioPath, refText: muestra.refText };
    }
    if (completa) {
      actual.muestras = completa.muestras;
      actual.leida = completa.desde;
    }
    actual.actualizado = new Date().toISOString();
    vb.escribirAtomico(rutasOmni(env).cacheVoces, JSON.stringify(actual));
  } catch {}
}

/**
 * BE-215 — True si la base de Voicebox no cambió desde la última lectura entera, así que la caché dice lo mismo que diría
 * abrirlo. Sin fecha o sin base a la vista, false: se abre, como siempre.
 */
function cacheVocesAlDia(env = process.env) {
  const c = leerCacheVoces(env);
  const leida = Date.parse(c && c.leida);
  const dir = vb.voiceboxDataDir(env);
  if (!Number.isFinite(leida) || !dir) return false;
  const base = path.join(dir, 'voicebox.db');
  try {
    // El `-wal` tiene los cambios más nuevos, pero un cierre limpio lo borra.
    const wal = fs.statSync(`${base}-wal`, { throwIfNoEntry: false });
    return Math.max(fs.statSync(base).mtimeMs, wal ? wal.mtimeMs : 0) < leida;
  } catch {
    return false;
  }
}

/** Duración de un .wav PCM leyendo su cabecera, o null si no se puede. */
function duracionWav(ruta) {
  try {
    const fd = fs.openSync(ruta, 'r');
    try {
      const cab = Buffer.alloc(44);
      fs.readSync(fd, cab, 0, 44, 0);
      if (cab.toString('ascii', 0, 4) !== 'RIFF') return null;
      const byteRate = cab.readUInt32LE(28);
      return byteRate ? (fs.statSync(ruta).size - 44) / byteRate : null;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

/**
 * Muestra de voz de un perfil: de la API de Voicebox (y se guarda en la
 * caché) o, si Voicebox no responde, de la caché. `{ audioPath, refText }`
 * con ruta absoluta, o null si el perfil no tiene muestra (preset). `alFallar`
 * avisa que Voicebox no la pudo dar y lo que se devuelve es de la caché.
 */
async function muestraDePerfil(voiceboxUrl, perfil, { env = process.env, alFallar = () => {} } = {}) {
  if (!perfil || !perfil.id) return null;
  if (voiceboxUrl) {
    try {
      const r = await vb.pedir(`${voiceboxUrl}/profiles/${encodeURIComponent(perfil.id)}/samples`, { timeout: 5000 });
      if (r.status >= 200 && r.status < 300) {
        const lista = JSON.parse(r.body);
        const s = (Array.isArray(lista) ? lista : []).find(x => x && x.reference_text) || (Array.isArray(lista) ? lista[0] : null);
        if (!s || !s.audio_path) return null;
        const dataDir = vb.voiceboxDataDir(env);
        const audioPath = path.isAbsolute(s.audio_path) || !dataDir ? s.audio_path : path.join(dataDir, s.audio_path);
        const muestra = { profileId: perfil.id, audioPath, refText: s.reference_text || null };
        guardarCacheVoces({ muestra }, env);
        return muestra;
      }
    } catch {}
    alFallar();
  }
  const c = leerCacheVoces(env);
  const m = c && c.muestras && c.muestras[perfil.id];
  return m ? { profileId: perfil.id, audioPath: m.audioPath, refText: m.refText || null } : null;
}

function avisoMuestraLarga(muestra, perfil) {
  if (!muestra) return null;
  const s = duracionWav(muestra.audioPath);
  if (!Number.isFinite(s) || s <= MUESTRA_LARGA_S) return null;
  return `La muestra de ${perfil ? perfil.name : 'esta voz'} dura ${Math.round(s)} s: OmniVoice clona mejor con 3 a 10 s. Acortala en Voicebox.`;
}

module.exports = {
  PUERTO_OMNI,
  TIMEOUT_GENERAR_MS,
  MUESTRA_LARGA_S,
  RUTA_SERVIDOR,
  baseOmni,
  rutasOmni,
  omniInstalado,
  urlOmni,
  versionServidor,
  ensureOmniVoice,
  tocarOmni,
  sintetizarOmni,
  leerCacheVoces,
  cacheVocesAlDia,
  estadoCacheVoces,
  guardarCacheVoces,
  duracionWav,
  muestraDePerfil,
  avisoMuestraLarga
};
