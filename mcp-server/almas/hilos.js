/**
 * FEAT-043 — El hilo de chat de cada alma.
 *
 * Un hilo dura mientras la charla siga viva: pasadas 6 h sin turnos se abre uno
 * nuevo. La continuidad larga no la da el hilo sino la memoria y el diario, que
 * se inyectan cuando el hilo nace (snapshot congelado, RFC §4.2).
 *
 * El archivo es JSON y se lee y escribe con `agents/almacen.js`, que aparta un
 * archivo ilegible en vez de pisarlo.
 */

const path = require('node:path');
const { leerJson, guardarJson } = require('../agents/almacen.js');
const { dirAlmas, validarClave } = require('./rutas.js');

const VENTANA_MS = 6 * 60 * 60 * 1000;

function rutaEstado(env = process.env) {
  return path.join(dirAlmas(env), 'estado.json');
}

function leerEstado(env) {
  const { datos, ilegible } = leerJson(rutaEstado(env));
  const estado = datos && typeof datos.almas === 'object' && datos.almas ? datos : { almas: {} };
  Object.defineProperty(estado, '_ilegible', { value: ilegible, enumerable: false });
  return estado;
}

function guardar(estado, env) {
  guardarJson(rutaEstado(env), { almas: estado.almas }, { ilegible: estado._ilegible });
}

/**
 * BE-039 — Un hilo por motor. El de agy sigue en `conversation_id` y
 * `ultimo_turno` de primer nivel, con el significado de siempre (una entrada
 * vieja ya está en el formato nuevo); los demás motores van en
 * `hilos_por_motor[motor]`. `turnos` cuenta los de cualquier motor.
 */
const MOTOR_POR_DEFECTO = 'antigravity';

/** `{ conversation_id, ultimo_turno }` del motor, o `null`. */
function hiloDelMotor(entrada, motor = MOTOR_POR_DEFECTO) {
  if (!entrada) return null;
  if (motor === MOTOR_POR_DEFECTO) {
    return entrada.conversation_id ? { conversation_id: entrada.conversation_id, ultimo_turno: entrada.ultimo_turno } : null;
  }
  const h = entrada.hilos_por_motor && entrada.hilos_por_motor[motor];
  return h && h.conversation_id ? h : null;
}

/** Todos los hilos de una entrada, como `[motor, hilo]`. */
function hilosDe(entrada) {
  if (!entrada) return [];
  const salida = [];
  if (entrada.conversation_id) salida.push([MOTOR_POR_DEFECTO, hiloDelMotor(entrada)]);
  for (const [motor, h] of Object.entries(entrada.hilos_por_motor || {})) {
    if (motor !== MOTOR_POR_DEFECTO && h && h.conversation_id) salida.push([motor, h]);
  }
  return salida;
}

/** El `ultimo_turno` más reciente entre todos los motores (lo exporta `portable.js`). */
function ultimoTurno(entrada) {
  if (!entrada) return null;
  const fechas = [entrada.ultimo_turno, ...Object.values(entrada.hilos_por_motor || {}).map(h => h && h.ultimo_turno)]
    .filter(f => typeof f === 'string' && Number.isFinite(Date.parse(f)));
  if (!fechas.length) return entrada.ultimo_turno || null;
  return fechas.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
}

/**
 * El hilo vigente de un alma en ese motor, o `null` si no hay o si venció la
 * ventana (con el `ultimo_turno` de ese motor). Si el rol cambió de motor, nace
 * un hilo nuevo y el del otro motor se conserva para cuando vuelva.
 */
function hiloDe(clave, { ventanaMs = VENTANA_MS, ahora = Date.now(), env = process.env, motor = MOTOR_POR_DEFECTO } = {}) {
  validarClave(clave);
  const h = hiloDelMotor(leerEstado(env).almas[clave], motor);
  if (!h) return null;
  const ultimo = Date.parse(h.ultimo_turno || '');
  if (!Number.isFinite(ultimo)) return h.conversation_id;
  return ahora - ultimo > ventanaMs ? null : h.conversation_id;
}

/** FEAT-213 — El hilo guardado de ese motor, aunque la ventana haya vencido (no después de `olvidarHilo`). */
function hiloGuardado(clave, { env = process.env, motor = MOTOR_POR_DEFECTO } = {}) {
  validarClave(clave);
  const h = hiloDelMotor(leerEstado(env).almas[clave], motor);
  return h ? h.conversation_id : null;
}

