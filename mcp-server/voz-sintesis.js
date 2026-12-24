/**
 * FEAT-055 — Resolución de voz y síntesis, compartidas por el servidor MCP
 * (`say`, `narrate`, `agy_session_summary`) y el daemon de Telegram
 * («escuchar» en Desktop).
 *
 * Vivía en `index.js`, que no se puede importar. Se movió sin cambios: la
 * resolución de voz, la preparación de la VRAM (`aplicarModeloActivo`) y la
 * generación son las mismas para los dos procesos. Lo que no está acá es lo
 * que depende del canal: la entrega a Telegram y la reproducción local siguen
 * en `index.js`.
 *
 * `prepareNarrationTarget` no guarda estado en memoria: los perfiles van a la
 * caché en disco y las fijaciones de modelo las resuelve el servidor de voz,
 * así que llamarla desde otro proceso es seguro (auditoría de FEAT-055).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vb = require('./voicebox-server.js');
const om = require('./omnivoice.js');
const vr = require('./voice-resolution.js');
const almas = require('./almas/index.js');
const { normalizeSpokenText } = require('./spoken-text.js');
const { loadConfig } = require('./lib/config.js');

// Voicebox HTTP Client & Checkpoint Helpers
function httpRequest(urlStr, options = {}, postData = null) {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(urlStr);
    const reqOptions = {
      hostname: parsedUrl.hostname,
      port: parsedUrl.port || 80,
      path: parsedUrl.pathname + (parsedUrl.search || ''),
      method: options.method || (postData ? 'POST' : 'GET'),
      headers: {
        'X-Voicebox-Client-Id': 'claude-code',
        ...(options.headers || {})
      },
      timeout: options.timeout || 3500
    };

    const req = http.request(reqOptions, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: data
        });
      });
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Connection timed out after ${options.timeout || 3500}ms`));
    });

    req.on('error', (err) => {
      reject(err);
    });

    if (postData) {
      const payload = typeof postData === 'string' ? postData : JSON.stringify(postData);
      req.write(payload);
    }
    req.end();
  });
}

const resolveVoiceboxUrl = (args = {}, config = {}) => vb.resolverUrlVoicebox(args, config);

const getVoiceboxProfiles = (baseUrl, { timeoutMs = 4000 } = {}) =>
  vb.listarPerfiles(baseUrl, { timeout: timeoutMs });

function servidoresVoz(voiceboxUrl, config) {
  return { voicebox: voiceboxUrl, omnivoice: om.omniInstalado({ config }) ? om.urlOmni(config) : null };
}

/**
 * El servidor de Voicebox que arrancaría el autoarranque: con la config (`voicebox_server_exe`) y la carpeta de datos
 * (el backend CUDA), igual que `ensureVoicebox`. Sin ellas, el snapshot decía «no instalado» con un override o con
 * solo el backend CUDA.
 */
function ejecutableVoicebox(config, { env = process.env, platform = process.platform, existe } = {}) {
  return vb.resolverEjecutable({ env, config: config || {}, dataDir: vb.voiceboxDataDir(env, platform), platform, ...(existe ? { existe } : {}) }).exe;
}

/**
 * Resuelve Voicebox, la voz, el proveedor (OmniVoice o Voicebox) y deja la
 * VRAM lista, o devuelve el error ya formateado para el cliente.
 *
 * Proveedor (lo decide `resolveVoice`): motor explícito (estricto) → la ruta
 * declarada en `voice_setup` → para una voz explícita, la preferencia de
 * `voz_por_perfil` (BE-114: primero ese, después el otro, mismo perfil) → modo
 * (inmediato → OmniVoice, diferido → Voicebox). Si Voicebox no levanta pero la
 * voz sale por OmniVoice, perfiles y muestra vienen de la caché de voces. Con
 * la caché al día, ni se intenta levantarlo (`resolverSinVoicebox`).
 */
