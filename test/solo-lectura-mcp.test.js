/**
 * SEC-020 — Dónde corren agy_plan / agy_review / agy_audit, vistos desde el servidor MCP real, con agy stubbeado.
 *
 * BE-185 — El contenedor de solo lectura se retiró en 3.0.0 (reinyectaba el token OAuth de agy):
 *   - sin isolation → agy en el host, y el pie lo dice;
 *   - isolation "container" (o cualquier otro que no sea "host") → error claro y agy NO se lanza;
 *   - isolation "host" → igual que sin él;
 *   - el catálogo ya no ofrece isolation.
 * Lo de los motores por API (DeepSeek, OpenCode Go) sigue igual.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer, removeFixture } = require('./lib/mcp-client');
const { check, group, report } = require('./lib/assert');

const texto = (r) => (((r.result || {}).content || [])[0] || {}).text || '';
const esError = (r) => Boolean(r.result && r.result.isError);
const lanzamientos = (capture) => fs.readFileSync(capture, 'utf8').split('\n').filter(Boolean)
  .map((l) => JSON.parse(l)).filter((c) => c.args && !c.event);

async function conServidor(env, fn) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ro-mcp-cwd-'));
  const capture = path.join(cwd, 'capture.jsonl');
  fs.writeFileSync(capture, '');
  const previo = {};
  for (const [k, v] of Object.entries(env)) { previo[k] = process.env[k]; process.env[k] = v; }
  const server = startServer({ cwd, captureFile: capture });
  try {
    await server.initialize();
    await fn(server, capture, cwd);
  } finally {
    await server.stop();
    for (const [k, v] of Object.entries(previo)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    removeFixture(cwd);
  }
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ro-mcp-estado-'));
  const base = {};
  try {
    await group('BE-185 — sin isolation: agy en el host', async () => {
      await conServidor(base, async (server, capture) => {
        const r = await server.callTool('agy_plan', { task: 'x' });
        const t = texto(r);
        check('corre (en el host, stub)', !esError(r) && lanzamientos(capture).length === 1, t.slice(0, 300));
        check('sin aviso arriba (ya no hay contenedor del que degradar)', !t.startsWith('⚠️'), t.slice(0, 200));
        check('el pie dice que corrió en el host', t.includes('Isolation: host — agy corre en el host'), t.slice(-400));
        check('el modo no se presenta como contenido', t.includes('(no edits requested, not enforced)'));
        // BE-090 — La etiqueta dice que es el modo de agy, no el audit_mode.
        check('el pie lo llama "Agy mode"', t.includes('Agy mode: `plan`'), t.slice(-400));
      });
    });

    await group('BE-185 — isolation "container": error claro, nada lanzado', async () => {
      await conServidor(base, async (server, capture) => {
        for (const [tool, args] of [['agy_audit', { target: 'git diff' }], ['agy_review', { review_target: 'git diff' }], ['agy_plan', { task: 'x' }]]) {
          const r = await server.callTool(tool, { ...args, isolation: 'container' });
          check(`${tool}: error que dice que se retiró`, esError(r) && /se retiró en 3\.0\.0/.test(texto(r)), texto(r).slice(0, 300));
        }
        check('agy no se lanzó', lanzamientos(capture).length === 0);
      });
    });

    await group('isolation "host" pedido: corre en el host', async () => {
      await conServidor(base, async (server, capture) => {
        const r = await server.callTool('agy_audit', { target: 'git diff', isolation: 'host' });
        check('corre en el host', !esError(r) && lanzamientos(capture).length === 1, texto(r).slice(0, 300));
        check('y lo dice', texto(r).includes('Isolation: host'));
        // BE-090 — Arriba el audit_mode ("Mode 1"); abajo el modo de agy, con otra etiqueta.
        check('el encabezado sigue con Mode 1 — Implementation vs. Plan', texto(r).includes('Mode 1 — Implementation vs. Plan'));
        check('el pie dice "Agy mode: `plan`" y ya no "| Mode: `"', texto(r).includes('Agy mode: `plan`') && !texto(r).includes('| Mode: `'), texto(r).slice(-400));
      });
    });

    await group('BE-185 — el catálogo ya no expone isolation', async () => {
      await conServidor(base, async (server) => {
        const tools = (((await server.listTools()).result || {}).tools || []);
        for (const nombre of ['plan', 'review', 'audit', 'research']) {
          const t = tools.find((x) => x.name === nombre);
          check(`${nombre}: sin isolation`, t && !t.inputSchema.properties.isolation);
        }
      });
    });

    await group('BE-180 — agy_plan con ventana vieja refresca /usage y arranca', async () => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ro-mcp-be180-'));
      try {
        const usage = path.join(home, 'antigravity-usage.json');
        const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'cuota-usage', 'usage.json'), 'utf8'));
        fixture.command.data.groups.push({
          name: 'Gemini 4 Argon',
          description: 'For paid Pro plans, Argon quota is separate.',
          buckets: [{ window: 'weekly', remaining_fraction: 0.9, reset_time: new Date(Date.now() + 7 * 24 * 3600_000).toISOString() }]
        });
        const fixtureFile = path.join(home, 'usage-fixture.json');
        fs.writeFileSync(fixtureFile, JSON.stringify(fixture));
        fs.writeFileSync(usage, JSON.stringify({
          fallback: { cuotaPorGrupo: { argon: { hasta: new Date(Date.now() + 6 * 3600_000).toISOString(), visto_en: new Date().toISOString(), fuente: 'agy-error' } } }
        }));
        await conServidor({
          ...base, LAGRANGE_USAGE_FILE: usage,
          STUB_USAGE_JSON: fixtureFile, LAGRANGE_SIN_REFRESCO_CUOTA: '0'
        }, async (server, capture) => {
          const r = await server.callTool('agy_plan', { task: 'x', mode: 'consultation', model: 'gemini-4-argon-medium', isolation: 'host' });
          const t = texto(r);
          check('no devuelve el preflight y arranca', !esError(r) && /Antigravity Second Opinion/.test(t), t.slice(0, 400));
          check('lanzó agy una vez', lanzamientos(capture).length === 1, JSON.stringify(lanzamientos(capture).map((x) => x.args).slice(0, 2)));
          const despues = JSON.parse(fs.readFileSync(usage, 'utf8'));
          check('la ventana de argon se borró', !(despues.fallback && despues.fallback.cuotaPorGrupo && despues.fallback.cuotaPorGrupo.argon), JSON.stringify(despues.fallback));
          check('guardó la captura', Boolean(despues.cuota && despues.cuota.antigravity && despues.cuota.antigravity.grupos.argon), JSON.stringify(despues.cuota));
        });
      } finally {
        removeFixture(home);
      }
    });

    // FEAT-167 — DeepSeek de suplente y a pedido. Sin red: el `.env` que lee es uno
    // vacío (TELEGRAM_BRIDGE_ENV_FILE), así que nunca hay key ni llamada real.
    const homeDs = fs.mkdtempSync(path.join(os.tmpdir(), 'ro-mcp-home-ds-'));
    const envVacio = path.join(homeDs, 'vacio.env');
    fs.writeFileSync(envVacio, '');
    fs.mkdirSync(path.join(homeDs, '.claude'), { recursive: true });
    const conDs = { ...base, TELEGRAM_BRIDGE_ENV_FILE: envVacio, HOME: homeDs, USERPROFILE: homeDs };
    const configGlobal = (datos) => fs.writeFileSync(path.join(homeDs, '.claude', 'antigravity.json'), JSON.stringify(datos));
    const CUOTA_AGY = 'Antigravity error: "Individual quota reached. Resets in 1h0m0s.". AGY_ERROR: {"status":"RESOURCE_EXHAUSTED","error_code":429}';

    await group('FEAT-167 — fallback_agy "deepseek": agy sin cuota → DeepSeek', async () => {
      configGlobal({ fallback_agy: 'deepseek' });
      await conServidor({ ...conDs, STUB_FAIL_STDERR: CUOTA_AGY }, async (server, capture) => {
        const r = await server.callTool('agy_audit', { target: 'git diff', audit_mode: 'plan' });
        const t = texto(r);
        check('agy se intentó una vez', lanzamientos(capture).length === 1, String(lanzamientos(capture).length));
        check('cayó a DeepSeek y lo dice', /Fallback: DeepSeek \(agy sin cuota/.test(t), t.slice(0, 400));
        check('sin key: error de DeepSeek con el motivo, sin instantánea', esError(r) && /Error with DeepSeek/.test(t) && /DEEPSEEK_API_KEY/.test(t) && /no snapshot was built; nothing was sent/.test(t), t.slice(0, 600));
        check('el pie del intento de agy queda', /Before: agy could not run — Isolation: host/.test(t), t.slice(-600));
        const r2 = await server.callTool('agy_review', { review_target: 'x' });
        check('con la ventana abierta, la siguiente ni lanza agy', lanzamientos(capture).length === 1 && /Fallback: DeepSeek/.test(texto(r2)), texto(r2).slice(0, 300));
        // FEAT-179 — Un hilo retomado no cambia de motor; con la ventana abierta, en vez de esperar el error de agy falla antes de lanzar.
        const r3 = await server.callTool('agy_plan', { task: 'x', conversation_id: 'hilo-de-agy' });
        check('con conversation_id no hay fallback: error rápido de agy, sin DeepSeek', lanzamientos(capture).length === 1 && esError(r3) && /El hilo usa/.test(texto(r3)) && !/DeepSeek/.test(texto(r3)), texto(r3).slice(0, 300));
      });
    });

    await group('FEAT-206 — un rol de lectura en Go que no puede cae a su respaldo', async () => {
      const rolEnGo = { motores: { cuentas: {}, roles: { audit: { motor: 'opencode-go', modelo: 'deepseek-v4.1-flash', esfuerzo: 'low' } } } };
      fs.rmSync(path.join(homeDs, '.claude', 'antigravity-usage.json'), { force: true });
      configGlobal({ ...rolEnGo, fallback_agy: 'deepseek' });
      await conServidor(conDs, async (server, capture) => {
        const r = await server.callTool('agy_audit', { target: 'git diff' });
        const t = texto(r);
        check('a DeepSeek: agy no se lanzó', lanzamientos(capture).length === 0, String(lanzamientos(capture).length));
        check('el pie dice Fallback: DeepSeek y por qué no pudo Go', /Fallback: DeepSeek \(OpenCode Go [^)]+\)/.test(t), t.slice(0, 600));
        check('y qué rol no pudo antes', /Before: Role: motores\.roles\.audit → opencode-go could not run/.test(t), t.slice(-800));
      });
      configGlobal({ ...rolEnGo, fallback_agy: 'antigravity' });
      await conServidor(conDs, async (server, capture) => {
        const r = await server.callTool('agy_audit', { target: 'git diff' });
        const t = texto(r);
        check('a agy: se lanzó una vez', lanzamientos(capture).length === 1, String(lanzamientos(capture).length));
        check('el pie dice Fallback: Antigravity', !esError(r) && /Fallback: Antigravity \(OpenCode Go [^)]+\)/.test(t), t.slice(0, 600));
      });
      configGlobal({ ...rolEnGo, fallback_agy: 'opencode-go' });
      await conServidor(conDs, async (server, capture) => {
        const r = await server.callTool('agy_audit', { target: 'git diff', engine: 'deepseek' });
        const t = texto(r);
        check('engine de API explícito: no cae', esError(r) && !/Fallback:/.test(t) && lanzamientos(capture).length === 0, t.slice(0, 400));
      });
      configGlobal({ ...rolEnGo, fallback_agy: null });
      await conServidor(conDs, async (server, capture) => {
        const r = await server.callTool('agy_audit', { target: 'git diff' });
        const t = texto(r);
        check('sin respaldo: falla con Go, sin agy ni instantánea', esError(r) && !/Fallback:/.test(t) && lanzamientos(capture).length === 0, t.slice(0, 400));
      });
    });

    await group('FEAT-167 — sin fallback deepseek, todo como antes', async () => {
      configGlobal({});
      // FEAT-179 — La ventana que dejó el grupo anterior bloquearía el lanzamiento: se parte sin ella.
      fs.rmSync(path.join(homeDs, '.claude', 'antigravity-usage.json'), { force: true });
      await conServidor({ ...conDs, STUB_FAIL_STDERR: CUOTA_AGY }, async (server, capture) => {
        const r = await server.callTool('agy_audit', { target: 'git diff' });
        check('error de agy, sin DeepSeek', esError(r) && /Error running adversarial audit with Antigravity/.test(texto(r)) && !/DeepSeek/.test(texto(r)) && lanzamientos(capture).length === 1, texto(r).slice(0, 300));
      });
    });

    await group('FEAT-167 — engine "deepseek" a pedido', async () => {
      configGlobal({});
      await conServidor(conDs, async (server, capture) => {
        const r = await server.callTool('agy_audit', { target: 'git diff', engine: 'deepseek' });
        check('agy no se lanza', lanzamientos(capture).length === 0);
        check('lo dice y falta la key', esError(r) && /Engine: deepseek \(requested; agy was not launched\)/.test(texto(r)) && /DEEPSEEK_API_KEY/.test(texto(r)), texto(r).slice(0, 400));
        const conHilo = await server.callTool('agy_review', { review_target: 'x', engine: 'deepseek', conversation_id: 'abc' });
        check('+ conversation_id → error', esError(conHilo) && /no retoma hilos/.test(texto(conHilo)));
        check('el rechazo es de DeepSeek, no "with Antigravity"', /^Error with DeepSeek/.test(texto(conHilo)) && !/Antigravity/.test(texto(conHilo)), texto(conHilo).slice(0, 200));
        const conIso = await server.callTool('agy_plan', { task: 'x', engine: 'deepseek', isolation: 'container' });
        check('+ isolation → error', esError(conIso) && /no corre en contenedor ni en el host/.test(texto(conIso)));
        check('ninguno lanzó agy', lanzamientos(capture).length === 0);
        const tools = (((await server.listTools()).result || {}).tools || []);
        for (const nombre of ['plan', 'review', 'audit']) {
          const p = tools.find((x) => x.name === nombre).inputSchema.properties.engine;
          check(`${nombre}: engine agy|deepseek|opencode-go, solo si el usuario lo pide`, p && JSON.stringify(p.enum) === '["agy","deepseek","opencode-go"]' && /ONLY when the user explicitly asks/.test(p.description) && /FEAT-176/.test(p.description));
        }
      });
    });
    fs.rmSync(homeDs, { recursive: true, force: true });

    // FEAT-176 — OpenCode Go con las mismas reglas. Home propio: la ventana de cuota de arriba no se comparte.
    const homeGo = fs.mkdtempSync(path.join(os.tmpdir(), 'ro-mcp-home-go-'));
    fs.writeFileSync(path.join(homeGo, 'vacio.env'), '');
    fs.mkdirSync(path.join(homeGo, '.claude'), { recursive: true });
    const conGo = { ...base, TELEGRAM_BRIDGE_ENV_FILE: path.join(homeGo, 'vacio.env'), HOME: homeGo, USERPROFILE: homeGo };
    const configGo = (datos) => fs.writeFileSync(path.join(homeGo, '.claude', 'antigravity.json'), JSON.stringify(datos));

    await group('FEAT-176 — engine "opencode-go" a pedido', async () => {
      configGo({});
      await conServidor(conGo, async (server, capture) => {
        const r = await server.callTool('agy_audit', { target: 'git diff', engine: 'opencode-go' });
        check('agy no se lanza', lanzamientos(capture).length === 0);
        check('lo dice, con su nombre, y falta la key de Go', esError(r) && /^Error with OpenCode Go/.test(texto(r)) && /Engine: opencode-go \(requested; agy was not launched\)/.test(texto(r)) && /OPENCODE_GO_API_KEY/.test(texto(r)) && /Model: `deepseek-v4\.1-flash`/.test(texto(r)), texto(r).slice(0, 500));
        check('la línea de aislamiento nombra a Go', /Isolation: OpenCode Go \(no snapshot was built; nothing was sent\)/.test(texto(r)), texto(r).slice(-500));
        const conHilo = await server.callTool('agy_review', { review_target: 'x', engine: 'opencode-go', conversation_id: 'abc' });
        check('+ conversation_id → error de Go', esError(conHilo) && /^Error with OpenCode Go/.test(texto(conHilo)) && /engine "opencode-go" no retoma hilos/.test(texto(conHilo)));
        const conIso = await server.callTool('agy_plan', { task: 'x', engine: 'opencode-go', isolation: 'container' });
        check('+ isolation → error', esError(conIso) && /no corre en contenedor ni en el host/.test(texto(conIso)));
        const raro = await server.callTool('agy_plan', { task: 'x', engine: 'otro' });
        check('engine desconocido: lista los tres', /"agy", "deepseek" u "opencode-go"/.test(texto(raro)) || esError(raro), texto(raro).slice(0, 200));
        check('ninguno lanzó agy', lanzamientos(capture).length === 0);
      });
    });

    await group('FEAT-176 — fallback_agy "opencode-go": agy sin cuota → Go en la lectura', async () => {
      configGo({ fallback_agy: 'opencode-go' });
      await conServidor({ ...conGo, STUB_FAIL_STDERR: CUOTA_AGY }, async (server, capture) => {
        const r = await server.callTool('agy_audit', { target: 'git diff', audit_mode: 'plan' });
        const t = texto(r);
        check('agy se intentó una vez', lanzamientos(capture).length === 1, String(lanzamientos(capture).length));
        check('cayó a Go y lo dice', /Fallback: OpenCode Go \(agy sin cuota/.test(t), t.slice(0, 400));
        check('sin key: error de Go con el motivo', esError(r) && /Error with OpenCode Go/.test(t) && /OPENCODE_GO_API_KEY/.test(t), t.slice(0, 600));
      });
    });
    fs.rmSync(homeGo, { recursive: true, force: true });

  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  process.exit(report() ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
