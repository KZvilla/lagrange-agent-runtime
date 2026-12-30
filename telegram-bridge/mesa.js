/**
 * FEAT-275 — La mesa: las reglas del grupo donde el usuario les habla a sus almas y ellas se contestan entre sí. Este módulo
 * decide a quién se atiende y cuándo se frena; la cola, el envío y el motor son de `bot.js`.
 *
 * Lo que se midió contra Telegram (2026-12-25), con el modo privacidad prendido y «Bot to Bot» en los dos bots: a un bot le
 * llega de otro lo que le responde y lo que trae `/comando@bot`. Un `@usuario` suelto, no. Con «Restrict bot usage» no llega
 * nada de otro bot, así que en un grupo la única cerradura es esta.
 */

import { getMesa } from './state.js';
import { respondidoDe } from './temas.js';

/** Cuántas almas más entran en una mesa: con la propia, tres. */
export const TOPE_NOMBRADAS = 2;
/** Un mensaje de otro bot más viejo que esto no se contesta: al reiniciar no se sigue una charla atrasada. */
export const VEJEZ_MAXIMA_MS = 60 * 1000;
/** Entre una respuesta a otro bot y la siguiente. */
export const ESPERA_ENTRE_BOTS_MS = 5 * 1000;
/** Lo que un bot se acuerda del grupo, solo en la memoria del proceso. */
const TOPE_VISTOS = 12;

const vistos = new Map();
const ultimaABot = new Map();
let esperaEntreBots = ESPERA_ENTRE_BOTS_MS;
const claveDe = (ref) => `${ref.bot}:${ref.chat}`;

/** Suma un mensaje a lo que ese bot vio en el grupo. `id` evita anotar dos veces el mismo. */
export function anotarVisto(ref, mensaje) {
  const lista = vistos.get(claveDe(ref)) || [];
  if (mensaje.id && lista.some((m) => m.id === mensaje.id)) return;
  vistos.set(claveDe(ref), [...lista, mensaje].slice(-TOPE_VISTOS));
}
export const loVisto = (ref) => (vistos.get(claveDe(ref)) || []).slice();
/** Lo que recuerdan todos los bots de ese grupo: la mesa se abre y se levanta entera. */
export const olvidarVistoDelGrupo = (chat) => { for (const clave of [...vistos.keys()]) if (clave.endsWith(`:${chat}`)) vistos.delete(clave); };
/** Solo para los tests. */
export const reiniciarMesas = ({ esperaMs = ESPERA_ENTRE_BOTS_MS } = {}) => { vistos.clear(); ultimaABot.clear(); esperaEntreBots = esperaMs; };

/** Cuánto falta para poder contestarle otra vez a un bot, y la marca de que se le acaba de contestar. */
export const faltaParaOtroBot = (ref, ahora = Date.now()) => Math.max(0, (ultimaABot.get(claveDe(ref)) || 0) + esperaEntreBots - ahora);
export const contesteAUnBot = (ref, ahora = Date.now()) => ultimaABot.set(claveDe(ref), ahora);

/** Los `/charla@bot` con que empieza un mensaje. */
const LLAMADOS = /^(?:\/charla@\w+(?:\s+|$))+/i;

const mismo = (a, b) => Boolean(a && b) && String(a).toLowerCase() === String(b).toLowerCase();
const escapar = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `{ accion: 'si'|'no'|'estado', nombradas }` si el texto es el `/mesa` de este bot; si no, `null`. */
export function comandoMesa(texto, usuario) {
  const m = new RegExp(`^/mesa@${escapar(usuario)}(?=\\s|$)([\\s\\S]*)$`, 'i').exec(String(texto || '').trim());
  if (!m) return null;
  const resto = m[1].trim();
  const nombradas = [...new Set([...resto.matchAll(/@([A-Za-z0-9_]{5,32})/g)].map((x) => x[1].toLowerCase()))].filter((u) => !mismo(u, usuario));
  const accion = /^s[ií](?=\s|$)/i.test(resto) ? 'si' : /^no(?=\s|$)/i.test(resto) ? 'no' : 'estado';
  return { accion, nombradas };
}

/**
 * FEAT-282 — Con esto empieza todo aviso de la mesa: abierta, levantada, una falla. Los avisos nombran a las otras almas, y a
 * ellas les llegan como cualquier mensaje de otro bot: sin la marca, contestarían a un aviso.
 */
export const MARCA = '🪑';
export const esAviso = (texto) => String(texto || '').trimStart().startsWith(MARCA);
/** Lo que dice un alma, sin la marca adelante: no puede pasar por aviso. */
export const sinMarca = (texto) => String(texto || '').replace(new RegExp(`^(?:\\s*${MARCA})+\\s*`, 'u'), '');

/** El comando que abre la mesa de ese bot con las otras. */
export const comandoPara = (usuario, nombradas) => ['/mesa@' + usuario, 'si', ...nombradas.map((u) => `@${u}`)].join(' ');