/**
 * Anota el turno y su hilo. Se llama aunque el turno haya fallado: perder el hilo obliga a empezar de cero.
 *
 * FEAT-228 — `desde` es cuándo empezó el turno. Si después se pidió un hilo nuevo (`olvidado`), el turno que seguía
 * corriendo no vuelve a registrar el hilo olvidado. Registrar un hilo de un motor borra su `cerrados`: ya nació el nuevo.
 *
 * FEAT-237 D6a — `cierrePendiente` (`{ hilo, motivo, claveHilo, creado, modelo, esfuerzo }`): el hilo viejo que se cierra
 * después de este turno. Queda en `cierre_pendiente[motor]`, en el mismo `guardar()` que borra `cerrados[motor]`, con
 * `intentos: 0`. Sin esto, «hilo nuevo», la ventana o el tope perderían el hilo viejo si el daemon se reinicia.
 */
function registrarTurno(clave, { conversationId, motor = MOTOR_POR_DEFECTO, desde = null, cierrePendiente = null } = {}, env = process.env) {
  validarClave(clave);
  const estado = leerEstado(env);
  const previo = estado.almas[clave] || {};
  const inicio = desde ? Date.parse(desde) : NaN;
  if (previo.olvidado && Number.isFinite(inicio) && inicio < Date.parse(previo.olvidado)) return previo;
  const ahora = new Date().toISOString();
  if (previo.cerrados && previo.cerrados[motor]) {
    const { [motor]: _cerrado, ...otros } = previo.cerrados;
    previo.cerrados = otros;
  }
  if (cierrePendiente && typeof cierrePendiente.hilo === 'string' && cierrePendiente.hilo) {
    previo.cierre_pendiente = { ...(previo.cierre_pendiente || {}), [motor]: { ...cierrePendiente, intentos: 0 } };
  }
  if (motor === MOTOR_POR_DEFECTO) {
    estado.almas[clave] = {
      ...previo,
      conversation_id: conversationId || previo.conversation_id || null,
      ultimo_turno: ahora,
      turnos: (previo.turnos || 0) + 1
    };
  } else {
    const otros = previo.hilos_por_motor || {};
    const anterior = otros[motor] || {};
    estado.almas[clave] = {
      ...previo,
      turnos: (previo.turnos || 0) + 1,
      hilos_por_motor: {
        ...otros,
        [motor]: { conversation_id: conversationId || anterior.conversation_id || null, ultimo_turno: ahora }
      }
    };
  }
  guardar(estado, env);
  return estado.almas[clave];
}

/**
 * Olvida los hilos de todos los motores (no la memoria): el próximo turno
 * arranca limpio y relee el contexto. `true` si limpió algo, también cuando el
 * único hilo era de otro motor.
 *
 * FEAT-228 — Guarda cada hilo olvidado en `cerrados[motor]` (aunque haya vencido la ventana): el primer turno del hilo
 * nuevo de ese motor lo cierra con la nota de traspaso. Y `olvidado`, para que un turno que seguía corriendo no lo reviva.
 */
function olvidarHilo(clave, env = process.env) {
  validarClave(clave);
  const estado = leerEstado(env);
  const previo = estado.almas[clave];
  if (!previo || !hilosDe(previo).length) return false;
  const ahora = new Date().toISOString();
  const cerrados = { ...(previo.cerrados || {}) };
  for (const [motor, h] of hilosDe(previo)) cerrados[motor] = { hilo: h.conversation_id, ts: ahora };
  const { hilos_por_motor: _todos, memoria_vista: _vista, ...resto } = previo;
  estado.almas[clave] = { ...resto, conversation_id: null, cerrados, olvidado: ahora };
  guardar(estado, env);
  return true;
}

/** FEAT-228 — El hilo de ese motor que se olvidó con «hilo nuevo» y todavía no se reemplazó: `{ hilo, ts }` o `null`. */
function cerradoDe(clave, { env = process.env, motor = MOTOR_POR_DEFECTO } = {}) {
  validarClave(clave);
  const c = (leerEstado(env).almas[clave] || {}).cerrados;
  const h = c && c[motor];
  return h && typeof h.hilo === 'string' && h.hilo ? { hilo: h.hilo, ts: h.ts || null } : null;
}

/** FEAT-237 D6a — El cierre pendiente de ese motor, o `null`. */
function cierrePendienteDe(clave, { env = process.env, motor = MOTOR_POR_DEFECTO } = {}) {
  validarClave(clave);
  const c = (leerEstado(env).almas[clave] || {}).cierre_pendiente;
  const p = c && c[motor];
  return p && typeof p.hilo === 'string' && p.hilo ? { ...p, intentos: Number.isInteger(p.intentos) ? p.intentos : 0 } : null;
}

