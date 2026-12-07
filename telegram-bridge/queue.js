/**
 * Colas de tareas en memoria, una por carril (FEAT-026).
 *
 * Las tareas transportan el `Context` vivo de grammY, que NO es serializable:
 * al pasar por `JSON.stringify`/`JSON.parse` pierde todos sus métodos
 * (`ctx.reply`, `ctx.replyWithChatAction`, …) y además arrastra el
 * `TELEGRAM_BOT_TOKEN` dentro de `ctx.api`. Por eso las colas viven únicamente
 * en el proceso del bot y nunca tocan disco.
 *
 * Consecuencia asumida: las colas no sobreviven a un reinicio del bot. Es el
 * comportamiento correcto — un `Context` de una petición ya cerrada no se
 * puede reanimar en otro proceso.
 *
 * Dos carriles, cada uno con su propia FIFO:
 *   - `principal`: plan, run, resume, exec_plan y texto suelto. Comparten la
 *     conversación del chat, así que no pueden correr en paralelo entre sí.
 *   - `cast`: agentes persistidos. No tocan la sesión del chat, y un cast de
 *     30 s no tiene por qué esperar detrás de un /run de 8 minutos.
 * Arreglos separados, no uno filtrado: con `[run, cast]` y el carril principal
 * ocupado, un `shift()` sobre una sola cola dejaba el cast bloqueado detrás del
 * run (head-of-line blocking).
 *
 * La API sin carril conserva su significado de siempre —el total, todo— para
 * los llamadores que no distinguen.
 */

export const CARRILES = Object.freeze(['principal', 'cast', 'alma', 'programado']);

const colas = { principal: [], cast: [], alma: [], programado: [] };

/**
 * Carril al que va una tarea, por su clase: cast, charla con un alma, o trabajo.
 *
 * FEAT-060 — Lo que dispara el reloj va a un carril propio, aunque por dentro
 * sea una charla o un cast. Si compartiera el carril `alma`, un trabajo
 * programado de la madrugada podría estar ocupándolo justo cuando el usuario
 * llega a la mañana y escribe. Va primero que `kind` a propósito: la
 * procedencia manda sobre la clase.
 */
export function carrilDe(task) {
  // FEAT-237 D6a — El cierre del hilo viejo de un alma va a su carril: nada escribe la memoria en paralelo.
  if (task && task.kind === 'cierre-alma') return 'alma';
  if (task && task.programado) return 'programado';
  if (task && task.kind === 'cast') return 'cast';
  if (task && task.kind === 'alma') return 'alma';
  return 'principal';
}

function colaDe(carril) {
  const cola = colas[carril];
  if (!cola) throw new Error(`Carril desconocido: ${carril}`);
  return cola;
}

/**
 * Agrega una tarea al final de la cola de su carril.
 *
 * Guarda la MISMA referencia que recibe (solo le añade `enqueuedAt` y
 * `carril`), no una copia: el llamante necesita seguir mutándola después de
 * encolar — por ejemplo para anotar el `statusMessageId` en cuanto Telegram
 * devuelve el id del mensaje de progreso.
 *
 * @returns {number} posición de la tarea en la cola de su carril (1-indexada)
 */
export function enqueueTask(task) {
  task.enqueuedAt = new Date().toISOString();
  task.carril = carrilDe(task);
  const cola = colas[task.carril];
  cola.push(task);
  return cola.length;
}

/**
 * FEAT-237 D6a — Como `enqueueTask`, pero al frente de la cola de su carril: el cierre del hilo viejo de un alma corre
 * antes que el turno que ya esperaba. Devuelve 1.
 */
export function encolarAlFrente(task) {
  task.enqueuedAt = new Date().toISOString();
  task.carril = carrilDe(task);
  colas[task.carril].unshift(task);
  return 1;
}

/** FEAT-237 D6a — ¿Hay en la cola de ese carril alguna tarea que cumpla `pred`? */
export function hayEnCola(carril, pred) {
  return colaDe(carril).some((t) => pred(t));
}

/**
 * Extrae la siguiente tarea de un carril. Nunca mira el otro.
 * @returns {object|null} la misma referencia que se encoló, con sus métodos intactos
 */
export function dequeueTask(carril = 'principal') {
  const cola = colaDe(carril);
  return cola.length === 0 ? null : cola.shift();
}

/**
 * FEAT-054 — Saca de la cola una tarea puntual (por su id de registro) sin
 * tocar las demás. Devuelve la tarea o `null` si ya no estaba.
 */
export function quitarDeCola(carril, tareaId) {
  const cola = colaDe(carril);
  const i = cola.findIndex((t) => t.tareaId && t.tareaId === tareaId);
  return i < 0 ? null : cola.splice(i, 1)[0];
}

/** FEAT-213 — Las rutas de las fotos de los turnos que esperan. */
export function fotosEnCola() {
  return CARRILES.flatMap((c) => colaDe(c).map((t) => t.imagen && t.imagen.ruta).filter(Boolean));
}

/**
 * Tareas esperando: sin carril, la suma de los dos.
 */
export function getQueueLength(carril) {
  if (carril === undefined) return CARRILES.reduce((n, c) => n + colas[c].length, 0);
  return colaDe(carril).length;
}

/**
 * Vista serializable, sin handles vivos. Apta para `/status`, `/queue`, logs o
 * cualquier salida que pudiera acabar en disco. Sin carril, los dos en orden:
 * primero el principal, después los casts.
 */
export function getQueueSnapshot(carril) {
  const pedidos = carril === undefined ? CARRILES : [carril];
  return pedidos.flatMap((c) => colaDe(c).map(({ chatId, prompt, mode, conversationId, enqueuedAt, kind, agent, voz, tareaId }) => ({
    carril: c,
    chatId,
    mode,
    kind: kind || null,
    agent: agent || null,
    voz: voz || null,
    tareaId: tareaId || null,
    conversationId: conversationId || null,
    enqueuedAt,
    promptPreview: typeof prompt === 'string' ? prompt.slice(0, 80) : ''
  })));
}

/**
 * Descarta lo pendiente (sin carril, en los dos) y devuelve cuántas tareas se
 * descartaron.
 */
export function clearQueue(carril) {
  const pedidos = carril === undefined ? CARRILES : [carril];
  let descartadas = 0;
  for (const c of pedidos) {
    const cola = colaDe(c);
    descartadas += cola.length;
    cola.length = 0;
  }
  return descartadas;
}
