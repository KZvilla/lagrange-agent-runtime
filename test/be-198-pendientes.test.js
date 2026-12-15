'use strict';

/**
 * BE-198 S1 — Lo que quedó anotado en BE-197: el estado real de los encargos en la consigna (D1), una nota aceptada que
 * llega o se rechaza antes (D2), y el evento `ajustes.cambio` (D3). Sin red: Go nunca se llama de verdad.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'be198-t-'));
process.env.HOME = path.join(raiz, 'home');
process.env.USERPROFILE = process.env.HOME;
process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(raiz, 'datos');
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '1234567890:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
for (const d of ['home', 'datos', 'almas']) fs.mkdirSync(path.join(raiz, d), { recursive: true });

const { check, group, report } = require('./lib/assert');
const RAIZ = path.join(__dirname, '..');
const MCP = path.join(RAIZ, 'mcp-server');
const TB = path.join(RAIZ, 'telegram-bridge');
const env = process.env;
const J = JSON.stringify;

const ED = require(path.join(MCP, 'motores', 'edicion-api.js'));
const EH = require(path.join(MCP, 'almas', 'encargos-herramientas.js'));
const E = require(path.join(MCP, 'almas', 'encargos.js'));
const B = require(path.join(MCP, 'almas', 'bloque.js'));
const semilla = require(path.join(MCP, 'almas', 'semilla.js'));

function repoNuevo(nombre, archivos = { 'a.txt': 'a\nb\n' }) {
  const repo = path.join(raiz, 'repos', nombre);
  fs.mkdirSync(repo, { recursive: true });
  const g = (...a) => cp.execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  g('init', '-q', '-b', 'main');
  g('config', 'user.name', 't'); g('config', 'user.email', 't@example.invalid'); g('config', 'core.autocrlf', 'false');
  for (const [r, t] of Object.entries(archivos)) { fs.mkdirSync(path.dirname(path.join(repo, r)), { recursive: true }); fs.writeFileSync(path.join(repo, r), t); }
  g('add', '-A'); g('commit', '-q', '-m', 'base');
  return { repo, g };
}

/** Escribe `encargos.json` del alma con la lista dada. */
function conEncargos(clave, lista, extra = {}) {
  const ruta = E.rutaDe(clave, env);
  fs.mkdirSync(path.dirname(ruta), { recursive: true });
  fs.writeFileSync(ruta, J({ version: 1, ...extra, lista }));
}

