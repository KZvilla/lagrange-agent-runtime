/**
 * FEAT-274 — Los temas de un chat privado con el bot («Threaded Mode», en BotFather): cada uno lleva su conversación, sus
 * planes y su proyecto.
 *
 * Lo que se midió contra Telegram (2026-12-24) y de lo que depende este módulo:
 * - un mensaje o un botón de un tema trae `is_topic_message` y `message_thread_id`; una reacción, no;
 * - un mensaje común dentro de un tema llega como respuesta al aviso «tema creado»;
 * - con el tema borrado o el modo apagado, un envío con tema da `400 message thread not found`, y un borrador o
 *   «escribiendo…» contestan bien igual.
 */

const AVISOS_DE_SERVICIO = Object.freeze([
  'forum_topic_created', 'forum_topic_edited', 'forum_topic_closed', 'forum_topic_reopened',
  'general_forum_topic_hidden', 'general_forum_topic_unhidden'
]);

/** El tema de un pedido, o `null` si es del chat principal. `temaFijo`: el de un contexto que no lo trae (`conTema`). */
export function temaDe(ctx) {
  if (ctx?.temaFijo) return ctx.temaFijo;
  const m = ctx?.msg ?? ctx?.message;
  return m?.is_topic_message && Number.isInteger(m.message_thread_id) ? m.message_thread_id : null;
}

/** El mensaje al que se respondió de verdad. En un tema, Telegram pone de respuesta el aviso que lo creó: eso no cuenta. */
export function respondidoDe(ctx) {
  const r = ctx?.message?.reply_to_message;
  return r && !r.forum_topic_created ? r : null;
}

/** ¿Es el aviso de que se creó, se renombró o se cerró un tema? Nadie escribió nada. */
export const esAvisoDeTema = (mensaje) => Boolean(mensaje) && AVISOS_DE_SERVICIO.some((c) => mensaje[c]);

/** Lo que se le suma a un envío para que salga en el tema de `ref`; vacío en el chat principal y en la web. */
export const alTema = (ref) => (ref && typeof ref === 'object' && ref.tema ? { message_thread_id: ref.tema } : {});

const RESPUESTAS = Object.freeze(['reply', 'replyWithRichMessage', 'replyWithVoice', 'replyWithAudio']);

/** El mismo contexto, contestando en `tema`: para una reacción, que no dice de qué tema es el mensaje. */
export function conTema(ctx, tema) {
  if (!tema) return ctx;
  const enTema = Object.create(ctx, { temaFijo: { value: tema } });
  for (const metodo of RESPUESTAS) {
    if (typeof ctx[metodo] !== 'function') continue;
    enTema[metodo] = (contenido, extra = {}, ...resto) => ctx[metodo](contenido, { message_thread_id: tema, ...extra }, ...resto);
  }
  return enTema;
}

// ==============================================================================
// Un tema que ya no está
// ==============================================================================

export const TEMA_PERDIDO = '🧵 Era de un tema que ya no está, o se apagaron los temas: va por el chat principal.';
// Telegram los da por buenos aunque el tema no esté; y repetir una vista previa no sirve.
const SIN_REINTENTO = new Set(['sendMessageDraft', 'sendChatAction']);
const CON_PIE = new Set(['sendPhoto', 'sendDocument', 'sendAudio', 'sendVoice']);
const TOPE_TEXTO = 4096;
const TOPE_PIE = 1024;
const TOPE_ENRIQUECIDO = 32768;

/** Lo que Telegram cuenta de un texto: sin las etiquetas ni las entidades del HTML. */
const visibles = (texto, modo) => (modo === 'HTML' ? texto.replace(/<[^>]*>/g, '').replace(/&#?\w+;/g, '.') : texto).length;

/** El mismo envío con la línea que lo explica, al final: el principio de un mensaje dice de qué alma o imagen es. */
function conAviso(metodo, p) {
  const sumar = (campo, tope) => {
    const texto = p[campo] ? `${p[campo]}\n\n${TEMA_PERDIDO}` : TEMA_PERDIDO;
    return visibles(texto, p.parse_mode) <= tope ? { ...p, [campo]: texto } : p;
  };
  if (metodo === 'sendMessage') return sumar('text', TOPE_TEXTO);
  if (CON_PIE.has(metodo)) return sumar('caption', TOPE_PIE);
  if (metodo === 'sendRichMessage' && p.rich_message?.html) {
    const html = `${p.rich_message.html}\n<p>${TEMA_PERDIDO}</p>`;
    return html.length <= TOPE_ENRIQUECIDO ? { ...p, rich_message: { ...p.rich_message, html } } : p;
  }
  return p;
}

/**
 * Transformador de la API: si el tema ya no está, el mismo envío sale una vez más por el chat principal, sin la respuesta
 * citada (ese mensaje se fue con el tema). El resultado queda marcado con `fueraDelTema`, para que lo que se guarde de ese
 * mensaje quede en el chat principal. Va después de `autoRetry`, así envuelve sus reintentos.
 */
export async function respaldoDeTema(prev, metodo, payload, signal) {
  const r = await prev(metodo, payload, signal);
  if (r.ok || !payload?.message_thread_id || !/^send/.test(metodo) || SIN_REINTENTO.has(metodo)) return r;
  if (r.error_code !== 400 || !/message thread not found/i.test(String(r.description))) return r;
  const { message_thread_id: _tema, reply_parameters: _cita, ...resto } = payload;
  const otra = await prev(metodo, conAviso(metodo, resto), signal);
  if (otra.ok && otra.result && typeof otra.result === 'object') otra.result.fueraDelTema = true;
  return otra;
}

/** La referencia de lo que se guarda de un mensaje enviado: sin tema, si terminó saliendo por el chat principal. */
export function refDelEnvio(ref, enviado) {
  if (!enviado?.fueraDelTema || typeof ref !== 'object') return ref;
  const { tema: _tema, ...principal } = ref;
  return principal;
}