async function buildVoiceSnapshot(args, config, { allowStart = false } = {}) {
  const voiceboxUrl = resolveVoiceboxUrl(args, config);
  let health = await vb.salud(voiceboxUrl);
  let profiles = null;
  let desdeCache = false;
  let leida = null; // BE-215: cuándo empezó una lectura entera de Voicebox; null si algo no se pudo leer
  const leerPerfiles = async () => {
    const desde = new Date().toISOString();
    profiles = await getVoiceboxProfiles(voiceboxUrl);
    om.guardarCacheVoces({ perfiles: profiles });
    leida = desde;
  };
  if (health.ok) {
    try { await leerPerfiles(); } catch {}
  }
  if (!profiles) {
    const cache = om.leerCacheVoces();
    if (cache && Array.isArray(cache.perfiles) && cache.perfiles.length) {
      profiles = cache.perfiles;
      desdeCache = true;
    }
  }
  // Solo una emisión ya autorizada puede arrancar Voicebox para completar el
  // snapshot. Discovery y una instalación sin setup no pasan allowStart.
  if ((!profiles || !health.ok) && allowStart) {
    const started = await vb.ensureVoicebox(voiceboxUrl, { config });
    if (started.ok) {
      health = started;
      try {
        await leerPerfiles();
        desdeCache = false;
      } catch {}
    }
  }
  profiles = profiles || [];
  let models = [];
  if (health.ok) {
    try { models = await vb.estadoModelos(voiceboxUrl); } catch {}
  }
  const samples = {};
  const muestras = {};
  for (const profile of profiles) {
    try {
      const sample = await om.muestraDePerfil(health.ok ? voiceboxUrl : null, profile, { alFallar: () => { leida = null; } });
      if (sample) {
        muestras[profile.id] = { audioPath: sample.audioPath, refText: sample.refText };
        samples[String(profile.id || profile.name).toLowerCase()] = {
          sample_exists: fs.existsSync(sample.audioPath),
          sample_path_token: sample.audioPath,
          ref_text_present: Boolean(sample.refText),
          sample
        };
      }
    } catch { leida = null; }
  }
  if (leida) om.guardarCacheVoces({ completa: { desde: leida, muestras } });
  const omniInstalled = om.omniInstalado({ config });
  const omniUrl = om.urlOmni(config);
  const omniHealth = omniInstalled ? await vb.salud(omniUrl, 1500) : { ok: false };
  const souls = await almasDisponibles();
  const exeVoicebox = ejecutableVoicebox(config);
  return {
    voiceboxUrl,
    health,
    omniUrl,
    desdeCache,
    snapshot: {
      profiles,
      voicebox: {
        reachable: Boolean(health.ok),
        installed: Boolean(exeVoicebox),
        startable: Boolean(health.ok || exeVoicebox),
        models
      },
      omnivoice: {
        reachable: Boolean(omniHealth.ok),
        installed: omniInstalled,
        startable: omniInstalled,
        weights_downloaded: omniInstalled,
        loaded: false
      },
      samples,
      souls
    }
  };
}

/**
 * Las almas que existen, como las espera `resolveVoice` (`{ clave: true }`).
 * Si no se pueden leer, vacía (se narra sin alma, con el aviso de siempre).
 */
let clienteAlmas = null;
async function almasDisponibles() {
  const souls = {};
  try {
    if (!clienteAlmas) clienteAlmas = require('./lib/almas-cliente.js').crearAlmas();
    for (const key of await clienteAlmas.listar()) souls[key] = true;
  } catch {}
  return souls;
}

function textOnlyTarget(decision, built, modo) {
  return {
    status: 'text-only',
    decision,
    reason: decision.reason || 'provider_unavailable',
    reasons: decision.reasons || [],
    profile: decision.profile || null,
    language: decision.language || 'es',
    voiceboxUrl: built.voiceboxUrl,
    health: built.health,
    modo,
    desdeCache: built.desdeCache,
    voiceResolution: { isFallback: false, reason: decision.reason || 'text_only' }
  };
}

/**
 * BE-215 — La voz por OmniVoice sin abrir Voicebox, que en una notebook tardaba un minuto. Vale con la caché al día y si
 * abrirlo daría lo mismo: OmniVoice era lo primero que correspondía y la voz pedida coincide entera (una parte del nombre
 * podría ser de otra). `{ built, arranque }`; sin `built` se sigue como siempre. `arranque` es el de OmniVoice, si se
 * intentó, para no esperarlo dos veces.
 */
