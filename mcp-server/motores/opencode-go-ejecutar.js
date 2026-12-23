/**
 * FEAT-173 — El ejecutor del motor `opencode-go`: un `POST /chat/completions`
 * a OpenCode Go y nada más, como `deepseek-ejecutar.js`.
 *
 * La key (`OPENCODE_GO_API_KEY`) se lee del `.env` unificado en cada pedido con
 * el `leerKey` de DeepSeek; nunca está en `process.env` (el daemon la borra).
 *
 * Go pide un user-agent propio y un `x-opencode-session` estable por
 * conversación (ruteo y caché de prompts). Medido el 2026-10-21: a veces
 * responde 429 `server_error` "Upstream request failed: Endpoint is
 * unavailable" aunque el cupo esté en 0 %; ese se reintenta. Cualquier otro 429
 * se toma como cupo o límite y no se reintenta. El cuerpo del proveedor solo
 * clasifica: nunca sale de acá.
 */

const crypto = require('node:crypto');
const { fetchLargo, codigoDeRed, SIN_CONECTAR } = require('./http-largo.js');
const { causaPorEstado } = require('./causas.js');
const { crearLectorSse } = require('./sse-chat.js');
const { leerKeyConMotivo: leerKeyDelEnv, normalizarKey, textoFalta, VARIABLE_KEY_OPENCODE_GO } = require('./deepseek-ejecutar.js');
// La versión para el user-agent; sin `package.json` (una copia parcial del código) igual carga.
let version = '0';
try { ({ version } = require('../../package.json')); } catch {}

const URL_BASE = 'https://opencode.ai/inference/go';
const URL_CHAT = `${URL_BASE}/openai/v1/chat/completions`;
const URL_USO = `${URL_BASE}/v1/usage`;
const URL_MODELOS = `${URL_BASE}/openai/v1/models`;
const USER_AGENT = `lagrange-opencode-go/${version}`;
/** Los únicos headers del spec que viajan. */
const HEADERS_DEL_SPEC = Object.freeze(['x-opencode-session']);
const ESPERAS_MS = Object.freeze([1500, 4000]);
const RE_UPSTREAM = /Endpoint is unavailable/i;

// FEAT-198 — `{ key, motivo }`; `leerKey` queda con su forma de siempre (`string | null`).
const leerKeyConMotivo = () => leerKeyDelEnv({ variable: VARIABLE_KEY_OPENCODE_GO });
const leerKey = async () => (await leerKeyConMotivo()).key;

/** Texto nuestro para un código de error. Nunca el mensaje del proveedor. */
function errorPorEstado(status) {
  if (status === 401 || status === 403) return `OpenCode Go rechazó la key (${status}): revisá ${VARIABLE_KEY_OPENCODE_GO} en el .env unificado.`;
  if (status === 429) return 'OpenCode Go: cupo agotado o límite (429).';
  if (status === 400 || status === 422) return `OpenCode Go rechazó el pedido (${status}): es un bug de Lagrange.`;
  return `OpenCode Go no responde (${status}). Probá de nuevo.`;
}

/** ¿Vale la pena otro intento? Solo la caída del proveedor de atrás, nunca el cupo. */
function reintentable(status, cuerpo) {
  return status === 502 || status === 503 || (status === 429 && RE_UPSTREAM.test(cuerpo));
}

/**
 * Go rechaza con 400 `MissingSessionID` un pedido sin `x-opencode-session` (medido el 2026-11-24). Quien no la trae
 * (la visión, el mediador, la sonda) recibe una propia: el hilo previsto si hay, si no una nueva, la misma en todos los
 * reintentos de ese `spec`.
 */
const SESIONES = new WeakMap();
/** El cupo y el catálogo (GET) no son una conversación: la doc no dice si piden sesión, así que llevan una, fija por proceso. */
const SESION_CONSULTAS = crypto.randomUUID();
function sesionDe(spec) {
  if (!SESIONES.has(spec)) SESIONES.set(spec, (typeof spec.hiloPrevisto === 'string' && spec.hiloPrevisto) || crypto.randomUUID());
  return SESIONES.get(spec);
}

function headersDe(spec, key) {
  const extra = {};
  for (const h of HEADERS_DEL_SPEC) {
    if (spec.headers && typeof spec.headers[h] === 'string' && spec.headers[h]) extra[h] = spec.headers[h];
  }
  if (!extra['x-opencode-session']) extra['x-opencode-session'] = sesionDe(spec);
  return { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'user-agent': USER_AGENT, ...extra };
}

const CORTES = Object.freeze({
  ilegible: { error: 'OpenCode Go devolvió una respuesta ilegible.' },
  // La misma causa que una conexión que se cae: Go no terminó de contestar.
  incompleta: { error: 'OpenCode Go cortó la respuesta a la mitad. Probá de nuevo.', causa: 'caido' }
});

