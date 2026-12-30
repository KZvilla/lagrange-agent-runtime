/**
 * FEAT-275 — La mesa: las reglas del grupo donde el usuario les habla a sus almas y ellas se contestan entre sí. Este módulo
 * decide a quién se atiende y cuándo se frena; la cola, el envío y el motor son de `bot.js`.
 *
 * Lo que se midió contra Telegram (2026-12-25), con el modo privacidad prendido y «Bot to Bot» en los dos bots: a un bot le
 * llega de otro lo que le responde y lo que trae `/comando@bot`. Un `@usuario` suelto, no. Con «Restrict bot usage» no llega
 * nada de otro bot, así que en un grupo la única cerradura es esta.
 *
 * FEAT-282 — Con el modo privacidad apagado (medido el 2026-12-30) a cada bot le llega todo: lo que escribe el usuario sin
 * comando y lo que escriben los otros bots. Por eso el usuario puede hablarles por su nombre.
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

/** Lo que lee un alma si la llaman sin decirle nada. */
export const SIN_TEXTO = '(te llama para que opines)';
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

/** ¿Es el `/mesa` de otro bot? Sin modo privacidad les llega a todos. */
export const esMesaDeOtra = (texto, usuario) => { const m = /^\/mesa@(\w+)(?=\s|$)/i.exec(String(texto || '').trim()); return Boolean(m) && !mismo(m[1], usuario); };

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

// ------------------------------------------------------------------------------
// FEAT-282 — A quién le habla el usuario
// ------------------------------------------------------------------------------

/** Sin mayúsculas ni tildes. */
const plano = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const FIN_DE_NOMBRE = '(?![\\p{L}\\p{N}_]|-[\\p{L}\\p{N}])';
/** Lo que se dice antes de un nombre al llamar a alguien. «no» y «sí», solo con coma: «si Rem viene» no la llama. */
const SALUDOS = '(?:(?:hola+|holis|buenas(?: tardes| noches)?|buen(?:os)? dias?|hey|ey|che|oye|ok|dale|bueno|gracias|perdon|a ver|y vos)(?![\\p{L}\\p{N}])|(?:no|si)(?=\\s*,))[^\\p{L}\\p{N}@]*';

/** Cada forma de nombrarlas → los usuarios. Del nombre también vale la primera palabra, si no es de dos. */
function apodos(almas) {
  const de = new Map();
  const sumar = (apodo, usuario) => { if (apodo.length > 1) de.set(apodo, new Set([...(de.get(apodo) || []), usuario])); };
  for (const { usuario, nombres } of almas) for (const n of [`@${usuario}`, ...nombres]) sumar(plano(n).trim(), usuario);
  const primeras = new Map();
  for (const { usuario, nombres } of almas) {
    for (const n of nombres) {
      const primera = plano(n).trim().split(/[\s-]+/)[0];
      if (!de.has(primera)) primeras.set(primera, new Set([...(primeras.get(primera) || []), usuario]));
    }
  }
  for (const [apodo, quienes] of primeras) if (quienes.size === 1) sumar(apodo, [...quienes][0]);
  return de;
}

/** Los nombres con que empieza `texto`, uno o varios: «Rem», «Rem y Ram», «Rem, Ram:», «@Rem @Ram». */
function lista(texto, de) {
  const uno = new RegExp(`^(${[...de.keys()].sort((a, b) => b.length - a.length).map(escapar).join('|')})${FIN_DE_NOMBRE}`, 'u');
  const quienes = [];
  let resto = texto;
  let union = '';
  for (;;) {
    const m = uno.exec(resto);
    if (!m) break;
    const despues = resto.slice(m[0].length);
    // «Rem, Ram me contó algo» le habla a Rem: una coma sola une a dos solo si después del segundo hay una pausa.
    if (quienes.length && !/[ye&]/.test(union) && !m[1].startsWith('@') && !/^\s*(?:$|[,:;.!?¡¿…\n])|^\s+[ye]\s/.test(despues)) break;
    quienes.push(...de.get(m[1]));
    resto = despues;
    const u = /^(?:\s*,\s*(?:[ye]\s+)?|\s+[ye]\s+|\s*&\s*|\s+)/.exec(resto);
    if (!u) break;
    union = u[0];
    if (!uno.test(resto.slice(union.length))) break;
    resto = resto.slice(union.length);
  }
  return { quienes, resto };
}

