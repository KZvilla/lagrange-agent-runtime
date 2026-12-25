/**
 * FEAT-275 — La mesa: el grupo donde el usuario les habla a sus almas y ellas se contestan entre sí.
 *
 * El grupo falso reparte los mensajes como se midió contra Telegram: a un bot le llega de otro lo que le responde y lo que trae
 * `/charla@bot`; un `@bot` suelto, no. Lo del usuario le llega a todos, que es el peor caso.
 */
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crearEntorno, FAKE_TOKEN } from './harness.js';

const { stateFile } = crearEntorno();
process.env.TELEGRAM_BOT_TOKEN = FAKE_TOKEN;
const CASA = path.join(os.homedir(), '.claude');
const GLOBAL = path.join(CASA, 'antigravity.json');
assert(/lagrange-home-/.test(os.homedir()), `el home del test es falso: ${os.homedir()}`);
fs.mkdirSync(CASA, { recursive: true });
const previo = fs.existsSync(GLOBAL) ? fs.readFileSync(GLOBAL) : null;
process.once('exit', () => { if (previo) fs.writeFileSync(GLOBAL, previo); else fs.rmSync(GLOBAL, { force: true }); });
const vueltas = (n) => fs.writeFileSync(GLOBAL, JSON.stringify(n === null ? {} : { telegram_mesa_vueltas: n }));

const state = await import('../state.js');
const queue = await import('../queue.js');
const reglas = await import('../mesa.js');
const botMod = await import('../bot.js');
const semilla = (await import('../../mcp-server/almas/semilla.js')).default;
const PERSONAS = { rem: { id: 7001, usuario: 'RemBot', nombre: 'Rem' }, ram: { id: 7002, usuario: 'RamBot', nombre: 'Ram' }, ali: { id: 7003, usuario: 'AlisaBot', nombre: 'Alisa' }, general: { id: 7009, usuario: 'GeneralBot', nombre: 'General' } };
for (const [clave, p] of Object.entries(PERSONAS)) if (clave !== 'general') semilla.sembrar(clave, { name: p.nombre, personality: 'x', language: 'es' });

const YO = 555000111;
const GRUPO = -100500;
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const leer = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const refDe = (c) => ({ bot: String(PERSONAS[c].id), chat: GRUPO });

let bots = {};
let enElGrupo = [];
let miembros = 0;
let mensajes = []; // lo que se escribió en el grupo, en orden
let llamadas = [];
let siguiente = 100;
let update = 1;
let enViaje = 0;
let contarFalla = false;
let alContar = null;
const usuarioDe = (c) => ({ id: PERSONAS[c].id, is_bot: true, first_name: PERSONAS[c].nombre, username: PERSONAS[c].usuario });
const chatDelGrupo = { id: GRUPO, type: 'supergroup', title: 'Mesa' };
const buscar = (id) => mensajes.find((m) => m.message_id === id);

