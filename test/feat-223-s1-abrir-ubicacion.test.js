/**
 * FEAT-223 S1 — «Abrir la ubicación»: `imagenes/explorador.js`, `galeria.archivo`, la ruta
 * `POST /api/v2/imagenes/<alma>/<tareaId>/<n>:mostrar`, la capacidad `mostrarImagen` y el contrato.
 *
 * Nunca se abre una ventana: el explorador se reemplaza por un `spawn` falso, o por uno real a un ejecutable que no existe.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');

// Una carpeta con espacios y tildes: la ruta que llega al explorador las trae.
const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat223 ñandú '));
process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(raiz, 'datos');
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas con espacio');
process.env.LAGRANGE_COMFYUI_DIR = path.join(raiz, 'comfyui');
process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '1234567890:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
for (const d of ['datos', 'almas con espacio']) fs.mkdirSync(path.join(raiz, d), { recursive: true });

const { check, group, report } = require('./lib/assert');
const RAIZ = path.join(__dirname, '..');
const importar = (rel) => import(pathToFileURL(path.join(RAIZ, rel)).href);
const indice = require('../mcp-server/imagenes/indice.js');
const A = require('../mcp-server/lib/ajustes-imagenes.js');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
// Auditoría 0ae831 (F1): una promesa que no resuelve vaciaba el bucle y la suite salía con 0 sin un solo check. El timer
// está referenciado: una promesa colgada da `{ colgada: true }` y el check falla. Y si igual no se llega a `report()`, falla.
const conTope = (promesa, ms = 3000) => { let t; return Promise.race([promesa, new Promise((r) => { t = setTimeout(() => r({ colgada: true }), ms); })]).finally(() => clearTimeout(t)); };
let reportado = false;
process.on('exit', () => { if (!reportado) { console.log('\nLa suite terminó sin report(): cuenta como fallo.'); process.exitCode = 1; } });

/** Un `spawn` falso: anota lo que recibe y emite `spawn` (o `error`) en el tick siguiente, como el de Node. */
function spawnFalso({ falla = null, demora = 0 } = {}) {
  const vistos = [];
  const fn = (exe, args, opciones) => {
    const hijo = new EventEmitter();
    hijo.unref = () => { hijo.desreferido = true; return undefined; };
    vistos.push({ exe, args, opciones, hijo });
    setTimeout(() => (falla ? hijo.emit('error', Object.assign(new Error(`spawn ${exe} ${falla}`), { code: falla, spawnargs: args })) : hijo.emit('spawn')), demora);
    return hijo;
  };
  fn.vistos = vistos;
  return fn;
}