/**
 * A quiénes les habla el usuario con un texto sin comando. `almas`: las de la mesa, `{ usuario, nombres }` (de una de otra PC no
 * se conoce el nombre). La primera regla que se cumple:
 *  1. las llama: su nombre al principio, después de un saludo, o al final después de una coma;
 *  2. le responde a una, o la nombra con `@usuario`;
 *  3. sigue con las mismas (`hablaCon`).
 * Nombrarla de paso no es hablarle: «Rem, preguntale a Ram» es para Rem.
 */
export function aQuienLeHabla(texto, { almas, respondido = null, hablaCon = [] }) {
  const de = apodos(almas);
  const dicho = plano(texto);
  const enOrden = (quienes) => almas.map((a) => a.usuario).filter((u) => quienes.includes(u));
  const alPrincipio = lista(dicho.replace(new RegExp(`^[^\\p{L}\\p{N}@]*(?:${SALUDOS})*`, 'u'), ''), de).quienes;
  if (alPrincipio.length) return enOrden(alPrincipio);
  for (let i = dicho.indexOf(','); i >= 0; i = dicho.indexOf(',', i + 1)) {
    const { quienes, resto } = lista(dicho.slice(i + 1).trimStart(), de);
    if (quienes.length && !/[\p{L}\p{N}@]/u.test(resto)) return enOrden(quienes);
  }
  const nombradas = almas.filter((a) => mismo(a.usuario, respondido) || new RegExp(`@${escapar(plano(a.usuario))}(?!\\w)`).test(dicho)).map((a) => a.usuario);
  return nombradas.length ? nombradas : enOrden(hablaCon);
}

/** A quiénes les habla un mensaje del usuario, con `/charla@…` o sin comando. `null`: es otro comando, no es para conversar. */
export function destinatarias(ctx, { almas, hablaCon = [] }) {
  const texto = String(ctx.message?.text || '').trim();
  const llamadas = (LLAMADOS.exec(texto)?.[0] || '').toLowerCase().split(/\s+/).filter(Boolean).map((c) => c.slice('/charla@'.length));
  if (llamadas.length) return almas.map((a) => a.usuario).filter((u) => llamadas.includes(u));
  if (!texto || texto.startsWith('/')) return null;
  return aQuienLeHabla(texto, { almas, respondido: respondidoDe(ctx)?.from?.username, hablaCon });
}

/**
 * Las líneas de lo que se rechaza en un grupo, sin llenar el registro: la primera de cada `clave`, y después una por hora con
 * cuántas se callaron. Al llegar a `tope` se olvida la más vieja: alguien nuevo siempre deja rastro.
 */
export function crearRegistroDeRechazos({ tope = 200, cadaMs = 3600 * 1000 } = {}) {
  const vistas = new Map();
  return (clave, linea, ahora = Date.now()) => {
    const v = vistas.get(clave);
    if (v && ahora - v.desde < cadaMs) { v.calladas += 1; return null; }
    vistas.delete(clave);
    vistas.set(clave, { desde: ahora, calladas: 0 });
    if (vistas.size > tope) vistas.delete(vistas.keys().next().value);
    return v?.calladas ? `${linea} (y ${v.calladas} iguales desde la última)` : linea;
  };
}

/**
 * Lo que otra alma le dice a este bot, o `null` si no le habla a él. Le habla con una respuesta a un mensaje suyo, con
 * `/charla@SuBot` o con su `@usuario`. Un nombre suelto no llama a nadie. Cualquier otro comando no es para conversar.
 */
export function loQueLeDicen(ctx) {
  const texto = String(ctx.message?.text || '').trim();
  const usuario = ctx.me?.username;
  if (!texto || !usuario) return null;
  const llamadas = (LLAMADOS.exec(texto)?.[0] || '').toLowerCase().split(/\s+/);
  if (llamadas.includes(`/charla@${usuario.toLowerCase()}`)) return sinLlamado(texto) || SIN_TEXTO;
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
