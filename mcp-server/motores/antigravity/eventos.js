/**
 * Lo que dice un evento `stream-json` de `agy`, para mostrar qué está haciendo mientras corre (FEAT-009, FEAT-014). Lo usa
 * el bridge (`telegram-bridge/executor.js`). BE-192 — Estaba en `fanout-tail.js`, que se retiró con `fanout`.
 */
'use strict';

const MAX_LARGO_DELTA = 300;
const MAX_LARGO_CRUDO = 200;
const MAX_LARGO_PARAM = 120;

/**
 * Nombres de parámetro que valen como "el sujeto" de una llamada a
 * herramienta, en orden de preferencia.
 *
 * A propósito es una lista de CANDIDATOS y no un mapa herramienta →
 * parámetro: de las herramientas de `agy` solo se verificó en vivo la forma
 * de `write_to_file` (`TargetFile`), así que un mapa fijo sería inventar el
 * resto. Con candidatos, una herramienta desconocida degrada a mostrar solo
 * su nombre en vez de `🔧 run_command → undefined`.
 *
 * Se excluyen a propósito los parámetros que traen payload (`CodeContent`,
 * `TargetContent`, `ReplacementContent`): son de kilobytes y volcarlos en el
 * visor sería peor que no mostrar nada.
 */
const PARAMS_INTERESANTES = [
  'TargetFile', 'AbsolutePath', 'DirectoryPath', 'SearchPath', 'FilePath',
  'CommandLine', 'Command', 'Query', 'SearchTerm', 'Url', 'Pattern'
];

function resumirHerramienta(su) {
  const nombre = su.tool_name || (su.tool_info && su.tool_info.name) || 'herramienta';
  const params = (su.tool_info && su.tool_info.parameters) || {};

  let sujeto = null;
  for (const clave of PARAMS_INTERESANTES) {
    const v = params[clave];
    if (typeof v === 'string' && v.trim()) { sujeto = v.trim(); break; }
  }

  if (!sujeto) return nombre;
  const corto = sujeto.length > MAX_LARGO_PARAM
    ? `${sujeto.slice(0, MAX_LARGO_PARAM)}…`
    : sujeto;
  return `${nombre} → ${corto}`;
}

/**
 * Proyección PURA y sin estado de un evento NDJSON a algo mostrable.
 * Devuelve `null` cuando no hay nada que mostrar.
 *
 * Lo que NO hace, deliberadamente: acumular. `agy` parte la prosa en
 * `text_delta` a mitad de palabra, y la tentación es juntarlos acá hasta que
 * el paso cierre con `state: "DONE"`. Una auditoría adversarial del plan
 * (2026-09-09) mostró por qué sería un error: si a un subagente lo matan
 * (FEAT-012), su paso en curso nunca recibe el `DONE` y todo lo acumulado se
 * perdería sin mostrarse jamás; y un paso largo dejaría la vista congelada
 * hasta terminar. Se emite todo, siempre, apenas llega; unir es trabajo de
 * quien pinta, que además ya tiene estado propio por tarea.
 *
 * @returns {{tipo: string, stepIndex: number|null, texto: string}|null}
 */
function interpretarEvento(cruda) {
  let ev;
  try {
    ev = JSON.parse(cruda);
  } catch {
    return { tipo: 'raro', stepIndex: null, texto: String(cruda).slice(0, MAX_LARGO_CRUDO) };
  }

  switch (ev.event) {
    case 'init': {
      const cid = ev.conversation_id || (ev.init && ev.init.conversation_id);
      return { tipo: 'inicio', stepIndex: null, texto: `iniciado${cid ? ` (${String(cid).slice(0, 8)})` : ''}` };
    }

    case 'step_update': {
      const su = ev.step_update || {};
      const stepIndex = typeof su.step_index === 'number' ? su.step_index : null;

      if (su.step_type === 'tool') {
        // Solo el ACTIVE: es cuando querés enterarte de que arrancó algo que
        // puede tardar. El DONE del mismo paso repetiría la misma línea.
        if (su.state && su.state !== 'ACTIVE') return null;
        return { tipo: 'tool', stepIndex, texto: resumirHerramienta(su) };
      }

      // Cualquier otro step_type que no sea la respuesta del agente (el eco
      // del prompt del usuario, por ejemplo) no aporta nada al visor.
      if (su.step_type && su.step_type !== 'agent_response') return null;

      const delta = su.text_delta || su.delta || su.text;
      // Un `agent_response` puede cerrar en DONE sin texto: es el paso de
      // "pensamiento", con usage y duración pero nada que leer.
      if (!delta) return null;
      return { tipo: 'prosa', stepIndex, texto: String(delta) };
    }

    case 'result': {
      const r = ev.result || {};
      const ok = r.status === 'SUCCESS' && !r.error;
      const dur = typeof r.duration_seconds === 'number' ? ` ${r.duration_seconds.toFixed(1)}s` : '';
      return {
        tipo: ok ? 'fin-ok' : 'fin-error',
        stepIndex: null,
        texto: `terminado${dur}${r.error ? ` — ${String(r.error).slice(0, MAX_LARGO_DELTA)}` : ''}`
      };
    }

    default:
      return { tipo: 'raro', stepIndex: null, texto: `evento: ${ev.event || '(sin campo event)'}` };
  }
}

module.exports = { interpretarEvento };