/** `enViaje` se suma al publicar: un mensaje que todavía no salió también cuenta. */
async function entregar(m, a) {
  try { await bots[a].handleUpdate({ update_id: ++update, message: m }); } finally { enViaje -= 1; }
}
/** Un mensaje entra al grupo: queda anotado y le llega a quien Telegram se lo entregaría. */
function publicar(de, texto, { responde = null, mas = {} } = {}) {
  const autor = PERSONAS[de] ? usuarioDe(de) : de;
  const cita = responde ? buscar(responde) : null;
  const m = { message_id: ++siguiente, date: Math.floor(Date.now() / 1000), chat: chatDelGrupo, from: autor, text: texto, ...(cita ? { reply_to_message: { ...cita, reply_to_message: undefined } } : {}), ...mas };
  mensajes.push(m);
  const llega = enElGrupo.filter((c) => c !== de && (!autor.is_bot || cita?.from.id === PERSONAS[c].id || new RegExp(`/\\w+@${PERSONAS[c].usuario}(?!\\w)`, 'i').test(texto || '')));
  enViaje += llega.length;
  for (const c of llega) setImmediate(() => entregar(m, c));
  return m;
}
function crear(clave) {
  const p = PERSONAS[clave];
  const bot = botMod.createBot({ token: `${p.id}:AAFakeTokenForTestingOnly_DoNotUse`, allowedUserIds: new Set([String(YO)]), nombre: clave, vinculo: clave === 'general' ? { tipo: 'servidor', ref: null } : { tipo: 'alma', ref: clave } });
  bot.api.config.use(async (_prev, method, payload) => {
    llamadas.push({ bot: clave, method, payload });
    if (method === 'getChatMemberCount') await alContar?.();
    if (method === 'getChatMemberCount') return contarFalla ? { ok: false, error_code: 500, description: 'x' } : { ok: true, result: miembros };
    if (method !== 'sendMessage') return { ok: true, result: true };
    return { ok: true, result: publicar(clave, payload.text.replace(/<[^>]+>/g, ''), { responde: payload.reply_parameters?.message_id }) };
  });
  bot.botInfo = { ...usuarioDe(clave), can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business_account: false, has_main_web_app: false };
  bots[clave] = bot;
}
const quieto = async (que = 'el grupo se queda quieto') => {
  const limite = Date.now() + 8000;
  for (let calma = 0; calma < 4;) {
    await dormir(5);
    calma = enViaje || botMod.carrilOcupado('alma') || queue.getQueueLength('alma') ? 0 : calma + 1;
    if (Date.now() > limite) throw new Error(`no terminó: ${que}`);
  }
};
let turnos = [];
let contesta = (o) => `Digo ${turnos.length}.`;
const usar = () => botMod.usarEjecutoresDePrueba({
  conversarEnMesa: async (o) => { turnos.push(o); const r = await contesta(o); return typeof r === 'string' ? { ok: true, respuesta: r } : r; },
  charlar: async () => { throw new Error('la mesa no usa la charla privada'); },
  runAgyTask: async () => { throw new Error('la mesa no lanza tareas'); }
});
/** Un grupo nuevo con esas almas y el usuario. */
function armar(...claves) {
  botMod.resetRuntimeState();
  reglas.reiniciarMesas({ esperaMs: 0 });
  usar();
  fs.rmSync(stateFile, { force: true });
  vueltas(null);
  bots = {}; enElGrupo = claves; miembros = claves.length + 1; mensajes = []; llamadas = []; turnos = []; contarFalla = false;
  contesta = () => `Digo ${turnos.length}.`;
  for (const c of claves) crear(c);
}
const yo = { id: YO, is_bot: false, first_name: 'T' };
const digo = async (texto, op) => { const m = publicar(yo, texto, op); await quieto(texto); return m; };
const abrir = async (...claves) => { for (const c of claves) await digo(`/mesa@${PERSONAS[c].usuario} si ${claves.filter((x) => x !== c).map((x) => `@${PERSONAS[x].usuario}`).join(' ')}`); turnos = []; mensajes.length = 0; llamadas = []; };
const deBots = () => mensajes.filter((m) => m.from.is_bot);

