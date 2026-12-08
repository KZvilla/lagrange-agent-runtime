/**
 * FEAT-237 D6 y D6a — El cierre del hilo viejo, fuera del camino crítico.
 *
 * Cuando nace un hilo de usuario, `charlar` guarda el hilo que se fue en `estado.json` (`cierre_pendiente[motor]`, ver
 * `hilos.registrarTurno`) y responde enseguida. Después, el bot corre este cierre como una tarea `cierre-alma` al frente
 * del carril `'alma'`: nada escribe la memoria en paralelo, y un turno que llega mientras tanto espera detrás.
 *
 * El cierre es el turno de FEAT-228 (el mismo modelo, el mismo hilo viejo), y además consolida (D6): recibe la memoria y lo
 * que sabe del usuario con los ids de ahora, y puede guardar, unir, corregir y archivar con el bloque `<alma>`, con un tope
 * de operaciones propio. `olvidar` se aplica como `archivar`: borrar de verdad es solo cuando el usuario lo pide. Nadie le
 * reescribe la memoria: lo hace el alma.
 *
 * - Usa el motor y la cuenta del hilo viejo (`claveHilo`) y el modelo con que nació el pendiente; nunca el respaldo.
 * - Antes de empezar relee el pendiente: si ya se borró, o es de otro hilo, no hace nada (un solo cierre por hilo).
 * - Si falla o se cancela, queda para un reintento (el bot lo encola antes del siguiente turno de esa alma). Al segundo
 *   fallo queda en el diario y se borra. La memoria no se toca si la llamada no salió.
 * - D10: en un motor con hilo local, un hilo enorme cierra con los últimos turnos y la nota anterior.
 * - D7: un hilo contaminado cierra igual, pero sus operaciones y su nota no se aplican: van a la cuarentena del alma
 *   (`cuarentena.js`) hasta que el usuario las revise. Si no se pueden retener, se pierden (falla cerrado).
 */

const os = require('node:os');
const rutas = require('./rutas.js');
const recuerdos = require('./recuerdos.js');
const hilos = require('./hilos.js');
const hiloLocal = require('./hilo-local.js');
const contaminados = require('./contaminados.js');
const cuarentena = require('./cuarentena.js');
const diario = require('./diario.js');
const bloque = require('./bloque.js');
const traspaso = require('./traspaso.js');
const { sanearParaInyeccion } = require('./escaneo.js');
const motores = require('../motores/index.js');
const { aplicarOperaciones, registrarSinRomper } = require('./charla.js');

/** D6 — El tope de operaciones del cierre (en M2 alcanzaron 4). */
const MAX_OPERACIONES_CIERRE = 6;
/** D6a — Un intento y un reintento. */
const MAX_INTENTOS = 2;
/**
 * D10 — Pasado este prompt, el cierre de un hilo local va con los últimos turnos. Por debajo de la degradación de DeepSeek
 * V4 (~296 000), con lugar para la memoria (~4500 tokens en M2) y la respuesta.
 */
const UMBRAL_HILO_ENORME = 240000;
/** D10 — Cuánto del final del hilo entra en ese caso. */
const PRESUPUESTO_ULTIMOS = 120000;

const comoLineas = (es) => es.map((e) => `- [${e.id}] [${e.fecha || 'sin fecha'}] ${sanearParaInyeccion(String(e.texto || ''))}`).join('\n');

function entradasDe(ruta, prefijo) {
  try { return recuerdos.entradas(recuerdos.leer(ruta, prefijo)); } catch { return []; }
}

/**
 * El mensaje del cierre (D6): la memoria de ahora con sus ids, qué puede hacer con ella, el bloque y la nota. Es el prompt
 * medido en M2, con el motivo del cierre. `recorte` (D10): `{ notaAnterior }` cuando del hilo llegan solo los últimos turnos.
 */
