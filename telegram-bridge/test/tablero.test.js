import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crearEntorno, FAKE_TOKEN, BOT_ID_PRUEBA, tg, registrarTemporal } from './harness.js';

const { stateFile: TEST_STATE_FILE } = crearEntorno();
const { resolveAgyBin, getAgyStatus, loadPolicy, resolveWorkspace, resolveExtraDirs } = await import('../executor.js');
const { formatElapsed } = await import('../formatter.js');
const state = await import('../state.js');
const queue = await import('../queue.js');
const claudeLauncher = await import('../claude-launcher.js');

process.env.TELEGRAM_BOT_TOKEN = FAKE_TOKEN;
const {
  createBot, resetRuntimeState, avisoDeDespacho, buildWorkspacesKeyboard,
  buildStopMessageAndKeyboard, armarPromptDeReaccion, ALLOWED_UPDATES, iniciarPolling
} = await import('../bot.js');

const testChatId = 999999999;

// El archivo corre en su propio proceso: la sección de almas ya no deja `alya`
// creada. Se siembra una vez para todo el archivo y se limpia al salir.
const semillaTablero = (await import('../../mcp-server/almas/semilla.js')).default;
const almasDirTablero = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-tablero-almas-'));
process.env.LAGRANGE_ALMAS_DIR = almasDirTablero;
semillaTablero.sembrar('alya', { name: 'Alya', personality: 'Tsundere', language: 'es' });
process.once('exit', () => { try { fs.rmSync(almasDirTablero, { recursive: true, force: true }); } catch {} });

const USUARIO_OK = '555000111';
const USUARIO_AJENO = '999888777';

/**
 * Construye un bot cuyas llamadas a la API se capturan en lugar de salir a la
 * red. Un transformer que no llama a `prev` corta la petición en seco.
 */
function botDePrueba({ allowedUserIds = new Set([USUARIO_OK]), logFile, ahora } = {}) {
  const bot = createBot({ token: FAKE_TOKEN, allowedUserIds, logFile, ahora });
  const llamadas = [];
  bot.api.config.use(async (prev, method, payload) => {
    llamadas.push({ method, payload });
    if (method === 'sendMessage') {
      return { ok: true, result: { message_id: llamadas.length, date: 0, chat: { id: 1 }, text: payload.text } };
    }
    return { ok: true, result: true };
  });
  bot.botInfo = {
    id: Number(BOT_ID_PRUEBA), is_bot: true, first_name: 'test', username: 'test_bot',
    can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false,
    can_connect_to_business_account: false, has_main_web_app: false
  };
  return { bot, llamadas };
}

function updateDeTexto({ userId, chatId = userId, chatType = 'private', text = 'hola', updateId = 1 }) {
  return {
    update_id: updateId,
    message: {
      message_id: 100 + updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: Number(chatId), type: chatType, title: chatType === 'private' ? undefined : 'Grupo' },
      from: { id: Number(userId), is_bot: false, first_name: 'Test' },
      text
    }
  };
}
const { execFileSync: execFileSyncReal } = await import('node:child_process');
const DENY_POR_DEFECTO = ['.env*', '**/*.key', '**/*.pem'];

/** Repo git real en un temporal, con identidad propia: sin ella `commit` falla en CI. */
function repoDeLectura() {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-lectura-')));
  const g = (...args) => execFileSyncReal('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  execFileSyncReal('git', ['init', '-q', repo], { stdio: 'ignore' });
  g('config', 'user.email', 'test@example.com');
  g('config', 'user.name', 'Test');
  g('config', 'commit.gpgsign', 'false');
  return { repo, g };
}

function comandoDe(text, updateId, userId = USUARIO_OK) {
  const cmd = text.split(/\s/)[0];
  return {
    update_id: updateId,
    message: {
      message_id: 1000 + updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: Number(userId), type: 'private' },
      from: { id: Number(userId), is_bot: false, first_name: 'Test' },
      text,
      entities: [{ type: 'bot_command', offset: 0, length: cmd.length }]
    }
  };
}

