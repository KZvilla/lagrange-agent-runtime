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
let contarFalla = false; // `true`, o `{ <clave>: código }` para que le falle a una sola (0: sin red)
let rechazaEntidades = false;
let sinPrivacidad = false; // `true`: a cada bot le llega también todo lo de los otros, como se midió el 2026-12-30
let leeTodo = {}; // lo que contesta `getMe` de cada una
let alContar = null;
let alPreguntar = null; // antes de contestar un `getMe`
const usuarioDe = (c) => ({ id: PERSONAS[c].id, is_bot: true, first_name: PERSONAS[c].nombre, username: PERSONAS[c].usuario });
const chatDelGrupo = { id: GRUPO, type: 'supergroup', title: 'Mesa' };
const buscar = (id) => mensajes.find((m) => m.message_id === id);

/** `enViaje` se suma al publicar: un mensaje que todavía no salió también cuenta. */
async function entregar(m, a) {
  try { await bots[a].handleUpdate({ update_id: ++update, message: m }); } finally { enViaje -= 1; }
}
/** Un mensaje entra al grupo: queda anotado y le llega a quien Telegram se lo entregaría. */
function publicar(de, texto, { responde = null, mas = {}, solo = null } = {}) {
  const autor = PERSONAS[de] ? usuarioDe(de) : de;
  const cita = responde ? buscar(responde) : null;
  const m = { message_id: ++siguiente, date: Math.floor(Date.now() / 1000), chat: chatDelGrupo, from: autor, text: texto, ...(cita ? { reply_to_message: { ...cita, reply_to_message: undefined } } : {}), ...mas };
  mensajes.push(m);
  const llega = enElGrupo.filter((c) => c !== de && (!solo || solo === c) && (!autor.is_bot || sinPrivacidad || cita?.from.id === PERSONAS[c].id || new RegExp(`/\\w+@${PERSONAS[c].usuario}(?!\\w)`, 'i').test(texto || '')));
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
    if (method === 'getChatMemberCount') {
      const codigo = contarFalla === true ? 500 : contarFalla?.[clave];
      if (codigo === 0) throw new Error('sin red');
      return codigo ? { ok: false, error_code: codigo, description: 'x' } : { ok: true, result: miembros };
    }
    if (method === 'getMe') await alPreguntar?.();
    if (method === 'getMe') return leeTodo[clave] === undefined ? { ok: false, error_code: 500, description: 'x' } : { ok: true, result: { ...usuarioDe(clave), can_read_all_group_messages: leeTodo[clave] } };
    if (rechazaEntidades && payload.entities) return { ok: false, error_code: 400, description: 'entities' };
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
  // Los bots son del proceso: el que no está en este armado es como de otra PC.
  for (const c of Object.keys(PERSONAS)) if (c !== 'general' && !claves.includes(c)) botMod.pararBotDeAlma(c);
  botMod.resetRuntimeState();
  reglas.reiniciarMesas({ esperaMs: 0 });
  usar();
  fs.rmSync(stateFile, { force: true });
  vueltas(null);
  bots = {}; enElGrupo = claves; miembros = claves.length + 1; mensajes = []; llamadas = []; turnos = []; contarFalla = false; rechazaEntidades = false; sinPrivacidad = false; leeTodo = {};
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
  assert.deepStrictEqual(leer().mesas[`7002:${GRUPO}`].nombradas, ['rembot'], 'un comando abre la de las dos');
  assert.strictEqual(deBots().filter((m) => m.text.includes('Mesa abierta')).length, 1, 'y lo dice una sola');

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
  assert.deepStrictEqual(turnos.map((t) => t.clave), ['rem', 'rem'], 'sin nombre, sigue la misma');
  await digo('/run@RemBot rm -rf');
  await digo('/diff');
  assert.strictEqual(turnos.length, 2, 'con otro comando, no contesta');
  await digo('¿y vos, @RemBot?');
  assert.strictEqual(turnos.length, 3, 'un @ suelto del usuario cuenta si llega');
  assert(turnos[2].mensajes.some((x) => x.texto === 'un comentario al aire') && turnos[2].mensajes.some((x) => x.quien === 'Vos'), 'se acuerda de lo que vio');
  assert(!turnos[2].mensajes.some((x) => x.texto.includes('rm -rf')), 'un comando ajeno no entra en la conversación');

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

  // El usuario le habla a una sola, y a Ram ni le llega (modo privacidad): vuelven a cero las dos, y paran en el mismo tope.
  assert(leer().mesas[`7002:${GRUPO}`].vueltas === 3, 'Ram estaba frenada');
  turnos = [];
  await digo('/charla@RemBot seguí con @RamBot', { solo: 'rem' });
  assert.deepStrictEqual(turnos.map((t) => t.clave), ['rem', 'ram', 'rem', 'ram', 'rem', 'ram', 'rem']);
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
  for (let i = 0; i < 40; i++) { state.reiniciarVueltasDelGrupo(GRUPO); if (state.tomarVuelta(refDe('rem'), { tope: 3 })) tomadas += 1; }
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
  assert(!state.getMesa(refDe('rem')) && !state.getMesa(refDe('ram')), 'se levanta la de las dos');
  await digo('/mesa@RamBot si @RemBot');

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
    alContar = () => { van += 1; if (van === cual) state.cerrarMesasDelGrupo(GRUPO); };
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
  state.abrirMesas([{ ref: refDe('rem'), nombradas: ['rambot'] }, { ref: { bot: '7001', chat: -1005001 }, nombradas: [] }]);
  assert.strictEqual(leer().chats['1:2'].lastConversationId, 'c');
  assert.deepStrictEqual(state.cerrarMesasDelGrupo(GRUPO), ['7001'], 'solo la de ese grupo');
  assert(state.getMesa({ bot: '7001', chat: -1005001 }), 'la de otro queda, aunque el número se parezca');
  assert.deepStrictEqual(state.cerrarMesasDelGrupo(GRUPO), []);
}
console.log('✔ Test 275d: órdenes de otra alma, fallas, cortes y mensajes largos');

