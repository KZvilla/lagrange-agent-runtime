/**
 * FEAT-269 S2 y S3 — El borrador de una charla, el botón de frenar, el menú y los botones.
 */
import assert from 'node:assert';
import fs from 'node:fs';
import { crearEntorno, FAKE_TOKEN, BOT_ID_PRUEBA } from './harness.js';

crearEntorno();
process.env.TELEGRAM_BOT_TOKEN = FAKE_TOKEN;
const { crearBorrador, colaDelTexto, nuevoIdDeBorrador, TOPE_TEXTO } = await import('../borrador.js');
const { comandosDelMenu, publicarMenu } = await import('../menu.js');
const { replyWithSmartChunks } = await import('../formatter.js');
const botMod = await import('../bot.js');
const queue = await import('../queue.js');
const semilla = (await import('../../mcp-server/almas/semilla.js')).default;
semilla.sembrar('alya', { name: 'Alya', personality: 'Tsundere', language: 'es' });

const USUARIO_OK = '555000111';
const USUARIO_AJENO = '999888777';
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const esperar = async (cond, motivo) => {
  const limite = Date.now() + 4000;
  while (!cond()) {
    if (Date.now() > limite) throw new Error(`no se cumplió a tiempo: ${motivo}`);
    await dormir(5);
  }
};
const diferido = () => { let ok; const promesa = new Promise((r) => { ok = r; }); return { promesa, ok }; };

// ---------------------------------------------------------------------------
// El módulo
// ---------------------------------------------------------------------------
{
  // Una en vuelo a la vez, y de lo del medio sale solo lo último.
  const enviados = [];
  let enVuelo = 0;
  let maximo = 0;
  const b = crearBorrador({ intervaloMs: 20, renovarMs: 5000, enviar: async (t) => { enVuelo++; maximo = Math.max(maximo, enVuelo); enviados.push(t); await dormir(30); enVuelo--; } });
  b.abrir();
  for (const t of ['a', 'ab', 'abc']) b.actualizar(t);
  await dormir(150);
  assert.deepStrictEqual(enviados, ['', 'abc'], 'el primero es «Thinking…» y después solo lo último');
  b.actualizar('abcd'); b.actualizar('   '); b.actualizar('');
  await dormir(100);
  assert.deepStrictEqual(enviados.slice(2), ['abcd'], 'un texto vacío no borra lo mostrado');
  assert.strictEqual(maximo, 1, 'nunca dos llamadas a la vez');
  await b.cerrar();
  b.actualizar('tarde');
  await dormir(60);
  assert.strictEqual(enviados.length, 3, 'cerrado no manda más');

  // Se renueva antes de vencer, también sin texto.
  const latidos = [];
  const c = crearBorrador({ intervaloMs: 5, renovarMs: 30, enviar: async (t) => { latidos.push(t); } });
  c.abrir();
  await dormir(140);
  await c.cerrar();
  const cuantos = latidos.length;
  assert(cuantos >= 3 && latidos.every((t) => t === ''), 'mientras piensa, sigue a la vista');
  await dormir(80);
  assert.strictEqual(latidos.length, cuantos, 'y al cerrar no queda ningún reloj');

  // Un fallo: se apaga, avisa una vez y no insiste.
  let fallos = 0;
  let intentos = 0;
  const d = crearBorrador({ intervaloMs: 5, enviar: async () => { intentos++; throw new Error('429'); }, alFallar: () => { fallos++; throw new Error('el aviso también falla'); } });
  d.abrir();
  await dormir(20);
  d.actualizar('hola');
  await dormir(40);
  assert.deepStrictEqual([intentos, fallos, d.vivo], [1, 1, false], 'un intento, un aviso');
  await d.cerrar();

  // Cerrar espera al que está en vuelo, y con tope.
  const lento = diferido();
  const orden = [];
  const e = crearBorrador({ enviar: async () => { await lento.promesa; orden.push('borrador'); } });
  e.abrir();
  const cierre = e.cerrar().then(() => orden.push('cerrado'));
  setTimeout(lento.ok, 40);
  await cierre;
  assert.deepStrictEqual(orden, ['borrador', 'cerrado'], 'la respuesta sale después del último borrador');
  let abortado = false;
  let avisos = 0;
  const f = crearBorrador({ topeCierreMs: 40, alFallar: () => { avisos++; }, enviar: (_t, s) => new Promise((_ok, no) => s.addEventListener('abort', () => { abortado = true; no(new Error('abortado')); })) });
  f.abrir();
  const t0 = Date.now();
  await f.cerrar();
  await dormir(10);
  assert(Date.now() - t0 < 1000 && abortado && avisos === 0, 'uno colgado se corta al tope, sin avisar un fallo del turno');

  const largo = `${'x'.repeat(TOPE_TEXTO)}🍂fin`;
  assert(colaDelTexto(largo).length <= TOPE_TEXTO && colaDelTexto(largo).startsWith('…') && colaDelTexto(largo).endsWith('🍂fin'), 'de un texto largo se ve el final');
  for (let i = 0; i < 3; i++) assert(!/[\uDC00-\uDFFF]/.test(colaDelTexto(`${'🍂'.repeat(30)}${'a'.repeat(i)}`, 20)[1]), 'sin partir un emoji');
  const ids = [nuevoIdDeBorrador(), nuevoIdDeBorrador()];
  assert(ids.every((n) => Number.isInteger(n) && n > 0 && n < 2 ** 31) && ids[0] !== ids[1], 'cada turno, su id');
}
console.log('✔ Test 269a [FEAT-269]: el borrador manda de a uno, se renueva, falla una vez y cierra en orden');