// ---------------------------------------------------------------------------
// 1. Las reglas
// ---------------------------------------------------------------------------
{
  const c = (t) => reglas.comandoMesa(t, 'RemBot');
  assert.deepStrictEqual(c('/mesa@RemBot si @RamBot'), { accion: 'si', nombradas: ['rambot'] });
  assert.deepStrictEqual(c('/MESA@rembot sí @RamBot @RemBot @RAMBOT'), { accion: 'si', nombradas: ['rambot'] }, 'sin repetir ni contarse');
  assert.strictEqual(c('/mesa@RemBot no').accion, 'no');
  assert.strictEqual(c('/mesa@RemBot').accion, 'estado');
  assert.strictEqual(c('/mesa@RemBot nosotras').accion, 'estado', 'solo «no» la levanta');
  for (const t of ['/mesa si', '/mesa@RemBotX si', '/mesa@RamBot no', 'hola /mesa@RemBot no']) assert.strictEqual(c(t), null, t);

  const ll = (r, op) => reglas.conLlamado(r, { nombradas: ['rambot', 'alisabot'], ...op });
  assert.strictEqual(ll('Hola.'), 'Hola.');
  assert.strictEqual(ll('¿Qué decís, @RamBot?'), '/charla@RamBot ¿Qué decís, @RamBot?', 'suelto no le llegaría');
  assert.strictEqual(ll('@RamBot, ¿vos?'), '/charla@RamBot ¿vos?');
  assert.strictEqual(ll('Tenés razón, @RamBot.', { aQuien: 'RamBot' }), 'Tenés razón, @RamBot.', 'a quien se le responde ya le llega');
  assert.strictEqual(ll('Sí, @RamBot. ¿Y @AlisaBot?', { aQuien: 'RamBot' }), '/charla@AlisaBot Sí, @RamBot. ¿Y @AlisaBot?');
  assert.strictEqual(ll('Hablale a @OtroBot'), 'Hablale a @OtroBot', 'una que no está en la mesa no se llama');
  assert.strictEqual(queue.carrilDe({ kind: 'mesa' }), 'alma');
  const de = (m) => reglas.quienEscribe(m, { nombradas: ['rambot'] }, { permitidos: new Set(['1']) });
  assert.deepStrictEqual([{ from: { id: 1 } }, { from: { id: 1 }, sender_chat: { id: 9 } }, { from: { id: 2 } }, { from: { id: 3, is_bot: true, username: 'RAMbot' } }, { from: { id: 1, is_bot: true, username: 'x' } }, {}].map(de), ['usuario', 'ajeno', 'ajeno', 'alma', 'ajeno', 'ajeno']);
}
console.log('✔ Test 275a: el comando, el llamado y el carril');

