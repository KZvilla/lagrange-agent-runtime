/**
 * FEAT-228 — La nota de traspaso: cuando un hilo de charla se cierra, el alma tiene un turno más en ese hilo para dejarse
 * una nota, y la nota entra al hilo nuevo.
 *
 * El cierre corre dentro del primer turno del hilo nuevo (`charlar`), antes de su llamada: así va en orden con la cola del
 * alma, sin otra tarea. Es un solo intento, en el mismo motor y con la misma elección del turno, sin respaldo, y con un
 * prompt propio: el mensaje de cierre y nada más (sin herramientas, tablero, vistas, foto ni bloque). La nota es del alma:
 * si dice «nada» no hay nota, y nada se reintenta ni se corrige.
 *
 *   <dir del alma>/traspaso.json   { hilo, motivo, creado, texto, usadaEn? }
 *
 * Una sola nota por alma: la del último hilo que se cerró. Entra al próximo hilo que nazca (si tiene menos de 7 días) y
 * se marca usada con el hilo que la recibió.
 */

const fs = require('node:fs');
const path = require('node:path');
const rutas = require('./rutas.js');
const { escribirAtomico } = require('./archivos.js');
const { sanearParaInyeccion } = require('./escaneo.js');
const bloque = require('./bloque.js');
const bloqueTablero = require('./bloque-tablero.js');
const diario = require('./diario.js');
const hilos = require('./hilos.js');
const hiloLocal = require('./hilo-local.js');
const contaminados = require('./contaminados.js');
const motores = require('../motores/index.js');
const { fechaDeHoy } = require('../lib/fecha-hoy.js');

/** Lo que se le pide; el tope es más alto porque escribe un poco más (S0: de 900 a 1330). */
const PEDIDO = 1200;
const MAX_NOTA = 1500;
const VIGENCIA_MS = 7 * 24 * 3600 * 1000;
/** S0: los hilos de 2 turnos ya dejan notas útiles. */
const MIN_TURNOS = 2;
const TIMEOUT_MINUTOS = 1.5;
/** Hasta dónde mira el diario para contar los turnos de un hilo. */
const VENTANA_DIARIO = 200;

const MOTIVOS = Object.freeze({
  pedido: 'lo pidió el usuario',
  ventana: 'pasaron 6 horas sin charla',
  tope: 'el hilo se llenó'
});

function ruta(clave, env = process.env) {
  return path.join(rutas.rutasDe(clave, env).dir, 'traspaso.json');
}

/** La nota guardada, o `null` (sin archivo, ilegible o mal formada). Nunca lanza. */
function leer(clave, env = process.env) {
  try {
    const t = JSON.parse(fs.readFileSync(ruta(clave, env), 'utf8'));
    if (!t || typeof t !== 'object' || typeof t.hilo !== 'string' || typeof t.texto !== 'string' || !t.texto) return null;
    return t;
  } catch {
    return null;
  }
}

function guardar(clave, nota, env = process.env) {
  escribirAtomico(ruta(clave, env), `${JSON.stringify(nota, null, 2)}\n`);
}

/** La nota sin usar y con menos de 7 días, o `null`. */
function vigente(clave, { ahora = Date.now(), env = process.env } = {}) {
  const t = leer(clave, env);
  if (!t || t.usadaEn) return null;
  const creada = Date.parse(t.creado || '');
  return Number.isFinite(creada) && ahora - creada <= VIGENCIA_MS ? t : null;
}

/** La marca usada con el hilo que la recibió, si sigue siendo la del hilo `viejo` y no estaba usada. */
function marcarUsada(clave, viejo, nuevo, env = process.env) {
  const t = leer(clave, env);
  if (!t || t.usadaEn || t.hilo !== viejo) return false;
  guardar(clave, { ...t, usadaEn: nuevo }, env);
  return true;
}