/** El cuerpo de un 2xx → `{ respuesta }` o `{ corte }`. FEAT-269: con `lector`, lo que se juntó del SSE. */
function leerCuerpo(texto, lector) {
  if (lector) {
    // Un `fetch` que no avisa por pedazos (los dobles de los tests) deja todo en `text()`.
    if (!lector.eventos && /^\s*(data|event|id|:)/.test(texto)) lector.agregar(texto);
    if (lector.eventos) return lector.cerrar();
  }
  try { return { respuesta: JSON.parse(texto) }; } catch { return { corte: 'ilegible' }; }
}

/**
 * `spec` (de `opencode-go.armar`) → `{ success, cancelled, lanzado: false, status,
 * respuesta, hilo, user, error }`, la misma forma que `ejecutarDeepseek`.
 * `esperar` se inyecta en los tests.
 *
 * FEAT-269 — Si el cuerpo pide `stream`, `onTexto` recibe el texto visible a medida que llega y la respuesta sale igual,
 * ya junta. Los reintentos no cambian: son todos anteriores a un 2xx, y una respuesta que se corta a la mitad no se repite.
 */
async function ejecutarOpencodeGo(spec, {
  timeoutMinutes = 5, minutosTotales = null, signal, onSpawn, onTexto = null, leer = leerKeyConMotivo, fetchImpl = fetchLargo,
  esperar = (ms, s) => new Promise((ok) => { const t = setTimeout(ok, ms); s.addEventListener('abort', () => { clearTimeout(t); ok(); }, { once: true }); })
} = {}) {
  const base = { success: false, cancelled: false, lanzado: false, status: null, respuesta: null, hilo: null, error: null };
  if (signal && signal.aborted) return { ...base, cancelled: true, error: 'Cancelado antes de llamar a OpenCode Go.' };
  const { key, motivo: sinKey } = normalizarKey(await leer());
  if (!key) return { ...base, error: textoFalta(VARIABLE_KEY_OPENCODE_GO, sinKey), causa: 'sin-key' };

  const control = new AbortController();
  let motivo = null;
  const cortar = (m) => { if (!motivo) { motivo = m; control.abort(); } };
  // FEAT-259 — En el bucle de lectura cada paso recibe el tiempo que queda: el aviso dice el plazo entero, no ese resto.
  const reloj = setTimeout(() => cortar(`OpenCode Go pasó los ${minutosTotales ?? timeoutMinutes} minutos`), timeoutMinutes * 60 * 1000);
  const alAbortar = () => cortar('Cancelado.');
  if (signal) signal.addEventListener('abort', alAbortar, { once: true });
  if (typeof onSpawn === 'function') {
    try { onSpawn(() => { cortar('Cancelado.'); return true; }); } catch {}
  }

  try {
    for (let intento = 0, sinConectar = 0; ; intento++) {
      let r;
      const lector = spec.cuerpo && spec.cuerpo.stream === true ? crearLectorSse({ onTexto: (t) => { if (!motivo && typeof onTexto === 'function') onTexto(t); } }) : null;
      try {
        r = await fetchImpl(URL_CHAT, {
          method: 'POST', headers: headersDe(spec, key), body: JSON.stringify(spec.cuerpo), signal: control.signal,
          ...(lector ? { onDatos: (c) => lector.agregar(c) } : {})
        });
      } catch (e) {
        // Una conexión que ni se abrió se reintenta una vez: el modelo no hizo nada todavía.
        if (!motivo && sinConectar === 0 && SIN_CONECTAR.includes(codigoDeRed(e))) {
          sinConectar++;
          await esperar(ESPERAS_MS[0], control.signal);
          if (motivo) throw new Error(motivo);
          continue;
        }
        throw e;
      }
      const texto = await r.text();
      if (!r.ok) {
        if (intento < ESPERAS_MS.length && reintentable(r.status, texto)) {
          await esperar(ESPERAS_MS[intento], control.signal);
          if (motivo) throw new Error(motivo);
          continue;
        }
        // FEAT-206 — La causa sale de acá: solo el ejecutor ve si el 429 era la caída del proveedor de atrás.
        return { ...base, status: r.status, error: errorPorEstado(r.status), causa: causaPorEstado(r.status, { upstream: r.status === 429 && RE_UPSTREAM.test(texto) }) };
      }
      const { respuesta, corte } = leerCuerpo(texto, lector);
      if (corte) return { ...base, status: r.status, ...CORTES[corte] };
      return { ...base, success: true, status: r.status, respuesta, hilo: spec.hiloPrevisto || null, user: spec.user };
    }
  } catch (e) {
    if (motivo === 'Cancelado.') return { ...base, cancelled: true, error: 'Charla cancelada.' };
    const codigo = codigoDeRed(e);
    // FEAT-206 — Pasar el plazo no es «no puede» (un timeout nunca cae); una conexión que falla, sí.
    return { ...base, error: motivo || `OpenCode Go no responde (sin conexión${codigo ? `: ${codigo}` : ''}). Probá de nuevo.`, causa: motivo ? null : 'caido' };
  } finally {
    clearTimeout(reloj);
    if (signal) signal.removeEventListener('abort', alAbortar);
  }
}

