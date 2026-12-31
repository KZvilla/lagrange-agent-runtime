import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDataFile } from './paths.js';
import { escribirAtomico } from './fs-atomico.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// El estado vive en un directorio de usuario, NO junto al código. `bot.js` y
// `notify.js` pueden ejecutarse desde copias distintas del bridge —el checkout
// de desarrollo y el plugin instalado— y con la ruta relativa a `__dirname`
// cada una escribía su propio `state.json`: el ask que registra notify.js no lo
// veía el bot que resuelve el botón. Ver paths.js.
//
// `TELEGRAM_BRIDGE_STATE_FILE` sigue siendo el override más específico, y es lo
// que usan los tests para no tocar el estado real del usuario.
// Perezoso, no en el cuerpo del módulo: `resolveDataFile` crea directorios y
// migra el fichero heredado, y eso no debe ocurrir por el mero hecho de
// importar `state.js`. Importar no es usar.
let _stateFile = null;

/**
 * Ruta efectiva del estado. La usan el arranque del bot para informarla y los
 * tests para comprobar dónde se está escribiendo.
 */
export function getStateFilePath() {
  if (_stateFile) return _stateFile;
  _stateFile = process.env.TELEGRAM_BRIDGE_STATE_FILE
    ? path.resolve(process.env.TELEGRAM_BRIDGE_STATE_FILE)
    : resolveDataFile('state.json', __dirname);
  return _stateFile;
}

function getLockFilePath() {
  return `${getStateFilePath()}.lock`;
}

// Un lock abandonado (proceso muerto a mitad de escritura) se considera obsoleto
// pasado este tiempo. Una escritura de estado tarda milisegundos.
const LOCK_STALE_MS = 5000;
// Cuánto se espera por el lock antes de escribir igualmente. Bloquear al bot es
// peor que una carrera improbable sobre un fichero de pocos kilobytes.
const LOCK_WAIT_MS = 2000;
// FEAT-043 — Mensajes del alma a los que se puede responder (fase 2) o
// reaccionar (fase 4). Se acotan por tiempo y por cantidad: el estado se lee
// entero en cada ciclo.
const REACCIONABLE_RETENCION_MS = 7 * 24 * 3600 * 1000;
const REACCIONABLES_MAX = 300;
// BE-072 — Hilos nacidos de un plan y el último texto de cada uno. El estado se
// lee entero en cada ciclo (el bucle de un ask lo relee cada segundo), así que
// el tope es chico: un botón «Ejecutar cambios» de hace más de una semana, o de
// más de diez planes atrás, pide rehacer el plan.
const PLAN_RETENCION_MS = 7 * 24 * 3600 * 1000;
// FEAT-274 — 10 por tema (el chat principal cuenta como uno) y 20 entre todos: el archivo se lee entero en cada escritura.
const PLANES_MAX = 10;
const PLANES_MAX_EN_TOTAL = 20;
const PLAN_TEXTO_MAX = 32 * 1024;
const PEDIDO_MAX = 8 * 1024;
// FEAT-274 — Un tema sin mensajes por este tiempo se olvida. Su uso se anota como mucho una vez por día.
const TEMA_RETENCION_MS = 90 * 24 * 3600 * 1000;
const TEMA_ANOTAR_CADA_MS = 24 * 3600 * 1000;
// Los asks resueltos o expirados se purgan pasado este tiempo.
const ASK_RETENTION_HOURS = 24;
// Plazo de gracia que se añade al vencimiento declarado de un ask antes de
// darlo por huérfano. Cubre el desfase entre el reloj del proceso que espera y
// el del que purga, y el último tramo del bucle de sondeo de notify.js.
const ASK_GRACE_MS = 60 * 1000;
// Vencimiento de respaldo para asks registrados por una versión anterior, que
// no llevan `expiresAt`. Muy por encima de cualquier `timeoutSeconds` razonable
// para no cortar una espera viva.
const LEGACY_ASK_MAX_AGE_MS = 24 * 3600 * 1000;

function emptyState() {
  return { chats: {}, pendingAsks: {}, claudeSession: null, claudeSessions: {}, reaccionables: {}, planes: {}, mesas: {} };
}

// ==============================================================================
// BE-051 — Identidad de bot
// ==============================================================================
//
// En Telegram el `chat_id` de un chat privado es el ID del usuario, el mismo en
// todos los bots, y los `message_id` se numeran por chat. Con un segundo bot,
// todo lo guardado por `chatId` (o `chatId:messageId`) se mezcla entre bots.

/**
 * El ID del bot sale del token (`<id>:<secreto>`), sin red: `notify.js` corre
 * como proceso corto y no puede pagar un `getMe`. Solo se guarda el número.
 */
export function botIdDeToken(token) {
  const m = /^(\d+):\S+$/.exec(String(token ?? '').trim());
  return m ? m[1] : null;
}

/**
 * El bot principal es el de `TELEGRAM_BOT_TOKEN`: el que existía antes de
 * BE-051 y el único que usa cualquier `notify.js`, viejo o nuevo. Se deduce en
 * cada proceso y no se guarda: un `parseState` viejo borraría un campo nuevo
 * de la raíz en su primera escritura. Todo lo que no dice de qué bot es, es de
 * este.
 */
export function botPrincipal(env = process.env) {
  return botIdDeToken(env.TELEGRAM_BOT_TOKEN);
}

const PREFIJO_CHAT_WEB = 'web:';

/**
 * Clave de una referencia de chat: la cadena de un chat web tal cual, o
 * `<bot>:<chat>` para uno de Telegram (`{ bot, chat }`). Un número suelto, o
 * cualquier otra cosa, lanza: es lo que impide que una llamada vieja siga
 * usando la clave de antes sin que nadie lo note.
 *
 * FEAT-274 — Con `tema`, `<bot>:<chat>#<tema>`; sin él, la de siempre. El `#` la distingue de `<bot>:<chat>:<mensaje>`.
 */
