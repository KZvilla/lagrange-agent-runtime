/**
 * BE-186 — Los tests no leen ni escriben la configuración global real (`~/.claude/antigravity.json`).
 *
 * - La guarda de `mcp-server/lib/ruta-config-global.js`: con `LAGRANGE_TESTS_HOME_CONFIG` y el home real, la ruta se
 *   desvía al directorio de la corrida; con un HOME movido, o sin la variable, no.
 * - La copia de `telegram-bridge/policy.js` da lo mismo que el módulo.
 * - Ningún lector de producción arma la ruta global por su cuenta.
 * - De punta a punta: un MCP cuyo «home real» (simulado con `test/lib/stub-home-real.js`) pone el rol `audit` en
 *   opencode-go no lo ve con la guarda, y sí sin ella.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { check, group, report } = require('./lib/assert');
const { startServer, removeFixture, REPO_ROOT } = require('./lib/mcp-client');

const modulo = require(path.join(REPO_ROOT, 'mcp-server', 'lib', 'ruta-config-global.js'));
const configMotores = require(path.join(REPO_ROOT, 'mcp-server', 'motores', 'config-motores.js'));

const texto = (r) => ((r && r.result && r.result.content) || (r && r.content) || []).map((c) => c.text || '').join('\n');
const fin = (p) => p.replace(/\\/g, '/');

/** Los casos de la guarda: [nombre, home, opciones, ruta esperada (sin el sufijo `.claude/antigravity.json`)]. */
function casos() {
  const desvio = path.join(os.tmpdir(), 'be186-corrida');
  const real = process.platform === 'win32' ? 'C:\\Users\\Usuaria' : '/home/usuaria';
  const env = { LAGRANGE_TESTS_HOME_CONFIG: desvio };
  const lista = [
    ['con la guarda y el home real: el directorio de la corrida', real, { env, real }, desvio],
    ['con la guarda y HOME movido: el HOME movido', path.join(os.tmpdir(), 'otro-home'), { env, real }, path.join(os.tmpdir(), 'otro-home')],
    ['sin la variable: la ruta real', real, { env: {}, real }, real],
    ['variable vacía: la ruta real', real, { env: { LAGRANGE_TESTS_HOME_CONFIG: '  ' }, real }, real],
    ['home vacío: la ruta relativa de siempre', '', { env, real }, '']
  ];
  if (process.platform === 'win32') {
    lista.push(
      ['win32: otras mayúsculas también se desvían', 'c:\\USERS\\usuaria', { env, real }, desvio],
      ['win32: con / se desvía', 'C:/Users/Usuaria', { env, real }, desvio],
      ['win32: con barra final se desvía', 'C:\\Users\\Usuaria\\', { env, real }, desvio]
    );
  }
  return lista;
}