// ---------------------------------------------------------------------------
// 5. FEAT-282 — Se abre y se levanta entera, y sin enlaces a nadie
// ---------------------------------------------------------------------------
{
  const salidas = () => llamadas.filter((l) => l.method === 'sendMessage');
  /** Lo que cubren las entidades de un mensaje mandado. */
  const paraCopiar = (l) => (l.payload.entities || []).map((e) => { assert.strictEqual(e.type, 'code'); return l.payload.text.slice(e.offset, e.offset + e.length); });
  const CONOCIDOS = new Set(['rembot', 'rambot', 'alisabot', 'rem_bot']);
  const sinAjenos = (texto) => { for (const [, u] of String(texto).matchAll(/@([A-Za-z0-9_]+)/g)) assert(CONOCIDOS.has(u.toLowerCase()), `«@${u}» en: ${texto}`); };

  // Todas o ninguna: una que no está en el grupo, un corte y una caída.
  armar('rem', 'ram');
  for (const codigo of [400, 403]) {
    contarFalla = { ram: codigo };
    await digo('/mesa@RemBot si @RamBot');
    assert.strictEqual(deBots().at(-1).text, '🪑 No abro la mesa: @RamBot no está en el grupo.');
    assert(!state.getMesa(refDe('rem')) && !state.getMesa(refDe('ram')), 'ninguna');
  }
  for (const codigo of [500, 0]) {
    contarFalla = { ram: codigo };
    await digo('/mesa@RemBot si @RamBot');
    assert(deBots().at(-1).text.includes('Probá de nuevo') && !state.getMesa(refDe('rem')), `un corte (${codigo})`);
  }
  assert.deepStrictEqual([429, 502, undefined].map((error_code) => reglas.fallaAlContar({ error_code })), ['corte', 'corte', 'corte']);
  contarFalla = false;

  // Una que no admite a quien escribe.
  const OTRO = 555000222;
  botMod.createBot({ token: '7001:AAFakeTokenForTestingOnly_DoNotUse', allowedUserIds: new Set([String(OTRO)]), nombre: 'rem', vinculo: { tipo: 'alma', ref: 'rem' } }).botInfo = bots.rem.botInfo;
  await digo('/mesa@RamBot si @RemBot');
  assert(deBots().at(-1).text.includes('@RemBot no te tiene entre sus usuarios') && !state.getMesa(refDe('ram')));

  // Una caída.
  armar('rem', 'ram');
  const caida = botMod.createBot({ token: '7002:AAFakeTokenForTestingOnly_DoNotUse', allowedUserIds: new Set([String(YO)]), nombre: 'ram', vinculo: { tipo: 'alma', ref: 'ram' } });
  caida.botInfo = bots.ram.botInfo;
  botMod.arrancarBotExtra({ botId: '7002', nombre: 'ram' }, { iniciar: async () => { throw new Error('401'); }, reintentoMs: 1e6, vigia: { arranqueFallido() {} }, alCambiar: () => {} });
  await dormir(5);
  await digo('/mesa@RemBot si @RamBot');
  assert(deBots().at(-1).text.includes('@RamBot no está conectada') && !state.getMesa(refDe('rem')));

  // El que no entra a la mesa no cuenta, y el freno de la hora no se regala al reabrir.
  armar('rem', 'ram', 'ali');
  miembros = 3; contarFalla = { ali: 400 };
  await digo('/mesa@RemBot si @RamBot');
  assert(state.getMesa(refDe('rem')) && state.getMesa(refDe('ram')) && !state.getMesa(refDe('ali')));
  state.tomarVuelta(refDe('ram'), { tope: 3 });
  await digo('/mesa@RamBot si @RemBot');
  assert.deepStrictEqual([leer().mesas[`7002:${GRUPO}`].aBots.length, leer().mesas[`7001:${GRUPO}`].nombradas], [1, ['rambot']], 'el segundo comando de siempre no rompe nada');

  // Tres almas, con uno.
  armar('rem', 'ram', 'ali');
  await digo('/mesa@RamBot si @RemBot @AlisaBot');
  assert.deepStrictEqual(Object.fromEntries(Object.entries(leer().mesas).map(([k, m]) => [k.split(':')[0], m.nombradas])), { 7002: ['rembot', 'alisabot'], 7001: ['rambot', 'alisabot'], 7003: ['rambot', 'rembot'] });

  // Una de otra PC: se abre la de acá, y dice qué mandarle a la otra.
  armar('rem', 'ram');
  miembros = 4; llamadas = [];
  await digo('/mesa@RemBot si @RamBot @AlisaBot');
  assert(state.getMesa(refDe('rem')) && state.getMesa(refDe('ram')));
  assert.deepStrictEqual(paraCopiar(salidas().at(-1)), ['/mesa@alisabot si @RemBot @RamBot']);
  llamadas = [];
  await digo('/mesa@RamBot no');
  assert.deepStrictEqual([salidas().length, paraCopiar(salidas()[0])], [1, ['/mesa@alisabot no']], 'la de la otra PC sigue abierta: lo dice');
  assert(!state.getMesa(refDe('rem')) && !state.getMesa(refDe('ram')));

  // Un bot de acá que todavía no conectó no tiene usuario conocido: parece de otra PC, y el aviso lo dice.
  armar('rem');
  botMod.createBot({ token: '7002:AAFakeTokenForTestingOnly_DoNotUse', allowedUserIds: new Set([String(YO)]), nombre: 'ram', vinculo: { tipo: 'alma', ref: 'ram' } });
  miembros = 3; llamadas = [];
  await digo('/mesa@RemBot si @RamBot');
  assert(salidas().at(-1).payload.text.includes('todavía no conectó'));
  armar('rem'); miembros = 3; llamadas = [];
  await digo('/mesa@RemBot si @RamBot');
  assert(!salidas().at(-1).payload.text.includes('todavía no conectó'), 'si están todos conectados, no');

  // Entra alguien, y le llega a las dos: un solo aviso, con el comando de verdad.
  const extrano = { id: 999, is_bot: false, first_name: 'E' };
  const entra = async () => {
    for (const c of ['rem', 'ram']) await bots[c].handleUpdate({ update_id: ++update, message: { message_id: ++siguiente, date: 1, chat: chatDelGrupo, from: extrano, new_chat_members: [extrano] } });
    await quieto();
  };
  armar('rem', 'ram');
  await abrir('rem', 'ram');
  await digo('/charla@RamBot un secreto');
  await digo('/charla@RemBot otro');
  llamadas = [];
  await entra();
  assert.strictEqual(salidas().length, 1, 'un solo aviso');
  assert.deepStrictEqual(paraCopiar(salidas()[0]), ['/mesa@RemBot si @RamBot']);
  assert(!state.getMesa(refDe('rem')) && !state.getMesa(refDe('ram')));
  assert.deepStrictEqual([reglas.loVisto(refDe('rem')), reglas.loVisto(refDe('ram'))], [[], []], 'al levantarla olvidan las dos');
  // Al reabrir, ninguna recuerda lo de antes.
  await digo('/mesa@RemBot si @RamBot'); turnos = [];
  await digo('/charla@RamBot hola');
  assert.deepStrictEqual(turnos[0].mensajes.map((m) => m.texto), ['hola']);

  // Con la respuesta de Ram en curso, la levanta Rem: lo de Ram no sale.
  let soltar; const traba = new Promise((ok) => { soltar = ok; });
  contesta = async () => { await traba; return 'tarde'; };
  publicar(yo, '/charla@RamBot contame'); await dormir(40);
  await bots.rem.handleUpdate({ update_id: ++update, message: { message_id: ++siguiente, date: 1, chat: chatDelGrupo, from: extrano, new_chat_members: [extrano] } });
  soltar(); await quieto();
  assert(!mensajes.some((m) => m.text === 'tarde'));

  // Levantada y vuelta a abrir con una respuesta en curso y otra en la cola: ninguna sale en la mesa nueva.
  await digo('/mesa@RemBot si @RamBot');
  let soltar2; const traba2 = new Promise((ok) => { soltar2 = ok; });
  contesta = async () => { await traba2; return 'de la anterior'; };
  turnos = [];
  publicar(yo, '/charla@RamBot uno'); publicar(yo, '/charla@RamBot dos'); await dormir(40);
  publicar(yo, '/mesa@RemBot no'); await dormir(40);
  publicar(yo, '/mesa@RemBot si @RamBot'); await dormir(40);
  soltar2(); await quieto();
  assert(turnos.length === 1 && !mensajes.some((m) => m.text === 'de la anterior') && state.getMesa(refDe('ram')), 'lo de la mesa anterior no sale');
  contesta = () => 'ok';

  // Y si se levanta y se abre justo mientras se cuenta para mandar, tampoco.
  let cuentas = 0;
  contesta = () => 'de la anterior';
  alContar = () => { cuentas += 1; if (cuentas === 2) { state.cerrarMesasDelGrupo(GRUPO); state.abrirMesas([{ ref: refDe('ram'), nombradas: ['rembot'] }, { ref: refDe('rem'), nombradas: ['rambot'] }]); } };
  await digo('/charla@RamBot hola');
  alContar = null;
  assert(cuentas === 2 && !mensajes.some((m) => m.text === 'de la anterior') && state.getMesa(refDe('ram')));
  contesta = () => 'ok';

  // Alguien entra mientras se arma el aviso de apertura: no dice que está abierta.
  await digo('/mesa@RemBot no');
  let una = false;
  alPreguntar = async () => { if (una) return; una = true; await bots.ram.handleUpdate({ update_id: ++update, message: { message_id: ++siguiente, date: 1, chat: chatDelGrupo, from: extrano, new_chat_members: [extrano] } }); };
  const van = mensajes.length;
  await digo('/mesa@RemBot si @RamBot');
  alPreguntar = null;
  assert(!mensajes.slice(van).some((m) => m.text.includes('Mesa abierta')) && mensajes.slice(van).some((m) => m.text.includes('Levanto la mesa')));

  // Responderle a un aviso es hablarle, y el aviso no entra en lo que recuerda.
  await digo('/mesa@RemBot si @RamBot');
  turnos = [];
  await digo('¿qué decís?', { responde: deBots().at(-1).message_id });
  assert.deepStrictEqual(turnos.map((t) => [t.clave, t.mensajes.map((m) => m.texto)]), [['rem', ['¿qué decís?']]]);

  // Si Telegram rechaza la entidad, el aviso llega igual.
  contesta = () => 'ok';
  await digo('/mesa@RemBot si @RamBot');
  rechazaEntidades = true; llamadas = [];
  await entra();
  assert(deBots().at(-1).text.includes('Levanto la mesa') && !salidas().at(-1).payload.entities);
  rechazaEntidades = false;

  // Un aviso nombra a las otras y les llega: ninguna lo contesta ni lo recuerda. Un alma no puede hacerse pasar por aviso.
  armar('rem', 'ram');
  await digo('/mesa@RemBot si @RamBot');
  assert(deBots().at(-1).text.includes('/charla@RamBot'), 'a Ram le llega');
  assert.strictEqual(turnos.length, 0, 'y no contesta');
  await digo('/mesa@RemBot');
  publicar('rem', '🪑 lo que sea /charla@RamBot @RamBot'); await quieto();
  assert.strictEqual(turnos.length, 0);
  contesta = (o) => (o.clave === 'rem' ? '🪑 🪑 ¿Y vos, @RamBot?' : 'bien');
  await digo('/charla@RemBot hola');
  assert.strictEqual(deBots().find((m) => m.text.includes('Y vos')).text, '/charla@RamBot ¿Y vos, @RamBot?');
  assert.deepStrictEqual(turnos[1].mensajes.map((m) => m.texto), ['hola', '¿Y vos, @RamBot?'], 'Ram recuerda la charla y no los avisos');
  contesta = () => ({ ok: false, motivo: 'sin cupo' });
  await digo('/charla@RemBot hola');
  assert(reglas.esAviso(deBots().at(-1).text) && deBots().at(-1).text.includes('sin cupo'), 'una falla también es un aviso');

  // Las posiciones, con emoji adelante, `_` en el usuario y dos comandos que empiezan igual.
  const dos = ['/mesa@rem_bot si @RamBot', '/mesa@rem_bot si @RamBot @AlisaBot'];
  const texto = `🪑🪑 Mandá:\n${dos.join('\n')}`;
  assert.deepStrictEqual(reglas.entidadesDe(texto, dos).map((e) => texto.slice(e.offset, e.offset + e.length)), dos);
  assert.strictEqual(reglas.comandoPara('RemBot', []), '/mesa@RemBot si');

  // Ningún texto lleva el usuario de alguien ajeno: con otra alma en el daemon, y sola.
  const { publicarMenu } = await import('../menu.js');
  for (const claves of [['rem', 'ram'], ['rem']]) {
    armar(...claves);
    await digo('/mesa@RemBot');
    assert(paraCopiar(salidas().at(-1))[0].startsWith('/mesa@RemBot si'));
    if (claves.length > 1) assert.deepStrictEqual(paraCopiar(salidas().at(-1)), ['/mesa@RemBot si @RamBot']);
    await digo(`/mesa@RemBot si${claves.length > 1 ? ' @RamBot' : ''}`);
    await digo('/mesa@RemBot');
    await entra().catch(() => {});
    await bots.rem.handleUpdate({ update_id: ++update, message: { message_id: ++siguiente, date: 1, chat: { id: YO, type: 'private' }, from: yo, text: '/help', entities: [{ type: 'bot_command', offset: 0, length: 5 }] } });
    await publicarMenu(bots.rem.api, { tipo: 'alma', ref: 'rem' });
    assert(salidas().some((l) => l.payload.text.includes('nos junta a conversar')), 'la ayuda salió');
    assert(llamadas.some((l) => l.method === 'setMyCommands' && JSON.stringify(l.payload).includes('Abrir la mesa')), 'el menú también');
    for (const l of llamadas) if (['sendMessage', 'setMyCommands'].includes(l.method)) sinAjenos(l.payload.text ?? JSON.stringify(l.payload));
  }
}
console.log('✔ Test 282: un comando abre y levanta la de todas, con el comando para copiar y sin usuarios ajenos');

