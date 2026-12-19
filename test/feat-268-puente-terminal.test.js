/**
 * FEAT-268 (Lagrange Desktop) — El puente agy → Lagrange Terminal de la status line (`agy-plugin/scripts/puente-terminal.mjs`):
 * qué informa y cuándo, que los dibujos solapados no lo desordenen, que no insista si la terminal no lo aplica y que no
 * demore el dibujo. `lterm` es falso: ninguna prueba habla con la terminal ni lanza agy.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { check, group, report } = require('./lib/assert');
const { temporalQueSeBorra } = require('./lib/temporales');

/** Qué se mira, lo que dio, lo que tenía que pasar y si pasó. */
const ver = (que, dio, espera, ok) => check(que + ': ' + espera, ok === true, 'dio ' + dio);

const SCRIPTS = path.join(__dirname, '..', 'agy-plugin', 'scripts');
const ID = '33f27a0f-5880-47e0-a77c-362d97893e6d';
const tmp = temporalQueSeBorra('feat268-puente-');
process.env.LOCALAPPDATA = process.env.XDG_RUNTIME_DIR = tmp;

const SIN_PANE = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^LAGRANGE_/.test(k)));
let pane = 0;
const paneNuevo = () => ({ ...SIN_PANE, LAGRANGE_PANE_TOKEN: `secreto-${++pane}`, LAGRANGE_PANE_ID: String(pane), LAGRANGE_TERM_PIPE: 'pipe-de-prueba' });

