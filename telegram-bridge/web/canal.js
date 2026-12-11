/**
 * FEAT-052 — La salida de los chats que no son de Telegram: hoy, el de la
 * terminal (API v2).
 *
 * Tiene las tres llamadas de `bot.api` que usa la cola (`sendMessage`,
 * `editMessageText`, `sendChatAction`), pero no manda nada: la terminal lee los
 * turnos del registro de tareas y los eventos del almacén de v2. Así la cola no
 * distingue un chat de Telegram de uno que no lo es más allá de
 * `salidaPara(chatId)` en `bot.js`.
 *
 * Un chat de estos se reconoce por el prefijo `web:`. Los ids de Telegram son
 * numéricos, así que no pueden chocar.
 */

export const PREFIJO_CHAT_WEB = 'web:';
// FEAT-201 F0 S5 — El chat de la terminal (API v2): su propio modo charla y su origen 'terminal'.
export const CHAT_WEB_TERMINAL = `${PREFIJO_CHAT_WEB}terminal`;

export function esChatWeb(chatId) {
  return String(chatId).startsWith(PREFIJO_CHAT_WEB);
}

export function crearCanalWeb() {
  let ultimoId = 0;
  return {
    async sendMessage(chatId, text) {
      return { message_id: ++ultimoId, chat: { id: chatId }, text: String(text ?? '') };
    },
    async editMessageText() { return true; },
    async sendChatAction() { return true; }
  };
}

/**
 * Un `Context` mínimo para las funciones de `bot.js` que responden con
 * `ctx.reply` (`dispatchCharla`, `sendSafeChunk`…). Solo implementa lo que esos
 * caminos leen; cualquier otro acceso es un camino que la terminal todavía no
 * soporta.
 */
export function crearCtxWeb(canal, chatId = CHAT_WEB_TERMINAL) {
  if (!esChatWeb(chatId)) throw new Error(`chatId web inválido: ${chatId}`);
  return {
    chat: { id: chatId, type: 'private' },
    from: { id: chatId, is_bot: false, first_name: 'web' },
    reply: (text, extra = {}) => canal.sendMessage(chatId, text, extra)
  };
}