// ---------------------------------------------------------------------------
// 2. La frontera
// ---------------------------------------------------------------------------
{
  armar('rem', 'ram');
  // Sin mesa no sale nada, le hable quien le hable.
  await digo('/charla@RemBot hola');
  assert.strictEqual(llamadas.length, 0, 'sin mesa, ni una llamada');

  // Se abre solo si están los que se nombran.
  miembros = 4;
  await digo('/mesa@RemBot si @RamBot');
  assert(deBots().at(-1).text.includes('somos 4') && !state.getMesa(refDe('rem')), 'hay uno de más: no se abre');
  miembros = 3;
  await digo('/mesa@RemBot si @RamBot @AlisaBot @OtraBot');
  assert(deBots().at(-1).text.includes('hasta 3') && !state.getMesa(refDe('rem')));
  contarFalla = true;
  await digo('/mesa@RemBot si @RamBot');
  assert(!state.getMesa(refDe('rem')), 'si no se puede contar, tampoco');
  contarFalla = false;
  // Un desconocido no la abre.
  const extrano = { id: 999, is_bot: false, first_name: 'E' };
  publicar(extrano, '/mesa@RemBot si @RamBot'); await quieto();
  assert(!state.getMesa(refDe('rem')));
  await digo('/mesa@RemBot si @RamBot');
  assert.deepStrictEqual(leer().mesas[`7001:${GRUPO}`].nombradas, ['rambot']);
  assert(!state.getMesa(refDe('ram')), 'cada bot abre la suya');
  await digo('/mesa@RamBot si @RemBot');

  // Le hablan: contesta como respuesta. No le hablan: nada.
  turnos = []; llamadas = [];
  const m = await digo('/charla@RemBot ¿cómo estás?');
  assert.strictEqual(turnos.length, 1);
  assert.strictEqual(turnos[0].mensajes.at(-1).texto, '¿cómo estás?');
  assert.deepStrictEqual([turnos[0].clave, turnos[0].deBot, turnos[0].otras], ['rem', false, ['rambot']]);
  const salio = llamadas.filter((l) => l.method === 'sendMessage');
  assert.strictEqual(salio.length, 1);
  assert.strictEqual(salio[0].payload.reply_parameters.message_id, m.message_id);
  await digo('un comentario al aire');
  await digo('/run@RemBot rm -rf');
  await digo('/diff');
  assert.strictEqual(turnos.length, 1, 'al aire o con otro comando, no contesta');
  await digo('¿y vos, @RemBot?');
  assert.strictEqual(turnos.length, 2, 'un @ suelto del usuario cuenta si llega');
  assert(turnos[1].mensajes.some((x) => x.texto === 'un comentario al aire') && turnos[1].mensajes.some((x) => x.quien === 'Vos'), 'se acuerda de lo que vio');
  assert(!turnos[1].mensajes.some((x) => x.texto.includes('rm -rf')), 'un comando ajeno no entra en la conversación');

  // Nada privado cambia: ni sesión, ni modo charla, ni mensajes para reaccionar, ni registro de tareas.
  const s = leer();
  assert.deepStrictEqual([s.chats, s.reaccionables, s.planes], [{}, {}, {}], 'el estado de los chats queda como estaba');
  assert(!llamadas.some((l) => ['sendMessageDraft', 'sendVoice', 'sendPhoto', 'editMessageText'].includes(l.method)));

  // Un bot que nadie nombró, un canal, una reacción, un botón, una foto y un aviso de servicio: nada.
  const otro = { id: 888, is_bot: true, first_name: 'Otro', username: 'OtroBot' };
  turnos = []; llamadas = [];
  const base = { message_id: 5, date: 1, chat: chatDelGrupo };
  await bots.rem.handleUpdate({ update_id: ++update, message: { ...base, date: Math.floor(Date.now() / 1000), from: otro, text: '/charla@RemBot hola' } });
  await bots.rem.handleUpdate({ update_id: ++update, message_reaction: { chat: chatDelGrupo, message_id: salio[0].payload.reply_parameters.message_id, user: yo, date: 1, old_reaction: [], new_reaction: [{ type: 'emoji', emoji: '❤' }] } });
  await bots.rem.handleUpdate({ update_id: ++update, callback_query: { id: '1', from: yo, chat_instance: 'c', data: 'pd:h:p1:rem', message: { ...base, from: usuarioDe('rem'), text: 'x' } } });
  for (const mas of [{ photo: [{ file_id: 'f', file_unique_id: 'u', width: 1, height: 1 }], caption: '@RemBot mirá' }, { new_chat_title: 'x' }, { left_chat_member: otro }]) await bots.rem.handleUpdate({ update_id: ++update, message: { ...base, from: yo, ...mas } });
  await quieto();
  assert.strictEqual(llamadas.length + turnos.length, 0, `nada contesta: ${JSON.stringify(llamadas)}`);
  assert(state.getMesa(refDe('rem')), 'y la mesa sigue');

  // Entra alguien: el aviso la levanta, aunque lo mande quien entró.
  await bots.rem.handleUpdate({ update_id: ++update, message: { ...base, from: extrano, new_chat_members: [extrano] } });
  await quieto();
  assert(!state.getMesa(refDe('rem')) && deBots().at(-1).text.includes('Levanto la mesa'));
  assert(!deBots().at(-1).text.includes('Digo'), 'el aviso no lleva nada de lo hablado');

  // Sin aviso, la delata el conteo; o que escriba.
  await digo('/mesa@RemBot si @RamBot'); turnos = [];
  miembros = 4;
  await digo('/charla@RemBot hola');
  assert.strictEqual(turnos.length, 0, 'con uno de más ni se piensa la respuesta');
  assert(!state.getMesa(refDe('rem')));
  miembros = 3;
  await digo('/mesa@RemBot si @RamBot');
  publicar(extrano, 'hola a todos'); await quieto();
  assert(!state.getMesa(refDe('rem')), 'si habla un extraño, también');
  await digo('/mesa@RemBot si @RamBot');
  await bots.rem.handleUpdate({ update_id: ++update, message: { ...base, from: { id: 1087968824, is_bot: true, first_name: 'Group', username: 'GroupAnonymousBot' }, sender_chat: chatDelGrupo, text: 'hola' } });
  await quieto();
  assert(!state.getMesa(refDe('rem')), 'un administrador anónimo no se sabe quién es');

  // Alguien entra con la respuesta en curso: no se manda.
  await digo('/mesa@RemBot si @RamBot'); turnos = [];
  contesta = async () => { miembros = 4; return 'algo privado'; };
  await digo('/charla@RemBot contame');
  assert.strictEqual(turnos.length, 1);
  assert(!mensajes.some((x) => x.text?.includes('algo privado')) && !state.getMesa(refDe('rem')));

  // Un corte de red no manda nada, y no la levanta.
  miembros = 3; contesta = () => 'ok';
  await digo('/mesa@RemBot si @RamBot');
  contarFalla = true;
  const cuantos = mensajes.length;
  await digo('/charla@RemBot hola');
  assert.strictEqual(mensajes.length, cuantos + 1, 'sin poder contar, no contesta');
  assert(state.getMesa(refDe('rem')), 'pero la mesa queda');
  contarFalla = false;

  // El general no tiene mesa.
  armar('general', 'rem');
  await digo('/mesa@GeneralBot si @RemBot');
  await digo('/run@GeneralBot algo');
  await digo('/charla@GeneralBot hola');
  assert(!llamadas.some((l) => l.bot === 'general'), 'el general ignora los grupos');
}
console.log('✔ Test 275b: solo la mesa abierta, solo el usuario y las nombradas, y se levanta si entra alguien');