const textosEnviados = (llamadas) => llamadas.filter((c) => c.method === 'sendMessage').map((c) => c.payload.text).join('\n');
const updateDeReaccion = ({
  userId = USUARIO_OK,
  chatId = userId,
  chatType = 'private',
  messageId,
  oldReaction = [],
  newReaction = [],
  updateId
}) => ({
  update_id: updateId,
  message_reaction: {
    chat: { id: Number(chatId), type: chatType, title: chatType === 'private' ? undefined : 'Grupo' },
    message_id: messageId,
    user: { id: Number(userId), is_bot: false, first_name: 'Test' },
    date: Math.floor(Date.now() / 1000),
    old_reaction: oldReaction,
    new_reaction: newReaction
  }
});

const emoji = (valor) => ({ type: 'emoji', emoji: valor });
// Test 108 [BE-192]: un turno de un alma no lleva el tablero, lo que escriba de él no
// se aplica ni se cuenta, y en vivo no se asoma.
{
  const botMod = await import('../bot.js');
  const queue = await import('../queue.js');
  const tareas = await import('../tareas.js');
  const { textoVisibleEnVivo, crearAcumuladorParcial, MARCADORES_ALMA } = await import('../parcial.js');
  const semilla = (await import('../../mcp-server/almas/semilla.js')).default;
  botMod.resetRuntimeState();
  tareas.reiniciarParaTests();
  try { fs.rmSync(tareas.rutaTareas(), { force: true }); } catch {}
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-almas-sin-tablero-'));
  const previo = process.env.LAGRANGE_ALMAS_DIR;
  process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
  semilla.sembrar('alya', { name: 'Alya', personality: 'Tsundere', language: 'es' });
  try {
    const tarjeta = tareas.crearTarjeta({ titulo: 'Charlar del plan', pedido: 'x', sujeto: { tipo: 'alma', clave: 'alya', voz: 'Alya' } }).tarea;
    const pedidos = [];
    botMod.usarEjecutoresDePrueba({
      charlar: async ({ clave, opciones }) => {
        pedidos.push(opciones);
        // Un módulo viejo que todavía devolviera operaciones: el bot no las mira.
        return { ok: true, clave, respuesta: 'Listo.', aplicadas: [{ tipo: 'agregar' }], rechazadas: [], tablero: { operaciones: [{ tipo: 'nota', tarjeta: tarjeta.id, texto: 'x' }], sobrantes: 0 } };
      }
    });
    const enviados = [];
    const ctxTg = { chat: { id: Number(USUARIO_OK), type: 'private' }, reply: async (texto) => { enviados.push(texto); return { message_id: enviados.length }; } };
    await botMod.dispatchCharla(ctxTg, { clave: 'alya', voz: 'Alya', texto: 'armemos el plan' });
    const limite = Date.now() + 3000;
    while (botMod.carrilOcupado('alma') || queue.getQueueLength('alma')) {
      if (Date.now() > limite) throw new Error('Test 108: el turno no terminó');
      await new Promise((r) => setTimeout(r, 5));
    }
    assert(!('tablero' in pedidos[0]), 'el turno no lleva el resumen');
    const turno = tareas.listar({ sujeto: 'alma:alya' }).filter((t) => t.carril === 'alma').at(-1);
    assert(turno.memoria.recordo === 1 && !('tablero' in turno.memoria), JSON.stringify(turno.memoria));
    assert.strictEqual((tareas.obtener(tarjeta.id).notas || []).length, 0, 'ninguna nota se aplica');
    const rutaDiario = path.join(process.env.LAGRANGE_ALMAS_DIR, 'alya', 'diario.jsonl');
    assert(!fs.existsSync(rutaDiario) || !/"tablero:/.test(fs.readFileSync(rutaDiario, 'utf8')), 'ni se anota en el diario');
    const pie = enviados.join('\n');
    assert(/🧠 recordó 1/.test(pie) && !/tablero|📋/.test(pie), pie);
    assert(!/tablero/.test(botMod.pieDeMemoria({ aplicadas: [], bloqueado: ['memoria'], rechazadas: [] })), 'el aviso del hilo con contenido de afuera tampoco lo nombra');

    // En vivo: ningún bloque se asoma.
    const vis = (t) => textoVisibleEnVivo(t, MARCADORES_ALMA);
    assert.strictEqual(vis('Hola.\n<tablero><propuesta>'), 'Hola.\n');
    assert.strictEqual(vis('Hola.\n<Tablero>\n<p'), 'Hola.\n', 'también con mayúscula');
    assert.strictEqual(vis('Hola.\n<alma>\nrecordar: x\n</alma>\n<tablero>'), 'Hola.\n', 'corta en el primero de los dos');
    assert.strictEqual(vis('Hola <tab'), 'Hola ', 'retiene el prefijo de <tablero>');
    assert.strictEqual(vis('Hola <Tab'), 'Hola ', 'y con mayúscula');
    assert.strictEqual(vis('Hola <al'), 'Hola ', 'y el de <alma>');
    assert.strictEqual(vis('Hola <t'), 'Hola ', 'y uno corto');
    assert.strictEqual(vis('Hola <b>'), 'Hola <b>', 'lo demás pasa');
    assert.strictEqual(textoVisibleEnVivo('a<alma>b', '<alma>'), 'a', 'un marcador suelto sigue funcionando');
    // Un sub-bloque suelto: partido se retiene, y al cerrarse lo que sigue se ve.
    assert.strictEqual(vis('Uno. <nota tarj'), 'Uno. ');
    assert.strictEqual(vis('Uno. <nota tarjeta="t_a">sec'), 'Uno. ');
    for (const parte of ['<nota', '<nota ', '<propuesta par', '<propuesta para ', '<propuesta para = "yo">x']) assert.strictEqual(vis(`Uno. ${parte}`), 'Uno. ', `retiene «${parte}»`);
    assert(/^Uno\.\s+Dos$/.test(vis('Uno. <nota tarjeta="t_a">sec</nota>\nDos')), vis('Uno. <nota tarjeta="t_a">sec</nota>\nDos'));
    assert.strictEqual(vis('tomá nota de <notas>'), 'tomá nota de <notas>', 'la prosa no se toca');
    assert(/^Hola\.\s+Sigo acá\.$/.test(vis('Hola.\n<nota tarjeta="t_a">\n<alma>\nrecordar: x\n</alma>\n</nota>\nSigo acá.')), 'un <alma> dentro de una nota cerrada no congela el resto');
    const t0 = Date.now();
    vis(`<nota${' '.repeat(32000)}!`);
    assert(Date.now() - t0 < 200, `una tira de espacios no frena el texto en vivo: ${Date.now() - t0} ms`);
    const correr = async (pedazos) => {
      const publicados = [];
      const acum = crearAcumuladorParcial({ marcador: MARCADORES_ALMA, publicar: (t) => publicados.push(t), intervaloCortoMs: 0 });
      for (const pedazo of pedazos) { acum.agregar(pedazo); await new Promise((r) => setTimeout(r, 3)); }
      await new Promise((r) => setTimeout(r, 30));
      acum.cerrar();
      return publicados;
    };
    const a = await correr(['Te propongo', ' algo.\n<ta', 'blero>\n<propuesta>\nsecreto\n']);
    assert(a.length && a.every((t) => !t.includes('<ta') && !t.includes('secreto')), JSON.stringify(a));
    const b = await correr(['Mirá.\n<no', 'ta tarjeta="t_', 'a">secreto</no', 'ta>\nSigo acá.']);
    assert(b.every((t) => !/<no|secreto/.test(t)) && /Sigo acá\.$/.test(b.at(-1)), JSON.stringify(b));
  } finally {
    botMod.resetRuntimeState();
    tareas.reiniciarParaTests();
    if (previo === undefined) delete process.env.LAGRANGE_ALMAS_DIR; else process.env.LAGRANGE_ALMAS_DIR = previo;
    fs.rmSync(raiz, { recursive: true, force: true });
  }
}
console.log('✔ Test 108 [BE-192]: un alma no ve el tablero ni escribe en él');

// Test 113 [FEAT-065]: un adjunto se guarda y lo que viaja es la ruta. Con pie
// de foto abre una tarjeta en Por hacer; sin pie, contesta la ruta. Un
// ejecutable se rechaza y no toca el disco, y lo grande ni se descarga.
{
  const tareas = await import('../tareas.js');
  const adjuntos = await import('../adjuntos.js');
  const dataPrevio = process.env.TELEGRAM_BRIDGE_DATA_DIR;
  const datos = fs.mkdtempSync(path.join(os.tmpdir(), 'adjuntos-bot-'));
  process.env.TELEGRAM_BRIDGE_DATA_DIR = datos;
  const dir = adjuntos.dirAdjuntos();

  const fetchOriginal = globalThis.fetch;
  let descargas = 0;
  globalThis.fetch = async (url) => {
    descargas++;
    assert(!String(url).includes(' '), 'la URL de descarga es limpia');
    return { ok: true, arrayBuffer: async () => new TextEncoder().encode('contenido del log').buffer };
  };

  try {
    tareas.reiniciarParaTests();
    // El archivo de tareas trae tarjetas de tests anteriores: se mide el delta.
    const porHacer = () => tareas.listar().filter((t) => t.estado === tareas.POR_HACER);
    const porHacerAntes = porHacer().length;
    const { bot, llamadas } = botDePrueba();
    resetRuntimeState();

    // getFile lo resuelve el transformer del harness: se le da un File real.
    let fileSize = 100;
    let filePath = 'documents/file_1.txt';
    let pedidos = [];
    bot.api.config.use(async (prev, method, payload) => {
      if (method === 'getFile') {
        pedidos.push(payload.file_id);
        return { ok: true, result: { file_id: payload.file_id, file_unique_id: 'xu', file_size: fileSize, file_path: filePath } };
      }
      return prev(method, payload);
    });

    const base = (extra, updateId) => ({
      update_id: updateId,
      message: {
        message_id: 900 + updateId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: Number(USUARIO_OK), type: 'private' },
        from: { id: Number(USUARIO_OK), is_bot: false, first_name: 'Test' },
        ...extra
      }
    });
    const ultimo = () => llamadas[llamadas.length - 1].payload.text;

    // 1. Documento con pie → tarjeta en Por hacer.
    await bot.handleUpdate(base({
      document: { file_id: 'd1', file_unique_id: 'd1u', file_name: 'salida.log' },
      caption: 'Revisá este error de arranque'
    }, 20));
    assert.strictEqual(porHacer().length, porHacerAntes + 1, 'se creó una tarjeta');
    const tarjeta = porHacer()[porHacer().length - 1];
    assert.strictEqual(tarjeta.titulo, 'Revisá este error de arranque');
    assert.strictEqual(tarjeta.origen, 'telegram', 'la tarjeta sabe que nació en Telegram');
    assert(tarjeta.pedido.includes('Adjunto: '), 'el pedido lleva la ruta');
    assert(tarjeta.pedido.includes('Revisá este error de arranque'), 'y el pie entero');
    assert.strictEqual(tarjeta.sujeto, null, 'queda sin asignar: la asigna el usuario');
    const guardados = fs.readdirSync(dir);
    assert.strictEqual(guardados.length, 1, 'hay un archivo en disco');
    assert(guardados[0].endsWith('-salida.log'), `el nombre conserva el original: ${guardados[0]}`);
    assert(tarjeta.pedido.includes(guardados[0]), 'la ruta del pedido es la del archivo guardado');
    assert(ultimo().includes('Por hacer'), 'la respuesta dice dónde quedó');
    assert.deepStrictEqual(pedidos, ['d1'], 'se pidió el file_id del documento, explícito');

    // 2. Foto sin pie → se guarda y se contesta la ruta, sin tarjeta.
    filePath = 'photos/file_2.jpg';
    pedidos = [];
    // Dos tamaños: el bot tiene que pedir el GRANDE, no el primero.
    await bot.handleUpdate(base({ photo: [
      { file_id: 'p1-chica', file_unique_id: 'p1u', width: 10, height: 10 },
      { file_id: 'p1-grande', file_unique_id: 'p2u', width: 800, height: 600 }
    ] }, 21));
    assert.deepStrictEqual(pedidos, ['p1-grande'], 'de una foto se pide el tamaño más grande');
    assert.strictEqual(porHacer().length, porHacerAntes + 1, 'sin pie no se crea tarjeta');
    assert.strictEqual(fs.readdirSync(dir).length, 2, 'pero el archivo se guarda igual');
    assert(fs.readdirSync(dir).some((f) => f.endsWith('.jpg')), 'la foto se guarda como jpg');
    assert(ultimo().includes('Guardado'), 'la respuesta confirma');

    // 3. Ejecutable → rechazo, y NADA en disco.
    const antes = fs.readdirSync(dir).length;
    filePath = 'documents/file_3.exe';
    await bot.handleUpdate(base({ document: { file_id: 'd3', file_unique_id: 'd3u', file_name: 'instalador.exe' } }, 22));
    assert.strictEqual(fs.readdirSync(dir).length, antes, 'un ejecutable no llega al disco');
    assert(ultimo().includes('Nada ejecutable'), `el rechazo lo explica: ${ultimo()}`);

    // 4. Demasiado grande → se rechaza ANTES de descargar.
    const descargasAntes = descargas;
    fileSize = adjuntos.TOPE_ARCHIVO_BYTES + 1;
    filePath = 'documents/file_4.txt';
    await bot.handleUpdate(base({ document: { file_id: 'd4', file_unique_id: 'd4u', file_name: 'enorme.txt' } }, 23));
    assert.strictEqual(descargas, descargasAntes, 'no se descargó nada');
    assert(ultimo().includes('MB'), 'el rechazo menciona el tope');

    resetRuntimeState();
    tareas.reiniciarParaTests();
  } finally {
    globalThis.fetch = fetchOriginal;
    if (dataPrevio === undefined) delete process.env.TELEGRAM_BRIDGE_DATA_DIR;
    else process.env.TELEGRAM_BRIDGE_DATA_DIR = dataPrevio;
    fs.rmSync(datos, { recursive: true, force: true });
  }
}
console.log('✔ Test 113 [FEAT-065]: adjuntos entrantes guardados, con tarjeta y con rechazos');

