/**
 * FEAT-228 S1 — El fin de un hilo: el cierre con la nota de traspaso, dentro del primer turno del hilo nuevo, y lo que
 * llega a la tarea, al turno v2 y al pie de Telegram.
 *
 * Sin red, sin agy y sin ComfyUI: todo se inyecta. agy es el motor (sin hilo local): el cierre retoma el hilo viejo con
 * `--conversation`.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { pathToFileURL } = require('node:url');

cp.execFile = function (_bin, _args, _opts, cb) {
  const responder = typeof _opts === 'function' ? _opts : cb;
  setImmediate(() => responder(null, 'lagrange-alma\n', ''));
  return { on() {} };
};

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat228-'));
process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(raiz, 'datos');
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '1234567890:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
for (const d of ['datos', 'almas']) fs.mkdirSync(path.join(raiz, d), { recursive: true });

const { check, group, report } = require('./lib/assert');
const hilos = require('../mcp-server/almas/hilos.js');
const semilla = require('../mcp-server/almas/semilla.js');
const charla = require('../mcp-server/almas/charla.js');
const traspaso = require('../mcp-server/almas/traspaso.js');
const contexto = require('../mcp-server/almas/contexto.js');
const contaminados = require('../mcp-server/almas/contaminados.js');
const diario = require('../mcp-server/almas/diario.js');
const ajustesGeneral = require('../mcp-server/lib/ajustes-general.js');

const CIERRE = 'Este hilo se cierra:';
const SECCION = '## Dónde quedó el hilo anterior (nota tuya';

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'feat228-home-'));
  semilla.sembrar('alya', { name: 'Alya', description: 'x', personality: 'y', language: 'es' }, {});

  /** agy falso: cada llamada contesta con la siguiente respuesta del guion; anota el prompt y el hilo que retomó. */
  const guion = (respuestas, conv = 'conv-n') => {
    const llamadas = [];
    let i = 0;
    const fn = async (args) => {
      const c = args.indexOf('--conversation');
      llamadas.push({ prompt: args[args.indexOf('-p') + 1], hilo: c >= 0 ? args[c + 1] : null });
      const r = respuestas[Math.min(i++, respuestas.length - 1)];
      if (r === null) return { success: false, cancelled: false, data: null, error: 'se cayó' };
      return { success: true, cancelled: false, data: { response: r, conversation_id: c >= 0 ? args[c + 1] : conv, usage: { total_tokens: 1 } }, error: null };
    };
    fn.llamadas = llamadas;
    return fn;
  };
  const turno = (ejecutar, opciones = {}, texto = 'hola') => charla.charlar({ clave: 'alya', texto, agyBin: 'agy', ejecutar, homeDir: home, opciones: { fresco: false, ...opciones }, contextoMotor: { leerKeyDeepseek: () => null, leerKeyGo: () => null } });
  /** Un hilo con `n` turnos de conversación, ya registrado y vigente. */
  const hiloCon = async (conv, n) => { for (let k = 0; k < n; k++) await turno(guion([`respuesta ${k}`], conv), {}, `mensaje ${k}`); };
  const borrarNota = () => { try { fs.rmSync(traspaso.ruta('alya'), { force: true }); } catch {} };

  await group('hilos: olvidar guarda lo cerrado y no se revive', () => {
    hilos.registrarTurno('alya', { conversationId: 'h-1' });
    const antes = new Date(Date.now() - 1000).toISOString();
    check('olvidar devuelve true', hilos.olvidarHilo('alya') === true);
    check('cerradoDe da el hilo olvidado', hilos.cerradoDe('alya')?.hilo === 'h-1');
    hilos.registrarTurno('alya', { conversationId: 'h-1', desde: antes });
    check('un turno que empezó antes de olvidar no revive el hilo', hilos.hiloDe('alya') === null && hilos.cerradoDe('alya')?.hilo === 'h-1');
    hilos.registrarTurno('alya', { conversationId: 'h-2', desde: new Date(Date.now() + 1000).toISOString() });
    check('un turno posterior registra el nuevo y borra lo cerrado', hilos.hiloDe('alya') === 'h-2' && hilos.cerradoDe('alya') === null);
    hilos.olvidarHilo('alya');
  });

  await group('traspaso: la nota, su corte y su vigencia', () => {
    check('«nada» no deja nota', traspaso.notaDeRespuesta('nada') === null && traspaso.notaDeRespuesta('  Nada.  ') === null);
    check('un bloque <alma> se quita y no queda en la nota', traspaso.notaDeRespuesta('Quedó el faro.\n<alma>\nrecordar: x\n</alma>') === 'Quedó el faro.');
    const larga = `${'Una oración. '.repeat(130)}cola sin fin`;
    const cortada = traspaso.cortarNota(larga);
    check('pasado el tope, corta en un fin de oración', cortada.length <= traspaso.MAX_NOTA && cortada.endsWith('.'), cortada.length);
    check('sin pasar el tope, queda entera', traspaso.cortarNota('corta') === 'corta');
    check('el mensaje dice el motivo y pide hasta 1200', traspaso.mensajeDeCierre('ventana').includes('pasaron 6 horas sin charla') && traspaso.mensajeDeCierre('tope').includes('1200 caracteres'));
    fs.writeFileSync(traspaso.ruta('alya'), JSON.stringify({ hilo: 'v', motivo: 'pedido', creado: new Date(Date.now() - 8 * 24 * 3600e3).toISOString(), texto: 'vieja' }));
    check('una nota de más de 7 días no vale', traspaso.vigente('alya') === null);
    fs.writeFileSync(traspaso.ruta('alya'), JSON.stringify({ hilo: 'v', motivo: 'pedido', creado: new Date().toISOString(), texto: 'nueva' }));
    check('marcarUsada solo con el hilo de la nota', traspaso.marcarUsada('alya', 'otro', 'n') === false && traspaso.marcarUsada('alya', 'v', 'n') === true && traspaso.vigente('alya') === null);
    borrarNota();
  });

  await group('contexto: la nota va antes del diario y se recorta al final', () => {
    const con = contexto.componerContexto('alya', { conMemoria: true, traspaso: { texto: 'Quedamos en el faro.', creado: new Date().toISOString() } });
    check('la sección entra con la nota', con.includes(SECCION) && con.includes('Quedamos en el faro.'));
    check('el encuadre va después de la nota', con.indexOf(SECCION) < con.indexOf(contexto.ENCUADRE));
    const sin = contexto.componerContexto('alya', { conMemoria: true });
    check('sin nota, no hay sección', !sin.includes(SECCION));
    const enorme = contexto.componerContexto('alya', { conMemoria: true, traspaso: { texto: 'x'.repeat(contexto.TECHO + 10), creado: null } });
    check('si no entra en el techo, la nota sale', !enorme.includes(SECCION) && enorme.length <= contexto.TECHO, enorme.length);
  });

  await group('charlar: el cierre pedido, con nota', async () => {
    await hiloCon('conv-a', 2);
    hilos.olvidarHilo('alya');
    const g = guion(['Quedamos en el faro: falta ver la #108.', 'Hola de nuevo.'], 'conv-b');
    const r = await turno(g, {}, '¿en qué quedamos?');
    check('dos llamadas: el cierre y el turno', g.llamadas.length === 2, g.llamadas.length);
    check('el cierre retoma el hilo viejo con el mensaje de cierre', g.llamadas[0].hilo === 'conv-a' && g.llamadas[0].prompt.includes(`${CIERRE} lo pidió el usuario`));
    check('el cierre no lleva consigna del bloque ni herramientas', !g.llamadas[0].prompt.includes('<alma>') && !/buscar-web|leer-link/.test(g.llamadas[0].prompt));
    check('el turno nace sin hilo y trae la nota', g.llamadas[1].hilo === null && g.llamadas[1].prompt.includes(SECCION) && g.llamadas[1].prompt.includes('falta ver la #108'));
    check('hiloInfo: nuevo, pedido, con la nota', r.ok && r.hiloInfo && r.hiloInfo.nuevo && r.hiloInfo.motivo === 'pedido' && r.hiloInfo.nota === 'Quedamos en el faro: falta ver la #108.', JSON.stringify(r.hiloInfo));
    const t = traspaso.leer('alya');
    check('la nota queda usada con el hilo nuevo', t && t.hilo === 'conv-a' && t.usadaEn === 'conv-b');
    check('el diario anota el traspaso, que no es conversación', diario.ultimas('alya', 50).some((e) => e.tipo === 'traspaso' && e.hilo === 'conv-a' && e.largo > 0));
    const g2 = guion(['sigo'], 'conv-b');
    const r2 = await turno(g2, {}, 'dale');
    check('el turno siguiente continúa: una llamada, sin hiloInfo', g2.llamadas.length === 1 && g2.llamadas[0].hilo === 'conv-b' && r2.hiloInfo === null);
  });

  await group('charlar: cuando no hay cierre', async () => {
    // «nada»
    hilos.olvidarHilo('alya');
    let g = guion(['nada', 'Hola.'], 'conv-c');
    let r = await turno(g);
    check('«nada»: sin sección y sinNota nada', g.llamadas.length === 2 && !g.llamadas[1].prompt.includes(SECCION) && r.hiloInfo.sinNota === 'nada', JSON.stringify(r.hiloInfo));
    // corto: conv-c tiene un solo turno de conversación
    hilos.olvidarHilo('alya');
    g = guion(['Hola.'], 'conv-d');
    r = await turno(g);
    check('un hilo de 1 turno: sin cierre (corto)', g.llamadas.length === 1 && r.hiloInfo.sinNota === 'corto', JSON.stringify(r.hiloInfo));
    // contaminado
    await hiloCon('conv-d', 2);
    contaminados.marcar('alya', 'conv-d', { motivo: 'web', tokens: [], fuentes: [] });
    hilos.olvidarHilo('alya');
    g = guion(['Hola.'], 'conv-e');
    r = await turno(g);
    check('un hilo contaminado: sin cierre', g.llamadas.length === 1 && r.hiloInfo.sinNota === 'contaminado', JSON.stringify(r.hiloInfo));
    // apagado
    await hiloCon('conv-e', 2);
    hilos.olvidarHilo('alya');
    g = guion(['Hola.'], 'conv-f');
    r = await turno(g, { traspaso: false });
    check('con la opción apagada: sin cierre', g.llamadas.length === 1 && r.hiloInfo.sinNota === 'apagado' && r.hiloInfo.motivo === 'pedido', JSON.stringify(r.hiloInfo));
    // lo programado y lo fresco
    await hiloCon('conv-f', 2);
    hilos.olvidarHilo('alya');
    g = guion(['Hecho.'], 'conv-g');
    r = await turno(g, { aislado: true, fresco: true });
    check('un turno programado no cierra ni recibe nota', g.llamadas.length === 1 && r.hiloInfo === null && hilos.cerradoDe('alya')?.hilo === 'conv-f');
  });

  await group('charlar: la ventana y el fallo', async () => {
    // conv-f sigue cerrado por el pedido: lo cierra el próximo turno de usuario, pero el cierre se cae.
    let g = guion([null, 'Hola.'], 'conv-h');
    let r = await turno(g);
    check('si el cierre falla, el turno sigue sin nota', g.llamadas.length === 2 && r.ok && r.hiloInfo.sinNota === 'fallo', JSON.stringify(r.hiloInfo));
    // La ventana: conv-h con 2 turnos y su último turno hace 7 h.
    await hiloCon('conv-h', 1);
    const ruta = hilos.rutaEstado();
    const estado = JSON.parse(fs.readFileSync(ruta, 'utf8'));
    estado.almas.alya.ultimo_turno = new Date(Date.now() - 7 * 3600e3).toISOString();
    fs.writeFileSync(ruta, JSON.stringify(estado));
    g = guion(['Veníamos con la ventana.', 'Hola.'], 'conv-i');
    r = await turno(g);
    check('pasadas 6 h: cierra el hilo viejo por la ventana', g.llamadas.length === 2 && g.llamadas[0].hilo === 'conv-h' && g.llamadas[0].prompt.includes('pasaron 6 horas sin charla') && r.hiloInfo.motivo === 'ventana' && r.hiloInfo.nota === 'Veníamos con la ventana.', JSON.stringify(r.hiloInfo));
  });

  await group('charlar: una nota sin usar entra después, sin otro cierre', async () => {
    await hiloCon('conv-i', 2);
    hilos.olvidarHilo('alya');
    // El cierre sale, y el turno se cae antes de tener hilo: la nota queda sin usar.
    let g = guion(['Nota pendiente.', null], 'conv-j');
    let r = await turno(g);
    check('el turno falló', !r.ok && traspaso.vigente('alya')?.texto === 'Nota pendiente.');
    g = guion(['Hola.'], 'conv-j');
    r = await turno(g);
    check('el reintento no vuelve a cerrar y trae la nota', g.llamadas.length === 1 && g.llamadas[0].prompt.includes('Nota pendiente.') && r.hiloInfo.nota === 'Nota pendiente.', JSON.stringify(r.hiloInfo));
    check('y queda usada', traspaso.leer('alya').usadaEn === 'conv-j');
  });

  await group('la tarea, el turno v2, el contrato y el pie', async () => {
    const tareas = await import(pathToFileURL(path.join(__dirname, '..', 'telegram-bridge', 'tareas.js')).href);
    check('normalizarHilo: con nota', JSON.stringify(tareas.normalizarHilo({ nuevo: true, motivo: 'pedido', nota: 'x', sinNota: 'nada' })) === '{"nuevo":true,"motivo":"pedido","nota":"x"}');
    check('normalizarHilo: un motivo raro no pasa', tareas.normalizarHilo({ nuevo: true, motivo: 'otro' }) === null && tareas.normalizarHilo({ nuevo: false, motivo: 'pedido' }) === null);
    const p = await import(pathToFileURL(path.join(__dirname, '..', 'telegram-bridge', 'web', 'v2', 'productores.js')).href);
    const esq = await import(pathToFileURL(path.join(__dirname, '..', 'telegram-bridge', 'web', 'v2', 'esquema.js')).href);
    const contrato = esq.cargarContrato();
    const base = { id: 't_1', estado: 'ok', origen: 'terminal', sujeto: { tipo: 'alma', clave: 'alya' }, pedido: 'hola', creada: new Date().toISOString() };
    const t1 = p.turnoDe({ ...base, hilo: { nuevo: true, motivo: 'ventana', nota: 'n'.repeat(1600) } }, { recorte: false });
    check('el turno v2 lleva hilo, recortado', t1.hilo && t1.hilo.nota.length === 1500 && t1.hilo.motivo === 'ventana');
    check('y valida contra el contrato', esq.validar(contrato, 'turno', t1).length === 0, esq.validar(contrato, 'turno', t1).join('; '));
    const t2 = p.turnoDe({ ...base, hilo: { nuevo: true, motivo: 'pedido', sinNota: 'contaminado' } }, { recorte: false });
    check('sin nota, con la razón, también valida', t2.hilo.sinNota === 'contaminado' && esq.validar(contrato, 'turno', t2).length === 0);
    check('sin hilo, no hay campo', !('hilo' in p.turnoDe(base, { recorte: false })));
    const bot = await import(pathToFileURL(path.join(__dirname, '..', 'telegram-bridge', 'bot.js')).href);
    const pie = (t) => bot.pieDeMemoria({ aplicadas: [], rechazadas: [], ...t });
    check('el pie marca la ventana', pie({ hiloInfo: { nuevo: true, motivo: 'ventana', nota: 'secreta' } }).includes('🧵 hilo nuevo (6 h sin charla)'));
    check('la nota no sale por Telegram', !pie({ hiloInfo: { nuevo: true, motivo: 'ventana', nota: 'secreta' } }).includes('secreta'));
    check('el pedido no repite el aviso', !pie({ hiloInfo: { nuevo: true, motivo: 'pedido' } }).includes('🧵'));
  });

  await group('ajustes: almas_traspaso en general', () => {
    check('apagarla guarda false', ajustesGeneral.aplicarGeneral({}, { almas_traspaso: false }).almas_traspaso === false);
    check('prenderla borra la clave', !('almas_traspaso' in ajustesGeneral.aplicarGeneral({ almas_traspaso: false }, { almas_traspaso: true })));
    let error = null;
    try { ajustesGeneral.aplicarGeneral({}, { almas_traspaso: 'sí' }); } catch (e) { error = e; }
    check('un valor no booleano se rechaza', Boolean(error));
    check('leerGeneral la muestra', ajustesGeneral.leerGeneral({ almas_traspaso: false }).general.almas_traspaso === false && ajustesGeneral.leerGeneral({}).general.almas_traspaso === null);
  });

  // Las carpetas temporales no quedan en TEMP.
  for (const d of [raiz, home]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
  report();
}

main().catch((err) => { try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {} console.error(err); process.exit(1); });