// ---------------------------------------------------------------------------
// 3. Que se contesten, y que paren
// ---------------------------------------------------------------------------
{
  armar('rem', 'ram');
  await abrir('rem', 'ram');
  contesta = (o) => (o.deBot ? `Le contesto ${turnos.length}.` : '¿Qué decís, @RamBot?');
  await digo('/charla@RemBot preguntale a Ram');
  assert.deepStrictEqual(turnos.map((t) => t.clave), ['rem', 'ram', 'rem', 'ram', 'rem', 'ram', 'rem'], 'una al usuario y tres cada una');
  assert.strictEqual(deBots()[0].text, '/charla@RamBot ¿Qué decís, @RamBot?');
  assert.strictEqual(turnos[1].mensajes.at(-1).texto, '¿Qué decís, @RamBot?', 'a la otra le llega sin el comando');
  assert.strictEqual(turnos[1].mensajes.at(-1).quien, 'Otra alma, Rem (@RemBot)', 'dicho como de otra alma, se llame como se llame');
  assert(turnos[1].deBot);
  assert(!deBots().slice(1).some((m) => m.text.startsWith('/')), 'para contestarse no hace falta el comando');

  // El usuario le habla a una sola: vuelve a cero ella; la otra sigue frenada.
  turnos = [];
  await digo('/charla@RemBot seguí con @RamBot');
  assert.deepStrictEqual(turnos.map((t) => t.clave), ['rem'], 'Ram espera al usuario');
  turnos = [];
  await digo('/charla@RamBot /charla@RemBot @RamBot y @RemBot, las dos');
  assert.strictEqual(turnos.filter((t) => !t.deBot).length, 2, 'contestan las dos');
  assert(turnos.filter((t) => !t.deBot).every((t) => t.mensajes.at(-1).texto === '@RamBot y @RemBot, las dos'), 'sin los comandos');
  assert(turnos.length <= 8, `con dos almas, 8 como mucho: ${turnos.length}`);

  // Un reinicio en el medio no regala vueltas.
  await digo('/charla@RamBot dale'); await digo('/charla@RemBot y vos, @RamBot');
  botMod.resetRuntimeState(); reglas.reiniciarMesas({ esperaMs: 0 }); usar(); turnos = [];
  const ultimoDeRem = deBots().filter((m) => m.from.username === 'RemBot').at(-1);
  publicar('ram', 'sigo', { responde: ultimoDeRem.message_id }); await quieto();
  assert(turnos.length <= 1, `tras el reinicio, el freno sigue: ${turnos.length}`);
  assert(leer().mesas[`7001:${GRUPO}`].vueltas === 3);

  // El tope se elige, y con 0 no se contestan.
  for (const [tope, esperados] of [[1, 3], [0, 1]]) {
    armar('rem', 'ram');
    vueltas(tope);
    await abrir('rem', 'ram');
    contesta = (o) => (o.deBot ? 'sí' : 'a ver, @RamBot');
    await digo('/charla@RemBot hola');
    assert.strictEqual(turnos.length, esperados, `con ${tope}: ${turnos.length}`);
  }

  // Tres almas que se llaman siempre entre sí: nunca pasan de 4 por alma.
  armar('rem', 'ram', 'ali');
  await abrir('rem', 'ram', 'ali');
  const otraDe = { rem: '@RamBot', ram: '@AlisaBot', ali: '@RemBot' };
  contesta = (o) => `Que hable ${otraDe[o.clave]}`;
  publicar(yo, '@RemBot @RamBot @AlisaBot hola'); await quieto('tres almas');
  const porAlma = (c) => turnos.filter((t) => t.clave === c && t.deBot).length;
  assert(['rem', 'ram', 'ali'].every((c) => porAlma(c) === 3) && turnos.length === 12, `N + 3 × N: ${turnos.length}`);

  // Lo atrasado de otro bot no se contesta, y el tope por hora corta aunque el usuario siga hablando.
  armar('rem', 'ram');
  await abrir('rem', 'ram');
  publicar('ram', '/charla@RemBot vieja', { mas: { date: Math.floor(Date.now() / 1000) - 120 } }); await quieto();
  assert.strictEqual(turnos.length, 0, 'un mensaje de hace dos minutos se ignora');
  let tomadas = 0;
  for (let i = 0; i < 40; i++) { state.reiniciarVueltas(refDe('rem')); if (state.tomarVuelta(refDe('rem'), { tope: 3 })) tomadas += 1; }
  assert.strictEqual(tomadas, 20, 'veinte por hora');
  assert.strictEqual(state.tomarVuelta(refDe('rem'), { tope: 3, ahora: Date.now() + 3601 * 1000 }), true, 'a la hora vuelve');
  assert.strictEqual(state.tomarVuelta({ bot: '1', chat: 2 }, { tope: 3 }), false, 'sin mesa no hay vueltas');

  // Entre una y otra a un bot pasan cinco segundos.
  reglas.reiniciarMesas();
  reglas.contesteAUnBot(refDe('rem'), 10_000);
  assert.deepStrictEqual([reglas.faltaParaOtroBot(refDe('rem'), 12_000), reglas.faltaParaOtroBot(refDe('rem'), 16_000), reglas.faltaParaOtroBot(refDe('ram'), 12_000)], [3000, 0, 0]);
}
console.log('✔ Test 275c: se contestan y paran, con dos y tres almas, tras un reinicio y con otro tope');