// ---------------------------------------------------------------------------
// Con el bot
// ---------------------------------------------------------------------------
let falla = null;
let demora = null;
function botDePrueba(opciones = {}) {
  const bot = botMod.createBot({ token: FAKE_TOKEN, allowedUserIds: new Set([USUARIO_OK]), ...opciones });
  const llamadas = [];
  bot.api.config.use(async (prev, method, payload) => {
    llamadas.push({ method, payload });
    if (method === 'sendMessageDraft') {
      if (demora) await demora;
      if (falla) return { ok: false, ...falla };
    }
    if (method === 'sendMessage') return { ok: true, result: { message_id: 500 + llamadas.length, date: 0, chat: { id: 1 }, text: payload.text } };
    return { ok: true, result: true };
  });
  bot.botInfo = { id: Number(BOT_ID_PRUEBA), is_bot: true, first_name: 'test', username: 'test_bot', can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business_account: false, has_main_web_app: false };
  return { bot, llamadas };
}
let updateId = 1;
const mensaje = (text, userId = USUARIO_OK) => ({
  update_id: ++updateId,
  message: { message_id: 1000 + updateId, date: 1, chat: { id: Number(userId), type: 'private' }, from: { id: Number(userId), is_bot: false, first_name: 'T' }, text, ...(text.startsWith('/') ? { entities: [{ type: 'bot_command', offset: 0, length: text.split(/\s/)[0].length }] } : {}) }
});
const frenar = (draft_id, chat = { id: Number(USUARIO_OK), type: 'private' }) => ({ update_id: ++updateId, stopped_message_generation: { chat, draft_id } });
const de = (llamadas, m) => llamadas.filter((l) => l.method === m);
const libre = () => esperar(() => !botMod.carrilOcupado('alma') && queue.getQueueLength('alma') === 0, 'el carril se libera');
const alma = { vinculo: { tipo: 'alma', ref: 'alya' }, nombre: 'alya' };