async function main() {
  const p = await import(pathToFileURL(path.join(SCRIPTS, 'puente-terminal.mjs')).href);
  const dibujo = (agent_state, conversation_id = ID, mas = {}) => ({ agent_state, conversation_id, cwd: 'C:\\p', ...mas });
  const juntar = () => { const l = []; return { l, lanzar: (b) => l.push(b) }; };
  /** Una terminal falsa: anota los pedidos y contesta con `responde(args, n)`. */
  const terminal = (responde = () => ({ ok: true, aplicado: true })) => {
    const pedidos = [];
    const correr = async (args, env) => {
      pedidos.push({ que: args.filter((a) => a !== '--json' && a !== 'reportar').join(' '), cwd: env.LAGRANGE_HOOK_CWD });
      return responde(args, pedidos.length);
    };
    return { pedidos, correr, lista: () => pedidos.map((x) => x.que).join(' | ') };
  };
  const sinEspera = async () => {};

  await group('Qué informa según el estado de agy', () => {
    const q = (d) => { const r = p.quiere(d); return `${r.sesion ? 'id' : '-'} ${r.evento || '-'} ${r.abre ? 'abre' : 'sigue'}`; };
    ver('authenticating sin id: agy arranca', q(dibujo('authenticating', '')), 'empieza de cero', q(dibujo('authenticating', '')) === '- - abre');
    ver('idle', q(dibujo('idle')), 'fin', q(dibujo('idle')) === 'id fin sigue');
    for (const e of ['working', 'tool_use']) ver(e, q(dibujo(e)), 'trabaja', q(dibujo(e)) === 'id trabaja sigue');
    const permiso = q(dibujo('tool_use', ID, { tool_confirmation_pending: true }));
    ver('con un permiso a la vista', permiso, 'permiso, no trabaja', permiso === 'id permiso sigue');
    for (const e of ['reviewing', 'error', undefined]) ver(`estado ${e}`, q(dibujo(e)), 'ningún evento', q(dibujo(e)) === 'id - sigue');
    for (const malo of ['-r', 'a b', 'a;b', '../x', 'x'.repeat(129), 3]) {
      ver(`id ${String(malo).slice(0, 8)}`, p.quiere(dibujo('idle', malo)).sesion, 'no pasa a una línea de comandos', p.quiere(dibujo('idle', malo)).sesion === null);
    }
    ver('entrada rara', q(null), 'nada', q(null) === '- - abre');
  });

  await group('Cuándo lanza: solo en un pane y solo si algo cambió', async () => {
    const { l, lanzar } = juntar();
    p.avisar(dibujo('working'), { env: SIN_PANE, lanzar });
    ver('fuera de un pane', l.length, 'nada', l.length === 0 && !fs.existsSync(path.join(tmp, 'lagrange')));
    const env = paneNuevo();
    p.avisar(dibujo('authenticating', ''), { env, lanzar, t: 1 });
    p.avisar(dibujo('idle', ''), { env, lanzar, t: 2 });
    ver('agy recién abierto, sin conversación', l.length, 'nada que informar', l.length === 0);
    p.avisar(dibujo('working'), { env, lanzar, t: 3 });
    ver('el primer mensaje', l.length, 'lanza', l.length === 1);
    ver('el nombre de los archivos', path.basename(l[0]), 'sin el token', !l[0].includes('secreto'));
    const t = terminal();
    await p.informar(l[0], { env, correr: t.correr, espera: sinEspera });
    ver('lo que informa', t.lista(), 'la sesión y después el estado', t.lista() === `sesion --agy ${ID} | pre_tool_use --agy`);
    ver('la carpeta', t.pedidos[0].cwd, 'por el entorno, nunca en la línea', t.pedidos[0].cwd === 'C:\\p');
    for (let i = 4; i < 40; i++) p.avisar(dibujo('working'), { env, lanzar, t: i });
    ver('36 dibujos iguales', l.length, 'ningún proceso más', l.length === 1);
    p.avisar(dibujo('idle'), { env, lanzar, t: 50 });
    ver('termina el turno', l.length, 'lanza otra vez', l.length === 2);
    await p.informar(l[0], { env, correr: t.correr, espera: sinEspera });
    ver('solo lo que cambió', t.lista(), 'stop, sin repetir la sesión', t.lista().endsWith('| pre_tool_use --agy | stop --agy') && t.pedidos.length === 3);
    ver('después de informar', fs.readdirSync(path.dirname(l[0])).join(' '), 'sin candados ni temporales', !fs.readdirSync(path.dirname(l[0])).some((f) => /candado|anotar|tmp/.test(f)));
  });

  await group('Un agy nuevo en el mismo pane con la misma conversación se informa otra vez', async () => {
    const env = paneNuevo(); const { l, lanzar } = juntar(); const t = terminal();
    const vuelta = async (desde) => {
      p.avisar(dibujo('authenticating', ''), { env, lanzar, t: desde });
      p.avisar(dibujo('idle'), { env, lanzar, t: desde + 1 });
      await p.informar(p.base(env), { env, correr: t.correr, espera: sinEspera });
    };
    await vuelta(10);
    ver('retomar', t.lista(), 'la sesión; el idle de un agy que no empezó nada, no', t.lista() === `sesion --agy ${ID}`);
    await vuelta(100);
    ver('salir y retomar la misma', t.pedidos.length, 'otra vez la sesión (la terminal la olvidó al salir agy)', t.pedidos.length === 2);
  });

  await group('Dibujos solapados: vale el más nuevo', async () => {
    const env = paneNuevo(); const { l, lanzar } = juntar();
    p.avisar(dibujo('working'), { env, lanzar, t: 10 });
    p.avisar(dibujo('idle'), { env, lanzar, t: 30 });
    p.avisar(dibujo('tool_use', ID, { tool_confirmation_pending: true }), { env, lanzar, t: 20 }); // empezó antes, llegó tarde
    const q = JSON.parse(fs.readFileSync(`${p.base(env)}.quiere.json`, 'utf8'));
    ver('el que llegó tarde', q.evento, 'no pisa', q.evento === 'fin');
    // Uno igual al anterior también cuenta: frena al que empezó entre los dos.
    p.avisar(dibujo('idle'), { env, lanzar, t: 60 });
    p.avisar(dibujo('working'), { env, lanzar, t: 50 });
    const q2 = JSON.parse(fs.readFileSync(`${p.base(env)}.quiere.json`, 'utf8'));
    ver('un viejo entre dos iguales', `${q2.evento} ${q2.t}`, 'no pisa', q2.evento === 'fin' && q2.t === 60);
    // Cambia mientras se informa: el mismo proceso se pone al día, y otro a la vez no hace nada.
    const env2 = paneNuevo(); const b = p.base(env2);
    p.avisar(dibujo('working'), { env: env2, lanzar, t: 1 });
    let otro = 0;
    const t = terminal((args) => {
      if (args.includes('pre_tool_use')) p.avisar(dibujo('tool_use', ID, { tool_confirmation_pending: true }), { env: env2, lanzar: () => {}, t: 2 });
      return { ok: true, aplicado: true };
    });
    await Promise.all([p.informar(b, { env: env2, correr: t.correr, espera: sinEspera }),
      p.informar(b, { env: env2, correr: async () => { otro++; return { aplicado: true }; }, espera: sinEspera })]);
    ver('en orden', t.lista(), 'sesión, trabaja, permiso', t.lista() === `sesion --agy ${ID} | pre_tool_use --agy | notification --tipo permission_prompt --agy`);
    ver('el segundo proceso', otro, 'con el candado tomado, nada', otro === 0);
  });

  await group('Si la terminal no lo aplica, reintenta poco y hace una pausa', async () => {
    const env = paneNuevo(); const { l, lanzar } = juntar();
    const t0 = Date.now();
    p.avisar(dibujo('working'), { env, lanzar, t: t0 });
    // La terminal todavía no vio a agy: al segundo intento sí.
    let t = terminal((_, n) => ({ ok: true, aplicado: n !== 1 }));
    await p.informar(l[0], { env, correr: t.correr, espera: sinEspera });
    ver('tarda en verlo', t.pedidos.length, 'un reintento y sigue', t.pedidos.length === 3);
    // La restauración apagada: la sesión se rechaza siempre, el estado se informa igual.
    const env2 = paneNuevo(); const b2 = p.base(env2);
    p.avisar(dibujo('working'), { env: env2, lanzar, t: t0 });
    t = terminal((args) => (args.includes('sesion') ? { ok: true, aplicado: false, error: 'apagada' } : { ok: true, aplicado: true }));
    await p.informar(b2, { env: env2, correr: t.correr, espera: sinEspera });
    ver('solo la sesión rechazada', t.lista(), 'tres intentos, y el estado pasa', t.pedidos.length === 4 && t.lista().endsWith('pre_tool_use --agy'));
    l.length = 0;
    for (let i = 1; i < 30; i++) p.avisar(dibujo('working'), { env: env2, lanzar, t: t0 + i });
    ver('en la pausa', l.length, 'no lanza procesos', l.length === 0);
    p.avisar(dibujo('idle'), { env: env2, lanzar, t: t0 + 40 });
    ver('el estado cambia en la pausa de la sesión', l.length, 'se informa', l.length === 1);
    p.avisar(dibujo('idle'), { env: env2, lanzar, t: Date.now() + 61_000 });
    ver('pasada la pausa', l.length, 'vuelve a probar', l.length === 2);
    // Una terminal que no contesta (lterm colgado o ausente).
    const env3 = paneNuevo(); const b3 = p.base(env3);
    p.avisar(dibujo('working'), { env: env3, lanzar, t: t0 });
    t = terminal(() => null);
    await p.informar(b3, { env: env3, correr: t.correr, espera: sinEspera });
    ver('sin respuesta', t.pedidos.length, 'tres por cosa y termina', t.pedidos.length === 6);
  });

  await group('Lo que anota un arranque', () => {
    const a = (d, antes, t) => p.anotacion(p.quiere(d), antes, t);
    const uno = a(dibujo('working', ''), null, 5);
    ver('trabaja antes de tener id', uno.evento, 'se anota', uno.evento === 'trabaja' && uno.abre === 5 && uno.sesion === null);
    const dos = a(dibujo('working'), uno, 6);
    ver('llega el id', JSON.stringify(dos), 'es el mismo arranque', dos.abre === 5 && dos.sesion === ID && dos.evento === 'trabaja');
    const tres = a(dibujo('authenticating', ''), dos, 7);
    ver('otro agy', JSON.stringify(tres), 'de cero', tres.abre === 7 && tres.sesion === null && tres.evento === null);
    const cuatro = a(dibujo('idle'), a(dibujo('idle', ''), tres, 8), 9);
    ver('idle sin haber trabajado', JSON.stringify(cuatro), 'sin evento, mismo arranque', cuatro.abre === 7 && cuatro.evento === null && cuatro.sesion === ID);
    const cinco = a(dibujo('reviewing'), dos, 10);
    ver('un estado que no informa', cinco.evento, 'queda el que estaba', cinco.evento === 'trabaja' && cinco.sesion === ID);
  });

  await group('Tiempo agotado, intentos y archivos tocados (auditoría de la implementación)', async () => {
    const { lanzar } = juntar();
    // F4: se acaba el tiempo con algo pendiente: otro toma la posta, y sin candado.
    const env = paneNuevo(); const b = p.base(env); let posta = 0;
    p.avisar(dibujo('working'), { env, lanzar, t: 1 });
    await p.informar(b, { env, correr: terminal().correr, espera: sinEspera });
    p.avisar(dibujo('tool_use', ID, { tool_confirmation_pending: true }), { env, lanzar, t: 2 });
    await p.informar(b, { env, vida: 30, relevar: () => { posta += fs.existsSync(`${b}.candado`) ? 100 : 1; }, espera: sinEspera,
      correr: async () => { await new Promise((r) => setTimeout(r, 50)); p.avisar(dibujo('idle'), { env, lanzar: () => {}, t: 3 }); return { aplicado: true }; } });
    ver('se acaba el tiempo', posta, 'pasa la posta una vez, con el candado libre', posta === 1);
    const t = terminal();
    await p.informar(b, { env, correr: t.correr, espera: sinEspera, relevar: () => { posta++; } });
    ver('el que sigue', t.lista(), 'llega al fin del turno', t.lista() === 'stop --agy' && posta === 1);
    // F5: lo que falla y cambia en la espera no hereda los intentos.
    const env2 = paneNuevo(); const b2 = p.base(env2); let n = 0;
    p.avisar(dibujo('tool_use', ID, { tool_confirmation_pending: true }), { env: env2, lanzar, t: 1 });
    const vistos = [];
    await p.informar(b2, { env: env2, espera: async () => { if (++n === 2) p.avisar(dibujo('working'), { env: env2, lanzar, t: 2 }); },
      correr: async (args) => { const q = args.filter((x) => !/^--|reportar/.test(x))[0]; vistos.push(q); return { aplicado: q === 'sesion' || vistos.filter((v) => v === 'pre_tool_use').length === 3 }; } });
    ver('cambia tras dos fallos', vistos.join(' '), 'tiene sus tres intentos', vistos.join(' ') === 'sesion notification notification pre_tool_use pre_tool_use pre_tool_use');
    // F6: un archivo cambiado a mano no llega a una línea de comandos.
    for (const malo of [{ t: 1, abre: 1, sesion: 'x & calc', evento: null }, { t: 1, abre: 1, sesion: null, evento: 'constructor' }, { sesion: ID }, [], 'x']) {
      fs.writeFileSync(`${b2}.quiere.json`, JSON.stringify(malo)); fs.rmSync(`${b2}.hecho.json`, { force: true });
      const m = terminal(); await p.informar(b2, { env: env2, correr: m.correr, espera: sinEspera });
      ver(`archivo ${JSON.stringify(malo).slice(0, 40)}`, m.lista(), 'no se manda nada', m.pedidos.length === 0);
    }
    // F3: un candado huérfano se retoma; uno vivo, no.
    const env3 = paneNuevo(); const b3 = p.base(env3); const c3 = `${b3}.candado`;
    p.avisar(dibujo('working'), { env: env3, lanzar, t: 1 });
    fs.writeFileSync(c3, 'otro');
    let m = terminal(); await p.informar(b3, { env: env3, correr: m.correr, espera: sinEspera });
    ver('candado de otro', m.pedidos.length, 'no informa ni lo borra', m.pedidos.length === 0 && fs.readFileSync(c3, 'utf8') === 'otro');
    const hace = new Date(Date.now() - 120_000); fs.utimesSync(c3, hace, hace);
    m = terminal(); await p.informar(b3, { env: env3, correr: m.correr, espera: sinEspera });
    ver('candado huérfano', m.pedidos.length, 'se retoma y queda libre', m.pedidos.length === 2 && !fs.existsSync(c3));
    // La limpieza, solo de lo propio.
    const dir = path.dirname(b3); const viejo = new Date(Date.now() - 8 * 86_400_000);
    for (const f of ['ajeno.txt', `${'a'.repeat(24)}.hecho.json`]) { fs.writeFileSync(path.join(dir, f), 'x'); fs.utimesSync(path.join(dir, f), viejo, viejo); }
    p.avisar(dibujo('idle'), { env: env3, lanzar, t: 2 }); await p.informar(b3, { env: env3, correr: m.correr, espera: sinEspera });
    ver('limpieza', fs.readdirSync(dir).filter((f) => /ajeno|a{24}/.test(f)).join(' '), 'borra lo viejo propio y nada más', fs.existsSync(path.join(dir, 'ajeno.txt')) && !fs.existsSync(path.join(dir, `${'a'.repeat(24)}.hecho.json`)));
  });

  await group('Procesos de verdad anotando a la vez: queda el más nuevo (F2)', async () => {
    const env = paneNuevo();
    const codigo = `import(${JSON.stringify(pathToFileURL(path.join(SCRIPTS, 'puente-terminal.mjs')).href)}).then((p) => {
      const estados = ['working', 'idle', 'tool_use'];
      for (let i = 0; i < 40; i++) { const t = Number(process.argv[1]) + i * 8; p.avisar({ agent_state: estados[t % 3], conversation_id: 'c' + t, cwd: 'x' }, { t, lanzar() {}, paciencia: 20000 }); }
    });`;
    const hijos = Array.from({ length: 8 }, (_, i) => new Promise((ok) => spawn(process.execPath, ['-e', codigo, String(1 + i)], { env, stdio: 'ignore', windowsHide: true }).on('close', ok)));
    const salidas = await Promise.all(hijos);
    const q = JSON.parse(fs.readFileSync(`${p.base(env)}.quiere.json`, 'utf8'));
    ver('8 procesos, 320 dibujos', JSON.stringify(q), 'el último por su hora', salidas.every((c) => c === 0) && q.t === 320 && q.sesion === 'c320');
  });

  await group('lterm de verdad (falso en el PATH): argumentos, JSON y tope', async () => {
    const bin = path.join(tmp, 'bin'); fs.mkdirSync(bin);
    const nota = path.join(tmp, 'args.txt');
    const js = path.join(bin, 'falso.js');
    fs.writeFileSync(js, `require('fs').appendFileSync(${JSON.stringify(nota)}, process.argv.slice(2).join(' ') + '\\n'); if (process.argv.includes('stop')) setTimeout(() => {}, 20000); else console.log(JSON.stringify({ ok: true, aplicado: true }));`);
    fs.writeFileSync(path.join(bin, 'lterm.cmd'), `@echo off\r\n"${process.execPath}" "${js}" %*\r\n`);
    fs.writeFileSync(path.join(bin, 'lterm'), `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 });
    const clave = Object.keys(SIN_PANE).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
    const env = { ...paneNuevo(), [clave]: `${bin}${path.delimiter}${SIN_PANE[clave]}` };
    const r = await p.lterm(['reportar', 'sesion', '--agy', ID, '--json'], env);
    ver('contesta', JSON.stringify(r), 'el JSON', Boolean(r && r.aplicado === true));
    const t0 = Date.now();
    const colgado = await p.lterm(['reportar', 'stop', '--json'], env, 1500);
    ver('colgado', `${colgado} en ${Date.now() - t0} ms`, 'se corta al tope', colgado === null && Date.now() - t0 < 6000);

    // La status line entera: dibuja lo mismo, no espera al puente y el proceso aparte informa.
    fs.rmSync(nota);
    const datos = JSON.stringify({ ...dibujo('working'), model: { display_name: 'M' }, context_window: { used_percentage: 10 } });
    const correr = (e) => spawnSync(process.execPath, [path.join(SCRIPTS, 'statusline.mjs')], { input: datos, env: e, encoding: 'utf8', windowsHide: true, timeout: 15000 });
    const fuera = correr(SIN_PANE); const dentro = correr(env);
    ver('lo que dibuja', JSON.stringify(dentro.stdout).slice(0, 60), 'igual que fuera de un pane', dentro.status === 0 && dentro.stdout === fuera.stdout && dentro.stdout.length > 0 && !dentro.stderr);
    let visto = '';
    for (let i = 0; i < 100 && visto.split('\n').length < 3; i++) {
      await new Promise((x) => setTimeout(x, 100));
      visto = fs.existsSync(nota) ? fs.readFileSync(nota, 'utf8') : '';
    }
    ver('lo que informó', JSON.stringify(visto), 'sesión y estado', visto === `reportar sesion --agy ${ID} --json\nreportar pre_tool_use --agy --json\n`);
    for (let i = 0; i < 50 && fs.existsSync(`${p.base(env)}.candado`); i++) await new Promise((x) => setTimeout(x, 100));
  });

  report();
}

main().catch((err) => { console.error(err); process.exit(1); });