// ---------------------------------------------------------------------------
// 4. Órdenes ajenas, fallas y cortes
// ---------------------------------------------------------------------------
{
  armar('rem', 'ram');
  await abrir('rem', 'ram');
  contesta = () => 'ok';
  const mio = (await digo('/charla@RemBot hola'), deBots().at(-1));
  turnos = [];
  for (const orden of ['/mesa@RemBot no', '/run@RemBot x', '/cancel']) { publicar('ram', orden, { responde: mio.message_id }); await quieto(); }
  assert.strictEqual(turnos.length, 0, 'un comando de otra alma no se contesta');
  assert(state.getMesa(refDe('rem')), 'ni levanta la mesa');

  // Una falla se le cuenta al usuario, no a otra alma.
  contesta = () => ({ ok: false, motivo: 'sin cupo' });
  await digo('/charla@RemBot hola');
  assert(deBots().at(-1).text.includes('sin cupo'));
  const van = mensajes.length;
  publicar('ram', '¿y?', { responde: mio.message_id }); await quieto();
  assert.strictEqual(mensajes.length, van + 1, 'a otra alma no le llega nada');

  // `/cancel alma` la corta, en curso y en la cola; `/mesa no` deja sin mandar lo que venía.
  for (const corte of ['cancelar', 'levantar']) {
    let soltar;
    const traba = new Promise((ok) => { soltar = ok; });
    contesta = async (o) => { o.opciones.onSpawn(() => soltar()); await traba; return o.opciones.cancelado() ? { ok: false, cancelled: true } : 'tarde'; };
    turnos = [];
    publicar(yo, '/charla@RemBot uno'); publicar(yo, '/charla@RemBot dos'); await dormir(40);
    assert.strictEqual(turnos.length, 1, 'de a una');
    if (corte === 'cancelar') assert.deepStrictEqual(botMod.cancelarCarriles(['alma']), { abortados: ['alma'], descartadas: 1 });
    else { publicar(yo, '/mesa@RemBot no'); await dormir(40); soltar(); }
    await quieto(corte);
    assert.strictEqual(turnos.length, 1);
    assert(!mensajes.some((m) => m.text === 'tarde'), `${corte}: no se manda`);
  }
  assert(!state.getMesa(refDe('rem')) && state.getMesa(refDe('ram')), 'cada una levanta la suya');

  // Un corte justo mientras se cuenta el grupo, antes de mandar, también vale.
  contesta = () => { alContar = () => { botMod.cancelarCarriles(['alma']); }; return 'tarde'; };
  await digo('/charla@RamBot hola');
  alContar = null;
  assert(!mensajes.some((m) => m.text === 'tarde'));

  // Levantar la mesa mientras se cuenta el grupo sale limpio: ni respuesta ni error.
  const errores = [];
  const errorDe = console.error;
  console.error = (...a) => errores.push(a.join(' '));
  for (const cual of [1, 2]) {
    if (!state.getMesa(refDe('ram'))) await digo('/mesa@RamBot si @RemBot');
    let van = 0;
    contesta = () => 'tarde';
    alContar = () => { van += 1; if (van === cual) state.cerrarMesa(refDe('ram')); };
    await digo('/charla@RamBot hola');
    alContar = null;
    assert(van === cual && !mensajes.some((m) => m.text === 'tarde'), `al contar por ${cual}.ª vez`);
  }
  console.error = errorDe;
  assert.deepStrictEqual(errores, [], 'sin errores en el log');

  // La espera entre dos respuestas a bots se corta con /cancel, y el carril queda libre en el acto.
  await digo('/mesa@RamBot si @RemBot');
  contesta = () => 'primera';
  await digo('/charla@RamBot hola');
  const deRam = deBots().at(-1).message_id;
  reglas.reiniciarMesas({ esperaMs: 4000 });
  reglas.contesteAUnBot(refDe('ram'));
  contesta = () => 'tarde';
  publicar('rem', 'che', { responde: deRam }); await dormir(60);
  assert(botMod.carrilOcupado('alma'), 'está esperando');
  const t0 = Date.now();
  botMod.cancelarCarriles(['alma']);
  await quieto('la espera se corta');
  assert(Date.now() - t0 < 1000 && !mensajes.some((m) => m.text === 'tarde'), `liberó en ${Date.now() - t0} ms`);
  reglas.reiniciarMesas({ esperaMs: 0 });

  // Una respuesta larga sale en un solo mensaje, y un secreto no sale.
  await digo('/mesa@RemBot si @RamBot');
  contesta = () => `${FAKE_TOKEN} ${'palabra '.repeat(900)}`;
  const n = mensajes.length;
  await digo('/charla@RemBot largo');
  assert.strictEqual(mensajes.length, n + 2);
  assert(deBots().at(-1).text.length < 4096 && deBots().at(-1).text.endsWith('…') && !deBots().at(-1).text.includes(FAKE_TOKEN));

  // Lo guardado de antes, sin mesas, se lee igual.
  fs.writeFileSync(stateFile, JSON.stringify({ chats: { '1:2': { lastConversationId: 'c' } } }));
  assert.strictEqual(state.getMesa(refDe('rem')), null);
  state.abrirMesa(refDe('rem'), ['rambot']);
  assert.strictEqual(leer().chats['1:2'].lastConversationId, 'c');
  assert.strictEqual(state.cerrarMesa(refDe('rem')), true);
  assert.strictEqual(state.cerrarMesa(refDe('rem')), false);
}
console.log('✔ Test 275d: órdenes de otra alma, fallas, cortes y mensajes largos');

botMod.resetRuntimeState();
process.exit(0);