// 1. Una charla: el borrador reemplaza a los dos mensajes de estado y la terminal sigue recibiendo el texto.
{
  botMod.resetRuntimeState();
  const { bot, llamadas } = botDePrueba(alma);
  const aLaTerminal = [];
  const enVivo = [];
  const baja = botMod.alParcial((_id, t) => aLaTerminal.push(t));
  botMod.usarEjecutoresDePrueba({
    charlar: async ({ opciones }) => {
      enVivo.push(opciones.goEnVivo);
      if (enVivo.length > 1) return { ok: true, clave: 'alya', respuesta: 'Desde la terminal.', aplicadas: [], rechazadas: [] };
      opciones.onTexto('Hola *vos* <b>');
      await dormir(600);
      opciones.onTexto(' y chau\n<alma>\nrecordar: x\n</alma>');
      await dormir(600);
      return { ok: true, clave: 'alya', respuesta: 'Hola *vos* y chau', aplicadas: [], rechazadas: [] };
    }
  });
  try {
    await bot.handleUpdate(mensaje('hola'));
    await esperar(() => de(llamadas, 'sendMessage').length > 0, 'llega la respuesta');
    await libre();
    const borradores = de(llamadas, 'sendMessageDraft').map((l) => l.payload);
    assert.strictEqual(borradores[0].text, '', 'arranca con «Thinking…»');
    assert(borradores.at(-1).text.includes('<b>Alya:</b>') && borradores.at(-1).text.includes('<b>vos</b> &lt;b&gt; y chau'), `con formato y escapado: ${borradores.at(-1).text}`);
    assert(borradores.every((b) => b.can_stop === true && b.draft_id === borradores[0].draft_id && b.chat_id === Number(USUARIO_OK)), 'el mismo borrador, con su botón');
    assert(!borradores.some((b) => /alma>|recordar/.test(b.text)), 'el bloque de memoria no se ve');
    assert.strictEqual(de(llamadas, 'sendMessage').length, 1, 'un solo mensaje: la respuesta, sin «Pensando…»');
    assert.strictEqual(de(llamadas, 'editMessageText').length, 0, 'ni «Completado en»');
    assert(llamadas.map((l) => l.method).lastIndexOf('sendMessageDraft') < llamadas.map((l) => l.method).indexOf('sendMessage'), 'ningún borrador después de la respuesta');
    assert(aLaTerminal.some((t) => t.includes('y chau')), 'la terminal recibió el texto igual');
    // Un turno de la terminal no pide Go en vivo: ella escribe la respuesta entera a su ritmo.
    const antes = llamadas.length;
    await botMod.dispatchCharla({ chat: { id: 'web:terminal', type: 'private' }, reply: async () => ({ message_id: 1 }) }, { clave: 'alya', voz: 'Alya', texto: 'hola' });
    await esperar(() => enVivo.length === 2, 'corre el de la terminal');
    await libre();
    // FEAT-270 — Salvo que lo pida: la terminal sabe si lo va a escribir o a leer en voz alta.
    await botMod.dispatchCharla({ chat: { id: 'web:terminal', type: 'private' }, reply: async () => ({ message_id: 1 }) }, { clave: 'alya', voz: 'Alya', texto: 'hola', enVivo: true });
    await esperar(() => enVivo.length === 3, 'corre el que lo pidió');
    await libre();
    assert.deepStrictEqual(enVivo, [true, false, true], 'Go en vivo donde hay borrador, o si la terminal lo pide');
    assert.strictEqual(llamadas.length, antes, 'y nada salió por Telegram');
  } finally { baja(); botMod.resetRuntimeState(); }
}
console.log('✔ Test 269b [FEAT-269]: la charla se ve en vivo y deja un solo mensaje');

// 2. Si Telegram rechaza el borrador, el turno sigue como antes y sin reintentos.
{
  botMod.resetRuntimeState();
  const { bot, llamadas } = botDePrueba(alma);
  falla = { error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 30 } };
  botMod.usarEjecutoresDePrueba({ charlar: async ({ opciones }) => { opciones.onTexto('hola'); await dormir(700); return { ok: true, clave: 'alya', respuesta: 'Hola.', aplicadas: [], rechazadas: [] }; } });
  try {
    const t0 = Date.now();
    await bot.handleUpdate(mensaje('hola'));
    await esperar(() => de(llamadas, 'sendMessage').some((l) => l.payload.text.includes('Hola.')), 'llega la respuesta');
    await libre();
    assert.strictEqual(de(llamadas, 'sendMessageDraft').length, 1, 'un borrador y no insiste');
    assert(Date.now() - t0 < 3000, 'sin esperar el retry_after');
    assert(de(llamadas, 'sendMessage')[0].payload.text.includes('Pensando'), 'aparece el mensaje de estado');
    assert(de(llamadas, 'editMessageText').some((l) => /Completado/.test(l.payload.text)), 'y se cierra como siempre');
  } finally { falla = null; botMod.resetRuntimeState(); }
}
console.log('✔ Test 269c [FEAT-269]: sin borradores, el mensaje de estado de siempre');

