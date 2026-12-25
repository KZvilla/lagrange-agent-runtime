/**
 * FEAT-274 — Un hilo por tema: cada tema del chat con su sesión, sus planes, su proyecto y su charla.
 *
 * El Telegram falso se comporta como se midió contra el de verdad: un mensaje dentro de un tema llega como respuesta al aviso
 * que lo creó, una reacción no dice el tema y un tema borrado da `message thread not found`. Las llamadas pasan por los
 * transformadores reales del bot.
 */
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { crearEntorno, FAKE_TOKEN, BOT_ID_PRUEBA, registrarTemporal } from './harness.js';

const { stateFile } = crearEntorno();
process.env.TELEGRAM_BOT_TOKEN = FAKE_TOKEN;
const raiz = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'lagrange-274-')));
registrarTemporal(raiz);
function repo(nombre) {
  const d = path.join(raiz, nombre);
  fs.mkdirSync(d);
  const git = (...a) => execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore', windowsHide: true });
  fs.writeFileSync(path.join(d, `${nombre}.js`), 'uno\n');
  git('init', '-q', '-b', 'principal'); git('add', '.'); git('commit', '-q', '-m', 'x');
  fs.writeFileSync(path.join(d, `${nombre}.js`), 'dos\n');
  return d;
}
const [BASE, ALFA, BETA] = ['base', 'alfa', 'beta'].map(repo);
process.env.WORKSPACE_DIR = BASE;

assert(/lagrange-home-/.test(os.homedir()), `el home del test es falso: ${os.homedir()}`);
// `test/run.js` da el mismo home falso a todas las suites: lo que se escribe acá vuelve a como estaba al salir.
const CLAUDE_JSON = path.join(os.homedir(), '.claude.json');
const previo = fs.existsSync(CLAUDE_JSON) ? fs.readFileSync(CLAUDE_JSON) : null;
process.once('exit', () => { if (previo) fs.writeFileSync(CLAUDE_JSON, previo); else fs.rmSync(CLAUDE_JSON, { force: true }); });
fs.writeFileSync(CLAUDE_JSON, JSON.stringify({ projects: Object.fromEntries([ALFA, BETA].map((r) => [r, { hasTrustDialogAccepted: true }])) }));

const state = await import('../state.js');
const queue = await import('../queue.js');
const proyectos = await import('../proyectos.js');
const temas = await import('../temas.js');
const botMod = await import('../bot.js');
const semilla = (await import('../../mcp-server/almas/semilla.js')).default;
semilla.sembrar('alya', { name: 'Alya', personality: 'Tsundere', language: 'es' });

const YO = 555000111;
const [A, B] = [2519, 2525];
const ref = (tema = null) => ({ bot: BOT_ID_PRUEBA, chat: YO, ...(tema ? { tema } : {}) });
const clave = (tema = null) => `${BOT_ID_PRUEBA}:${YO}${tema ? `#${tema}` : ''}`;
const idDe = (ruta) => proyectos.listarProyectos().find((p) => p.ruta.toLowerCase() === ruta.toLowerCase()).id;
const leer = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const escribir = (s) => fs.writeFileSync(stateFile, JSON.stringify(s));
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