export function claveDeChat(ref) {
  if (typeof ref === 'string' && ref.startsWith(PREFIJO_CHAT_WEB)) return ref;
  if (ref && typeof ref === 'object' && /^\d+$/.test(String(ref.bot ?? '')) && /^-?\d+$/.test(String(ref.chat ?? ''))) {
    if (ref.tema === undefined || ref.tema === null) return `${ref.bot}:${ref.chat}`;
    if (/^[1-9]\d*$/.test(String(ref.tema))) return `${ref.bot}:${ref.chat}#${ref.tema}`;
  }
  throw new TypeError(`Referencia de chat inválida (${typeof ref === 'object' ? JSON.stringify(ref) : String(ref)}): se espera 'web:…' o { bot, chat, tema? }.`);
}

/** FEAT-274 — La referencia del chat principal al que pertenece un tema. */
const principalDe = (ref) => (ref && typeof ref === 'object' ? { bot: ref.bot, chat: ref.chat } : ref);
const RE_CLAVE_DE_TEMA = /#\d+$/;

/**
 * BE-051 — Pasa los chats con clave de número (de antes de BE-051) a
 * `<principal>:<número>`. Solo `bot.js` escribe chats y el daemon corre una
 * sola copia, así que se migra de una vez al arrancar. Idempotente; si la
 * clave nueva ya existe, gana la nueva. Devuelve cuántas migró.
 */
export function migrarChats(principal = botPrincipal()) {
  if (!principal) return 0;
  return mutateState((state) => {
    let migradas = 0;
    for (const clave of Object.keys(state.chats)) {
      if (!/^-?\d+$/.test(clave)) continue;
      const nueva = `${principal}:${clave}`;
      if (!state.chats[nueva]) state.chats[nueva] = state.chats[clave];
      delete state.chats[clave];
      migradas++;
    }
    return migradas || false;
  }) || 0;
}

// ==============================================================================
// Exclusión mutua entre procesos
// ==============================================================================
//
// `bot.js` y `notify.js` son procesos distintos (el servidor MCP lanza notify.js
// por spawn) y ambos hacen ciclo completo leer-modificar-escribir sobre el mismo
// fichero. Sin exclusión, un registerPendingAsk puede pisar un setConversationId
// concurrente. Todo el ciclo va dentro del lock, no solo la escritura.

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// BE-050 — En Windows, abrir con 'wx' un lock que su dueño está borrando
// (delete pending) da EPERM, no EEXIST: está ocupado y se libera enseguida.
// Se espera acá mismo y no por el camino del stat, que en ese estado también
// falla y vuelve sin dormir ni mirar el deadline.
const OCUPADO_TRANSITORIO = new Set(['EPERM', 'EACCES', 'EBUSY']);

function acquireStateLock() {
  const deadline = Date.now() + LOCK_WAIT_MS;

  for (;;) {
    try {
      return fs.openSync(getLockFilePath(), 'wx');
    } catch (err) {
      if (OCUPADO_TRANSITORIO.has(err.code)) {
        if (Date.now() < deadline) { sleepSync(10); continue; }
        console.error(`[state] No se pudo tomar el lock: ${err.message}. Se escribe sin exclusión.`);
        return null;
      }
      if (err.code !== 'EEXIST') {
        console.error(`[state] No se pudo tomar el lock: ${err.message}. Se escribe sin exclusión.`);
        return null;
      }
      try {
        if (Date.now() - fs.statSync(getLockFilePath()).mtimeMs > LOCK_STALE_MS) {
          fs.unlinkSync(getLockFilePath());
          continue;
        }
      } catch {
        continue; // el lock desapareció entre el stat y ahora: reintentar
      }
      if (Date.now() >= deadline) {
        console.error('[state] Lock ocupado más de lo razonable. Se escribe sin exclusión.');
        return null;
      }
      sleepSync(20);
    }
  }
}

function releaseStateLock(fd) {
  if (fd === null) return;
  try { fs.closeSync(fd); } catch {}
  try { fs.unlinkSync(getLockFilePath()); } catch {}
}

/**
 * Ejecuta un ciclo leer-modificar-escribir completo bajo lock.
 * `mutator` recibe el estado fresco de disco; lo que devuelva se propaga al
 * llamante. Si devuelve `false`, no se escribe nada.
 */
function mutateState(mutator) {
  const fd = acquireStateLock();
  try {
    const state = readStateFromDisk();
    purgeStaleAsks(state);
    purgeReaccionables(state);
    purgePlanes(state);
    purgeTemas(state);
    const result = mutator(state);
    if (result !== false) {
      writeStateToDisk(state);
    }
    return result;
  } finally {
    releaseStateLock(fd);
  }
}

// ==============================================================================
// Lectura y escritura
// ==============================================================================

// Caché del *parseo*, no de la lectura. El bucle de espera de
// askTelegramQuestion relee el estado una vez por segundo durante hasta 300 s;
// sin caché eso es un JSON.parse completo en cada vuelta.
//
// La clave es el contenido crudo, no `mtime` + tamaño: Windows sella los
// tiempos de escritura con una granularidad muy por encima del milisegundo, así
// que dos escrituras seguidas del mismo tamaño (dos IDs de conversación de
// igual longitud, por ejemplo) compartían mtime y la caché seguía sirviendo
// estado obsoleto. Leer unos pocos KB es barato; parsearlos no tanto.
let cache = null;

