'use strict';

/**
 * FEAT-261 (Lagrange Desktop) — Lo que corre ahora, en el pane de Lagrange Terminal que lo pidió.
 *
 * Una tool que pasa de 3 s se anuncia al host de la terminal con `lterm reportar corriendo` (el JSON por stdin, nada en
 * la línea de comandos): `corre` al pasar los 3 s, `actualiza` cuando se lanza un motor (o su respaldo) y `termina` al
 * final, pase lo que pase. Solo dentro de un pane (`LAGRANGE_TERM_PIPE`, `LAGRANGE_PANE_ID`, `LAGRANGE_PANE_TOKEN`, que
 * el servidor MCP hereda del harness) y con `aviso_terminal` prendido. Nunca falla ni frena la tool: los avisos van en
 * una cola propia por llamada (en orden) que nadie espera, y cualquier error termina en silencio.
 *
 * El motor se conoce recién al lanzar: `alLanzar` lo llaman los despachadores centrales (`despacharApi` y
 * `despacharAgy` de `motores/index.js`) y llega a la llamada en curso por `AsyncLocalStorage`, sin pasar el contexto a
 * mano. Fuera de una llamada (el daemon, un test) no hace nada.
 */

const { AsyncLocalStorage } = require('node:async_hooks');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');

const ESPERA_MS = 3000;
const TOPE_LTERM_MS = 4000;
const MAX_OBJETIVO = 120;
const MAX_PLAZO_MIN = 360;
/** De dónde sale el objetivo, en orden (los del plan primero): el primero que sea un texto no vacío. */
const CAMPOS_OBJETIVO = Object.freeze(['target', 'task', 'prompt', 'review_target', 'query', 'question', 'message', 'text', 'topic']);

const als = new AsyncLocalStorage();
const win = process.platform === 'win32';

function enPane(env) {
  return Boolean(env && env.LAGRANGE_TERM_PIPE && env.LAGRANGE_PANE_ID && env.LAGRANGE_PANE_TOKEN);
}

