/**
 * FEAT-272 — Las tareas de Telegram en el motor configurado y en el proyecto elegido.
 *
 * Repositorios, lista de proyectos, configuración y corredores (`revisarRepo`, `editarRepo`) son los de verdad; lo único
 * falso es la respuesta del modelo (`ejecutar`) y agy.
 */
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { crearEntorno, FAKE_TOKEN, BOT_ID_PRUEBA, tg, registrarTemporal } from './harness.js';

crearEntorno();
process.env.TELEGRAM_BOT_TOKEN = FAKE_TOKEN;
const requireCjs = createRequire(import.meta.url);
const raiz = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'lagrange-272-')));
registrarTemporal(raiz);
const carpeta = (n) => { const d = path.join(raiz, n); fs.mkdirSync(d); return d; };
function repo(nombre) {
  const d = carpeta(nombre);
  const git = (...a) => execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore', windowsHide: true });
  fs.writeFileSync(path.join(d, 'a.js'), 'const uno = 1;\n');
  fs.mkdirSync(path.join(d, 'secreto'));
  fs.writeFileSync(path.join(d, 'secreto', 'clave.txt'), 'NO-LEER\n');
  git('init', '-q', '-b', 'principal'); git('add', '.'); git('commit', '-q', '-m', 'x');
  return d;
}
const SIN_GIT = carpeta('sin-git');
const ALFA = repo('alfa');
const BETA = repo('beta');
process.env.WORKSPACE_DIR = SIN_GIT;

const CASA = path.join(os.homedir(), '.claude');
const GLOBAL = path.join(CASA, 'antigravity.json');
assert(/lagrange-home-/.test(os.homedir()), `el home del test es falso: ${os.homedir()}`);
fs.mkdirSync(CASA, { recursive: true });
// `test/run.js` da el mismo home falso a todas las suites: lo que se escribe acá vuelve a como estaba al salir.
const CLAUDE_JSON = path.join(os.homedir(), '.claude.json');
const PREVIOS = [GLOBAL, CLAUDE_JSON].map((f) => [f, fs.existsSync(f) ? fs.readFileSync(f) : null]);
process.once('exit', () => { for (const [f, antes] of PREVIOS) { if (antes) fs.writeFileSync(f, antes); else fs.rmSync(f, { force: true }); } });
const configurar = (c) => fs.writeFileSync(GLOBAL, JSON.stringify(c));
const confiar = (...rutas) => fs.writeFileSync(CLAUDE_JSON, JSON.stringify({ projects: Object.fromEntries(rutas.map((r) => [r, { hasTrustDialogAccepted: true }])) }));
const GO = { motor: 'opencode-go', modelo: 'deepseek-v4.1-flash', esfuerzo: 'max' };
const conGo = (mas = {}) => configurar({ motores: { roles: { plan: GO, run: GO } }, permissions: { deny_paths: ['.env*', 'secreto/**'] }, ...mas });
conGo();
confiar(ALFA, BETA);

const botMod = await import('../bot.js');
const state = await import('../state.js');
const queue = await import('../queue.js');
const trabajos = await import('../trabajos.js');
const proyectos = await import('../proyectos.js');
const lectura = requireCjs('../../mcp-server/motores/lectura-api.js');
const edicion = requireCjs('../../mcp-server/motores/edicion-api.js');

// La edición por Go pide una sonda vigente; la hace el daemon al arrancar.
const sondasGo = requireCjs('../../mcp-server/motores/sondas-opencode-go.js');
requireCjs('../../mcp-server/motores/sondas.js').guardarResultado(sondasGo.claveDe(GO.modelo), 'edicion', {
  resultado: 'pasa', motivo: null, fecha: new Date().toISOString(), huella: sondasGo.huellaDe(GO.modelo, { perfil: 'edicion' }), sondas: { E1: { resultado: 'pasa' } }
}, os.homedir());
assert(sondasGo.puedeEditar(GO.modelo).ok, 'la sonda sembrada vale');

const USUARIO = 555000111;
const chat = tg(USUARIO);
const idDe = (ruta) => proyectos.listarProyectos().find((p) => p.ruta.toLowerCase() === ruta.toLowerCase()).id;