function parseState(raw) {
  try {
    const parsed = JSON.parse(raw);
    // `queue` es un campo legado: la cola vive ahora en memoria (queue.js) y se
    // descarta al leer para no rehidratar Contexts muertos ni tokens antiguos.
    return {
      chats: parsed.chats || {},
      pendingAsks: parsed.pendingAsks || {},
      claudeSession: parsed.claudeSession || null,
      // FEAT-169 — Las sesiones remotas por cuenta y ruta; claudeSession queda como espejo de la más reciente.
      claudeSessions: parsed.claudeSessions || {},
      // Una clave que falte acá se pierde en la primera escritura: parseState
      // arma el estado de cero y writeStateToDisk guarda lo que devuelva.
      reaccionables: parsed.reaccionables || {},
      planes: parsed.planes || {},
      mesas: parsed.mesas || {}
    };
  } catch (err) {
    console.error(`[state] Error leyendo state.json: ${err.message}. Reinicializando.`);
    return emptyState();
  }
}

/**
 * Lectura sin caché, para el ciclo leer-modificar-escribir bajo lock: ahí
 * servir un parseo anterior podría pisar lo que otro proceso acabe de escribir.
 */
function readStateFromDisk() {
  try {
    return parseState(fs.readFileSync(getStateFilePath(), 'utf8'));
  } catch {
    return emptyState();
  }
}

/**
 * Carga el estado persistido desde state.json, cacheando el parseo.
 */
export function loadState() {
  let raw = null;
  try {
    raw = fs.readFileSync(getStateFilePath(), 'utf8');
  } catch {
    cache = null;
    return emptyState();
  }

  if (cache && cache.raw === raw) return cache.state;

  const state = parseState(raw);
  cache = { raw, state };
  return state;
}

function writeStateToDisk(state) {
  // Escritura atómica: un corte a mitad de un writeFileSync directo deja JSON
  // truncado, y loadState lo reinicializaría a {} perdiendo en silencio todos
  // los conversation_id y asks pendientes. El rename sí es atómico.
  try {
    escribirAtomico(getStateFilePath(), JSON.stringify(state, null, 2));
    cache = null; // el contenido cambió; que la próxima lectura lo recoja
  } catch (err) {
    console.error(`[state] Error guardando state.json: ${err.message}`);
  }
}

/**
 * Guarda el estado en state.json de forma atómica.
 */
export function saveState(state) {
  const fd = acquireStateLock();
  try {
    writeStateToDisk(state);
  } finally {
    releaseStateLock(fd);
  }
}

// ==============================================================================
// Recolección de asks
// ==============================================================================

/**
 * ¿Ha vencido ya el plazo de espera de un ask pendiente?
 *
 * La condición NO es una antigüedad fija. Un ask lleva su propio vencimiento
 * (`expiresAt = createdAt + timeoutSeconds`) porque `timeoutSeconds` lo elige
 * el llamante de `askTelegramQuestion`: con un umbral constante de, digamos,
 * dos horas, un ask con timeout mayor se marcaría `expired` mientras su
 * `notify.js` sigue vivo esperándolo. A partir de ahí el botón de Telegram
 * responde «esta consulta expiró» y no resuelve nada, y el proceso que espera
 * se queda colgado hasta su propio timeout. El vencimiento declarado es el
 * único dato que distingue un ask huérfano de uno con dueño.
 *
 * @returns {boolean|null} `null` si no hay forma de fecharlo (registro corrupto)
 */
function pendingAskVencido(ask, now = Date.now()) {
  const expiresAt = Date.parse(ask.expiresAt || '');
  if (!Number.isNaN(expiresAt)) return now > expiresAt + ASK_GRACE_MS;

  // Registro de una versión anterior: se cae al respaldo por antigüedad.
  const createdAt = Date.parse(ask.createdAt || '');
  if (!Number.isNaN(createdAt)) return now - createdAt > LEGACY_ASK_MAX_AGE_MS;

  return null;
}

/**
 * Recolector de asks. Hace dos cosas:
 *
 *  1. Marca `expired` los `pending` cuyo plazo ya venció. Sin esto, un cliente
 *     (`notify.js`) cerrado a la fuerza antes de su timeout deja el ask en
 *     `pending` para siempre: el purgador lo saltaba por diseño y la entrada
 *     no salía nunca de `state.json`.
 *  2. Elimina los cerrados —`answered` o `expired`— con más de `retentionHours`.
 *
 * Un `pending` sin ninguna marca de tiempo utilizable no se puede fechar ni
 * atribuir a un esperador concreto, así que se elimina: dejarlo era justo la
 * fuga que se quiere cerrar.
 *
 * @returns {number} entradas eliminadas
 */
function purgeStaleAsks(state, retentionHours = ASK_RETENTION_HOURS) {
  const now = Date.now();
  const cutoff = now - retentionHours * 3600 * 1000;
  let removed = 0;

  for (const [askId, ask] of Object.entries(state.pendingAsks || {})) {
    if (ask.status === 'pending') {
      const vencido = pendingAskVencido(ask, now);
      if (vencido === null) {
        delete state.pendingAsks[askId];
        removed++;
        continue;
      }
      if (!vencido) continue;
      ask.status = 'expired';
      ask.expiredAt = new Date(now).toISOString();
      ask.expiredBy = 'gc';
      // Recién marcado: entra en el periodo de retención, no se borra ahora.
      continue;
    }

    const closedAt = Date.parse(ask.answeredAt || ask.expiredAt || ask.createdAt || '');
    // `<=`: con retención 0 se va todo lo cerrado, también lo que se cerró en este mismo milisegundo.
    if (Number.isNaN(closedAt) || closedAt <= cutoff) {
      delete state.pendingAsks[askId];
      removed++;
    }
  }

  return removed;
}

/**
 * Fuerza una purga inmediata de asks cerrados. Expuesta para los tests y para
 * un futuro comando de mantenimiento.
 */
export function purgeAsks(retentionHours = ASK_RETENTION_HOURS) {
  return mutateState((state) => purgeStaleAsks(state, retentionHours));
}