/** FEAT-237 D6a — Todos los cierres pendientes: `[{ clave, motor, hilo, motivo, intentos, … }]`. Nunca lanza. */
function cierresPendientes(env = process.env) {
  const salida = [];
  try {
    for (const [clave, entrada] of Object.entries(leerEstado(env).almas)) {
      for (const [motor, p] of Object.entries((entrada && entrada.cierre_pendiente) || {})) {
        if (p && typeof p.hilo === 'string' && p.hilo) salida.push({ ...p, clave, motor, intentos: Number.isInteger(p.intentos) ? p.intentos : 0 });
      }
    }
  } catch {}
  return salida;
}

/**
 * FEAT-237 D6a — Termina el cierre pendiente de ese motor, solo si sigue siendo el de `hilo`: `borrar` lo quita (con nota,
 * con «nada» o con un fallo que no se reintenta); si no, suma un intento. Devuelve los intentos, o `null` si ya no estaba.
 */
function terminarCierre(clave, { motor = MOTOR_POR_DEFECTO, hilo, borrar = true } = {}, env = process.env) {
  validarClave(clave);
  const estado = leerEstado(env);
  const previo = estado.almas[clave];
  const p = previo && previo.cierre_pendiente && previo.cierre_pendiente[motor];
  if (!p || p.hilo !== hilo) return null;
  const intentos = (Number.isInteger(p.intentos) ? p.intentos : 0) + 1;
  const { [motor]: _este, ...otros } = previo.cierre_pendiente;
  const resto = borrar ? otros : { ...otros, [motor]: { ...p, intentos } };
  const { cierre_pendiente: _todos, ...sin } = previo;
  estado.almas[clave] = Object.keys(resto).length ? { ...sin, cierre_pendiente: resto } : sin;
  guardar(estado, env);
  return intentos;
}

/**
 * Lo que el alma vio de su memoria en el hilo de ese motor (`memoria-del-hilo.js`). Va aparte de `hilos_por_motor`, que se
 * reescribe en cada turno.
 */
function anotarMemoriaVista(clave, { motor = MOTOR_POR_DEFECTO, hilo, vista, rechazos, archivo = [], cortadas = [], desde = null }, env = process.env) {
  validarClave(clave);
  const estado = leerEstado(env);
  const previo = estado.almas[clave];
  if (!previo) return;
  // FEAT-237 — Un turno que empezó antes de un «hilo nuevo» no revive lo visto del hilo olvidado (como `registrarTurno`).
  const inicio = desde ? Date.parse(desde) : NaN;
  if (previo.olvidado && Number.isFinite(inicio) && inicio < Date.parse(previo.olvidado)) return;
  // FEAT-237 D4 — `archivo`: los ids del archivo que ya se le mostraron en este hilo. D9 — `cortadas`: lo que se cortó.
  const extra = { ...(archivo.length ? { archivo } : {}), ...(cortadas.length ? { cortadas } : {}) };
  estado.almas[clave] = { ...previo, memoria_vista: { ...(previo.memoria_vista || {}), [motor]: { hilo, vista, rechazos, ...extra } } };
  guardar(estado, env);
}

/** El motor dueño de este hilo si es de un alma, o `null`. */
function motorDeHiloDeAlma(conversationId, env = process.env) {
  if (!conversationId) return null;
  for (const entrada of Object.values(leerEstado(env).almas)) {
    for (const [motor, h] of hilosDe(entrada)) {
      if (h.conversation_id === conversationId) return motor;
    }
  }
  return null;
}

/**
 * ¿Este `conversation_id` es el hilo de un alma, en cualquier motor?
 *
 * La misma defensa que `castAgentes.esHiloDeAgente`: el bot se niega a retomar
 * un hilo así por una vía que no pase por `--agent`, porque correría con el
 * agente por defecto —con escritura— sobre un hilo que nació sin tools. En
 * Claude la barrera ni siquiera queda fijada al hilo: un `--resume` sin los
 * flags de aislamiento le devuelve las tools (SEC-018 §1.2).
 */
function esHiloDeAlma(conversationId, env = process.env) {
  return motorDeHiloDeAlma(conversationId, env) !== null;
}

module.exports = {
  VENTANA_MS, rutaEstado, leerEstado, hiloDe, hiloGuardado, registrarTurno, cierrePendienteDe, cierresPendientes, terminarCierre, anotarMemoriaVista, olvidarHilo, cerradoDe, esHiloDeAlma,
  motorDeHiloDeAlma, hilosDe, ultimoTurno
};