// --------------------------------------------------------------------------- un Telegram con temas
const borrados = new Set();
let siguiente = 9000;
function telegram(opciones = {}) {
  const bot = botMod.createBot({ token: FAKE_TOKEN, allowedUserIds: new Set([String(YO)]), ...opciones });
  const llamadas = [];
  const base = async (method, payload) => {
    const rechazo = payload?.message_thread_id && borrados.has(payload.message_thread_id) && !['sendMessageDraft', 'sendChatAction'].includes(method);
    const l = { method, payload, rechazo: Boolean(rechazo) };
    llamadas.push(l);
    if (rechazo) return { ok: false, error_code: 400, description: 'Bad Request: message thread not found' };
    if (!/^send/.test(method) || method === 'sendChatAction' || method === 'sendMessageDraft') return { ok: true, result: true };
    l.id = ++siguiente;
    return { ok: true, result: { message_id: l.id, date: 1, chat: { id: YO, type: 'private' }, text: payload.text, ...(payload.message_thread_id ? { message_thread_id: payload.message_thread_id, is_topic_message: true } : {}) } };
  };
  // Los transformadores que instaló `createBot`, en su orden, sobre la base falsa.
  const cadena = bot.api.config.installedTransformers().reduce((prev, t) => (m, p, s) => t(prev, m, p, s), base);
  bot.api.config.use((_prev, m, p, s) => cadena(m, p, s));
  bot.botInfo = { id: Number(BOT_ID_PRUEBA), is_bot: true, first_name: 't', username: 'test_bot', can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business_account: false, has_main_web_app: false };
  return { bot, llamadas };
}
const yo = { id: YO, is_bot: false, first_name: 'T' };
const elBot = { id: Number(BOT_ID_PRUEBA), is_bot: true, first_name: 'b' };
const privado = { id: YO, type: 'private' };
const enTema = (tema) => (tema ? { message_thread_id: tema, is_topic_message: true } : {});
let n = 27400;
/** Un mensaje como llega: en un tema, sin responder a nada, trae de respuesta el aviso que lo creó. */
const mensaje = (text, tema = null, { responde = null } = {}) => ({
  update_id: ++n,
  message: {
    message_id: n, date: 1, chat: privado, from: yo, text, ...enTema(tema),
    ...(text.startsWith('/') ? { entities: [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }] } : {}),
    ...(responde ? { reply_to_message: { date: 1, chat: privado, from: elBot, ...enTema(tema), ...responde } }
      : tema ? { reply_to_message: { message_id: tema, date: 1, chat: privado, from: yo, ...enTema(tema), forum_topic_created: { name: 'x', icon_color: 1 } } } : {})
  }
});
const boton = (data, tema = null, { fecha = 1 } = {}) => ({ update_id: ++n, callback_query: { id: String(n), from: yo, chat_instance: 'c', data, message: { message_id: n, date: fecha, chat: privado, from: elBot, text: 'x', ...enTema(tema) } } });
const reaccion = (message_id) => ({ update_id: ++n, message_reaction: { chat: privado, message_id, user: yo, date: 1, old_reaction: [], new_reaction: [{ type: 'emoji', emoji: '❤' }] } });
const quieto = async () => {
  const limite = Date.now() + 10000;
  await dormir(10);
  while (['principal', 'alma'].some((c) => botMod.carrilOcupado(c) || queue.getQueueLength(c))) {
    if (Date.now() > limite) throw new Error('la tarea no terminó');
    await dormir(5);
  }
};
const envios = (ll) => ll.filter((l) => /^send/.test(l.method) && !l.rechazo);
const textoDe = (l) => l.payload.text ?? l.payload.caption ?? l.payload.rich_message?.html ?? '';
let tg = telegram();
let reloj = 0;
async function turno(update, con = tg) {
  const desde = con.llamadas.length;
  await con.bot.handleUpdate(update);
  await quieto();
  const nuevas = con.llamadas.slice(desde);
  return { nuevas, envios: envios(nuevas), todo: envios(nuevas).map(textoDe).join('\n~\n'), avisos: nuevas.filter((l) => l.method === 'answerCallbackQuery').map((l) => l.payload.text) };
}
/** Todo lo que salió va a ese tema (o, sin tema, ningún payload lo nombra). */
const todoEn = (r, tema, que) => {
  assert(r.envios.length, `${que}: algo salió`);
  for (const l of r.envios) assert.strictEqual(l.payload.message_thread_id, tema ?? undefined, `${que}: ${l.method} «${textoDe(l).slice(0, 40)}»`);
  if (!tema) assert(r.nuevas.every((l) => !('message_thread_id' in (l.payload || {}))), `${que}: sin tema, el pedido es el de siempre`);
};