/**
 * Las entidades `code` de esos comandos dentro de un texto: se copian con un toque, y Telegram no enlaza lo de adentro. Suelto
 * no sirve: al tocar un comando manda solo `/mesa@bot`, sin el resto. Las posiciones van en UTF-16, como las de JavaScript.
 */
export function entidadesDe(texto, comandos) {
  let desde = 0;
  return comandos.map((comando) => {
    const offset = texto.indexOf(comando, desde);
    if (offset < 0) return null;
    desde = offset + comando.length;
    return { type: 'code', offset, length: comando.length };
  }).filter(Boolean);
}

/** ¿Por qué no se pudo contar? `no-esta`: Telegram lo rechaza, ese bot no está en el grupo. `corte`: no contestó, o pide esperar. */
export const fallaAlContar = (err) => (err?.error_code >= 400 && err.error_code < 500 && err.error_code !== 429 ? 'no-esta' : 'corte');

/** Cuántos tienen que ser en el grupo: el usuario, este bot y las nombradas. */
export const cuantosSon = (nombradas) => 2 + nombradas.length;

/** Quién escribió un mensaje de esta mesa: `usuario`, `alma` (una nombrada) o `ajeno`. */
export function quienEscribe(mensaje, mesa, { permitidos }) {
  const de = mensaje?.from;
  // Un canal o un administrador anónimo escriben con `sender_chat`: no se sabe quién es.
  if (!de || mensaje.sender_chat) return 'ajeno';
  if (de.is_bot) return mesa.nombradas.some((u) => mismo(u, de.username)) ? 'alma' : 'ajeno';
  return permitidos.has(String(de.id)) ? 'usuario' : 'ajeno';
}

/**
 * El texto que le toca contestar a este bot, o `null` si no le hablan a él. Le hablan con una respuesta a un mensaje suyo, con
 * `/charla@SuBot` o con su `@usuario`. Para hablarles a varias van los comandos seguidos: `/charla@Una /charla@Otra hola`.
 * Cualquier otro comando no es para conversar.
 */
export function loQueLeDicen(ctx) {
  const texto = String(ctx.message?.text || '').trim();
  const usuario = ctx.me?.username;
  if (!texto || !usuario) return null;
  const llamadas = (LLAMADOS.exec(texto)?.[0] || '').toLowerCase().split(/\s+/);
  if (llamadas.includes(`/charla@${usuario.toLowerCase()}`)) return sinLlamado(texto) || '(te llama para que opines)';
  const respondido = respondidoDe(ctx);
  const aEl = respondido?.from?.id === ctx.me.id;
  // Un alma le contesta a este bot y además llama a otra: su mensaje empieza con el comando de la otra.
  if (texto.startsWith('/')) return aEl && LLAMADOS.test(texto) ? sinLlamado(texto) || null : null;
  return aEl || new RegExp(`@${escapar(usuario)}(?!\\w)`, 'i').test(texto) ? texto : null;
}

/** El texto sin el `/charla@otra` con que un bot llama a otro. */
export const sinLlamado = (texto) => String(texto || '').trim().replace(LLAMADOS, '').trim();

/**
 * Lo que se manda, con el llamado adelante si el alma nombró a otra: un `@usuario` suelto no les llega. A quien se le contesta
 * no hace falta llamarla, porque el mensaje sale como respuesta al suyo. Va una sola.
 */
export function conLlamado(respuesta, { nombradas, aQuien = null }) {
  const otra = [...String(respuesta).matchAll(/@([A-Za-z0-9_]{5,32})/g)].map((m) => m[1]).find((u) => nombradas.some((n) => mismo(n, u)) && !mismo(u, aQuien));
  if (!otra) return respuesta;
  // Si ya empieza nombrándola, no se repite.
  return `/charla@${otra} ${respuesta.replace(new RegExp(`^@${escapar(otra)}[\\s,:]*`, 'i'), '') || respuesta}`;
}

/** ¿El mensaje de otro bot es de hace demasiado? `date` viene en segundos. */
export const esViejo = (mensaje, ahora = Date.now()) => !Number.isFinite(mensaje?.date) || ahora - mensaje.date * 1000 > VEJEZ_MAXIMA_MS;

/**
 * ¿Siguen siendo los mismos en el grupo? `cambio`: la mesa se levanta. `no-se-sabe`: Telegram no contestó; no se manda nada,
 * pero un corte de red no la levanta.
 */
export async function quienesSon(api, ref) {
  if (!getMesa(ref)) return 'cerrada';
  let son;
  try { son = await api.getChatMemberCount(ref.chat); } catch { return 'no-se-sabe'; }
  // Recién ahora: mientras Telegram contestaba la pudieron levantar.
  const mesa = getMesa(ref);
  if (!mesa) return 'cerrada';
  return son === cuantosSon(mesa.nombradas) ? 'los-mismos' : 'cambio';
}