/** Pasado el tope, en el último fin de oración (o de línea); si no hay uno pasada la mitad, por palabra. */
function cortarNota(texto, tope = MAX_NOTA) {
  const t = String(texto || '').trim();
  if (t.length <= tope) return t;
  const tramo = t.slice(0, tope);
  let fin = -1;
  for (const m of tramo.matchAll(/[.!?…»)](?=\s)|\n/g)) fin = m.index + (m[0] === '\n' ? 0 : 1);
  return (fin > tope / 2 ? tramo.slice(0, fin) : bloque.cortarEnPalabra(t, tope)).trimEnd();
}

/** La nota que sale de la respuesta: saneada, sin bloques (no se aplican), recortada. `null` si no hay o dijo «nada». */
function notaDeRespuesta(texto) {
  // Primero salen los bloques (el saneado neutraliza sus etiquetas y quedarían a la vista), después se sanea.
  const sinTablero = bloqueTablero.extraerBloque(String(texto || '')).respuesta;
  const limpia = sanearParaInyeccion(bloque.extraerBloque(sinTablero).respuesta).trim();
  if (!limpia || /^nada[.!…]*$/i.test(limpia)) return null;
  return cortarNota(limpia);
}

function mensajeDeCierre(motivo) {
  return `[Este hilo se cierra: ${MOTIVOS[motivo] || MOTIVOS.pedido}. El próximo empieza de cero, con tu memoria. `
    + 'Si querés, dejate una nota para retomar: en qué estaban, qué quedó pendiente, lo que quieras. '
    + `Escribí solo la nota, en tu voz, hasta ${PEDIDO} caracteres. Si no hace falta, respondé: nada.]`;
}

/** Los turnos de conversación de ese hilo, según el diario (sirve para todos los motores). */
function turnosDelHilo(clave, hilo, env = process.env) {
  try {
    return diario.ultimas(clave, VENTANA_DIARIO, env).filter((e) => !e.tipo && e.hilo === hilo).length;
  } catch {
    return 0;
  }
}

function anotar(clave, entrada, env) {
  try {
    diario.anotar(clave, { tipo: 'traspaso', ...entrada }, env);
  } catch (err) {
    process.stderr.write(`[almas] No se pudo anotar el traspaso de ${clave}: ${err.message}\n`);
  }
}

/**
 * La llamada de cierre sobre el hilo `viejo`. Devuelve `{ nota }` (texto o `null` si dijo «nada») o `{ fallo }`.
 * `registrar` es `registrarSinRomper` ya atado al `registrarUso` del turno.
 */
async function cerrarHilo({ clave, viejo, motivo, motor, claveHilo, pre, modelo, esfuerzo, cuenta, origen, conFecha, ejecutores, env, homeDir, opciones = {}, registrar = () => {}, ahora = new Date() }) {
  const pedido = {
    perfil: 'sin-tools',
    prompt: `${conFecha ? `[Hoy es ${fechaDeHoy(ahora)}]\n\n` : ''}${mensajeDeCierre(motivo)}`,
    hilo: viejo,
    modelo,
    esfuerzo,
    formato: 'json',
    origen,
    aislado: false,
    clave,
    ...(cuenta ? { cuenta } : {})
  };
  const inicio = Date.now();
  let resultado;
  try {
    // Sin `onTexto`: la nota no sale en la burbuja del turno.
    resultado = await motores.despachar({ motor, pedido, pre, ejecutores, env, homeDir, opciones: { cwd: opciones.cwd, timeoutMinutes: TIMEOUT_MINUTOS, onSpawn: opciones.onSpawn } });
  } catch (err) {
    resultado = { ok: false, error: err.message };
  }
  registrar({
    tool: 'traspaso', motor: claveHilo, rol: `traspaso:${clave}`, modelo: modelo || null, modeloReal: resultado.modeloReal,
    esfuerzo: esfuerzo || null, conversationId: viejo, duracion: (Date.now() - inicio) / 1000, usage: resultado.uso,
    error: resultado.ok ? null : (resultado.error || 'el cierre falló sin detalle'), costoUsd: resultado.costoUsd, origen, cuota: resultado.cuota
  });
  if (!resultado.ok) return { fallo: resultado.cancelado ? 'cancelado' : (resultado.error || 'sin detalle'), cancelado: Boolean(resultado.cancelado), modeloReal: resultado.modeloReal };
  return { nota: notaDeRespuesta(resultado.texto), modeloReal: resultado.modeloReal };
}