let corridas = [];
let respuestaDe = null;
let sesion = 0;
const charlas = [];
const usar = (mas = {}) => botMod.usarEjecutoresDePrueba({
  runAgyTask: async (o) => {
    corridas.push(o);
    const propia = respuestaDe ? await respuestaDe(o) : null;
    return propia || { success: true, conversationId: o.conversationId || `s-${++sesion}`, responseText: `resultado ${o.prompt.slice(0, 20)}`, data: {}, durationSeconds: 1 };
  },
  charlar: async (o) => { charlas.push(o); return { ok: true, clave: 'alya', respuesta: 'Hmph.', aplicadas: [], rechazadas: [] }; },
  ...mas
});
const limpio = () => { botMod.resetRuntimeState(); usar(); corridas = []; charlas.length = 0; respuestaDe = null; borrados.clear(); fs.rmSync(stateFile, { force: true }); tg = telegram({ ahora: () => (reloj += 60_000) }); };

// ---------------------------------------------------------------------------
// 1. Las piezas
// ---------------------------------------------------------------------------
{
  assert.strictEqual(state.claveDeChat(ref()), `${BOT_ID_PRUEBA}:${YO}`, 'sin tema, la clave de siempre');
  assert.strictEqual(state.claveDeChat({ ...ref(), tema: null }), clave(), 'un tema nulo es no tener tema');
  assert.strictEqual(state.claveDeChat(ref(A)), clave(A));
  for (const tema of [0, -1, '', 'x', '1:2', 1.5]) assert.throws(() => state.claveDeChat({ ...ref(), tema }), TypeError, `tema inválido ${tema}`);

  assert.strictEqual(temas.temaDe({ msg: { is_topic_message: true, message_thread_id: 7 } }), 7);
  assert.strictEqual(temas.temaDe({ msg: { message_thread_id: 7 } }), null, 'un hilo de respuestas no es un tema');
  assert.strictEqual(temas.temaDe({}), null, 'una reacción no dice el tema');
  assert.strictEqual(temas.respondidoDe({ message: { reply_to_message: { message_id: 1, forum_topic_created: {} } } }), null);
  assert.strictEqual(temas.respondidoDe({ message: { reply_to_message: { message_id: 2 } } }).message_id, 2);
  assert.deepStrictEqual([botMod.refDe(botMod.ctxSintetico(ref(A))), botMod.refDe(botMod.ctxSintetico(ref()))], [ref(A), ref()], 'un contexto armado a mano conserva el tema');
}
console.log('✔ Test 274a: la clave, el tema de un pedido y a qué se respondió');

