/**
 * FEAT-259 — El historial de las corridas automáticas de audit, review y plan (`.lagrange/historial/<id>.md`).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, group, report } = require('./lib/assert.js');
const h = require('../mcp-server/lib/historial-motores.js');
const pedidos = require('../mcp-server/motores/antigravity/pedidos.js');

const temporales = [];
function carpeta() {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'feat-259-')));
  temporales.push(d);
  return d;
}
const texto = (t) => ({ content: [{ type: 'text', text: t }] });
const leerArchivo = (raiz, id) => pedidos.frontmatter(fs.readFileSync(path.join(raiz, '.lagrange', 'historial', `${id}.md`), 'utf8'));
const corridaGo = (extra = {}) => ({ lanzo: true, motor: 'opencode-go', via: 'directo', modelo: 'deepseek-v4.1-flash', esfuerzo: 'max', anulado: false, cancelado: false, ...extra });

async function main() {
  group('campos y objetivo (F7)', () => {
    check('audit: target; review: review_target; plan: task', h.objetivoDe('agy_audit', { target: 'a' }) === 'a' && h.objetivoDe('agy_review', { review_target: 'r' }) === 'r' && h.objetivoDe('agy_plan', { task: 'p' }) === 'p');
    check('la primera línea no vacía', h.objetivoDe('agy_audit', { target: '\n\n  diff de la rama \nmás' }) === 'diff de la rama');
    check('hasta 200 caracteres (no bytes)', [...h.objetivoDe('agy_plan', { task: 'ñ'.repeat(300) })].length === 200);
    check('sin controles', h.campo('a\u0007b\u2028c') === 'a b c');
    check('otra tool: vacío', h.objetivoDe('agy_run', { task: 'x' }) === '');
  });

  group('estado', () => {
    check('listo', h.estadoDe({}, texto('x'), {}) === 'listo');
    check('error', h.estadoDe({}, { isError: true, content: [] }, {}) === 'error');
    check('anulado gana', h.estadoDe({ anulado: true, cancelado: true }, { isError: true }, {}) === 'anulado');
    check('cancelado por el motor o por el cliente', h.estadoDe({ cancelado: true }, { isError: true }, {}) === 'cancelado' && h.estadoDe({}, { isError: true }, { cancelled: true }) === 'cancelado');
  });

  await group('escribir', async () => {
    const d = carpeta();
    const creado = new Date('2026-12-16T10:00:00Z');
    const r = await h.escribir({ cwd: d, name: 'agy_audit', args: { target: 'git diff', audit_mode: 'plan' }, corrida: corridaGo(), resultado: texto('### Audit\n\n## Verdict: PASS WITH RESERVATIONS\n\nfin'), creado, terminado: new Date('2026-12-16T10:04:00Z'), sesion: 'claude:abc' });
    check('id de 6 hex y ruta relativa', /^[0-9a-f]{6}$/.test(r.id) && r.rel === `.lagrange/historial/${r.id}.md`);
    const { campos, cuerpo } = leerArchivo(d, r.id);
    check('campos', campos.id === r.id && campos.tipo === 'audit' && campos.modo === 'plan' && campos.motor === 'opencode-go' && campos.via === 'directo'
      && campos.modelo === 'deepseek-v4.1-flash' && campos.esfuerzo === 'max' && campos.estado === 'listo' && campos.sesion === 'claude:abc' && campos.objetivo === 'git diff', JSON.stringify(campos));
    check('veredicto de la auditoría', campos.veredicto === 'PASS WITH RESERVATIONS');
    check('fechas', campos.creado === '2026-12-16T10:00:00.000Z' && campos.terminado === '2026-12-16T10:04:00.000Z');
    check('sin git: rama y head vacíos; cwd y cola', campos.rama === '' && campos.head === '' && campos.cola === pedidos.normal(d));
    check('el cuerpo es el texto tal cual', cuerpo.startsWith('### Audit') && cuerpo.includes('fin'));
    check('.gitignore "*"', /\n\*\n$/.test(fs.readFileSync(path.join(d, '.lagrange', 'historial', '.gitignore'), 'utf8')));
    const e = await h.escribir({ cwd: d, name: 'agy_audit', args: { target: 'x' }, corrida: corridaGo(), resultado: { isError: true, content: [{ type: 'text', text: '## Verdict: PASS' }] } });
    check('un error no lleva veredicto aunque el texto lo diga', leerArchivo(d, e.id).campos.veredicto === '' && leerArchivo(d, e.id).campos.estado === 'error');
    const p = await h.escribir({ cwd: d, name: 'agy_plan', args: { task: 't', mode: 'consultation' }, corrida: corridaGo({ via: 'respaldo', motor: 'antigravity' }), resultado: texto('## Verdict: PASS') });
    const cp = leerArchivo(d, p.id).campos;
    check('plan: modo, respaldo, sin veredicto', cp.tipo === 'plan' && cp.modo === 'consultation' && cp.via === 'respaldo' && cp.motor === 'antigravity' && cp.veredicto === '');
    const rv = await h.escribir({ cwd: d, name: 'agy_review', args: { review_target: 'r' }, corrida: corridaGo(), resultado: texto('ok') });
    check('review: sin modo', leerArchivo(d, rv.id).campos.modo === '');
    check('ids distintos', new Set([r.id, e.id, p.id, rv.id]).size === 4);
  });

  await group('tope de 1 MB', async () => {
    const d = carpeta();
    const r = await h.escribir({ cwd: d, name: 'agy_review', args: { review_target: 'r' }, corrida: corridaGo(), resultado: texto('ñ'.repeat(700000)) });
    const ruta = path.join(d, '.lagrange', 'historial', `${r.id}.md`);
    const t = fs.readFileSync(ruta, 'utf8');
    check('no pasa de 1 MB', fs.statSync(ruta).size <= h.MAX_ARCHIVO, String(fs.statSync(ruta).size));
    check('avisa el corte y no deja un carácter partido', /se cortó acá/.test(t) && !t.includes('\uFFFD'));
  });

  group('barrido e ids (F1)', () => {
    const d = carpeta();
    const dir = path.join(d, '.lagrange', 'historial');
    fs.mkdirSync(dir, { recursive: true });
    for (const n of ['aaaaaa.md', 'bbbbbb.md', 'notas.md']) fs.writeFileSync(path.join(dir, n), '---\nid: x\n---\n');
    const viejo = new Date(Date.now() - 31 * 86400000);
    fs.utimesSync(path.join(dir, 'aaaaaa.md'), viejo, viejo);
    fs.utimesSync(path.join(dir, 'notas.md'), viejo, viejo);
    check('borra lo de más de 30 días', JSON.stringify(h.barrer(d)) === '["aaaaaa"]' && !fs.existsSync(path.join(dir, 'aaaaaa.md')));
    check('deja lo reciente y lo que no es una corrida', fs.existsSync(path.join(dir, 'bbbbbb.md')) && fs.existsSync(path.join(dir, 'notas.md')));
    check('idLibre ve el historial', pedidos.idLibre(d, 'bbbbbb') === false && pedidos.idLibre(d, 'cccccc') === true);
    const ids = ['bbbbbb', 'dddddd'];
    check('nuevoId salta un id del historial', pedidos.nuevoId(d, { azar: () => ids.shift() }) === 'dddddd');
    fs.mkdirSync(path.join(d, '.lagrange', 'agy', 'pedidos'), { recursive: true });
    fs.writeFileSync(path.join(d, '.lagrange', 'agy', 'pedidos', 'eeeeee.md'), 'x');
    check('y sigue viendo las colas', pedidos.idLibre(d, 'eeeeee') === false);
  });

  await group('carpetas enlazadas: ni escribe ni barre afuera (R1 F2)', async () => {
    const d = carpeta();
    const afuera = carpeta();
    const viejo = new Date(Date.now() - 40 * 86400000);
    fs.writeFileSync(path.join(afuera, 'abcdef.md'), 'ajeno');
    fs.utimesSync(path.join(afuera, 'abcdef.md'), viejo, viejo);
    fs.mkdirSync(path.join(d, '.lagrange'));
    let enlazado = true;
    try { fs.symlinkSync(afuera, path.join(d, '.lagrange', 'historial'), 'junction'); } catch { enlazado = false; }
    if (enlazado) {
      let msg = '';
      try { await h.escribir({ cwd: d, name: 'agy_review', args: { review_target: 'r' }, corrida: corridaGo(), resultado: texto('x') }); } catch (err) { msg = err.message; }
      check('escribir rechaza la carpeta enlazada', /no es una carpeta del proyecto/.test(msg), msg);
      check('barrer no la recorre', JSON.stringify(h.barrer(d)) === '[]');
      check('afuera quedó igual', fs.readdirSync(afuera).join() === 'abcdef.md');
    }
    const otro = carpeta();
    fs.writeFileSync(path.join(otro, '.lagrange'), 'un archivo, no una carpeta');
    let msg2 = '';
    try { await h.escribir({ cwd: otro, name: 'agy_plan', args: { task: 't' }, corrida: corridaGo(), resultado: texto('x') }); } catch (err) { msg2 = err.message; }
    check('un .lagrange que no es carpeta tampoco', /no es una carpeta del proyecto/.test(msg2), msg2);
  });

  await group('conHistorial', async () => {
    const d = carpeta();
    const nada = () => fs.existsSync(path.join(d, '.lagrange', 'historial')) ? fs.readdirSync(path.join(d, '.lagrange', 'historial')).filter((n) => n.endsWith('.md')).length : 0;
    let ctx = {};
    let r = await h.conHistorial({ name: 'agy_audit', args: { cwd: d, target: 'x' }, contexto: ctx, llamar: async () => texto('sin lanzar') });
    check('sin lanzo (manual, recogida, error antes de lanzar): nada', nada() === 0 && r.content[0].text === 'sin lanzar' && ctx.corrida.lanzo === false);
    ctx = {};
    r = await h.conHistorial({ name: 'agy_audit', args: { cwd: d, target: 'x' }, contexto: ctx, llamar: async () => { Object.assign(ctx.corrida, corridaGo()); return texto('## Verdict: FAIL'); }, sesion: () => 'claude:s1' });
    const m = /History: `([0-9a-f]{6})` \(\.lagrange\/historial\/\1\.md\)$/.exec(r.content[0].text);
    check('con lanzo: archivo y línea History al final', nada() === 1 && Boolean(m), r.content[0].text);
    check('el archivo guarda el texto sin la línea History', m && !leerArchivo(d, m[1]).cuerpo.includes('History:') && leerArchivo(d, m[1]).campos.sesion === 'claude:s1');
    ctx = {};
    r = await h.conHistorial({ name: 'agy_audit', args: { cwd: d, target: 'x' }, contexto: ctx, llamar: async () => { Object.assign(ctx.corrida, corridaGo({ anulado: true })); return { isError: true, content: [{ type: 'text', text: 'Annulled' }] }; } });
    check('anulado: se registra y sigue siendo error', r.isError === true && /History:/.test(r.content[0].text) && nada() === 2);
    ctx = {};
    r = await h.conHistorial({ name: 'agy_audit', args: { cwd: d, target: 'x' }, config: { historialMotores: false }, contexto: ctx, llamar: async () => texto('apagado') });
    check('con historial_motores apagado: nada, ni corrida en el contexto', nada() === 2 && r.content[0].text === 'apagado' && ctx.corrida === undefined);
    ctx = {};
    r = await h.conHistorial({ name: 'agy_run', args: { cwd: d }, contexto: ctx, llamar: async () => texto('run') });
    check('otra tool: ni la toca', r.content[0].text === 'run' && ctx.corrida === undefined);
    ctx = {};
    const errores = [];
    r = await h.conHistorial({ name: 'agy_plan', args: { cwd: path.join(d, 'no-existe'), task: 't' }, contexto: ctx, llamar: async () => { Object.assign(ctx.corrida, corridaGo()); return texto('plan'); }, stderr: (t) => errores.push(t) });
    check('un error al escribir no rompe la respuesta: va a stderr', r.content[0].text === 'plan' && errores.length === 1 && /FEAT-259 — no se pudo registrar/.test(errores[0]));
    ctx = {};
    r = await h.conHistorial({ name: 'agy_audit', args: { cwd: d, target: 'x' }, contexto: ctx, llamar: async () => { Object.assign(ctx.corrida, corridaGo()); ctx.cancelled = true; return { isError: true, content: [{ type: 'text', text: 'cancelada' }] }; } });
    const mc = /History: `([0-9a-f]{6})`/.exec(r.content[0].text);
    check('cancelada por el cliente: estado cancelado', mc && leerArchivo(d, mc[1]).campos.estado === 'cancelado');
  });

  await group('leer por id (D4)', async () => {
    const d = carpeta();
    const r = await h.escribir({ cwd: d, name: 'agy_audit', args: { target: 'x' }, corrida: corridaGo(), resultado: texto('### A\n\n## Verdict: PASS') });
    const c = h.leer(d, r.id);
    check('la lee con sus campos', c && c.campos.tipo === 'audit' && c.cuerpo.includes('## Verdict: PASS'));
    const t = h.respuestaDeLectura(c).content[0].text;
    check('respuesta: título, cuerpo y línea de datos', t.startsWith(`### 📜 History ${r.id} — audit`) && /Engine: opencode-go \| Model: `deepseek-v4.1-flash` \| Ran: .* \| Verdict: PASS/.test(t), t);
    check('id inválido o inexistente: null', h.leer(d, 'zzz') === null && h.leer(d, '000000') === null);
    const dir = path.join(d, '.lagrange', 'historial');
    fs.writeFileSync(path.join(dir, '111111.md'), '---\nid: 222222\ntipo: audit\n---\nx');
    let msg = '';
    try { h.leer(d, '111111'); } catch (err) { msg = err.message; }
    check('frontmatter con otro id: error claro', /no tiene el formato del historial/.test(msg));
    const sin = carpeta();
    check('sin carpeta: null', h.leer(sin, r.id) === null);
    // Un enlace (junction) en lugar de la carpeta no se sigue.
    const otra = carpeta();
    fs.mkdirSync(path.join(otra, '.lagrange'), { recursive: true });
    let enlazado = true;
    try { fs.symlinkSync(dir, path.join(otra, '.lagrange', 'historial'), 'junction'); } catch { enlazado = false; }
    if (enlazado) {
      msg = '';
      try { h.leer(otra, r.id); } catch (err) { msg = err.message; }
      check('una carpeta enlazada se rechaza', /no es una carpeta del proyecto/.test(msg), msg);
    }
  });

  group('index.js: dónde se engancha', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'mcp-server', 'index.js'), 'utf8');
    check('el despacho envuelve handleToolCall', /historialMotores\.conHistorial\(\{[\s\S]{0,300}llamar: \(\) => \(porGo[\s\S]{0,120}\(\) => handleToolCall\(name, argsTool, ctx\)\)\s*: handleToolCall\(name, argsTool, ctx\)\)/.test(src));
    check('la identidad de quien llama va como sesión', /sesion: \(\) => identidadDeQuienLlama\(argsTool, process\.env, meta\)\.yo \|\| null/.test(src));
    const cd = src.slice(src.indexOf('async function correrDeepseekLectura('), src.indexOf('function salidaDeDeepseek('));
    // R1 F1: después de despachar, y solo si el modelo corrió (un rechazo antes de lanzar vuelve con pasos: 0).
    check('motor de API: la corrida se anota después de despachar y solo si corrió', cd.indexOf('lanzo: true') > cd.indexOf('motores.despacharLectura(') && /if \(corrida && \(r\.ok \|\| \(r\.pasos \|\| 0\) > 0\)\) \{/.test(cd) && /via: fallback \? 'respaldo' : 'directo'/.test(cd));
    const es = src.slice(src.indexOf('async function ejecutarSoloLectura('));
    const intentar = es.slice(es.indexOf('const intentar = async () => {'), es.indexOf('};', es.indexOf('const intentar = async () => {')));
    check('agy: después de lanzarAgy, y no si la puerta no lanzó (R1 F3)', intentar.indexOf('lanzo: true') > intentar.indexOf('lanzarAgy(') && /if \(corrida && !\(res && res\.lanzado === false\)\) \{/.test(intentar) && /motor: 'antigravity'/.test(intentar));
    check('anulado lo marca respuestaDeDeepseek, solo la auditoría le pasa el contexto', /if \(contexto && contexto\.corrida\) contexto\.corrida\.anulado = true;/.test(src) && /\{ herramienta: 'agy_audit', contexto \}\)/.test(src));
    check('D4: las tres tools miran el historial antes de recoger', (src.match(/corridaDelHistorial\(name, args\) \|\|/g) || []).length === 3);
    const cdh = src.slice(src.indexOf('function corridaDelHistorial('), src.indexOf('async function recogerPedidoManual('));
    check('D4: la cola gana', cdh.indexOf('CARPETAS_COLA.some') > 0 && cdh.indexOf('CARPETAS_COLA.some') < cdh.indexOf('historialMotores.leer('));
    check('D4: el id se valida antes de armar rutas (R1 F5)', cdh.indexOf("/^[0-9a-f]{6}$/.test(id)") > 0 && cdh.indexOf("/^[0-9a-f]{6}$/.test(id)") < cdh.indexOf('CARPETAS_COLA.some'));
  });

  await group('de punta a punta con el agy falso', async () => {
    const { startServer, removeFixture } = require('./lib/mcp-client');
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'feat-259-e2e-')));
    const capture = path.join(d, 'capture.jsonl');
    fs.writeFileSync(capture, '');
    const anterior = process.env.STUB_RESPONSE;
    process.env.STUB_RESPONSE = '### Informe\n\n## Verdict: PASS';
    const server = startServer({ cwd: d, captureFile: capture });
    try {
      await server.initialize();
      const r = await server.callTool('agy_audit', { target: 'git diff', cwd: d });
      const t = r.result.content[0].text;
      const m = /History: `([0-9a-f]{6})`/.exec(t);
      check('la respuesta trae la línea History', Boolean(m), t.slice(-300));
      const f = m ? leerArchivo(d, m[1]).campos : {};
      check('el archivo dice agy directo, listo y PASS', f.motor === 'antigravity' && f.via === 'directo' && f.estado === 'listo' && f.veredicto === 'PASS', JSON.stringify(f));
      if (m) {
        const again = await server.callTool('agy_audit', { pedido: m[1], cwd: d });
        check('D4: audit con pedido devuelve la corrida', /^### 📜 History [0-9a-f]{6} — audit/.test(again.result.content[0].text), again.result.content[0].text.slice(0, 200));
        const otra = await server.callTool('agy_plan', { pedido: m[1], cwd: d });
        check('D4: otro tipo de tool, error claro', otra.result.isError === true && /es de audit: pedila con esa tool/.test(otra.result.content[0].text), otra.result.content[0].text);
      }
      const vacio = await server.callTool('agy_audit', { cwd: d });
      check('un error antes de lanzar no se registra', vacio.result.isError === true && !/History:/.test(vacio.result.content[0].text));
    } finally {
      await server.stop();
      if (anterior === undefined) delete process.env.STUB_RESPONSE; else process.env.STUB_RESPONSE = anterior;
      removeFixture(d);
    }
  });

  await group('el aviso de plazo dice el plazo entero, no lo que quedaba del paso', async () => {
    const { ejecutarOpencodeGo } = require('../mcp-server/motores/opencode-go-ejecutar.js');
    const { ejecutarDeepseek } = require('../mcp-server/motores/deepseek-ejecutar.js');
    // Un fetch que no contesta hasta que lo cortan.
    const colgado = (_, o) => new Promise((_ok, mal) => o.signal.addEventListener('abort', () => mal(new Error('abort')), { once: true }));
    const go = await ejecutarOpencodeGo({ cuerpo: {} }, { timeoutMinutes: 0.0005, minutosTotales: 8, leer: async () => 'k', fetchImpl: colgado });
    check('Go: «pasó los 8 minutos»', go.error === 'OpenCode Go pasó los 8 minutos', go.error);
    const ds = await ejecutarDeepseek({ cuerpo: {} }, { timeoutMinutes: 0.0005, minutosTotales: 25, leer: async () => 'k', fetchImpl: colgado });
    check('DeepSeek: «pasó los 25 minutos»', /DeepSeek pasó los 25 minutos/.test(ds.error || ''), ds.error);
    const solo = await ejecutarOpencodeGo({ cuerpo: {} }, { timeoutMinutes: 0.0005, leer: async () => 'k', fetchImpl: colgado });
    check('sin minutosTotales, el de la llamada', solo.error === 'OpenCode Go pasó los 0.0005 minutos', solo.error);
    const src = fs.readFileSync(path.join(__dirname, '..', 'mcp-server', 'motores', 'lectura-api.js'), 'utf8');
    check('el bucle de lectura pasa el plazo entero', /timeoutMinutes: restante \/ 60000, minutosTotales: timeoutMinutes/.test(src));
  });

  for (const d of temporales) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
  report();
}

main();
