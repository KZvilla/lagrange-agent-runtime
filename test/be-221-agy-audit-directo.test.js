/**
 * BE-221 — Dentro de agy, un pedido nuevo de audit, review o plan va a su herramienta y no a la cola:
 * - lo que dice `audit_queue` (descripción y respuesta) con el interruptor prendido, apagado y fuera de agy;
 * - el rechazo, con las dos formas de prenderlas;
 * - las skills de agy, que separan lo nuevo del pedido ya hecho.
 * Ninguna prueba lanza agy ni llama a Go. Qué elige el modelo no se prueba acá: son los textos que lee.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { check, group, report } = require('./lib/assert');
const { startServer } = require('./lib/mcp-client');
const { temporalQueSeBorra } = require('./lib/temporales');

const RAIZ = path.join(__dirname, '..');
const porHost = require(path.join(RAIZ, 'mcp-server', 'lib', 'herramientas-por-host.js'));
const CASILLA = 'Plan, review y audit dentro de agy';
const SIN_MOTOR = 'no programmatic audit engine is available';
/** Los argumentos que cada skill manda usar; el primero es el principal. */
const ARGUMENTOS = { audit: ['target', 'audit_mode', 'plan', 'cwd'], review: ['review_target', 'guidelines', 'cwd'], plan: ['task', 'mode', 'cwd'] };
const leerSkill = (nombre) => fs.readFileSync(path.join(RAIZ, 'agy-plugin', 'skills', `lagrange-${nombre}`, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
const parteNueva = (nombre, t = leerSkill(nombre)) => t.slice(t.indexOf(`\n## New ${nombre} `), t.indexOf('\n## Existing request\n'));
const texto = (r) => ((r && r.result && r.result.content) || []).map((c) => c.text || '').join('\n');
const esError = (r) => Boolean(r && r.result && r.result.isError);

async function conServidor({ config, host }, fn) {
  const home = temporalQueSeBorra('be221-home-');
  const archivo = path.join(home, '.claude', 'antigravity.json');
  fs.mkdirSync(path.dirname(archivo), { recursive: true });
  fs.writeFileSync(archivo, JSON.stringify(config));
  const s = startServer({
    cwd: home,
    env: {
      LAGRANGE_HOST: host, LAGRANGE_PLAZO_MCP_S: '1800', LAGRANGE_AGY_MODO: 'manual', HOME: home, USERPROFILE: home,
      TELEGRAM_BRIDGE_DATA_DIR: path.join(home, 'datos'), CLAUDE_CONFIG_DIR: null, OPENCODE_GO_API_KEY: null, DEEPSEEK_API_KEY: null
    }
  });
  try {
    await s.initialize({ name: 'antigravity-client', version: 'v1.0.0' }, '2025-11-25');
    const tools = async () => ((await s.listTools()).result || {}).tools || [];
    const cola = async () => (await tools()).find((t) => t.name === 'audit_queue')?.description || '';
    return await fn({ tools, cola, llamar: (name, args) => s.request('tools/call', { name, arguments: args }), archivo });
  } finally { await s.stop(); }
}

function repo() {
  const dir = fs.realpathSync(temporalQueSeBorra('be221-'));
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore', windowsHide: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'uno\n');
  git('add', 'a.txt');
  git('commit', '-qm', 'inicio');
  return dir;
}

async function main() {
  const dir = repo();
  await group('en agy, prendido', () => conServidor({ host: 'agy', config: { agy_motores_en_agy: true } }, async ({ tools, cola, llamar, archivo }) => {
    const vistas = await tools();
    for (const [nombre, args] of Object.entries(ARGUMENTOS)) {
      const esquema = vistas.find((t) => t.name === nombre)?.inputSchema || { properties: {}, required: [] };
      const nuevo = parteNueva(nombre);
      const faltan = args.filter((a) => !(a in esquema.properties) || !nuevo.includes(`\`${a}`));
      check(`${nombre}: los argumentos de la skill están en lo que recibe agy`, !faltan.length, faltan.join());
      check(`${nombre}: la skill nombra todos los obligatorios`, esquema.required.length === 2 && esquema.required.every((a) => args.includes(a)), esquema.required.join());
    }
    const d = await cola();
    check('audit_queue remite a audit', d.includes('call `audit` instead') && !d.includes(SIN_MOTOR) && !d.includes('Only in manual mode'), d);
    const r = await llamar('audit_queue', { action: 'request', audit_mode: 'plan', target: 'EL PLAN', cwd: dir });
    check('pedir en la cola sigue andando', !esError(r) && /en la cola/.test(texto(r)), texto(r).slice(0, 300));
    check('la respuesta no dice que la cola es el único camino', !/único camino/.test(texto(r)) && texto(r).includes('desde agy'), texto(r).slice(0, 300));
    fs.writeFileSync(archivo, '{}');
    check('al apagarlo, la descripción vuelve sin reiniciar', (await cola()).includes(SIN_MOTOR));
    for (const nombre of porHost.MOTORES_EN_AGY) {
      const t = texto(await llamar(nombre, { target: 'x', task: 'x', review_target: 'x', cwd: dir }));
      check(`${nombre} apagada: nombra la casilla y set_config`, t.includes(`«${nombre}» está apagada`) && t.includes(CASILLA) && t.includes('`agy_motores_en_agy: true`') && t.includes('`set_config`'), t);
    }
  }));
  await group('en agy, apagado', () => conServidor({ host: 'agy', config: {} }, async ({ cola }) => {
    const d = await cola();
    check('dice que no hay motor y no remite a audit', d.includes(SIN_MOTOR) && !d.includes('call `audit` instead'), d);
  }));
  await group('fuera de agy no cambia', async () => {
    for (const host of [null, 'opencode']) {
      const d = await conServidor({ host, config: { agy_motores_en_agy: true } }, ({ cola }) => cola());
      check(`${host || 'sin host'}: la de siempre`, d.includes('Only in manual mode') && !d.includes(SIN_MOTOR) && !d.includes('call `audit` instead'), d);
    }
  });

  await group('skills de agy', () => {
    for (const nombre of ['audit', 'review', 'plan']) {
      const t = leerSkill(nombre);
      const desc = /^description: (.*)$/m.exec(t)[1];
      const nuevo = parteNueva(nombre, t);
      const viejo = t.slice(t.indexOf('\n## Existing request\n'));
      check(`${nombre}: el encabezado nombra los dos casos y la herramienta`, desc.includes(`call the Lagrange \`${nombre}\` tool directly`) && desc.includes('Existing request') && desc.includes(`/lagrange-${nombre} alone or with a 6-hex`), desc);
      check(`${nombre}: el encabezado es un escalar de YAML válido`, !/: | #/.test(desc));
      check(`${nombre}: las dos partes están, en orden`, nuevo.length > 200 && viejo.length > 200);
      check(`${nombre}: lo nuevo llama a la herramienta una vez, con cwd`, nuevo.includes(`Call \`${nombre}\` once`) && nuevo.includes('`cwd`: the absolute path'));
      check(`${nombre}: apagada, para y dice cómo se prende`, /run nothing and do not queue a request\s+on your own/.test(nuevo) && nuevo.includes(CASILLA) && nuevo.includes('agy_motores_en_agy: true') && /wait for the answer/.test(nuevo));
      check(`${nombre}: lo nuevo no usa la cola`, !nuevo.includes('audit_queue') && !nuevo.includes('pedidos/'));
      check(`${nombre}: el pedido ya hecho conserva su camino`, viejo.includes('.lagrange/agy/pedidos/<id>.md') && viejo.includes('**Find the request.**'));
      check(`${nombre}: un id sin el comando también es un pedido ya hecho`, t.includes('a 6-hex id with or without the command'));
    }
    const a = leerSkill('audit');
    check('audit: los dos modos y qué va en plan', a.includes('`audit_mode: "plan"`') && a.includes('`audit_mode: "implementation"`') && a.includes('No plan was given'));
    check('audit: el pedido ya hecho sigue por audit_queue', a.includes('`action: "take"`') && a.includes('`action: "submit"`'));
  });
  report();
}

main().catch((err) => { console.error(err); process.exit(1); });
