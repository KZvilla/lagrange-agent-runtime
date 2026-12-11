/**
 * SEC-021 — De dónde sale lo que se recuerda: cada motor informa las tools que usó el turno, y el diario de un alma trae
 * la procedencia completa de cada cambio de memoria. (La cuarentena de los agentes se retiró con ellos en 4.0.0, BE-192;
 * la de las almas la cubren las suites de FEAT-237.)
 *
 * Nunca lanza agy ni claude reales: `execFile` se parchea (para `agy agents`) y los ejecutores son dobles.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

const execFileReal = cp.execFile;
cp.execFile = function (_bin, _args, _opts, cb) {
  if (/taskkill/i.test(String(_bin))) return execFileReal.apply(this, arguments);
  const responder = typeof _opts === 'function' ? _opts : cb;
  setImmediate(() => responder(null, 'lagrange-alma\nlector\n', ''));
  return { on() {} };
};

const { check, group, report } = require('./lib/assert');
const antigravity = require('../mcp-server/motores/antigravity.js');
const claude = require('../mcp-server/motores/claude.js');
const { crearAcumuladorStream } = require('../mcp-server/agy-stream.js');
const charla = require('../mcp-server/almas/charla.js');
const diario = require('../mcp-server/almas/diario.js');
const semilla = require('../mcp-server/almas/semilla.js');

const valorDe = (argv, flag) => argv[argv.indexOf(flag) + 1];

async function main() {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'lagrange-sec021-'));
  const home = path.join(raiz, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  try {
    await group('los motores informan las tools del turno', () => {
      const a = crearAcumuladorStream();
      a.onLine(JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state: 'DONE', tool_name: 'search_web' } }));
      a.onLine(JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_info: { name: 'view_file' } } }));
      a.onLine(JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE' } }));
      a.onLine(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'ok' } }));
      const h = a.resultado().herramientas;
      check('el acumulador junta todos los pasos, también los que cierran en DONE', h.includes('search_web') && h.includes('view_file') && h.includes('herramienta'), JSON.stringify(h));
      check('agy en json: herramientas null', antigravity.interpretar({ success: true, data: { response: 'x' } }).herramientas === null);
      check('agy en stream: la lista', JSON.stringify(antigravity.interpretar({ success: true, data: { response: 'x', herramientas: ['view_file'] } }).herramientas) === '["view_file"]');
      const eventos = [
        { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read' }] } },
        { type: 'result', subtype: 'success', is_error: false, result: 'ok' }
      ];
      check('claude: las tools de los tool_use', JSON.stringify(claude.interpretar({ eventos }).herramientas) === '["Read"]');
    });

    await group('almas: el diario trae la procedencia completa', async () => {
      const env = { LAGRANGE_ALMAS_DIR: path.join(raiz, 'almas') };
      semilla.sembrar('alya', { name: 'Alya', description: 'Estudiante', personality: 'Tsundere', language: 'es' }, { env });
      const cl = async (spec) => {
        const id = valorDe(spec.argv, '--session-id');
        return { success: true, lanzado: true, codigo: 0, eventos: [
          { type: 'system', subtype: 'init', session_id: id, tools: [] },
          { type: 'result', subtype: 'success', is_error: false, result: 'Hola.\n<alma>\nrecordar: le gusta el té\n</alma>', session_id: id,
            modelUsage: { 'claude-sonnet-5': { inputTokens: 1, outputTokens: 1, canonicalModel: 'claude-sonnet-5' } } }
        ] };
      };
      const r = await charla.charlar({
        clave: 'alya', texto: 'hola', agyBin: 'agy', ejecutar: async () => { throw new Error('no'); }, ejecutarClaude: cl, homeDir: home, env,
        contextoMotor: { config: { motores: { roles: { alma: { motor: 'claude', modelo: 'sonnet' } } } }, bin: 'x', env: {}, leerSondas: async () => ({ ok: true }) }
      });
      const lineas = diario.ultimas('alya', 10, env);
      const op = lineas.find((l) => l.tipo === 'memoria:agregar');
      check('la operación de memoria trae motor, modelo real, hilo y red', r.ok && op && op.motor === 'claude' && op.modelo_real === 'claude-sonnet-5' && op.hilo === r.hilo && op.red === 'no', JSON.stringify(op));
    });
  } finally {
    try { fs.rmSync(raiz, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); } catch {}
  }
  report();
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
