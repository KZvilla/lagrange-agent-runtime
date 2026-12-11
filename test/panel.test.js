/**
 * FEAT-101 — Los datos del panel de Lagrange: `hooks/panel.js`, corrido como proceso, como lo corre el mod. Todo en directorios temporales.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync, spawn } = require('child_process');
const http = require('http');
const { check, group, report } = require('./lib/assert');
const { temporalQueSeBorra } = require('./lib/temporales');

const PANEL = path.join(__dirname, '..', 'hooks', 'panel.js');

// FEAT-105 — El bridge y las almas también al temporal: si no, `foto` le habla al daemon real.
// BE-095 — PATH y LOCALAPPDATA al temporal: `foto` no encuentra agy y nunca lo lanza.
const entorno = (home, extraEnv = {}) => {
  const sinBin = path.join(home, 'sin-bin');
  const sinLocal = path.join(home, 'sin-localappdata');
  fs.mkdirSync(sinBin, { recursive: true });
  fs.mkdirSync(sinLocal, { recursive: true });
  return {
    ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: '', PATH: sinBin, LOCALAPPDATA: sinLocal,
    TELEGRAM_BRIDGE_DATA_DIR: path.join(home, 'bridge'), LAGRANGE_ALMAS_DIR: path.join(home, 'almas'), ...extraEnv
  };
};

function panel(modo, cwd, home, extraEnv) {
  const r = spawnSync(process.execPath, [PANEL, modo, cwd], { encoding: 'utf8', timeout: 15000, env: entorno(home, extraEnv) });
  let j = null;
  try { j = JSON.parse(r.stdout); } catch {}
  return { ...r, j };
}

/** Con `spawn` async: con `spawnSync`, un servidor HTTP de este mismo proceso no puede contestar. */
function panelAsync(modo, cwd, home, extraEnv) {
  return new Promise((resolve) => {
    const hijo = spawn(process.execPath, [PANEL, modo, cwd], { env: entorno(home, extraEnv) });
    let stdout = '';
    hijo.stdout.on('data', (d) => { stdout += d; });
    hijo.on('close', (status) => {
      let j = null;
      try { j = JSON.parse(stdout); } catch {}
      resolve({ status, stdout, j });
    });
  });
}

