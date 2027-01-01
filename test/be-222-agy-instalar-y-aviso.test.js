/**
 * BE-222 — Lo que salió de probar audit, review y plan dentro de agy:
 * - `instalar` (scripts/agy-plugin.mjs) con agy abierto, a medias, con una falla en el medio y con archivos ajenos;
 * - `notifications/tools/list_changed` al prender o apagar `agy_motores_en_agy`, solo dentro de agy;
 * - la regla de la carpeta en las skills. Ninguna prueba lanza agy ni llama a Go.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { check, group, report } = require('./lib/assert');
const { startServer } = require('./lib/mcp-client');
const { temporalQueSeBorra } = require('./lib/temporales');
const { vigilarValor } = require('../mcp-server/lib/aviso-de-tools.js');

const RAIZ = path.join(__dirname, '..');
const ORIGEN = path.join(RAIZ, 'agy-plugin');
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
async function hasta(condicion, ms = 4000) {
  for (const fin = Date.now() + ms; Date.now() < fin; await dormir(25)) if (condicion()) return true;
  return condicion();
}

/** { ruta relativa: contenido } de una carpeta; las carpetas vacías figuran con `null`. */
function foto(dir, base = '') {
  const r = {};
  for (const e of fs.readdirSync(path.join(dir, base), { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (!e.isDirectory()) { r[rel] = fs.readFileSync(path.join(dir, rel), 'utf8'); continue; }
    const hijos = foto(dir, rel);
    if (Object.keys(hijos).length) Object.assign(r, hijos); else r[rel] = null;
  }
  return r;
}
const igual = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

function escribir(dir, archivos) {
  for (const [rel, t] of Object.entries(archivos)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), t);
  }
  return dir;
}
const VIEJA = {
  'plugin.json': '{"name":"lagrange","description":"vieja"}',
  'scripts/statusline.mjs': '// vieja',
  'skills/lagrange-audit/SKILL.md': 'vieja',
  'skills/lagrange-auditar/SKILL.md': 'retirada'
};

