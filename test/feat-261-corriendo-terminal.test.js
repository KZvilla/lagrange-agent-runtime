/**
 * FEAT-261 — Lo que corre ahora, en el pane de Lagrange Terminal que lo pidió (`mcp-server/lib/corriendo-terminal.js`).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { check, group, report } = require('./lib/assert.js');
const ct = require('../mcp-server/lib/corriendo-terminal.js');
const motores = require('../mcp-server/motores/index.js');

const PANE = { LAGRANGE_TERM_PIPE: 'lagrange-term-x', LAGRANGE_PANE_ID: '3', LAGRANGE_PANE_TOKEN: 't0k' };
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

/** Un `reportarFn` que anota cada aviso. */
function grabador() {
  const avisos = [];
  const fn = async (datos, { env } = {}) => { avisos.push({ ...datos, _env: env }); return true; };
  return { avisos, fn };
}

async function llamada(opciones, cuerpo) {
  const g = grabador();
  const r = await ct.conAvisoTerminal({ herramienta: 'audit', args: { target: 'git diff\nsegunda línea' }, env: PANE, esperaMs: 30, reportarFn: g.fn, ...opciones, llamar: cuerpo });
  await dormir(20); // la cola de avisos corre sola
  return { r, avisos: g.avisos };
}

async function main() {
  await group('una llamada corta no avisa nada; una larga, corre y termina en orden', async () => {
    const corta = await llamada({}, async () => { await dormir(5); return 'ok'; });
    check('corta: devuelve el resultado', corta.r === 'ok');
    check('corta: ningún aviso', corta.avisos.length === 0, JSON.stringify(corta.avisos));
    const larga = await llamada({ plazoMin: 20 }, async () => { await dormir(70); return 'listo'; });
    check('larga: devuelve el resultado', larga.r === 'listo');
    check('larga: corre y termina', larga.avisos.map((a) => a.evento).join() === 'corre,termina', JSON.stringify(larga.avisos));
    const c = larga.avisos[0];
    check('corre: herramienta, objetivo (primera línea), plazo y pid', c.herramienta === 'audit' && c.objetivo === 'git diff' && c.plazo_ms === 1200000 && c.pid === process.pid, JSON.stringify(c));
    check('corre: clave de 12 hex, la misma en termina', /^[0-9a-f]{12}$/.test(c.clave) && larga.avisos[1].clave === c.clave);
    check('corre: sin motor todavía', c.motor === null && c.via === null);
    check('el entorno del pane llega a lterm', c._env === PANE);
  });

  await group('alLanzar: antes del aviso va en corre; después, actualiza; otro motor es el respaldo', async () => {
    const antes = await llamada({}, async () => { ct.alLanzar({ motor: 'opencode-go', modelo: 'deepseek-v4.1-flash', esfuerzo: 'max' }); await dormir(60); return 1; });
    const c = antes.avisos[0];
    check('antes: corre con el motor', c.evento === 'corre' && c.motor === 'opencode-go' && c.via === 'directo' && c.modelo === 'deepseek-v4.1-flash' && c.esfuerzo === 'max', JSON.stringify(c));
    check('antes: sin actualiza', antes.avisos.map((a) => a.evento).join() === 'corre,termina');
    const despues = await llamada({}, async () => {
      await dormir(45);
      ct.alLanzar({ motor: 'opencode-go', modelo: 'glm-5.3' });
      await dormir(10);
      ct.alLanzar({ motor: 'antigravity' });
      await dormir(20);
      return 2;
    });
    const ev = despues.avisos.map((a) => a.evento).join();
    check('después: corre, actualiza, actualiza, termina', ev === 'corre,actualiza,actualiza,termina', ev);
    check('primer lanzamiento: directo', despues.avisos[1].motor === 'opencode-go' && despues.avisos[1].via === 'directo' && despues.avisos[1].modelo === 'glm-5.3');
    check('otro motor: respaldo', despues.avisos[2].motor === 'antigravity' && despues.avisos[2].via === 'respaldo' && despues.avisos[2].modelo === null, JSON.stringify(despues.avisos[2]));
    let fuera = 'sin error';
    try { ct.alLanzar({ motor: 'x' }); } catch (e) { fuera = e.message; }
    check('alLanzar fuera de una llamada no hace nada', fuera === 'sin error');
  });

  await group('fuera de un pane, con el ajuste apagado o roto: nada', async () => {
    const fuera = await llamada({ env: { LAGRANGE_TERM_PIPE: 'x', LAGRANGE_PANE_ID: '1' } }, async () => { await dormir(60); return 'a'; });
    check('sin el token: nada', fuera.r === 'a' && fuera.avisos.length === 0);
    let leido = 0;
    const apagado = await llamada({ activo: () => { leido++; return false; } }, async () => { await dormir(60); return 'b'; });
    check('apagado: nada', apagado.r === 'b' && apagado.avisos.length === 0);
    check('el ajuste se mira una vez, a los 3 s', leido === 1);
    let leidoCorta = 0;
    await llamada({ activo: () => { leidoCorta++; return true; } }, async () => 'c');
    check('una llamada corta no lee el ajuste', leidoCorta === 0);
    const roto = await llamada({ activo: () => { throw new Error('config rota'); } }, async () => { await dormir(60); return 'd'; });
    check('ajuste que lanza: nada', roto.r === 'd' && roto.avisos.length === 0);
  });

  await group('errores: la tool que falla igual termina; un lterm colgado no frena la tool', async () => {
    const g = grabador();
    let error = null;
    try {
      await ct.conAvisoTerminal({ herramienta: 'run', env: PANE, esperaMs: 20, reportarFn: g.fn, llamar: async () => { await dormir(50); throw new Error('boom'); } });
    } catch (e) { error = e.message; }
    await dormir(20);
    check('el error de la tool sube igual', error === 'boom');
    check('y avisó corre y termina', g.avisos.map((a) => a.evento).join() === 'corre,termina');
    const t0 = Date.now();
    const colgado = () => new Promise(() => {});
    const r = await ct.conAvisoTerminal({ herramienta: 'run', env: PANE, esperaMs: 10, reportarFn: colgado, llamar: async () => { await dormir(40); return 'x'; } });
    check('un lterm que no contesta no frena el resultado', r === 'x' && Date.now() - t0 < 500);
    const rechaza = () => Promise.reject(new Error('no'));
    const r2 = await ct.conAvisoTerminal({ herramienta: 'run', env: PANE, esperaMs: 10, reportarFn: rechaza, llamar: async () => { await dormir(40); return 'y'; } });
    check('un lterm que falla, tampoco', r2 === 'y');
  });

  await group('dos llamadas a la vez: cada una con su motor', async () => {
    const g = grabador();
    const una = (motor, ms) => ct.conAvisoTerminal({ herramienta: 'audit', env: PANE, esperaMs: 20, reportarFn: g.fn, llamar: async () => { await dormir(ms); ct.alLanzar({ motor }); await dormir(40); } });
    await Promise.all([una('deepseek', 5), una('opencode-go', 10)]);
    await dormir(20);
    const corre = g.avisos.filter((a) => a.evento === 'corre');
    check('dos claves distintas', corre.length === 2 && corre[0].clave !== corre[1].clave);
    check('cada una con su motor, ninguna como respaldo', corre.every((a) => a.via === 'directo') && new Set(corre.map((a) => a.motor)).size === 2, JSON.stringify(corre));
  });

  await group('objetivo, nombre y plazo', async () => {
    check('objetivo: el primer campo de texto', ct.objetivoDe({ task: 'hacer X', prompt: 'otro' }) === 'hacer X');
    check('objetivo: target gana', ct.objetivoDe({ prompt: 'p', target: 't' }) === 't');
    check('objetivo: salta líneas vacías y saca controles', ct.objetivoDe({ target: '\n\n  a\tb\u0007c  \nd' }) === 'a b c');
    check('objetivo: hasta 120', ct.objetivoDe({ target: 'x'.repeat(500) }).length === 120);
    check('objetivo: sin texto, null', ct.objetivoDe({ n: 3 }) === null && ct.objetivoDe(undefined) === null);
    check('nombre: sin el prefijo de opencode', ct.nombreCorto('lagrange_audit') === 'audit' && ct.nombreCorto('session_summary') === 'session_summary');
    check('nombre: solo [a-z_], hasta 32', ct.nombreCorto('Ab-C9') === 'ab_c_' && ct.nombreCorto('a'.repeat(50)).length === 32 && ct.nombreCorto('') === 'tool');
    check('plazo: minutos a ms, con tope de 6 h', ct.plazoMs(20) === 1200000 && ct.plazoMs(1000) === 360 * 60000);
    check('plazo: inválido, null', ct.plazoMs(null) === null && ct.plazoMs(0) === null && ct.plazoMs('x') === null);
  });

  await group('reportar: lterm reportar corriendo con el JSON por stdin, nada en la línea de comandos', async () => {
    const lanzados = [];
    const falso = (cmd, args, opts) => {
      const p = new EventEmitter();
      let stdin = '';
      p.stdin = { on() {}, end: (t) => { stdin = t; setImmediate(() => p.emit('close', 0)); } };
      p.pid = 1;
      lanzados.push({ cmd, args, opts, get stdin() { return stdin; } });
      return p;
    };
    const ok = await ct.reportar({ evento: 'corre', clave: 'abc', objetivo: '& del C:\\ "x"' }, { env: PANE, lanzar: falso });
    check('resuelve true', ok === true);
    const l = lanzados[0];
    check('el comando y los argumentos fijos', l.cmd === 'lterm' && JSON.stringify(l.args) === '["reportar","corriendo"]', JSON.stringify(l.args));
    check('los datos van por stdin', JSON.parse(l.stdin).objetivo === '& del C:\\ "x"');
    check('con el entorno del pane y sin ventana', l.opts.env === PANE && l.opts.windowsHide === true);
    const tira = await ct.reportar({}, { lanzar: () => { throw new Error('no hay lterm'); } });
    check('si no se puede lanzar: false', tira === false);
    const colgado = (cmd, args) => { const p = new EventEmitter(); p.stdin = { on() {}, end() {} }; p.kill = () => { p.muerto = true; }; lanzados.push({ cmd, args, p }); return p; };
    const t0 = Date.now();
    // El tope va con `unref` (no retiene al servidor MCP): acá algo tiene que mantener vivo el proceso.
    const vivo = setInterval(() => {}, 1000);
    const venció = await ct.reportar({}, { lanzar: colgado, topeMs: 50 });
    clearInterval(vivo);
    check('un lterm colgado: false al tope', venció === false && Date.now() - t0 < 1000);
  });

  await group('de punta a punta con un lterm falso en el PATH', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'feat-261-')));
    const salida = path.join(dir, 'avisos.jsonl');
    fs.writeFileSync(path.join(dir, 'falso.js'), `const fs=require('fs');let t='';process.stdin.on('data',d=>t+=d);process.stdin.on('end',()=>{fs.appendFileSync(${JSON.stringify(salida)},JSON.stringify({args:process.argv.slice(2),datos:JSON.parse(t),pane:process.env.LAGRANGE_PANE_ID})+'\\n')});`);
    if (process.platform === 'win32') fs.writeFileSync(path.join(dir, 'lterm.cmd'), `@node "%~dp0falso.js" %*\r\n`);
    else { fs.writeFileSync(path.join(dir, 'lterm'), `#!/bin/sh\nexec node "$(dirname "$0")/falso.js" "$@"\n`); fs.chmodSync(path.join(dir, 'lterm'), 0o755); }
    const env = { ...process.env, ...PANE, PATH: `${dir}${path.delimiter}${process.env.PATH}` };
    const r = await ct.conAvisoTerminal({ herramienta: 'image', args: { prompt: 'un gato' }, env, esperaMs: 30, llamar: async () => { ct.alLanzar({ motor: 'antigravity' }); await dormir(400); return 'hecho'; } });
    let lineas = [];
    for (let i = 0; i < 60 && lineas.length < 2; i++) { await dormir(100); try { lineas = fs.readFileSync(salida, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch {} }
    check('devuelve el resultado', r === 'hecho');
    check('lterm recibió corre y termina, en orden', lineas.map((l) => l.datos.evento).join() === 'corre,termina', JSON.stringify(lineas));
    check('con los argumentos fijos y el pane heredado', lineas.every((l) => l.args.join(' ') === 'reportar corriendo' && l.pane === '3'));
    check('corre trae la herramienta, el objetivo y el motor', lineas[0] && lineas[0].datos.herramienta === 'image' && lineas[0].datos.objetivo === 'un gato' && lineas[0].datos.motor === 'antigravity');
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  });

  await group('los despachadores avisan al lanzar', async () => {
    const g = grabador();
    await ct.conAvisoTerminal({
      herramienta: 'run', env: PANE, esperaMs: 10, reportarFn: g.fn,
      llamar: () => motores.despacharAgy({ pedido: { herramienta: 'agy_run', perfil: 'lectura' }, manual: false, lanzar: async () => { await dormir(40); return { success: true }; } })
    });
    await dormir(20);
    check('despacharAgy: el motor antigravity en corre', g.avisos[0] && g.avisos[0].motor === 'antigravity', JSON.stringify(g.avisos));
    const g2 = grabador();
    await ct.conAvisoTerminal({
      herramienta: 'run', env: PANE, esperaMs: 10, reportarFn: g2.fn,
      llamar: () => motores.despacharAgy({ pedido: { herramienta: 'agy_run', perfil: 'lectura' }, manual: true, lanzar: async () => ({ success: true }) })
    });
    check('en modo manual no lanza ni avisa el motor', !g2.avisos.some((a) => a.motor));
    // Implementación S1 F2: el modelo y el esfuerzo de agy llegan en el pedido (de --model/--effort).
    const g3 = grabador();
    await ct.conAvisoTerminal({
      herramienta: 'audit', env: PANE, esperaMs: 10, reportarFn: g3.fn,
      llamar: () => motores.despacharAgy({ pedido: { herramienta: 'agy_audit', perfil: 'lectura', modelo: 'gemini-4-hydrogen', esfuerzo: 'high' }, manual: false, lanzar: async () => { await dormir(40); return { success: true }; } })
    });
    await dormir(20);
    check('despacharAgy: modelo y esfuerzo del pedido', g3.avisos[0] && g3.avisos[0].modelo === 'gemini-4-hydrogen' && g3.avisos[0].esfuerzo === 'high', JSON.stringify(g3.avisos[0]));
    const idxSrc = fs.readFileSync(path.join(__dirname, '..', 'mcp-server', 'index.js'), 'utf8');
    check('lanzarAgy y lanzarAgyStdin pasan el modelo de la línea de comandos', (idxSrc.match(/pedido: conModeloDeCli\(pedido, cliArgs\)/g) || []).length === 2);
    const src = fs.readFileSync(path.join(__dirname, '..', 'mcp-server', 'motores', 'index.js'), 'utf8');
    const i = src.indexOf('corriendoTerminal.alLanzar({ motor: motor.id, modelo, esfuerzo });');
    const pre = src.indexOf('const aislamiento = await prepararAislamiento(motor, pedido);');
    const correr = src.indexOf('const r = await correr({');
    check('despacharApi: avisa después del preflight y del aislamiento, justo antes de correr', i > pre && pre > 0 && i < correr, `${pre} ${i} ${correr}`);
    const idx = fs.readFileSync(path.join(__dirname, '..', 'mcp-server', 'index.js'), 'utf8');
    check('el despacho de tools/call envuelve el historial con el aviso', /corriendoTerminal\.conAvisoTerminal\(\{[\s\S]{0,400}llamar: \(\) => historialMotores\.conHistorial\(/.test(idx));
    check('el ajuste se lee de la config', idx.includes("activo: () => loadConfig(argsTool.cwd).avisoTerminal !== false"));
  });

  await group('implementación S1 F3: Go por el despachador real, y el respaldo en sus dos formas', async () => {
    const el = motores.elegirLlamada(null, 'audit', { engine: 'opencode-go', model: 'glm-5.3' });
    const base = { rol: 'audit', perfil: 'lectura', herramienta: 'agy_audit', prompt: 'p', origen: 'usuario', cwd: process.cwd(), denyPaths: [] };
    const contexto = (ok) => ({
      ejecutores: { lectura: async () => { await dormir(40); return ok ? { ok: true, texto: 'informe', pasos: 2, herramientas: 1, uso: {} } : { ok: false, error: 'Go caído', pasos: 1 }; } },
      modelosServidos: async () => ({ ok: true, ids: ['glm-5.3', 'deepseek-v4.1-flash'] })
    });
    const g = grabador();
    await ct.conAvisoTerminal({ herramienta: 'audit', env: PANE, esperaMs: 10, reportarFn: g.fn, llamar: () => motores.despacharLectura({ eleccion: el, pedido: base, contexto: contexto(true) }) });
    await dormir(20);
    check('despacharLectura: corre con Go, su modelo y su esfuerzo', g.avisos[0] && g.avisos[0].motor === 'opencode-go' && g.avisos[0].modelo === 'glm-5.3' && g.avisos[0].via === 'directo', JSON.stringify(g.avisos[0]));
    const rechazo = grabador();
    await ct.conAvisoTerminal({ herramienta: 'audit', env: PANE, esperaMs: 10, reportarFn: rechazo.fn, llamar: async () => {
      const r = await motores.despacharLectura({ eleccion: el, pedido: { ...base, origen: undefined }, contexto: contexto(true) });
      await dormir(30);
      return r;
    } });
    await dormir(20);
    check('un rechazo antes de lanzar no avisa ningún motor', rechazo.avisos.length === 2 && !rechazo.avisos.some((a) => a.motor), JSON.stringify(rechazo.avisos));
    // Go corre y falla; después agy: el segundo motor es el respaldo.
    const g2 = grabador();
    await ct.conAvisoTerminal({ herramienta: 'audit', env: PANE, esperaMs: 10, reportarFn: g2.fn, llamar: async () => {
      await motores.despacharLectura({ eleccion: el, pedido: base, contexto: contexto(false) });
      return motores.despacharAgy({ pedido: { herramienta: 'agy_audit', perfil: 'lectura' }, manual: false, lanzar: async () => { await dormir(20); return { success: true }; } });
    } });
    await dormir(20);
    const ev = g2.avisos.map((a) => `${a.evento}:${a.motor || ''}:${a.via || ''}`).join(' ');
    check('Go y después agy: corre con Go directo, actualiza con agy respaldo', ev === 'corre:opencode-go:directo actualiza:antigravity:respaldo termina::', ev);
    // El motor del rol ni llegó a lanzarse (esRespaldo): el primero que corre ya es el respaldo (S1 F6).
    const g3 = grabador();
    await ct.conAvisoTerminal({ herramienta: 'audit', env: PANE, esperaMs: 10, reportarFn: g3.fn, llamar: async () => {
      ct.esRespaldo();
      return motores.despacharAgy({ pedido: { herramienta: 'agy_audit', perfil: 'lectura' }, manual: false, lanzar: async () => { await dormir(40); return { success: true }; } });
    } });
    await dormir(20);
    check('esRespaldo: el primer motor ya va como respaldo', g3.avisos[0] && g3.avisos[0].motor === 'antigravity' && g3.avisos[0].via === 'respaldo', JSON.stringify(g3.avisos[0]));
    const idx = fs.readFileSync(path.join(__dirname, '..', 'mcp-server', 'index.js'), 'utf8');
    check('correrDeepseekLectura con fallback y el respaldo de agy marcan esRespaldo', /if \(fallback\) corriendoTerminal\.esRespaldo\(\);/.test(idx) && /corriendoTerminal\.esRespaldo\(\); \/\/ FEAT-261 \(S1 F6\): agy corre como respaldo/.test(idx));
  });

  await group('implementación S1 F1: el plazo de cada tool, leído recién a los 3 s', async () => {
    let leido = 0;
    const g = grabador();
    await ct.conAvisoTerminal({ herramienta: 'review', env: PANE, esperaMs: 20, reportarFn: g.fn, plazoMin: () => { leido++; return 20; }, llamar: async () => 'corta' });
    check('una llamada corta no calcula el plazo', leido === 0);
    await ct.conAvisoTerminal({ herramienta: 'review', env: PANE, esperaMs: 10, reportarFn: g.fn, plazoMin: () => { leido++; return 20; }, llamar: async () => { await dormir(40); } });
    await dormir(20);
    check('una larga, una vez, en ms', leido === 1 && g.avisos[0].plazo_ms === 1200000);
    const roto = grabador();
    await ct.conAvisoTerminal({ herramienta: 'run', env: PANE, esperaMs: 10, reportarFn: roto.fn, plazoMin: () => { throw new Error('config rota'); }, llamar: async () => { await dormir(40); } });
    await dormir(20);
    check('un plazo que lanza: sin plazo, y avisa igual', roto.avisos[0] && roto.avisos[0].plazo_ms === null);
    const idx = fs.readFileSync(path.join(__dirname, '..', 'mcp-server', 'index.js'), 'utf8');
    check('el despacho pasa plazoDeTool', idx.includes('plazoMin: () => plazoDeTool(name, argsTool),'));
    check('los defectos de los handlers: audit 25, review y research 20, run/plan/session_summary de la config', /PLAZO_FIJO = Object\.freeze\(\{ agy_audit: 25, agy_review: 20, agy_research: 20 \}\)/.test(idx) && /PLAZO_DE_CONFIG = new Set\(\['agy_run', 'agy_plan', 'agy_session_summary'\]\)/.test(idx));
    for (const [tool, min] of [['agy_audit', 25], ['agy_review', 20], ['agy_research', 20]]) {
      const caso = idx.indexOf(`case '${tool}': {`);
      const linea = idx.slice(caso, caso + 4000).match(/const timeoutMin = args\.timeout_minutes \|\| (\d+);/);
      check(`${tool}: el defecto del handler sigue siendo ${min}`, linea && Number(linea[1]) === min, linea && linea[0]);
    }
  });

  await group('implementación S1 F4: un lterm que no existe de verdad resuelve false enseguida', async () => {
    const { spawn } = require('node:child_process');
    const vivo = setInterval(() => {}, 1000);
    const t0 = Date.now();
    const r = await ct.reportar({ evento: 'corre' }, { lanzar: (c, a, o) => spawn('lagrange-no-existe-261', a, { ...o, shell: false }) });
    clearInterval(vivo);
    check('false, por el evento error del hijo', r === false);
    check('sin esperar el tope de 4 s', Date.now() - t0 < 2000, String(Date.now() - t0));
  });

  report();
}

main();
