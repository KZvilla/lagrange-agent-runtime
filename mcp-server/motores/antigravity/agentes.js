/**
 * FEAT-018 — Los agentes instalados en Antigravity (`~/.gemini/config/agents/<nombre>/agent.md`): dónde viven, si agy
 * los resuelve y qué tools declaran. Lo usan `run` con `agent`, el agente de las almas, el del `/plan` y las sondas.
 * BE-192 — El registro de agentes persistidos (`antigravity-agents.json`) y los casts se retiraron en 4.0.0.
 *
 * El frontmatter `tools:` de un `agent.md` es el unico enforcement duro verificado: las tools nativas que no estan
 * listadas directamente no existen para el agente.
 *
 * Advertencia central de este modulo: `agy --agent <nombre-inexistente>` NO falla. Corre con el agente por defecto y
 * las tools completas. Verificado el 2026-09-10. Por eso `verificarResuelve()` no es opcional antes de lanzar con un
 * agente de solo lectura.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { opcionesDeAgy } = require('./opciones.js');

/**
 * Inventario nativo observado (built-in `code-writer` de agy, 2026-09-10).
 * Lo que no esta aca no se puede pedir.
 */
const TOOLS_LECTURA = [
  'view_file',
  'list_dir',
  'grep_search',
  'find_by_name',
  'read_url_content',
  'search_web',
  'send_message',
  'manage_task'
];

const TOOLS_ESCRITURA = [
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'notebook_edit',
  'run_command'
];

function dirAgentesAgy(homeDir = os.homedir()) {
  return path.join(homeDir, '.gemini', 'config', 'agents');
}

/** Un nombre de agente es un segmento de path: nunca puede escaparse del directorio. */
function nombreValido(nombre) {
  return typeof nombre === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(nombre);
}

/**
 * Le pregunta a agy que agentes resuelve de verdad. Es la unica fuente
 * confiable: el registro del plugin dice que *deberia* existir, `agy agents`
 * dice que existe.
 *
 * Los agentes con `hidden: true` (como el built-in `code-writer`) no aparecen
 * aca, lo cual esta bien: tampoco los casteamos.
 */
function agentesResueltos(agyBin, opciones = {}) {
  return new Promise(resolve => {
    const opcionesExec = { timeout: opciones.timeoutMs || 10000, encoding: 'utf8' };
    if (opciones.signal) opcionesExec.signal = opciones.signal;
    execFile(agyBin, ['agents'], opcionesDeAgy(opcionesExec), (err, stdout) => {
      // Una salida parcial tras timeout/error no es un inventario confiable.
      if (err) return resolve({ ok: false, agentes: [], motivo: err.message });
      const agentes = String(stdout || '')
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(Boolean)
        // La salida es una lista de nombres a secas; cualquier linea decorativa
        // que agy agregue en el futuro no pasa este filtro y no se confunde
        // con un agente.
        .filter(l => nombreValido(l));
      return resolve({ ok: true, agentes });
    });
  });
}

/**
 * El guardarrail contra el fail-open. Devuelve `{ ok }` y, cuando falla, un
 * motivo que se le pueda mostrar al usuario tal cual.
 */
async function verificarResuelve(nombre, agyBin, opciones = {}) {
  const que = opciones.que || 'el lanzamiento';
  const res = await agentesResueltos(agyBin, opciones);
  if (!res.ok) {
    return {
      ok: false,
      motivo: `no se pudo consultar \`agy agents\` (${res.motivo}). Se aborta ${que}: `
        + '`--agent` falla abierto y correr sin verificar entregaria un agente con escritura completa.'
    };
  }
  if (!res.agentes.includes(nombre)) {
    return {
      ok: false,
      motivo: `Antigravity no resuelve el agente "${nombre}". `
        + `Agentes disponibles: ${res.agentes.length ? res.agentes.join(', ') : '(ninguno)'}. `
        + (opciones.sugerencia || 'El registro de agentes nuevos se retiró en 4.0.0.')
    };
  }
  return { ok: true };
}

/**
 * FEAT-183 — El `tools:` declarado por un agente instalado, o `null` si no se
 * puede leer. No hay parser YAML: el `agent.md` que escribe Lagrange usa una
 * lista simple (`    - nombre`) y eso es lo que se interpreta. Cualquier forma
 * que no se entienda devuelve `null` y el llamador reporta `unknown`.
 */
function leerToolsDeAgente(nombre, homeDir = os.homedir()) {
  if (!nombreValido(nombre)) return null;
  const ruta = path.join(dirAgentesAgy(homeDir), nombre, 'agent.md');
  let crudo;
  try { crudo = fs.readFileSync(ruta, 'utf8'); } catch { return null; }
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(crudo);
  if (!front) return null;
  const tools = [];
  let enTools = false;
  for (const linea of front[1].split(/\r?\n/)) {
    if (/^tools:\s*/.test(linea)) {
      enTools = true;
      const inline = /\[(.*)\]/.exec(linea);
      if (inline) {
        for (const t of inline[1].split(',')) {
          const n = t.trim().replace(/^['"]|['"]$/g, '');
          if (n) tools.push(n);
        }
      }
      continue;
    }
    if (!enTools) continue;
    const m = /^\s*-\s*([a-zA-Z0-9_-]+)\s*$/.exec(linea);
    if (m) tools.push(m[1]);
    else if (/^\S/.test(linea)) enTools = false;
  }
  return tools;
}

/**
 * FEAT-183 — `read-only`, `read/write` o `unknown` a partir del `tools:` del
 * agente. `run_command` cuenta como escritura: por la shell se llega a todo.
 */
function clasificarAgente(nombre, homeDir = os.homedir()) {
  const tools = leerToolsDeAgente(nombre, homeDir);
  if (!tools) return 'unknown';
  if (tools.some(t => TOOLS_ESCRITURA.includes(t))) return 'read/write';
  return 'read-only';
}

module.exports = {
  TOOLS_LECTURA,
  TOOLS_ESCRITURA,
  dirAgentesAgy,
  nombreValido,
  agentesResueltos,
  verificarResuelve,
  leerToolsDeAgente,
  clasificarAgente
};