// El cupo, para la consola: 5 s de espera y 5 min de caché en memoria, como el saldo de DeepSeek.
const USO_TTL_MS = 5 * 60 * 1000;
const VENTANAS = Object.freeze(['rolling', 'weekly', 'monthly']);
let usoEnCache = null;

/** `{ ok: true, ventanas: [{ nombre, percent, resetsAt, status }] }` o `{ ok: false, motivo }`. */
async function usoOpencodeGo({ leer = leerKeyConMotivo, fetchImpl = globalThis.fetch, ahora = Date.now() } = {}) {
  if (usoEnCache && ahora - usoEnCache.en < USO_TTL_MS) return usoEnCache.valor;
  const { key, motivo: sinKey } = normalizarKey(await leer());
  if (!key) return { ok: false, motivo: textoFalta(VARIABLE_KEY_OPENCODE_GO, sinKey, '') };
  let valor;
  try {
    const r = await fetchImpl(URL_USO, {
      headers: { authorization: `Bearer ${key}`, 'user-agent': USER_AGENT, 'x-opencode-session': SESION_CONSULTAS },
      signal: AbortSignal.timeout(5000)
    });
    if (!r.ok) {
      valor = { ok: false, motivo: errorPorEstado(r.status) };
    } else {
      const u = (JSON.parse(await r.text()) || {}).usage || {};
      valor = {
        ok: true,
        ventanas: VENTANAS.filter((n) => u[n] && typeof u[n] === 'object').map((n) => ({
          nombre: n,
          percent: Number.isFinite(Number(u[n].percent)) ? Number(u[n].percent) : null,
          resetsAt: typeof u[n].resetsAt === 'string' ? u[n].resetsAt : null,
          status: typeof u[n].status === 'string' ? u[n].status : null
        }))
      };
    }
  } catch {
    valor = { ok: false, motivo: 'OpenCode Go no responde' };
  }
  usoEnCache = { en: ahora, valor };
  return valor;
}

// FEAT-202 S2 (D4) — Qué modelos sirve Go hoy. 6 h de caché en memoria; una consulta fallida se recuerda 5 min, y no frena
// nada (sin el catálogo no se sabe, y el pedido dirá).
// FEAT-247 (D1) — Y qué es cada uno: las fichas (`catalogo-go.js`, con lista blanca) van al registro de `niveles.js`,
// que deriva los modelos que se ofrecen, y al disco, para la próxima carga sin red.
const MODELOS_TTL_MS = 6 * 60 * 60 * 1000;
const MODELOS_FALLA_TTL_MS = 5 * 60 * 1000;
/** FEAT-247 (D1) — Lo más que se lee de `/models` (hoy son ~100 KB). */
const MODELOS_MAX_BYTES = 2 * 1024 * 1024;
/** FEAT-247 (D9) — La pausa mínima entre dos refrescos a mano. */
const REFRESCO_MIN_MS = 30 * 1000;
let modelosEnCache = null;

/**
 * `{ ok: true, ids: [...], franjas: { <id>: [reglas] }, fichas: [...] }` o `{ ok: false, motivo }`. 3.3.0 — `franjas`
 * son los `cost.multipliers` de cada modelo, normalizados (`franjas-precio.js`); solo los modelos que traen alguno.
 * FEAT-247 — `forzar`: relee aunque la caché esté vigente (el refresco a mano). `homeDir`: dónde se guarda el catálogo.
 */