// ---------------------------------------------------------------------------
// 2. Dos temas y el chat principal, cada uno con lo suyo
// ---------------------------------------------------------------------------
{
  limpio();
  // Un tema hereda el proyecto del chat principal hasta que elige uno.
  await turno(boton(`proy:${idDe(ALFA)}`));
  let r = await turno(mensaje('/proyecto', A));
  assert(r.todo.includes('alfa') && r.todo.includes('Proyecto de este tema'), `hereda: ${r.todo}`);
  todoEn(r, A, '/proyecto');
  r = await turno(boton(`proy:${idDe(BETA)}`, B));
  todoEn(r, B, 'elegir proyecto');
  assert.strictEqual(state.getProyecto(ref()), idDe(ALFA), 'el principal no cambió');
  // Elegir el de por defecto también es elegir.
  await turno(boton(`proy:${proyectos.ID_FIJO}`, A));
  assert.strictEqual(state.getProyecto(ref(A)), null, 'el tema se queda con el de por defecto');
  assert.strictEqual(state.getProyecto(ref()), idDe(ALFA));

  // `/plan` en cada uno: su carpeta, su sesión, su tema.
  const planes = {};
  for (const [t, ruta] of [[null, ALFA], [A, BASE], [B, BETA]]) {
    r = await turno(mensaje('/plan algo', t));
    todoEn(r, t, '/plan');
    assert.strictEqual(corridas.at(-1).cwd.toLowerCase(), ruta.toLowerCase(), `el plan de ${t} corre en lo suyo`);
    assert(r.nuevas.filter((l) => l.method === 'sendChatAction').every((l) => l.payload.message_thread_id === (t ?? undefined)), '«escribiendo…» también');
    planes[t] = state.getConversationId(ref(t));
    assert.strictEqual(state.getPlan(planes[t]).chat, clave(t));
  }
  assert.strictEqual(new Set(Object.values(planes)).size, 3, 'tres sesiones');
  assert.deepStrictEqual(botMod.chatsTelegram().chats.map((c) => c.conversationId).sort(), Object.values(planes).sort(), 'la terminal ve una fila por tema');

  // El texto suelto sigue el plan de su tema, aunque llegue como respuesta al aviso «tema creado».
  await turno(mensaje('y además esto', A));
  assert.strictEqual(corridas.at(-1).conversationId, planes[A], 'sigue el de su tema');
  await turno(mensaje('esto en el general'));
  assert.strictEqual(corridas.at(-1).conversationId, planes[null]);
  // Responder a un plan de su tema lo ajusta.
  await turno(mensaje('/plan otro', A));
  await turno(mensaje('cambiá el primero', A, { responde: { message_id: 1, text: 'plan', reply_markup: { inline_keyboard: [[{ text: 'x', callback_data: `exec_plan:${planes[A]}` }]] } } }));
  assert.strictEqual(corridas.at(-1).conversationId, planes[A], 'ajusta el respondido');

  // Un botón de otro tema no ejecuta ni descarta.
  let antes = corridas.length;
  r = await turno(boton(`exec_plan:${planes[A]}`, B));
  assert.strictEqual(corridas.length, antes, 'el plan de A no corre desde B');
  await turno(boton(`exec_plan:${planes[A]}`));
  assert.strictEqual(corridas.length, antes, 'ni desde el principal');
  await turno(boton(`drop_plan:${planes[A]}`, B));
  assert(state.getPlan(planes[A]), 'ni se descarta');

  // Uno que no dice de qué tema es, tampoco; y lo dice.
  for (const data of [`exec_plan:${planes[null]}`, `drop_plan:${planes[A]}`, `proy:${idDe(BETA)}`, 'cancel_plan']) {
    r = await turno(boton(data, null, { fecha: 0 }));
    assert(r.avisos[0]?.includes('No sé de qué tema es') && r.avisos[0].length <= 200, `${data}: ${r.avisos}`);
    assert.strictEqual(r.envios.length, 0, 'y nada más');
  }
  assert.strictEqual(corridas.length, antes);
  assert(state.getPlan(planes[null]) && state.getPlan(planes[A]) && state.getProyecto(ref()) === idDe(ALFA), 'todo sigue igual');

  // El suyo sí corre, en su proyecto y contestando ahí.
  r = await turno(boton(`exec_plan:${planes[B]}`, B));
  assert.strictEqual(corridas.length, antes + 1);
  assert.strictEqual(corridas.at(-1).cwd.toLowerCase(), BETA.toLowerCase());
  todoEn(r, B, 'ejecutar');
  // Y se descarta solo lo suyo.
  r = await turno(boton(`drop_plan:${planes[A]}`, A));
  todoEn(r, A, 'descartar');
  assert(!state.getPlan(planes[A]) && state.getPlan(planes[null]), 'el del principal queda');

  // /diff, /run, /status y /reset, cada uno en lo suyo.
  r = await turno(mensaje('/diff', B));
  assert(r.todo.includes('beta.js') && !r.todo.includes('alfa.js'));
  todoEn(r, B, '/diff');
  const delPrincipal = state.getConversationId(ref());
  r = await turno(mensaje('/run algo', B));
  todoEn(r, B, '/run');
  assert.strictEqual(state.getConversationId(ref()), delPrincipal, 'el /run de B no cambia la sesión del principal');
  r = await turno(mensaje('/status', B));
  assert(r.todo.includes(state.getConversationId(ref(B))) && r.todo.includes('beta'));
  await turno(mensaje('/reset', B));
  assert.strictEqual(state.getConversationId(ref(B)), null);
  assert.strictEqual(state.getProyecto(ref(B)), idDe(BETA), 'el proyecto queda');
  assert.strictEqual(state.getConversationId(ref()), delPrincipal, 'y el principal no se enteró');
}
console.log('✔ Test 274b: sesión, planes, botones, proyecto, /diff, /status y /reset por tema');