// ==============================================================================
// Conversaciones por chat
// ==============================================================================

/**
 * Obtiene el último conversation_id asociado a un chat. `ref` es una
 * referencia de chat (BE-051): 'web:…' o { bot, chat }.
 */
export function getConversationId(ref) {
  const chat = loadState().chats[claveDeChat(ref)];
  return chat ? chat.lastConversationId || null : null;
}

/**
 * Actualiza el conversation_id de un chat
 */
export function setConversationId(ref, conversationId, meta = {}) {
  const idStr = claveDeChat(ref);
  mutateState((state) => {
    state.chats[idStr] = {
      ...(state.chats[idStr] || {}),
      lastConversationId: conversationId,
      updatedAt: new Date().toISOString(),
      ...meta
    };
  });
}

/**
 * FEAT-272 — El id del proyecto elegido en un chat, o null si rige `WORKSPACE_DIR`. FEAT-274 — Un tema usa el del chat
 * principal hasta que se elige uno en él. Haber elegido ahí el de por defecto (`null`) también cuenta.
 */
export function getProyecto(ref) {
  const { chats } = loadState();
  const propio = chats[claveDeChat(ref)];
  const chat = ref?.tema && !(propio && Object.hasOwn(propio, 'proyecto')) ? chats[claveDeChat(principalDe(ref))] : propio;
  return (chat && chat.proyecto) || null;
}

export function setProyecto(ref, id) {
  const clave = claveDeChat(ref);
  mutateState((state) => {
    state.chats[clave] = { ...(state.chats[clave] || {}), proyecto: id || null, updatedAt: new Date().toISOString() };
  });
}

// ==============================================================================
// FEAT-274 — Temas
// ==============================================================================

const usoDeTema = (chat) => Math.max(...[chat?.visto, chat?.updatedAt].map((f) => Date.parse(f || '')).filter(Number.isFinite));

/** Anota que un tema se usó, para no olvidarlo. Escribe como mucho una vez por día. */
export function anotarUsoDeTema(ref, ahora = Date.now()) {
  if (!ref?.tema) return false;
  const clave = claveDeChat(ref);
  if (ahora - usoDeTema(loadState().chats[clave]) < TEMA_ANOTAR_CADA_MS) return false;
  mutateState((state) => { state.chats[clave] = { ...(state.chats[clave] || {}), visto: new Date(ahora).toISOString() }; });
  return true;
}

/** ¿El chat de esta referencia tiene algún tema? */
export function hayTemas(ref) {
  const prefijo = `${claveDeChat(principalDe(ref))}#`;
  return Object.keys(loadState().chats).some((k) => k.startsWith(prefijo));
}

/** Olvida los temas sin uso. El chat principal y los de la terminal no se tocan nunca. */
function purgeTemas(state, ahora = Date.now()) {
  for (const [clave, chat] of Object.entries(state.chats)) {
    if (!clave.startsWith(PREFIJO_CHAT_WEB) && RE_CLAVE_DE_TEMA.test(clave) && ahora - usoDeTema(chat) > TEMA_RETENCION_MS) delete state.chats[clave];
  }
}

/**
 * Limpia el conversation_id de un chat para iniciar sesión nueva
 */
export function clearConversationId(ref) {
  const idStr = claveDeChat(ref);
  mutateState((state) => {
    if (!state.chats[idStr]) return false;
    delete state.chats[idStr].lastConversationId;
    state.chats[idStr].updatedAt = new Date().toISOString();
  });
}

/**
 * FEAT-043 — Registra un mensaje del alma para reconocerlo después: al
 * responderlo (fase 2) o al reaccionarle (fase 4). Lo escribe el bot y, más
 * adelante, notify.js, así que vive en el estado compartido y bajo su lock.
 *
 * BE-051 — La clave es `<bot>:<chat>:<messageId>` (o `web:…:<messageId>`). Un
 * `notify.js` de una versión anterior sigue escribiendo `<chat>:<messageId>` y
 * antes hubo `<messageId>` suelto: esas formas se leen solo para el bot
 * principal, que es el único que las pudo escribir. Otro bot nunca las ve.
 * Se van solas con la retención; quitar esta lectura es deuda para cuando no
 * quede plugin instalado anterior a BE-051.
 *
 * FEAT-274 — Sin el tema: el número de un mensaje es único en el chat, y una reacción no dice de qué tema es.
 */
function clavesDeReaccionable(messageId, ref, principal = botPrincipal()) {
  const id = String(messageId);
  const claves = [`${claveDeChat(principalDe(ref))}:${id}`];
  if (typeof ref === 'object' && principal && String(ref.bot) === principal) {
    claves.push(`${ref.chat}:${id}`, id);
  }
  return claves;
}

export function registrarReaccionable(messageId, { alma, superficie = 'telegram', modalidad = 'texto', extracto = '' } = {}, ref) {
  const [clave] = clavesDeReaccionable(messageId, ref);
  return mutateState((state) => {
    if (!state.reaccionables) state.reaccionables = {};
    state.reaccionables[clave] = {
      alma,
      superficie,
      modalidad,
      extracto: String(extracto || '').replace(/\s+/g, ' ').trim().slice(0, 300),
      ...(ref?.tema ? { tema: ref.tema } : {}),
      ts: new Date().toISOString(),
      respondido: false
    };
    // `mutateState` purga antes de mutar; sin esta segunda pasada, insertar la
    // entrada 301 dejaba el mapa temporalmente por encima de su contrato.
    purgeReaccionables(state);
    return true;
  });
}

/** El origen de un mensaje del alma, o `null` si no está registrado (o ya se purgó). */
export function getReaccionable(messageId, ref) {
  const claves = clavesDeReaccionable(messageId, ref);
  const mapa = loadState().reaccionables || {};
  for (const clave of claves) {
    if (mapa[clave]) return mapa[clave];
  }
  return null;
}