/**
 * Lo que pasa cuando nace un hilo de usuario: qué hilo se cierra y por qué, el cierre (si corresponde) y la nota que entra.
 *
 *   anterior: `{ hilo, causa }` con causa `ventana` o `tope` (lo resolvió `charlar`), o `null`.
 *
 * Devuelve `{ motivo, viejo, sinNota?, inyectar: { hilo, texto, creado } | null, cancelado? }`.
 */
async function alNacer({ clave, activo = true, anterior = null, esRespaldo = false, motor, claveHilo, env = process.env, cerrar }) {
  let viejo = null;
  let motivo;
  if (anterior && anterior.hilo) {
    viejo = anterior.hilo;
    motivo = anterior.causa;
  } else {
    const c = hilos.cerradoDe(clave, { env, motor: claveHilo });
    if (c) {
      viejo = c.hilo;
      motivo = 'pedido';
    } else {
      const otros = hilos.hilosDe(hilos.leerEstado(env).almas[clave]).some(([m]) => m !== claveHilo);
      motivo = otros ? 'motor' : 'primero';
    }
  }
  if (!activo) return { motivo, viejo, ...(viejo ? { sinNota: 'apagado' } : {}), inyectar: null };

  let sinNota = null;
  let cancelado = false;
  const guardada = leer(clave, env);
  if (viejo && !(guardada && guardada.hilo === viejo)) {
    let contaminado = false;
    try { contaminado = contaminados.contaminado(clave, viejo, env); } catch { contaminado = true; }
    // Un motor con hilo local (deepseek, opencode-go): el archivo tiene que existir y parsear (pasado el tope también).
    const local = typeof motor.hiloVigente === 'function';
    if (esRespaldo) sinNota = 'respaldo';
    else if (contaminado) sinNota = 'contaminado';
    else if (turnosDelHilo(clave, viejo, env) < MIN_TURNOS) sinNota = 'corto';
    else if (local && !hiloLocal.leerHilo(clave, viejo, env)) sinNota = 'fallo';
    else {
      const r = await cerrar({ viejo, motivo });
      // Cancelado: el turno termina ahí y el hilo viejo sigue cerrado; el próximo turno lo vuelve a intentar.
      if (r.cancelado) cancelado = true;
      else if (r.fallo) {
        sinNota = 'fallo';
        anotar(clave, { hilo: viejo, motivo, sinNota, error: String(r.fallo).slice(0, 200) }, env);
      } else if (!r.nota) {
        sinNota = 'nada';
        anotar(clave, { hilo: viejo, motivo, sinNota, modelo_real: r.modeloReal || null }, env);
      } else {
        guardar(clave, { hilo: viejo, motivo, creado: new Date().toISOString(), texto: r.nota }, env);
        anotar(clave, { hilo: viejo, motivo, largo: r.nota.length, modelo_real: r.modeloReal || null }, env);
      }
    }
    if (sinNota && sinNota !== 'fallo' && sinNota !== 'nada') anotar(clave, { hilo: viejo, motivo, sinNota }, env);
  }
  const nota = vigente(clave, { env });
  return { motivo, viejo, ...(sinNota && !(nota && nota.hilo === viejo) ? { sinNota } : {}), inyectar: nota ? { hilo: nota.hilo, texto: nota.texto, creado: nota.creado } : null, ...(cancelado ? { cancelado } : {}) };
}

module.exports = {
  PEDIDO, MAX_NOTA, VIGENCIA_MS, MIN_TURNOS, MOTIVOS, ruta, leer, vigente, marcarUsada, cortarNota, notaDeRespuesta, mensajeDeCierre,
  turnosDelHilo, cerrarHilo, alNacer
};