// ---------------------------------------------------------------------------
// 3. Errores, tareas en cola y avisos de servicio
// ---------------------------------------------------------------------------
{
  limpio();
  respuestaDe = async () => ({ success: false, error: 'no anduvo' });
  let r = await turno(mensaje('/run algo', A));
  assert(r.todo.includes('no anduvo'));
  todoEn(r, A, 'el error');
  respuestaDe = async () => { throw new Error('se rompió'); };
  r = await turno(mensaje('/run algo', A));
  assert(r.todo.includes('inesperado'));
  todoEn(r, A, 'el error inesperado');

  // La cola es una sola, y el aviso dice que lo otro está en otro lado.
  let soltar;
  const traba = new Promise((ok) => { soltar = ok; });
  respuestaDe = async (o) => { if (o.prompt.includes('larga')) await traba; return null; };
  const desde = tg.llamadas.length;
  await tg.bot.handleUpdate(mensaje('/run larga', A));
  await dormir(20);
  await tg.bot.handleUpdate(mensaje('/run corta', B));
  await tg.bot.handleUpdate(mensaje('/run del general'));
  await tg.bot.handleUpdate(mensaje('/run otra de A', A));
  const colas = envios(tg.llamadas.slice(desde)).filter((l) => textoDe(l).includes('en curso'));
  assert.deepStrictEqual(colas.map((l) => [l.payload.message_thread_id ?? null, /, (.+)\. La tuya/.exec(textoDe(l))?.[1] ?? null]),
    [[B, 'fuera de este tema'], [null, 'en otro tema'], [A, null]], 'cada aviso, en su tema y diciendo dónde está lo otro');
  soltar();
  await quieto();
  const finales = envios(tg.llamadas.slice(desde)).filter((l) => textoDe(l).includes('resultado'));
  assert.deepStrictEqual(finales.map((l) => l.payload.message_thread_id ?? null), [A, B, null, A], 'cada resultado vuelve a donde se pidió');

  // Crear o renombrar un tema no contesta nada, tampoco en el bot de un alma.
  const deAlya = telegram({ vinculo: { tipo: 'alma', ref: 'alya' }, nombre: 'alya' });
  for (const con of [tg, deAlya]) {
    for (const aviso of ['forum_topic_created', 'forum_topic_edited', 'forum_topic_closed']) {
      const u = mensaje('x', B);
      delete u.message.text;
      delete u.message.reply_to_message;
      u.message[aviso] = { name: 'nuevo' };
      assert.strictEqual((await turno(u, con)).nuevas.length, 0, `${aviso} se ignora`);
    }
  }
}
console.log('✔ Test 274c: errores y cola en su tema; los avisos de servicio se ignoran');