async function modelosServidos({ leer = leerKeyConMotivo, fetchImpl = globalThis.fetch, ahora = Date.now(), forzar = false, homeDir } = {}) {
  if (!forzar && modelosEnCache && ahora - modelosEnCache.en < (modelosEnCache.valor.ok ? MODELOS_TTL_MS : MODELOS_FALLA_TTL_MS)) return modelosEnCache.valor;
  const { key, motivo: sinKey } = normalizarKey(await leer());
  if (!key) return { ok: false, motivo: textoFalta(VARIABLE_KEY_OPENCODE_GO, sinKey, '') };
  let valor;
  try {
    // FEAT-247 — `redirect: 'error'`: la key va solo a opencode.ai, nunca a donde redirija.
    const r = await fetchImpl(URL_MODELOS, { headers: { authorization: `Bearer ${key}`, 'user-agent': USER_AGENT, 'x-opencode-session': SESION_CONSULTAS }, redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!r.ok) {
      valor = { ok: false, motivo: errorPorEstado(r.status) };
    } else {
      const texto = await r.text();
      const datos = texto.length > MODELOS_MAX_BYTES ? null : (JSON.parse(texto) || {}).data;
      if (Array.isArray(datos)) {
        const catalogoGo = require('./catalogo-go.js');
        const fichas = catalogoGo.normalizar(datos);
        // `ids`, de la lista cruda como antes: una entrada con otra forma no saca de servicio a un modelo de la tabla.
        valor = { ok: true, ids: datos.map((d) => d && d.id).filter((id) => typeof id === 'string'), franjas: franjasDelCatalogo(datos), fichas };
        require('./niveles.js').fijarCatalogoGo(fichas);
        catalogoGo.guardar(fichas, homeDir ? { homeDir } : {});
      } else {
        valor = { ok: false, motivo: texto.length > MODELOS_MAX_BYTES ? 'OpenCode Go devolvió un catálogo de más de 2 MB' : 'OpenCode Go devolvió un catálogo ilegible' };
      }
    }
  } catch {
    valor = { ok: false, motivo: 'OpenCode Go no responde' };
  }
  modelosEnCache = { en: ahora, valor };
  return valor;
}

/**
 * FEAT-247 (D9) — El refresco a mano: relee `/models` salvo que la última lectura tenga menos de 30 s; entonces devuelve
 * la vigente con `reintentarEnMs`.
 */
async function refrescarModelos({ ahora = Date.now(), ...opciones } = {}) {
  if (modelosEnCache && ahora - modelosEnCache.en < REFRESCO_MIN_MS) {
    return { ...modelosEnCache.valor, enPausa: true, reintentarEnMs: REFRESCO_MIN_MS - (ahora - modelosEnCache.en) };
  }
  return { ...(await modelosServidos({ ...opciones, ahora, forzar: true })), enPausa: false };
}

/** FEAT-247 — Cuándo se leyó `/models` por última vez (ISO), o `null`. */
function modelosVistoEn() { return modelosEnCache ? new Date(modelosEnCache.en).toISOString() : null; }

/** 3.3.0 — `{ <id>: [reglas] }` de los modelos del catálogo que declaran un multiplicador de precio por horario. */
function franjasDelCatalogo(datos) {
  const { normalizar } = require('./franjas-precio.js');
  const salida = {};
  for (const d of datos) {
    const reglas = d && typeof d.id === 'string' && d.cost ? normalizar(d.cost.multipliers) : [];
    if (reglas.length) salida[d.id] = reglas;
  }
  return salida;
}

/**
 * Lo que haya en la caché, sin esperar a la red: `preflight` no suma una ida a Go por pedido. Si no hay nada vigente,
 * la consulta sale en segundo plano y este pedido pasa sin el dato.
 */
function modelosSinEsperar({ ahora = Date.now() } = {}) {
  const vigente = modelosEnCache && ahora - modelosEnCache.en < (modelosEnCache.valor.ok ? MODELOS_TTL_MS : MODELOS_FALLA_TTL_MS);
  if (!vigente) modelosServidos().catch(() => {});
  return modelosEnCache ? modelosEnCache.valor : null;
}

/**
 * FEAT-202 S4 (D5) — El cupo de la caché, sin esperar a la red (lo leen el freno y el `preflight`):
 * `{ valor, en }` o `null`. Si no hay nada vigente, la consulta sale en segundo plano.
 */
function usoSinEsperar({ ahora = Date.now() } = {}) {
  if (!usoEnCache || ahora - usoEnCache.en >= USO_TTL_MS) usoOpencodeGo().catch(() => {});
  return usoEnCache ? { valor: usoEnCache.valor, en: usoEnCache.en } : null;
}

/** La fecha de la lectura en caché (para `visto`), o `null`. */
function usoVistoEn() { return usoEnCache ? new Date(usoEnCache.en).toISOString() : null; }

/** Para los tests. */
function olvidarModelos() { modelosEnCache = null; }
function olvidarUso() { usoEnCache = null; }

module.exports = {
  URL_CHAT, URL_USO, URL_MODELOS, USER_AGENT, ESPERAS_MS, USO_TTL_MS, MODELOS_TTL_MS, MODELOS_MAX_BYTES, REFRESCO_MIN_MS, VARIABLE_KEY: VARIABLE_KEY_OPENCODE_GO,
  leerKey, leerKeyConMotivo, errorPorEstado, reintentable, ejecutarOpencodeGo, usoOpencodeGo, modelosServidos, refrescarModelos, modelosVistoEn, modelosSinEsperar,
  olvidarModelos, usoSinEsperar, usoVistoEn, olvidarUso
};