// 3. Frenar: solo ese turno, solo su dueño, solo el borrador de ahora.
{
  botMod.resetRuntimeState();
  const { bot, llamadas } = botDePrueba(alma);
  const vueltas = [];
  botMod.usarEjecutoresDePrueba({
    charlar: ({ texto, opciones }) => new Promise((ok) => {
      vueltas.push(texto);
      opciones.onSpawn(() => { ok({ ok: false, cancelled: true }); return true; });
      if (texto === 'segundo') ok({ ok: true, clave: 'alya', respuesta: 'Segunda.', aplicadas: [], rechazadas: [] });
    })
  });
  const avisos = [];
  const warn = console.warn;
  console.warn = (...a) => avisos.push(a.join(' '));
  try {
    await bot.handleUpdate(mensaje('primero'));
    await esperar(() => de(llamadas, 'sendMessageDraft').length > 0 && vueltas.length === 1, 'el primero arranca');
    await bot.handleUpdate(mensaje('segundo'));
    assert(de(llamadas, 'sendMessage')[0].payload.text.includes('otra charla en curso'), 'con otra delante, el aviso de cola sigue');
    const id = de(llamadas, 'sendMessageDraft')[0].payload.draft_id;

    await bot.handleUpdate(frenar(id, { id: Number(USUARIO_AJENO), type: 'private' }));
    await bot.handleUpdate(frenar(id, { id: Number(USUARIO_OK), type: 'group' }));
    assert.strictEqual(avisos.filter((a) => a.includes('Pedido de frenar descartado')).length, 2, 'lo ajeno queda en el log de seguridad');
    await bot.handleUpdate(frenar(id + 12345));
    assert(botMod.carrilOcupado('alma') && vueltas.length === 1, 'ni otro usuario, ni un grupo, ni otro borrador cortan nada');

    await bot.handleUpdate(frenar(id));
    await esperar(() => de(llamadas, 'sendMessage').some((l) => l.payload.text.includes('Charla con Alya cancelada')), 'se corta y lo dice');
    await esperar(() => de(llamadas, 'sendMessage').some((l) => l.payload.text.includes('Segunda.')), 'la que esperaba corre igual');
    await libre();
    const antes = llamadas.length;
    await bot.handleUpdate(frenar(id));
    assert.strictEqual(llamadas.length, antes, 'frenar otra vez un turno terminado no hace nada');
  } finally { console.warn = warn; botMod.resetRuntimeState(); }
}
console.log('✔ Test 269d [FEAT-269]: frenar corta solo ese turno y solo para su dueño');

// 3b. El botón corta desde que aparece, también con un cierre de hilo o una charla delante.
{
  botMod.resetRuntimeState();
  const { bot, llamadas } = botDePrueba(alma);
  let corrio = 0;
  let tocado = false;
  bot.api.config.use(async (prev, method, payload, signal) => {
    // Frenar en el instante en que Telegram recibe el primer borrador.
    if (method === 'sendMessageDraft' && !tocado) { tocado = true; await bot.handleUpdate(frenar(payload.draft_id)); }
    return prev(method, payload, signal);
  });
  botMod.usarEjecutoresDePrueba({ charlar: ({ opciones }) => new Promise((ok) => {
    corrio++;
    const mirar = setInterval(() => { if (opciones.cancelado()) { clearInterval(mirar); ok({ ok: false, cancelled: true }); } }, 5);
  }) });
  try {
    await bot.handleUpdate(mensaje('hola'));
    await esperar(() => de(llamadas, 'sendMessage').some((l) => l.payload.text.includes('cancelada')), 'el primer toque ya corta');
    await libre();
    assert(tocado && corrio <= 1);
  } finally { botMod.resetRuntimeState(); }
}

// 3b-bis. Si el corte no pudo ser, el botón sigue valiendo.
{
  botMod.resetRuntimeState();
  const tareas = await import('../tareas.js');
  const { bot, llamadas } = botDePrueba(alma);
  botMod.usarEjecutoresDePrueba({ charlar: ({ opciones }) => new Promise((ok) => { opciones.onSpawn(() => { ok({ ok: false, cancelled: true }); return true; }); }) });
  try {
    await bot.handleUpdate(mensaje('hola'));
    await esperar(() => de(llamadas, 'sendMessageDraft').length > 0, 'arranca');
    const id = de(llamadas, 'sendMessageDraft')[0].payload.draft_id;
    const t = tareas.listar({ sujeto: 'alma:alya' }).at(-1);
    // La tarea figura cerrada por un instante: `cancelarTarea` contesta que no.
    const real = t.estado;
    tareas.obtener(t.id).estado = 'ok';
    const seVe = tareas.obtener(t.id).estado === 'ok';
    await bot.handleUpdate(frenar(id));
    assert(seVe && botMod.carrilOcupado('alma'), 'el primer toque no pudo cortar');
    tareas.obtener(t.id).estado = real;
    await bot.handleUpdate(frenar(id));
    await esperar(() => de(llamadas, 'sendMessage').some((l) => l.payload.text.includes('cancelada')), 'el segundo toque sí');
    await libre();
  } finally { botMod.resetRuntimeState(); }
}

