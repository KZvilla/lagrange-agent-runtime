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
const hiloLocal = require('../mcp-server/almas/hilo-local.js');
const { loadConfig } = require('../mcp-server/lib/config.js');
const { MODELO_OPENCODE_GO } = require('../mcp-server/motores/niveles.js');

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
    // El orden del recorte: primero el diario, después lo profundo, la nota al final.
    for (let k = 0; k < 40; k++) diario.anotar('alya', { dicho: `charla número ${k} ${'d'.repeat(150)}`, respuesta: 'r'.repeat(150), hilo: 'h-recorte' });
    // Los suficientes para pasar el techo, sea cual sea (3.3.0 lo subió de 7000 a 32000).
    const profundos = Array.from({ length: Math.ceil(contexto.TECHO / 220) + 5 }, (_, k) => ({ id: `a${k}`, texto: `recuerdo archivado ${k} ${'p'.repeat(200)}` }));
    const nota = { texto: 'Nota del recorte.', creado: new Date().toISOString() };
    const todo = contexto.componerContexto('alya', { conMemoria: true, profundos, traspaso: nota });
    check('con todo: el diario sale primero; lo profundo y la nota quedan', !todo.includes('## Últimas interacciones') && todo.includes('recuerdo archivado 0') && todo.includes('Nota del recorte.') && todo.length <= contexto.TECHO, todo.length);
    const sinDiario = contexto.componerContexto('alya', { conMemoria: true, profundos: [profundos[0]], traspaso: nota });
    check('con poco, entra todo: lo profundo y la nota', sinDiario.includes('recuerdo archivado 0') && sinDiario.includes('Nota del recorte.'));
    const grande = { texto: 'n'.repeat(traspaso.MAX_NOTA), creado: null };
    const muchos = Array.from({ length: Math.ceil(contexto.TECHO / 215) + 5 }, (_, k) => ({ id: `b${k}`, texto: `otro recuerdo ${k} ${'q'.repeat(200)}` }));
    const r2 = contexto.componerContexto('alya', { conMemoria: true, profundos: muchos, traspaso: grande });
    check('lo profundo se recorta antes que la nota', r2.includes('n'.repeat(traspaso.MAX_NOTA)) && r2.length <= contexto.TECHO, r2.length);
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

  await group('charlar: cancelado durante el cierre', async () => {
    await hiloCon('conv-j', 1);
    hilos.olvidarHilo('alya');
    const antes = diario.ultimas('alya', 200).filter((e) => e.tipo === 'traspaso').length;
    const g = async (args) => {
      g.n = (g.n || 0) + 1;
      return { success: false, cancelled: true, data: null, error: 'cancelado' };
    };
    const r = await turno(g);
    check('el turno termina ahí: una sola llamada, cancelado', g.n === 1 && !r.ok && r.cancelled === true, JSON.stringify({ n: g.n, ok: r.ok, cancelled: r.cancelled }));
    check('no anota un fallo en el diario', diario.ultimas('alya', 200).filter((e) => e.tipo === 'traspaso').length === antes);
    check('el hilo viejo sigue cerrado para el próximo turno', hilos.cerradoDe('alya')?.hilo === 'conv-j' && traspaso.leer('alya')?.hilo !== 'conv-j');
    const g2 = guion(['Lo de la cancelación.', 'Hola.'], 'conv-k');
    const r2 = await turno(g2);
    check('el próximo turno cierra y trae la nota', g2.llamadas.length === 2 && g2.llamadas[0].hilo === 'conv-j' && r2.hiloInfo.nota === 'Lo de la cancelación.', JSON.stringify(r2.hiloInfo));
  });

  // Otra alma, en OpenCode Go (hilo local), para el tope, el respaldo y el cambio de motor.
  await group('charlar: hilo local, respaldo y cambio de motor', async () => {
    semilla.sembrar('nika', { name: 'Nika', description: 'x', personality: 'y', language: 'es' }, {});
    const usos = [];
    const ROLES = { motores: { roles: { alma: { motor: 'opencode-go', modelo: MODELO_OPENCODE_GO, esfuerzo: 'low' } }, cuentas: {} } };
    /** Un OpenCode Go de mentira: cada llamada contesta con la siguiente respuesta del guion. */
    const crearGo = (respuestas) => {
      const cuerpos = [];
      const fn = async (spec) => {
        cuerpos.push({ messages: JSON.parse(JSON.stringify(spec.cuerpo.messages)), hilo: spec.hiloPrevisto });
        const p = respuestas[Math.min(cuerpos.length - 1, respuestas.length - 1)];
        return { success: true, cancelled: false, hilo: spec.hiloPrevisto, user: spec.user, respuesta: { model: MODELO_OPENCODE_GO, choices: [{ message: { content: p }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 } } };
      };
      fn.cuerpos = cuerpos;
      return fn;
    };
    const textoDe = (m) => (Array.isArray(m.content) ? m.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n') : String(m.content));
    const todo = (c) => c.messages.map(textoDe).join('\n');
    const turnoNika = ({ ejecutar = guion(['agy']), go = crearGo(['go']), config = ROLES, key = true, texto = 'hola' } = {}) => charla.charlar({
      clave: 'nika', texto, agyBin: 'agy', ejecutar, ejecutarOpencodeGo: go, homeDir: home, opciones: { fresco: false }, registrarUso: (u) => usos.push(u),
      contextoMotor: { config, leerKeyOpencodeGo: () => (key ? { key: 'k' } : null), modelosServidos: async () => null, cupoSinEsperar: () => null, leerKeyGo: () => null, leerKeyDeepseek: () => null, fallback: { cuotaHasta: () => 0, abrirVentana: () => {} } }
    });

    // Respaldo: un hilo de agy con 2 turnos, «hilo nuevo», y el turno va a Go sin key → cae a agy, que no cierra.
    for (const k of [0, 1]) await turnoNika({ ejecutar: guion([`agy ${k}`], 'nika-agy'), config: null });
    hilos.olvidarHilo('nika');
    let g = guion(['Hola desde agy.'], 'nika-agy-2');
    let r = await turnoNika({ ejecutar: g, key: false });
    check('un turno de respaldo (Go → agy) no cierra el hilo viejo de agy', r.ok && r.motor === 'antigravity' && r.fallback && g.llamadas.length === 1 && g.llamadas[0].hilo === null, JSON.stringify({ ok: r.ok, motor: r.motor, n: g.llamadas.length }));
    check('…y dice por qué no hay nota: respaldo', r.hiloInfo && r.hiloInfo.motivo === 'pedido' && r.hiloInfo.sinNota === 'respaldo', JSON.stringify(r.hiloInfo));

    // Cambio de motor: Go no tenía hilo; nace uno y no cierra el de agy.
    let go = crearGo(['Hola desde Go.']);
    r = await turnoNika({ go });
    check('un hilo que nace en otro motor: motivo motor, sin cierre', r.ok && r.motor === 'opencode-go' && go.cuerpos.length === 1 && r.hiloInfo && r.hiloInfo.motivo === 'motor' && !r.hiloInfo.sinNota, JSON.stringify(r.hiloInfo));
    const hiloGo = hilos.hiloDe('nika', { motor: 'opencode-go' });
    await turnoNika({ go: crearGo(['Sigo en Go.']) });
    check('el hilo de Go continúa', hilos.hiloDe('nika', { motor: 'opencode-go' }) === hiloGo && hiloLocal.leerHilo('nika', hiloGo).mensajes.length === 4);

    // El tope: el hilo local pasa `TOPE_HILO_TOKENS`.
    const rutaGo = hiloLocal.rutaHilo('nika', hiloGo);
    const lineas = fs.readFileSync(rutaGo, 'utf8').split(/\r?\n/).filter((l) => l.trim());
    lineas[0] = JSON.stringify({ ...JSON.parse(lineas[0]), prompt_tokens: hiloLocal.TOPE_HILO_TOKENS + 1 });
    fs.writeFileSync(rutaGo, `${lineas.join('\n')}\n`);
    usos.length = 0;
    go = crearGo(['Nos llenamos hablando del faro.', 'Hola, hilo nuevo.']);
    r = await turnoNika({ go });
    check('pasado el tope: dos llamadas, el cierre sobre el hilo lleno', go.cuerpos.length === 2 && go.cuerpos[0].hilo === hiloGo && todo(go.cuerpos[0]).includes('el hilo se llenó') && todo(go.cuerpos[0]).includes('Sigo en Go.'), JSON.stringify(go.cuerpos.map((c) => c.hilo)));
    check('el cierre no se guarda en el hilo lleno', hiloLocal.leerHilo('nika', hiloGo).mensajes.length === 4);
    const hiloNuevo = hilos.hiloDe('nika', { motor: 'opencode-go' });
    check('el turno nace en un hilo local nuevo, con la nota', hiloNuevo && hiloNuevo !== hiloGo && go.cuerpos[1].hilo === hiloNuevo && todo(go.cuerpos[1]).includes(SECCION) && todo(go.cuerpos[1]).includes('Nos llenamos hablando del faro.'));
    check('hiloInfo: tope, con la nota', r.hiloInfo && r.hiloInfo.motivo === 'tope' && r.hiloInfo.nota === 'Nos llenamos hablando del faro.', JSON.stringify(r.hiloInfo));
    check('el uso del cierre: rol traspaso:nika, en Go, sobre el hilo viejo', usos.some((u) => u.rol === 'traspaso:nika' && u.motor === 'opencode-go' && u.conversationId === hiloGo && !u.error), JSON.stringify(usos.map((u) => [u.rol, u.motor])));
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
    check('el pie marca el tope', pie({ hiloInfo: { nuevo: true, motivo: 'tope' } }).includes('🧵 hilo nuevo (el anterior se llenó)'));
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

  await group('ajustes: almas_traspaso solo global y en la v2', async () => {
    const casa = fs.mkdtempSync(path.join(os.tmpdir(), 'feat228-casa-'));
    const proyecto = path.join(casa, 'proyecto');
    fs.mkdirSync(path.join(casa, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(proyecto, '.claude'), { recursive: true });
    const previo = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    process.env.HOME = casa;
    process.env.USERPROFILE = casa;
    try {
      check('por defecto, prendida', loadConfig(proyecto).almasTraspaso === true);
      fs.writeFileSync(path.join(proyecto, '.claude', 'antigravity.json'), JSON.stringify({ almas_traspaso: false }));
      const c1 = loadConfig(proyecto);
      check('la del proyecto se ignora y avisa', c1.almasTraspaso === true && c1.avisos.some((a) => a.includes('almas_traspaso solo se lee de la configuración global')));
      fs.writeFileSync(path.join(casa, '.claude', 'antigravity.json'), JSON.stringify({ almas_traspaso: false }));
      check('la global la apaga', loadConfig(proyecto).almasTraspaso === false);
      fs.writeFileSync(path.join(casa, '.claude', 'antigravity.json'), JSON.stringify({ almas_traspaso: 'no' }));
      const c2 = loadConfig(proyecto);
      check('un valor no booleano se ignora y avisa', c2.almasTraspaso === true && c2.avisos.some((a) => a.includes('almas_traspaso = "no" se ignora')));
    } finally {
      for (const [k, v] of Object.entries(previo)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      fs.rmSync(casa, { recursive: true, force: true });
    }
    const v2 = await import(pathToFileURL(path.join(__dirname, '..', 'telegram-bridge', 'web', 'v2', 'ajustes.js')).href);
    check('la v2 la proyecta: false, y null si no vino', v2.ajustesV2({ general: { almas_traspaso: false } }).general.almas_traspaso === false && v2.ajustesV2({ general: {} }).general.almas_traspaso === null);
  });

  // Las carpetas temporales no quedan en TEMP.
  for (const d of [raiz, home]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
  report();
}

main().catch((err) => { try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {} console.error(err); process.exit(1); });