async function main() {
  await group('la guarda (ruta-config-global.js)', () => {
    for (const [nombre, home, opciones, base] of casos()) {
      const esperado = path.join(base || '', '.claude', 'antigravity.json');
      check(nombre, modulo.rutaConfigGlobal(home, opciones) === esperado, modulo.rutaConfigGlobal(home, opciones));
    }
    check('mismoDirectorio con plataforma inyectada (win32)', modulo.mismoDirectorio('C:/Users/A/', 'c:\\users\\a', 'win32'));
    check('mismoDirectorio en posix distingue mayúsculas', !modulo.mismoDirectorio('/home/A', '/home/a', 'linux'));
    check('mismoDirectorio en posix ignora la barra final', modulo.mismoDirectorio('/home/a/', '/home/a', 'linux'));
    check('el home real sale de os.userInfo', modulo.homeReal() === (os.userInfo().homedir || os.homedir()));
    check('config-motores la reexporta (un HOME movido queda igual)',
      configMotores.rutaConfigGlobal(path.join(os.tmpdir(), 'x')) === path.join(os.tmpdir(), 'x', '.claude', 'antigravity.json'));
    check('en esta corrida la guarda está prendida', Boolean(String(process.env.LAGRANGE_TESTS_HOME_CONFIG || '').trim()));
    check('y el home real de esta máquina se desvía',
      !fin(configMotores.rutaConfigGlobal(modulo.homeReal())).startsWith(fin(modulo.homeReal()) + '/.claude/'));
  });

  await group('la copia de policy.js da lo mismo', async () => {
    const policy = await import(pathToFileURL(path.join(REPO_ROOT, 'telegram-bridge', 'policy.js')).href);
    check('policy.js exporta rutaConfigGlobal', typeof policy.rutaConfigGlobal === 'function');
    for (const [nombre, home, opciones] of casos()) {
      check(`igual: ${nombre}`, policy.rutaConfigGlobal(home, opciones) === modulo.rutaConfigGlobal(home, opciones));
    }
  });

  await group('ningún lector de producción arma la ruta global por su cuenta', () => {
    const PERMITIDOS = new Set(['cwd', 'dir', "base || ''"]);
    const malos = [];
    const pila = ['mcp-server', 'hooks', 'telegram-bridge', 'scripts'].map((d) => path.join(REPO_ROOT, d));
    while (pila.length) {
      const d = pila.pop();
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const abs = path.join(d, e.name);
        if (e.isDirectory()) { if (!['node_modules', 'test', '.git'].includes(e.name)) pila.push(abs); continue; }
        if (!/\.(c|m)?js$/.test(e.name)) continue;
        const rel = fin(path.relative(REPO_ROOT, abs));
        fs.readFileSync(abs, 'utf8').split(/\r?\n/).forEach((l, i) => {
          for (const m of l.matchAll(/path\.join\(([^,]+),\s*'\.claude',\s*'antigravity\.json'\)/g)) {
            const primero = m[1].trim();
            // bot.js:5734 (`pisadoPorProyecto`): un set de exclusión con la ruta real, a propósito (auditoría 5cc0d8 F2).
            if (rel === 'telegram-bridge/bot.js' && /const vistos = new Set\(/.test(l)) continue;
            if (!PERMITIDOS.has(primero)) malos.push(`${rel}:${i + 1} (${primero})`);
          }
        });
      }
    }
    check('solo rutas de proyecto, el módulo, la copia y la exclusión de bot.js', malos.length === 0, malos.join(', '));
  });

  await group('de punta a punta: un MCP no ve los roles del home real', async () => {
    const homeFalso = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'be186-home-real-')));
    const proyecto = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'be186-proyecto-')));
    fs.mkdirSync(path.join(homeFalso, '.claude'));
    fs.writeFileSync(path.join(homeFalso, '.claude', 'antigravity.json'), JSON.stringify({
      motores: { roles: { audit: { motor: 'opencode-go', modelo: 'deepseek-v4.1-flash' } } }
    }));
    const stub = fin(path.join(__dirname, 'lib', 'stub-home-real.js'));
    const env = (extra) => ({
      LAGRANGE_AGY_MODO: 'manual', CLAUDECODE: null, LAGRANGE_HOST: null,
      HOME: homeFalso, USERPROFILE: homeFalso, LAGRANGE_TEST_HOME_REAL_FALSO: homeFalso,
      NODE_OPTIONS: `--require "${stub}"`, ...extra
    });
    const auditar = async (extra) => {
      const server = startServer({ cwd: proyecto, env: env(extra) });
      try {
        await server.initialize();
        return texto(await server.callTool('agy_audit', { target: 'la rama x', plan: 'EL PLAN', cwd: proyecto }));
      } finally {
        await server.stop();
      }
    };
    try {
      const sin = await auditar({ LAGRANGE_TESTS_HOME_CONFIG: '' });
      check('sin la guarda, el rol del «home real» manda (el fixture se lee)', /opencode|DeepSeek/i.test(sin) && !/pedido `[0-9a-f]{6}` listo/.test(sin), sin.slice(0, 200));
      const con = await auditar({});
      check('con la guarda, el rol no existe: va a la cola de agy', /pedido `[0-9a-f]{6}` listo/.test(con), con.slice(0, 200));
      check('y el archivo del «home real» quedó como estaba',
        JSON.parse(fs.readFileSync(path.join(homeFalso, '.claude', 'antigravity.json'), 'utf8')).motores.roles.audit.motor === 'opencode-go');
    } finally {
      removeFixture(homeFalso);
      removeFixture(proyecto);
    }
  });

  process.exit(report() ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