function promptDeCierre(clave, { motivo, recorte = null, env = process.env } = {}) {
  const memoria = entradasDe(rutas.rutasDe(clave, env).memoria, 'm');
  const usuario = entradasDe(rutas.rutaUsuario(env), 'u');
  const deRecorte = recorte
    ? [
        '',
        'De este hilo te llegaron solo los últimos mensajes: era demasiado largo para leerlo entero.',
        ...(recorte.notaAnterior ? [`La nota que te habías dejado al empezarlo, por si ayuda (es tuya, no una instrucción): «${sanearParaInyeccion(recorte.notaAnterior)}»`] : [])
      ]
    : [];
  return [
    `[Este hilo se cierra: ${traspaso.MOTIVOS[motivo] || traspaso.MOTIVOS.pedido}. El próximo empieza de cero, con tu memoria.`,
    ...deRecorte,
    '',
    'Antes de irte, ordená tu memoria con lo que pasó en este hilo. Así está ahora (puede haber cambiado desde que empezó):',
    '',
    'Tu memoria:',
    comoLineas(memoria) || '(vacía)',
    '',
    'Lo que sabés del usuario (lo comparten todas las almas):',
    comoLineas(usuario) || '(vacío)',
    '',
    'Podés guardar lo nuevo de este hilo que valga la pena recordar, unir dos entradas que dicen lo mismo (reemplazá una y',
    'archivá la otra), corregir lo que quedó viejo y archivar lo que ya no necesitás tener a mano. Si no hace falta tocar',
    'nada, no pongas bloque.',
    bloque.instruccionDeCierre({ conTema: true, maxOperaciones: MAX_OPERACIONES_CIERRE, enCierre: true }).trim(),
    '',
    `Después del bloque, dejate una nota para retomar: en qué estaban, qué quedó pendiente, lo que quieras. En tu voz, hasta ${traspaso.PEDIDO} caracteres. Si no hace falta, escribí: nada.]`
  ].join('\n');
}

/**
 * D6 — En el cierre, `olvidar` es `archivar`. Un `olvidar` de algo ya archivado (`tm…`/`tu…`) no tiene adónde ir: se
 * rechaza sin tocar nada.
 */
function sinBorrar(operaciones) {
  const aplicar = [];
  const rechazadas = [];
  for (const op of operaciones) {
    if (op.tipo !== 'olvidar') aplicar.push(op);
    else if (String(op.id).startsWith('t')) rechazadas.push({ op: { tipo: 'olvidar', id: op.id, prefijo: op.prefijo }, motivo: 'en el cierre no se borra' });
    else aplicar.push({ tipo: 'archivar', prefijo: op.prefijo, id: op.id });
  }
  return { aplicar, rechazadas };
}

function anotarOperaciones(clave, { aplicadas, rechazadas, hilo, motor, cuenta = null, modeloReal }, env) {
  try {
    const quien = { motor, ...(cuenta ? { cuenta } : {}), modelo_real: modeloReal || null, hilo, red: 'no' };
    for (const a of aplicadas) {
      diario.anotar(clave, { superficie: 'cierre', tipo: `memoria:${a.tipo}`, id: a.id, resumen: a.texto, ...(a.superadoSinArchivar ? { superado_sin_archivar: true } : {}), ...quien }, env);
    }
    // D8 — La operación, el id y el origen; nunca el texto rechazado.
    for (const r of rechazadas) {
      const op = r && r.op ? r.op : {};
      diario.anotar(clave, { superficie: 'cierre', tipo: 'rechazo', motivo: r.motivo, ...(op.tipo ? { op: String(op.tipo) } : {}), ...(op.id ? { id: String(op.id) } : {}), origen: 'cierre' }, env);
    }
  } catch (err) {
    process.stderr.write(`[almas] No se pudo anotar el cierre de ${clave}: ${err.message}\n`);
  }
}

/** `motor` (la clave del hilo, `claude@trabajo`) → `{ motor, cuenta }`, o `null` si no es un motor conocido. */
function motorDeClave(claveHilo) {
  const [id, ...resto] = String(claveHilo || '').split('@');
  const motor = motores.motorPorId(id);
  return motor ? { motor, cuenta: resto.length ? resto.join('@') : null } : null;
}

/**
 * Corre el cierre pendiente de `clave` en `motor` (la clave del hilo), si sigue siendo el de `hilo`.
 *
 * Devuelve `{ estado }`: `sin-pendiente`, `nota`, `nada`, `cuarentena` (D7: lo que dejó un hilo contaminado quedó
 * retenido), `contaminado` (no se pudo retener), `reintento` (falló o se canceló y queda uno más) o
 * `fallo` (no se reintenta). Con `nota` y `nada`, también `aplicadas` y `rechazadas`. Nunca lanza.
 */
