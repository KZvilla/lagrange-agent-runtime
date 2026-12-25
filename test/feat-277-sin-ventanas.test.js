/**
 * FEAT-277 — Lagrange no abre la ventana de KeePassXC por su cuenta: las esperas son mudas, y `mostrarDesbloqueo` se
 * llama solo desde la ruta que toca el usuario. Con el KeePassXC falso y tokens inventados.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { pathToFileURL } = require('node:url');
const { check, group, report } = require('./lib/assert');
const { crearKeepassFalso, asociacionDePrueba } = require('./keepassxc-falso');
const kp = require('../mcp-server/lib/keepassxc.js');
const secretos = require('../mcp-server/lib/secretos.js');
const ajustes = require('../mcp-server/lib/ajustes-general.js');

const RAIZ = path.join(__dirname, '..');
const importar = (rel) => import(pathToFileURL(path.join(RAIZ, rel)).href);
const hasta = async (fn, ms = 4000) => { const t = Date.now(); while (!(await fn())) { if (Date.now() - t > ms) return false; await new Promise((r) => setTimeout(r, 10)); } return true; };
const TOKEN = '2222222222:AAsecreto_de_mentira_para_probar_01';
const TOKEN2 = '3333333333:AAotro_secreto_de_mentira_para_probar';
const CODIGOS = ['bloqueada', 'sin-keepassxc', 'timeout', 'sin-respuesta'];

async function main() {
  const almasM = await importar('telegram-bridge/bots-almas.js');
  const vigia = await importar('telegram-bridge/vigia-servicios.js');
  const esq = await importar('telegram-bridge/web/v2/esquema.js');
  const lect = await importar('telegram-bridge/web/v2/lecturas.js');
  const contrato = esq.cargarContrato();
  const { MOTIVOS, textoDeEsperas } = almasM;

  /** Dos almas con el token en KeePassXC. `falso: null` es KeePassXC cerrado. */
  async function escenario(fn, { falso = { bloqueada: true }, cliente = kp, ahora } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feat-277-'));
    const asociacion = asociacionDePrueba();
    const keepass = falso ? await crearKeepassFalso({ asociaciones: { [asociacion.id]: asociacion.idKey }, entradas: { 'lagrange://telegram-ram': [{ password: TOKEN }], 'lagrange://telegram-rem': [{ password: TOKEN2 }] }, ...falso }) : null;
    const texto = 'TELEGRAM_BOT_TOKEN=1111111111:AAgeneral_de_mentira_para_probar\nALLOWED_USER_IDS=555\nTELEGRAM_BOTS=ram,rem\nTELEGRAM_BOT_RAM_TOKEN=keepassxc:telegram-ram\nTELEGRAM_BOT_RAM_VINCULO=alma:ram\nTELEGRAM_BOT_REM_TOKEN=keepassxc:telegram-rem\nTELEGRAM_BOT_REM_VINCULO=alma:rem\n';
    const ruta = path.join(dir, '.env');
    fs.writeFileSync(ruta, texto);
    const cerrado = process.platform === 'win32' ? `\\\\.\\pipe\\no-hay-${path.basename(dir)}` : path.join(dir, 'no-hay.sock');
    const env = { ...parseEnv(texto), TELEGRAM_BRIDGE_DATA_DIR: dir, LAGRANGE_KEEPASSXC_SOCKET: keepass ? keepass.ruta : cerrado, USERNAME: 'prueba' };
    kp.guardarAsociacion(asociacion, env);
    const iniciados = [];
    const g = almasM.crearGestorDeBots({
      env, archivoEnv: () => ruta, almas: () => ['ram', 'rem'], secretos, keepassxc: cliente, iniciar: async (c) => { iniciados.push(c.nombre); }, parar: async () => {},
      vivo: () => null, verificar: async (t) => ({ id: t.split(':')[0], usuario: 'x' }), log: () => {}, ...(ahora ? { ahora } : {})
    });
    try { await fn({ g, keepass, env, iniciados, asociacion }); } finally {
      for (const a of ['ram', 'rem']) g.quitar(a);
      if (keepass) await keepass.cerrar();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  const ventanas = (k) => k.estado.pidieronDesbloqueo || 0;

  await group('Nadie abre la ventana al arrancar', async () => {
    await escenario(async ({ g, keepass, iniciados }) => {
      await g.leerAlArrancar();
      await hasta(() => g.esperando().length === 2);
      await new Promise((r) => setTimeout(r, 200));
      check('dos almas esperando: ninguna ventana', ventanas(keepass) === 0);
      const e = g.estado('ram');
      check('el estado lleva el código y su texto', e.estado === 'esperando-keepassxc' && e.codigo === 'bloqueada' && e.motivo === MOTIVOS.bloqueada, JSON.stringify(e));
      keepass.desbloquear();
      check('y al desbloquear entran las dos', await hasta(() => iniciados.length === 2) && g.esperando().length === 0 && ventanas(keepass) === 0);
      check('ya sin espera, el código es null', g.estado('ram').codigo === null);
    });
    // Los tokens obligatorios (el bot general y la memoria) usan la misma espera.
    const asociacion = asociacionDePrueba();
    const keepass = await crearKeepassFalso({ bloqueada: true, asociaciones: { [asociacion.id]: asociacion.idKey }, entradas: { 'lagrange://telegram': [{ password: TOKEN }] } });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feat-277-'));
    const antes = { ...process.env };
    Object.assign(process.env, { LAGRANGE_KEEPASSXC_SOCKET: keepass.ruta, TELEGRAM_BRIDGE_DATA_DIR: dir });
    kp.guardarAsociacion(asociacion, process.env);
    const env = { ...process.env, TELEGRAM_BOT_TOKEN: 'keepassxc:telegram' };
    let vueltas = 0;
    const p = secretos.resolverArranqueEsperando(env, { alEsperar: () => { vueltas++; }, desbloqueoMs: 60, esperar: () => new Promise((r) => setTimeout(r, 5)) });
    await hasta(() => vueltas >= 3);
    check('el bot general: tres vueltas de espera y ninguna ventana', vueltas >= 3 && ventanas(keepass) === 0, `${vueltas} ${ventanas(keepass)}`);
    keepass.desbloquear();
    check('y sigue al desbloquear', (await p).fallidas.length === 0 && env.TELEGRAM_BOT_TOKEN === TOKEN);
    for (const k of ['LAGRANGE_KEEPASSXC_SOCKET', 'TELEGRAM_BRIDGE_DATA_DIR']) { if (antes[k] === undefined) delete process.env[k]; else process.env[k] = antes[k]; }
    await keepass.cerrar();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await group('A pedido del usuario', async () => {
    await escenario(async ({ g, keepass }) => {
      check('antes de que alguien espere: 409, sin ventana', await g.desbloquear().then((r) => r.codigo === 409 && r.motivo === 'nada-espera') && ventanas(keepass) === 0);
      await g.leerAlArrancar();
      await hasta(() => g.esperando().length === 2);
      const [a, b] = await Promise.all([g.desbloquear(), g.desbloquear()]);
      check('dos a la vez: una sola ventana', a.ok && a.desbloqueo === 'pedido' && b.codigo === 409 && b.motivo === 'en-curso' && ventanas(keepass) === 1, JSON.stringify([a, b, ventanas(keepass)]));
      check('contesta lo que dice el contrato', esq.validar(contrato, 'respuestaDesbloqueo', a).length === 0);
      check('se puede volver a pedir', (await g.desbloquear()).desbloqueo === 'pedido' && ventanas(keepass) === 2);
      keepass.estado.bloqueada = false; // sin el aviso: la espera sigue abierta
      check('si ya estaba abierta, lo dice', (await g.desbloquear()).desbloqueo === 'abierta');
      await keepass.cerrar();
      const r = await g.desbloquear();
      check('se cerró mientras tanto: 409, y dice que lo abra', r.codigo === 409 && /abrilo/.test(r.error), JSON.stringify(r));
    });
    await escenario(async ({ g }) => {
      await g.leerAlArrancar();
      await hasta(() => g.esperando().length === 2);
      const r = await g.desbloquear();
      check('KeePassXC cerrado: 409 y dice que lo abra', r.codigo === 409 && r.motivo === 'sin-keepassxc' && /no está abierto: abrilo/.test(r.error), JSON.stringify(r));
      check('el código del estado también', g.estado('rem').codigo === 'sin-keepassxc' && g.estado('rem').motivo === MOTIVOS['sin-keepassxc']);
    }, { falso: null });
    await escenario(async ({ g }) => {
      await g.leerAlArrancar();
      await hasta(() => g.esperando().length === 2);
      const r = await g.desbloquear();
      check('un error cualquiera: un texto propio, sin el del error', r.codigo === 409 && r.motivo === 'keepassxc' && !JSON.stringify(r).includes('AAsecreto'), JSON.stringify(r));
      check('y se puede volver a probar', (await g.desbloquear()).motivo === 'keepassxc');
    }, { cliente: { ...kp, mostrarDesbloqueo: async () => { throw new Error(TOKEN); } } });
    let err = null;
    try { await kp.mostrarDesbloqueo({ env: {}, asociacion: null }); } catch (e) { err = e; }
    check('sin asociación no se conecta', err && err.codigo === 'sin-asociacion');
    await escenario(async ({ env, keepass }) => {
      keepass.estado.bloqueada = false;
      let e = null;
      try { await kp.mostrarDesbloqueo({ env, asociacion: asociacionDePrueba('ajena') }); } catch (x) { e = x; }
      check('con una asociación que esta base no conoce, no dice «abierta»', e && e.codigo === 'sin-asociacion');
    });
  });

  await group('Quitar uno que espera', () => escenario(async ({ g, keepass }) => {
    await g.leerAlArrancar();
    await hasta(() => g.esperando().length === 2);
    g.quitar('ram'); g.quitar('rem');
    check('sin nadie que espere, la ventana no se abre', (await g.desbloquear()).motivo === 'nada-espera' && ventanas(keepass) === 0 && g.esperando().length === 0);
  }));

  await group('El aviso en salud', async () => {
    await escenario(async ({ g }) => {
      await g.leerAlArrancar();
      await hasta(() => g.esperando().length === 2);
      const lista = vigia.crearServicios({
        vigia: { caidos: () => [{ nombre: 'alya', motivo: 'x', desde: 5 }] }, esperas: () => g.esperando(),
        versiones: () => Array.from({ length: 30 }, (_, i) => ({ nombre: `c${i}`, version: '1.0.0', esperada: '2.0.0' })), cuarentena: () => []
      })();
      check('después de telegram y antes de version, también con el tope', lista.length === vigia.TOPE_AVISOS && lista.slice(0, 4).map((x) => x.tipo).join() === 'telegram,keepassxc,keepassxc,version');
      const k = lista.filter((x) => x.tipo === 'keepassxc');
      check('el alma, el código, su texto y desde cuándo', k.map((x) => x.nombre).join() === 'ram,rem' && k.every((x) => x.codigo === 'bloqueada' && x.motivo === MOTIVOS.bloqueada && x.desde === 1234));
      check('sin la entrada ni el token', !/telegram-r|keepassxc:|AAsecreto/.test(JSON.stringify(k)));
      const s = lect.saludV2({ arranque: 'a', version: '4.31.0', servicios: () => lista });
      check('valida contra el contrato', esq.validar(contrato, 'salud', s).length === 0, esq.validar(contrato, 'salud', s).join('; '));
      check('un código que no está en la lista, no', esq.validar(contrato, 'salud', { ...s, servicios: [{ ...k[0], codigo: 'sin-entrada' }] }).length > 0);
      check('el bot del alma también valida', esq.validar(contrato, 'botDeAlma', g.estado('ram')).length === 0);
    }, { ahora: () => 1234 });
    check('una lista que lanza no tumba las demás', vigia.crearServicios({ esperas: () => { throw new Error('x'); }, versiones: () => [], cuarentena: () => [{ nombre: 'ram', cantidad: 1 }] })().length === 1);
    const enums = [contrato.agregados.botDeAlma.properties.codigo.enum, contrato.agregados.salud.properties.servicios.items.properties.codigo.enum];
    check('los códigos son los mismos en el contrato y en el módulo, y todos tienen texto', [almasM.CODIGOS_DE_ESPERA, ...enums].every((l) => l.join() === CODIGOS.join()) && CODIGOS.every((c) => MOTIVOS[c]));
    const fuente = fs.readFileSync(path.join(RAIZ, 'mcp-server', 'lib', 'secretos.js'), 'utf8');
    check('y son los que se esperan', fuente.includes("const ESPERABLES = Object.freeze(['bloqueada', 'sin-keepassxc', 'timeout', 'sin-respuesta']);"));
  });

  await group('El texto de Telegram', () => {
    const x = (nombre, codigo) => ({ nombre, codigo });
    const nombre = (c) => ({ ram: 'Ram', rem: 'Rem', rom: 'Rom' })[c];
    check('bloqueado', textoDeEsperas([x('ram', 'bloqueada')], nombre) === '🔐 Ram espera a KeePassXC, que está bloqueado. Cuando lo desbloquees, su bot se conecta solo. Lagrange nunca te pide la contraseña por acá.');
    check('cerrado', textoDeEsperas([x('ram', 'sin-keepassxc')], nombre).includes('que no está abierto. Cuando lo abras y lo desbloquees, su bot se conecta solo.'));
    check('tres', textoDeEsperas([x('ram', 'bloqueada'), x('rem', 'bloqueada'), x('rom', 'bloqueada')], nombre).startsWith('🔐 Ram, Rem y Rom esperan a KeePassXC') && textoDeEsperas([x('ram', 'bloqueada'), x('rem', 'bloqueada')], nombre).includes('sus bots se conectan solos'));
    check('uno lo vio bloqueado y otro ya cerrado: cerrado', textoDeEsperas([x('ram', 'bloqueada'), x('rem', 'sin-keepassxc')], nombre).includes('que no está abierto. Cuando lo abras y lo desbloquees'));
    check('nada que hacer: sin texto', textoDeEsperas([], nombre) === null && textoDeEsperas([x('ram', 'timeout')], nombre) === null);
  });

  await group('Apagarlo', () => {
    const a = ajustes.aplicarGeneral({}, { telegram_aviso_keepassxc: false });
    check('se guarda false; true o null lo sacan del archivo', a.telegram_aviso_keepassxc === false && !('telegram_aviso_keepassxc' in ajustes.aplicarGeneral({ telegram_aviso_keepassxc: false }, { telegram_aviso_keepassxc: true })) && !('telegram_aviso_keepassxc' in ajustes.aplicarGeneral({ telegram_aviso_keepassxc: false }, { telegram_aviso_keepassxc: null })));
    let tiro = null;
    try { ajustes.aplicarGeneral({}, { telegram_aviso_keepassxc: 'no' }); } catch (e) { tiro = e; }
    check('otro valor: error de ajuste', tiro && tiro.campo === 'general.telegram_aviso_keepassxc');
    const l = ajustes.leerGeneral({ telegram_aviso_keepassxc: 'no' });
    check('mal en el archivo: aviso, y rige prendido', l.general.telegram_aviso_keepassxc === null && l.avisos.some((x) => x.includes('telegram_aviso_keepassxc')));
  });

  await group('Un solo lugar', () => {
    const fuentes = [];
    (function andar(d) { for (const x of fs.readdirSync(d, { withFileTypes: true })) { if (['node_modules', 'test', 'vendor', '.git', 'wiki'].includes(x.name)) continue; const p = path.join(d, x.name); if (x.isDirectory()) andar(p); else if (/\.(c|m)?js$/.test(x.name)) fuentes.push([path.relative(RAIZ, p).replace(/\\/g, '/'), fs.readFileSync(p, 'utf8')]); } })(RAIZ);
    const con = (re) => fuentes.filter(([, t]) => re.test(t)).map(([n]) => n);
    const kpx = fuentes.find(([n]) => n === 'mcp-server/lib/keepassxc.js')[1];
    const cuerpo = kpx.slice(kpx.indexOf('async function mostrarDesbloqueo'), kpx.indexOf('module.exports'));
    check('triggerUnlock se manda solo desde mostrarDesbloqueo', con(/triggerUnlock: /).join() === 'mcp-server/lib/keepassxc.js' && kpx.split('triggerUnlock: ').length === 2 && cuerpo.includes('triggerUnlock: '));
    check('y la llama solo el gestor', con(/\.mostrarDesbloqueo\(/).join() === 'telegram-bridge/bots-almas.js');
    check('y a ese, solo la ruta', con(/\.desbloquear\(/).join() === 'telegram-bridge/web/v2/bots.js', con(/\.desbloquear\(/).join());
  });

  process.exit(report() ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