/**
 * FEAT-045 — Reclama una reacción una sola vez dentro del mismo ciclo
 * leer-modificar-escribir. La lectura histórica mantiene reaccionables los
 * mensajes emitidos antes de que el mapa incorporase el chat a la clave.
 */
export function tomarReaccionable(messageId, ref) {
  const claves = clavesDeReaccionable(messageId, ref);
  return mutateState((state) => {
    const mapa = state.reaccionables || {};
    const clave = claves.find((k) => mapa[k]);
    const reaccionable = clave ? mapa[clave] : null;
    if (!reaccionable || !reaccionable.alma || reaccionable.respondido === true) return false;
    reaccionable.respondido = true;
    return { ...reaccionable };
  }) || null;
}

/**
 * Acota el mapa por antigüedad y por cantidad. Una entrada sin `ts` legible se
 * descarta: no se puede decidir su edad y el mapa no es un dato crítico.
 */
function purgeReaccionables(state, ahora = Date.now()) {
  const mapa = state.reaccionables || {};
  const corte = ahora - REACCIONABLE_RETENCION_MS;
  const vigentes = Object.entries(mapa)
    .map(([id, r]) => [id, r, Date.parse((r && r.ts) || '')])
    .filter(([, , t]) => Number.isFinite(t) && t >= corte)
    .sort((a, b) => a[2] - b[2])
    .slice(-REACCIONABLES_MAX);

  if (vigentes.length !== Object.keys(mapa).length) {
    state.reaccionables = Object.fromEntries(vigentes.map(([id, r]) => [id, r]));
  }
}

// ==============================================================================
// BE-072 — Hilos de plan
// ==============================================================================
//
// agy fija el agente de un hilo en su primer turno. Un plan solo es de lectura
// si su hilo nació con `lagrange-plan`, y ese hilo no puede escribir después.
// Por eso el bridge recuerda qué hilos nacieron de plan (para retomarlos solo a
// ellos en modo plan) y el último texto de cada uno (para que «Ejecutar
// cambios» lo pase a un hilo nuevo que sí escribe).

//
// FEAT-272 — También se guarda el último resultado de las demás tareas (`tipo: 'run'`), y de todas el pedido, el chat, el
// proyecto y el motor: con un motor de API no hay hilo que retomar, y seguir una tarea es mandar eso con el pedido nuevo.

/** Registra (o actualiza con un ajuste) el texto de un hilo de plan. El texto ya viene redactado. */
export function registrarPlan(conversationId, datos = {}) {
  return registrarTrabajo(conversationId, { ...datos, tipo: 'plan' });
}

/** FEAT-272 — Una tarea terminada, por el id de su sesión. `proyecto`: el id de `proyectos.js` (null: `WORKSPACE_DIR`). */
export function registrarTrabajo(conversationId, { tipo = 'run', texto, pedido = null, chat = null, proyecto = null, ruta = null, motor = null } = {}) {
  if (!conversationId) return false;
  const recortar = (crudo, tope, que) => (crudo.length > tope ? `${crudo.slice(0, tope)}\n\n[… ${que} recortado a ${tope / 1024} KB]` : crudo);
  const t = recortar(String(texto || ''), PLAN_TEXTO_MAX, tipo === 'plan' ? 'plan' : 'resultado');
  const p = pedido === null ? null : recortar(String(pedido), PEDIDO_MAX, 'pedido');
  return mutateState((state) => {
    if (!state.planes) state.planes = {};
    state.planes[String(conversationId)] = { tipo, texto: t, pedido: p, chat, proyecto, ruta, motor, ts: new Date().toISOString() };
    // Igual que en los reaccionables: sin esta segunda pasada, la entrada 11
    // dejaba el mapa por encima de su tope hasta la próxima escritura.
    purgePlanes(state);
    return true;
  });
}

/** La entrada de un hilo de plan vigente, o `null`. */
export function getPlan(conversationId) {
  const p = getTrabajo(conversationId);
  return p && p.tipo === 'plan' ? p : null;
}

/** FEAT-272 — La entrada vigente de una tarea, sea un plan o no, o `null`. Las de antes no traen `tipo`: eran todas planes. */
export function getTrabajo(conversationId) {
  if (!conversationId) return null;
  const p = (loadState().planes || {})[String(conversationId)];
  if (!p || !Number.isFinite(Date.parse(p.ts || '')) || Date.parse(p.ts) < Date.now() - PLAN_RETENCION_MS) return null;
  return { ...p, tipo: p.tipo || 'plan' };
}

/**
 * BE-217 — Descarta un plan de un chat, en una sola escritura: lo borra de los guardados y, si es la sesión del chat, la
 * suelta (el proyecto elegido queda). Uno ajeno, o que no es un plan, no se toca. Devuelve `{ descartado, eraSesion }`.
 */
export function descartarPlan(ref, conversationId) {
  const clave = claveDeChat(ref);
  const id = String(conversationId || '');
  // Afuera del mutador: ahí un `false` quiere decir «no escribir», y el descarte de un plan viejo se perdería.
  let descartado = false;
  let eraSesion = false;
  mutateState((state) => {
    const p = (state.planes || {})[id];
    const chat = state.chats[clave];
    const esSuSesion = Boolean(id && chat && chat.lastConversationId === id);
    // Los planes de antes de 4.27.0 no dicen de qué chat son: es de este si es su sesión.
    if (!id || (p && ((p.tipo || 'plan') !== 'plan' || (p.chat ? p.chat !== clave : !esSuSesion)))) return false;
    // Un plan vencido ya no está guardado, pero puede seguir siendo la sesión de este chat.
    eraSesion = esSuSesion;
    descartado = Boolean(p);
    if (!descartado && !eraSesion) return false;
    if (descartado) delete state.planes[id];
    if (eraSesion) {
      delete chat.lastConversationId;
      chat.updatedAt = new Date().toISOString();
    }
    return true;
  });
  return { descartado, eraSesion };
}