// ---------------------------------------------------------------------------
// 4. Un alma en un tema
// ---------------------------------------------------------------------------
{
  limpio();
  let r = await turno(mensaje('/charla alya hola', A));
  todoEn(r, A, 'la charla');
  assert(r.nuevas.some((l) => l.method === 'sendMessageDraft') && r.nuevas.filter((l) => l.method === 'sendMessageDraft').every((l) => l.payload.message_thread_id === A), 'el borrador, en el tema');
  // Lo medido: el segundo mensaje llega como respuesta al aviso «tema creado». No corta la charla.
  r = await turno(mensaje('y otra cosa', A));
  assert.strictEqual(charlas.length, 2, 'el segundo mensaje sigue la charla');
  assert.strictEqual(corridas.length, 0, 'y no abre un plan');
  const dicho = r.envios.find((l) => textoDe(l).includes('Hmph'));
  // El principal no está charlando.
  await turno(mensaje('una tarea'));
  assert.deepStrictEqual([charlas.length, corridas.length], [2, 1], 'fuera del tema, trabajo');

  // Una reacción no dice el tema: lo sabe lo guardado del mensaje. Todo el turno, y lo que se vuelve a guardar, van ahí.
  assert.strictEqual(leer().reaccionables[`${clave()}:${dicho.id}`].tema, A, 'se guarda por chat y número, con el tema');
  r = await turno(reaccion(dicho.id));
  assert.strictEqual(charlas.length, 3);
  todoEn(r, A, 'la reacción');
  const eco = r.envios.find((l) => textoDe(l).includes('Hmph'));
  assert.strictEqual(leer().reaccionables[`${clave()}:${eco.id}`].tema, A, 'la respuesta queda con su tema');
  assert.strictEqual(state.getModoCharla(ref()), null, 'la reacción no abre la charla en el principal');
  // Responder a un mensaje suyo, en el tema.
  await turno(mensaje('/reset', A));
  r = await turno(mensaje('sigo', A, { responde: { message_id: eco.id, text: 'x' } }));
  assert.strictEqual(charlas.length, 4, 'responderle sigue la charla');
  todoEn(r, A, 'responderle');

  // Una nota de voz reaccionada se contesta también con voz, en el tema.
  const wav = path.join(raiz, 'v.wav');
  usar({ sintetizar: async () => { fs.writeFileSync(wav, 'RIFF'); return { ok: true, wavPath: wav }; } });
  state.registrarReaccionable(777, { alma: 'alya', modalidad: 'voz', extracto: 'x' }, ref(B));
  r = await turno(reaccion(777));
  await dormir(60);
  const voz = tg.llamadas.filter((l) => l.method === 'sendVoice');
  assert.deepStrictEqual(voz.map((l) => l.payload.message_thread_id), [B], 'la voz, en el tema del mensaje');
  assert.strictEqual(leer().reaccionables[`${clave()}:${voz[0].id}`].tema, B);
  // Sin tema, todo como siempre.
  state.registrarReaccionable(778, { alma: 'alya', extracto: 'x' }, ref());
  r = await turno(reaccion(778));
  todoEn(r, null, 'una reacción en el principal');
  assert(!('tema' in leer().reaccionables[`${clave()}:778`]), 'y lo guardado, igual que antes');

  // `/otra` sin responder a nada: el aviso «tema creado» no es una imagen.
  r = await turno(mensaje('/otra', A));
  assert(r.todo.includes('Respondé con /otra'), r.todo);
  todoEn(r, A, '/otra');

  // Una imagen, con su error y su documento de respaldo.
  const salio = [];
  const api = { sendPhoto: async (...a) => { salio.push(a); throw new Error('no'); }, sendDocument: async (...a) => { salio.push(a); throw new Error('no'); }, sendMessage: async (...a) => { salio.push(a); return {}; } };
  await botMod.crearEnvioImagen(ref(A), YO, { api })({ ok: true, n: 1, ruta: wav });
  await botMod.crearEnvioImagen(ref(A), YO, { api })({ ok: false, n: 1, mensaje: 'x' });
  assert.deepStrictEqual(salio.map((a) => a[2]?.message_thread_id), [A, A, A, A], 'foto, documento y los dos avisos');
}
console.log('✔ Test 274d: charla, reacciones, voz e imágenes de un alma en su tema');