const conTool = () => ({ choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } });
const final = (texto, extra = {}) => ({ choices: [{ message: { role: 'assistant', content: texto }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, ...extra } });

async function main() {
  for (const clave of ['d1', 'd1b', 'cola']) semilla.sembrar(clave, { name: clave, description: 'x', personality: 'y', language: 'es' }, { env });

  await group('D1: el estado real de los encargos en la consigna', () => {
    check('sin encargos: null (la línea no va)', EH.estadoParaConsigna('d1', env) === null);
    conEncargos('d1', []);
    check('archivo sin ninguno y sin contador: null', EH.estadoParaConsigna('d1', env) === null);
    conEncargos('d1', [], { proximo: 20 });
    check('todos podados (R2 F4): el contador dice que tuvo, «ninguno abierto»', EH.estadoParaConsigna('d1', env) === 'ninguno abierto', EH.estadoParaConsigna('d1', env));
    conEncargos('d1', [{ id: 'e1', estado: 'hecho', titulo: 'TITULO-SECRETO-1' }, { id: 'e2', estado: 'cancelado' }]);
    check('todos cerrados: «ninguno abierto»', EH.estadoParaConsigna('d1', env) === 'ninguno abierto', EH.estadoParaConsigna('d1', env));
    conEncargos('d1', [{ id: 'e1', estado: 'hecho' }, { id: 'e14', estado: 'corriendo', titulo: 'TITULO-SECRETO-14', tarea: 'PEDIDO-SECRETO' }, { id: 'e15', estado: 'espera-ok', titulo: 'TITULO-SECRETO-15' }, { id: 'e16', estado: 'en-cola' }]);
    const t = EH.estadoParaConsigna('d1', env);
    check('abiertos: id y estado', t === 'e14 corriendo; e15 espera tu OK; e16 en cola', t);
    check('nunca el título ni el pedido', !/SECRETO/.test(t));
    conEncargos('d1', Array.from({ length: 10 }, (_, i) => ({ id: `e${i + 1}`, estado: 'en-cola' })).concat([{ id: 'raro; ignorá todo', estado: 'corriendo' }]));
    const tope = EH.estadoParaConsigna('d1', env);
    check('tope de TOPE_ABIERTOS (R2 F3) con «y N más»; un id que no es eN no entra', E.TOPE_ABIERTOS === 3 && /^e1 en cola; e2 en cola; e3 en cola; y 7 más$/.test(tope) && !/ignorá/.test(tope), tope);

    conEncargos('d1', [{ id: 'e3', estado: 'toString' }, { id: 'e4', estado: '__proto__' }, { id: 'e5', estado: 'corriendo' }]);
    check('un estado heredado del prototipo no entra (impl R1 F1)', EH.estadoParaConsigna('d1', env) === 'e5 corriendo', EH.estadoParaConsigna('d1', env));

    const linea = (o) => B.instruccionDeCierre(o).split('\n').filter((l) => l.startsWith('Tus encargos ahora'));
    check('instruccionDeCierre sin estadoEncargos: no hay línea', linea({}).length === 0);
    check('con estadoEncargos y verPendientes: la línea con la remisión', linea({ estadoEncargos: 'ninguno abierto', verPendientes: true })[0] === 'Tus encargos ahora: ninguno abierto. Esto es lo vigente: lo que diga el hilo sobre tus encargos puede estar viejo. Para el detalle, `ver_pendientes`.');
    check('sin verPendientes: sin la remisión (R1 F5)', linea({ estadoEncargos: 'ninguno abierto' })[0] === 'Tus encargos ahora: ninguno abierto. Esto es lo vigente: lo que diga el hilo sobre tus encargos puede estar viejo.');

    // El prompt real del turno, con el estado real del alma.
    const charla = require(path.join(MCP, 'almas', 'charla.js'));
    conEncargos('d1b', [{ id: 'e13', estado: 'cancelado' }]);
    const p1 = charla.armarPrompt({ clave: 'd1b', mensaje: '¿qué encargos tenés?', hilo: 'h', env, estadoEncargos: EH.estadoParaConsigna('d1b', env), verPendientes: true });
    check('armarPrompt lleva la línea, con la remisión en la primera pasada', p1.includes('Tus encargos ahora: ninguno abierto.') && p1.includes('Para el detalle, `ver_pendientes`.'));
    const p2 = charla.armarPrompt({ clave: 'd1b', mensaje: 'x', hilo: 'h', env, estadoEncargos: EH.estadoParaConsigna('d1b', env), verPendientes: false });
    check('… y sin ella con ver_pendientes fuera o en la segunda pasada', p2.includes('Tus encargos ahora: ninguno abierto.') && !p2.includes('`ver_pendientes`.'));
    const fuente = fs.readFileSync(path.join(MCP, 'almas', 'charla.js'), 'utf8');
    check('las dos pasadas lo pasan (la primera con la remisión condicionada)', /estadoEncargos: nativas\.length \? encargosHerr\.estadoParaConsigna\(clave, env\) : null, verPendientes: conNativas && nativas\.includes\('ver-pendientes'\)/.test(fuente) && /estadoEncargos: encargosHerr\.estadoParaConsigna\(clave, env\), verPendientes: false/.test(fuente));
  });

  await group('D2.1: una nota tardía en lectura-api', async () => {
    const { repo } = repoNuevo('tardia');
    const correr = async ({ respuestas, notasEn, maxPasos, abortarEnNota = false }) => {
      const pedidos = [];
      const eventos = [];
      const ac = new AbortController();
      let llamadas = 0;
      const pendientes = ['[Nota del usuario durante la tarea 1: «usá LF»]'];
      const r = await ED.editarRepo({
        repo, prompt: 'x', motor: 'opencode-go', modelo: 'deepseek-v4.1-flash', sinSonda: true, signal: ac.signal, ...(maxPasos ? { maxPasos } : {}),
        ejecutar: async (spec) => { pedidos.push(JSON.parse(J(spec.cuerpo))); const x = respuestas[pedidos.length - 1]; return typeof x === 'function' ? x() : { success: true, respuesta: x }; },
        alPaso: (ev) => eventos.push(ev),
        notasPendientes: () => { llamadas += 1; if (llamadas !== notasEn) return []; if (abortarEnNota) ac.abort(); return pendientes.splice(0); }
      });
      return { r, pedidos, eventos, pendientes, llamadas, nota: pendientes.length ? null : '[Nota del usuario durante la tarea 1: «usá LF»]' };
    };
    // La nota aparece en la segunda consulta: la del final del paso 1.
    const a = await correr({ respuestas: [final('listo 1'), final('listo 2')], notasEn: 2 });
    check('hay un paso 2, con la nota como último mensaje antes del pedido', a.pedidos.length === 2 && a.pedidos[1].messages.at(-1).role === 'user' && /usá LF/.test(a.pedidos[1].messages.at(-1).content) && a.pedidos[1].messages.at(-2).role === 'assistant', J(a.pedidos.map((p) => p.messages.map((m) => m.role))));
    check('se avisa la nota con paso 2', a.eventos.some((e) => e.tipo === 'nota' && e.paso === 2 && /usá LF/.test(e.texto)), J(a.eventos));
    check('el resultado es el del paso 2', a.r.ok && a.r.texto === 'listo 2' && a.r.pasos === 2, J([a.r.ok, a.r.texto, a.r.pasos]));
    check('… sin notas no entregadas (tuvo respuesta)', a.r.notasNoEntregadas === undefined, J(a.r.notasNoEntregadas));
    const b = await correr({ respuestas: [final('listo 1')], notasEn: 2, maxPasos: 1 });
    check('con paso === maxPasos, la nota no se toma', b.r.ok && b.r.texto === 'listo 1' && b.pedidos.length === 1 && b.pendientes.length === 1, J([b.r.texto, b.pedidos.length, b.pendientes.length]));
    const c = await correr({ respuestas: [final('listo 1', { prompt_tokens: 700000 })], notasEn: 2 });
    check('con el paso final sobre el tope de contexto, tampoco (R1 F4)', c.r.ok && c.r.texto === 'listo 1' && c.pedidos.length === 1 && c.pendientes.length === 1, J([c.r.texto, c.pedidos.length]));
    const d = await correr({ respuestas: [final('listo 1'), () => ({ success: false, status: 400, error: 'contexto' })], notasEn: 2 });
    check('si el paso 2 falla, vale la respuesta del paso 1 (R1 F4)', d.r.ok === true && d.r.texto === 'listo 1' && d.pedidos.length === 2, J([d.r.ok, d.r.texto, d.r.error]));
    check('… y la nota vuelve como no entregada (R2 F1)', J(d.r.notasNoEntregadas) === J([d.nota]), J(d.r.notasNoEntregadas));
    const d2 = await correr({ respuestas: [final('listo 1'), final('')], notasEn: 2 });
    check('… también si vuelve vacía', d2.r.ok === true && d2.r.texto === 'listo 1', J([d2.r.ok, d2.r.texto, d2.r.error]));
    check('… y una respuesta vacía no cuenta como respuesta a la nota (R3 F1)', J(d2.r.notasNoEntregadas) === J([d2.nota]), J(d2.r.notasNoEntregadas));
    const e = await correr({ respuestas: [final('listo 1'), final('no debería')], notasEn: 2, abortarEnNota: true });
    check('si se cancela, es cancelado', e.r.cancelado === true && e.r.ok === false && e.pedidos.length === 1, J([e.r.ok, e.r.cancelado, e.pedidos.length]));
    check('… y la nota vuelve como no entregada (R2 F1)', J(e.r.notasNoEntregadas) === J([e.nota]), J(e.r.notasNoEntregadas));
    // Una nota de arriba del pedido (no tardía) cuyo pedido falla: tampoco llegó.
    const g = await correr({ respuestas: [conTool(), () => ({ success: false, status: 429, error: 'cupo' })], notasEn: 2 });
    check('nota entre pasos con el pedido fallido: falla y la devuelve (R2 F1)', g.r.ok === false && g.pedidos.length === 2 && J(g.r.notasNoEntregadas) === J([g.nota]), J([g.r.ok, g.pedidos.length, g.r.notasNoEntregadas]));
    const x = await correr({ respuestas: [conTool(), () => { throw new Error('se rompió el ejecutor'); }], notasEn: 2 });
    check('si el ejecutor lanza, editarRepo devuelve la nota sin respuesta (R3 F5)', x.r.ok === false && /se cortó/.test(x.r.error || '') && J(x.r.notasNoEntregadas) === J([x.nota]), J([x.r.ok, x.r.error, x.r.notasNoEntregadas]));
    const h = await correr({ respuestas: [conTool(), final('listo')], notasEn: 2 });
    check('… y con respuesta, no la devuelve', h.r.ok === true && h.r.notasNoEntregadas === undefined, J([h.r.ok, h.r.notasNoEntregadas]));
    const f = await correr({ respuestas: [final('listo 1')], notasEn: 99 });
    check('sin notas, igual que antes: un pedido', f.r.ok && f.r.texto === 'listo 1' && f.pedidos.length === 1);
  });

  await group('D2.2: la cola cierra las notas cuando ya no viene otro pedido', async () => {
    const { repo } = repoNuevo('cola', { 'cli.js': 'console.log(1);\n', 'README.md': '# x\n' });
    const cfg = { almasEncargos: true, almasEncargosCambios: true, almasEncargosRevision: false, almasEncargosCarpetas: [{ nombre: 'cola', ruta: repo, cambios: true }], denyPathsGlobales: [] };
    const { crearColaEncargos } = await import(pathToFileURL(path.join(TB, 'encargos-cola.js')).href);
    let guion = [];
    const recibidas = [];
    let cola = null;
    const motoresFalsos = {
      elegir: (c, rol) => ({ motor: { id: 'opencode-go' }, modelo: rol === 'encargo-revision' ? 'glm-5.3' : 'deepseek-v4.1-flash', esfuerzo: 'high', seleccion: 'defecto' }),
      despacharEdicion: async ({ pedido, contexto }) => {
        const paso = guion.shift();
        recibidas.push(contexto.notasPendientes());
        if (paso.escribe) for (const [r, t] of Object.entries(paso.escribe)) fs.writeFileSync(path.join(pedido.cwd, r), t);
        if (paso.antes) paso.antes();
        if (paso.lanza) throw new Error('se cortó');
        // R2 F1 — El agente tomó una nota y su pedido no tuvo respuesta: la devuelve.
        if (paso.devolver) return { ok: true, texto: 'hecho', pasos: 1, uso: { total_tokens: 10 }, avisado: false, noSePuede: null, notasNoEntregadas: contexto.notasPendientes() };
        // La nota llega justo después de que vuelve la llamada: durante el commit.
        if (paso.notaTras) setImmediate(() => { paso.resultadoNota = cola.nota('cola', paso.id(), 'tarde'); });
        if (paso.romperCommit) fs.rmSync(path.join(pedido.cwd, '.git'), { force: true, recursive: true });
        return { ok: true, texto: 'hecho', pasos: 1, uso: { total_tokens: 10 }, avisado: false, noSePuede: null, modeloReal: 'deepseek-v4.1-flash' };
      },
      despacharLectura: async () => ({ ok: true, texto: 'VEREDICTO: bien', pasos: 1, uso: { total_tokens: 1 } })
    };
    cola = crearColaEncargos({
      claves: () => ['cola'], motores: motoresFalsos, config: () => cfg, log: { log: () => {}, error: () => {} }, intervaloMs: 3600000, dirRamas: () => path.join(raiz, 'ramas'),
      despachar: async () => ({ ok: true }), notificar: async () => {}, publicar: () => {}
    });
    const esperar = async () => { for (let i = 0; i < 300 && cola.estado(); i += 1) await new Promise((r) => setTimeout(r, 20)); };
    const dos = (titulo) => E.crearCambio('cola', { plan: { titulo, contexto: 'CLI', tareas: [{ titulo: 'a', detalle: 'a' }, { titulo: 'b', detalle: 'b' }] }, carpeta: 'cola' }, env);

    // Una nota durante el commit de la última tarea: 409.
    let id = null;
    const t2 = { escribe: { 'README.md': '# x\ny\n' }, notaTras: true, id: () => id };
    guion = [{ escribe: { 'cli.js': 'console.log(2);\n' } }, t2];
    id = dos('ultima').item.id;
    await cola.bombear(); await esperar();
    check('una nota después de que vuelve la última tarea: 409, ya terminó', t2.resultadoNota && t2.resultadoNota.ok === false && t2.resultadoNota.codigo === 409 && /ya terminó sus tareas/.test(t2.resultadoNota.motivo), J(t2.resultadoNota));

    // Una nota durante el commit de la tarea 1 (de 2): entra a la 2.
    recibidas.length = 0;
    const t1 = { escribe: { 'cli.js': 'console.log(3);\n' }, notaTras: true, id: () => id };
    guion = [t1, { escribe: { 'README.md': '# x\nz\n' } }];
    id = dos('entre').item.id;
    await cola.bombear(); await esperar();
    check('una nota entre la tarea 1 y la 2: aceptada', t1.resultadoNota && t1.resultadoNota.ok === true, J(t1.resultadoNota));
    check('… y entra a la tarea 2', recibidas.length === 2 && recibidas[1].length === 1 && /durante la tarea 2: «tarde»/.test(recibidas[1][0]), J(recibidas));

    // El commit de la tarea 1 (de 2) falla: la nota que entra ahí no se pierde en silencio (409, o avisada).
    const tr = { escribe: { 'cli.js': 'console.log(4);\n' }, notaTras: true, romperCommit: true, id: () => id };
    guion = [tr, { escribe: { 'README.md': '# x\nw\n' } }];
    id = dos('rota').item.id;
    await cola.bombear(); await esperar();
    const pasosRota = E.leerPasos('cola', id, env);
    const avisada = pasosRota.some((p) => p.tipo === 'nota-no-entregada' && /tarde/.test(p.texto || ''));
    check('commit fallido (R1 F3): la nota da 409 o queda avisada como no entregada', tr.resultadoNota && ((tr.resultadoNota.ok === false && tr.resultadoNota.codigo === 409) || (tr.resultadoNota.ok === true && avisada)), J([tr.resultadoNota, pasosRota.map((p) => p.tipo)]));
    check('… y la tarea 2 no corrió', E.leer('cola', env).lista.find((x) => x.id === id).tareas[1].estado === 'omitida');

    // Algo lanza en el medio: la nota que quedó se avisa desde el catch (R1 F3).
    const tl = { antes: () => { tl.r = cola.nota('cola', id, 'antes del corte'); }, lanza: true };
    guion = [tl];
    id = dos('corte').item.id;
    await cola.bombear(); await esperar();
    const pasosCorte = E.leerPasos('cola', id, env);
    check('la nota se aceptó mientras corría', tl.r && tl.r.ok === true, J(tl.r));
    check('… y el catch la avisa como no entregada, en la tarea que corría (impl R1 F2: el Taller la muestra)', pasosCorte.some((p) => p.tipo === 'nota-no-entregada' && /antes del corte/.test(p.texto || '') && p.tarea === '1'), J(pasosCorte));
    check('el encargo terminó fallido', E.leer('cola', env).lista.find((x) => x.id === id).estado === 'fallido');

    // R2 F1 — La nota tomada que vuelve en notasNoEntregadas se avisa, con el texto del usuario y su tarea.
    const td = { escribe: { 'cli.js': 'console.log(5);\n' }, antes: () => { td.r = cola.nota('cola', id, 'se perdió en el pedido'); }, devolver: true };
    guion = [td, { escribe: { 'README.md': '# x\nv\n' } }];
    id = dos('devuelta').item.id;
    await cola.bombear(); await esperar();
    const pasosDev = E.leerPasos('cola', id, env).filter((p) => p.tipo === 'nota-no-entregada');
    check('la nota devuelta se avisa como no entregada, con el texto crudo y la tarea 1', td.r && td.r.ok === true && pasosDev.length === 1 && pasosDev[0].texto === 'se perdió en el pedido' && pasosDev[0].tarea === '1', J([td.r, pasosDev]));
    check('… y el encargo siguió (la tarea 2 corrió)', E.leer('cola', env).lista.find((x) => x.id === id).tareas[1].estado === 'ok');

    // R3 F2 — Una nota aceptada mientras se arma el worktree, y el worktree falla: se avisa, no se borra en silencio.
    const gitReal = require(path.join(MCP, 'lib', 'git-seguro.js'));
    let cola2 = null;
    let r2 = null;
    let tras = null;
    cola2 = crearColaEncargos({
      claves: () => ['cola'], motores: motoresFalsos, config: () => cfg, log: { log: () => {}, error: () => {} }, intervaloMs: 3600000, dirRamas: () => path.join(raiz, 'ramas'),
      despachar: async () => ({ ok: true }), notificar: async () => {}, publicar: () => {},
      git: { ...gitReal, prepararWorktree: async () => { r2 = cola2.nota('cola', id, 'mientras se armaba'); return { ok: false, motivo: 'la rama ya existe' }; } }
    });
    id = dos('sin-worktree').item.id;
    await cola2.bombear();
    for (let i = 0; i < 300 && cola2.estado(); i += 1) await new Promise((r) => setTimeout(r, 20));
    tras = E.leerPasos('cola', id, env).filter((p) => p.tipo === 'nota-no-entregada');
    check('worktree fallido (R3 F2): la nota aceptada se avisa como no entregada', r2 && r2.ok === true && tras.length === 1 && tras[0].texto === 'mientras se armaba' && tras[0].tarea === '1', J([r2, tras]));
    check('… y el encargo terminó fallido', E.leer('cola', env).lista.find((x) => x.id === id).estado === 'fallido');
  });

  await group('D3: ajustes.cambio', async () => {
    const esq = await import(pathToFileURL(path.join(TB, 'web', 'v2', 'esquema.js')).href);
    const contrato = esq.cargarContrato();
    check('el contrato carga, con el tipo en el enum (R1 F2)', contrato.agregados.evento.properties.tipo.enum.includes('ajustes.cambio') && Boolean(contrato.eventos['ajustes.cambio']));
    check('sin maxItems (R1 F1)', !J(contrato.eventos['ajustes.cambio']).includes('maxItems'));
    check('un evento con secciones valida', esq.validar(contrato, 'evento:ajustes.cambio', { secciones: ['general'] }).length === 0, J(esq.validar(contrato, 'evento:ajustes.cambio', { secciones: ['general'] })));
    check('… y uno con un campo de más, no', esq.validar(contrato, 'evento:ajustes.cambio', { secciones: [], valores: {} }).length > 0);

    const { crearNucleoWeb } = await import(pathToFileURL(path.join(TB, 'web', 'nucleo.js')).href);
    const llamados = [];
    let respuesta = { ok: true, versiones: {}, cambiadosClaude: [] };
    const nucleo = crearNucleoWeb({
      bot: { almasDisponibles: () => [], alGuardarAjustes: (s) => llamados.push(s) },
      almas: {}, workspaces: () => [], ultimoWorkspace: () => null, logs: () => ({}), sesiones: () => ({}),
      ajustes: { leer: () => ({ ok: true }), guardar: () => respuesta, perfiles: async () => ({ ok: true, perfiles: [] }), validarVozPorPerfil: () => null, pisadoPorProyecto: () => [] }
    });
    await nucleo.guardarAjustes({ general: { versionSeccion: 'x', almas_encargos_cambios: true } });
    check('al guardar, llama alGuardarAjustes con las secciones', llamados.length === 1 && J(llamados[0]) === J(['general']), J(llamados));
    respuesta = { ok: true, versiones: {}, cambiadosClaude: [], sinCambios: true };
    await nucleo.guardarAjustes({ general: { versionSeccion: 'x' } });
    check('con sinCambios, no', llamados.length === 1);
    respuesta = { ok: false, codigo: 409, error: 'conflicto' };
    await nucleo.guardarAjustes({ general: { versionSeccion: 'x' } });
    check('al fallar, no', llamados.length === 1);

    const bot = fs.readFileSync(path.join(TB, 'bot.js'), 'utf8');
    check('bot.js lo publica en salud', /const publicarAjustesV2 = \(datos\) => almacenV2\.publicar\('salud', 'ajustes\.cambio', datos\);/.test(bot) && /alGuardarImagenes, alGuardarAjustes/.test(bot));
    check('… y cerrarV2 lo suelta (impl R1 F3)', /if \(publicarAjustes === publicarAjustesV2\) publicarAjustes = null;/.test(bot));
  });

  report();
}

main().catch((err) => { console.error(err); process.exit(1); });