async function resolverSinVoicebox(args, config, modo) {
  if (!vb.esUrlLocal(resolveVoiceboxUrl(args, config)) || !om.cacheVocesAlDia()) return {};
  const built = await buildVoiceSnapshot(args, config, { allowStart: false });
  if (built.health.ok) return built.desdeCache || !built.snapshot.profiles.length ? {} : { built };
  const d = vr.resolveVoice({ args: { ...args, modo }, config, snapshot: built.snapshot });
  const pedida = args.profile || args.voice;
  const entera = !pedida || Boolean(vr.findProfile(built.snapshot.profiles, pedida));
  if (d.status !== 'audio' || d.audio.provider !== 'omnivoice' || !d.primera || !entera) return {};
  const arranque = await om.ensureOmniVoice(built.omniUrl, { config });
  return arranque.ok ? { built: { ...built, sinAbrir: true }, arranque } : { arranque };
}

async function prepareNarrationTarget(args, config, opciones = {}) {
  const modo = args.modo === 'diferido' || args.modo === 'inmediato' ? args.modo : (opciones.modoPorDefecto || 'inmediato');
  const explicitVoice = Boolean(args.voice || args.profile);
  const state = vr.setupState(config, args.language);
  const authorized = explicitVoice || state === 'configured';

  if (!authorized) {
    // Sin voz no se toca Voicebox, pero el alma pedida sí cuenta: con una lista
    // vacía la identidad caía a neutral y el texto salía por el bot general en
    // vez del bot del alma (BE-055).
    const built = { voiceboxUrl: resolveVoiceboxUrl(args, config), health: { ok: false }, desdeCache: false };
    return textOnlyTarget(vr.resolveVoice({ args: { ...args, modo }, config, snapshot: { souls: await almasDisponibles() } }), built, modo);
  }

  const previa = await resolverSinVoicebox(args, config, modo);
  const built = previa.built || await buildVoiceSnapshot(args, config, { allowStart: true });
  let decision = vr.resolveVoice({ args: { ...args, modo }, config, snapshot: built.snapshot });
  if (decision.status !== 'audio') return textOnlyTarget(decision, built, modo);

  let perfil = decision.profile;
  let proveedor = decision.audio.provider;
  let muestra = null;
  let omniUrl = null;
  let avisoProveedor = null;
  if (proveedor === 'omnivoice') {
    const entry = built.snapshot.samples[String(perfil.id || perfil.name).toLowerCase()];
    muestra = entry && entry.sample;
    const started = previa.arranque || await om.ensureOmniVoice(built.omniUrl, { config });
    // BE-114 — Para una voz explícita sin proveedor pedido, el orden era una
    // preferencia: si OmniVoice no arranca, la misma voz por Voicebox. Una ruta
    // de voice_setup o un proveedor pedido siguen siendo estrictos (FEAT-049).
    const pedidoEstricto = Boolean(args.provider || args.motor || args.engine || args.model_size);
    const otra = !started.ok && explicitVoice && !pedidoEstricto
      ? vr.resolveVoice({ args: { ...args, modo }, config, snapshot: { ...built.snapshot, omnivoice: {} } })
      : null;
    if (otra && otra.status === 'audio' && otra.audio.provider === 'voicebox') {
      const prefOmni = decision.preferencia && decision.preferencia.proveedor === 'omnivoice';
      decision = prefOmni ? { ...otra, preferencia: { proveedor: 'omnivoice', cumplida: false, motivo: 'provider_unavailable' } } : otra;
      if (!prefOmni) avisoProveedor = 'OmniVoice no arrancó: se usó Voicebox con la misma voz';
      perfil = decision.profile;
      proveedor = 'voicebox';
      muestra = null;
    } else if (!started.ok) {
      decision = { ...decision, status: 'text-only', reason: 'provider_unavailable', reasons: ['provider_unavailable'] };
      return textOnlyTarget(decision, built, modo);
    } else {
      omniUrl = built.omniUrl;
    }
  }

  const motor = proveedor === 'omnivoice'
    ? { engine: vb.MODELO_OMNI, modelSize: null }
    : { engine: decision.audio.engine, modelSize: decision.audio.model_size };
  // BE-043 — "Voy a usarte", antes del tramo que puede demorar: el keeper de
  // Voicebox se apaga con 30 min sin uso en `uso/`, y hasta ahora el plugin lo
  // tocaba recién al generar. OmniVoice lleva su reloj propio (ensureOmniVoice).
  if (proveedor !== 'omnivoice') vb.tocarUso(vb.ttsModelName(motor.engine, motor.modelSize));
  let activacion;
  try {
    activacion = await vb.aplicarModeloActivo(servidoresVoz(built.health.ok ? built.voiceboxUrl : null, config), {
      proveedor,
      ...motor,
      voz: perfil.name,
      fijar: Boolean(args.keep_model)
    });
  } catch (err) {
    return { ...textOnlyTarget({ ...decision, status: 'blocked', reason: 'vram_blocked' }, built, modo), status: 'blocked', error: err.message };
  }
  if (!activacion.ok) {
    return { ...textOnlyTarget({ ...decision, status: 'blocked', reason: activacion.conflicto ? 'pin_conflict' : 'vram_blocked' }, built, modo), status: 'blocked', error: activacion.error };
  }

  return {
    status: 'audio',
    decision,
    voiceboxUrl: built.voiceboxUrl,
    voiceResolution: { isFallback: decision.fallback, reason: decision.fallback ? 'declared_fallback' : 'selected' },
    profile: perfil,
    language: decision.language,
    motor,
    activacion,
    health: built.health,
    proveedor,
    motivoProveedor: decision.fallback ? `fallback declarado tras: ${decision.reasons.join(', ')}` : 'ruta seleccionada',
    // BE-114 — Si `voz_por_perfil` prefería un proveedor: si se honró o por qué no.
    preferencia: decision.preferencia || null,
    avisoProveedor,
    fallback: decision.fallback,
    modo,
    muestra,
    omniUrl,
    desdeCache: built.desdeCache,
    sinAbrir: Boolean(built.sinAbrir),
    classTemperature: config.omnivoiceClassTemperature,
    avisoMuestra: proveedor === 'omnivoice' ? om.avisoMuestraLarga(muestra, perfil) : null
  };
}