// Test 114 [FEAT-060]: el reloj dispara de verdad. Carril propio, hilo fresco
// obligatorio para un alma, modelo congelado y silencio respetado.
{
  const botMod = await import('../bot.js');
  const prog = await import('../programaciones.js');
  const tareas = await import('../tareas.js');
  const cola = await import('../queue.js');
  botDePrueba();
  botMod.resetRuntimeState();
  prog.reiniciarParaTests();
  for (const p of prog.listar()) prog.borrar(p.id);

  const f = (y, mes, d, h = 0, min = 0) => new Date(y, mes - 1, d, h, min, 0, 0);
  const esperarVacio = async (carril) => {
    const limite = Date.now() + 3000;
    while (Date.now() < limite && (cola.getQueueLength(carril) > 0 || botMod.carrilOcupado(carril))) {
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  let recibido = null;
  botMod.usarEjecutoresDePrueba({
    charlar: async (args) => {
      recibido = args;
      return { ok: true, respuesta: args.texto.includes('[SILENCIO]') ? '[SILENCIO]' : 'todo en orden', aplicadas: [], rechazadas: [] };
    }
  });

  try {
    // 1. Una programación de alma, vencida, con modelo congelado.
    const { programacion } = prog.crear({
      titulo: 'guardia', pedido: 'mirá el repo', sujeto: { tipo: 'alma', clave: 'alya', voz: 'Alya' },
      horario: 'cada 2h', modelo: 'gemini-3.8-flash', esfuerzo: 'high',
      ahora: () => f(2026, 9, 17, 10, 0)
    });

    const r = await botMod.pasoDelReloj({ ahora: () => f(2026, 9, 17, 12, 0) });
    assert.strictEqual(r.disparadas, 1, 'el reloj disparó la vencida');
    await esperarVacio('programado');

    assert(recibido, 'el ejecutor de charla recibió el turno');
    assert.strictEqual(recibido.opciones.fresco, true, 'un trabajo programado SIEMPRE abre hilo nuevo');
    assert.strictEqual(recibido.opciones.model, 'gemini-3.8-flash', 'usa el modelo congelado, no el global');
    assert.strictEqual(recibido.opciones.effort, 'high', 'y el esfuerzo congelado');

    // Fue al carril propio, no al de las charlas del usuario.
    const registrada = tareas.listar().find((t) => t.pedido === 'mirá el repo');
    assert(registrada, 'quedó en el registro de tareas');
    assert.strictEqual(registrada.carril, 'programado', 'corrió por el carril del reloj');
    // FEAT-066 — Y recuerda qué programación la disparó.
    assert.strictEqual(registrada.programado, programacion.id, 'la tarea guarda el id de su programación');

    // El disparo quedó anotado y la próxima se recalculó hacia adelante.
    const despues = prog.obtener(programacion.id);
    assert.strictEqual(despues.disparos, 1);
    assert(new Date(despues.proxima) > f(2026, 9, 17, 12, 0), 'la próxima es futura');

    // 2. Antes de la hora no dispara nada.
    const nada = await botMod.pasoDelReloj({ ahora: () => f(2026, 9, 17, 12, 30) });
    assert.strictEqual(nada.disparadas, 0, 'sin vencidas no dispara');

    // 3. Con la consola web apagada el resultado va a Telegram, no revienta.
    //    `canalWeb` es null salvo que BRIDGE_WEB=1, que es lo normal.
    const llamadasTg = [];
    const { bot: bot2 } = botDePrueba();
    bot2.api.config.use(async (prev, method, payload) => { llamadasTg.push({ method, payload }); return prev(method, payload); });
    prog.activar(programacion.id, true, { ahora: () => f(2026, 9, 18, 10, 0) });
    recibido = null;
    const conWebApagada = await botMod.pasoDelReloj({ ahora: () => f(2026, 9, 18, 23, 0) });
    assert.strictEqual(conWebApagada.disparadas, 1, 'dispara igual sin consola web');
    await esperarVacio('programado');
    assert(recibido, 'y llegó al ejecutor');

    // 4. Los dos hallazgos BLOCKER de la auditoría, fijados.
    //    a) un trabajo programado no se queda con el hilo del alma;
    //    b) no le deja el chat en modo charla al usuario.
    assert.strictEqual(recibido.opciones.aislado, true, 'el turno programado corre aislado: no registra el hilo');
    const { getModoCharla, limpiarModoCharla } = await import('../state.js');
    // Se parte de un chat limpio para que lo que se mida sea ESTE disparo.
    limpiarModoCharla(tg(Number(USUARIO_OK)));
    recibido = null;
    prog.activar(programacion.id, true, { ahora: () => f(2026, 9, 17, 12, 30) });
    await botMod.pasoDelReloj({ ahora: () => f(2026, 9, 17, 15, 0) });
    await esperarVacio('programado');
    assert(recibido, 'el segundo disparo también llegó al ejecutor');
    assert(!getModoCharla(tg(Number(USUARIO_OK))), 'un trabajo programado NO deja el chat del usuario en modo charla');

    // c) el resultado real llega a la programación, no solo el despacho.
    //    Si el despacho fuera lo único que se anota, la autopausa por fallos
    //    nunca se activaría y una programación rota reintentaría para siempre.
    const trasCorrer = prog.obtener(programacion.id);
    assert.strictEqual(trasCorrer.fallosSeguidos, 0, 'una corrida buena deja la cuenta de fallos en cero');

    // 5. Una pausada no dispara aunque esté vencida.
    prog.activar(programacion.id, false);
    const pausada = await botMod.pasoDelReloj({ ahora: () => f(2026, 9, 19, 12, 0) });
    assert.strictEqual(pausada.disparadas, 0, 'una pausada no dispara');
  } finally {
    botMod.resetRuntimeState();
    for (const p of prog.listar()) prog.borrar(p.id);
    prog.reiniciarParaTests();
    tareas.reiniciarParaTests();
  }
}
console.log('✔ Test 114 [FEAT-060]: el reloj dispara por su carril, con hilo fresco y modelo congelado');

// Test 115 [FEAT-060]: el comando /cron desde el teléfono.
{
  const prog = await import('../programaciones.js');
  const botMod = await import('../bot.js');
  const { bot, llamadas } = botDePrueba();
  botMod.resetRuntimeState();
  prog.reiniciarParaTests();
  for (const p of prog.listar()) prog.borrar(p.id);
  const ultimo = () => llamadas[llamadas.length - 1].payload.text;
  // FEAT-178 — Sin AGY_MODEL el modelo sale de ~/.claude/antigravity.json, que
  // en un runner limpio no existe: el modelo a congelar se fija acá.
  const modeloPrevio = process.env.AGY_MODEL;
  process.env.AGY_MODEL = 'gemini-3.8-flash';

  try {
    await bot.handleUpdate(comandoDe('/cron', 900));
    assert(ultimo().includes('No hay nada programado'), 'sin programaciones explica cómo crear una');
    assert(ultimo().includes('cada 2h'), 'y da ejemplos de horario');

    await bot.handleUpdate(comandoDe('/cron nueva cada 2h', 901));
    assert(ultimo().includes('Uso:'), 'sin las tres partes muestra el uso');

    await bot.handleUpdate(comandoDe('/cron nueva porahi | alya | algo', 902));
    assert(ultimo().includes('No entiendo'), `un horario inválido se explica: ${ultimo()}`);

    await bot.handleUpdate(comandoDe('/cron nueva cada 2h | fantasma | algo', 903));
    assert(ultimo().includes('No encontré'), 'un sujeto inexistente se explica');

    await bot.handleUpdate(comandoDe('/cron nueva cada 2h | alya | ¿algo raro en el repo?', 904));
    assert(ultimo().includes('Programado'), `se crea: ${ultimo()}`);
    assert(ultimo().includes('Modelo fijo'), 'y se dice qué modelo quedó fijo');

    const lista = prog.listar();
    assert.strictEqual(lista.length, 1, 'quedó una programación');
    assert.strictEqual(lista[0].sujeto.clave, 'alya');
    assert.strictEqual(lista[0].origen, 'telegram');
    assert.strictEqual(lista[0].pedido, '¿algo raro en el repo?');
    assert(lista[0].modelo, 'el modelo quedó congelado al crearla');
    const id = lista[0].id;

    await bot.handleUpdate(comandoDe('/cron', 905));
    assert(ultimo().includes(id), 'la lista muestra el id');

    await bot.handleUpdate(comandoDe(`/cron pausar ${id}`, 906));
    assert.strictEqual(prog.obtener(id).activa, false, 'se pausa');
    await bot.handleUpdate(comandoDe(`/cron seguir ${id}`, 907));
    assert.strictEqual(prog.obtener(id).activa, true, 'se reanuda');

    await bot.handleUpdate(comandoDe('/cron pausar p_noexiste', 908));
    assert(ultimo().includes('No existe'), 'un id inexistente se explica');

    await bot.handleUpdate(comandoDe(`/cron borrar ${id}`, 909));
    assert.strictEqual(prog.obtener(id), null, 'se borra');
  } finally {
    if (modeloPrevio === undefined) delete process.env.AGY_MODEL; else process.env.AGY_MODEL = modeloPrevio;
    botMod.resetRuntimeState();
    for (const p of prog.listar()) prog.borrar(p.id);
    prog.reiniciarParaTests();
  }
}
console.log('✔ Test 115 [FEAT-060]: /cron crea, lista, pausa y borra desde Telegram');

// Test 117 [FEAT-066]: el registro de programaciones avisa lo que cambió (y
// solo lo que cambió), y una tarea recuerda qué programación la disparó.
{
  const prog = await import('../programaciones.js');
  const tareas = await import('../tareas.js');
  prog.reiniciarParaTests();
  tareas.reiniciarParaTests();
  for (const p of prog.listar()) prog.borrar(p.id);
  // Registro de tareas limpio: los tests anteriores llenan Por hacer.
  fs.rmSync(tareas.rutaTareas(), { force: true });
  tareas.reiniciarParaTests();
  const vistos = [];
  prog.suscribir(() => { throw new Error('un suscriptor roto'); });
  const baja = prog.suscribir((p, info) => vistos.push([info.borrada ? 'borrada' : 'cambio', p.id, p.activa]));
  try {
    const alma = { tipo: 'alma', clave: 'alya', voz: 'Alya' };
    const { programacion } = prog.crear({ pedido: 'mirá', sujeto: alma, horario: 'cada 2h' });
    assert.deepStrictEqual(vistos.pop(), ['cambio', programacion.id, true], 'crear avisa, aunque otro suscriptor tire');
    prog.activar(programacion.id, false);
    assert.deepStrictEqual(vistos.pop(), ['cambio', programacion.id, false], 'pausar avisa');
    prog.marcarDisparo(programacion.id);
    prog.marcarResultado(programacion.id, { ok: true });
    prog.posponer(programacion.id, { motivo: 'tope' });
    assert.strictEqual(vistos.length, 3, 'disparo, resultado y posponer avisan');
    vistos.length = 0;
    // Los caminos de fallo no avisan.
    prog.crear({ pedido: 'x', sujeto: alma, horario: 'nunca jamás' });
    prog.activar('p_noexiste', true);
    prog.borrar('p_noexiste');
    assert.strictEqual(prog.marcarDisparo('p_noexiste'), null);
    assert.strictEqual(vistos.length, 0, `un fallo no avisa: ${JSON.stringify(vistos)}`);
    prog.borrar(programacion.id);
    assert.deepStrictEqual(vistos.pop(), ['borrada', programacion.id, undefined], 'borrar avisa la baja, solo con el id');
    baja();
    prog.crear({ pedido: 'otra', sujeto: alma, horario: 'cada 2h' });
    assert.strictEqual(vistos.length, 0, 'dado de baja, no recibe más');

    // Tareas: el campo nuevo, el filtro y la migración.
    const corrida = tareas.crear({ carril: 'programado', origen: 'telegram', sujeto: alma, pedido: 'mirá', programado: 'p_abc123' });
    const suelta = tareas.crear({ carril: 'alma', origen: 'telegram', sujeto: alma, pedido: 'hola' });
    assert.strictEqual(tareas.obtener(corrida.id).programado, 'p_abc123', 'la tarea guarda su programación');
    assert.strictEqual(tareas.obtener(suelta.id).programado, null, 'una tarea normal, null');
    assert.deepStrictEqual(tareas.listar({ programado: 'p_abc123' }).map((t) => t.id), [corrida.id], 'se filtra por programación');
    const tarjeta = tareas.crearTarjeta({ titulo: 'a mano', pedido: 'a mano', sujeto: alma });
    assert.strictEqual(tarjeta.ok, true, JSON.stringify(tarjeta));
    assert.strictEqual(tarjeta.tarea.programado, null, 'una tarjeta nace sin programación');
    // Un registro de antes de FEAT-066 no tiene el campo: se completa al cargar.
    const ruta = tareas.rutaTareas();
    const crudo = JSON.parse(fs.readFileSync(ruta, 'utf8'));
    for (const t of crudo.tareas) delete t.programado;
    fs.writeFileSync(ruta, JSON.stringify(crudo));
    tareas.reiniciarParaTests();
    assert(tareas.listar().length >= 3, 'se releyó del disco');
    assert(tareas.listar().every((t) => t.programado === null), 'la migración completa programado en null');
  } finally {
    for (const p of prog.listar()) prog.borrar(p.id);
    prog.reiniciarParaTests();
    tareas.reiniciarParaTests();
  }
}
console.log('✔ Test 117 [FEAT-066]: el registro avisa sus cambios y la tarea recuerda su programación');


