/**
 * FEAT-230 S1 — Lo que descontó cada turno de Go y el tamaño del hilo local, para el panel del alma.
 *
 *   - `opencode-go.interpretar` lee `usage.opencode.allowance` (`costoUsd`);
 *   - la cabecera del hilo local suma el costo y guarda el último turno (compatible con cabeceras viejas);
 *   - de punta a punta: un `charlar` en Go deja el costo y la caché en la cabecera (pasan por el envoltorio del motor);
 *   - `nucleo.hiloAlma` devuelve tamaño, tope, costo y la última consolidación;
 *   - `usage` dice «Descontado del cupo de Go» para opencode-go.
 *
 * Sin red: el ejecutor de Go y agy se inyectan.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { pathToFileURL } = require('node:url');

const execFileReal = cp.execFile;
cp.execFile = function (_bin, _args, _opts, cb) {
  if (/taskkill/i.test(String(_bin))) return execFileReal.apply(this, arguments);
  const responder = typeof _opts === 'function' ? _opts : cb;
  setImmediate(() => responder(null, 'lagrange-alma\n', ''));
  return { on() {} };
};

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat230-'));
process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(raiz, 'datos');
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '1234567890:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
for (const d of ['datos', 'almas']) fs.mkdirSync(path.join(raiz, d), { recursive: true });

const { check, group, report } = require('./lib/assert');
const MCP = path.join(__dirname, '..', 'mcp-server');
const go = require(path.join(MCP, 'motores', 'opencode-go.js'));
const deepseek = require(path.join(MCP, 'motores', 'deepseek.js'));
const hiloLocal = require(path.join(MCP, 'almas', 'hilo-local.js'));
const almasIndex = require(path.join(MCP, 'almas', 'index.js'));
const hilos = require(path.join(MCP, 'almas', 'hilos.js'));
const diario = require(path.join(MCP, 'almas', 'diario.js'));
const charla = require(path.join(MCP, 'almas', 'charla.js'));
const semilla = require(path.join(MCP, 'almas', 'semilla.js'));
const { lineaCostoUltima } = require(path.join(MCP, 'lib', 'uso.js'));

const KEY = 'sk-falsa-feat230-abcdef1234567890';
const MODELO = 'deepseek-v4.1-flash';
const usoGo = (extra = {}) => ({ prompt_tokens: 1000, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 990 }, ...extra });
const respuesta = (content, usage) => ({ model: MODELO, choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage });
const id = (n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`.slice(0, 36);

async function main() {
  const env = { LAGRANGE_ALMAS_DIR: process.env.LAGRANGE_ALMAS_DIR };
  semilla.sembrar('alya', { name: 'Alya', description: 'x', personality: 'y', language: 'es' }, { env });

  await group('interpretar: usage.opencode.allowance', () => {
    const ok = (usage) => go.interpretar({ success: true, respuesta: respuesta('hola', usage) });
    check('con allowance: costoUsd', ok(usoGo({ opencode: { allowance: 0.0012, list_cost: 0.002 } })).costoUsd === 0.0012);
    check('cero también vale', ok(usoGo({ opencode: { allowance: 0 } })).costoUsd === 0);
    check('sin opencode: null', ok(usoGo()).costoUsd === null);
    check('negativo: null', ok(usoGo({ opencode: { allowance: -1 } })).costoUsd === null);
    check('texto: null', ok(usoGo({ opencode: { allowance: '0.1' } })).costoUsd === null);
    check('opencode no objeto: null', ok(usoGo({ opencode: 3 })).costoUsd === null);
    check('una respuesta con error trae el costo igual (se cobró)', go.interpretar({ success: true, respuesta: { ...respuesta('', usoGo({ opencode: { allowance: 0.5 } })) } }).costoUsd === 0.5);
    check('sin respuesta: null', go.interpretar({ success: false, error: 'x' }).costoUsd === null);
  });

  await group('agregarTurno: la cabecera suma y guarda el último', () => {
    const h = id(1);
    hiloLocal.agregarTurno({ clave: 'alya', hilo: h, user: 'u1', assistant: 'a1', promptTokens: 1000, costoUsd: 0.001, cacheTokens: 900 }, env);
    let c = hiloLocal.leerHilo('alya', h, env).cabecera;
    check('primer turno: suma, turnos y último', c.costo_usd === 0.001 && c.turnos_con_costo === 1 && c.ultimo.costo_usd === 0.001 && c.ultimo.cache_tokens === 900 && c.ultimo.prompt_tokens === 1000, JSON.stringify(c));
    hiloLocal.agregarTurno({ clave: 'alya', hilo: h, user: 'u2', assistant: 'a2', promptTokens: 1200, costoUsd: 0.002, cacheTokens: 1100 }, env);
    c = hiloLocal.leerHilo('alya', h, env).cabecera;
    check('segundo turno: la suma crece', Math.abs(c.costo_usd - 0.003) < 1e-12 && c.turnos_con_costo === 2 && c.ultimo.costo_usd === 0.002 && c.prompt_tokens === 1200, JSON.stringify(c));
    hiloLocal.agregarTurno({ clave: 'alya', hilo: h, user: 'u3', assistant: 'a3', promptTokens: 1300 }, env);
    c = hiloLocal.leerHilo('alya', h, env).cabecera;
    check('turno sin costo: la suma queda y el último va en null', Math.abs(c.costo_usd - 0.003) < 1e-12 && c.turnos_con_costo === 2 && c.ultimo.costo_usd === null && c.ultimo.cache_tokens === null, JSON.stringify(c));
    check('el hilo sigue vigente y con sus mensajes', hiloLocal.hiloVigente('alya', h, env) && hiloLocal.leerHilo('alya', h, env).mensajes.length === 6);

    const viejo = id(2);
    const ruta = hiloLocal.rutaHilo('alya', viejo, env);
    fs.mkdirSync(path.dirname(ruta), { recursive: true });
    fs.writeFileSync(ruta, `${JSON.stringify({ v: 1, creado: '2026-12-01T00:00:00.000Z', prompt_tokens: 500 })}\n${JSON.stringify({ role: 'user', content: 'u' })}\n${JSON.stringify({ role: 'assistant', content: 'a' })}\n`);
    check('una cabecera vieja se lee igual', hiloLocal.hiloVigente('alya', viejo, env));
    hiloLocal.agregarTurno({ clave: 'alya', hilo: viejo, user: 'u2', assistant: 'a2', promptTokens: 700, costoUsd: 0.004, cacheTokens: 450 }, env);
    c = hiloLocal.leerHilo('alya', viejo, env).cabecera;
    check('… y suma desde cero, conservando creado', c.creado === '2026-12-01T00:00:00.000Z' && c.costo_usd === 0.004 && c.turnos_con_costo === 1, JSON.stringify(c));

    const sin = id(3);
    hiloLocal.agregarTurno({ clave: 'alya', hilo: sin, user: 'u', assistant: 'a', promptTokens: 100 }, env);
    c = hiloLocal.leerHilo('alya', sin, env).cabecera;
    check('nunca hubo costo: sin costo_usd ni turnos_con_costo', !('costo_usd' in c) && !('turnos_con_costo' in c) && c.ultimo.costo_usd === null, JSON.stringify(c));
    hiloLocal.agregarTurno({ clave: 'alya', hilo: sin, user: 'u', assistant: 'a', promptTokens: 100, costoUsd: -3, cacheTokens: 'x' }, env);
    c = hiloLocal.leerHilo('alya', sin, env).cabecera;
    check('valores raros se ignoran', !('costo_usd' in c) && c.ultimo.costo_usd === null && c.ultimo.cache_tokens === null, JSON.stringify(c));
  });

  await group('los envoltorios del motor reenvían costo y caché', () => {
    const hg = id(4);
    go.agregarTurno({ clave: 'alya', hilo: hg, user: 'u', assistant: 'a', promptTokens: 300, costoUsd: 0.0007, cacheTokens: 200 }, env);
    const cg = hiloLocal.leerHilo('alya', hg, env).cabecera;
    check('opencode-go', cg.costo_usd === 0.0007 && cg.ultimo.cache_tokens === 200, JSON.stringify(cg));
    const hd = id(5);
    deepseek.agregarTurno({ clave: 'alya', hilo: hd, user: 'u', assistant: 'a', promptTokens: 300, costoUsd: null, cacheTokens: 250 }, env);
    const cd = hiloLocal.leerHilo('alya', hd, env).cabecera;
    check('deepseek (sin costo): la caché llega', !('costo_usd' in cd) && cd.ultimo.cache_tokens === 250 && cd.ultimo.costo_usd === null, JSON.stringify(cd));
  });

  await group('de punta a punta: charlar en Go deja el costo en la cabecera', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'feat230-home-'));
    const specs = [];
    const ejecutarOpencodeGo = async (spec) => {
      specs.push(spec);
      return { success: true, cancelled: false, lanzado: false, respuesta: respuesta('Hola desde Go.', usoGo({ opencode: { allowance: 0.0008, list_cost: 0.0013 } })), hilo: spec.hiloPrevisto || null, user: spec.user };
    };
    const CONFIG = { motores: { roles: { alma: { motor: 'opencode-go', modelo: MODELO, esfuerzo: 'low' } }, cuentas: {} } };
    const usos = [];
    const contexto = { config: CONFIG, leerKeyOpencodeGo: async () => KEY, leerSondas: async () => ({ ok: true }), fallback: { cuotaHasta: () => 0, abrirVentana: () => {} } };
    const r = await charla.charlar({
      clave: 'alya', texto: 'hola', agyBin: 'agy', ejecutar: async () => { throw new Error('agy no'); }, ejecutarOpencodeGo, homeDir: home, env,
      contextoMotor: contexto, registrarUso: (u) => usos.push(u), opciones: { model: 'gemini-3.8-flash', fresco: true }
    });
    check('respondió Go', r.ok && r.motor === 'opencode-go', JSON.stringify(r).slice(0, 300));
    const hilo = specs[0] && specs[0].hiloPrevisto;
    const h = hiloLocal.leerHilo('alya', hilo, env);
    check('la cabecera tiene costo_usd y la caché del turno', h && h.cabecera.costo_usd === 0.0008 && h.cabecera.turnos_con_costo === 1 && h.cabecera.ultimo.cache_tokens === 990 && h.cabecera.ultimo.prompt_tokens === 1000, JSON.stringify(h && h.cabecera));
    check('el uso registrado también trae el costo', usos.length === 1 && usos[0].costoUsd === 0.0008);
  });

  await group('la consolidación en Go anota su costo en el diario', async () => {
    const consolidar = require(path.join(MCP, 'almas', 'consolidar.js'));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'feat230-cons-'));
    const pendiente = (sid) => {
      const t = [];
      for (let i = 0; i < 3; i++) consolidar.agregarTurno(t, { rol: 'usuario', texto: `turno ${i}` });
      consolidar.agregarTurno(t, { rol: 'alma', texto: 'r' });
      return consolidar.volcar({ clave: 'alya', streamId: sid, turnos: t }, env);
    };
    const goCon = (usage) => async (spec) => ({
      success: true, cancelled: false, lanzado: false, hilo: spec.hiloPrevisto || null, user: spec.user,
      respuesta: respuesta('<alma>\nrecordar: consolidado por Go\n</alma>', usage)
    });
    const ctx = { config: { motores: { cuentas: {}, roles: { 'consolidar:alya': { motor: 'opencode-go', modelo: MODELO, esfuerzo: 'high' } } } },
      leerKeyOpencodeGo: async () => KEY, leerSondas: async () => ({ ok: true }), fallback: { cuotaHasta: () => 0, abrirVentana: () => {} } };
    const agyNo = async () => { throw new Error('agy no'); };
    const ultima = () => diario.ultimas('alya', 50, env).filter((e) => e.tipo === 'consolidacion').at(-1);
    const res = await consolidar.consolidarTodos({ archivo: pendiente('f230-a'), env, agyBin: 'agy', homeDir: home, ejecutar: agyNo, ejecutarOpencodeGo: goCon(usoGo({ opencode: { allowance: 0.0021 } })), contextoMotor: ctx });
    check('consolidó con Go', res.length === 1 && res[0].ok, JSON.stringify(res));
    check('la entrada del diario trae costo_usd', ultima() && ultima().costo_usd === 0.0021, JSON.stringify(ultima()));
    await consolidar.consolidarTodos({ archivo: pendiente('f230-b'), env, agyBin: 'agy', homeDir: home, ejecutar: agyNo, ejecutarOpencodeGo: goCon(usoGo()), contextoMotor: ctx });
    check('sin allowance: la entrada no trae costo_usd', ultima() && !('costo_usd' in ultima()), JSON.stringify(ultima()));
  });

  await group('almas/index.js exporta hiloLocal', () => {
    check('almas.hiloLocal.leerHilo', almasIndex.hiloLocal && typeof almasIndex.hiloLocal.leerHilo === 'function' && almasIndex.hiloLocal.TOPE_HILO_TOKENS === hiloLocal.TOPE_HILO_TOKENS);
  });

  await group('nucleo.hiloAlma: tamaño, costo y consolidación', async () => {
    const { crearNucleoWeb } = await import(pathToFileURL(path.join(__dirname, '..', 'telegram-bridge', 'web', 'nucleo.js')).href);
    const { crearCanalWeb } = await import(pathToFileURL(path.join(__dirname, '..', 'telegram-bridge', 'web', 'canal.js')).href);
    const goHilo = id(6);
    const rota = id(7);
    hiloLocal.agregarTurno({ clave: 'alya', hilo: goHilo, user: 'u', assistant: 'a', promptTokens: 48000, costoUsd: 0.0008, cacheTokens: 47520 }, env);
    hiloLocal.agregarTurno({ clave: 'alya', hilo: goHilo, user: 'u', assistant: 'a', promptTokens: 48000, costoUsd: 0.0012, cacheTokens: 47520 }, env);
    const rutaRota = hiloLocal.rutaHilo('alya', rota, env);
    fs.writeFileSync(rutaRota, 'no es json\n');
    const ahora = new Date().toISOString();
    const estado = { almas: { alya: { turnos: 12, conversation_id: 'conv-agy-abcdef', ultimo_turno: ahora, hilos_por_motor: {
      'opencode-go': { conversation_id: goHilo, ultimo_turno: ahora },
      deepseek: { conversation_id: rota, ultimo_turno: ahora }
    } } } };
    const hilosFalsos = { ...hilos, leerEstado: () => estado };
    diario.anotar('alya', { tipo: 'consolidacion', motor: 'opencode-go', resumen: '3 turnos', costo_usd: 0.0021 }, env);
    diario.anotar('alya', { tipo: 'consolidacion', motivo: 'falló' }, env);
    const crear = (almas) => crearNucleoWeb({
      canal: crearCanalWeb(),
      bot: { almasDisponibles: () => [{ clave: 'alya', voz: 'Alya' }] },
      almas, workspaces: () => [], ultimoWorkspace: () => null, logs: () => ({}), sesiones: () => ({})
    });
    const r = crear({ hilos: hilosFalsos, diario, hiloLocal }).hiloAlma('alya');
    const porMotor = Object.fromEntries((r.hilos || []).map((h) => [h.motor, h]));
    const g = porMotor['opencode-go'];
    check('Go: tokens, tope, costo y turnos', g && g.tokens === 48000 && g.tope === hiloLocal.TOPE_HILO_TOKENS && Math.abs(g.costoUsd - 0.002) < 1e-12 && g.turnosConCosto === 2, JSON.stringify(g));
    check('Go: el último turno con su caché (fracción)', g && g.ultimo && g.ultimo.costoUsd === 0.0012 && Math.abs(g.ultimo.cache - 0.99) < 1e-9, JSON.stringify(g && g.ultimo));
    check('el id sigue recortado', g && g.hilo === goHilo.slice(0, 8));
    const d = porMotor.deepseek;
    check('cabecera rota: los campos en null, el resto igual', d && d.tokens === null && d.costoUsd === null && d.ultimo === null && d.tope === hiloLocal.TOPE_HILO_TOKENS && d.hilo === rota.slice(0, 8), JSON.stringify(d));
    const a = porMotor.antigravity;
    check('agy: sin los campos nuevos', a && !('tokens' in a) && !('costoUsd' in a), JSON.stringify(a));
    check('la última consolidación con costo (salta la que falló)', r.consolidacion && r.consolidacion.costoUsd === 0.0021 && typeof r.consolidacion.cuando === 'string', JSON.stringify(r.consolidacion));
    check('nada de rutas en la respuesta', !JSON.stringify(r).includes(raiz.replace(/\\/g, '\\\\')) && !JSON.stringify(r).includes('.jsonl'));

    const sinModulo = crear({ hilos: hilosFalsos, diario }).hiloAlma('alya');
    const g2 = (sinModulo.hilos || []).find((h) => h.motor === 'opencode-go');
    check('sin hiloLocal en las dependencias: null, sin romper', sinModulo.ok && g2 && g2.tokens === null && g2.tope === null, JSON.stringify(g2));
  });

  await group('usage: la línea del costo', () => {
    check('opencode-go: descontado del cupo', lineaCostoUltima({ motor: 'opencode-go', costo_usd: 0.0008 }) === '- Descontado del cupo de Go: $0.0008\n');
    check('claude: precio de lista', /^- List price: \$0\.0400 \(informative/.test(lineaCostoUltima({ motor: 'claude', costo_usd: 0.04 })));
    check('sin costo: nada', lineaCostoUltima({ motor: 'opencode-go' }) === '' && lineaCostoUltima(null) === '');
  });

  report();
}

main().catch((err) => { console.error(err); process.exit(1); });