// NOTE: there is deliberately no /speak helper here. Voicebox's POST /speak makes
// Voicebox itself play the audio, which triggers its double-playback bug; every path
// in this server uses POST /generate (synthesize silently to a .wav) and then plays
// the file with the native OS player. See playLocalAudio() and the narrate case.
async function sendVoiceboxGenerate(baseUrl, text, profileId, language, options = {}) {
  const postData = {
    profile_id: profileId,
    text,
    language: language || 'es',
    // null es válido en el schema de Voicebox: los motores no-Qwen no versionan por tamaño.
    model_size: options.modelSize !== undefined ? options.modelSize : '1.7B',
    engine: options.engine || 'qwen',
    // La persona la aplica agy antes (reescribirEnPersona o el prompt del
    // guion): el LLM de Voicebox (Qwen3 0.6B) reescribía otra vez, y peor.
    personality: false,
    normalize: true
  };
  const res = await httpRequest(`${baseUrl}/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    timeout: 15000
  }, postData);

  if (res.statusCode >= 200 && res.statusCode < 300) {
    try {
      return JSON.parse(res.body);
    } catch {
      return { status: 'generating', raw: res.body };
    }
  }
  throw new Error(`Voicebox /generate returned HTTP ${res.statusCode}: ${res.body}`);
}

/**
 * Si el perfil de Voicebox tiene efectos activos (`effects_chain`). Con efectos,
 * Voicebox guarda dos archivos: `<id>.wav` limpio y `<id>_processed.wav`, la
 * versión que marca como principal y que sirve `GET /audio/<id>`.
 */
function perfilConEfectos(perfil) {
  const cadena = perfil && perfil.effects_chain;
  return Array.isArray(cadena) && cadena.some(e => e && e.enabled !== false);
}

// Voicebox escribe `_processed` apenas después del limpio (decenas de ms); si
// en este margen no aparece, se reproduce el limpio antes que no sonar.
const MARGEN_PROCESADO_MS = 5000;

async function waitForGenerationFile(genDir, generationId, beforeFiles = [], timeoutMs = 90000, { efectos = false } = {}) {
  // BE-058 — Sin carpeta conocida (Linux sin VOICEBOX_DIR) no hay nada que mirar.
  if (!genDir) return null;
  const beforeSet = new Set(beforeFiles);
  const startTime = Date.now();
  const targetFileById = generationId ? path.join(genDir, `${generationId}.wav`) : null;
  const procesadoById = generationId && efectos ? path.join(genDir, `${generationId}_processed.wav`) : null;
  const listo = ruta => { try { return fs.existsSync(ruta) && fs.statSync(ruta).size > 2000; } catch { return false; } };
  let limpioVistoEn = null;

  while (Date.now() - startTime < timeoutMs) {
    // Con efectos, la versión procesada es la que suena; el limpio solo si no llega.
    if (procesadoById && listo(procesadoById)) {
      await new Promise(r => setTimeout(r, 400));
      return procesadoById;
    }
    if (targetFileById && listo(targetFileById)) {
      if (!procesadoById) {
        await new Promise(r => setTimeout(r, 400));
        return targetFileById;
      }
      if (limpioVistoEn === null) limpioVistoEn = Date.now();
      else if (Date.now() - limpioVistoEn >= MARGEN_PROCESADO_MS) return targetFileById;
      await new Promise(r => setTimeout(r, 100));
      continue;
    }

    if (fs.existsSync(genDir)) {
      try {
        const currentFiles = fs.readdirSync(genDir);
        for (const file of currentFiles) {
          if ((file.endsWith('.wav') || file.endsWith('.ogg') || file.endsWith('.mp3')) && !beforeSet.has(file)) {
            const fullPath = path.join(genDir, file);
            const stat = fs.statSync(fullPath);
            if (stat.size > 2000) {
              await new Promise(r => setTimeout(r, 400));
              return fullPath;
            }
          }
        }
      } catch {}
    }

    await new Promise(r => setTimeout(r, 500));
  }
  return null;
}

/**
 * Donde Voicebox deja sus generaciones. BE-058: la misma regla que el bridge
 * (`VOICEBOX_DIR`, o la carpeta de Windows); `null` si no hay ninguna conocida.
 */
function dirGeneracionesVoicebox(env = process.env, platform = process.platform) {
  const base = vb.voiceboxDataDir(env, platform);
  return base ? path.join(base, 'generations') : null;
}

const FORMA_ID_GENERACION = /^[0-9a-f-]{8,64}$/i;


/**
 * BE-058 — Baja por HTTP una generación de Voicebox (`GET /audio/<id>`), para
 * cuando su carpeta no está en este disco: un nodo WSL que usa el Voicebox de
 * Windows. Mientras genera no responde 200; se consulta hasta el tope. Devuelve
 * la ruta de un temporal (quien la llama lo borra), o `null`.
 */
async function descargarGeneracion({ voiceboxUrl, id, timeoutMs = 90000, intervaloMs = 500, fetchFn = globalThis.fetch, dir = os.tmpdir() } = {}) {
  if (!FORMA_ID_GENERACION.test(String(id || ''))) return null;
  const url = new URL(`/audio/${encodeURIComponent(id)}`, voiceboxUrl);
  const limite = Date.now() + timeoutMs;
  while (Date.now() < limite) {
    try {
      const r = await fetchFn(url, { signal: AbortSignal.timeout(Math.max(1000, Math.min(15000, limite - Date.now()))) });
      if (r.status === 200) {
        const audio = Buffer.from(await r.arrayBuffer());
        if (audio.length > 2000) {
          const destino = path.join(dir, `lagrange-voz-${id}.wav`);
          fs.writeFileSync(destino, audio);
          return destino;
        }
      }
    } catch {}
    await new Promise((res) => setTimeout(res, intervaloMs));
  }
  return null;
}

/**
 * Marca el modelo en uso durante toda la emisión: al empezar, cada 10 s y al
 * terminar. Así otro proceso nunca lo descarga a mitad de una síntesis (plan
 * C.2).
 */
async function conModeloEnUso(motor, fn) {
  const modelo = vb.ttsModelName(motor.engine, motor.modelSize);
  vb.tocarUso(modelo);
  const parar = vb.iniciarToquesPeriodicos(modelo);
  try {
    return await fn();
  } finally {
    parar();
    vb.tocarUso(modelo);
  }
}

/**
 * BE-043 — Una sola vez, y solo si el pedido nunca se entregó (`ECONNREFUSED`:
 * el server se apagó por inactividad o se cayó). Ante un timeout, un
 * `ECONNRESET` o un HTTP de error no: el server pudo haber empezado a generar y
 * la nota saldría duplicada.
 */
async function conUnReintento(intento, asegurar, nombre) {
  try {
    return await intento();
  } catch (err) {
    if (!err || err.code !== 'ECONNREFUSED') throw err;
    let s;
    try {
      s = await asegurar();
    } catch (e) {
      s = { ok: false, error: e.message };
    }
    if (!s || !s.ok) throw new Error(`${nombre} no respondía y no se pudo relanzar: ${(s && s.error) || 'sin detalle'}`);
    try {
      return await intento();
    } catch (err2) {
      throw new Error(`${nombre} (tras relanzarlo): ${err2.message}`);
    }
  }
}

/**
 * BE-212 — Carga el modelo antes de generar, con su propio plazo (`PLAZO_CARGA_OMNI_MS`): los 90 s de
 * /generate no alcanzaban para las dos cosas. Un 404 es un servidor anterior a
 * FEAT-056 que siguió vivo: /generate carga solo, como antes.
 */
async function cargarAntesDeGenerar({ cargarOmni, prepararMuestra, omniUrl, muestra }) {
  try {
    await cargarOmni(omniUrl, { timeout: vb.PLAZO_CARGA_OMNI_MS });
  } catch (err) {
    if (!err || err.status !== 404) throw err;
    return;
  }
  await prepararMuestra(omniUrl, muestra); // FEAT-271: con su propio plazo, y sin cortar si no se pudo
}

/**
 * Genera el audio con el proveedor ya resuelto. OmniVoice es síncrono y
 * devuelve la ruta; Voicebox devuelve un id y el .wav aparece después en
 * `dirGeneracionesVoicebox()`. Las dependencias son inyectables para los tests.
 */
async function generarAudio({
  spokenText,
  voiceboxUrl,
  profile,
  language,
  motor,
  proveedor = 'voicebox',
  muestra = null,
  omniUrl = null,
  classTemperature = null,
  config = null,
  deps = {}
}) {
  const {
    cargarOmni = vb.cargarOmniServidor,
    prepararMuestra = vb.prepararMuestraOmni,
    sintetizarOmni = om.sintetizarOmni,
    ensureOmniVoice = om.ensureOmniVoice,
    generarVoicebox = sendVoiceboxGenerate,
    ensureVoicebox = vb.ensureVoicebox,
    // BE-058 — Para cuando la carpeta de Voicebox no está en este disco.
    dirGeneraciones = dirGeneracionesVoicebox,
    descargar = descargarGeneracion
  } = deps;
  const cfg = config || {};
  if (proveedor === 'omnivoice') {
    try {
      const r = await conUnReintento(
        async () => {
          await cargarAntesDeGenerar({ cargarOmni, prepararMuestra, omniUrl, muestra });
          return sintetizarOmni(omniUrl, {
            texto: spokenText,
            refAudio: muestra.audioPath,
            refText: muestra.refText,
            classTemperature
          });
        },
        () => ensureOmniVoice(omniUrl, { config: cfg }),
        'OmniVoice');
      return { ok: true, speakRes: { id: r.id, segundos: r.segundos, proveedor: 'omnivoice' }, generatedWavPath: r.audioPath };
    } catch (err) {
      // Los mensajes del reintento ya nombran a OmniVoice; el resto, como siempre.
      return { ok: false, error: /^OmniVoice (\(tras relanzarlo\)|no respondía)/.test(err.message) ? err.message : `OmniVoice: ${err.message}` };
    }
  }
  try {
    const speakRes = await conUnReintento(
      () => generarVoicebox(voiceboxUrl, spokenText, profile.id, language, {
        engine: motor.engine,
        modelSize: motor.modelSize
      }),
      () => ensureVoicebox(voiceboxUrl, { config: cfg }),
      'Voicebox');
    // BE-058 — Sin la carpeta de generaciones en este disco (un nodo WSL con el
    // Voicebox de Windows), el audio se baja por HTTP. Con carpeta, como siempre.
    const genDir = dirGeneraciones();
    if (speakRes && speakRes.id && (!genDir || !fs.existsSync(genDir))) {
      const ruta = await descargar({ voiceboxUrl, id: speakRes.id });
      if (!ruta) return { ok: false, error: `Voicebox generó (${speakRes.id}) pero no se pudo bajar el audio por ${voiceboxUrl}/audio en 90 s.` };
      return { ok: true, speakRes, generatedWavPath: ruta };
    }
    return { ok: true, speakRes, generatedWavPath: null };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Sintetiza un texto y devuelve la ruta del .wav, sin entregarlo a ningún
 * canal. Quien la llama es dueño del archivo y lo borra.
 *
 * `texto` pasa por `normalizeSpokenText` (sin markdown, código, rutas ni URLs,
 * redactado y cortado en un límite de oración). `voz` es un perfil de Voicebox
 * (el nombre de un alma resuelve a su voz, igual que en `say`).
 *
 * Nunca lanza: `{ ok: false, motivo, detalle }` con `motivo` en
 * `texto_vacio`, `provider_unavailable`, `vram_blocked`, `pin_conflict`,
 * `generacion` o `sin_archivo`.
 */
async function sintetizar({ texto, voz = null, modo = 'inmediato', idioma = null, config = null, vozPorPerfil = null, proveedor = null, sinTope = false, preparar = prepareNarrationTarget, generar = generarAudio, esperarArchivo = waitForGenerationFile, timeoutMs = 90000 } = {}) {
  // FEAT-211 — `sinTope`: un fragmento de la voz por fragmentos, que ya viene partido.
  const { text: spokenText } = normalizeSpokenText(texto, { sinTope });
  if (!spokenText) return { ok: false, motivo: 'texto_vacio', detalle: 'No quedó nada que leer en voz alta.' };

  let destino;
  // FEAT-134 — Un `voz_por_perfil` en borrador (Probar voz de Ajustes) se
  // FUSIONA con la configuración: pasar `config` la reemplaza entera.
  const base = config || loadConfig();
  const cfg = vozPorPerfil ? { ...base, vozPorPerfil } : base;
  const lengua = idioma === 'es' || idioma === 'en' ? idioma : null;
  const pedido = proveedor === 'omnivoice' || proveedor === 'voicebox' ? { provider: proveedor } : {};
  const inicioPreparar = Date.now();
  try {
    destino = await preparar({ ...(voz ? { voice: voz } : {}), ...(lengua ? { language: lengua } : {}), ...pedido, modo }, cfg);
  } catch (err) {
    return { ok: false, motivo: 'provider_unavailable', detalle: err.message };
  }
  if (destino.status !== 'audio') {
    return { ok: false, motivo: destino.reason || 'provider_unavailable', detalle: destino.error || null };
  }

  const msPreparar = Date.now() - inicioPreparar;
  const genDir = dirGeneracionesVoicebox();
  const antes = fs.existsSync(genDir) ? fs.readdirSync(genDir) : [];
  return conModeloEnUso(destino.motor, async () => {
    const inicioGenerar = Date.now();
    const g = await generar({
      spokenText,
      voiceboxUrl: destino.voiceboxUrl,
      profile: destino.profile,
      language: destino.language,
      motor: destino.motor,
      proveedor: destino.proveedor,
      muestra: destino.muestra,
      omniUrl: destino.omniUrl,
      classTemperature: destino.classTemperature,
      config: cfg
    });
    if (!g.ok) return { ok: false, motivo: 'generacion', detalle: g.error };
    const wavPath = g.generatedWavPath
      || await esperarArchivo(genDir, g.speakRes && g.speakRes.id ? g.speakRes.id : null, antes, timeoutMs,
        { efectos: perfilConEfectos(destino.profile) });
    if (!wavPath) return { ok: false, motivo: 'sin_archivo', detalle: 'Voicebox no escribió el audio a tiempo.' };
    return {
      ok: true,
      wavPath,
      texto: spokenText,
      perfil: destino.profile ? destino.profile.name : null,
      // BE-060 — Para el pie de la nota (el mismo que arma `say`).
      idioma: destino.language || null,
      proveedor: destino.proveedor,
      // BE-114 — Si voz_por_perfil prefería un proveedor y se cumplió o no.
      preferencia: destino.preferencia || null,
      // FEAT-211 — Para la línea de tiempos de cada fragmento en daemon.log.
      tiempos: { preparar: msPreparar, generar: Date.now() - inicioGenerar }
    };
  });
}

/**
 * FEAT-056 — Deja la voz lista sin generar audio (el botón "Preparar voz" de
 * Desktop). No fija el modelo: lo libera la inactividad, como siempre.
 *
 * `prepareNarrationTarget` levanta el servidor y activa el modelo, pero no
 * carga los pesos: OmniVoice los carga en la primera generación y Voicebox
 * solo precarga Qwen al fijar. Por eso se cargan acá a mano. Cargar OmniVoice
 * reinicia su reloj de inactividad, que mide el propio servidor; `tocarUso`
 * es para el keeper de Voicebox.
 *
 * Nunca lanza: los mismos motivos que `sintetizar`, más `carga`.
 */
async function preparar({
  voz = null,
  modo = 'inmediato',
  config = null,
  prepararDestino = prepareNarrationTarget,
  cargarOmni = vb.cargarOmniServidor,
  prepararMuestra = vb.prepararMuestraOmni,
  cargarQwen = vb.cargarQwen,
  minutosHastaDescargar = vb.minutosHastaDescargar
} = {}) {
  let destino;
  try {
    destino = await prepararDestino({ ...(voz ? { voice: voz } : {}), modo }, config || loadConfig());
  } catch (err) {
    return { ok: false, motivo: 'provider_unavailable', detalle: err.message };
  }
  if (destino.status !== 'audio') {
    return { ok: false, motivo: destino.reason || 'provider_unavailable', detalle: destino.error || null };
  }

  let precargado = false;
  try {
    if (destino.proveedor === 'omnivoice') {
      await cargarOmni(destino.omniUrl);
      await prepararMuestra(destino.omniUrl, destino.muestra);
      precargado = true;
    } else if (destino.motor && destino.motor.engine === 'qwen') {
      await cargarQwen(destino.voiceboxUrl, destino.motor.modelSize);
      precargado = true;
    }
  } catch (err) {
    return { ok: false, motivo: 'carga', detalle: err.message };
  }
  const modelo = vb.ttsModelName(destino.motor.engine, destino.motor.modelSize);
  vb.tocarUso(modelo);
  return {
    ok: true,
    perfil: destino.profile ? destino.profile.name : null,
    proveedor: destino.proveedor,
    precargado,
    // FEAT-271 — Para que la terminal sepa hasta cuándo decir «voz lista», sin preguntar.
    liberaMin: precargado ? minutosHastaDescargar(modelo) : null
  };
}

module.exports = {
  preparar,
  httpRequest,
  resolveVoiceboxUrl,
  getVoiceboxProfiles,
  servidoresVoz,
  buildVoiceSnapshot,
  ejecutableVoicebox,
  textOnlyTarget,
  prepareNarrationTarget,
  sendVoiceboxGenerate,
  waitForGenerationFile,
  perfilConEfectos,
  dirGeneracionesVoicebox,
  descargarGeneracion,
  conModeloEnUso,
  generarAudio,
  sintetizar
};