async function probarInstalar() {
  const { instalar } = await import('../scripts/agy-plugin.mjs');
  const nueva = foto(ORIGEN);
  const destino = (archivos = {}) => escribir(path.join(temporalQueSeBorra('be222-'), 'plugins', 'lagrange'), archivos);
  const error = (fn) => { try { fn(); return null; } catch (err) { return err.message; } };

  await group('instalar: de cero, encima y a medias', () => {
    let d = destino();
    instalar({ destino: d });
    check('de cero: igual al origen', igual(foto(d), nueva));
    if (process.platform !== 'win32') check('statusline.sh se puede ejecutar', (fs.statSync(path.join(d, 'scripts', 'statusline.sh')).mode & 0o111) === 0o111);
    d = destino(VIEJA);
    instalar({ destino: d });
    check('encima de una vieja: igual al origen, sin la skill retirada', igual(foto(d), nueva), Object.keys(foto(d)).join());
    const { 'plugin.json': _sin, 'scripts/statusline.mjs': _tampoco, ...soloSkills } = VIEJA;
    for (const [caso, archivos] of [
      ['sin plugin.json ni scripts (la falla del 2026-12-31)', soloSkills],
      ['plugin.json de 0 bytes', { ...VIEJA, 'plugin.json': '' }],
      ['un temporal de una escritura cortada', { ...soloSkills, 'plugin.json.tmp-1234-ab12cd': '{' }]
    ]) {
      d = destino(archivos);
      const e = error(() => instalar({ destino: d }));
      check(`a medias, ${caso}: la repara`, e === null && igual(foto(d), nueva), e || Object.keys(foto(d)).join());
    }
    d = destino();
    fs.mkdirSync(path.join(d, 'skills'), { recursive: true });
    instalar({ destino: d });
    check('carpeta vacía: instala', igual(foto(d), nueva));
  });

  await group('instalar: lo ajeno no se toca', () => {
    for (const [caso, archivos] of [
      ['otro plugin', { 'plugin.json': '{"name":"otro"}', 'skills/lagrange-x/SKILL.md': 'x' }],
      ['sin plugin.json, con un archivo suelto', { 'notas.txt': 'mías', 'skills/lagrange-audit/SKILL.md': 'x' }],
      ['sin plugin.json, con otra skill', { 'skills/otra/SKILL.md': 'x' }],
      ['sin plugin.json, con otro script', { 'scripts/otro.mjs': 'x' }]
    ]) {
      const d = destino(archivos);
      const e = error(() => instalar({ destino: d }));
      check(`${caso}: se rechaza sin cambiar nada`, /no es el plugin de Lagrange/.test(e || '') && igual(foto(d), archivos), e);
    }
    const suelto = path.join(temporalQueSeBorra('be222-'), 'lagrange');
    fs.writeFileSync(suelto, 'archivo');
    check('un archivo en lugar de la carpeta: se rechaza', /no es el plugin/.test(error(() => instalar({ destino: suelto })) || '') && fs.readFileSync(suelto, 'utf8') === 'archivo');
    const mias = { 'skills/mi-skill/SKILL.md': 'mía', 'notas.txt': 'mías', 'skills/lagrange-audit/notas.md': 'mías', 'skills/lagrange-auditar/notas.md': 'mías' };
    const d = destino({ ...VIEJA, ...mias });
    fs.mkdirSync(path.join(d, 'skills', 'vacia'));
    instalar({ destino: d });
    check('dentro de una instalación de Lagrange, lo ajeno queda', igual(foto(d), { ...nueva, ...mias, 'skills/vacia': null }), Object.keys(foto(d)).join());

    for (const donde of ['skills', 'skills/lagrange-audit', '']) {
      const raiz = temporalQueSeBorra('be222-enlace-');
      const fuera = escribir(path.join(raiz, 'fuera'), { 'SKILL.md': 'mía', 'lagrange-audit/SKILL.md': 'mía' });
      const dest = path.join(raiz, 'plugins', 'lagrange');
      const en = path.join(dest, donde);
      if (donde) escribir(dest, { 'plugin.json': VIEJA['plugin.json'] });
      fs.mkdirSync(path.dirname(en), { recursive: true });
      fs.symlinkSync(fuera, en, 'junction');
      const antes = foto(fuera);
      const e = error(() => instalar({ destino: dest }));
      check(`${donde || 'la carpeta entera'} es un enlace: no se escribe del otro lado`, /es un enlace/.test(e || '') && igual(foto(fuera), antes), e);
    }
  });

  await group('instalar: una falla en el medio deja lo de antes', () => {
    const { renameSync, rmSync } = fs;
    /** Falla al reemplazar `rel`; con `desde`, también falla todo reemplazo posterior (no se puede volver atrás). */
    const conFalla = (rel, fn, { siempre = false } = {}) => {
      let fallo = false;
      fs.renameSync = (a, b) => {
        if (b.replace(/\\/g, '/').endsWith(`/${rel}`) || (siempre && fallo)) { fallo = true; throw Object.assign(new Error('falla sembrada'), { code: 'ENOSPC' }); }
        return renameSync(a, b);
      };
      try { return fn(); } finally { fs.renameSync = renameSync; }
    };
    for (const rel of Object.keys(nueva)) {
      const d = destino(VIEJA);
      const e = conFalla(rel, () => error(() => instalar({ destino: d })));
      check(`falla en ${rel}: todo como estaba`, e !== null && igual(foto(d), VIEJA), e || 'no falló');
      check(`falla en ${rel}: dice el archivo y qué hacer`, (e || '').includes(`no se pudo escribir ${path.join(d, rel)} (`) && /cerralo y corré esto otra vez/.test(e) && /Quedó todo como estaba/.test(e), e);
    }
    let d = destino();
    let e = conFalla('scripts/statusline.sh', () => error(() => instalar({ destino: d })));
    check('falla de cero: no queda nada', /No quedó nada instalado/.test(e || '') && !fs.existsSync(d), e);

    d = destino(VIEJA);
    fs.rmSync = (r, op) => { if (r.includes('lagrange-auditar')) throw Object.assign(new Error('falla sembrada'), { code: 'EBUSY' }); return rmSync(r, op); };
    try { e = error(() => instalar({ destino: d })); } finally { fs.rmSync = rmSync; }
    check('falla al quitar lo que sobra: todo como estaba', /no se pudo quitar .*EBUSY/.test(e || '') && igual(foto(d), VIEJA), e);

    d = destino(VIEJA);
    const ultimo = fs.readdirSync(path.join(ORIGEN, 'skills')).pop();
    e = conFalla(`skills/${ultimo}/SKILL.md`, () => error(() => instalar({ destino: d })), { siempre: true });
    check('si tampoco se puede volver atrás, lo dice y nombra los archivos', /Tampoco se pudo volver atrás con .*plugin\.json/.test(e || ''), e);
    check('y no hay archivos cortados: cada uno es el viejo o el nuevo', Object.entries(foto(d)).every(([r, t]) => t === nueva[r] || t === VIEJA[r]));
    e = error(() => instalar({ destino: d }));
    check('la corrida siguiente lo repara', e === null && igual(foto(d), nueva), e);

    // Falla la última escritura y, al volver atrás, solo plugin.json: lo demás se repone igual.
    d = destino(VIEJA);
    let volviendo = false;
    fs.renameSync = (a, b) => {
      if (b.includes(ultimo)) volviendo = true;
      if (b.includes(ultimo) || (volviendo && b.endsWith('plugin.json'))) throw Object.assign(new Error('falla sembrada'), { code: 'ENOSPC' });
      return renameSync(a, b);
    };
    try { e = error(() => instalar({ destino: d })); } finally { fs.renameSync = renameSync; }
    check('un archivo que no se repone no corta a los demás', /volver atrás con plugin\.json:/.test(e || '') && igual(foto(d), { ...VIEJA, 'plugin.json': nueva['plugin.json'] }), e);

    d = destino(VIEJA);
    const { readFileSync } = fs;
    fs.readFileSync = (r, ...x) => { if (String(r) === path.join(d, 'scripts', 'statusline.mjs')) throw Object.assign(new Error('falla sembrada'), { code: 'EACCES' }); return readFileSync(r, ...x); };
    try { e = error(() => instalar({ destino: d })); } finally { fs.readFileSync = readFileSync; }
    check('un archivo viejo ilegible: lo dice y no cambia nada', /no se pudo leer .*EACCES/.test(e || '') && igual(foto(d), VIEJA), e);
  });

  await group('instalar: con otro proceso que tiene tomada la carpeta skills', async () => {
    const d = destino(VIEJA);
    const h = spawn(process.execPath, ['-e', 'console.log("listo");setTimeout(()=>{},60000)'], { cwd: path.join(d, 'skills'), stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise((ok) => h.stdout.once('data', ok));
    try {
      if (process.platform === 'win32') {
        let borro = true;
        try { fs.rmSync(path.join(d, 'skills'), { recursive: true }); } catch { borro = false; }
        check('en Windows la carpeta está tomada de verdad', !borro);
      }
      const e = error(() => instalar({ destino: d }));
      check('instala igual', e === null && igual(foto(d), nueva), e);
    } finally {
      h.kill();
      await new Promise((ok) => (h.exitCode !== null || h.signalCode !== null ? ok() : h.once('exit', ok)));
    }
  });
}

async function probarAviso() {
  const armar = (host, config) => {
    const home = temporalQueSeBorra('be222-home-');
    const archivo = path.join(home, '.claude', 'antigravity.json');
    if (config) escribir(home, { '.claude/antigravity.json': JSON.stringify(config) });
    const s = startServer({
      cwd: home,
      env: { LAGRANGE_HOST: host, LAGRANGE_PLAZO_MCP_S: '1800', LAGRANGE_AGY_MODO: 'manual', HOME: home, USERPROFILE: home, TELEGRAM_BRIDGE_DATA_DIR: path.join(home, 'datos'), CLAUDE_CONFIG_DIR: null }
    });
    const avisos = [];
    s.child.stdout.on('data', (t) => { for (const l of String(t).split('\n')) if (l.includes('list_changed')) avisos.push(l.trim()); });
    /** Como lo escriben Ajustes y `set_config`: un temporal al lado y `rename`. */
    const poner = (o) => { fs.writeFileSync(`${archivo}.tmp-1`, JSON.stringify(o)); fs.renameSync(`${archivo}.tmp-1`, archivo); };
    const conectar = async () => {
      const r = await s.initialize({ name: 'antigravity-client', version: 'v1.0.0' }, '2025-11-25');
      s.notify('notifications/initialized', {});
      await s.listTools();
      return r.result.capabilities;
    };
    return { s, avisos, poner, conectar, home, nombres: async () => (await s.listTools()).result.tools.map((t) => t.name) };
  };

  await group('aviso: dentro de agy', async () => {
    const { s, avisos, poner, conectar, home, nombres } = armar('agy', { agy_modo: 'manual' });
    try {
      check('declara listChanged', JSON.stringify(await conectar()) === '{"tools":{"listChanged":true}}');
      poner({ agy_modo: 'manual', agy_motores_en_agy: true });
      check('al prender, un aviso', await hasta(() => avisos.length === 1) && avisos[0] === '{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}', avisos.join(' | '));
      check('y la lista nueva trae audit', (await nombres()).includes('audit'));
      poner({ agy_modo: 'auto', agy_motores_en_agy: true });
      escribir(home, { '.claude/otro.json': '{}' });
      await dormir(600);
      check('otro ajuste u otro archivo: ninguno', avisos.length === 1, String(avisos.length));
      poner({ agy_modo: 'manual' });
      check('al apagar, otro', await hasta(() => avisos.length === 2), String(avisos.length));
      await dormir(400);
      check('y no se repite', avisos.length === 2 && !(await nombres()).includes('audit'), String(avisos.length));
      const salio = new Promise((ok) => s.child.once('exit', () => ok(true)));
      s.closeInput();
      check('al cerrarse la entrada, el proceso termina', await Promise.race([salio, dormir(5000)]) === true);
    } finally { await s.stop(); }
  });

  await group('aviso: antes de conectarse y fuera de agy', async () => {
    const antes = armar('agy', {});
    try {
      await antes.s.initialize({ name: 'antigravity-client', version: 'v1.0.0' }, '2025-11-25');
      antes.poner({ agy_motores_en_agy: true });
      await dormir(600);
      check('sin notifications/initialized no avisa', antes.avisos.length === 0);
    } finally { await antes.s.stop(); }
    for (const host of [null, 'opencode']) {
      const f = armar(host, {});
      try {
        check(`${host || 'sin host'}: declara lo de siempre`, JSON.stringify(await f.conectar()) === '{"tools":{}}');
        f.poner({ agy_motores_en_agy: true });
        await dormir(600);
        check(`${host || 'sin host'}: no avisa`, f.avisos.length === 0);
      } finally { await f.s.stop(); }
    }
  });

  await group('aviso: si no se puede vigilar, todo sigue', async () => {
    const f = armar('agy', null);
    try {
      await f.conectar();
      check('sin ~/.claude: lo dice en stderr y responde', await hasta(() => /no se vigila agy_motores_en_agy/.test(f.s.stderr())) && (await f.nombres()).length === 3, f.s.stderr());
    } finally { await f.s.stop(); }

    const dir = temporalQueSeBorra('be222-vigia-');
    const { watch } = fs;
    let vigia;
    fs.watch = (...a) => { vigia = watch(...a); return vigia; };
    const fallas = [];
    try {
      const v = vigilarValor({ ruta: path.join(dir, 'x.json'), leer: () => 1, avisar: () => {}, alFallar: (e) => fallas.push(e.message) });
      let lanzo = false;
      try { vigia.emit('error', new Error('se fue')); } catch { lanzo = true; }
      check('un error posterior del vigía no se lanza', !lanzo && fallas.join() === 'se fue');
      v.cerrar();
      lanzo = false;
      try { vigilarValor({ ruta: path.join(dir, 'x.json'), leer: () => { throw new Error('ilegible'); }, avisar: () => {}, alFallar: (e) => fallas.push(e.message) }); } catch { lanzo = true; }
      check('si la primera lectura falla, tampoco', !lanzo && fallas.join() === 'se fue,ilegible');
    } finally { fs.watch = watch; }
  });
}

async function main() {
  await probarInstalar();
  await probarAviso();
  await group('skills: la carpeta', () => {
    for (const nombre of ['audit', 'review', 'plan']) {
      const t = fs.readFileSync(path.join(ORIGEN, 'skills', `lagrange-${nombre}`, 'SKILL.md'), 'utf8').replace(/\s+/g, ' ');
      const nuevo = t.slice(t.indexOf(`## New ${nombre} `), t.indexOf('## Existing request'));
      check(`${nombre}: comprueba que esté en cwd antes de llamar`, nuevo.includes('Before calling, check that what the user named is really under it') && nuevo.includes('Do not call until it is clear'));
      check(`${nombre}: otro repo solo si lo nombró el usuario; si no, pregunta`, nuevo.includes("use that one's root only if the user named that repository; otherwise say where you found it and ask"));
      check(`${nombre}: pasa el pedido entero`, nuevo.includes('Pass on everything the user said') && nuevo.includes('not a summary'));
    }
  });
  report();
}

main().catch((err) => { console.error(err); process.exit(1); });