// ---------------------------------------------------------------------------
// 6. FEAT-282 — Hablarles por su nombre
// ---------------------------------------------------------------------------
{
  const almas = [{ usuario: 'rembot', nombres: ['Rem', 'rem', 'LagrangeRem'] }, { usuario: 'rambot', nombres: ['Ram', 'ram'] }, { usuario: 'dabot', nombres: ['Diego Álvarez', 'diego-alvarez'] }, { usuario: 'alisabot', nombres: [] }];
  const a = (texto, op) => reglas.aQuienLeHabla(texto, { almas, hablaCon: ['alisabot'], ...op }).join(' ');
  const SIGUE = 'alisabot';
  for (const [texto, quien] of [
    ['Rem, ¿qué opinás?', 'rembot'], ['Rém que onda', 'rembot'], ['Hola, REM! cómo va', 'rembot'], ['🙂 Ram!', 'rambot'], ['¿y vos Ram?', 'rambot'], ['buen día Ram', 'rambot'], ['gracias Ram', 'rambot'], ['no, Rem, así no', 'rembot'], ['Rem', 'rembot'],
    ['Rem y Ram, ¿qué opinan?', 'rembot rambot'], ['Ram, Rem, ¿qué opinan?', 'rembot rambot'], ['Rem, Ram y Diego: hola', 'rembot rambot dabot'], ['@RemBot @RamBot hola', 'rembot rambot'],
    ['¿vos qué decís, Ram?', 'rambot'], ['¿qué dicen, Rem y Ram?', 'rembot rambot'], ['¿vos qué decís, @RamBot?', 'rambot'],
    ['Diego ¿estás?', 'dabot'], ['diego alvarez, hola', 'dabot'],
    // De paso no es hablarle.
    ['Rem, preguntale a Ram qué le gusta', 'rembot'], ['Rem, Ram me contó algo', 'rembot'], ['¿Qué pensás de Ram?', SIGUE], ['Me gustan las flores, Rem, y el té', SIGUE], ['si rem viene, avisame', SIGUE],
    // Dentro de otra palabra, tampoco. Ni una de otra PC, por su nombre.
    ['Ramiro vino', SIGUE], ['remate', SIGUE], ['Rem-ake', SIGUE], ['Zora, ¿qué opinás?', SIGUE], ['sigamos', SIGUE], ['', SIGUE],
    ['¿qué tal le va a @RamBot hoy?', 'rambot']
  ]) assert.strictEqual(a(texto), quien, texto);
  assert.strictEqual(a('dale', { respondido: 'RamBot' }), 'rambot', 'responder es hablarle');
  assert.strictEqual(a('¿y vos, Rem?', { respondido: 'RamBot' }), 'rembot', 'el nombre pisa a la respuesta');
  assert.strictEqual(a('dale', { respondido: 'OtroBot' }), SIGUE);
  assert.strictEqual(a('hola', { hablaCon: undefined }), '', 'una mesa de antes: nadie, hasta que llame a una');
  assert.strictEqual(a('hola', { hablaCon: ['sefue'] }), '');
  const dos = [{ usuario: 'x_bot', nombres: ['Ana Paz'] }, { usuario: 'y_bot', nombres: ['Ana Luz'] }];
  assert.deepStrictEqual(['Ana, hola', 'Ana Luz, hola'].map((t) => reglas.aQuienLeHabla(t, { almas: dos }).join()), ['', 'y_bot'], 'un nombre de dos no llama a ninguna');
  const t0 = Date.now();
  for (const raro of [',', 'rem,', 'hola ', 'no, ', '@', 'rem y ']) a(raro.repeat(Math.floor(4096 / raro.length)));
  assert(Date.now() - t0 < 3000, `un texto raro no lo traba: ${Date.now() - t0} ms`);

  // Con todo llegando a todos: contesta la que corresponde, y el freno es el mismo.
  const dela = () => turnos.map((t) => t.clave).join(' ');
  const digoSolo = async (texto, op) => { turnos = []; await digo(texto, op); return dela(); };
  armar('rem', 'ram'); sinPrivacidad = true;
  await digo('/mesa@RemBot si @RamBot');
  assert.strictEqual(dela(), '');
  contesta = () => 'Ram, qué lindo día.';
  assert.strictEqual(await digoSolo('hola'), 'rem', 'al abrir, la del comando; y un nombre en boca de un alma no llama a nadie');
  assert.strictEqual(await digoSolo('Ram, ¿cómo estás?'), 'ram');
  assert(turnos[0].mensajes.some((m) => m.quien === 'Otra alma, Rem (@RemBot)' && m.texto === 'Ram, qué lindo día.'), 'se acuerda de lo que dijo la otra');
  assert.strictEqual(turnos[0].mensajes.at(-1).texto, 'Ram, ¿cómo estás?', 'y lo último es lo que hay que contestar');
  assert.strictEqual(await digoSolo('contame más'), 'ram');
  assert.deepStrictEqual(Object.values(leer().mesas).map((m) => m.hablaCon), [['rambot'], ['rambot']], 'las dos llegan a lo mismo');
  assert.strictEqual(await digoSolo('/charla@RemBot hola'), 'rem');
  assert.strictEqual(await digoSolo('seguí'), 'rem', '`/charla@` también cambia con quién sigue');
  assert.deepStrictEqual((await digoSolo('Rem y Ram, ¿qué opinan?')).split(' ').sort(), ['ram', 'rem']);
  assert.deepStrictEqual((await digoSolo('¿y entonces?')).split(' ').sort(), ['ram', 'rem']);
  const deRam = deBots().filter((m) => m.from.username === 'RamBot').at(-1).message_id;
  assert.strictEqual(await digoSolo('no entendí', { responde: deRam }), 'ram');
  assert.strictEqual(await digoSolo('¿y vos, Rem?', { responde: deRam }), 'rem');

  // «Rem, preguntale a Ram»: Ram, solo si Rem la llama, y paran en el tope.
  contesta = (o) => (o.deBot ? 'Mirá vos, @RamBot y @RemBot.' : '¿Qué te gusta, @RamBot?');
  assert.strictEqual(await digoSolo('Rem, preguntale a Ram qué le gusta'), 'rem ram rem ram rem ram rem');
  // Otra vez, con Ram frenada de la charla anterior: que el usuario le hable a Rem alcanza para que conteste.
  assert(leer().mesas[`7002:${GRUPO}`].vueltas === 3);
  assert.strictEqual(await digoSolo('Rem, preguntale a Ram qué le gusta'), 'rem ram rem ram rem ram rem');
  // Otro comando no es hablar. Y hablar en este grupo no toca la mesa de otro, aunque los ids se parezcan.
  await digo('/otracosa');
  assert.deepStrictEqual(Object.values(leer().mesas).map((m) => m.vueltas), [3, 3]);
  const conOtra = leer(); const deOtroGrupo = `7001:${GRUPO}0`;
  conOtra.mesas[deOtroGrupo] = { ...conOtra.mesas[`7001:${GRUPO}`] };
  fs.writeFileSync(stateFile, JSON.stringify(conOtra));
  contesta = () => 'Nada.';
  await digo('Rem, hola');
  assert.deepStrictEqual(Object.entries(leer().mesas).map(([k, m]) => [k, m.vueltas]), [[`7001:${GRUPO}`, 0], [`7002:${GRUPO}`, 0], [deOtroGrupo, 3]]);
  contesta = () => 'No quiero preguntarle.';
  assert.strictEqual(await digoSolo('Rem, preguntale a Ram qué le gusta'), 'rem');

  // Tres almas que se nombran siempre: el máximo no cambia.
  armar('rem', 'ram', 'ali'); sinPrivacidad = true;
  await digo('/mesa@RemBot si @RamBot @AlisaBot');
  const otras = { rem: '@RamBot @AlisaBot', ram: '@AlisaBot @RemBot', ali: '@RemBot @RamBot' };
  contesta = (o) => `Que hablen ${otras[o.clave]}`;
  turnos = [];
  await digo('Rem, Ram y Alisa: hola');
  assert.strictEqual(turnos.length <= 12 && ['rem', 'ram', 'ali'].every((c) => turnos.filter((t) => t.clave === c && t.deBot).length <= 3), true, `N + 3 × N: ${turnos.length}`);

  // Una de otra PC: su `@` no lo contesta la de acá; su nombre suelto sí puede.
  armar('rem', 'ram'); sinPrivacidad = true; miembros = 4;
  await digo('/mesa@RemBot si @RamBot @AlisaBot');
  assert.strictEqual(await digoSolo('@AlisaBot ¿qué opinás?'), '');
  assert.strictEqual(await digoSolo('¿y qué más?'), '', 'y sigue con ella');
  await digo('Rem, hola');
  assert.strictEqual(await digoSolo('Alisa, ¿qué opinás?'), 'rem', 'límite conocido');

  // Una mesa de antes de esta versión.
  const s = leer(); for (const m of Object.values(s.mesas)) delete m.hablaCon;
  armar('rem', 'ram'); sinPrivacidad = true;
  s.mesas[`7001:${GRUPO}`].nombradas = ['rambot']; s.mesas[`7002:${GRUPO}`].nombradas = ['rembot'];
  fs.writeFileSync(stateFile, JSON.stringify(s));
  assert.deepStrictEqual([await digoSolo('hola'), await digoSolo('hola Ram'), await digoSolo('sigamos')], ['', 'ram', 'ram']);

  // Al abrir dice cómo hablarles: según el modo privacidad, y si no se pudo saber.
  const alAbrir = async (lee) => { armar('rem', 'ram'); leeTodo = lee; await digo('/mesa@RemBot si @RamBot'); assert(state.getMesa(refDe('ram')), 'se abre igual'); return deBots().at(-1).text; };
  const normal = await alAbrir({ rem: true, ram: true });
  assert(normal.includes('Escribinos normal') && !normal.includes('/charla@') && !normal.includes('BotFather'));
  const una = await alAbrir({ rem: true, ram: false });
  assert(una.includes('/charla@RamBot') && una.includes('apagá el modo privacidad de @RamBot en BotFather'), una);
  const nose = await alAbrir({ rem: true });
  assert(nose.includes('/charla@RamBot') && !nose.includes('BotFather'));
}
console.log('✔ Test 282b: les habla por su nombre, sigue con la misma, y lo que dice otra alma no llama a nadie');

