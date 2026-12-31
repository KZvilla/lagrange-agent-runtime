'use strict';

/**
 * FEAT-268 S4 — `plan`, `review` y `audit` dentro de agy (`LAGRANGE_HOST=agy`), siempre por OpenCode Go.
 *
 * Con `agy_motores_en_agy` prendido (apagado de fábrica, solo global), agy las ve además de su lista blanca de FEAT-196.
 * Nunca lanzan agy: el motor se fija acá, y un `engine` explícito de API no tiene respaldo (`motores/respaldo.js`).
 *
 *   - `preparar`: los argumentos de la llamada, ya revisados, o el error. Puro, con los nombres internos de las tools.
 *   - `paraAgy`: cómo se publican en `tools/list`. Trabaja con los nombres públicos.
 *   - `conTurno`: una corrida por vez entre todos los agy abiertos.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { conLock, escribirAtomico } = require('../almas/archivos.js');

const MOTOR = 'opencode-go';
/** Nombre interno → público y su argumento principal. */
const TOOLS = Object.freeze({
  agy_plan: { publico: 'plan', principal: 'task' },
  agy_review: { publico: 'review', principal: 'review_target' },
  agy_audit: { publico: 'audit', principal: 'target' }
});

/** Lo que agy espera por una tool MCP, en segundos: lo escribe el instalador junto a `timeoutSeconds`. */
const VARIABLE_PLAZO = 'LAGRANGE_PLAZO_MCP_S';
const PLAZO_MINIMO_S = 300;
/** Entre el tope de Go y el corte de agy: la instantánea antes y la respuesta después. */
const MARGEN_MIN = 3;
/** El turno vence bien después de que el bucle de Go cortó solo: es para un pid reusado, no para una corrida larga. */
const GRACIA_TURNO_MS = 10 * 60 * 1000;

const COMO_INSTALAR = 'corré `npm run agy:plugin -- --mcp` desde el plugin de Lagrange y reiniciá agy';

/** El plazo que dice la marca, en segundos, o `null` si falta o no sirve. */
function leerPlazo(valor) {
  const t = String(valor ?? '').trim();
  const n = /^\d{1,6}$/.test(t) ? Number(t) : NaN;
  return n >= PLAZO_MINIMO_S ? n : null;
}

const topeMinutos = (plazoS) => Math.floor(plazoS / 60) - MARGEN_MIN;

/** Con unidad en Windows: `\carpeta` y `/carpeta` son de la unidad en la que esté el proceso. */
function esAbsoluta(ruta, platform = process.platform) {
  return platform === 'win32' ? /^(?:[a-z]:[\\/]|\\\\[^\\/]|\/\/[^\\/])/i.test(ruta) : ruta.startsWith('/');
}

/**
 * Los argumentos con que corre la tool, o `{ error }`, siempre antes de lanzar. `plazoS` sale de `leerPlazo`;
 * `plazoDeFabrica(cwd)` da los minutos que usaría la tool en esa carpeta sin `timeout_minutes`.
 */
function preparar(name, args, { plazoS, plazoDeFabrica, platform = process.platform }) {
  const { publico } = TOOLS[name];
  const no = (motivo) => ({ error: `${publico}: ${motivo} No se lanzó nada.` });
  const vino = (k) => args[k] !== undefined && args[k] !== null;

  if (vino('engine') && args.engine !== MOTOR) return no(`dentro de agy corre solo con ${MOTOR}, y pediste engine "${args.engine}".`);
  if (vino('pedido')) return no('dentro de agy no recoge pedidos: los de la cola se recogen con `audit_queue` (`action: "collect"`).');
  if (vino('conversation_id')) return no('OpenCode Go corre de una vez y no retoma conversaciones: sacá conversation_id.');
  // Ignorarlo callado podría mandar afuera un archivo que quien llama quiso excluir.
  if (vino('permissions')) return no('dentro de agy no se pasan permisos por llamada: rigen los de la configuración de Lagrange, con sus deny_paths.');

  const cwd = typeof args.cwd === 'string' ? args.cwd.trim() : '';
  if (!cwd || !esAbsoluta(cwd, platform)) return no('falta `cwd` con la ruta absoluta del proyecto: sin ella podría salir el código de otra carpeta.');

  if (!plazoS) return no(`agy cortaría la llamada a los 3 minutos, porque su configuración de Lagrange es anterior a esta función: ${COMO_INSTALAR}.`);
  const tope = topeMinutos(plazoS);
  if (vino('timeout_minutes') && !(Number.isInteger(args.timeout_minutes) && args.timeout_minutes >= 1 && args.timeout_minutes <= tope)) {
    return no(`timeout_minutes tiene que ser un entero entre 1 y ${tope} dentro de agy; recibido: ${JSON.stringify(args.timeout_minutes)}.`);
  }
  const { esperar_segundos: _espera, session_id: _sesion, pedido: _p, conversation_id: _c, permissions: _pe, ...resto } = args;
  return { args: { ...resto, engine: MOTOR, cwd, timeout_minutes: vino('timeout_minutes') ? args.timeout_minutes : Math.min(plazoDeFabrica(cwd), tope) } };
}