/** La primera línea del primer campo de texto, sin caracteres de control, hasta 120 caracteres; `null` si no hay. */
function objetivoDe(args) {
  for (const k of CAMPOS_OBJETIVO) {
    const v = args && args[k];
    if (typeof v !== 'string') continue;
    // eslint-disable-next-line no-control-regex
    const linea = (v.split(/\r?\n/).find((l) => l.trim()) || '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim();
    if (linea) return linea.slice(0, MAX_OBJETIVO);
  }
  return null;
}

/** `audit`, `lagrange_audit` (opencode) → `audit`; solo `[a-z_]`, como lo valida el host. */
function nombreCorto(herramienta) {
  const n = String(herramienta || '').toLowerCase().replace(/^lagrange_/, '').replace(/[^a-z_]/g, '_').slice(0, 32);
  return n || 'tool';
}

function plazoMs(minutos) {
  const m = Number(minutos);
  return Number.isFinite(m) && m > 0 ? Math.round(Math.min(m, MAX_PLAZO_MIN) * 60000) : null;
}

/**
 * Corre `lterm reportar corriendo` con `datos` por stdin. Resuelve `true` si salió bien; nunca rechaza. Al vencer el tope
 * corta el árbol entero (en Windows el hijo directo es el `cmd.exe` del shell, como en `hooks/lterm.js`).
 */
function reportar(datos, { env = process.env, lanzar = spawn, matar = spawn, topeMs = TOPE_LTERM_MS } = {}) {
  return new Promise((ok) => {
    let p;
    try {
      p = lanzar('lterm', ['reportar', 'corriendo'], { shell: win, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, env });
    } catch {
      return ok(false);
    }
    let listo = false;
    const fin = (v) => { if (!listo) { listo = true; clearTimeout(tope); ok(v); } };
    const tope = setTimeout(() => {
      // Implementación S1 F5: el `taskkill` sin esperarlo (`spawnSync` frenaba el bucle del servidor MCP hasta 2 s).
      try {
        if (win && p.pid) {
          const k = matar('taskkill', ['/pid', String(p.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
          if (k && k.on) k.on('error', () => {});
          if (k && k.unref) k.unref();
        } else p.kill();
      } catch { /* nada */ }
      fin(false);
    }, topeMs);
    if (tope.unref) tope.unref();
    p.on('error', () => fin(false));
    p.on('close', (codigo) => fin(codigo === 0));
    try {
      p.stdin.on('error', () => {});
      p.stdin.end(JSON.stringify(datos));
    } catch {
      fin(false);
    }
  });
}

/**
 * Envuelve una llamada a una tool. `activo()` (el ajuste) y `plazoMin` (un número o una función, para no leer la
 * configuración en una llamada corta) se miran recién a los 3 s.
 * @param {{ herramienta: string, args?: object, llamar: () => Promise<any>, env?: object, activo?: () => boolean,
 *   plazoMin?: number|null|(() => number|null), esperaMs?: number, reportarFn?: Function }} o
 */
async function conAvisoTerminal({ herramienta, args = {}, llamar, env = process.env, activo = () => true, plazoMin = null, esperaMs = ESPERA_MS, reportarFn = reportar }) {
  if (!enPane(env)) return llamar();
  const e = {
    clave: crypto.randomBytes(6).toString('hex'),
    avisado: false,
    motor: null, via: null, modelo: null, esfuerzo: null,
    cola: Promise.resolve()
  };
  const motorDe = () => ({ motor: e.motor, via: e.via, modelo: e.modelo, esfuerzo: e.esfuerzo });
  const enviar = (evento, extra) => {
    e.cola = e.cola.then(() => reportarFn({ evento, clave: e.clave, ...extra }, { env })).catch(() => {});
  };
  e.alLanzar = ({ motor, modelo = null, esfuerzo = null } = {}) => {
    if (!motor) return;
    // El primero es directo, salvo que el plugin ya dijo que corre el respaldo (`esRespaldo`: el motor del rol no llegó
    // a lanzarse); otro motor en la misma llamada es el respaldo del anterior.
    const via = e.respaldo || (e.motor && e.motor !== motor) ? 'respaldo' : (e.via || 'directo');
    Object.assign(e, { motor: String(motor), via, modelo: modelo ? String(modelo) : null, esfuerzo: esfuerzo ? String(esfuerzo) : null });
    if (e.avisado) enviar('actualiza', motorDe());
  };
  const timer = setTimeout(() => {
    let on = false;
    try { on = activo() !== false; } catch { on = false; }
    if (!on || e.terminado) return;
    e.avisado = true;
    let plazo = null;
    try { plazo = typeof plazoMin === 'function' ? plazoMin() : plazoMin; } catch { plazo = null; }
    enviar('corre', { herramienta: nombreCorto(herramienta), objetivo: objetivoDe(args), plazo_ms: plazoMs(plazo), pid: process.pid, ...motorDe() });
  }, esperaMs);
  if (timer.unref) timer.unref();
  try {
    return await als.run(e, llamar);
  } finally {
    e.terminado = true;
    clearTimeout(timer);
    if (e.avisado) enviar('termina', {});
  }
}

/**
 * Implementación S1 F6: lo que se lance de acá en adelante en esta llamada es el respaldo (el motor del rol no llegó a
 * lanzarse: sin cupo, sin key). Fuera de una llamada envuelta, nada.
 */
function esRespaldo() {
  const e = als.getStore();
  if (e) e.respaldo = true;
}

/** Lo llaman los despachadores al lanzar un motor. Fuera de una llamada envuelta, no hace nada. Nunca lanza. */
function alLanzar(datos) {
  const e = als.getStore();
  if (!e || typeof e.alLanzar !== 'function') return;
  try { e.alLanzar(datos); } catch { /* nada */ }
}

module.exports = { ESPERA_MS, TOPE_LTERM_MS, MAX_OBJETIVO, conAvisoTerminal, alLanzar, esRespaldo, reportar, objetivoDe, nombreCorto, plazoMs, enPane };