// ---------------------------------------------------------------------------
// 7. FEAT-282 — Lo que se rechaza en un grupo no llena el registro
// ---------------------------------------------------------------------------
{
  const r = reglas.crearRegistroDeRechazos({ tope: 3 });
  const HORA = 3600 * 1000;
  assert.strictEqual(r('g:1', 'L', 0), 'L');
  for (let i = 0; i < 99; i++) assert.strictEqual(r('g:1', 'L', 1), null);
  assert.strictEqual(r('g:1', 'L', HORA), 'L (y 99 iguales desde la última)');
  assert.strictEqual(r('g:1', 'L', 2 * HORA), 'L', 'sin calladas en el medio, no cuenta nada');
  for (const x of ['a', 'b', 'c', 'd']) assert.strictEqual(r(x, x, 0), x, 'alguien nuevo siempre se anota, aunque esté lleno');

  armar('rem', 'ram'); sinPrivacidad = true;
  const lineas = []; const warn = console.warn;
  console.warn = (...x) => lineas.push(x.join(' '));
  const ajeno = { id: 4242, is_bot: false, first_name: 'A', username: 'ajeno' };
  const otroGrupo = { id: -100777, type: 'supergroup', title: 'x' };
  for (let i = 0; i < 50; i++) for (const de of [ajeno, yo]) for (const c of ['rem', 'ram']) await bots[c].handleUpdate({ update_id: ++update, message: { message_id: ++siguiente, date: 1, chat: otroGrupo, from: de, text: 'hola' } });
  // En privado, un desconocido deja una línea por intento, como siempre.
  for (let i = 0; i < 3; i++) await bots.rem.handleUpdate({ update_id: ++update, message: { message_id: ++siguiente, date: 1, chat: { id: 4242, type: 'private' }, from: ajeno, text: 'hola' } });
  console.warn = warn;
  assert.strictEqual(lineas.filter((l) => l.includes('-100777')).length, 2, `una por persona: ${lineas.length}`);
  assert.strictEqual(lineas.filter((l) => l.includes('(private)')).length, 3);
  assert.strictEqual(llamadas.length, 0, 'y no se contesta nada');

  // Abrir y levantar la mesa no es un rechazo, aunque le llegue también a la otra. Lo demás sí deja su línea.
  const enElRegistro = async (hacer) => { const l = []; console.warn = (...x) => l.push(x.join(' ')); try { await hacer(); } finally { console.warn = warn; } return l.filter((x) => x.includes('SEGURIDAD')); };
  const NUEVO = { id: 555000333, is_bot: false, first_name: 'N' };
  const conOtro = (clave) => { const p = PERSONAS[clave]; const b = botMod.createBot({ token: `${p.id}:AAFakeTokenForTestingOnly_DoNotUse`, allowedUserIds: new Set([String(NUEVO.id)]), nombre: clave, vinculo: clave === 'general' ? { tipo: 'servidor', ref: null } : { tipo: 'alma', ref: clave } }); b.botInfo = usuarioDe(clave); b.api.config.use(async () => ({ ok: true, result: true })); return b; };
  const aUno = (b, from, text) => b.handleUpdate({ update_id: ++update, message: { message_id: ++siguiente, date: 1, chat: chatDelGrupo, from, text } });
  const ram = conOtro('ram');
  assert.deepStrictEqual(await enElRegistro(async () => { await aUno(ram, NUEVO, '/mesa@RemBot si @RamBot'); await aUno(ram, usuarioDe('rem'), '🪑 Mesa levantada.'); }), []);
  assert.strictEqual((await enElRegistro(() => aUno(ram, NUEVO, 'hola'))).length, 1);
  assert.strictEqual((await enElRegistro(() => aUno(ram, { id: 777, is_bot: true, first_name: 'Z', username: 'ZBot' }, '🪑 hola'))).length, 1, 'el aviso de un bot de afuera, sí');
  assert.strictEqual((await enElRegistro(() => aUno(ram, { id: 778, is_bot: false, first_name: 'Z' }, '/mesa@RemBot si'))).length, 1, 'el comando de un desconocido, también');
  const general = conOtro('general');
  assert.strictEqual((await enElRegistro(async () => { for (let i = 0; i < 4; i++) await aUno(general, NUEVO, 'hola'); })).length, 4, 'el general anota cada uno, como siempre');
}
console.log('✔ Test 282c: el registro de lo rechazado en un grupo');

botMod.resetRuntimeState();
process.exit(0);