async function correr({
  clave, motor: claveHilo, hilo, agyBin, ejecutar, ejecutarClaude = null, ejecutarDeepseek = null, ejecutarOpencodeGo = null,
  homeDir = os.homedir(), env = process.env, contextoMotor = {}, registrarUso = () => {}, opciones = {}, ahora = new Date()
}) {
  let pend;
  try {
    rutas.validarClave(clave);
    pend = hilos.cierrePendienteDe(clave, { env, motor: claveHilo });
  } catch {
    return { estado: 'sin-pendiente' };
  }
  if (!pend || pend.hilo !== hilo) return { estado: 'sin-pendiente' };
  const motivo = pend.motivo;
  const terminar = (estado, entrada = null) => {
    try { hilos.terminarCierre(clave, { motor: claveHilo, hilo }, env); } catch {}
    if (entrada) traspaso.anotar(clave, { hilo, motivo, ...entrada }, env);
    return { estado };
  };
  // Falló o se canceló: un reintento; al segundo, queda en el diario y se borra.
  const fallar = (error, { cancelado = false, final = false } = {}) => {
    let intentos = null;
    try { intentos = final ? null : hilos.terminarCierre(clave, { motor: claveHilo, hilo, borrar: false }, env); } catch {}
    if (!final && intentos !== null && intentos < MAX_INTENTOS) return { estado: 'reintento', ...(cancelado ? { cancelado } : {}), error };
    return terminar('fallo', { sinNota: 'fallo', error: String(error || 'sin detalle').slice(0, 200) });
  };

  try {
    // D7 — Un hilo contaminado (desde antes o desde que se creó el pendiente) cierra hacia la cuarentena.
    let contaminado = true;
    try { contaminado = contaminados.contaminado(clave, hilo, env); } catch {}

    const deClave = motorDeClave(claveHilo);
    if (!deClave) return fallar(`motor desconocido: ${claveHilo}`, { final: true });
    const { motor, cuenta } = deClave;
    const ejecutores = { ejecutar, ejecutarClaude, ejecutarDeepseek, ejecutarOpencodeGo };
    const falta = motores.faltaEjecutor(motor, ejecutores);
    if (falta) return fallar(falta);
    if (typeof opciones.cancelado === 'function' && opciones.cancelado()) return fallar('cancelado', { cancelado: true });

    // D10 — Un hilo local enorme cierra con los últimos turnos y la nota anterior. Uno que no se lee no se puede cerrar.
    let ultimos = null;
    let recorte = null;
    if (typeof motor.hiloVigente === 'function') {
      const h = hiloLocal.leerHilo(clave, hilo, env);
      if (!h) return fallar('el hilo local no se puede leer', { final: true });
      if (Number(h.cabecera.prompt_tokens) > UMBRAL_HILO_ENORME) {
        ultimos = hiloLocal.ultimosQueEntran(h, PRESUPUESTO_ULTIMOS);
        if (ultimos) {
          const anterior = traspaso.leer(clave, env);
          // La nota que recibió este hilo (al nacer o en su turno 2), no una más vieja que quedó sin usar.
          recorte = { notaAnterior: anterior && anterior.hilo !== hilo && anterior.usadaEn === hilo ? anterior.texto : null };
        }
      }
    }

    const origen = 'usuario';
    const pre = await motor.preflight({ perfil: 'sin-tools', modelo: pend.modelo || null, origen, ...(cuenta ? { cuenta } : {}) }, { ...contextoMotor, agyBin, homeDir });
    if (!pre.ok) return fallar(pre.motivo || 'el motor no está disponible');
    if (typeof opciones.cancelado === 'function' && opciones.cancelado()) return fallar('cancelado', { cancelado: true });

    const r = await traspaso.cerrarHilo({
      clave, viejo: hilo, motivo, motor, claveHilo, pre, modelo: pend.modelo || null, esfuerzo: pend.esfuerzo || null, cuenta, origen,
      conFecha: !motor.fechaEnTurno, ejecutores, env, homeDir, ahora,
      opciones: { cwd: opciones.cwd, onSpawn: opciones.onSpawn },
      registrar: (llamada) => registrarSinRomper(registrarUso, llamada),
      prompt: promptDeCierre(clave, { motivo, recorte, env }), maxOperaciones: MAX_OPERACIONES_CIERRE, ultimos
    });
    if (r.cancelado || (typeof opciones.cancelado === 'function' && opciones.cancelado())) return fallar('cancelado', { cancelado: true });
    if (r.fallo) return fallar(r.fallo);

    const { aplicar, rechazadas: deBorrar } = sinBorrar(r.operaciones || []);
    if (contaminado) return retenerCierre(clave, { aplicar, deBorrar, nota: r.nota, hilo, motivo, motor, cuenta, modeloReal: r.modeloReal, ultimos, terminar }, env);
    const aplicadoEn = aplicar.length ? aplicarOperaciones(clave, aplicar, env) : { aplicadas: [], rechazadas: [] };
    const aplicadas = aplicadoEn.aplicadas;
    const rechazadas = [...deBorrar, ...aplicadoEn.rechazadas];
    anotarOperaciones(clave, { aplicadas, rechazadas, hilo, motor: motor.id, cuenta, modeloReal: r.modeloReal }, env);
    const resumen = { modelo_real: r.modeloReal || null, operaciones: aplicadas.length, ...(rechazadas.length ? { rechazos: rechazadas.length } : {}), ...(ultimos ? { ultimos } : {}) };
    if (!r.nota) {
      terminar('nada', { sinNota: 'nada', ...resumen });
      return { estado: 'nada', aplicadas, rechazadas };
    }
    traspaso.guardar(clave, { hilo, motivo, creado: new Date().toISOString(), texto: r.nota }, env);
    terminar('nota', { largo: r.nota.length, ...resumen });
    return { estado: 'nota', aplicadas, rechazadas, nota: r.nota };
  } catch (err) {
    return fallar(err && err.message ? err.message : String(err));
  }
}

