/**
 * FEAT-276 — El bot de Telegram de un alma, desde su Panel (`telegram-bridge/bots-almas.js`): el `.env`, los nombres, el
 * orden de los pasos, lo que pasa cuando uno falla, y las esperas a KeePassXC que no frenan al daemon.
 *
 * Con el KeePassXC falso y tokens inventados. El daemon entero está en `telegram-bridge/test/bot-de-alma.test.js`.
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

const RAIZ = path.join(__dirname, '..');
const importar = (rel) => import(pathToFileURL(path.join(RAIZ, rel)).href);

const GENERAL = '1111111111:AAgeneral_de_mentira_para_probar';
const SECRETO = 'AAsecreto_de_mentira_para_probar_01';
const TOKEN = `2222222222:${SECRETO}`;
const TOKEN2 = '3333333333:AAotro_secreto_de_mentira_para_probar';
const hasta = async (fn, ms = 4000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) return false; await new Promise((r) => setTimeout(r, 5)); } return true; };
const tira = (fn) => { try { fn(); return null; } catch (e) { return e.codigo || e.message; } };

async function main() {
  const { cambiarEnv, nombreLibre, nombreDeAlma, crearGestorDeBots, verificarToken, MOTIVOS } = await importar('telegram-bridge/bots-almas.js');
  const { crearVigia, CAIDO_MS } = await importar('telegram-bridge/vigia-servicios.js');

  /** Un gestor con todo en un temporal. `escenario(fn)` lo limpia. */
  async function escenario(fn, { env: extra = {}, archivo = null, falso = {}, asociar = true, ...piezas } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feat-276-'));
    const asociacion = asociacionDePrueba();
    const keepass = falso === null ? null : await crearKeepassFalso({ asociaciones: { [asociacion.id]: asociacion.idKey }, ...falso });
    const ruta = path.join(dir, '.env');
    const texto = archivo ?? `TELEGRAM_BOT_TOKEN=${GENERAL}\nALLOWED_USER_IDS=555\n`;
    fs.writeFileSync(ruta, texto);
    const env = { ...parseEnv(texto), TELEGRAM_BRIDGE_DATA_DIR: dir, LAGRANGE_KEEPASSXC_SOCKET: keepass ? keepass.ruta : path.join(dir, 'no-hay.sock'), USERNAME: 'prueba', ...extra };
    if (process.platform === 'win32' && !keepass) env.LAGRANGE_KEEPASSXC_SOCKET = `\\\\.\\pipe\\no-hay-${path.basename(dir)}`;
    if (asociar) kp.guardarAsociacion(asociacion, env);
    const log = []; const eventos = []; const tapados = []; const orden = [];
    const vivos = new Map(); // botId → { caido, usuario, clave }
    const g = crearGestorDeBots({
      env, archivoEnv: () => ruta, almas: () => ['ram', 'rem', 'general'], secretos, keepassxc: kp,
      iniciar: async (c) => { orden.push(`iniciar ${c.nombre}`); vivos.set(c.botId, { caido: null, usuario: `${c.nombre}_bot`, clave: c.vinculo.ref, token: c.token }); },
      parar: async (clave, { conservar }) => { orden.push(`parar ${clave} ${conservar}`); for (const [k, v] of vivos) if (v.clave === clave) vivos.delete(k); },
      vivo: (id) => vivos.get(id) ?? null, tapar: (v) => tapados.push(v), publicar: (clave, e) => eventos.push({ clave, ...e }),
      verificar: async (t) => { orden.push('getMe'); return { id: t.split(':')[0], usuario: 'x_bot' }; }, log: (l) => log.push(l), ...piezas
    });
    const e = { dir, ruta, env, keepass, g, log, eventos, tapados, orden, vivos, leer: () => fs.readFileSync(ruta, 'utf8'), poner: async (clave, cuerpo) => { const r = g.poner(clave, cuerpo); await r.hecho; return r; } };
    try { await fn(e); } finally {
      if (keepass) await keepass.cerrar();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  const lineasSin = (texto, prefijo) => texto.split(/(?<=\n)/).filter((l) => !l.includes(prefijo) && !l.includes('TELEGRAM_BOTS')).join('');

  await group('El .env: solo cambia lo de ese bot', () => {
    const entorno = { ALLOWED_USER_IDS: '555,666' };
    const poner = (t, extra = {}) => cambiarEnv(t, { nombre: 'ram', clave: 'ram', valor: 'keepassxc:telegram-ram', token: TOKEN, entorno, ...extra });
    const quitar = (t, extra = {}) => cambiarEnv(t, { nombre: 'ram', clave: 'ram', entorno, ...extra });
    const base = `# el general\nTELEGRAM_BOT_TOKEN=${GENERAL} # de siempre\nALLOWED_USER_IDS="555,666"\n\nexport OTRA='con # adentro'\n`;
    for (const [nombre, eol] of [['LF', '\n'], ['CRLF', '\r\n']]) {
      const t = base.replace(/\n/g, eol);
      const con = poner(t);
      const v = parseEnv(con);
      check(`${nombre}: agrega las tres líneas al final y nada más`, con.startsWith(t) && v.TELEGRAM_BOTS === 'ram' && v.TELEGRAM_BOT_RAM_TOKEN === 'keepassxc:telegram-ram' && v.TELEGRAM_BOT_RAM_VINCULO === 'alma:ram', con);
      check(`${nombre}: los finales de línea no se mezclan`, eol === '\n' ? !con.includes('\r') : !/[^\r]\n/.test(con));
      check(`${nombre}: quitarlo deja todo igual, con la lista vacía`, quitar(con) === `${t}TELEGRAM_BOTS=${eol}`, JSON.stringify(quitar(con)));
    }
    const sinFinal = poner(base.trimEnd());
    check('sin salto al final, no pega la línea a la anterior', parseEnv(sinFinal).OTRA === 'con # adentro' && parseEnv(sinFinal).TELEGRAM_BOTS === 'ram');

    const dos = `${base}TELEGRAM_BOTS=rem # mis bots\nTELEGRAM_BOT_REM_TOKEN=${TOKEN2}\nTELEGRAM_BOT_REM_VINCULO=alma:rem\nTELEGRAM_BOT_REM_USUARIOS=555\n`;
    const conDos = poner(dos);
    check('con otro bot: la lista crece y conserva su comentario', conDos.includes('TELEGRAM_BOTS=rem,ram # mis bots\n'), conDos);
    check('lo de los demás queda byte a byte', lineasSin(conDos, '_RAM_') === lineasSin(dos, '_RAM_'));
    check('quitar ram deja a rem como estaba', quitar(conDos) === dos);

    const literal = `${dos}export TELEGRAM_BOT_RAM_TOKEN="2222222222:AAviejo_de_mentira_para_probar" # el viejo\nTELEGRAM_BOT_RAM_VINCULO=alma:ram\nTELEGRAM_BOT_RAM_USUARIOS=555\nTELEGRAM_BOT_RAM_TOKEN=repetida\n`.replace('TELEGRAM_BOTS=rem', 'TELEGRAM_BOTS=ram,rem');
    const cambiado = poner(literal);
    check('cambiar uno literal: reemplaza cada definición, con su export y su comentario',
      cambiado.includes('export TELEGRAM_BOT_RAM_TOKEN=keepassxc:telegram-ram # el viejo\n') && cambiado.includes('\nTELEGRAM_BOT_RAM_TOKEN=keepassxc:telegram-ram\n') && !cambiado.includes('AAviejo'), cambiado);
    check('y conserva sus usuarios', parseEnv(cambiado).TELEGRAM_BOT_RAM_USUARIOS === '555');
    const sin = quitar(cambiado);
    check('quitar borra también _USUARIOS y todas las repetidas', !sin.includes('_RAM_') && parseEnv(sin).TELEGRAM_BOTS === 'rem');

    const roto = `${base}TELEGRAM_BOTS=rem\nTELEGRAM_BOT_REM_TOKEN=nada\n`;
    check('un bot roto al lado no molesta ni se toca', poner(roto).startsWith(roto.replace('=rem', '=rem,ram')));
    const enReferencia = dos.replace(TOKEN2, 'keepassxc:telegram-rem').replace(GENERAL, 'keepassxc:telegram');
    check('con los demás en KeePassXC también', parseEnv(poner(enReferencia)).TELEGRAM_BOT_REM_TOKEN === 'keepassxc:telegram-rem');

    check('una línea que está dentro de un valor de varias líneas: no se escribe',
      tira(() => poner(`${base}NOTA="uno\nTELEGRAM_BOTS=adentro\ndos"\n`)) === null || tira(() => poner(`${base}NOTA="uno\nTELEGRAM_BOTS=adentro\ndos"\n`)) === 'env-raro');
    check('el token en varias líneas: no se escribe', tira(() => poner(`${dos.replace('=rem #', '=rem,ram #')}TELEGRAM_BOT_RAM_VINCULO=alma:ram\nTELEGRAM_BOT_RAM_TOKEN="a\nX=1\nb"\n`)) === 'env-raro');
    check('el mismo bot que otro: no se escribe', tira(() => poner(dos, { token: TOKEN2 })) === 'env-raro');
    check('ni aunque quede antes en la lista y sea el otro el que se cae', tira(() => poner(literal, { token: TOKEN2 })) === 'env-raro');
    check('un usuario fuera de los permitidos: no se escribe', tira(() => poner(`${base}TELEGRAM_BOT_RAM_USUARIOS=999\n`)) === 'env-raro');
  });

  await group('El nombre del bot', () => {
    check('la clave del alma', nombreLibre([{}], 'ram') === 'ram');
    check('general está reservado', nombreLibre([{}], 'general') === 'general-2');
    const larga = 'a'.repeat(30);
    const n1 = nombreLibre([{}], larga);
    const n2 = nombreLibre([{ TELEGRAM_BOTS: n1 }], larga);
    check('una larga se recorta a 20, y la que choca también entra', n1.length === 20 && n2 === `${'a'.repeat(18)}-2`, `${n1} ${n2}`);
    check('una variable suelta ocupa el nombre', nombreLibre([{}, { TELEGRAM_BOT_RAM_TOKEN: 'x' }], 'ram') === 'ram-2');
    check('el bot de un alma se busca por el vínculo, no por el nombre',
      nombreDeAlma({ TELEGRAM_BOTS: 'otro', TELEGRAM_BOT_OTRO_VINCULO: ' alma:ram ' }, 'ram') === 'otro' && nombreDeAlma({ TELEGRAM_BOT_RAM_VINCULO: 'alma:ram' }, 'ram') === null);
  });

  await group('getMe', async () => {
    const con = (status, j) => ({ fetchImpl: async () => ({ status, json: async () => j }) });
    const cod = async (p) => { try { return await p; } catch (e) { return e.codigo; } };
    check('bueno', (await verificarToken(TOKEN, con(200, { ok: true, result: { id: 2222222222, username: 'r_bot' } }))).usuario === 'r_bot');
    check('401: no lo reconoce', await cod(verificarToken(TOKEN, con(401, { ok: false }))) === 'token-rechazado');
    check('500: error de Telegram', await cod(verificarToken(TOKEN, con(500, {}))) === 'telegram');
    check('otro id: no vale', await cod(verificarToken(TOKEN, con(200, { ok: true, result: { id: 9 } }))) === 'telegram');
    let err = null;
    try { await verificarToken(TOKEN, { fetchImpl: async (url) => { throw new Error(`falló ${url}`); } }); } catch (e) { err = e; }
    check('sin red: se dice, y el error no lleva la URL', err.codigo === 'sin-red' && !`${err.message}${err.stack}${err.cause ?? ''}`.includes(SECRETO));
  });

  await group('Poner uno', () => escenario(async (e) => {
    const r = e.g.poner('ram', { token: ` ${TOKEN} ` });
    check('contesta 202 en el momento, configurando', r.codigo === 202 && r.ok && r.bot.estado === 'configurando');
    check('el token se tapa antes que nada', e.tapados[0] === TOKEN && e.orden.length <= 1);
    check('otro pedido mientras tanto: 409', e.g.poner('rem', { token: TOKEN2 }).codigo === 409 && e.g.quitar('ram').codigo === 409);
    await r.hecho;
    check('queda en KeePassXC y no en el .env', e.keepass.estado.entradas['lagrange://telegram-ram'][0].password === TOKEN && e.leer().includes('TELEGRAM_BOT_RAM_TOKEN=keepassxc:telegram-ram') && !e.leer().includes(SECRETO));
    check('el orden: getMe, parar, iniciar', e.orden.join('|') === 'getMe|parar ram 2222222222|iniciar ram', e.orden.join('|'));
    check('el entorno queda igual, con el valor', e.env.TELEGRAM_BOTS === 'ram' && e.env.TELEGRAM_BOT_RAM_TOKEN === TOKEN);
    const s = e.g.estado('ram');
    check('conectado, con su @ y su origen', s.estado === 'conectado' && s.usuario === 'ram_bot' && s.origen === 'keepassxc' && s.fallo === null, JSON.stringify(s));
    check('los pasos salieron por eventos, en orden', [...new Set(e.eventos.map((x) => x.paso).filter(Boolean))].join() === 'verificando,guardando,escribiendo,arrancando' && e.eventos.at(-1).paso === null, JSON.stringify(e.eventos));

    // Cambiar el token: el mismo nombre, otra entrada, sin pisar la de antes.
    await e.poner('ram', { token: TOKEN2 });
    check('cambiarlo no pisa la entrada de antes', e.keepass.estado.entradas['lagrange://telegram-ram'][0].password === TOKEN && e.keepass.estado.entradas['lagrange://telegram-ram-2'][0].password === TOKEN2);
    check('y sigue siendo un solo bot', e.env.TELEGRAM_BOTS === 'ram' && e.leer().match(/_RAM_TOKEN/g).length === 1 && [...e.vivos.keys()].join() === '3333333333');
    await e.poner('ram', { token: TOKEN });
    check('volver al primero usa la entrada que ya tenía el mismo valor', e.leer().includes('=keepassxc:telegram-ram\n') && !e.keepass.estado.entradas['lagrange://telegram-ram-3']);

    const q = e.g.quitar('ram');
    check('quitar: dice qué queda en KeePassXC, y no lo borra', q.ok && q.queda === 'telegram-ram' && q.bot.estado === 'sin-bot' && Boolean(e.keepass.estado.entradas['lagrange://telegram-ram']));
    check('y no deja rastro en el .env ni en el entorno', !e.leer().includes('_RAM_') && e.env.TELEGRAM_BOTS === '' && e.env.TELEGRAM_BOT_RAM_TOKEN === undefined && e.orden.at(-1) === 'parar ram null');
    check('quitar otra vez: 404', e.g.quitar('ram').codigo === 404);
    const todo = JSON.stringify([e.eventos, e.log, e.leer(), e.g.estado('ram'), r.bot, q]);
    check('el secreto no aparece en eventos, log, .env ni respuestas', !todo.includes(SECRETO) && !todo.includes('AAotro_secreto'));
  }));

  await group('Con una entrada que ya está en KeePassXC', () => escenario(async (e) => {
    e.keepass.estado.entradas['lagrange://mi-bot'] = [{ password: TOKEN }];
    e.keepass.estado.entradas['lagrange://otra-cosa'] = [{ password: 'sk-no-es-un-token' }];
    await e.poner('ram', { entrada: 'otra-cosa' });
    check('algo que no es un token no se manda a Telegram', e.g.estado('ram').fallo === MOTIVOS['entrada-sin-token'] && !e.orden.includes('getMe'));
    await e.poner('ram', { entrada: 'mi-bot' });
    check('la usa tal cual, sin crear otra', e.leer().includes('=keepassxc:mi-bot') && Object.keys(e.keepass.estado.entradas).length === 2 && e.g.estado('ram').estado === 'conectado');
    check('y tapa lo que leyó', e.tapados.includes(TOKEN));
    await e.poner('ram', { entrada: 'no-esta' });
    const s = e.g.estado('ram');
    check('una que no existe: lo dice, y el bot de antes sigue', s.fallo === MOTIVOS['sin-entrada'] && s.estado === 'conectado' && e.vivos.has('2222222222'));
  }));

  await group('Lo que se rechaza de entrada', () => escenario(async (e) => {
    const cod = (clave, c) => e.g.poner(clave, c).codigo;
    check('alma que no existe: 404', cod('nadie', { token: TOKEN }) === 404);
    check('los dos o ninguno: 400', cod('ram', {}) === 400 && cod('ram', { token: TOKEN, entrada: 'x' }) === 400);
    check('sin la forma: 400', cod('ram', { token: 'hola' }) === 400 && cod('ram', { token: '123456:corto' }) === 400 && cod('ram', { entrada: 'Con Espacios' }) === 400);
    check('sin asociación: 409 y dice cómo', (() => { const r = e.g.poner('ram', { token: TOKEN }); return r.codigo === 409 && r.motivo === 'sin-asociacion' && r.error.includes('secretos.mjs asociar'); })());
    check('nada de eso tocó Telegram ni el .env', e.orden.length === 0 && !e.leer().includes('_RAM_'));
  }, { asociar: false }));
  await group('Sin .env cargado', () => escenario(async (e) => {
    check('409', e.g.poner('ram', { token: TOKEN }).motivo === 'sin-env' && e.g.quitar('ram').motivo === 'sin-env');
  }, { archivoEnv: () => null }));

  await group('Fallas a mitad: el bot anterior sigue', async () => {
    const conRem = `TELEGRAM_BOT_TOKEN=${GENERAL}\nALLOWED_USER_IDS=555\nTELEGRAM_BOTS=ram\nTELEGRAM_BOT_RAM_TOKEN=${TOKEN}\nTELEGRAM_BOT_RAM_VINCULO=alma:ram\n`;
    const caso = (nombre, esperado, piezas, preparar = () => {}) => escenario(async (e) => {
      e.vivos.set('2222222222', { caido: null, usuario: 'ram_bot', clave: 'ram' });
      preparar(e);
      await e.poner('ram', { token: TOKEN2 });
      const s = e.g.estado('ram');
      check(nombre, s.fallo === MOTIVOS[esperado] && s.estado === 'conectado' && s.origen === 'literal' && e.leer() === conRem && !e.orden.some((o) => /parar|iniciar/.test(o)) && e.env.TELEGRAM_BOT_RAM_TOKEN === TOKEN, JSON.stringify({ s, orden: e.orden }));
      check(`${nombre}: sin el secreto en el log`, e.log.length === 1 && !e.log[0].includes('AAotro'));
      check(`${nombre}: se puede volver a probar`, e.g.poner('nadie', {}).codigo === 404 && e.g.poner('ram', {}).codigo === 400);
    }, { archivo: conRem, ...piezas });
    const { ErrorDeBot } = await importar('telegram-bridge/bots-almas.js');
    await caso('Telegram no lo reconoce', 'token-rechazado', { verificar: async () => { throw new ErrorDeBot('token-rechazado'); } });
    await caso('sin red', 'sin-red', { verificar: async () => { throw new ErrorDeBot('sin-red'); } });
    await caso('un error cualquiera no muestra su mensaje', 'error', { verificar: async (t) => { throw new Error(t); } });
    await caso('KeePassXC bloqueado', 'bloqueada', { falso: { bloqueada: true } });
    await caso('KeePassXC rechaza', 'rechazado', { falso: { rechazar: new Set(['lagrange://telegram-ram']) } });
    await caso('KeePassXC cerrado', 'sin-keepassxc', { falso: null });
    await caso('el .env no se puede escribir', 'env-escribir', { escribir: () => { throw new Error('EPERM'); } });
    await caso('es el bot general', 'repetido', { verificar: async () => ({ id: '1111111111', usuario: 'g' }) });
    await escenario(async (e) => {
      await e.poner('rem', { token: TOKEN });
      check('un bot que ya es de otra alma', e.g.estado('rem').fallo === MOTIVOS.repetido && e.g.estado('rem').estado === 'sin-bot' && !e.leer().includes('REM'));
    }, { archivo: conRem });
    let t = 0;
    await escenario(async (e) => {
      await e.poner('ram', { token: TOKEN });
      const antes = e.g.estado('ram').fallo; t = 11 * 60 * 1000;
      check('el motivo del último intento caduca', antes === MOTIVOS['token-rechazado'] && e.g.estado('ram').fallo === null);
    }, { ahora: () => t, verificar: async () => { throw new ErrorDeBot('token-rechazado'); } });
  });

  await group('KeePassXC tarda: se avisa', () => escenario(async (e) => {
    await e.poner('ram', { token: TOKEN });
    check('paso «confirmando»', e.eventos.some((x) => x.paso === 'confirmando') && e.g.estado('ram').estado === 'conectado');
  }, { falso: { demoraMs: kp.AVISO_ESPERA_MS + 300 } }));

  // ---------------------------------------------------------------- S1

  const conDos = `TELEGRAM_BOT_TOKEN=${GENERAL}\nALLOWED_USER_IDS=555\nTELEGRAM_BOTS=ram,rem\nTELEGRAM_BOT_RAM_TOKEN=keepassxc:telegram-ram\nTELEGRAM_BOT_RAM_VINCULO=alma:ram\nTELEGRAM_BOT_REM_TOKEN=keepassxc:telegram-rem\nTELEGRAM_BOT_REM_VINCULO=alma:rem\n`;
  const entradas = () => ({ 'lagrange://telegram-ram': [{ password: TOKEN }], 'lagrange://telegram-rem': [{ password: TOKEN2 }] });

  await group('S1 · al arrancar, con KeePassXC abierto', () => escenario(async (e) => {
    await e.g.leerAlArrancar();
    check('los dos tokens quedan en el entorno y los arranca main', e.env.TELEGRAM_BOT_RAM_TOKEN === TOKEN && e.env.TELEGRAM_BOT_REM_TOKEN === TOKEN2 && e.orden.length === 0 && e.g.sinToken().length === 0);
    check('el origen sigue siendo KeePassXC', e.g.estado('ram').origen === 'keepassxc');
  }, { archivo: conDos, falso: { entradas: entradas() } }));

  await group('S1 · bloqueado: arranca igual, y entran al desbloquear', () => escenario(async (e) => {
    const t = Date.now();
    await e.g.leerAlArrancar();
    check('no espera al usuario', Date.now() - t < 2500 && e.g.sinToken().filter((s) => s.espera).length === 2);
    check('el estado lo dice', e.g.estado('ram').estado === 'esperando-keepassxc' && e.g.estado('ram').motivo === MOTIVOS.bloqueada);
    await hasta(() => e.keepass.estado.pidieronDesbloqueo >= 1);
    await new Promise((r) => setTimeout(r, 100));
    check('la ventana del desbloqueo se pide una sola vez entre los dos', e.keepass.estado.pidieronDesbloqueo === 1, String(e.keepass.estado.pidieronDesbloqueo));
    const q = e.g.quitar('rem');
    check('quitar uno que espera corta su espera', q.ok && q.queda === 'telegram-rem' && e.g.sinToken().map((s) => s.nombre).join() === 'ram');
    e.keepass.desbloquear();
    await hasta(() => e.orden.includes('iniciar ram'));
    await new Promise((r) => setTimeout(r, 100));
    check('el que quedaba entra solo', e.orden.join() === 'parar rem null,iniciar ram' && e.env.TELEGRAM_BOT_RAM_TOKEN === TOKEN && e.g.estado('ram').estado === 'conectado', e.orden.join());
    check('el quitado no vuelve', e.env.TELEGRAM_BOT_REM_TOKEN === undefined);
  }, { archivo: conDos, falso: { bloqueada: true, entradas: entradas() } }));

  await group('S1 · cambiar el token de uno que espera', () => escenario(async (e) => {
    await e.g.leerAlArrancar();
    await hasta(() => e.keepass.estado.pidieronDesbloqueo >= 1);
    await new Promise((r) => setTimeout(r, 100));
    e.keepass.estado.bloqueada = false; // sin el aviso: la espera sigue abierta
    await e.poner('ram', { token: '4444444444:AAnuevo_de_mentira_para_probar' });
    e.keepass.desbloquear();
    await new Promise((r) => setTimeout(r, 200));
    check('gana el nuevo, y el viejo no lo pisa', e.env.TELEGRAM_BOT_RAM_TOKEN.startsWith('4444444444:') && e.orden.filter((o) => o === 'iniciar ram').length === 1, e.orden.join());
  }, { archivo: conDos, falso: { bloqueada: true, entradas: entradas() } }));

  await group('S1 · el token de un alma que todavía espera no se acepta para otra', () => escenario(async (e) => {
    await e.g.leerAlArrancar();
    await hasta(() => e.keepass.estado.pidieronDesbloqueo >= 1);
    await new Promise((r) => setTimeout(r, 100));
    e.keepass.estado.bloqueada = false; // sin el aviso: la espera sigue abierta
    const antes = e.leer();
    await e.poner('ram', { token: TOKEN2 });
    check('es el de rem: repetido, y no se guarda nada', e.g.estado('ram').fallo === MOTIVOS.repetido && e.leer() === antes && !e.orden.some((o) => /parar|iniciar/.test(o)), JSON.stringify(e.g.estado('ram')));
    check('y rem sigue esperando el suyo', e.g.estado('rem').estado === 'esperando-keepassxc');
    e.g.quitar('ram'); e.g.quitar('rem');
  }, { archivo: conDos, falso: { bloqueada: true, entradas: entradas() } }));

  await group('S1 · si el que esperaba no arranca, el daemon sigue', () => escenario(async (e) => {
    let sueltas = 0;
    const contar = () => { sueltas++; };
    process.on('unhandledRejection', contar);
    await e.g.leerAlArrancar();
    e.keepass.desbloquear();
    await hasta(() => e.log.some((l) => /no arrancó: entra al reiniciar/.test(l)));
    await new Promise((r) => setTimeout(r, 100));
    process.off('unhandledRejection', contar);
    check('queda en el log, sin una promesa suelta', sueltas === 0 && e.log.filter((l) => /no arrancó: entra al reiniciar/.test(l)).length === 2, JSON.stringify(e.log));
    check('y sin el secreto', !e.log.join().includes(SECRETO));
  }, { archivo: conDos, iniciar: async () => { throw new Error(TOKEN); }, falso: { bloqueada: true, entradas: entradas() } }));

  await group('S1 · un fallo que esperar no arregla deja afuera solo a ese', () => escenario(async (e) => {
    await e.g.leerAlArrancar();
    const s = e.g.estado('ram');
    check('sin la entrada: mal configurado, con su motivo', s.estado === 'mal-configurado' && s.motivo === MOTIVOS['sin-entrada'], JSON.stringify(s));
    check('el otro anda', e.env.TELEGRAM_BOT_REM_TOKEN === TOKEN2 && e.g.sinToken().map((x) => `${x.nombre} ${x.espera}`).join() === 'ram false');
  }, { archivo: conDos, falso: { entradas: { 'lagrange://telegram-rem': [{ password: TOKEN2 }] } } }));
  await group('S1 · sin asociación', () => escenario(async (e) => {
    await e.g.leerAlArrancar();
    check('los dos quedan afuera y el daemon sigue', e.g.estado('rem').motivo === MOTIVOS['sin-asociacion'] && e.g.sinToken().every((s) => !s.espera));
  }, { archivo: conDos, asociar: false, falso: { entradas: entradas() } }));
  await group('S1 · KeePassXC cerrado', () => escenario(async (e) => {
    await e.g.leerAlArrancar();
    check('esperan', e.g.estado('ram').motivo === MOTIVOS['sin-keepassxc'] && e.g.sinToken().every((s) => s.espera));
    e.g.quitar('ram'); e.g.quitar('rem');
  }, { archivo: conDos, falso: null }));
  await group('S1 · KeePassXC no contesta', () => escenario(async (e) => {
    const t = Date.now();
    await e.g.leerAlArrancar();
    check('el tope corta la espera del arranque', Date.now() - t < 1500 && e.g.estado('ram').estado === 'esperando-keepassxc');
    await hasta(() => e.orden.length === 2);
    check('y entran después', e.orden.sort().join() === 'iniciar ram,iniciar rem');
  }, { archivo: conDos, topeArranqueMs: 200, falso: { demoraMs: 700, entradas: entradas() } }));

  await group('S1 · los obligatorios siguen esperando, y los de las almas no cuentan', async () => {
    const pedidos = [];
    const cliente = { leerSecreto: async (x) => { pedidos.push(x); if (x === 'telegram') return GENERAL; throw new kp.ErrorKeepassxc('sin-entrada'); } };
    const env = { TELEGRAM_BOT_TOKEN: 'keepassxc:telegram', TELEGRAM_BOT_RAM_TOKEN: 'keepassxc:telegram-ram' };
    const r = await secretos.resolverArranqueEsperando(env, { cliente, cuales: (v) => !secretos.esTokenDeBotExtra(v) });
    check('la entrada que falta de un alma no es fatal', r.fallidas.length === 0 && env.TELEGRAM_BOT_TOKEN === GENERAL && pedidos.join() === 'telegram');
    check('qué es un bot extra', secretos.esTokenDeBotExtra('TELEGRAM_BOT_RAM_TOKEN') && !secretos.esTokenDeBotExtra('TELEGRAM_BOT_TOKEN') && !secretos.esTokenDeBotExtra('LAGRANGE_MEMORY_TOKEN'));
    const control = new AbortController();
    let lecturas = 0;
    const espera = secretos.resolverArranqueEsperando({ TELEGRAM_BOT_RAM_TOKEN: 'keepassxc:x' }, { cliente: { leerSecreto: async () => { lecturas++; throw new kp.ErrorKeepassxc('sin-keepassxc'); } }, signal: control.signal, esperar: () => new Promise(() => {}) });
    setTimeout(() => control.abort(), 20);
    check('la señal corta la espera, sin preguntarle otra vez a KeePassXC', (await espera).cortada === true && lecturas === 1);
    const bot = fs.readFileSync(path.join(RAIZ, 'telegram-bridge', 'bot.js'), 'utf8');
    check('main usa ese filtro y lee los de las almas aparte', bot.includes('cuales: (variable) => !secretosKeepass.esTokenDeBotExtra(variable),')
      && /await botsDeAlmas\(\)\.leerAlArrancar\(\);\r?\n  const \{ bots: configurados, errores \} = leerBots\(process\.env\);/.test(bot));
  });

  let delVigia = [];
  await group('El estado de uno que anda mal', () => escenario(async (e) => {
    e.vivos.set('2222222222', { caido: 'Unauthorized', usuario: null, clave: 'ram' });
    check('401', e.g.estado('ram').estado === 'caido' && e.g.estado('ram').motivo === MOTIVOS['token-rechazado']);
    e.vivos.get('2222222222').caido = 'Conflict: terminated by other getUpdates request';
    check('409: otro programa', e.g.estado('ram').motivo === MOTIVOS['otro-programa']);
    e.vivos.get('2222222222').caido = `algo raro con ${TOKEN}`;
    check('otra cosa: un texto propio, nunca el del error', e.g.estado('ram').motivo === MOTIVOS['no-conecta']);
    e.vivos.set('2222222222', { caido: null, usuario: null, clave: 'ram' });
    check('todavía sin conectar', e.g.estado('ram').estado === 'conectando');
    e.vivos.get('2222222222').usuario = 'ram_bot';
    delVigia = [{ nombre: 'ram', motivo: 'x' }];
    check('se cayó después: lo dice el vigía', e.g.estado('ram').estado === 'caido' && e.g.estado('ram').usuario === 'ram_bot');
    e.env.TELEGRAM_BOT_RAM_USUARIOS = '999';
    check('usuarios que no están permitidos', e.g.estado('ram').estado === 'mal-configurado' && e.g.estado('ram').motivo === MOTIVOS.usuarios);
  }, { archivo: conDos.replace('keepassxc:telegram-ram', TOKEN), caidos: () => delVigia }));

  await group('El vigía olvida a uno quitado', () => {
    let t = 0;
    const v = crearVigia({ ahora: () => t });
    v.arranqueFallido('ram', 'x'); t = CAIDO_MS + 1;
    const antes = v.caidos().length;
    v.olvidar('ram');
    check('deja de estar caído', antes === 1 && v.caidos().length === 0);
  });

  process.exit(report() ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
