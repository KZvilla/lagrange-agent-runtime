/**
 * BE-178 — El footer de `agy_plan` invita a retomar el hilo en `agy_run`, y el
 * label `(thread total)` también aplica a `continue_session`.
 *
 * BE-185 — Sin el contenedor de solo lectura (3.0.0): ya no hay hilos que vivan en
 * un volumen Docker, así que `agy_run` no consulta su registro (`hilos.json`) y el
 * footer no tiene la variante del contenedor.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer, removeFixture } = require('./lib/mcp-client');
const { check, group, report } = require('./lib/assert');
const hilosAgy = require('../mcp-server/lib/hilos-agy.js');

const texto = (r) => (((r.result || {}).content || [])[0] || {}).text || '';
const esError = (r) => Boolean(r.result && r.result.isError);
const lanzamientos = (capture) => fs.readFileSync(capture, 'utf8').split('\n').filter(Boolean)
  .map((l) => JSON.parse(l)).filter((c) => c.args && !c.event);

async function conServidor(env, fn) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-run-hilos-'));
  const captureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-run-hilos-cap-'));
  const capture = path.join(captureDir, 'capture.jsonl');
  fs.writeFileSync(capture, '');
  const server = startServer({ cwd, captureFile: capture, env });
  try {
    await server.initialize();
    await fn({ server, capture, cwd });
  } finally {
    await server.stop();
    removeFixture(cwd);
    removeFixture(captureDir);
  }
}

async function main() {
  await group('BE-178: footer de agy_plan', () => {
    const host = hilosAgy.lineaDeHiloDePlan({ conversationId: 'abc', pie: 'Isolation: host — agy corre en el host' });
    const cons = hilosAgy.lineaDeHiloDePlan({ conversationId: 'abc', modoConsulta: true });
    check('invita a agy_run', /to `run` to begin execution/.test(host), host);
    // BE-185 — Un pie viejo que diga «container» ya no cambia nada: no hay hilos que vivan en un volumen.
    const viejo = hilosAgy.lineaDeHiloDePlan({ conversationId: 'abc', pie: 'Isolation: container `ro-1`' });
    check('sin la variante del contenedor', viejo === host && !/this thread lives in the container/.test(viejo), viejo);
    check('consulta pide follow-up', /ask a follow-up/.test(cons), cons);
    check('sin id no hay línea', hilosAgy.lineaDeHiloDePlan({ conversationId: null }) === '');
  });

  await group('BE-185: agy_run ya no consulta el registro de hilos del contenedor', () => {
    const index = fs.readFileSync(path.join(__dirname, '..', 'mcp-server', 'index.js'), 'utf8');
    check('sin crearRegistroHilos ni el rechazo de BE-178', !/crearRegistroHilos/.test(index) && !/nació en el contenedor de solo lectura/.test(index));
  });

  await group('BE-178: continue_session marca los tokens como del hilo', async () => {
    const uso = path.join(os.tmpdir(), `agy-run-hilos-uso-${process.pid}.json`);
    fs.writeFileSync(uso, '{}');
    try {
      await conServidor({ STUB_USAGE: '1', LAGRANGE_USAGE_FILE: uso }, async ({ server }) => {
        const r = await server.callTool('agy_run', { prompt: 'x', continue_session: true });
        check('corre', !esError(r), texto(r).slice(0, 300));
        check('label thread total', /\(thread total\)/.test(texto(r)), texto(r).slice(-700));
      });
    } finally {
      try { fs.rmSync(uso, { force: true }); } catch {}
    }
  });

  await group('BE-178: la documentación no repite el default high', () => {
    const agente = fs.readFileSync(path.join(__dirname, '..', 'agents', 'agy.md'), 'utf8');
    const opencode = fs.readFileSync(path.join(__dirname, '..', '.opencode', 'agents', 'lagrange.md'), 'utf8');
    check('agents/agy.md', !/usually\s+`"?high"?`/.test(agente));
    check('.opencode/agents/lagrange.md', !/usually\s+`"?high"?`/.test(opencode));
  });

  return report();
}

main().then(ok => process.exit(ok ? 0 : 1)).catch(err => {
  console.error(err);
  process.exit(1);
});
