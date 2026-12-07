/**
 * FEAT-237 D6a — El cierre del hilo viejo de un alma, como tarea `cierre-alma` al frente del carril `'alma'`: corre antes
 * que el turno que espera, no aparece en el registro de tareas, no le escribe al chat, no se encola dos veces y un
 * `/cancel` lo corta. El cierre mismo (`cierre.correr`) se prueba en `test/feat-237-s2.test.js`.
 */
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crearEntorno, FAKE_TOKEN, BOT_ID_PRUEBA } from './harness.js';

crearEntorno();
const queue = await import('../queue.js');
const registroTareas = await import('../tareas.js');
process.env.TELEGRAM_BOT_TOKEN = FAKE_TOKEN;
const botMod = await import('../bot.js');

const USUARIO_OK = '555000111';

function botDePrueba() {
  const bot = botMod.createBot({ token: FAKE_TOKEN, allowedUserIds: new Set([USUARIO_OK]) });
  const llamadas = [];
  bot.api.config.use(async (prev, method, payload) => {
    llamadas.push({ method, payload });
    if (method === 'sendMessage') return { ok: true, result: { message_id: llamadas.length, date: 0, chat: { id: 1 }, text: payload.text } };
    return { ok: true, result: true };
  });
  bot.botInfo = {
    id: Number(BOT_ID_PRUEBA), is_bot: true, first_name: 'test', username: 'test_bot',
    can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false,
    can_connect_to_business_account: false, has_main_web_app: false
  };
  return { bot, llamadas };
}

function comandoDe(text, updateId) {
  const cmd = text.split(/\s/)[0];
  return {
    update_id: updateId,
    message: {
      message_id: 1000 + updateId, date: Math.floor(Date.now() / 1000),
      chat: { id: Number(USUARIO_OK), type: 'private' }, from: { id: Number(USUARIO_OK), is_bot: false, first_name: 'Test' },
      text, entities: [{ type: 'bot_command', offset: 0, length: cmd.length }]
    }
  };
}

const esperar = async (cond, ms = 3000) => {
  const limite = Date.now() + ms;
  while (!cond() && Date.now() < limite) await new Promise((r) => setTimeout(r, 5));
};
const diferido = () => { let resolver; const promesa = new Promise((r) => { resolver = r; }); return { promesa, resolver }; };

