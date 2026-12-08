/**
 * FEAT-237 S2 — El cierre del hilo fuera del camino crítico (plan `feat-237-memoria-almas.md` en Desktop, §6):
 *   D6 el cierre consolida (la memoria con sus ids, el bloque con su tope propio, `olvidar` como `archivar`),
 *   D6a el pendiente en `estado.json` y lo que llega en el turno que sigue al cierre, D10 el hilo local enorme.
 * La cola del bot (`cierre-alma`) se prueba en `telegram-bridge/test/cierre-alma.test.js`; los motivos, el fallo y el
 * respaldo, en `feat-228-traspaso.test.js`. Sin red: los motores se inyectan.
 */
const fs = require('node:fs');
const cp = require('node:child_process');

cp.execFile = function (_bin, _args, _opts, cb) {
  const responder = typeof _opts === 'function' ? _opts : cb;
  setImmediate(() => responder(null, 'lagrange-alma\n', ''));
  return { on() {} };
};

const { temporalQueSeBorra } = require('./lib/temporales');
const base = temporalQueSeBorra('feat-237-s2-almas-');
const home = temporalQueSeBorra('feat-237-s2-home-');
process.env.LAGRANGE_ALMAS_DIR = base;
process.env.LAGRANGE_BUSCADOR = 'lexico';
delete process.env.LAGRANGE_MEMORY_URL;

const { check, group, report } = require('./lib/assert');
const recuerdos = require('../mcp-server/almas/recuerdos.js');
const rutas = require('../mcp-server/almas/rutas.js');
const bloque = require('../mcp-server/almas/bloque.js');
const charla = require('../mcp-server/almas/charla.js');
const cierre = require('../mcp-server/almas/cierre.js');
const traspaso = require('../mcp-server/almas/traspaso.js');
const semilla = require('../mcp-server/almas/semilla.js');
const archivo = require('../mcp-server/almas/archivo.js');
const diario = require('../mcp-server/almas/diario.js');
const hilos = require('../mcp-server/almas/hilos.js');
const hiloLocal = require('../mcp-server/almas/hilo-local.js');
const deepseek = require('../mcp-server/motores/deepseek.js');
const contaminados = require('../mcp-server/almas/contaminados.js');
const memoriaDelHilo = require('../mcp-server/almas/memoria-del-hilo.js');
const { MODELO_OPENCODE_GO } = require('../mcp-server/motores/niveles.js');

const memoria = (clave = 'alya') => recuerdos.entradas(recuerdos.leer(rutas.rutasDe(clave).memoria, 'm'));
const agregar = (texto, clave = 'alya') => recuerdos.aplicar(rutas.rutasDe(clave).memoria, 'm', [{ tipo: 'agregar', texto }], recuerdos.TOPE_MEMORIA).aplicadas[0];
const pendiente = (clave, nuevo, viejo, { motor = 'antigravity', modelo = null, motivo = 'pedido' } = {}) => hilos.registrarTurno(clave, {
  conversationId: nuevo, motor, cierrePendiente: { hilo: viejo, motivo, claveHilo: motor, creado: new Date().toISOString(), modelo, esfuerzo: null }
});

/** agy falso: cada llamada contesta con el paso siguiente; anota el prompt y el hilo que retomó. */
function guion(pasos, conv = 'conv-s2') {
  const llamadas = [];
  const fn = async (args) => {
    const c = args.indexOf('--conversation');
    llamadas.push({ prompt: args[args.indexOf('-p') + 1], hilo: c >= 0 ? args[c + 1] : null });
    const paso = pasos[Math.min(llamadas.length - 1, pasos.length - 1)];
    return { success: true, cancelled: false, data: { response: paso, conversation_id: c >= 0 ? args[c + 1] : conv, usage: { total_tokens: 1 } }, error: null };
  };
  fn.llamadas = llamadas;
  return fn;
}

