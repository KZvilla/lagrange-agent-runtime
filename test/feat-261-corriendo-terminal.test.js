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
    const src = fs.readFileSync(path.join(__dirname, '..', 'mcp-server', 'motores', 'index.js'), 'utf8');
    const i = src.indexOf('corriendoTerminal.alLanzar({ motor: motor.id, modelo, esfuerzo });');
    const pre = src.indexOf('const aislamiento = await prepararAislamiento(motor, pedido);');
    const correr = src.indexOf('const r = await correr({');
    check('despacharApi: avisa después del preflight y del aislamiento, justo antes de correr', i > pre && pre > 0 && i < correr, `${pre} ${i} ${correr}`);
    const idx = fs.readFileSync(path.join(__dirname, '..', 'mcp-server', 'index.js'), 'utf8');
    check('el despacho de tools/call envuelve el historial con el aviso', /corriendoTerminal\.conAvisoTerminal\(\{[\s\S]{0,400}llamar: \(\) => historialMotores\.conHistorial\(/.test(idx));
    check('el ajuste se lee de la config', idx.includes("activo: () => loadConfig(argsTool.cwd).avisoTerminal !== false"));
  });

  report();
}

main();