// 3c. El borrador se saltea `autoRetry`; lo demás no.
{
  const bot = botMod.createBot({ token: FAKE_TOKEN, allowedUserIds: new Set([USUARIO_OK]) });
  const [reintentos] = bot.api.config.installedTransformers();
  const veces = async (metodo) => {
    let n = 0;
    await reintentos(async () => { n++; return n === 1 ? { ok: false, error_code: 429, description: 'x', parameters: { retry_after: 0.05 } } : { ok: true, result: true }; }, metodo, {});
    return n;
  };
  assert.strictEqual(await veces('sendMessageDraft'), 1, 'un borrador no se reintenta');
  assert.strictEqual(await veces('sendMessage'), 2, 'un mensaje sí, como siempre');
}
console.log('✔ Test 269h [FEAT-269]: frenar vale desde el primer borrador, y los borradores no se reintentan');

// 4. Un borrador lento no llega después de la respuesta, y un error del turno también lo cierra.
{
  botMod.resetRuntimeState();
  const { bot, llamadas } = botDePrueba(alma);
  const lento = diferido();
  demora = lento.promesa;
  botMod.usarEjecutoresDePrueba({ charlar: async () => ({ ok: true, clave: 'alya', respuesta: 'Rápida.', aplicadas: [], rechazadas: [] }) });
  try {
    await bot.handleUpdate(mensaje('hola'));
    await dormir(120);
    assert.strictEqual(de(llamadas, 'sendMessage').length, 0, 'la respuesta espera al borrador en vuelo');
    lento.ok();
    demora = null;
    await esperar(() => de(llamadas, 'sendMessage').length === 1, 'y sale después');
    await libre();
    botMod.usarEjecutoresDePrueba({ charlar: async () => { throw new Error('se rompió'); } });
    await bot.handleUpdate(mensaje('otra'));
    await esperar(() => de(llamadas, 'sendMessage').some((l) => l.payload.text.includes('se rompió')), 'el error llega');
    await libre();
    const id = de(llamadas, 'sendMessageDraft').at(-1).payload.draft_id;
    const antes = llamadas.length;
    await bot.handleUpdate(frenar(id));
    assert.strictEqual(llamadas.length, antes, 'y su borrador quedó cerrado');
  } finally { demora = null; botMod.resetRuntimeState(); }
}
console.log('✔ Test 269e [FEAT-269]: el borrador se cierra antes de la respuesta y también con un error');

// 5. Apagado con `almas_en_vivo: false`.
{
  botMod.resetRuntimeState();
  const os = await import('node:os');
  const path = await import('node:path');
  const casa = path.join(os.homedir(), '.claude');
  const archivo = path.join(casa, 'antigravity.json');
  assert(/lagrange-home-/.test(os.homedir()), `el home del test es falso: ${os.homedir()}`);
  const previo = fs.existsSync(archivo) ? fs.readFileSync(archivo) : null;
  fs.mkdirSync(casa, { recursive: true });
  fs.writeFileSync(archivo, JSON.stringify({ almas_en_vivo: false }));
  const { bot, llamadas } = botDePrueba(alma);
  botMod.usarEjecutoresDePrueba({ charlar: async () => ({ ok: true, clave: 'alya', respuesta: 'Hola.', aplicadas: [], rechazadas: [] }) });
  try {
    await bot.handleUpdate(mensaje('hola'));
    await esperar(() => de(llamadas, 'sendMessage').length === 2, 'los dos mensajes de siempre');
    await libre();
    assert.strictEqual(de(llamadas, 'sendMessageDraft').length, 0, 'sin borradores');
    assert(de(llamadas, 'sendMessage')[0].payload.text.includes('Pensando'));
  } finally {
    if (previo) fs.writeFileSync(archivo, previo); else fs.rmSync(archivo, { force: true });
    botMod.resetRuntimeState();
  }
}
console.log('✔ Test 269f [FEAT-269]: `almas_en_vivo: false` vuelve a lo de antes');