// --------------------------------------------------------------------------- el modelo falso
let guion = []; // lo que contesta en cada paso: un texto, o una lista de [tool, args]
let pedidos = []; // los `messages` de cada paso
let corridas = []; // lo que recibió cada corredor
let trabar = null;
const paso = (r) => ({ success: true, respuesta: { model: 'deepseek-v4.1-flash', usage: { prompt_tokens: 10, completion_tokens: 5 }, choices: [{ finish_reason: 'stop', message: typeof r === 'string' ? { role: 'assistant', content: r } : { role: 'assistant', content: '', tool_calls: r.map(([name, args], i) => ({ id: `c${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) } }] } });
const ejecutar = async (spec, op) => {
  pedidos.push(structuredClone(spec.cuerpo.messages));
  if (trabar) return trabar(op);
  const r = guion.shift();
  if (r && r.falla) return { success: false, status: 500, error: r.falla, causa: r.causa };
  return paso(r ?? 'fin');
};
const contexto = {
  modelosServidos: async () => ({ ok: true, ids: ['deepseek-v4.1-flash'] }), cupoSinEsperar: () => null, saldoSinEsperar: () => null,
  ejecutores: {
    lectura: (o) => { corridas.push({ perfil: 'lectura', ...o }); return lectura.revisarRepo({ ...o, ejecutar }); },
    edicion: (o) => { corridas.push({ perfil: 'edicion', ...o }); return edicion.editarRepo({ ...o, ejecutar }); }
  }
};
const usos = [];
let agy = [];
let respuestaAgy = { success: true, conversationId: 'agy-1', responseText: 'de agy', data: {}, durationSeconds: 1 };

// --------------------------------------------------------------------------- el bot
const bot = botMod.createBot({ token: FAKE_TOKEN, allowedUserIds: new Set([String(USUARIO), '555000222']) });
const llamadas = [];
bot.api.config.use(async (_prev, method, payload) => {
  llamadas.push({ method, payload });
  return { ok: true, result: /^send/.test(method) ? { message_id: 5000 + llamadas.length, date: 0, chat: { id: USUARIO, type: 'private' }, text: payload.text } : true };
});
bot.botInfo = { id: Number(BOT_ID_PRUEBA), is_bot: true, first_name: 't', username: 'test_bot', can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business_account: false, has_main_web_app: false };
let n = 27200;
const quien = (id) => ({ id, is_bot: false, first_name: 'T' });
const mensaje = (text, id = USUARIO) => ({ update_id: ++n, message: { message_id: n, date: Math.floor(Date.now() / 1000), chat: { id, type: 'private' }, from: quien(id), text, ...(text.startsWith('/') ? { entities: [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }] } : {}) } });
const boton = (data, id = USUARIO) => ({ update_id: ++n, callback_query: { id: String(n), from: quien(id), chat_instance: 'c', data, message: { message_id: n, date: 0, chat: { id, type: 'private' }, from: { id: Number(BOT_ID_PRUEBA), is_bot: true, first_name: 'b' }, text: 'x' } } });
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const quieto = async () => {
  const limite = Date.now() + 15000;
  await dormir(15);
  while (botMod.carrilOcupado('principal') || queue.getQueueLength('principal')) {
    if (Date.now() > limite) throw new Error('la tarea no terminó');
    await dormir(10);
  }
};
/** Manda un update, espera a que no quede nada en curso y devuelve lo que salió. */
async function turno(update, ...pasos) {
  guion = pasos;
  pedidos = [];
  corridas = [];
  agy = [];
  const desde = llamadas.length;
  await bot.handleUpdate(update);
  await quieto();
  const nuevas = llamadas.slice(desde);
  const textos = nuevas.filter((l) => /^send/.test(l.method) && l.method !== 'sendChatAction').map((l) => l.payload.text ?? l.payload.rich_message?.html ?? '');
  return { textos, todo: textos.join('\n~\n'), nuevas, avisos: nuevas.filter((l) => l.method === 'answerCallbackQuery').map((l) => l.payload.text), pedido: pedidos[0]?.at(-1)?.content ?? '' };
}
const usar = (mas = {}) => botMod.usarEjecutoresDePrueba({
  correrPorApi: (o) => trabajos.correrPorApi({ ...o, contexto, registrarUso: (u) => usos.push(u) }),
  runAgyTask: async (o) => { agy.push(o); return respuestaAgy; }, ...mas
});
botMod.resetRuntimeState();
usar();

try {
  // -------------------------------------------------------------------------
  // S1 — El proyecto
  // -------------------------------------------------------------------------
  let r = await turno(mensaje('/plan algo'));
  assert(r.todo.includes('no es un repositorio') && r.todo.includes('/proyecto'), 'sin repo, lo dice');
  assert.strictEqual(corridas.length + agy.length, 0, 'y no gasta nada');
  r = await turno(mensaje('/run algo'));
  assert(r.todo.includes('no es un repositorio') && corridas.length + agy.length === 0, 'tampoco para escribir');

  r = await turno(mensaje('/proyecto'));
  const teclado = r.nuevas.find((l) => l.payload.reply_markup).payload.reply_markup.inline_keyboard.flat();
  assert.deepStrictEqual(teclado.map((b) => b.text), ['✅ sin-git (sin git)', `📁 alfa (${path.basename(raiz)})`, `📁 beta (${path.basename(raiz)})`], 'WORKSPACE_DIR y los de la lista');
  assert(teclado.every((b) => !b.callback_data.includes(path.sep) && Buffer.byteLength(b.callback_data) <= 64), 'viaja un id, no una ruta');

  for (const malo of ['proy:', 'proy:ffffffff', `proy:${ALFA}`, 'proy:../..']) {
    r = await turno(boton(malo));
    assert(r.avisos[0].includes('ya no está en la lista') && state.getProyecto(chat) === null, `un botón fabricado no elige nada: ${malo}`);
  }
  state.setConversationId(chat, 'sesion-vieja');
  r = await turno(boton(`proy:${idDe(ALFA)}`));
  assert.strictEqual(state.getProyecto(chat), idDe(ALFA));
  assert.strictEqual(state.getConversationId(chat), null, 'la sesión de otro proyecto no se sigue');
  assert.strictEqual(state.getProyecto(tg(555000222)), null, 'es por chat');
  console.log('✔ Test 272a: /proyecto ofrece la lista de /claude, por id, y se guarda por chat');

  // -------------------------------------------------------------------------
  // S2 — El motor
  // -------------------------------------------------------------------------
  process.env.LAGRANGE_AGY_MODO = 'manual';
  r = await turno(mensaje('/plan sumar dos'), [['read_file', { path: 'a.js' }]], '# Plan\n\n| Paso | Qué |\n|---|---|\n| 1 | a.js |');
  assert.strictEqual(agy.length, 0, 'con agy en manual y el rol en Go, agy no se lanza');
  assert.strictEqual(corridas.length, 1);
  assert(corridas[0].perfil === 'lectura' && corridas[0].repo.toLowerCase() === ALFA.toLowerCase() && corridas[0].motor === 'opencode-go', 'un plan lee, en el proyecto elegido');
  assert.deepStrictEqual(corridas[0].denyPaths, ['.env*', 'secreto/**'], 'con las rutas prohibidas');
  assert(r.pedido.includes('sumar dos') && r.pedido.includes('Planning Subagent'), 'con la consigna de plan del plugin');
  assert(/Generando plan con OpenCode Go en alfa/.test(r.todo), 'el acuse nombra el motor y el proyecto');
  const plan = r.nuevas.find((l) => l.method === 'sendRichMessage').payload;
  assert(plan.rich_message.html.includes('<table') && plan.rich_message.html.includes('OpenCode Go') && plan.rich_message.html.includes('alfa') && !plan.rich_message.html.includes('Antigravity'), plan.rich_message.html);
  assert(!plan.rich_message.html.includes('no se basa en el código'), 'leyó: sin advertencia');
  const idPlan = /exec_plan:([\w-]+)/.exec(JSON.stringify(plan.reply_markup))[1];
  assert(trabajos.esIdPropio(idPlan) && state.getConversationId(chat) === idPlan);
  assert.deepStrictEqual(usos.at(-1).tool + usos.at(-1).motor + usos.at(-1).usage.input_tokens, 'planopencode-go20', 'el uso queda registrado');
  assert(llamadas.some((l) => l.method === 'editMessageText' && /Completado/.test(l.payload.text)));
  const guardados = fs.readdirSync(path.join(ALFA, '.lagrange', 'historial')).filter((f) => f.endsWith('.md'));
  const informe = fs.readFileSync(path.join(ALFA, '.lagrange', 'historial', guardados[0]), 'utf8');
  assert(guardados.length === 1 && /tipo: plan/.test(informe) && /motor: opencode-go/.test(informe) && /objetivo: sumar dos/.test(informe) && informe.includes('# Plan'), 'el plan queda en el historial del proyecto');
  assert.strictEqual(execFileSync('git', ['-C', ALFA, 'status', '--porcelain'], { encoding: 'utf8' }), '', 'planear no ensucia el repo');

  // Ajustar dos veces: el pedido original y el último plan, con el mismo id.
  r = await turno(mensaje('que sean tres'), '# Plan dos');
  assert(r.pedido.includes('sumar dos') && r.pedido.includes('| 1 | a.js |') && r.pedido.includes('que sean tres'), r.pedido);
  r = await turno(mensaje('y con pruebas'), '# Plan tres');
  assert(r.pedido.includes('sumar dos') && r.pedido.includes('# Plan dos') && !r.pedido.includes('que sean tres') && r.pedido.includes('y con pruebas'), 'el original y el último, sin acumular');
  assert.strictEqual(corridas.length, 1);
  assert.strictEqual(state.getConversationId(chat), idPlan, 'el botón viejo ejecuta el último');
  assert(r.todo.includes('no se basa en el código'), 'un plan que no leyó nada lo advierte');
  console.log('✔ Test 272b: los planes corren en Go sobre una copia del proyecto, se ajustan y quedan en el historial');

  // «Ejecutar cambios» después de cambiar de proyecto: corre donde nació.
  await turno(boton(`proy:${idDe(BETA)}`));
  r = await turno(boton(`exec_plan:${idPlan}`), [['edit_file', { path: 'a.js', old: '1', new: '3' }], ['write_file', { path: 'nuevo.js', content: 'x' }]], 'Listo.');
  assert(corridas[0].perfil === 'edicion' && corridas[0].repo.toLowerCase() === ALFA.toLowerCase(), 'en el proyecto del plan, no en el elegido');
  assert(r.pedido.includes('# Plan tres'), 'con el último plan');
  assert.strictEqual(fs.readFileSync(path.join(ALFA, 'a.js'), 'utf8'), 'const uno = 3;\n');
  assert(!fs.existsSync(path.join(BETA, 'nuevo.js')));
  assert(/alfa .*rama principal .*sin cambios pendientes/.test(r.todo), 'antes de escribir dice dónde');
  assert(r.todo.includes('Archivos escritos (2)') && r.todo.includes('a.js') && r.todo.includes('nuevo.js') && r.todo.includes('no corre comandos ni pruebas') && r.todo.includes('/diff'), r.todo);
  r = await turno(mensaje('/diff'));
  assert(r.todo.includes('alfa') && r.todo.includes('nuevo.js'), '/diff mira donde se acaba de escribir');
  r = await turno(mensaje('/diff secreto/clave.txt'));
  assert(r.todo.includes('bloqueado por'), '/diff respeta las rutas prohibidas de ese proyecto');

  // /resume sigue lo último; /run empieza de cero en el elegido.
  r = await turno(mensaje('/resume ahora b'), 'hecho b');
  assert(corridas[0].repo.toLowerCase() === ALFA.toLowerCase() && r.pedido.includes('\n\nahora b\n') && r.pedido.includes('Listo.') && r.pedido.includes('sumar dos') && r.pedido.includes('nuevo.js'), r.pedido);
  assert(/⚠️ 2 archivo\(s\) con cambios sin commitear/.test(r.todo) && r.todo.includes('No escribió ningún archivo'));
  r = await turno(mensaje('/run otra cosa'), 'hecho');
  assert(corridas[0].repo.toLowerCase() === BETA.toLowerCase() && r.pedido.endsWith('\n\notra cosa'), 'sin nada de lo anterior');
  r = await turno(mensaje('/resume y ahora c'), 'hecho c');
  assert(r.pedido.includes('otra cosa') && corridas[0].repo.toLowerCase() === BETA.toLowerCase(), '/resume encuentra lo del /run');
  r = await turno(mensaje('qué falta?'), '# Falta');
  assert(corridas[0].perfil === 'lectura' && r.pedido.includes('hecho c'), 'el texto suelto después de un /run planea con ese contexto');

  // /reset olvida la tarea y conserva el proyecto.
  await turno(mensaje('/reset'));
  assert(state.getConversationId(chat) === null && state.getProyecto(chat) === idDe(BETA));
  r = await turno(mensaje('/resume algo'));
  assert(r.todo.includes('No hay sesión activa') && !corridas.length);
  console.log('✔ Test 272c: «Ejecutar cambios», /run, /resume, el texto suelto y /reset siguen la tarea y su proyecto');

  // -------------------------------------------------------------------------
  // Seguridad
  // -------------------------------------------------------------------------
  // Las rutas prohibidas, con el corredor de verdad.
  r = await turno(mensaje('/run tocar secreto'), [['read_file', { path: 'secreto/clave.txt' }], ['write_file', { path: 'secreto/clave.txt', content: 'PISADO' }], ['write_file', { path: '.env', content: 'X=1' }], ['write_file', { path: '../afuera.txt', content: 'x' }], ['write_file', { path: 'secreto/otra.txt', content: 'x' }]], 'fin');
  assert(!JSON.stringify(pedidos).includes('NO-LEER'), 'no lee');
  assert.strictEqual(fs.readFileSync(path.join(BETA, 'secreto', 'clave.txt'), 'utf8'), 'NO-LEER\n', 'ni escribe');
  assert(!fs.existsSync(path.join(BETA, '.env')) && !fs.existsSync(path.join(raiz, 'afuera.txt')) && !fs.existsSync(path.join(BETA, 'secreto', 'otra.txt')));
  assert(r.todo.includes('No escribió ningún archivo'));
  // Lo que se ve mientras corre: la herramienta y el archivo.
  const vistas = [];
  guion = [[['read_file', { path: 'a.js' }], ['grep', { pattern: 'uno' }]], 'fin'];
  await trabajos.correrPorApi({ destino: trabajos.motorDeTrabajo('plan', requireCjs('../../mcp-server/lib/config.js').loadConfig(BETA)), prompt: 'x', pedido: 'x', cwd: BETA, config: { historialMotores: false }, denyPaths: [], contexto, onActividad: (t) => vistas.push(t) });
  assert.deepStrictEqual(vistas, ['read_file → a.js', 'grep → uno']);
  await assert.rejects(trabajos.correrPorApi({ destino: trabajos.motorDeTrabajo('plan', null), cwd: BETA }), /rutas prohibidas/, 'sin rutas prohibidas no corre');

  // Un plan de otro chat, uno sin chat (de antes) y uno inventado.
  state.registrarPlan('plan-viejo', { texto: 'x' });
  for (const [id, de] of [[idPlan, 555000222], ['plan-viejo', USUARIO], ['api-inventado', USUARIO], [state.getConversationId(chat), USUARIO]]) {
    r = await turno(boton(`exec_plan:${id}`, de));
    assert(r.avisos[0].includes('ya venció') && !corridas.length && !agy.length, `no se ejecuta: ${id}`);
  }
  // El proyecto del plan salió de la lista: no se ejecuta, ni se dice «Aprobado».
  confiar(BETA);
  r = await turno(boton(`exec_plan:${idPlan}`));
  assert(!corridas.length && !r.avisos.some((a) => a.includes('Aprobado')) && r.todo.includes('ya no está disponible'), r.todo);
  confiar(ALFA, BETA);
  // El elegido desapareció del disco.
  const gama = repo('gama');
  confiar(ALFA, BETA, gama);
  await turno(boton(`proy:${idDe(gama)}`));
  fs.rmSync(gama, { recursive: true, force: true });
  for (const orden of ['/plan x', '/run x', '/diff', 'x']) {
    r = await turno(mensaje(orden));
    assert(r.todo.includes('ya no está disponible') && !corridas.length && !agy.length, orden);
  }
  await turno(boton(`proy:${idDe(ALFA)}`));
  // WORKSPACE_DIR cambió desde que se hizo el plan: tampoco.
  assert.strictEqual(proyectos.resolverProyecto(null, { ruta: ALFA }).ok, false);
  assert.strictEqual(proyectos.resolverProyecto('ws', { ruta: SIN_GIT }).ok, true);
  console.log('✔ Test 272d: rutas prohibidas, planes ajenos o viejos y proyectos que ya no están no corren');

  // -------------------------------------------------------------------------
  // BE-217 — Descartar un plan
  // -------------------------------------------------------------------------
  const enDisco = () => JSON.parse(fs.readFileSync(state.getStateFilePath(), 'utf8'));
  const idDelPlan = (t) => /exec_plan:([\w-]+)/.exec(JSON.stringify(t.nuevas))[1];
  await turno(mensaje('/reset'));
  r = await turno(mensaje('/plan ordenar el README'), '# Plan grande');
  const grande = idDelPlan(r);
  const teclas = r.nuevas.find((l) => l.payload.reply_markup).payload.reply_markup.inline_keyboard.flat();
  assert.deepStrictEqual(teclas.map((b) => b.callback_data), [`exec_plan:${grande}`, `drop_plan:${grande}`]);
  assert(teclas.every((b) => Buffer.byteLength(b.callback_data) <= 64), 'entran en el botón');
  // Otro chat, algo inventado o una tarea que no es un plan: no se toca nada.
  r = await turno(boton(`drop_plan:${grande}`, 555000222));
  assert(r.todo.includes('ya no estaba guardado') && state.getPlan(grande) && state.getConversationId(chat) === grande, 'desde otro chat no se descarta');
  r = await turno(boton('drop_plan:'));
  assert(r.todo.includes('no estaba') || r.todo.includes('/reset'));
  assert(state.getPlan(grande) && state.getConversationId(chat) === grande);
  // Ajustado (mismo id) y descartado: lo próximo empieza de cero, en el mismo proyecto.
  await turno(mensaje('más corto'), '# Plan grande, corto');
  r = await turno(boton(`drop_plan:${grande}`));
  assert(r.avisos[0] === 'Plan descartado' && r.todo.includes('empieza de cero') && r.nuevas.some((l) => l.method === 'editMessageReplyMarkup'), r.todo);
  assert(state.getPlan(grande) === null && state.getConversationId(chat) === null && state.getProyecto(chat) === idDe(ALFA));
  assert(!enDisco().planes[grande], 'y queda en disco');
  r = await turno(boton(`exec_plan:${grande}`));
  assert(r.avisos[0].includes('se descartó') && !corridas.length, 'el otro botón ya no lo ejecuta');
  r = await turno(mensaje('/plan sumar un crate'), '# Plan chico');
  assert(r.pedido.includes('sumar un crate') && !r.pedido.includes('README') && !r.pedido.includes('Plan grande') && !r.pedido.includes('Ya hay un plan'), r.pedido);
  assert(corridas[0].repo.toLowerCase() === ALFA.toLowerCase());
  // Un plan viejo, con el chat en otra cosa: se borra, y lo que se sigue no cambia.
  const chico = idDelPlan(r);
  await turno(mensaje('/run otra tarea'), 'hecho');
  const enCurso = state.getConversationId(chat);
  assert(enCurso && enCurso !== chico);
  r = await turno(boton(`drop_plan:${enCurso}`));
  assert(state.getConversationId(chat) === enCurso && state.getTrabajo(enCurso) && r.todo.includes('no cambia'), 'una ejecución no es un plan');
  r = await turno(boton(`drop_plan:${chico}`));
  assert(r.todo.includes('Plan descartado') && r.todo.includes('no cambia') && state.getConversationId(chat) === enCurso);
  assert(!enDisco().planes[chico] && enDisco().planes[enCurso], 'el descarte de un plan viejo también queda en disco');
  // Vencido (ya no está guardado) pero todavía la sesión del chat: se suelta.
  state.setConversationId(chat, 'api-vencido');
  r = await turno(boton('drop_plan:api-vencido'));
  assert(r.todo.includes('empieza de cero') && state.getConversationId(chat) === null);
  // Uno guardado antes de 4.27.0, sin chat: es de este si es su sesión, y si no, no se toca.
  state.registrarPlan('plan-sin-chat', { texto: 'x' });
  r = await turno(boton('drop_plan:plan-sin-chat'));
  assert(state.getPlan('plan-sin-chat'), 'sin saber de quién es, queda');
  state.setConversationId(chat, 'plan-sin-chat');
  r = await turno(boton('drop_plan:plan-sin-chat'));
  assert(r.todo.includes('empieza de cero') && state.getPlan('plan-sin-chat') === null && state.getConversationId(chat) === null);
  // Con un ajuste en curso: el ajuste termina, y llega con sus propios botones.
  r = await turno(mensaje('/plan con ajuste'), '# Plan base');
  const base = idDelPlan(r);
  let seguir;
  trabar = () => new Promise((ok) => { seguir = () => ok(paso('# Plan ajustado')); });
  pedidos = [];
  const desdeAjuste = llamadas.length;
  await bot.handleUpdate(mensaje('sumale algo'));
  while (!pedidos.length) await dormir(5);
  await bot.handleUpdate(boton(`drop_plan:${base}`));
  assert(state.getPlan(base) === null && state.getConversationId(chat) === null);
  seguir();
  await quieto();
  trabar = null;
  assert(JSON.stringify(llamadas.slice(desdeAjuste)).includes(`drop_plan:${base}`) && state.getPlan(base).texto.includes('Plan ajustado'));
  // El botón de antes: el id sale del de al lado; sin él, lo dice.
  await turno(mensaje('/reset'));
  r = await turno(mensaje('/plan de antes'), '# Plan de antes');
  const deAntes = idDelPlan(r);
  const viejo = boton('cancel_plan');
  r = await turno(viejo);
  assert(r.todo.includes('/reset') && state.getConversationId(chat) === deAntes, 'sin id no adivina');
  const conTeclado = boton('cancel_plan');
  conTeclado.callback_query.message.reply_markup = { inline_keyboard: [[{ text: 'e', callback_data: `exec_plan:${deAntes}` }, { text: 'd', callback_data: 'cancel_plan' }]] };
  r = await turno(conTeclado);
  assert(r.todo.includes('empieza de cero') && state.getPlan(deAntes) === null && state.getConversationId(chat) === null);
  console.log('✔ Test 217a [BE-217]: descartar un plan lo olvida, y lo próximo empieza de cero');

  // -------------------------------------------------------------------------
  // BE-219 — Cada /plan es un plan
  // -------------------------------------------------------------------------
  /** Un texto en respuesta al mensaje de un plan, con sus botones. */
  const respuesta = (text, id, teclado = [[{ text: 'e', callback_data: `exec_plan:${id}` }, { text: 'd', callback_data: `drop_plan:${id}` }]], de = USUARIO) => {
    const u = mensaje(text, de);
    u.message.reply_to_message = { message_id: 4, date: 0, chat: { id: de, type: 'private' }, from: { id: Number(BOT_ID_PRUEBA), is_bot: true, first_name: 'b' }, text: 'Plan', ...(teclado ? { reply_markup: { inline_keyboard: teclado } } : {}) };
    return u;
  };
  await turno(boton(`proy:${idDe(ALFA)}`));
  await turno(mensaje('/run tarea previa'), 'resultado previo');
  r = await turno(mensaje('/plan crear uno.txt'), '# Plan uno');
  assert(!r.pedido.includes('tarea previa') && !r.pedido.includes('resultado previo') && r.pedido.includes('crear uno.txt'), `después de un /run, sin su contexto: ${r.pedido}`);
  assert(r.todo.includes('respondé a este mensaje') && r.todo.includes('/plan empieza otro'), r.todo);
  const uno = idDelPlan(r);
  r = await turno(mensaje('/plan crear dos.md'), '# Plan dos');
  const dos = idDelPlan(r);
  assert(uno !== dos && !r.pedido.includes('uno.txt') && !r.pedido.includes('Plan uno') && !r.pedido.includes('Ya hay un plan'), r.pedido);
  // Responder al primero lo ajusta a él; el segundo no cambia.
  r = await turno(respuesta('con tilde', uno), '# Plan uno, ajustado');
  assert(r.pedido.includes('crear uno.txt') && r.pedido.includes('# Plan uno') && r.pedido.includes('con tilde') && !r.pedido.includes('dos.md') && !r.pedido.includes('Plan dos'), r.pedido);
  assert(idDelPlan(r) === uno && corridas[0].perfil === 'lectura' && state.getPlan(uno).texto.includes('ajustado') && state.getPlan(dos).texto === '# Plan dos');
  assert.strictEqual(state.getConversationId(chat), uno, 'y queda como lo que sigue el chat');
  r = await turno(mensaje('y más corto'), '# Plan uno, corto');
  assert(idDelPlan(r) === uno && r.pedido.includes('Plan uno, ajustado'), 'el texto suelto sigue ese');
  // Una respuesta que no nombra un plan vigente de este chat es texto suelto: sigue la sesión.
  state.registrarPlan('plan-ajeno', { texto: 'AJENO', chat: 'otro:chat' });
  for (const [id, teclado] of [['plan-ajeno'], ['api-inventado'], [enCurso], [dos, null], [dos, []], [dos, [[{ text: 'web', url: 'https://x' }]]]]) {
    r = await turno(respuesta('algo', id, teclado), '# Plan uno, otra vez');
    assert(idDelPlan(r) === uno && !r.pedido.includes('AJENO') && !r.pedido.includes('Plan dos'), `sigue la sesión: ${id}`);
  }
  // Descartar uno deja el otro entero y ejecutable.
  r = await turno(boton(`drop_plan:${uno}`));
  assert(r.todo.includes('empieza de cero') && state.getPlan(uno) === null && state.getPlan(dos).texto === '# Plan dos');
  r = await turno(respuesta('algo', uno), '# Otro');
  assert(![uno, dos].includes(idDelPlan(r)) && !r.pedido.includes('Plan uno'), 'responder a uno descartado empieza otro');
  // Responder a un plan de otro proyecto: corre en el suyo.
  await turno(boton(`proy:${idDe(BETA)}`));
  r = await turno(respuesta('en su lugar', dos, [[{ text: 'otro', callback_data: 'proy:otra-cosa' }], [{ text: 'e', callback_data: `exec_plan:${dos}` }]]), '# Plan dos, ajustado');
  assert(corridas[0].repo.toLowerCase() === ALFA.toLowerCase() && idDelPlan(r) === dos, 'en el proyecto del plan, no en el elegido');
  assert(state.getConversationId(chat) === dos && state.getProyecto(chat) === idDe(BETA), 'queda como sesión, y el elegido no cambia');
  r = await turno(boton(`exec_plan:${dos}`), 'Listo.');
  assert(corridas[0].perfil === 'edicion' && corridas[0].repo.toLowerCase() === ALFA.toLowerCase() && r.pedido.includes('Plan dos, ajustado'));
  await turno(boton(`proy:${idDe(ALFA)}`));
  // Dos pedidos en la cola: dos planes, y descartar el último deja el primero.
  const desdeCola = llamadas.length;
  guion = ['# Cola A', '# Cola B'];
  pedidos = [];
  await Promise.all([bot.handleUpdate(mensaje('/plan cola a')), bot.handleUpdate(mensaje('/plan cola b'))]);
  await quieto();
  const [colaA, colaB] = [...JSON.stringify(llamadas.slice(desdeCola)).matchAll(/exec_plan:([\w-]+)/g)].map((m) => m[1]);
  assert(colaA && colaB && colaA !== colaB && state.getPlan(colaA).pedido.includes('cola a') && state.getPlan(colaB).pedido.includes('cola b'));
  await turno(boton(`drop_plan:${colaB}`));
  assert(state.getPlan(colaA).texto === '# Cola A' && state.getPlan(colaB) === null);
  // Cambiar de motor: un plan de agy ajustado en Go es otro, con su contexto, y el de agy queda entero.
  state.registrarPlan('hilo-agy', { texto: '# De agy', pedido: 'pedido de agy', chat: state.getPlan(colaA).chat, proyecto: idDe(ALFA), ruta: ALFA, motor: 'antigravity' });
  r = await turno(respuesta('sumale b', 'hilo-agy'), '# En Go');
  assert(r.pedido.includes('# De agy') && r.pedido.includes('pedido de agy') && r.pedido.includes('sumale b') && r.todo.includes('🔁'), r.pedido);
  assert(trabajos.esIdPropio(idDelPlan(r)) && state.getPlan('hilo-agy').texto === '# De agy');
  // Con el rol en agy: /plan abre un hilo, y responder a su plan sigue ese hilo.
  configurar({ motores: { roles: { plan: { motor: 'antigravity' }, run: { motor: 'antigravity' } } } });
  delete process.env.LAGRANGE_AGY_MODO;
  respuestaAgy = { ...respuestaAgy, conversationId: 'agy-uno', responseText: '# Agy uno' };
  await turno(mensaje('/plan en agy'));
  respuestaAgy = { ...respuestaAgy, conversationId: 'agy-dos', responseText: '# Agy dos' };
  await turno(mensaje('/plan en agy, otro'));
  assert.strictEqual(agy[0].conversationId, null, 'el segundo no sigue el hilo del primero');
  respuestaAgy = { ...respuestaAgy, conversationId: 'agy-uno', responseText: '# Agy uno, ajustado' };
  await turno(respuesta('ajuste', 'agy-uno'));
  assert(agy[0].conversationId === 'agy-uno' && agy[0].mode === 'plan' && state.getPlan('agy-dos').texto === '# Agy dos', 'responder sigue su hilo');
  // Y un plan de Go ajustado en agy: otro, con su contexto, sin que el id propio llegue a agy.
  respuestaAgy = { ...respuestaAgy, conversationId: 'agy-tres', responseText: '# Agy tres' };
  r = await turno(respuesta('en agy', colaA));
  assert(agy[0].conversationId === null && agy[0].prompt.includes('# Cola A') && agy[0].prompt.includes('en agy') && r.todo.includes('🔁'), JSON.stringify(agy[0].prompt));
  assert(idDelPlan(r) === 'agy-tres' && state.getPlan(colaA).texto === '# Cola A');
  respuestaAgy = { ...respuestaAgy, conversationId: 'agy-1', responseText: 'de agy' };
  process.env.LAGRANGE_AGY_MODO = 'manual';
  conGo();
  await turno(mensaje('/reset'));
  console.log('✔ Test 219a [BE-219]: cada /plan es uno, y responder a un plan ajusta ese');

  // -------------------------------------------------------------------------
  // Cancelar, errores y respaldo
  // -------------------------------------------------------------------------
  trabar = (op) => new Promise((ok) => op.signal.addEventListener('abort', () => ok({ success: false, cancelled: true })));
  guion = [];
  let desde = llamadas.length;
  await bot.handleUpdate(mensaje('/plan largo'));
  while (!pedidos.some((p) => JSON.stringify(p).includes('largo'))) await dormir(5);
  await bot.handleUpdate(mensaje('/cancel'));
  await quieto();
  trabar = null;
  let salio = llamadas.slice(desde).map((l) => l.payload.text || '').join('\n');
  assert(salio.includes('Cancelado') && !salio.includes('Error al ejecutar'), 'cancelar corta el pedido y no es un error');

  // Cambiar de proyecto mientras corre: la tarea termina donde empezó, y lo próximo va al elegido.
  let soltar;
  trabar = () => new Promise((ok) => { soltar = () => ok(paso('# Plan de alfa')); });
  desde = llamadas.length;
  pedidos = [];
  await bot.handleUpdate(mensaje('/plan en alfa'));
  while (!pedidos.length) await dormir(5);
  await bot.handleUpdate(boton(`proy:${idDe(BETA)}`));
  soltar();
  await quieto();
  trabar = null;
  const delAlfa = /exec_plan:([\w-]+)/.exec(JSON.stringify(llamadas.slice(desde)))[1];
  assert(state.getConversationId(chat) === null && state.getPlan(delAlfa).ruta.toLowerCase() === ALFA.toLowerCase(), 'el plan queda con su botón, sin quedarse con la sesión');
  r = await turno(mensaje('algo nuevo'), '# P');
  assert(corridas[0].repo.toLowerCase() === BETA.toLowerCase() && !r.pedido.includes('Plan de alfa'));
  await turno(boton(`proy:${idDe(ALFA)}`));

  // Cortada con algo ya escrito: se dice.
  const limpiar = () => execFileSync('git', ['-C', ALFA, 'checkout', '-q', '--', '.'], { windowsHide: true });
  limpiar();
  let primera = true;
  trabar = (op) => {
    if (primera) { primera = false; return paso([['write_file', { path: 'medio.js', content: 'x' }]]); }
    return new Promise((ok) => op.signal.addEventListener('abort', () => ok({ success: false, cancelled: true })));
  };
  desde = llamadas.length;
  await bot.handleUpdate(mensaje('/run a medias'));
  while (!fs.existsSync(path.join(ALFA, 'medio.js'))) await dormir(5);
  await dormir(20);
  await bot.handleUpdate(mensaje('/cancel'));
  await quieto();
  trabar = null;
  salio = llamadas.slice(desde).map((l) => l.payload.text || '').join('\n');
  assert(salio.includes('ya había escrito') && salio.includes('medio.js'), salio);

  // Un error a mitad de una edición: lo escrito se informa, y el texto llega entero.
  r = await turno(mensaje('/run falla'), [['write_file', { path: 'otro.js', content: 'x' }]], { falla: 'se cayó: agy_modo y mi_archivo_x' });
  assert(r.todo.includes('Error al ejecutar la tarea en OpenCode Go') && r.todo.includes('agy_modo y mi_archivo_x') && r.todo.includes('otro.js') && r.todo.includes('queda escrito'), r.todo);
  assert(!r.nuevas.some((l) => l.payload.parse_mode === 'Markdown'), 'sin el Markdown que se come los guiones bajos');

  // El respaldo del plan, y que `run` no tiene.
  conGo({ fallback_agy: 'deepseek' });
  r = await turno(mensaje('/plan con respaldo'), { falla: 'sin cupo', causa: 'cupo' }, '# De respaldo');
  assert.deepStrictEqual(corridas.map((c) => c.motor), ['opencode-go', 'deepseek'], 'sigue el respaldo configurado');
  assert(r.todo.includes('De respaldo') && r.todo.includes('OpenCode Go no pudo y siguió DeepSeek') && agy.length === 0);
  assert.strictEqual(usos.at(-1).rol, 'fallback:lectura');
  await turno(mensaje('/run con respaldo'), { falla: 'sin cupo', causa: 'cupo' });
  assert.deepStrictEqual(corridas.map((c) => c.motor), ['opencode-go'], 'una ejecución no cae a otro motor');
  // Con agy en automático y de respaldo, lo lanza el camino de siempre, en el proyecto y sin el id propio.
  delete process.env.LAGRANGE_AGY_MODO;
  conGo({ fallback_agy: 'antigravity' });
  r = await turno(mensaje('/plan con agy de respaldo'), { falla: 'sin cupo', causa: 'cupo' });
  assert(agy.length === 1 && agy[0].cwd.toLowerCase() === ALFA.toLowerCase() && agy[0].conversationId === null && agy[0].mode === 'plan', JSON.stringify(agy));
  assert(r.todo.includes('OpenCode Go no pudo y siguió Antigravity'), 'y lo dice');
  await turno(mensaje('/plan que se va a ajustar'), '# Uno');
  assert(trabajos.esIdPropio(state.getConversationId(chat)));
  await turno(mensaje('ajustalo'), { falla: 'sin cupo', causa: 'cupo' });
  assert(agy.length === 1 && agy[0].conversationId === null && agy[0].prompt.includes('# Uno'), 'tampoco al ajustar: agy no conoce el id propio');
  // Historial apagado.
  conGo({ historial_motores: false });
  const cuantos = () => fs.readdirSync(path.join(ALFA, '.lagrange', 'historial')).length;
  const antes = cuantos();
  await turno(mensaje('/plan sin historial'), '# P');
  assert.strictEqual(cuantos(), antes, '`historial_motores: false` no guarda');
  console.log('✔ Test 272e: cancelar, errores a mitad de camino, respaldo del plan e historial apagado');

  // -------------------------------------------------------------------------
  // S3 — Cambio de motor, y agy como siempre
  // -------------------------------------------------------------------------
  conGo();
  await turno(mensaje('/run en go'), 'resultado de go');
  const idGo = state.getConversationId(chat);
  configurar({}); // sin roles: agy
  respuestaAgy = { success: true, conversationId: 'agy-7', responseText: 'de agy', data: {}, durationSeconds: 1 };
  r = await turno(mensaje('/resume seguí'));
  assert(agy.length === 1 && agy[0].conversationId === null && !JSON.stringify(agy[0]).includes(idGo), 'un id propio nunca llega a agy');
  assert(agy[0].prompt.includes('resultado de go') && agy[0].cwd.toLowerCase() === ALFA.toLowerCase() && r.todo.includes('La tarea anterior corrió en OpenCode Go'), 'sigue con el contexto y lo avisa');
  assert(r.todo.includes('Antigravity CLI') && !corridas.length);
  r = await turno(mensaje('/resume más'));
  assert.strictEqual(agy[0].conversationId, 'agy-7', 'agy retoma lo suyo, como siempre');
  assert(!r.todo.includes('La tarea anterior corrió'));
  conGo();
  r = await turno(mensaje('/resume otra vez'), 'x');
  assert(!agy.length && r.pedido.includes('de agy') && r.todo.includes('La tarea anterior corrió en Antigravity'), 'y de agy a Go');
  assert(trabajos.esIdPropio(state.getConversationId(chat)));
  // Un hilo de agy de antes, sin registro.
  state.setConversationId(chat, 'agy-de-antes');
  r = await turno(mensaje('/resume algo'), 'x');
  assert(r.pedido.endsWith('\n\nalgo') && r.todo.includes('sesión nueva') && !agy.length);
  // Un rol mal puesto no cae a agy.
  configurar({ permissions: { deny: ['edit'] }, motores: { roles: { plan: GO, run: GO } } });
  r = await turno(mensaje('/run x'));
  assert(r.todo.includes('no permite editar') && !corridas.length && !agy.length);
  r = await turno(mensaje('/status'));
  assert(r.todo.includes('no permite editar') && !r.todo.includes('Ejecuciones en OpenCode Go'), '/status no promete lo que no corre');
  // El rol en agy, escrito a propósito: el camino de siempre.
  configurar({ motores: { roles: { plan: { motor: 'antigravity' }, run: { motor: 'antigravity' } } } });
  await turno(mensaje('/reset'));
  for (const [orden, modo] of [['/plan p', 'plan'], ['/run p', 'accept-edits']]) {
    r = await turno(mensaje(orden));
    assert(agy.length === 1 && agy[0].mode === modo && agy[0].prompt === 'p' && !corridas.length, orden);
  }
  // Sin rol y en WORKSPACE_DIR, agy corre como antes, también sin repo.
  configurar({});
  await turno(boton('proy:ws'));
  r = await turno(mensaje('/run en el de siempre'));
  assert(agy.length === 1 && agy[0].cwd === SIN_GIT && agy[0].mode === 'accept-edits' && agy[0].prompt === 'en el de siempre');
  console.log('✔ Test 272f: cambiar de motor conserva el contexto sin cruzar ids, y sin rol sigue agy');

  // -------------------------------------------------------------------------
  // S4 — A la vista
  // -------------------------------------------------------------------------
  conGo();
  await turno(boton(`proy:${idDe(ALFA)}`));
  r = await turno(mensaje('/status'));
  assert(r.todo.includes('alfa') && r.todo.includes('OpenCode Go') && r.todo.includes('deepseek-v4.1-flash') && r.todo.includes('secreto/**') && !r.todo.includes('--dangerously'), r.todo);
  configurar({});
  r = await turno(mensaje('/status'));
  assert(r.todo.includes('Antigravity') && r.todo.includes('--dangerously-skip-permissions'), 'con agy, sus controles');
  r = await turno(mensaje('/help'));
  assert(r.todo.includes('/proyecto') && !r.todo.includes('Antigravity Telegram Bridge'));
  // La política es la del proyecto, no la de WORKSPACE_DIR.
  conGo();
  fs.writeFileSync(path.join(ALFA, 'privado.js'), 'x');
  fs.mkdirSync(path.join(ALFA, '.claude'));
  fs.writeFileSync(path.join(ALFA, '.claude', 'antigravity.json'), JSON.stringify({ permissions: { deny_paths: ['privado.js'] } }));
  r = await turno(mensaje('/diff privado.js'));
  assert(r.todo.includes('bloqueado por'), r.todo);
  await turno(mensaje('/run x'), 'x');
  assert.deepStrictEqual(corridas[0].denyPaths, ['privado.js']);
  // El tope es por clase: muchos /run no se llevan un plan.
  state.registrarPlan('plan-que-queda', { texto: 'x', chat: `${BOT_ID_PRUEBA}:${USUARIO}` });
  for (let i = 0; i < 15; i++) state.registrarTrabajo(`run-${i}`, { texto: `t${i}`, pedido: 'p'.repeat(20000) });
  assert(state.getPlan('plan-que-queda') && !state.getTrabajo('run-0') && state.getTrabajo('run-14').pedido.length < 9000 && !state.esHiloDePlan('run-14'));
  console.log('✔ Test 272g: /status, /help y los topes de lo guardado');
} finally {
  delete process.env.LAGRANGE_AGY_MODO;
  botMod.resetRuntimeState();
}
process.exit(0);