// queue.js: el carril y el frente.
{
  queue.clearQueue();
  assert.strictEqual(queue.carrilDe({ kind: 'cierre-alma' }), 'alma', 'cierre-alma va al carril del alma');
  queue.enqueueTask({ kind: 'alma', clave: 'alya', prompt: 'turno 2' });
  queue.encolarAlFrente({ kind: 'cierre-alma', clave: 'alya', motor: 'antigravity', hilo: 'h' });
  assert.strictEqual(queue.dequeueTask('alma').kind, 'cierre-alma', 'encolarAlFrente lo pone primero');
  assert(queue.hayEnCola('alma', (t) => t.prompt === 'turno 2'), 'hayEnCola encuentra el turno');
  queue.clearQueue();
}
// R1 L4 — Un cierre adelante no es «otra charla».
{
  assert.match(botMod.avisoDeDespacho({ habiaTareaEnCurso: false, posEnCola: 2, mode: 'alma', cierresDelante: 1 }), /Pensando.*cierra un hilo anterior/, 'solo un cierre adelante');
  assert.match(botMod.avisoDeDespacho({ habiaTareaEnCurso: true, posEnCola: 2, mode: 'alma', cierresDelante: 1 }), /posición #2/, 'un cierre y una charla adelante: segunda entre las charlas');
  assert.match(botMod.avisoDeDespacho({ habiaTareaEnCurso: true, posEnCola: 1, mode: 'alma' }), /posición #2/, 'sin cierres, como antes');
  assert.strictEqual(botMod.avisoDeDespacho({ habiaTareaEnCurso: false, posEnCola: 1, mode: 'alma' }), '💬 Pensando...', 'sin nada adelante, como antes');
}
console.log('✔ cierre-alma: carrilDe y encolarAlFrente');

{
  const almasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cierre-alma-'));
  process.env.LAGRANGE_ALMAS_DIR = almasDir;
  const semilla = (await import('../../mcp-server/almas/semilla.js')).default;
  const hilos = (await import('../../mcp-server/almas/hilos.js')).default;
  semilla.sembrar('alya', { name: 'Alya', personality: 'Tsundere', language: 'es' });
  semilla.sembrar('nora', { name: 'Nora', personality: 'Calma', language: 'es' });
  const pendiente = (clave, hilo, viejo, motivo = 'pedido') => hilos.registrarTurno(clave, { conversationId: hilo, cierrePendiente: { hilo: viejo, motivo, claveHilo: 'antigravity', creado: new Date().toISOString() } });

  const { bot, llamadas } = botDePrueba();
  botMod.resetRuntimeState();
  const orden = [];
  let cierreRetenido = null;
  let turnoRetenido = null;
  let alCharlar = null;
  const cierres = [];
  botMod.usarEjecutoresDePrueba({
    charlar: async ({ clave, texto }) => {
      orden.push(`turno:${texto}`);
      if (turnoRetenido) await turnoRetenido.promesa;
      if (alCharlar) alCharlar();
      return { ok: true, clave, respuesta: 'Dale.', aplicadas: [], rechazadas: [] };
    },
    cerrarHilo: async (args) => {
      cierres.push(args);
      orden.push(`cierre:${args.hilo}`);
      if (cierreRetenido) await cierreRetenido.promesa;
      const cancelado = args.opciones.cancelado();
      if (!cancelado) hilos.terminarCierre(args.clave, { motor: args.motor, hilo: args.hilo });
      return { estado: cancelado ? 'reintento' : 'nota', aplicadas: [] };
    }
  });

  try {
    // 1. Un pendiente en disco (un reinicio, por ejemplo): el próximo turno lo encola antes que él.
    pendiente('alya', 'nuevo-1', 'viejo-1');
    cierreRetenido = diferido();
    const avisos = [];
    await botMod.dispatchCharla({ chat: { id: Number(USUARIO_OK) }, reply: async (t) => { avisos.push(t); return { message_id: 1 }; }, me: {} }, { clave: 'alya', voz: 'Alya', texto: 'primero' }).catch(() => null);
    assert.match(avisos[0] || '', /Pensando.*cierra un hilo anterior/, 'el aviso no dice «otra charla» por el cierre');
    await esperar(() => cierres.length === 1);
    assert.deepStrictEqual(orden, ['cierre:viejo-1'], 'el cierre corre antes que el turno');
    assert.strictEqual(cierres[0].clave, 'alya');
    assert.strictEqual(cierres[0].motor, 'antigravity', 'con el motor del hilo viejo');
    assert(botMod.carrilOcupado('alma'), 'ocupa el carril del alma');
    // Un turno que llega mientras el cierre corre no encola otro cierre.
    await botMod.dispatchCharla({ chat: { id: Number(USUARIO_OK) }, reply: async (t) => { avisos.push(t); return { message_id: 2 }; }, me: {} }, { clave: 'alya', voz: 'Alya', texto: 'segundo' }).catch(() => null);
    assert.match(avisos[1] || '', /otra charla en curso.*posición #2/, 'el segundo espera detrás de una charla: #2');
    const pendientes = queue.getQueueSnapshot('alma');
    assert.strictEqual(pendientes.filter((t) => t.kind === 'cierre-alma').length, 0, 'no hay otro cierre en la cola');
    assert.strictEqual(pendientes.length, 2, 'los dos turnos esperan');
    const estadoCarril = botMod.estadoDeCarriles().find((c) => c.carril === 'alma');
    assert.strictEqual(estadoCarril.enCurso.kind, 'cierre-alma', 'el carril muestra el cierre en curso');
    assert.strictEqual(estadoCarril.enCurso.tareaId, null, 'sin tarea del registro');
    cierreRetenido.resolver();
    cierreRetenido = null;
    await esperar(() => orden.length === 3 && !botMod.carrilOcupado('alma'));
    assert.deepStrictEqual(orden, ['cierre:viejo-1', 'turno:primero', 'turno:segundo'], 'después, los turnos en orden');
    assert.strictEqual(hilos.cierrePendienteDe('alya'), null, 'el pendiente se borró');
    assert(registroTareas.listar().every((t) => t.mode !== 'cierre' && !String(t.pedido || '').includes('viejo-1')), 'el cierre no aparece en el registro de tareas');
    assert.strictEqual(registroTareas.listar().length, 2, 'solo los dos turnos están en el registro');

    // 2. El turno que hace nacer el hilo deja el pendiente: el cierre va al frente, antes del turno 2 que ya esperaba.
    orden.length = 0;
    turnoRetenido = diferido();
    alCharlar = () => { alCharlar = null; pendiente('alya', 'nuevo-2', 'viejo-2', 'ventana'); };
    await botMod.dispatchCharla({ chat: { id: Number(USUARIO_OK) }, reply: async () => ({ message_id: 3 }), me: {} }, { clave: 'alya', voz: 'Alya', texto: 'nace' }).catch(() => null);
    await esperar(() => orden.length === 1);
    await botMod.dispatchCharla({ chat: { id: Number(USUARIO_OK) }, reply: async () => ({ message_id: 4 }), me: {} }, { clave: 'alya', voz: 'Alya', texto: 'espera' }).catch(() => null);
    turnoRetenido.resolver();
    turnoRetenido = null;
    await esperar(() => orden.length === 3 && !botMod.carrilOcupado('alma'));
    assert.deepStrictEqual(orden, ['turno:nace', 'cierre:viejo-2', 'turno:espera'], 'el cierre se adelanta al turno 2');

    // 3. Un /cancel corta el cierre; el pendiente queda para el próximo turno, no para el que sigue al cierre.
    orden.length = 0;
    pendiente('alya', 'nuevo-3', 'viejo-3');
    cierreRetenido = diferido();
    botMod.encolarCierresPendientes({ clave: 'alya' });
    // El turno arranca la cola del alma, con el cierre adelante.
    await botMod.dispatchCharla({ chat: { id: Number(USUARIO_OK) }, reply: async () => ({ message_id: 5 }), me: {} }, { clave: 'alya', voz: 'Alya', texto: 'tras-cancel' }).catch(() => null);
    await esperar(() => orden.length === 1);
    assert.deepStrictEqual(orden, ['cierre:viejo-3'], 'el cierre corre');
    llamadas.length = 0;
    const r = botMod.cancelarCarriles(['alma']);
    assert(r.abortados.includes('alma'), '/cancel aborta el cierre en curso');
    cierreRetenido.resolver();
    cierreRetenido = null;
    await esperar(() => !botMod.carrilOcupado('alma'));
    const c = hilos.cierrePendienteDe('alya');
    assert(c && c.hilo === 'viejo-3', 'el pendiente sobrevive al /cancel');
    assert.strictEqual(llamadas.filter((x) => x.method === 'sendMessage').length, 0, 'el cierre no le escribe al chat');
    // El espía no lo contó: lo hace `cierre.correr`. Acá se marca el intento a mano.
    hilos.terminarCierre('alya', { motor: 'antigravity', hilo: 'viejo-3', borrar: false });
    assert.strictEqual(botMod.encolarCierresPendientes({ clave: 'alya', soloNuevos: true }), 0, 'un cierre ya intentado no se encola al terminar un turno');
    assert.strictEqual(botMod.encolarCierresPendientes({ clave: 'alya' }), 1, 'sí antes del próximo turno');
    assert.strictEqual(botMod.encolarCierresPendientes({ clave: 'alya' }), 0, 'y una sola vez');
    queue.clearQueue();

    // 4. Al arrancar el daemon: los de todas las almas.
    pendiente('nora', 'n-nuevo', 'n-viejo');
    assert.strictEqual(botMod.encolarCierresPendientes(), 2, 'los pendientes de las dos almas');
    queue.clearQueue();
  } finally {
    botMod.resetRuntimeState();
    delete process.env.LAGRANGE_ALMAS_DIR;
    try { fs.rmSync(almasDir, { recursive: true, force: true }); } catch {}
  }
}
console.log('✔ cierre-alma: al frente del carril, sin registro ni chat, una sola vez, y el /cancel');