// ---------------------------------------------------------------------------
// S3
// ---------------------------------------------------------------------------
{
  const fuente = fs.readFileSync(new URL('../bot.js', import.meta.url), 'utf8');
  for (const vinculo of [{ tipo: 'servidor', ref: null }, { tipo: 'alma', ref: 'alya' }]) {
    const lista = comandosDelMenu(vinculo);
    assert(lista.length <= 100 && new Set(lista.map((c) => c.command)).size === lista.length);
    for (const c of lista) {
      assert.match(c.command, /^[a-z0-9_]{1,32}$/);
      assert(c.description.length >= 1 && c.description.length <= 256);
      const atendido = vinculo.tipo === 'alma'
        ? new RegExp(`comando === '${c.command}'`).test(fuente)
        : new RegExp(`bot\\.command\\((\\[[^\\]]*)?'${c.command}'`).test(fuente);
      assert(atendido, `/${c.command} del menú de ${vinculo.tipo} lo atiende el bot`);
    }
  }
  const pedidos = [];
  assert.strictEqual(await publicarMenu({ setMyCommands: async (...a) => { pedidos.push(a); } }, { tipo: 'alma' }), true);
  assert.deepStrictEqual(pedidos[0][1], { scope: { type: 'all_private_chats' } });
  let avisado = 0;
  assert.strictEqual(await publicarMenu({ setMyCommands: async () => { throw new Error('x'); } }, null, { avisar: () => { avisado++; } }), false);
  assert.strictEqual(avisado, 1, 'un menú que falla se avisa y no lanza');

  const enviados = [];
  await replyWithSmartChunks({ reply: async (t, e) => { enviados.push(e); return { message_id: 1 }; } }, `${'línea\n'.repeat(1500)}`, { reply_markup: 'T' }, { protect_content: true });
  assert(enviados.length > 1 && enviados.every((e) => e.protect_content === true), 'todos los trozos protegidos');
  assert.strictEqual(enviados.filter((e) => e.reply_markup).length, 1, 'el teclado, solo en el último');

  const { bot, llamadas } = botDePrueba();
  await bot.handleUpdate(mensaje('/logs 5'));
  await bot.handleUpdate(mensaje('/diff'));
  const salidas = de(llamadas, 'sendMessage');
  assert(salidas.length >= 2 && salidas.every((l) => l.payload.protect_content === true), '/logs y /diff salen protegidos');

  // El botón de copiar, con la ruta que quedó y solo si entra.
  const adjuntar = async (file_name) => {
    const real = globalThis.fetch;
    globalThis.fetch = async () => new Response('hola');
    const { bot: b, llamadas: ll } = botDePrueba();
    b.api.config.use(async (prev, method, payload, signal) => (method === 'getFile' ? { ok: true, result: { file_id: 'f', file_unique_id: 'u', file_path: 'documents/x.txt' } } : prev(method, payload, signal)));
    try {
      const u = mensaje('x');
      delete u.message.text;
      u.message.document = { file_id: 'f', file_unique_id: 'u', file_name, mime_type: 'text/plain', file_size: 4 };
      await b.handleUpdate(u);
      return de(ll, 'sendMessage').at(-1).payload;
    } finally { globalThis.fetch = real; }
  };
  const corto = await adjuntar('nota.txt');
  const copiar = corto.reply_markup?.inline_keyboard?.[0]?.[0]?.copy_text?.text;
  assert(copiar && fs.existsSync(copiar) && corto.text.includes('Guardado'), `copia la ruta real: ${JSON.stringify(corto).slice(0, 300)}`);
  // Una ruta de más de 256 no entra en el botón: se manda igual, sin él.
  const previo = process.env.TELEGRAM_BRIDGE_DATA_DIR;
  const hondo = (await import('node:path')).join(previo, ...Array.from({ length: 5 }, (_, i) => `${i}`.repeat(50)));
  fs.mkdirSync(hondo, { recursive: true });
  process.env.TELEGRAM_BRIDGE_DATA_DIR = hondo;
  try {
    const largo = await adjuntar('nota.txt');
    assert(largo.text.includes('Guardado') && largo.text.length > 256 && !largo.reply_markup, `sin botón: ${largo.text.length}`);
  } finally { process.env.TELEGRAM_BRIDGE_DATA_DIR = previo; }
  assert(/\.text\('✅ Ejecutar cambios', `exec_plan:\$\{result\.conversationId\}`\)\.success\(\)/.test(fuente) && /\.text\('❌ Descartar', `drop_plan:\$\{result\.conversationId\}`\)\.danger\(\)/.test(fuente), 'verde y rojo en el plan');
  assert.strictEqual((fuente.match(/rc_stop:[^\n]*\)\.danger\(\)/g) || []).length, 4, 'y rojo en los cuatro de detener');
}
console.log('✔ Test 269g [FEAT-269]: el menú, los botones y lo protegido');
process.exit(0);