async function main() {
  const { mostrarEnCarpeta, exeExplorador } = await importar('telegram-bridge/imagenes/explorador.js');
  const { crearGaleria } = await importar('telegram-bridge/imagenes/galeria.js');
  const { rutasMutacionV2 } = await importar('telegram-bridge/web/v2/mutaciones.js');
  const bot = await importar('telegram-bridge/bot.js');
  const esquema = await importar('telegram-bridge/web/v2/esquema.js');
  const contrato = esquema.cargarContrato();

  const clave = 'alya';
  let nImg = 0;
  const poner = (extra = {}) => {
    const id = `t_ubic${String(nImg++).padStart(4, '0')}`;
    const archivo = path.join(indice.dirImagenes(clave), `${id}-1-1.png`);
    fs.mkdirSync(path.dirname(archivo), { recursive: true });
    fs.writeFileSync(archivo, PNG);
    indice.actualizar(clave, id, 1, () => ({ archivo, tipo: 'image/png', lista: true, intento: 1, externo: false, sha256: indice.sha256(PNG), prompt: 'a cat', caso: 'nueva', creada: new Date().toISOString(), ...extra }));
    return { id, archivo };
  };
  const afuera = [];
  const galeria = crearGaleria({ cola: { avisarAfuera: (e) => afuera.push(e.tareaId), bytesDelIndice: () => ({ ok: false, codigo: 404 }) }, registro: { tarea: () => null }, leerConfig: () => A.defectos() });
  const base = { nucleo: {}, cola: {}, ctx: {}, chatTerminal: 'x', registro: { obtener: () => null }, idem: { porId: () => null }, recorte: '' };
  const armar = (extra = {}) => { const log = []; return { log, rutas: rutasMutacionV2({ ...base, imagenes: { galeria }, conGaleria: true, log: (l) => log.push(l), ...extra }) }; };
  const llamar = (tabla, ruta) => {
    const u = new URL(`http://x${ruta}`);
    const r = tabla.find((x) => x.metodo === 'POST' && x.patron.test(u.pathname));
    return r ? r.fn({ p: r.patron.exec(u.pathname).slice(1).map(decodeURIComponent), cuerpo: {}, url: u }) : { codigo: 'sin-ruta' };
  };
  const sinRuta = (algo, archivo) => !JSON.stringify(algo).includes(path.dirname(archivo).replace(/\\/g, '\\\\')) && !JSON.stringify(algo).includes(path.basename(raiz));

  // ------------------------------------------------------------- el módulo
  await group('explorador.js: lo que recibe el explorador', async () => {
    const sp = spawnFalso();
    const ruta = path.join(raiz, 'una carpeta ñ', 'imagen de prueba ñ.png');
    const r = await conTope(mostrarEnCarpeta(ruta, { spawn: sp }));
    const v = sp.vistos[0];
    check('arrancó: { ok: true }', r.ok === true);
    check('el ejecutable, por ruta absoluta en SystemRoot', v.exe === exeExplorador() && path.isAbsolute(v.exe) && /explorer\.exe$/i.test(v.exe));
    check('un solo argumento, /select,"<ruta>" con espacios y tildes', v.args.length === 1 && v.args[0] === `/select,"${ruta}"`);
    check('windowsVerbatimArguments, detached y sin stdio', v.opciones.windowsVerbatimArguments === true && v.opciones.detached === true && v.opciones.stdio === 'ignore');
    check('unref después de los listeners', v.hijo.desreferido === true && v.hijo.listenerCount('error') >= 1);
    check('sin SystemRoot, C:\\Windows', exeExplorador({}) === path.join('C:\\Windows', 'explorer.exe'));
    for (const [nombre, mala] of [['relativa', 'imagen.png'], ['con comillas', 'C:\\a"b\\x.png'], ['con salto de línea', 'C:\\a\nb\\x.png'], ['vacía', '']]) {
      const sp2 = spawnFalso();
      const r2 = await conTope(mostrarEnCarpeta(mala, { spawn: sp2 }));
      check(`una ruta ${nombre} no se lanza (ERUTA)`, r2.ok === false && r2.code === 'ERUTA' && sp2.vistos.length === 0);
    }
    const r3 = await conTope(mostrarEnCarpeta(ruta, { spawn: spawnFalso({ falla: 'EACCES' }) }));
    check('un error de spawn resuelve (no se cuelga): { ok: false, code }', !r3.colgada && r3.ok === false && r3.code === 'EACCES');
    const r4 = await conTope(mostrarEnCarpeta(ruta, { spawn: () => { throw Object.assign(new Error('x'), { code: 'EINVAL' }); } }));
    check('un spawn que tira: { ok: false, code }', r4.ok === false && r4.code === 'EINVAL');
    const r5 = await conTope(mostrarEnCarpeta(ruta, { spawn: spawnFalso({ falla: 'raro con espacios' }) }));
    check('un código raro no pasa tal cual', r5.ok === false && r5.code === 'ESPAWN');
  });

  await group('explorador.js real, con un ejecutable que no existe: ningún error sin manejar', async () => {
    const sueltos = [];
    const alSoltar = (err) => sueltos.push(err);
    process.on('uncaughtException', alSoltar);
    try {
      const r = await conTope(mostrarEnCarpeta(path.join(raiz, 'x.png'), { exe: path.join(raiz, 'no existe', 'explorer.exe') }));
      await espera(50);
      check('resuelve (no se cuelga) con { ok: false, code: ENOENT }', !r.colgada && r.ok === false && r.code === 'ENOENT');
      check('no quedó un error sin manejar', sueltos.length === 0);
    } finally {
      process.off('uncaughtException', alSoltar);
    }
  });

  // ------------------------------------------------------------- galeria.archivo
  await group('galeria.archivo', async () => {
    const a = poner();
    const r = galeria.archivo(clave, a.id, 1);
    check('una lista: { ok, ruta } dentro de la carpeta del alma', r.ok === true && r.ruta === fs.realpathSync(a.archivo));
    check('referencia inválida: 400', galeria.archivo('No Vale', a.id, 1).codigo === 400 && galeria.archivo(clave, 'nada', 1).codigo === 400);
    check('una que no está: 404', galeria.archivo(clave, 't_ubic9999', 1).codigo === 404);
    const b = poner({ lista: false });
    check('una que no está lista: 404', galeria.archivo(clave, b.id, 1).codigo === 404);
    const c = poner(); fs.rmSync(c.archivo);
    check('el archivo borrado: 404', galeria.archivo(clave, c.id, 1).codigo === 404);
    const fuera = path.join(raiz, 'afuera.png'); fs.writeFileSync(fuera, PNG);
    const d = poner(); indice.actualizar(clave, d.id, 1, (e) => ({ ...e, archivo: fuera }));
    check('fuera de la carpeta del alma: 404 y avisa', galeria.archivo(clave, d.id, 1).codigo === 404 && afuera.includes(d.id));
    const e = poner(); fs.rmSync(e.archivo); fs.mkdirSync(e.archivo);
    check('una carpeta en lugar del archivo: 404', galeria.archivo(clave, e.id, 1).codigo === 404);
  });

  // ------------------------------------------------------------- la ruta
  await group('POST …:mostrar', async () => {
    const a = poner();
    const pedidos = [];
    const { rutas, log } = armar({ mostrar: async (ruta) => { pedidos.push(ruta); return { ok: true }; }, topeMostrarMs: 60 });
    const r = await llamar(rutas, `/api/v2/imagenes/${clave}/${a.id}/1:mostrar`);
    check('200 { ok: true }', r.ok === true && r.codigo === undefined && pedidos[0] === fs.realpathSync(a.archivo));
    check('la respuesta no trae la ruta', sinRuta(r, a.archivo));
    check('al log, una línea sin la ruta', log.length === 1 && log[0] === `[imagenes] Abrí la ubicación de ${clave}/${a.id}-1.` && sinRuta(log, a.archivo));
    const r2 = await llamar(rutas, `/api/v2/imagenes/${clave}/${a.id}/1:mostrar`);
    check('otra enseguida: 429 muy-seguido', r2.codigo === 429 && r2.motivo === 'muy-seguido' && r2.ok === false && pedidos.length === 1);
    await espera(80);
    check('pasado el tope, pasa', (await llamar(rutas, `/api/v2/imagenes/${clave}/${a.id}/1:mostrar`)).ok === true && pedidos.length === 2);
    await espera(80);
    const r404 = await llamar(rutas, `/api/v2/imagenes/${clave}/t_ubic9999/1:mostrar`);
    check('una que no está: 404 «ya no está en el disco», sin lanzar', r404.codigo === 404 && /ya no está en el disco/.test(r404.error) && pedidos.length === 2);
    check('referencia inválida: 400', (await llamar(rutas, '/api/v2/imagenes/No%20Vale/t_ubic0000/1:mostrar')).codigo === 400);
    check('un 404 no arma el tope', (await llamar(rutas, `/api/v2/imagenes/${clave}/${a.id}/1:mostrar`)).ok === true);
  });

  await group('POST …:mostrar: la ráfaga, los errores y las capacidades', async () => {
    const a = poner();
    let llamadas = 0;
    const lento = armar({ mostrar: async () => { llamadas++; await espera(30); return { ok: true }; } });
    const [x, y] = await Promise.all([llamar(lento.rutas, `/api/v2/imagenes/${clave}/${a.id}/1:mostrar`), llamar(lento.rutas, `/api/v2/imagenes/${clave}/${a.id}/1:mostrar`)]);
    check('dos en paralelo: uno 200 y el otro 429, y se lanza una sola vez', [x, y].filter((r) => r.ok === true).length === 1 && [x, y].filter((r) => r.codigo === 429).length === 1 && llamadas === 1);

    let veces = 0;
    const falla = armar({ mostrar: async () => { veces++; return veces === 1 ? { ok: false, code: 'ENOENT' } : { ok: true }; } });
    const f1 = await llamar(falla.rutas, `/api/v2/imagenes/${clave}/${a.id}/1:mostrar`);
    check('spawn falló: 500 no-se-pudo', f1.codigo === 500 && f1.motivo === 'no-se-pudo' && f1.ok === false);
    check('al log, solo el código', falla.log[0] === `[imagenes] No se pudo abrir la ubicación de ${clave}/${a.id}-1: ENOENT.`);
    check('un 500 no frena el clic siguiente', (await llamar(falla.rutas, `/api/v2/imagenes/${clave}/${a.id}/1:mostrar`)).ok === true);
    const tira = armar({ mostrar: async () => { throw new Error('no'); } });
    check('un mostrar que rechaza: 500 y suelta el lugar', (await llamar(tira.rutas, `/api/v2/imagenes/${clave}/${a.id}/1:mostrar`)).codigo === 500 && (await llamar(tira.rutas, `/api/v2/imagenes/${clave}/${a.id}/1:mostrar`)).codigo === 500);
    const eruta = armar({ mostrar: async () => ({ ok: false, code: 'ERUTA' }) });
    check('ERUTA: 404', (await llamar(eruta.rutas, `/api/v2/imagenes/${clave}/${a.id}/1:mostrar`)).codigo === 404);

    const real = armar({ mostrar: (ruta) => mostrarEnCarpeta(ruta, { exe: path.join(raiz, 'no existe', 'explorer.exe') }) });
    const rr = await conTope(llamar(real.rutas, `/api/v2/imagenes/${clave}/${a.id}/1:mostrar`));
    check('y suelta el lugar: el pedido siguiente no da 429', (await conTope(llamar(real.rutas, `/api/v2/imagenes/${clave}/${a.id}/1:mostrar`))).codigo === 500);
    check('con el módulo real y un exe que no existe: 500, y el log sin la ruta', !rr.colgada && rr.codigo === 500 && rr.motivo === 'no-se-pudo' && /: ENOENT\.$/.test(real.log[0]) && sinRuta(real.log, a.archivo));

    const sin = armar({ mostrar: null });
    const s = await llamar(sin.rutas, `/api/v2/imagenes/${clave}/${a.id}/1:mostrar`);
    check('sin explorador: 503 sin-explorador', s.codigo === 503 && s.motivo === 'sin-explorador');
    const nodo = rutasMutacionV2({ ...base, imagenes: { galeria }, conGaleria: false, mostrar: async () => ({ ok: true }) });
    check('en un nodo: 503 de la galería', (await llamar(nodo, `/api/v2/imagenes/${clave}/${a.id}/1:mostrar`)).codigo === 503);

    const caps = (o) => bot.capacidadesV2({ leerConfig: () => A.defectos(), ...o }).capacidades;
    check('mostrarImagen: Windows y no nodo', caps({ rol: 'solo', plataforma: 'win32' }).mostrarImagen === true && caps({ rol: 'principal', plataforma: 'win32' }).mostrarImagen === true);
    check('mostrarImagen: false en un nodo o fuera de Windows', caps({ rol: 'nodo', plataforma: 'win32' }).mostrarImagen === false && caps({ rol: 'solo', plataforma: 'linux' }).mostrarImagen === false && caps({ rol: 'solo', plataforma: 'darwin' }).mostrarImagen === false);
    check('comfyuiProceso sigue igual con la plataforma inyectada', caps({ rol: 'solo', plataforma: 'linux' }).comfyuiProceso === false && caps({ rol: 'nodo', plataforma: 'win32' }).galeria === false);
    for (const o of [{ rol: 'solo', plataforma: 'win32' }, { rol: 'nodo', plataforma: 'linux' }]) {
      check(`las capacidades valen contra el contrato (${o.rol}, ${o.plataforma})`, esquema.validar(contrato, 'capacidades', bot.capacidadesV2({ leerConfig: () => A.defectos(), ...o })).length === 0);
    }
    check('el contrato declara mostrarImagen', JSON.stringify(contrato).includes('"mostrarImagen"'));
    const sinClave = bot.capacidadesV2({ leerConfig: () => A.defectos(), rol: 'solo', plataforma: 'win32' });
    sinClave.capacidades.otraQueNoExiste = true;
    check('una capacidad que el contrato no declara no vale (additionalProperties)', esquema.validar(contrato, 'capacidades', sinClave).length > 0);
  });

  try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {}
  reportado = true;
  report();
}

main().catch((err) => { try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {} console.error(err); process.exit(1); });