/** FEAT-274 — El tema de un plan ya no está y el plan salió por el chat principal: sus botones tienen que andar ahí. */
export function pasarPlanAlPrincipal(ref, conversationId) {
  const clave = claveDeChat(ref);
  return mutateState((state) => {
    const p = (state.planes || {})[String(conversationId)];
    if (!p || p.chat !== clave) return false;
    p.chat = claveDeChat(principalDe(ref));
    return true;
  });
}

export function esHiloDePlan(conversationId) {
  return getPlan(conversationId) !== null;
}

function purgePlanes(state, ahora = Date.now()) {
  const mapa = state.planes || {};
  const corte = ahora - PLAN_RETENCION_MS;
  const vigentes = Object.entries(mapa)
    .map(([id, p]) => [id, p, Date.parse((p && p.ts) || '')])
    .filter(([, , t]) => Number.isFinite(t) && t >= corte)
    .sort((a, b) => b[2] - a[2])
    // El tope es por clase: una tanda de /run no se lleva los planes que todavía tienen su botón. FEAT-274 — Y por tema: lo
    // que no es de uno (también lo guardado sin chat) cuenta junto, como antes.
    .filter(((cuantos) => ([, p]) => {
      const clase = p.tipo || 'plan';
      const suyo = `${clase} ${RE_CLAVE_DE_TEMA.test(p.chat || '') ? p.chat : 'principal'}`;
      if ((cuantos[suyo] || 0) >= PLANES_MAX || (cuantos[clase] || 0) >= PLANES_MAX_EN_TOTAL) return false;
      cuantos[suyo] = (cuantos[suyo] || 0) + 1;
      cuantos[clase] = (cuantos[clase] || 0) + 1;
      return true;
    })({}))
    .reverse();

  if (vigentes.length !== Object.keys(mapa).length) {
    state.planes = Object.fromEntries(vigentes.map(([id, p]) => [id, p]));
  }
}

// ==============================================================================
// FEAT-275 — La mesa
// ==============================================================================
//
// `mesas[<bot>:<grupo>]`: `{ nombradas, vueltas, aBots, hablaCon, creada }`. El freno (`vueltas` seguidas a otros bots y las horas de
// `aBots`) se guarda, así un reinicio en medio de un ida y vuelta no lo vuelve a cero.

const MESA_POR_HORA = 20;

export function getMesa(ref) {
  return (loadState().mesas || {})[claveDeChat(principalDe(ref))] || null;
}

/** FEAT-282 — Abre la mesa de cada bot de este daemon que entra, todas juntas: `[{ ref, nombradas }]`. `hablaCon`: a quién le habla el usuario. */
export function abrirMesas(mesas, { hablaCon = [] } = {}) {
  const creada = new Date().toISOString();
  mutateState((state) => {
    for (const { ref, nombradas } of mesas) {
      const clave = claveDeChat(principalDe(ref));
      // Volver a abrirla no regala vueltas: lo contestado en la última hora sigue contando.
      state.mesas[clave] = { nombradas: [...nombradas], vueltas: 0, aBots: state.mesas[clave]?.aBots || [], hablaCon: [...hablaCon], creada };
    }
  });
}

/** FEAT-282 — Levanta las mesas de todos los bots en ese grupo. Devuelve los ids de los que tenían una. */
export function cerrarMesasDelGrupo(chat) {
  return mutateState((state) => {
    const suyas = Object.keys(state.mesas || {}).filter((clave) => clave.endsWith(`:${chat}`));
    for (const clave of suyas) delete state.mesas[clave];
    return suyas.length ? suyas.map((clave) => clave.slice(0, clave.indexOf(':'))) : false;
  }) || [];
}

/** FEAT-276 — Levanta todas las mesas de un bot que se quitó. Devuelve cuántas había. */
export function cerrarMesasDe(botId) {
  const prefijo = `${botId}:`;
  return mutateState((state) => {
    const suyas = Object.keys(state.mesas || {}).filter((clave) => clave.startsWith(prefijo));
    for (const clave of suyas) delete state.mesas[clave];
    return suyas.length || false;
  }) || 0;
}

/** FEAT-282 — A quiénes les habló el usuario en su último mensaje. Escribe solo si cambió. */
export function anotarHablaCon(ref, usuarios) {
  const clave = claveDeChat(principalDe(ref));
  mutateState((state) => {
    const mesa = state.mesas[clave];
    if (!mesa || (mesa.hablaCon || []).join() === usuarios.join()) return false;
    mesa.hablaCon = [...usuarios];
  });
}

/** Habló el usuario: todas las del grupo en este daemon pueden volver a contestarles a los otros bots, le haya hablado a la que sea. */
export function reiniciarVueltasDelGrupo(chat) {
  mutateState((state) => {
    const frenadas = Object.entries(state.mesas || {}).filter(([clave, mesa]) => clave.endsWith(`:${chat}`) && mesa.vueltas);
    if (!frenadas.length) return false;
    for (const [, mesa] of frenadas) mesa.vueltas = 0;
  });
}

/** Anota que este bot le va a contestar a otro. `false`: llegó al tope de seguidas o al de la hora, y no se anota nada. */
export function tomarVuelta(ref, { tope, porHora = MESA_POR_HORA, ahora = Date.now() }) {
  const clave = claveDeChat(principalDe(ref));
  return mutateState((state) => {
    const mesa = state.mesas[clave];
    if (!mesa) return false;
    const deLaHora = (mesa.aBots || []).filter((t) => ahora - t < 3600 * 1000);
    if ((mesa.vueltas || 0) >= tope || deLaHora.length >= porHora) return false;
    mesa.vueltas = (mesa.vueltas || 0) + 1;
    mesa.aBots = [...deLaHora, ahora];
    return true;
  }) === true;
}