// --- Cómo se publican ------------------------------------------------------------------------------------------

const COMUN = 'It runs on OpenCode Go, never on agy, with read-only tools over a snapshot of the repository in `cwd` '
  + '(gitignored and denied files left out). It spends the user\'s OpenCode Go quota and can take over 20 minutes, one run at a time: '
  + 'use it only when the user asks for it.';
const DESCRIPCIONES = Object.freeze({
  plan: `Ask another model for an implementation plan of this project or, with mode "consultation", for a short second opinion. ${COMUN}`,
  review: `Ask another model for a code review of recent changes or specific files. ${COMUN}`,
  audit: `Ask another model for a skeptical, evidence-based audit: an implementation against its plan, or a plan against the code. Pass the plan text inline. ${COMUN}`
});
const NO_SE_OFRECEN = new Set(['engine', 'request_id', 'wait_seconds', 'conversation_id', 'session_id', 'permissions']);

/** La definición pública de una de las tres, como la ve agy. */
function paraAgy(tool) {
  const def = Object.values(TOOLS).find((t) => t.publico === tool.name);
  if (!def) return tool;
  const props = Object.fromEntries(Object.entries(tool.inputSchema.properties || {}).filter(([k]) => !NO_SE_OFRECEN.has(k)));
  return {
    ...tool,
    description: DESCRIPCIONES[tool.name],
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        ...props,
        model: { type: 'string', description: 'A chat model of the OpenCode Go plan. Omit it to use the configured one.' },
        effort: { type: 'string', enum: ['low', 'medium', 'high'], description: 'Reasoning effort. Omit it to use the configured one.' },
        timeout_minutes: { type: 'integer', description: 'Timeout in minutes, below the time agy waits for a tool (27 with the default installation).' },
        cwd: { type: 'string', description: 'Required: absolute path of the project to read. It must be a git repository.' }
      },
      required: [def.principal, 'cwd']
    }
  };
}

// --- El turno --------------------------------------------------------------------------------------------------

const rutaTurno = (homeDir = os.homedir()) => path.join(homeDir, '.claude', 'lagrange-agy-go.json');

function vive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

/** Los turnos que tiene este proceso: si no pudo soltar uno, el próximo pedido lo reconoce como suelto. */
const propios = new Set();

function leerTurno(ruta) {
  try {
    const t = JSON.parse(fs.readFileSync(ruta, 'utf8'));
    return t && typeof t === 'object' && typeof t.token === 'string' ? t : null;
  } catch { return null; }
}

function ocupado(t, ahora) {
  if (!t || !(t.venceMs > ahora)) return false;
  return t.pid === process.pid ? propios.has(t.token) : vive(t.pid);
}

/** Toma el turno: `{ token }` o `{ de }` con el que está corriendo. Lanza si el archivo no se puede escribir. */
function tomar({ ruta, herramienta, minutos, ahora }) {
  return conLock(ruta, () => {
    const actual = leerTurno(ruta);
    if (ocupado(actual, ahora)) return { de: actual };
    const token = crypto.randomUUID();
    escribirAtomico(ruta, `${JSON.stringify({ token, pid: process.pid, desde: new Date(ahora).toISOString(), herramienta, venceMs: ahora + minutos * 60 * 1000 + GRACIA_TURNO_MS })}\n`);
    propios.add(token);
    return { token };
  });
}

function soltar(ruta, token) {
  propios.delete(token);
  try {
    conLock(ruta, () => { if (leerTurno(ruta)?.token === token) fs.unlinkSync(ruta); });
  } catch { /* Lo reconoce suelto este proceso, o cualquiera cuando este termine. */ }
}

const hora = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? 'hace un rato' : `las ${d.toTimeString().slice(0, 5)}`; };

/** Corre `fn` con el turno tomado. Ocupado, o sin poder anotarlo, devuelve un error sin correrla. */
async function conTurno({ name, minutos, ruta = rutaTurno(), ahora = Date.now() }, fn) {
  const { publico } = TOOLS[name];
  const error = (t) => ({ isError: true, content: [{ type: 'text', text: `${publico}: ${t} No se lanzó nada.` }] });
  let turno;
  try {
    turno = tomar({ ruta, herramienta: publico, minutos, ahora });
  } catch (err) {
    return error(`no se pudo anotar el turno de OpenCode Go en ${path.basename(ruta)} (${err.code || err.message}).`);
  }
  if (turno.de) {
    return error(`ya hay una corrida de OpenCode Go pedida desde agy (${turno.de.herramienta}, desde ${hora(turno.de.desde)}), y va una por vez. `
      + 'Esperá a que termine; si la cancelaste en agy, puede seguir hasta su plazo.');
  }
  try { return await fn(); } finally { soltar(ruta, turno.token); }
}

module.exports = { MOTOR, TOOLS, VARIABLE_PLAZO, GRACIA_TURNO_MS, leerPlazo, topeMinutos, esAbsoluta, preparar, paraAgy, rutaTurno, conTurno };