async function main() {
  const hace = (min) => new Date(Date.now() - min * 60000).toISOString();

  await group('panel.js foto: cuota y versiones, sin rutas', () => {
    const home = temporalQueSeBorra('panel-foto-');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'antigravity-usage.json'), JSON.stringify({
      session: { total_calls: 1, total_tokens: 1 },
      cuota: {
        antigravity: { grupos: { gemini: { ventana_5h: 0.1, ventana_7d: 0.25 } }, cuenta: 'cr***@gmail.com', visto_en: hace(5) },
        claude: { ventana_5h: 0.2, ventana_7d: 0.3, visto_en: hace(9) }
      }
    }));
    const cwd = temporalQueSeBorra('panel-foto-cwd-');
    const r = panel('foto', cwd, home);
    const j = r.j || {};
    check('exit 0 con sus secciones, sin las retiradas (BE-192)', r.status === 0 && !('fanout' in j) && !('metas' in j) && !('programaciones' in j) && 'cuota' in j && 'versiones' in j, r.stdout + r.stderr);
    check('la cuota de agy por grupo, como fracción usada', j.cuota?.antigravity?.grupos?.gemini?.ventana5h === 0.1 && j.cuota.antigravity.grupos.gemini.ventana7d === 0.25, JSON.stringify(j.cuota));
    check('sin la cuenta enmascarada de agy', !r.stdout.includes('gmail') && !('cuenta' in (j.cuota?.antigravity || {})));
    check('la cuota de Claude', j.cuota?.claude?.ventana5h === 0.2);
    // BE-092 — El panel dice de cuándo es cada cuota: el dato tiene que llegar.
    check('vistoEn de Claude y de agy en la foto', typeof j.cuota?.claude?.vistoEn === 'string' && typeof j.cuota?.antigravity?.vistoEn === 'string', JSON.stringify(j.cuota));
    check('versiones: esta copia y la cuenta principal', typeof j.versiones?.propia === 'string' && j.versiones.cuentas.some((c) => c.cuenta === 'principal'), JSON.stringify(j.versiones));
    const sinBarras = (p) => p.replace(/\\/g, '/');
    check('ninguna ruta del temporal en la salida', !sinBarras(r.stdout).includes(sinBarras(home)) && !sinBarras(r.stdout).includes(sinBarras(cwd)) && !r.stdout.includes('dir'), r.stdout);
    fs.writeFileSync(path.join(home, '.claude', 'antigravity-usage.json'), '{ roto');
    const roto = panel('foto', cwd, home);
    check('una sección sin datos queda null y las demás salen igual', roto.status === 0 && roto.j?.cuota === null && roto.j?.versiones, roto.stdout);
    check('un modo desconocido (o uno retirado): exit 0 con error', panel('otro', cwd, home).j?.error === 'modo desconocido' && panel('fanout', cwd, home).j?.error === 'modo desconocido');
  });

  // FEAT-105 — Las secciones nuevas de foto.
  await group('panel.js foto: almas y worktrees huérfanos, sin rutas', () => {
    const home = temporalQueSeBorra('panel-105-');
    fs.mkdirSync(path.join(home, 'almas', '.pendientes'), { recursive: true });
    fs.writeFileSync(path.join(home, 'almas', '.pendientes', 'a.json'), '{}');
    fs.writeFileSync(path.join(home, 'almas', '.pendientes', 'b.json'), '{}');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    // BE-192 — La de los agentes ya no cuenta; la de las almas, sí, y una ilegible no tapa a las demás.
    fs.writeFileSync(path.join(home, '.claude', 'lagrange-cuarentena.json'), JSON.stringify({ entradas: [{ id: 'q_a', agente: 'x', creada: hace(1), decisions: [{ what: 'usar v2', why: 'doc' }] }] }));
    fs.mkdirSync(path.join(home, 'bridge'), { recursive: true });
    // FEAT-127 — Almas activas en 24 h: sin memoria, sin usuario.md, sin el resumen del diario.
    const alma = (clave, nombre, eventos) => {
      fs.mkdirSync(path.join(home, 'almas', clave), { recursive: true });
      if (nombre) fs.writeFileSync(path.join(home, 'almas', clave, 'alma.md'), `# ${nombre}\n\nidentidad\n`);
      fs.writeFileSync(path.join(home, 'almas', clave, 'memoria.md'), '- [m1] [2026-10-01] MEMORIA-PRIVADA\n');
      fs.writeFileSync(path.join(home, 'almas', clave, 'diario.jsonl'), eventos.map((e) => JSON.stringify({ resumen: 'RESUMEN-PRIVADO', ...e })).join('\n') + '\n');
    };
    fs.writeFileSync(path.join(home, 'almas', 'usuario.md'), '- [u1] USUARIO-PRIVADO\n');
    const haceMs = (ms) => new Date(Date.now() - ms).toISOString();
    alma('alya', 'Alya', [{ ts: haceMs(5 * 3600e3), superficie: 'web' }, { ts: haceMs(2 * 3600e3), superficie: 'web' }]);
    alma('diego-alvarez', 'Diego Alvarez', [{ ts: haceMs(10 * 60e3), superficie: 'narracion' }]);
    alma('vieja', 'Vieja', [{ ts: haceMs(3 * 24 * 3600e3), superficie: 'web' }]);
    alma('rara', null, [{ ts: haceMs(30 * 60e3), superficie: 'Con Espacio' }]);
    alma('otra', 'Otra', [{ ts: haceMs(60 * 60e3), superficie: 'telegram' }]);
    fs.writeFileSync(path.join(home, 'almas', 'alya', 'cuarentena.json'), JSON.stringify({ version: 1, entradas: [{ id: 'qa_1', creada: hace(1), operaciones: [] }, { id: 'qa_2', creada: hace(1), operaciones: [] }] }));
    fs.writeFileSync(path.join(home, 'almas', 'otra', 'cuarentena.json'), '{ roto');
    const cwd = temporalQueSeBorra('panel-105-cwd-');
    fs.mkdirSync(path.join(cwd, '.worktrees', 'viva'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.worktrees', 'viva', '.git'), 'gitdir: x');
    fs.mkdirSync(path.join(cwd, '.worktrees', 'vacia'), { recursive: true });
    fs.mkdirSync(path.join(cwd, '.worktrees', 'con-restos', 'algo'), { recursive: true });
    const r = panel('foto', cwd, home);
    const j = r.j || {};
    check('exit 0 con una línea de JSON (no {})', r.status === 0 && 'almas' in j && 'worktrees' in j, r.stdout + r.stderr);
    check('almas: 2 pendientes y 2 en cuarentena', j.almas?.pendientes === 2 && j.almas?.cuarentena === 2, JSON.stringify(j.almas));
    const rec = j.almas?.recientes || [];
    check('FEAT-127: las 3 más recientes de las últimas 24 h, en orden', rec.map((x) => x.nombre).join() === 'Diego Alvarez,rara,Otra', JSON.stringify(rec));
    check('FEAT-127: superficie rara → null; nombre de alma.md o la clave', rec[1]?.superficie === null && rec[0]?.superficie === 'narracion' && Number.isFinite(rec[0]?.ts));
    check('FEAT-127: nada de memoria, usuario.md ni resumen del diario', !/PRIVAD/.test(r.stdout));
    check('worktrees: solo las sin .git, con la vacía marcada', JSON.stringify(j.worktrees) === JSON.stringify([{ nombre: 'con-restos', vacia: false }, { nombre: 'vacia', vacia: true }]), JSON.stringify(j.worktrees));
    check('agentes sin enlace', j.agentes?.estado === 'sin-enlace', JSON.stringify(j.agentes));
    const sinBarras = (s) => s.replace(/\\/g, '/');
    check('ninguna ruta del temporal', !sinBarras(r.stdout).includes(sinBarras(home)) && !sinBarras(r.stdout).includes(sinBarras(cwd)), r.stdout);
    const limpio = temporalQueSeBorra('panel-105-limpio-');
    const s = panel('foto', limpio, limpio).j || {};
    check('sin .worktrees: [] y ceros', Array.isArray(s.worktrees) && s.worktrees.length === 0 && s.almas?.pendientes === 0, JSON.stringify(s));
  });

  await group('panel.js foto: agentes del daemon (servidor HTTP local con token)', async () => {
    const home = temporalQueSeBorra('panel-105-ag-');
    fs.mkdirSync(path.join(home, 'bridge'), { recursive: true });
    const TOKEN = 'tok-prueba';
    const vistos = [];
    const servidor = http.createServer((req, res) => {
      vistos.push(req.headers['x-lagrange-token']);
      if (req.headers['x-lagrange-token'] !== TOKEN) { res.writeHead(403); res.end('{}'); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, sesiones: [{ nodo: 'casa', nombre: 'spica', host: 'PC-SECRETA', proyecto: 'repo', desde: hace(5), silenciada: false, cwd: 'C:/ruta/secreta' }], aviso: 'solo este nodo' }));
    });
    await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${servidor.address().port}`;
      fs.writeFileSync(path.join(home, 'bridge', 'enlace.json'), JSON.stringify({ url, token: TOKEN, pid: process.pid }));
      const r = await panelAsync('foto', home, home);
      const a = r.j?.agentes || {};
      check('con enlace y token: las sesiones', a.estado === 'ok' && a.sesiones?.[0]?.nombre === 'spica' && a.aviso === 'solo este nodo' && vistos[0] === TOKEN, r.stdout);
      check('proyectadas: sin host ni cwd', !r.stdout.includes('PC-SECRETA') && !r.stdout.includes('ruta/secreta'), r.stdout);
    } finally {
      await new Promise((r) => servidor.close(r));
    }
    // Un daemon que no contesta: la sección cae a null en ~2 s y el resto sale igual.
    const mudo = http.createServer(() => {});
    await new Promise((r) => mudo.listen(0, '127.0.0.1', r));
    try {
      fs.writeFileSync(path.join(home, 'bridge', 'enlace.json'), JSON.stringify({ url: `http://127.0.0.1:${mudo.address().port}`, token: TOKEN, pid: process.pid }));
      const inicio = Date.now();
      const r = await panelAsync('foto', home, home);
      check('daemon mudo: agentes null, el resto sale', r.status === 0 && r.j && r.j.agentes === null && r.j.almas && Date.now() - inicio < 8000, r.stdout);
    } finally {
      mudo.closeAllConnections?.();
      await new Promise((r) => mudo.close(r));
    }
  });

  // BE-095 — `foto` refresca la cuota de agy (a pedido) antes de leerla; los modos livianos, nunca.
  await group('panel.js: foto refresca la cuota de agy, red no', async () => {
    const { main } = require('../hooks/panel.js');
    const home = temporalQueSeBorra('panel-095-');
    let llamadas = 0;
    const refrescar = async () => { llamadas++; return { ok: true, fresca: true }; };
    await main(['red', home], entorno(home), { refrescar });
    check('red no refresca', llamadas === 0);
    const r = await main(['foto', home], entorno(home), { refrescar });
    check('foto refresca una vez y sigue', llamadas === 1 && 'cuota' in r);
    const falla = await main(['foto', home], entorno(home), { refrescar: async () => { throw new Error('agy explotó'); } });
    check('si el refresco tira, la foto sale igual', 'cuota' in falla && 'versiones' in falla);
  });

  // BE-093 — La cuota que mide la sesión interactiva, bajo la clave de su cuenta.
  await group('panel.js cuota-sesion: la cuota de la sesión con la clave de la cuenta', () => {
    const home = temporalQueSeBorra('panel-cuota-');
    const otra = path.join(home, '.claude-otra');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.mkdirSync(otra, { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'antigravity.json'), JSON.stringify({ motores: { cuentas: { trabajo: { configDir: otra } } } }));
    const usos = path.join(home, '.claude', 'antigravity-usage.json');
    const leer = () => { try { return JSON.parse(fs.readFileSync(usos, 'utf8')).cuota || {}; } catch { return {}; } };
    const cwd = temporalQueSeBorra('panel-cuota-cwd-');
    const correr = (args, extra = {}) => {
      const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: '', ...extra };
      delete env.CLAUDECODE;
      const r = spawnSync(process.execPath, [PANEL, 'cuota-sesion', cwd, ...args], { encoding: 'utf8', timeout: 15000, env });
      let j = null;
      try { j = JSON.parse(r.stdout); } catch {}
      return { ...r, j };
    };
    const reset = '2026-10-02T23:00:00.000Z';
    const r = correr(['42', reset, '31', '2026-10-05T10:00:00.000Z']);
    const c = leer().claude || {};
    check('principal sin CLAUDECODE ni CLAUDE_CONFIG_DIR: escribe cuota.claude', r.status === 0 && r.j?.ok && r.j.clave === 'claude' && c.ventana_5h === 0.42 && c.ventana_7d === 0.31, r.stdout + r.stderr + JSON.stringify(c));
    check('con reinicios, fuente y visto_en', c.resetea_5h === reset && c.fuente === 'sesion' && typeof c.visto_en === 'string' && c.estado === null, JSON.stringify(c));
    check('sin rutas en la salida', !r.stdout.replace(/\\/g, '/').includes(home.replace(/\\/g, '/')));
    const t = correr(['150', '-', '-', '-'], { CLAUDE_CONFIG_DIR: otra });
    const ct = leer()['claude@trabajo'] || {};
    check('cuenta declarada: cuota.claude@trabajo, 150 % queda en 1', t.j?.clave === 'claude@trabajo' && ct.ventana_5h === 1 && ct.ventana_7d === null && ct.resetea_5h === null, t.stdout + JSON.stringify(ct));
    const antes = fs.readFileSync(usos, 'utf8');
    const n = correr(['10', '-', '-', '-'], { CLAUDE_CONFIG_DIR: path.join(home, '.claude-nadie') });
    check('carpeta no declarada: no escribe', n.status === 0 && n.j?.ok === false && fs.readFileSync(usos, 'utf8') === antes, n.stdout);
    const v = correr(['-', '-', '-', '-']);
    const x = correr(['mucho', reset, 'poco', '-']);
    check('sin ventanas o porcentaje no numérico: exit 0 sin escribir', v.status === 0 && v.j?.ok === false && x.status === 0 && x.j?.ok === false && fs.readFileSync(usos, 'utf8') === antes, v.stdout + x.stdout);
  });

  report();
}

main();