// FEAT-047 — Modo charla: mientras la charla esté fresca, el texto suelto del
// chat sigue con el alma en vez de abrir un plan de trabajo. Es una marca por
// chat con vencimiento pasivo; no hay timers.
const MODO_CHARLA_MS = 30 * 60 * 1000;

/** Enciende o refresca el modo charla de un chat. Conserva el resto del chat. */
export function setModoCharla(ref, alma) {
  const idStr = claveDeChat(ref);
  if (!alma) return false;
  mutateState((state) => {
    state.chats[idStr] = {
      ...(state.chats[idStr] || {}),
      modoCharla: { alma, ts: new Date().toISOString() },
      updatedAt: new Date().toISOString()
    };
  });
  return true;
}

/** La clave del alma con la que sigue el chat, o `null` si no hay o si venció. */
export function getModoCharla(ref, { ventanaMs = MODO_CHARLA_MS, ahora = Date.now() } = {}) {
  const modo = loadState().chats?.[claveDeChat(ref)]?.modoCharla;
  if (!modo || !modo.alma) return null;
  const ts = Date.parse(modo.ts || '');
  if (!Number.isFinite(ts) || ahora - ts > ventanaMs) return null;
  return modo.alma;
}

/** Apaga el modo. Lo llaman todos los caminos por los que entra el trabajo. */
export function limpiarModoCharla(ref) {
  const idStr = claveDeChat(ref);
  mutateState((state) => {
    if (!state.chats[idStr] || !state.chats[idStr].modoCharla) return false;
    delete state.chats[idStr].modoCharla;
    state.chats[idStr].updatedAt = new Date().toISOString();
  });
}

// ==============================================================================
// Human-in-the-loop
// ==============================================================================

/**
 * Registra una pregunta pendiente de aprobación (Human-in-the-loop)
 */
export function registerPendingAsk(askId, { question, options, chatId, messageId, timeoutSeconds = 300, botId = botPrincipal() }) {
  const createdAt = Date.now();
  mutateState((state) => {
    state.pendingAsks[askId] = {
      askId,
      question,
      options,
      chatId,
      messageId,
      // BE-051 — Qué bot la mandó. Uno registrado sin `botId` (un `notify.js`
      // anterior) es del bot principal.
      botId: botId || null,
      createdAt: new Date(createdAt).toISOString(),
      // Vencimiento explícito: es lo que permite al recolector distinguir un
      // ask huérfano de uno que todavía tiene un proceso esperándolo.
      expiresAt: new Date(createdAt + timeoutSeconds * 1000).toISOString(),
      timeoutSeconds,
      status: 'pending', // 'pending' | 'answered' | 'expired'
      answer: null,
      answeredBy: null,
      answeredAt: null
    };
  });
}

/**
 * Resuelve una pregunta pendiente cuando el usuario pulsa un botón en Telegram.
 *
 * La comprobación de `status` va DENTRO del ciclo leer-modificar-escribir bajo
 * lock, no en el llamante. Comprobarla fuera es un TOCTOU: dos pulsaciones
 * seguidas del mismo botón —o dos clientes— pasaban ambas el filtro y
 * resolvían dos veces, sobrescribiendo la primera respuesta y notificando dos
 * veces al usuario.
 *
 * @returns {object|null} el ask resuelto, o `null` si no existía o ya no
 *          estaba `pending` (respuesta previa, expiración o recolección)
 */
export function resolvePendingAsk(askId, answer, answeredBy = null) {
  return mutateState((state) => {
    const ask = state.pendingAsks[askId];
    if (!ask || ask.status !== 'pending') return false;
    ask.status = 'answered';
    ask.answer = answer;
    ask.answeredBy = answeredBy;
    ask.answeredAt = new Date().toISOString();
    return ask;
  }) || null;
}

/**
 * Marca una pregunta como expirada al agotarse su plazo de espera.
 * Sin esto los asks caducados quedan como `pending` para siempre y nunca se
 * recolectan.
 */
export function expirePendingAsk(askId) {
  return mutateState((state) => {
    const ask = state.pendingAsks[askId];
    if (!ask || ask.status !== 'pending') return false;
    ask.status = 'expired';
    ask.expiredAt = new Date().toISOString();
    return ask;
  }) || null;
}

/**
 * Obtiene el estado actual de una pregunta pendiente
 */
export function getPendingAsk(askId) {
  return loadState().pendingAsks[askId] || null;
}

// ==============================================================================
// Sesión Remota de Claude Code (Phase 3)
// ==============================================================================

/**
 * FEAT-169 — Clave de una sesión remota: la cuenta y el mismo hash de 8 hex de
 * la ruta que usa `getProjectAllowlist` para el id del workspace.
 *
 * @param {string|null} account
 * @param {string} projectPath
 * @returns {string} `<cuenta>:<hash8>`
 */
export function claudeSessionKey(account, projectPath) {
  const hash = crypto.createHash('sha256').update(path.resolve(projectPath).toLowerCase()).digest('hex').slice(0, 8);
  return `${(account || 'principal').toLowerCase()}:${hash}`;
}

/**
 * FEAT-169 — El mapa de sesiones de un estado ya parseado. Un `claudeSession`
 * suelto (de antes de FEAT-169, o reescrito por un `notify.js` viejo que no
 * conoce el mapa) se suma como sesión de `principal`.
 */