// ---------------------------------------------------------------------------
// 5. El tema ya no está
// ---------------------------------------------------------------------------
{
  limpio();
  // Se borra en medio de la tarea: el plan sale una vez por el principal, lo dice, y sus botones andan ahí.
  respuestaDe = async (o) => { borrados.add(A); return { success: true, conversationId: 'plan-huerfano', responseText: '# Título\n\nplan largo', data: {}, durationSeconds: 1, o }; };
  let r = await turno(mensaje('/plan algo', A));
  const plan = r.envios.filter((l) => textoDe(l).includes('plan largo'));
  assert.strictEqual(plan.length, 1, 'un solo mensaje con el plan');
  assert.strictEqual(plan[0].payload.message_thread_id, undefined);
  assert(textoDe(plan[0]).includes(temas.TEMA_PERDIDO) && plan[0].payload.reply_markup, 'con la línea y los botones');
  assert.strictEqual(plan[0].method, 'sendRichMessage', 'sigue siendo enriquecido');
  assert.strictEqual(r.nuevas.filter((l) => l.rechazo && textoDe(l).includes('plan largo')).length, 1, 'un intento en el tema y no más');
  assert.strictEqual(state.getPlan('plan-huerfano').chat, clave(), 'el plan pasa al principal');
  respuestaDe = null;
  const antes = corridas.length;
  await turno(boton('exec_plan:plan-huerfano'));
  assert.strictEqual(corridas.length, antes + 1, 'y se puede ejecutar desde ahí');

  // Una charla: también sin la respuesta citada, y lo que se guarda queda sin tema.
  state.registrarReaccionable(900, { alma: 'alya', extracto: 'x' }, ref(A));
  r = await turno(reaccion(900));
  const cita = r.envios.filter((l) => textoDe(l).includes('Hmph'));
  assert.strictEqual(cita.length, 1);
  assert(!('reply_parameters' in cita[0].payload) && textoDe(cita[0]).startsWith('💬'), `sin cita, y el principio dice de quién es: ${textoDe(cita[0])}`);
  assert(!('tema' in leer().reaccionables[`${clave()}:${cita[0].id}`]), 'reaccionarle ya no busca el tema');
  // Un mensaje rezagado de un tema se contesta igual.
  r = await turno(mensaje('/queue', A));
  assert.strictEqual(r.envios.length, 1);
  assert(r.todo.includes(temas.TEMA_PERDIDO));

  // El transformador solo: qué toca y qué no.
  const perdido = { ok: false, error_code: 400, description: 'Bad Request: message thread not found' };
  const probar = async (metodo, payload, primera = perdido, segunda = { ok: true, result: { message_id: 1 } }) => {
    const pedidos = [];
    const res = await temas.respaldoDeTema(async (_m, p) => { pedidos.push(p); return pedidos.length === 1 ? primera : segunda; }, metodo, payload);
    return { pedidos, res };
  };
  for (const m of ['sendChatAction', 'sendMessageDraft', 'editMessageText']) assert.strictEqual((await probar(m, { chat_id: 1, message_thread_id: 2 })).pedidos.length, 1, `${m} no se repite`);
  assert.strictEqual((await probar('sendMessage', { chat_id: 1, text: 'x' })).pedidos.length, 1, 'sin tema, nada que hacer');
  assert.strictEqual((await probar('sendMessage', { chat_id: 1, text: 'x', message_thread_id: 2 }, { ok: false, error_code: 400, description: "Bad Request: can't parse entities" })).pedidos.length, 1, 'otro error es de otro');
  assert.strictEqual((await probar('sendMessage', { chat_id: 1, text: 'x', message_thread_id: 2 }, perdido, { ...perdido })).pedidos.length, 2, 'un reintento y no más');
  let p = await probar('sendVoice', { chat_id: 1, voice: 'v', message_thread_id: 2, reply_parameters: { message_id: 3 } });
  assert.deepStrictEqual(p.pedidos[1], { chat_id: 1, voice: 'v', caption: temas.TEMA_PERDIDO });
  assert.strictEqual(p.res.result.fueraDelTema, true);
  p = await probar('sendPhoto', { chat_id: 1, photo: 'f', caption: '🖼️ #3 · retoque', message_thread_id: 2 });
  assert(p.pedidos[1].caption.startsWith('🖼️ #3 · retoque\n'), 'el pie se sigue reconociendo');
  // Lo que no entra con la línea sale sin ella, en vez de perderse.
  p = await probar('sendMessage', { chat_id: 1, text: 'x'.repeat(4090), message_thread_id: 2 });
  assert.strictEqual(p.pedidos[1].text.length, 4090);
  p = await probar('sendMessage', { chat_id: 1, text: `<b>${'&lt;'.repeat(1500)}</b>`, parse_mode: 'HTML', message_thread_id: 2 });
  assert(p.pedidos[1].text.endsWith(temas.TEMA_PERDIDO), 'del HTML cuenta lo que se ve');
  const perdida = { message: { reply_to_message: { message_id: 4, from: { id: 1 }, photo: [{}], caption: `🖼️ #3 · retoque\n\n${temas.TEMA_PERDIDO}` } }, chat: { id: YO }, me: { id: 1 } };
  assert.deepStrictEqual(botMod.imagenRespondida(perdida, { leerConfig: () => ({ responder_usa_imagen: true }) }), { perdida: true }, 'la imagen reenviada se reconoce por su pie');
}
console.log('✔ Test 274e: con el tema borrado, un solo mensaje por el chat principal');