/** Un OpenCode Go de mentira, que guarda los mensajes que le llegan. */
function crearGo(respuesta) {
  const cuerpos = [];
  const fn = async (spec) => {
    cuerpos.push({ messages: JSON.parse(JSON.stringify(spec.cuerpo.messages)), hilo: spec.hiloPrevisto });
    return { success: true, cancelled: false, hilo: spec.hiloPrevisto, user: spec.user, respuesta: { model: MODELO_OPENCODE_GO, choices: [{ message: { content: respuesta }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 } } };
  };
  fn.cuerpos = cuerpos;
  return fn;
}
const textoDe = (m) => (Array.isArray(m.content) ? m.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n') : String(m.content));

const contextoGo = { leerKeyOpencodeGo: () => ({ key: 'k' }), modelosServidos: async () => null, cupoSinEsperar: () => null, leerKeyGo: () => null, leerKeyDeepseek: () => null };
const correrAgy = (clave, hilo, ejecutar, extra = {}) => cierre.correr({ clave, motor: 'antigravity', hilo, agyBin: 'agy', ejecutar, homeDir: home, contextoMotor: { leerKeyDeepseek: () => null, leerKeyGo: () => null }, ...extra });

async function main() {
  semilla.sembrar('alya', { name: 'Alya', description: 'x', personality: 'y', language: 'es' }, {});
  semilla.sembrar('nora', { name: 'Nora', description: 'x', personality: 'y', language: 'es' }, {});

  await group('D6a: el pendiente en estado.json', () => {
    pendiente('alya', 'h-nuevo', 'h-viejo');
    const p = hilos.cierrePendienteDe('alya');
    check('registrarTurno guarda el pendiente con 0 intentos', p && p.hilo === 'h-viejo' && p.motivo === 'pedido' && p.intentos === 0, JSON.stringify(p));
    const enDisco = JSON.parse(fs.readFileSync(hilos.rutaEstado(), 'utf8'));
    check('queda en disco: sobrevive a un reinicio', enDisco.almas.alya.cierre_pendiente.antigravity.hilo === 'h-viejo');
    hilos.olvidarHilo('alya');
    check('«hilo nuevo» no lo borra', hilos.cierrePendienteDe('alya')?.hilo === 'h-viejo');
    check('terminar con otro hilo no lo toca', hilos.terminarCierre('alya', { hilo: 'otro' }) === null && hilos.cierrePendienteDe('alya')?.hilo === 'h-viejo');
    check('sin borrar, suma un intento', hilos.terminarCierre('alya', { hilo: 'h-viejo', borrar: false }) === 1 && hilos.cierrePendienteDe('alya').intentos === 1);
    pendiente('nora', 'n-nuevo', 'n-viejo');
    const todos = hilos.cierresPendientes();
    check('cierresPendientes los lista de todas las almas', todos.length === 2 && todos.some((x) => x.clave === 'nora' && x.hilo === 'n-viejo' && x.motor === 'antigravity'));
    check('terminar lo borra', hilos.terminarCierre('alya', { hilo: 'h-viejo' }) === 2 && hilos.cierrePendienteDe('alya') === null);
    check('sin pendientes no queda la clave', !('cierre_pendiente' in JSON.parse(fs.readFileSync(hilos.rutaEstado(), 'utf8')).almas.alya));
    hilos.terminarCierre('nora', { hilo: 'n-viejo' });
  });

  await group('D6: la consigna del cierre', () => {
    const enCierre = bloque.instruccionDeCierre({ conTema: true, maxOperaciones: cierre.MAX_OPERACIONES_CIERRE, enCierre: true });
    check('dice su tope', enCierre.includes(`máximo ${cierre.MAX_OPERACIONES_CIERRE}`));
    check('dice que olvidar se aplica como archivar', enCierre.includes('`olvidar` se aplica como `archivar`') && !enCierre.includes('la borra de verdad'));
    const charlaComun = bloque.instruccionDeCierre({ conTema: true });
    check('la del turno sigue igual', charlaComun.includes(`máximo ${bloque.MAX_OPERACIONES}`) && charlaComun.includes('la borra de verdad'));
    const ops = bloque.extraerBloque(`<alma>\n${Array.from({ length: 8 }, (_, i) => `recordar: cosa ${i}`).join('\n')}\n</alma>`, { conTema: true, maxOperaciones: cierre.MAX_OPERACIONES_CIERRE }).operaciones;
    check('el bloque del cierre toma hasta su tope', ops.length === cierre.MAX_OPERACIONES_CIERRE, ops.length);
    const { aplicar, rechazadas } = cierre.sinBorrar([{ tipo: 'olvidar', prefijo: 'm', id: 'm2' }, { tipo: 'olvidar', prefijo: 'm', id: 'tmabc' }, { tipo: 'agregar', prefijo: 'm', texto: 'x' }]);
    check('sinBorrar: olvidar mN pasa a archivar', aplicar.some((o) => o.tipo === 'archivar' && o.id === 'm2') && !aplicar.some((o) => o.tipo === 'olvidar'));
    check('sinBorrar: un olvidar de lo archivado se rechaza', rechazadas.length === 1 && rechazadas[0].op.id === 'tmabc' && rechazadas[0].motivo === 'en el cierre no se borra');
  });

  await group('D6: el cierre consolida, y los cambios y la nota llegan al turno que sigue', async () => {
    const m1 = agregar('El usuario vive en Rosario.');
    agregar('Le gusta el mate amargo.');
    const m3 = agregar('Le gusta el mate, amargo y sin azúcar.');
    // El turno 1 del hilo nuevo ya vio la memoria así.
    pendiente('alya', 'c-nuevo', 'c-viejo', { motivo: 'ventana' });
    memoriaDelHilo.anotar('alya', { motor: 'antigravity', hilo: 'c-nuevo', vista: memoriaDelHilo.leer('alya').vista, rechazadas: [] });
    const respuesta = [
      '<alma>',
      'recordar: El usuario armó un faro de LEGO con luz.',
      `reemplazar ${m1.id}: El usuario vive en Córdoba desde noviembre.`,
      `olvidar ${m3.id}`,
      'olvidar tmabc123',
      '</alma>',
      'Nos quedamos en el faro: falta la batería.'
    ].join('\n');
    const g = guion([respuesta]);
    const r = await correrAgy('alya', 'c-viejo', g);
    const prompt = g.llamadas[0].prompt;
    check('retoma el hilo viejo', g.llamadas.length === 1 && g.llamadas[0].hilo === 'c-viejo');
    check('el prompt lleva la memoria con sus ids y lo del usuario', prompt.includes(`[${m1.id}]`) && prompt.includes('El usuario vive en Rosario.') && prompt.includes('Lo que sabés del usuario'));
    check('y el motivo, la consigna del cierre y la nota', prompt.includes('pasaron 6 horas sin charla') && prompt.includes('se aplica como `archivar`') && prompt.includes('dejate una nota'));
    check('deja la nota', r.estado === 'nota' && traspaso.leer('alya')?.texto === 'Nos quedamos en el faro: falta la batería.' && traspaso.leer('alya').hilo === 'c-viejo', JSON.stringify(r));
    const ahora = memoria();
    check('guarda lo nuevo y corrige', ahora.some((e) => e.texto.includes('faro de LEGO')) && ahora.find((e) => e.id === m1.id)?.texto.includes('Córdoba'));
    check('olvidar en el cierre archiva: sale de la memoria y queda en el archivo', !ahora.some((e) => e.id === m3.id) && archivo.leer('alya').some((e) => e.id === m3.id));
    check('el olvido de algo archivado se rechaza', r.rechazadas.some((x) => x.op.id === 'tmabc123' && x.motivo === 'en el cierre no se borra'));
    const d = diario.ultimas('alya', 50);
    check('el diario anota los cambios del cierre', d.some((e) => e.superficie === 'cierre' && e.tipo === 'memoria:agregar' && e.hilo === 'c-viejo') && d.some((e) => e.superficie === 'cierre' && e.tipo === 'memoria:archivar' && e.id === m3.id));
    check('D8: el rechazo con su origen, sin texto', d.some((e) => e.tipo === 'rechazo' && e.origen === 'cierre' && e.op === 'olvidar' && e.id === 'tmabc123' && !e.resumen));
    check('y el traspaso con cuántas operaciones', d.some((e) => e.tipo === 'traspaso' && e.hilo === 'c-viejo' && e.operaciones === 3 && e.largo > 0));
    check('el pendiente se borra', hilos.cierrePendienteDe('alya') === null);

    const t2 = guion(['Sí, la batería.'], 'c-nuevo');
    const r2 = await charla.charlar({ clave: 'alya', texto: 'sigamos', agyBin: 'agy', ejecutar: t2, homeDir: home, opciones: { fresco: false }, contextoMotor: { leerKeyDeepseek: () => null, leerKeyGo: () => null } });
    const p2 = t2.llamadas[0].prompt;
    check('el turno sigue en el hilo nuevo', r2.ok && t2.llamadas[0].hilo === 'c-nuevo' && r2.hiloInfo === null);
    check('le llegan los cambios del cierre', p2.includes('faro de LEGO') && p2.includes('Córdoba') && p2.includes(`Ya no están (no los archives, olvides ni reemplaces): ${m3.id}`));
    check('y la nota, antes que los cambios', p2.includes('Dónde quedó el hilo anterior (nota tuya') && p2.includes('falta la batería') && p2.indexOf('falta la batería') < p2.indexOf('faro de LEGO'));
    check('la nota queda usada con este hilo', traspaso.leer('alya').usadaEn === 'c-nuevo');
    // R1 L6 — En un hilo que sigue contaminado, la nota del cierre no entra ni queda usada.
    traspaso.guardar('alya', { hilo: 'k-viejo', motivo: 'pedido', creado: new Date().toISOString(), texto: 'Nota que no debe entrar.' });
    contaminados.marcar('alya', 'c-nuevo', { motivo: 'web', tokens: [], fuentes: [] });
    const t3 = guion(['Bueno.'], 'c-nuevo');
    await charla.charlar({ clave: 'alya', texto: 'otra', agyBin: 'agy', ejecutar: t3, homeDir: home, opciones: { fresco: false }, contextoMotor: { leerKeyDeepseek: () => null, leerKeyGo: () => null } });
    check('en un hilo contaminado la nota del cierre no entra', t3.llamadas.length >= 1 && t3.llamadas[0].hilo === 'c-nuevo' && !t3.llamadas[0].prompt.includes('Nota que no debe entrar.') && !traspaso.leer('alya').usadaEn, JSON.stringify(t3.llamadas.map((l) => l.hilo)));
  });

  await group('D6a: lo que no se cierra o no se toca', async () => {
    // Contaminado después de crear el pendiente.
    pendiente('alya', 'x-nuevo', 'x-viejo');
    contaminados.marcar('alya', 'x-viejo', { motivo: 'web', tokens: [], fuentes: [] });
    const g = guion(['no']);
    const r = await correrAgy('alya', 'x-viejo', g);
    // FEAT-237 D7 (S3) — Cierra igual, pero lo que deja va a la cuarentena: ni la nota ni la memoria se tocan.
    check('un hilo contaminado cierra hacia la cuarentena: una llamada, el pendiente se borra, la nota no se guarda', r.estado === 'cuarentena' && g.llamadas.length === 1 && hilos.cierrePendienteDe('alya') === null && traspaso.leer('alya')?.hilo !== 'x-viejo' && r.retenido && r.retenido.nota === true, JSON.stringify(r));
    // El motor del hilo viejo, aunque el rol ya sea otro.
    pendiente('alya', 'y-nuevo', 'y-viejo');
    const go = crearGo('no debería');
    const agy = guion(['nada']);
    const r2 = await cierre.correr({ clave: 'alya', motor: 'antigravity', hilo: 'y-viejo', agyBin: 'agy', ejecutar: agy, ejecutarOpencodeGo: go, homeDir: home, contextoMotor: { ...contextoGo, config: { motores: { roles: { alma: { motor: 'opencode-go', modelo: MODELO_OPENCODE_GO } } } } } });
    check('el cierre no cambia de motor', r2.estado === 'nada' && agy.llamadas.length === 1 && go.cuerpos.length === 0, JSON.stringify(r2));
    // Un motor que no existe: no se reintenta.
    hilos.registrarTurno('alya', { conversationId: 'z-nuevo', motor: 'raro', cierrePendiente: { hilo: 'z-viejo', motivo: 'pedido', claveHilo: 'raro', creado: new Date().toISOString() } });
    const r3 = await cierre.correr({ clave: 'alya', motor: 'raro', hilo: 'z-viejo', agyBin: 'agy', ejecutar: guion(['no']), homeDir: home });
    check('un motor desconocido falla sin reintento', r3.estado === 'fallo' && hilos.cierrePendienteDe('alya', { motor: 'raro' }) === null);
    // Un fallo no toca la memoria.
    pendiente('alya', 'w-nuevo', 'w-viejo');
    const antes = JSON.stringify(memoria());
    const caida = async () => ({ success: false, cancelled: false, data: null, error: 'se cayó' });
    const r4 = await correrAgy('alya', 'w-viejo', caida);
    check('un cierre fallido no toca la memoria', r4.estado === 'reintento' && JSON.stringify(memoria()) === antes);
    hilos.terminarCierre('alya', { hilo: 'w-viejo' });
    // R1 L2 — Un turno que termina después de un «hilo nuevo» no reemplaza el pendiente, y entonces no anota el reemplazo.
    semilla.sembrar('vera', { name: 'Vera', description: 'x', personality: 'y', language: 'es' }, {});
    pendiente('vera', 'v1', 'v0');
    for (let k = 0; k < 2; k++) diario.anotar('vera', { superficie: 'charla', hilo: 'v1', resumen: `turno ${k}` });
    hilos.olvidarHilo('vera');
    const gv = guion(['Hola.'], 'v2');
    // R2 M1 — Un milisegundo después del inicio del turno, para que el guard de olvidado no dependa del reloj.
    const conOlvido = async (args) => { await new Promise((r) => setTimeout(r, 5)); hilos.registrarTurno('vera', { conversationId: 'otro', motor: 'deepseek' }); hilos.olvidarHilo('vera'); return gv(args); };
    await charla.charlar({ clave: 'vera', texto: 'hola', agyBin: 'agy', ejecutar: conOlvido, homeDir: home, opciones: { fresco: false }, contextoMotor: { leerKeyDeepseek: () => null, leerKeyGo: () => null } });
    check('con el guard de olvidado el pendiente viejo sigue', hilos.cierrePendienteDe('vera')?.hilo === 'v0', JSON.stringify(hilos.cierrePendienteDe('vera')));
    check('y no queda un reemplazo falso en el diario', !diario.ultimas('vera', 50).some((e) => e.tipo === 'traspaso' && /reemplazó/.test(e.error || '')));
  });

  await group('D10: un hilo local enorme cierra con los últimos turnos', async () => {
    // R1 L3 — Un hilo impar (termina en un user): el recorte igual empieza en un user.
    const impar = [{ role: 'user' }, { role: 'assistant' }, { role: 'user' }, { role: 'assistant' }, { role: 'user' }];
    const deImpar = hiloLocal.recortar(impar, 2);
    check('recortar: con un hilo impar, empieza en un user', deImpar.length >= 1 && deImpar[0].role === 'user', JSON.stringify(deImpar));
    check('recortar: par, desde el final', hiloLocal.recortar([1, 2, 3, 4, 5, 6].map((n) => ({ role: n % 2 ? 'user' : 'assistant', n })), 3).map((m) => m.n).join() === '5,6' && hiloLocal.recortar([1, 2], 0).length === 2 && hiloLocal.recortar([1, 2], 8).length === 2);
    const chico = { cabecera: { prompt_tokens: 1000 }, mensajes: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }] };
    check('ultimosQueEntran: si entra, null', hiloLocal.ultimosQueEntran(chico, 5000) === null);
    const viejo = '11111111-2222-4333-8444-555555555555';
    const largo = 'palabra '.repeat(1500);
    for (let k = 0; k < 10; k++) hiloLocal.agregarTurno({ clave: 'nora', hilo: viejo, user: `mensaje ${k} ${largo}`, assistant: `respuesta ${k} ${largo}`, promptTokens: (k + 1) * 30000 });
    const h = hiloLocal.leerHilo('nora', viejo);
    check('el hilo de prueba pasa el umbral', h.cabecera.prompt_tokens > cierre.UMBRAL_HILO_ENORME && h.mensajes.length === 20);
    const n = hiloLocal.ultimosQueEntran(h, cierre.PRESUPUESTO_ULTIMOS);
    check('ultimosQueEntran: par, menos que todos', Number.isInteger(n) && n % 2 === 0 && n >= 2 && n < 20, n);
    traspaso.guardar('nora', { hilo: 'el-de-antes', motivo: 'pedido', creado: new Date().toISOString(), texto: 'Veníamos con el jardín.', usadaEn: viejo });
    pendiente('nora', 'n2-nuevo', viejo, { motor: 'opencode-go', modelo: MODELO_OPENCODE_GO, motivo: 'tope' });
    const go = crearGo('Seguimos con el jardín.');
    const r = await cierre.correr({ clave: 'nora', motor: 'opencode-go', hilo: viejo, agyBin: 'agy', ejecutar: guion(['no']), ejecutarOpencodeGo: go, homeDir: home, contextoMotor: contextoGo });
    const msgs = go.cuerpos[0] ? go.cuerpos[0].messages : [];
    const historia = msgs.slice(1, -1);
    check('viajan solo los últimos mensajes, empezando por un user', r.estado === 'nota' && historia.length === n && historia[0].role === 'user' && textoDe(historia[historia.length - 1]).startsWith('respuesta 9'), JSON.stringify({ estado: r.estado, n: historia.length }));
    const ultimo = textoDe(msgs[msgs.length - 1]);
    check('el prompt lo dice y trae la nota anterior', ultimo.includes('solo los últimos mensajes') && ultimo.includes('Veníamos con el jardín.') && ultimo.includes('el hilo se llenó'));
    check('el diario anota el recorte', diario.ultimas('nora', 20).some((e) => e.tipo === 'traspaso' && e.hilo === viejo && e.ultimos === n));
    // R1 L6 — DeepSeek también recorta con `ultimos`, empezando por un user.
    const ds = deepseek.armar({ perfil: 'sin-tools', prompt: 'x', modelo: 'deepseek-flash', clave: 'nora', hilo: viejo, ultimos: 4 }, { env: process.env });
    check('deepseek.armar con ultimos manda solo esos', ds.cuerpo.messages.length === 1 + 4 + 1 && ds.cuerpo.messages[1].role === 'user', ds.cuerpo.messages.length);
    // R1 L1 — La nota de traspaso.json que este hilo no recibió (sin `usadaEn` con él) no entra como «nota anterior».
    const viejo2 = '31111111-2222-4333-8444-555555555555';
    for (let k = 0; k < 10; k++) hiloLocal.agregarTurno({ clave: 'nora', hilo: viejo2, user: `otro ${k} ${largo}`, assistant: `otra ${k} ${largo}`, promptTokens: (k + 1) * 30000 });
    traspaso.guardar('nora', { hilo: 'uno-mas-viejo', motivo: 'pedido', creado: new Date().toISOString(), texto: 'Nota que este hilo nunca vio.' });
    pendiente('nora', 'n4-nuevo', viejo2, { motor: 'opencode-go', modelo: MODELO_OPENCODE_GO, motivo: 'tope' });
    const go4 = crearGo('nada');
    await cierre.correr({ clave: 'nora', motor: 'opencode-go', hilo: viejo2, agyBin: 'agy', ejecutar: guion(['no']), ejecutarOpencodeGo: go4, homeDir: home, contextoMotor: contextoGo });
    const ultimo4 = go4.cuerpos[0] ? textoDe(go4.cuerpos[0].messages[go4.cuerpos[0].messages.length - 1]) : '';
    check('una nota que el hilo no recibió no entra como nota anterior', ultimo4.includes('solo los últimos mensajes') && !ultimo4.includes('Nota que este hilo nunca vio.'));
    // Bajo el umbral, el hilo entero.
    const otro = '21111111-2222-4333-8444-555555555555';
    for (let k = 0; k < 3; k++) hiloLocal.agregarTurno({ clave: 'nora', hilo: otro, user: `m ${k}`, assistant: `r ${k}`, promptTokens: 1000 });
    pendiente('nora', 'n3-nuevo', otro, { motor: 'opencode-go', modelo: MODELO_OPENCODE_GO });
    const go2 = crearGo('nada');
    await cierre.correr({ clave: 'nora', motor: 'opencode-go', hilo: otro, agyBin: 'agy', ejecutar: guion(['no']), ejecutarOpencodeGo: go2, homeDir: home, contextoMotor: contextoGo });
    check('bajo el umbral viaja el hilo entero', go2.cuerpos[0].messages.length === 1 + 6 + 1 && !textoDe(go2.cuerpos[0].messages[7]).includes('solo los últimos mensajes'));
  });

  process.exit(report() ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