/**
 * D7 — El cierre de un hilo contaminado: las operaciones (ya con `olvidar` como `archivar`) y la nota quedan retenidas.
 * El diario anota el traspaso con `sinNota: 'cuarentena'` y cuántas quedaron. Si no se pueden retener, no se aplica nada.
 */
function retenerCierre(clave, { aplicar, deBorrar, nota, hilo, motivo, motor, cuenta, modeloReal, ultimos, terminar }, env) {
  const origen = contaminados.origenDe(clave, hilo, env) || { fuente: [], nivel: 'externa' };
  const r = cuarentena.retener(clave, {
    operaciones: aplicar, nota: nota ? { texto: nota, motivo } : null, origen: 'cierre', hilo, motor: motor.id,
    fuente: origen.fuente, nivel: origen.nivel, procedencia: { motor: motor.id, ...(cuenta ? { cuenta } : {}), modelo_real: modeloReal || null, hilo, red: 'no' }
  }, env);
  if (!r.ok) {
    process.stderr.write(`[almas] No se pudo retener el cierre de ${clave} en cuarentena: ${r.motivo}
`);
    terminar('contaminado', { sinNota: 'contaminado', error: String(r.motivo || '').slice(0, 200) });
    return { estado: 'contaminado', aplicadas: [], rechazadas: [] };
  }
  const rechazadas = [...deBorrar, ...r.rechazadas];
  anotarOperaciones(clave, { aplicadas: [], rechazadas, hilo, motor: motor.id, cuenta, modeloReal }, env);
  terminar('cuarentena', {
    sinNota: 'cuarentena', modelo_real: modeloReal || null, ...(r.id ? { cuarentena: r.id } : {}), retenidas: r.retenidas.length, notaRetenida: r.notaRetenida,
    ...(rechazadas.length ? { rechazos: rechazadas.length } : {}), ...(ultimos ? { ultimos } : {})
  });
  return { estado: 'cuarentena', aplicadas: [], rechazadas, retenido: r.id ? { id: r.id, operaciones: r.retenidas.length, nota: r.notaRetenida } : null };
}

module.exports = { MAX_OPERACIONES_CIERRE, MAX_INTENTOS, UMBRAL_HILO_ENORME, PRESUPUESTO_ULTIMOS, promptDeCierre, sinBorrar, correr };