// ---------------------------------------------------------------------------
// 6. Topes, purga y lo guardado de antes
// ---------------------------------------------------------------------------
{
  limpio();
  const hace = (dias, ms = 0) => new Date(Date.now() - dias * 24 * 3600 * 1000 + ms).toISOString();
  // Lo de hoy se lee igual, y lo que no dice de qué chat es cuenta con el principal.
  escribir({ chats: { [clave()]: { lastConversationId: 'viejo', proyecto: 'p1' } }, planes: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`v${i}`, { texto: 'x', chat: i % 2 ? clave() : null, ts: hace(1, i) }])) });
  assert.strictEqual(state.getConversationId(ref()), 'viejo');
  assert.strictEqual(state.getProyecto(ref(A)), 'p1');
  state.registrarPlan('nuevo', { texto: 'x', chat: clave() });
  assert(!('v0' in leer().planes) && Object.keys(leer().planes).length === 10, 'diez en el principal, contando los sin chat');
  for (let i = 0; i < 11; i++) state.registrarPlan(`a${i}`, { texto: 'x', chat: clave(A) });
  let ids = Object.keys(leer().planes);
  assert.strictEqual(ids.filter((k) => k.startsWith('a')).length, 10, 'diez por tema');
  assert.strictEqual(ids.length, 20, 'los del principal siguen');
  for (let i = 0; i < 3; i++) state.registrarPlan(`b${i}`, { texto: 'x', chat: clave(B) });
  ids = Object.keys(leer().planes);
  assert(ids.length === 20 && ['b0', 'b1', 'b2'].every((k) => ids.includes(k)), 'veinte en total: se van los más viejos');
  state.registrarTrabajo('r1', { texto: 'x', chat: clave(B) });
  assert.strictEqual(Object.keys(leer().planes).length, 21, 'las tareas tienen su propio tope');

  // Con los topes llenos, escribir el estado sigue siendo cosa de milisegundos.
  for (let i = 0; i < 20; i++) for (const tipo of ['plan', 'run']) state.registrarTrabajo(`${tipo}${i}`, { tipo, texto: 'é'.repeat(32 * 1024), pedido: 'y'.repeat(8 * 1024), chat: clave(i % 2 ? A : B) });
  const peso = fs.statSync(stateFile).size;
  const t0 = performance.now();
  for (let i = 0; i < 10; i++) state.setModoCharla(ref(A), 'alya');
  const ms = (performance.now() - t0) / 10;
  console.log(`  state.json lleno: ${Math.round(peso / 1024)} KB, ${ms.toFixed(1)} ms por escritura`);
  assert(ms < 500, `una escritura tarda ${ms} ms`);

  // La purga: un tema sin uso por 90 días. Ni el principal ni la terminal.
  escribir({ chats: {
    [clave()]: { lastConversationId: 'p', updatedAt: hace(400) }, 'web:terminal': { updatedAt: hace(400) }, 'web:x#1': { updatedAt: hace(400) },
    [clave(A)]: { updatedAt: hace(91) }, [clave(B)]: { updatedAt: hace(400), visto: hace(89) }
  } });
  state.setModoCharla(ref(), 'alya');
  assert.deepStrictEqual(Object.keys(leer().chats).sort(), [clave(), clave(B), 'web:terminal', 'web:x#1'].sort(), 'se va solo el tema viejo');

  // El uso se anota una vez por día.
  assert.strictEqual(state.anotarUsoDeTema(ref()), false, 'el principal no se anota');
  assert.strictEqual(state.anotarUsoDeTema(ref(B)), true);
  assert.strictEqual(state.anotarUsoDeTema(ref(B)), false, 'el mismo día, ni una escritura más');
  assert.strictEqual(state.hayTemas(ref()), true);
  assert.strictEqual(state.hayTemas({ bot: BOT_ID_PRUEBA, chat: 555 }), false, 'los de otro chat no cuentan');
  limpio();
  await turno(mensaje('/queue', A));
  assert(leer().chats[clave(A)].visto && !('proyecto' in leer().chats[clave(A)]), 'usar un tema lo anota, sin elegirle proyecto');
}
console.log('✔ Test 274f: topes por tema y en total, purga y el estado de antes');

botMod.resetRuntimeState();
process.exit(0);