function sesionesDe(state) {
  const sesiones = (state.claudeSessions && typeof state.claudeSessions === 'object' && !Array.isArray(state.claudeSessions))
    ? { ...state.claudeSessions }
    : {};
  const suelta = state.claudeSession;
  if (suelta && suelta.pid && suelta.projectPath) {
    const yaEsta = Object.values(sesiones).some((s) => s && s.pid === suelta.pid);
    if (!yaEsta) {
      const key = claudeSessionKey(suelta.account, suelta.projectPath);
      sesiones[key] = { account: 'principal', spawnMode: 'same-dir', ...suelta, key };
    }
  }
  return sesiones;
}

/** La más reciente, para el `claudeSession` que leen las versiones anteriores. */
function masReciente(sesiones) {
  const lista = Object.values(sesiones).sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
  return lista.at(-1) || null;
}

function procesoVivo(pid, isAliveFn) {
  if (typeof isAliveFn === 'function') {
    try {
      return Boolean(isAliveFn(pid));
    } catch {
      return false;
    }
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function publica(s) {
  return {
    key: s.key,
    account: s.account || 'principal',
    pid: s.pid,
    projectPath: s.projectPath,
    sessionName: s.sessionName,
    spawnMode: s.spawnMode || null,
    logFile: s.logFile || null,
    startedAt: s.startedAt
  };
}

/**
 * FEAT-169 — Las sesiones remotas vivas, de la más vieja a la más reciente. Las
 * que murieron se borran del estado en una sola escritura.
 *
 * @param {Object} [options]
 * @param {(pid: number) => boolean} [options.isAliveFn] Función de verificación para tests
 * @returns {Array<{ key: string, account: string, pid: number, projectPath: string, sessionName: string, spawnMode: string|null, logFile: string|null, startedAt: string }>}
 */
export function getActiveClaudeSessions({ isAliveFn = null } = {}) {
  const state = loadState();
  const sesiones = sesionesDe(state);
  const muertas = Object.entries(sesiones)
    .filter(([, s]) => !s || !s.pid || !procesoVivo(s.pid, isAliveFn))
    .map(([key, s]) => ({ key, pid: s && s.pid }));
  if (muertas.length) {
    mutateState((st) => {
      const mapa = sesionesDe(st);
      // Bajo lock: solo se borra la entrada que sigue con el PID que se vio muerto.
      for (const { key, pid } of muertas) {
        if (!mapa[key] || mapa[key].pid === pid) delete mapa[key];
      }
      st.claudeSessions = mapa;
      st.claudeSession = masReciente(mapa);
    });
  }
  const muertasKeys = new Set(muertas.map((m) => m.key));
  return Object.values(sesiones)
    .filter((s) => s && !muertasKeys.has(s.key))
    .sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)))
    .map(publica);
}

/**
 * Obtiene la sesión remota activa de Claude Code si su proceso sigue vivo.
 * Si el proceso registrado ya terminó, limpia el estado de forma atómica y retorna null.
 *
 * FEAT-169 — Con varias sesiones, la de esa cuenta y ruta si se filtra, o la
 * más reciente.
 *
 * @param {Object} [options]
 * @param {(pid: number) => boolean} [options.isAliveFn] Función de verificación para tests
 * @param {string|null} [options.key]
 * @param {string|null} [options.account]
 * @param {string|null} [options.projectPath]
 * @returns {{ key: string, account: string, pid: number, projectPath: string, sessionName: string, spawnMode: string|null, logFile: string|null, startedAt: string }|null}
 */
export function getActiveClaudeSession({ isAliveFn = null, key = null, account = null, projectPath = null } = {}) {
  const vivas = getActiveClaudeSessions({ isAliveFn });
  if (key) return vivas.find((s) => s.key === key) || null;
  if (projectPath) {
    const destino = path.resolve(projectPath).toLowerCase();
    return vivas.filter((s) => path.resolve(s.projectPath).toLowerCase() === destino && (!account || s.account === account)).at(-1) || null;
  }
  if (account) return vivas.filter((s) => s.account === account).at(-1) || null;
  return vivas.at(-1) || null;
}

/**
 * Registra una sesión remota activa de Claude Code en state.json de forma atómica.
 *
 * @param {Object} params
 * @param {number} params.pid
 * @param {string} params.projectPath
 * @param {string} params.sessionName
 * @param {string} [params.account]
 * @param {string} [params.spawnMode]
 * @param {string|null} [params.logFile]
 * @returns {{ key: string, account: string, pid: number, projectPath: string, sessionName: string, spawnMode: string|null, logFile: string|null, startedAt: string }}
 */
export function setActiveClaudeSession({ pid, projectPath, sessionName, account = 'principal', spawnMode = null, logFile = null }) {
  const key = claudeSessionKey(account, projectPath);
  const session = {
    key,
    account: account || 'principal',
    pid,
    projectPath,
    sessionName,
    spawnMode,
    logFile,
    startedAt: new Date().toISOString()
  };

  mutateState((state) => {
    const mapa = sesionesDe(state);
    mapa[key] = session;
    state.claudeSessions = mapa;
    state.claudeSession = masReciente(mapa);
  });

  return publica(session);
}

/**
 * Elimina sesiones remotas de Claude Code de state.json de forma atómica.
 *
 * FEAT-169 — Sin `key`, todas. Con `key`, solo esa; y con `soloSiPid`, solo si
 * sigue registrada con ese PID (el `exit` de un hijo viejo no borra la sesión
 * que lo reemplazó).
 *
 * @param {string|null} [key]
 * @param {Object} [options]
 * @param {number|null} [options.soloSiPid]
 */
export function clearActiveClaudeSession(key = null, { soloSiPid = null } = {}) {
  mutateState((state) => {
    if (!key) {
      state.claudeSessions = {};
      delete state.claudeSession;
      return;
    }
    const mapa = sesionesDe(state);
    if (mapa[key] && (soloSiPid === null || mapa[key].pid === soloSiPid)) delete mapa[key];
    state.claudeSessions = mapa;
    state.claudeSession = masReciente(mapa);
  });
}
