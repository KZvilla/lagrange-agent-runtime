/**
 * FEAT-247 S1 — Todos los modelos de OpenCode Go desde su catálogo (`GET /models`).
 *
 *   D1  la ficha con lista blanca, el disco (sin la key, atómico, roto = ausente, viejo = conocido), `redirect: 'error'`
 *   D2  se ofrece solo chat + chat-completions (FEAT-248: también Responses, Messages y Google); el resto, a
 *       `otrosModelos` con su motivo
 *   D3  la tabla manda; los derivados (sondeados, sin charla, sin thinking ni implícito); `niveles.js` sigue hoja
 *   D4  la sonda de `sin-tools` (un pedido, su huella sin versión) y el freno en `preflight`
 *   D5  privacidad: `disponible` corta (también audit/run por `despacharApi`), cae al respaldo, el rol se conserva
 *   D6  las dos casillas: filtran selectores, se guardan (merger) y rigen (loader), solo globales
 *   D7  un rol con un modelo ido se saca solo; sin catálogo se conserva y se corta en la corrida
 *   D8  los grupos y el reescalado por tope
 *   D9  la proyección v2, `:refrescar` y `:sondear`
 *   D10 el cupo: solo lo barato se sondea solo; una falla por respuesta no se repite; lo pasajero, una vez por hora
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { check, group, report } = require('./lib/assert');
const ROOT = path.join(__dirname, '..');
const MCP = path.join(ROOT, 'mcp-server');
const M = (f) => require(path.join(MCP, 'motores', f));
const niveles = M('niveles.js');
const catalogoGo = M('catalogo-go.js');
const goEj = M('opencode-go-ejecutar.js');
const go = M('opencode-go.js');
const roles = M('roles.js');
const cap = M('capacidades.js');
const causas = M('causas.js');
const admiten = M('admiten.js');
const sondasGo = M('sondas-opencode-go.js');
const sondas = M('sondas.js');
const proy = M('proyeccion.js');
const motores = M('index.js');
const configMotores = M('config-motores.js');
const { loadConfig } = require(path.join(MCP, 'lib', 'config.js'));
const ajustesGeneral = require(path.join(MCP, 'lib', 'ajustes-general.js'));

const temporales = [];
const tmp = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); temporales.push(d); return d; };
const conHome = async (home, fn) => {
  const viejoHome = process.env.HOME; const viejoUp = process.env.USERPROFILE;
  process.env.HOME = home; process.env.USERPROFILE = home;
  try { return await fn(); } finally { process.env.HOME = viejoHome; process.env.USERPROFILE = viejoUp; }
};

/** Una entrada cruda de `/models`, con la forma de S0. */
const crudo = (id, extra = {}) => ({
  id, object: 'model', name: extra.name || id, type: extra.type || 'chat', description: 'TEXTO DEL PROVEEDOR',
  modalities: { input: extra.vision === false ? ['text'] : ['text', 'image/png'], output: ['text'] },
  capabilities: { tools: { supported: extra.tools !== false }, reasoning: { supported: true, effort: extra.effort || ['low', 'high'] } },
  limit: { context: 1000000, output: 128000 },
  cost: { text: { input: { price: extra.entrada ?? 0.3 }, output: { price: extra.salida ?? 1.2 } }, ...(extra.multipliers ? { multipliers: extra.multipliers } : {}) },
  api: extra.api || { 'chat-completions': { base_url: 'https://opencode.ai/inference/go/openai/v1', compatibility: { reasoning_field: 'reasoning_content' } } },
  recommended_api: 'chat-completions',
  go: { monthly_usage: extra.tope === null ? null : { go: extra.tope ?? 60 }, training: Boolean(extra.training), zdr: extra.zdr !== false },
  ...(extra.status ? { status: extra.status } : {})
});
const CC = { 'chat-completions': { base_url: 'x' } };
const DATOS = [
  crudo('deepseek-v4.1-flash', { effort: ['low', 'high', 'max'], tope: 100, entrada: 0.15, salida: 0.6 }),
  crudo('glm-5.3', { tope: 200, entrada: 1.4, salida: 4.4, vision: false }),
  crudo('mimo-v2.6-flash', { effort: [], tope: 60, entrada: 0.14, salida: 0.28 }),
  crudo('kimi-k3', { effort: ['max'], tope: 15, entrada: 3, salida: 15 }),
  crudo('hy4', { effort: ['none', 'high'], tope: 60, entrada: 0.834, salida: 2.501 }),
  crudo('beam-contributor', { training: true, zdr: false, tope: null, entrada: 0, salida: 0, vision: false }),
  crudo('grok-4.7', { api: { responses: { base_url: 'x' } }, tope: 15, entrada: 2, salida: 6 }),
  // FEAT-248 — Grok (Responses) ahora se ofrece, traducido por Go; lo que no se ofrece es una API que el motor no usa.
  crudo('asis-1', { api: { assistants: { base_url: 'x' } }, tope: 15, entrada: 2, salida: 6 }),
  crudo('jev-1.14', { type: 'decision', api: { systemone: { base_url: 'x' } } }),
  crudo('text-embedding-3-small', { type: 'embedding', api: { embeddings: { base_url: 'x' } } })
];
const respuesta = (j, extra = {}) => ({ ok: true, status: 200, text: async () => (typeof j === 'string' ? j : JSON.stringify(j)), ...extra });
const KEY = 'sk-go-secreta-0123456789';

async function main() {
  await group('D1 — la ficha: lista blanca y topes', async () => {
    const fichas = catalogoGo.normalizar(DATOS);
    const kimi = fichas.find((f) => f.id === 'kimi-k3');
    check('pasa solo la lista blanca (ni descripción ni URL)', !JSON.stringify(fichas).includes('TEXTO DEL PROVEEDOR') && !JSON.stringify(fichas).includes('base_url'));
    check('kimi-k3: tipo, apis, visión, tools, esfuerzos, mínimo, contexto, precio, tope',
      kimi.tipo === 'chat' && kimi.apis.join() === 'chat-completions' && kimi.vision && kimi.herramientas && kimi.esfuerzos.join() === 'max'
      && kimi.esfuerzoMinimo === 'max' && kimi.contexto === 1000000 && kimi.precio.entrada === 3 && kimi.tope === 15, JSON.stringify(kimi));
    check('hy4: el esfuerzo mínimo es none', fichas.find((f) => f.id === 'hy4').esfuerzoMinimo === 'none');
    const beam = fichas.find((f) => f.id === 'beam-contributor');
    check('beam: entrena, sin ZDR, sin tope', beam.entrena === true && beam.zdr === false && beam.tope === null);
    check('decision y embedding conservan su tipo', fichas.find((f) => f.id === 'jev-1.14').tipo === 'decision' && fichas.find((f) => f.id === 'text-embedding-3-small').tipo === 'embedding');
    const raros = catalogoGo.normalizar([crudo('a'.repeat(81)), crudo('Mayus'), crudo('__proto__'), crudo('ok-1'), crudo('ok-1'), { id: 'sin-tipo' }]);
    check('id de 81, con mayúsculas, __proto__, repetido o sin tipo: afuera', raros.map((f) => f.id).join() === 'ok-1', raros.map((f) => f.id).join());
    const muchos = catalogoGo.normalizar(Array.from({ length: 140 }, (_, i) => crudo(`m-${i}`)));
    check('hasta 128 modelos', muchos.length === catalogoGo.MAX_MODELOS);
    check('los multiplicadores pasan crudos (la franja ×2 sigue)', catalogoGo.normalizar([crudo('x', { multipliers: [{ factor: 2 }] })])[0].multiplicadores.length === 1);
  });

  await group('D1 — modelosServidos: la key solo a opencode.ai, sin redirects, registro y disco', async () => {
    const home = tmp('feat247-home-');
    niveles.olvidarCatalogoGo(); goEj.olvidarModelos();
    const pedidos = [];
    const fetchImpl = async (url, op) => { pedidos.push({ url, op }); return respuesta({ data: DATOS }); };
    const r = await goEj.modelosServidos({ leer: async () => ({ key: KEY }), fetchImpl, homeDir: home, forzar: true });
    check('una sola ida, a opencode.ai, con la key, la sesión y redirect: error',
      pedidos.length === 1 && /^https:\/\/opencode\.ai\//.test(pedidos[0].url) && pedidos[0].op.headers.authorization === `Bearer ${KEY}`
      && typeof pedidos[0].op.headers['x-opencode-session'] === 'string' && pedidos[0].op.redirect === 'error');
    check('ok con ids crudos, fichas y franjas', r.ok && r.ids.includes('jev-1.14') && r.fichas.length === DATOS.length && r.franjas && typeof r.franjas === 'object');
    check('el registro conoce el catálogo y deriva lo ofrecible',
      niveles.catalogoGoConocido() && niveles.MODELOS['opencode-go'].join() === 'deepseek-v4.1-flash,glm-5.3,beam-contributor,grok-4.7,hy4,kimi-k3,mimo-v2.6-flash', niveles.MODELOS['opencode-go'].join());
    const ruta = catalogoGo.rutaCatalogo(home);
    check('el archivo va en ~/.claude/lagrange-opencode-go/', ruta === path.join(home, '.claude', 'lagrange-opencode-go', 'catalogo.json') && fs.existsSync(ruta));
    const enDisco = fs.readFileSync(ruta, 'utf8');
    check('el archivo no trae la key ni texto del proveedor', !enDisco.includes(KEY) && !enDisco.includes('TEXTO DEL PROVEEDOR'));
    check('sin temporales sueltos (escritura atómica)', fs.readdirSync(path.dirname(ruta)).every((n) => n === 'catalogo.json'));
    goEj.olvidarModelos();
    const grande = await goEj.modelosServidos({ leer: async () => ({ key: KEY }), fetchImpl: async () => respuesta('x'.repeat(goEj.MODELOS_MAX_BYTES + 1)), forzar: true, homeDir: home });
    check('más de 2 MB: no', !grande.ok && /2 MB/.test(grande.motivo));
    goEj.olvidarModelos();
    let idas = 0;
    const contar = async () => { idas++; return respuesta({ data: DATOS }); };
    await goEj.refrescarModelos({ leer: async () => ({ key: KEY }), fetchImpl: contar, homeDir: home });
    const pausa = await goEj.refrescarModelos({ leer: async () => ({ key: KEY }), fetchImpl: contar, homeDir: home });
    check(':refrescar: dentro de los 30 s no vuelve a pedir', idas === 1 && pausa.enPausa === true && pausa.reintentarEnMs > 0 && pausa.reintentarEnMs <= goEj.REFRESCO_MIN_MS);
    goEj.olvidarModelos();
  });

  await group('D1, D7 — el disco: roto = ausente, viejo = conocido, y el rol se conserva al reiniciar', async () => {
    const home = tmp('feat247-disco-');
    const proyecto = tmp('feat247-proy-');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'antigravity.json'), JSON.stringify({ motores: { roles: { 'alma:alya': { motor: 'opencode-go', modelo: 'mimo-v2.6-flash' }, texto: { motor: 'opencode-go', modelo: 'asis-1' } } } }));
    catalogoGo.guardar(catalogoGo.normalizar(DATOS), { homeDir: home, ahora: new Date(Date.now() - 7 * 3600 * 1000) });
    niveles.olvidarCatalogoGo();
    const c = await conHome(home, () => loadConfig(proyecto));
    check('un archivo de 7 h cuenta como catálogo conocido', niveles.catalogoGoConocido());
    check('el rol con un derivado se conserva; el de un modelo no ofrecido se saca solo, con aviso',
      c.motores.roles['alma:alya'] && c.motores.roles['alma:alya'].modelo === 'mimo-v2.6-flash' && !c.motores.roles.texto && c.avisos.some((a) => /asis-1.*se ignora/.test(a)), JSON.stringify(c.avisos));
    niveles.olvidarCatalogoGo();
    fs.writeFileSync(catalogoGo.rutaCatalogo(home), '{ roto');
    const logs = [];
    check('roto: ausente, con log', catalogoGo.leerDelDisco({ homeDir: home, log: (l) => logs.push(l) }) === null && logs.some((l) => /roto/.test(l)));
    // R1 F2 — El loader lo deja en stderr.
    const escrito = [];
    const original = process.stderr.write;
    process.stderr.write = (t, ...resto) => { escrito.push(String(t)); return true; };
    let c2;
    try { c2 = await conHome(home, () => loadConfig(proyecto)); } finally { process.stderr.write = original; }
    check('loadConfig deja el archivo roto en stderr', escrito.some((l) => /catalogo\.json está roto/.test(l)), escrito.join(''));
    // R2 F2 — Una sola vez mientras no cambie.
    const otra = [];
    process.stderr.write = (t) => { otra.push(String(t)); return true; };
    try { await conHome(home, () => loadConfig(proyecto)); } finally { process.stderr.write = original; }
    check('el mismo archivo roto no se vuelve a loguear', !otra.some((l) => /está roto/.test(l)), otra.join(''));
    check('sin catálogo: los dos roles se conservan (provisionales)', !niveles.catalogoGoConocido() && c2.motores.roles['alma:alya'] && c2.motores.roles.texto, JSON.stringify(c2.avisos));
  });

  await group('D3 — la tabla manda; los derivados; niveles.js sigue siendo hoja', async () => {
    niveles.fijarCatalogoGo(catalogoGo.normalizar(DATOS));
    check('niveles.js sin require', !/require\(/.test(fs.readFileSync(path.join(MCP, 'motores', 'niveles.js'), 'utf8')));
    const kimi = niveles.modeloGo('kimi-k3');
    check('derivado: sin-tools/lectura/edicion sondeados, sin charla, sin thinking ni implícito, sin visión',
      kimi.derivado && kimi.perfiles['sin-tools'] === 'sondeado' && kimi.perfiles.lectura === 'sondeado' && kimi.perfiles.edicion === 'sondeado'
      && !kimi.perfiles.charla && kimi.thinking === false && kimi.implicito === null && kimi.vision === false);
    check('esfuerzos ∩ low…max: hy4 (none/high) ofrece solo high', niveles.nivelesPara('opencode-go', 'hy4').niveles.join() === 'high');
    check('la tabla manda: deepseek conserva su charla y su thinking', niveles.modeloGo('deepseek-v4.1-flash').perfiles.charla === 'verificado' && niveles.modeloGo('deepseek-v4.1-flash').thinking === true);
    check('glm sin herramientas declaradas no deriva nada (está en la tabla)', !niveles.modeloGo('glm-5.3').derivado);
    check('admitenDe ve el derivado sin recargar el módulo', admiten.admitenDe('alma', { config: null }).find((m) => m.motor === 'opencode-go').modelos.some((m) => m.id === 'kimi-k3'));
    const armado = go.armar({ perfil: 'sin-tools', prompt: 'x', modelo: 'kimi-k3', aislado: true });
    check('armar un derivado: el cuerpo más chico', !('thinking' in armado.cuerpo) && !('reasoning_effort' in armado.cuerpo));
    niveles.olvidarCatalogoGo();
    let lanzo = null;
    try { go.armar({ perfil: 'sin-tools', prompt: 'x', modelo: 'kimi-k3', aislado: true }); } catch (err) { lanzo = err; }
    check('sin catálogo, armar no manda un modelo provisional', lanzo && lanzo.causa === 'catalogo');
  });

  await group('D2, D9 — la ficha de Go: grupos, notas, otros con motivo, declara y efectivo', async () => {
    niveles.fijarCatalogoGo(catalogoGo.normalizar(DATOS));
    const estados = await motores.estadoDeMotores({
      config: null, modoManual: true,
      dependencias: { leerKey: async () => ({ key: null }), catalogoGo: () => ({ ok: true, ids: DATOS.map((d) => d.id), fichas: catalogoGo.normalizar(DATOS), franjas: {} }) }
    });
    const e = estados.find((x) => x.id === 'opencode-go');
    const kimi = e.modelos.find((m) => m.modelo === 'kimi-k3');
    check('kimi-k3 en la ficha: caro, derivado, declara visión pero no la usa', kimi && kimi.grupo === 'caro' && kimi.derivado && kimi.declara.vision && !kimi.vision && kimi.herramientas, JSON.stringify(kimi));
    check('glm: herramientas también por lectura y edición, sin charla (R1 F3)', (() => { const g = e.modelos.find((m) => m.modelo === 'glm-5.3'); return g && g.herramientas === true; })());
    check('mimo, sin herramientas declaradas: no las usa', (() => { const x = e.modelos.find((m) => m.modelo === 'mimo-v2.6-flash'); return x ? x.herramientas === Boolean(x.declara && x.declara.herramientas) : true; })());
    check('deepseek: rinde mucho, usa visión y herramientas', (() => { const d = e.modelos.find((m) => m.modelo === 'deepseek-v4.1-flash'); return d.grupo === 'rinde-mucho' && d.vision && d.herramientas; })());
    check('beam: gratis y entrena (la ficha lo muestra con su chip)', (() => { const b = e.modelos.find((m) => m.modelo === 'beam-contributor'); return b && b.grupo === 'gratis' && b.entrena === true && b.zdr === false; })());
    check('otrosModelos: solo asis-1 (decision y embedding a ningún lado), con motivo',
      e.otrosModelos.map((m) => m.id).join() === 'asis-1' && /assistants: todavía no/.test(e.otrosModelos[0].motivo), JSON.stringify(e.otrosModelos));
    const v2 = proy.motorV2(e);
    const k2 = v2.modelos.find((m) => m.modelo === 'kimi-k3');
    check('v2 deja pasar los campos nuevos', k2.grupo === 'caro' && k2.derivado === true && k2.declara.vision === true && k2.precio.entrada === 3 && k2.tope === 15 && Array.isArray(k2.notas));
    check('v2: otrosModelos con motivo (asis-1 no tiene estimación)', v2.otrosModelos[0].motivo && v2.otrosModelos[0].grupo === 'sin-estimacion');
    check('v2: el estado del catálogo', v2.catalogo && v2.catalogo.conocido === true);
    const ad = proy.admitenV2(admiten.admitenDe('alma', { config: null }));
    const goAd = ad.find((m) => m.motor === 'opencode-go');
    check('v2 admiten: los de Go con nombre, grupo y pedidos', goAd.modelos.every((m) => 'grupo' in m && 'nombre' in m && 'pedidos5h' in m));
    const apagado = await motores.estadoDeMotores({
      config: { motores: { 'opencode-go': { catalogo_completo: false } } }, modoManual: true,
      dependencias: { leerKey: async () => ({ key: null }), catalogoGo: () => ({ ok: true, ids: DATOS.map((d) => d.id), fichas: catalogoGo.normalizar(DATOS), franjas: {} }) }
    });
    const eA = apagado.find((x) => x.id === 'opencode-go');
    check('«Todos» apagado: la ficha queda con la tabla y los derivados van a otros con «apagado»',
      eA.modelos.map((m) => m.modelo).join() === 'deepseek-v4.1-flash,glm-5.3' && eA.otrosModelos.filter((m) => /apagado/.test(m.motivo || '')).length === 5, JSON.stringify(eA.otrosModelos.map((m) => [m.id, m.motivo])));
  });

  await group('D5, D6 — privacidad y «Todos»: selectores filtrados, disponible corta, el rol se conserva', async () => {
    niveles.fijarCatalogoGo(catalogoGo.normalizar(DATOS));
    const ids = (config) => admiten.admitenDe('alma', { config }).find((m) => m.motor === 'opencode-go').modelos.map((m) => m.id);
    check('de fábrica, lo que entrena no se ofrece', !ids(null).includes('beam-contributor') && ids(null).includes('kimi-k3'));
    check('con la casilla prendida, sí', ids({ motores: { 'opencode-go': { modelos_que_entrenan: true } } }).includes('beam-contributor'));
    check('«Todos» apagado: solo la tabla', ids({ motores: { 'opencode-go': { catalogo_completo: false } } }).join() === 'deepseek-v4.1-flash,glm-5.3');
    const servido = { modelosServidos: async () => ({ ok: true, ids: DATOS.map((d) => d.id) }), cupoSinEsperar: () => null };
    const priv = await go.disponible('beam-contributor', { ...servido, config: null });
    check('disponible corta lo que entrena, con causa privacidad', !priv.ok && priv.causa === 'privacidad' && /no se le mandó nada/.test(priv.motivo));
    check('con la casilla prendida, pasa', (await go.disponible('beam-contributor', { ...servido, config: { motores: { 'opencode-go': { modelos_que_entrenan: true } } } })).ok);
    const apag = await go.disponible('kimi-k3', { ...servido, config: { motores: { 'opencode-go': { catalogo_completo: false } } } });
    check('«Todos» apagado: un derivado se corta con causa apagado; la tabla no', !apag.ok && apag.causa === 'apagado'
      && (await go.disponible('glm-5.3', { ...servido, config: { motores: { 'opencode-go': { catalogo_completo: false } } } })).ok);
    check('las causas nuevas caen al respaldo', ['catalogo', 'apagado', 'privacidad'].every((c) => causas.CAUSAS_QUE_CAEN['opencode-go'].includes(c) && causas.TEXTO_DE_CAUSA[c]));
    check('apagar una casilla no invalida el rol guardado', roles.validarRoles({ 'alma:alya': { motor: 'opencode-go', modelo: 'beam-contributor' } }, { estricto: true }).ok);
    // R1 F5 — Por comportamiento: audit (lectura) y run (edición) con un modelo que entrena no corren nada.
    const goMotor = motores.motorPorId('opencode-go');
    const eleccion = { motor: goMotor, modelo: 'beam-contributor', esfuerzo: null, seleccion: { motor: 'opencode-go', modelo: 'beam-contributor' } };
    let corridas = 0;
    const ctxApi = (config) => ({ config, ...servido, ejecutores: { lectura: async () => { corridas++; return { ok: true, texto: 'x', pasos: 1 }; }, edicion: async () => { corridas++; return { ok: true, texto: 'x', pasos: 1 }; } } });
    const pedidoApi = (rol, perfil) => ({ rol, perfil, herramienta: `agy_${rol}`, prompt: 'p', origen: 'usuario', cwd: process.cwd() });
    const lect = await motores.despacharLectura({ eleccion, pedido: pedidoApi('audit', 'lectura'), contexto: ctxApi({ motores: { 'opencode-go': {} } }) });
    const edic = await motores.despacharEdicion({ eleccion, pedido: { ...pedidoApi('run', 'edicion'), permisos: { edit: false } }, contexto: ctxApi({ motores: { 'opencode-go': {} } }) });
    check('despacharLectura y despacharEdicion: causa privacidad, sin correr nada', !lect.ok && lect.causa === 'privacidad' && !edic.ok && edic.causa === 'privacidad' && corridas === 0, JSON.stringify([lect, edic]));
    const lectSi = await motores.despacharLectura({ eleccion, pedido: pedidoApi('audit', 'lectura'), contexto: ctxApi({ motores: { 'opencode-go': { modelos_que_entrenan: true } } }) });
    check('con la casilla prendida, corre', lectSi.ok && corridas === 1, JSON.stringify(lectSi));
    niveles.olvidarCatalogoGo();
    const prov = await go.disponible('kimi-k3', { modelosServidos: async () => null, cupoSinEsperar: () => null, config: null });
    check('sin catálogo, un rol provisional se corta con causa catalogo', !prov.ok && prov.causa === 'catalogo' && /todavía no se leyó/.test(prov.motivo));
  });

  await group('D5 — la visión y el mediador tampoco mandan nada a un modelo que entrena (R1 F1)', async () => {
    const vision = require(path.join(MCP, 'imagenes', 'vision.js'));
    const mediador = require(path.join(MCP, 'almas', 'mediador.js'));
    // El modelo fijo de los dos (deepseek-v4.1-flash), declarado como que entrena.
    niveles.fijarCatalogoGo(catalogoGo.normalizar(DATOS.map((d) => (d.id === 'deepseek-v4.1-flash' ? crudo(d.id, { training: true, tope: 100 }) : d))));
    const home = tmp('feat247-priv-');
    let llamadas = 0;
    const ejecutar = async () => { llamadas++; return { success: true, respuesta: { model: 'deepseek-v4.1-flash', choices: [{ message: { content: 'una foto' }, finish_reason: 'stop' }] } }; };
    const v = await vision.llamarCrudo({ texto: 'qué hay' }, { ejecutar, homeDir: home });
    const m = await mediador.sintetizar({ consulta: 'q', fuentes: [{ texto: 'una web' }] }, { ejecutar, homeDir: home });
    check('visión y mediador: causa privacidad, sin llamar', !v.ok && v.causa === 'privacidad' && !m.ok && m.causa === 'privacidad' && llamadas === 0, JSON.stringify([v, m]));
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'antigravity.json'), JSON.stringify({ motores: { 'opencode-go': { modelos_que_entrenan: true } } }));
    const v2 = await vision.llamarCrudo({ texto: 'qué hay' }, { ejecutar, homeDir: home });
    check('con la casilla prendida en la config global, llama', v2.ok && llamadas === 1, JSON.stringify(v2));
    const m2 = await mediador.sintetizar({ consulta: 'q', fuentes: [{ texto: 'una web' }] }, { ejecutar, homeDir: tmp('feat247-priv2-'), config: { motores: { 'opencode-go': { modelos_que_entrenan: true } } } });
    check('o con la config que le pasan', m2.ok && llamadas === 2, JSON.stringify(m2));
    niveles.fijarCatalogoGo(catalogoGo.normalizar(DATOS));
    const v3 = await vision.llamarCrudo({ texto: 'qué hay' }, { ejecutar, homeDir: tmp('feat247-priv3-') });
    check('un modelo que no entrena: no lee nada y llama', v3.ok && llamadas === 3);
    niveles.olvidarCatalogoGo();
  });

  await group('D6 — las casillas: merger, loader (solo global) y Ajustes', async () => {
    const m = configMotores.fusionarMotores({}, { 'opencode-go': { catalogo_completo: false, modelos_que_entrenan: true } });
    check('el merger las guarda', m['opencode-go'].catalogo_completo === false && m['opencode-go'].modelos_que_entrenan === true);
    const m2 = configMotores.fusionarMotores(m, { 'opencode-go': { modelos_que_entrenan: null } });
    check('null vuelve al valor de fábrica (se borra)', !('modelos_que_entrenan' in m2['opencode-go']) && m2['opencode-go'].catalogo_completo === false);
    let tiro = null;
    try { configMotores.fusionarMotores({}, { 'opencode-go': { catalogo_completo: 'si' } }); } catch (err) { tiro = err.message; }
    check('otro valor: rechazo', /true, false o null/.test(tiro || ''));
    const home = tmp('feat247-cas-');
    const proyecto = tmp('feat247-cas-proy-');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(proyecto, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'antigravity.json'), JSON.stringify({ motores: { 'opencode-go': { catalogo_completo: false } } }));
    fs.writeFileSync(path.join(proyecto, '.claude', 'antigravity.json'), JSON.stringify({ motores: { 'opencode-go': { modelos_que_entrenan: true } } }));
    const c = await conHome(home, () => loadConfig(proyecto));
    check('el loader copia la global', c.motores['opencode-go'].catalogo_completo === false);
    check('la del proyecto se ignora, con aviso', c.motores['opencode-go'].modelos_que_entrenan === undefined && c.avisos.some((a) => /modelos_que_entrenan solo se lee de la configuración global/.test(a)));
    const datos = ajustesGeneral.aplicarGeneral({}, { go_catalogo_completo: false, go_modelos_que_entrenan: true });
    const leido = ajustesGeneral.leerGeneral(datos).general;
    check('Ajustes las escribe en motores.opencode-go y las lee', datos.motores['opencode-go'].catalogo_completo === false && leido.go_catalogo_completo === false && leido.go_modelos_que_entrenan === true);
    const vuelta = ajustesGeneral.aplicarGeneral(datos, { go_catalogo_completo: true, go_modelos_que_entrenan: false });
    check('los valores de fábrica no quedan en el archivo', !('catalogo_completo' in vuelta.motores['opencode-go']) && !('modelos_que_entrenan' in vuelta.motores['opencode-go']));
    check('set_config: solo global', /motores\.opencode-go\.\$\{casilla\}\\` solo se guarda con scope "global"/.test(fs.readFileSync(path.join(MCP, 'index.js'), 'utf8')));
  });

  await group('D7 — al escribir, un rol roto no impide guardar otro', async () => {
    niveles.fijarCatalogoGo(catalogoGo.normalizar(DATOS));
    const home = tmp('feat247-escr-');
    const datos = { motores: { roles: { texto: { motor: 'opencode-go', modelo: 'asis-1' }, 'alma:alya': { motor: 'opencode-go', modelo: 'glm-5.3' } } } };
    const r = configMotores.aplicarRol(datos, 'review', { motor: 'opencode-go', modelo: 'glm-5.3' }, { homeDir: home });
    check('se guarda review y el rol roto sale', r.ok && r.roles.review && !r.roles.texto && r.roles['alma:alya'], JSON.stringify(r));
    niveles.olvidarCatalogoGo();
  });

  await group('D4, D10 — la sonda de sin-tools y la regla del cupo', async () => {
    niveles.fijarCatalogoGo(catalogoGo.normalizar(DATOS));
    const home = tmp('feat247-sondas-');
    let ahora = Date.now();
    const pedidas = [];
    let respuestaSonda = () => ({ success: true, respuesta: { model: 'mimo-v2.6-flash', choices: [{ message: { content: 'FARO7319' }, finish_reason: 'stop' }] } });
    const ctx = (modelo) => sondasGo.crearContextoSondas({ modelo, homeDir: home, preguntar: async (spec) => { pedidas.push(spec); return respuestaSonda(spec); }, ahora: () => ahora });
    check('mimo es barato; kimi y hy4 no', sondasGo.esBarato('mimo-v2.6-flash') && !sondasGo.esBarato('kimi-k3') && !sondasGo.esBarato('hy4'));
    const h = sondasGo.huellaDe('mimo-v2.6-flash', { perfil: 'sin-tools' });
    check('la huella de sin-tools de un derivado no lleva la versión', h && !('versionLagrange' in h) && h.sonda && h.forma);
    check('la de la tabla, sí', 'versionLagrange' in sondasGo.huellaDe('deepseek-v4.1-flash', { perfil: 'lectura' }));
    check('sin sonda, preflight frena el derivado (sin-tools)', !(sondasGo.puede('mimo-v2.6-flash', 'sin-tools', { homeDir: home })).ok);
    let disparos = 0;
    const pre = await go.preflight({ perfil: 'sin-tools', modelo: 'kimi-k3' }, {
      leerKeyOpencodeGo: async () => ({ key: 'k' }), modelosServidos: async () => ({ ok: true, ids: DATOS.map((d) => d.id) }), cupoSinEsperar: () => null,
      homeDir: home, dispararSondas: () => { disparos++; return false; }
    });
    check('preflight: causa sondas y «falta sondearlo desde la ficha» si no salió', !pre.ok && pre.causa === 'sondas' && /desde la ficha/.test(pre.motivo) && disparos === 1, JSON.stringify(pre));
    await ctx('kimi-k3').dispararSiHaceFalta();
    check('lo caro nunca se sondea solo', pedidas.length === 0);
    await ctx('mimo-v2.6-flash').dispararSiHaceFalta();
    await new Promise((r) => setTimeout(r, 50));
    check('lo barato, sí: un solo pedido de sin-tools (y las de lectura/edición no corren sin su bucle)', pedidas.length === 1, String(pedidas.length));
    const cuerpo = pedidas[0].cuerpo;
    check('el pedido más chico: max_tokens acotado, sin thinking, sin tools', cuerpo.max_tokens === sondasGo.MAX_TOKENS_SIN_TOOLS && !('thinking' in cuerpo) && !('tools' in cuerpo) && cuerpo.messages.length === 1);
    check('pasó: ahora puede', sondasGo.puede('mimo-v2.6-flash', 'sin-tools', { homeDir: home }).ok);
    const hy = sondasGo.pedidoSinTools('hy4');
    check('el esfuerzo más bajo declarado (hy4: none)', hy.cuerpo.reasoning_effort === 'none');
    // Una falla por respuesta no se repite sola.
    pedidas.length = 0;
    respuestaSonda = () => ({ success: true, respuesta: { model: 'glm-5.3-flash', choices: [{ message: { content: 'otra cosa' }, finish_reason: 'stop' }] } });
    niveles.fijarCatalogoGo([...catalogoGo.normalizar(DATOS), catalogoGo.fichaDe(crudo('glm-5.3-flash', { tope: 60, entrada: 0.15, salida: 0.5 }))]);
    const f = ctx('glm-5.3-flash');
    await f.correrAhora(['sin-tools']);
    check('respuesta mala: falla', !sondasGo.puede('glm-5.3-flash', 'sin-tools', { homeDir: home }).ok && pedidas.length === 1);
    await f.dispararSiHaceFalta(); await new Promise((r) => setTimeout(r, 50));
    check('una falla por respuesta no se repite sola', pedidas.length === 1);
    // R1 F7 — La palabra sola: devolver el pedido entero no pasa; comillas o punto final, sí.
    const conTexto = (t) => sondasGo.evaluarSinTools({ success: true, respuesta: { model: 'm', choices: [{ message: { content: t }, finish_reason: 'stop' }] } }, 'm').resultado;
    check('el eco del pedido falla; la palabra con comillas o punto pasa', conTexto(sondasGo.PROMPT_SIN_TOOLS) === 'falla' && conTexto('"FARO7319".') === 'pasa' && conTexto(' FARO7319\n') === 'pasa' && conTexto('faro7319') === 'falla');
    // Lo pasajero: inconclusa, sin reintento en el acto; una vez por hora.
    pedidas.length = 0;
    respuestaSonda = () => ({ success: false, status: 502, error: 'OpenCode Go no responde (502). Probá de nuevo.', causa: 'caido' });
    niveles.fijarCatalogoGo([...catalogoGo.normalizar(DATOS), catalogoGo.fichaDe(crudo('longcat-2.5', { tope: 60, entrada: 0.3, salida: 1.2 }))]);
    const l = ctx('longcat-2.5');
    await l.correrAhora(['sin-tools']);
    const v = sondas.vigencia(sondasGo.claveDe('longcat-2.5'), 'sin-tools', sondasGo.huellaDe('longcat-2.5', { perfil: 'sin-tools' }), home);
    check('un 502: inconclusa pasajera, un solo pedido (sin reintento en el acto)', v.entrada.resultado === 'inconclusa' && pedidas.length === 1, JSON.stringify(v.entrada && v.entrada.sondas));
    ahora += 10 * 60 * 1000;
    await l.dispararSiHaceFalta(); await new Promise((r) => setTimeout(r, 50));
    check('antes de la hora, no se repite', pedidas.length === 1);
    ahora += 60 * 60 * 1000;
    await l.dispararSiHaceFalta(); await new Promise((r) => setTimeout(r, 50));
    check('pasada la hora, se repite una vez', pedidas.length === 2);
    niveles.olvidarCatalogoGo();
    check('una provisional no se sondea', /todavía no se leyó/.test((await ctx('mimo-v2.6-flash').correrAhora(['sin-tools'])).motivo || ''));
    // R2 F1 — Un modelo que entrena (gratis: se sondearía solo) no recibe sondas con su casilla apagada.
    niveles.fijarCatalogoGo(catalogoGo.normalizar(DATOS));
    pedidas.length = 0;
    const beam = ctx('beam-contributor');
    const rb = await beam.correrAhora(['sin-tools']);
    await beam.dispararSiHaceFalta(); await new Promise((r) => setTimeout(r, 50));
    check('lo que entrena no se sondea (ni a pedido ni solo)', pedidas.length === 0 && /no se le mandó nada/.test(rb.motivo || ''), JSON.stringify(rb));
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'antigravity.json'), JSON.stringify({ motores: { 'opencode-go': { modelos_que_entrenan: true } } }));
    respuestaSonda = () => ({ success: true, respuesta: { model: 'beam-contributor', choices: [{ message: { content: 'FARO7319' }, finish_reason: 'stop' }] } });
    await beam.correrAhora(['sin-tools']);
    check('con la casilla prendida (config global), sí', pedidas.length === 1);
    niveles.olvidarCatalogoGo();
  });

  await group('D9 — :refrescar y :sondear por el núcleo', async () => {
    const { crearNucleoWeb } = await import(pathToFileURL(path.join(ROOT, 'telegram-bridge', 'web', 'nucleo.js')).href);
    const bot = { almasDisponibles: () => [] };
    const llamadas = [];
    const falsos = {
      refrescarGo: async () => ({ ok: true, enPausa: true, reintentarEnMs: 12000 }),
      sondearGo: async (modelo, perfil) => { llamadas.push([modelo, perfil]); return modelo === 'nada' ? { codigo: 404, motivo: 'OpenCode Go no ofrece nada.' } : modelo === 'ocupado' ? { codigo: 409, motivo: 'Ya hay una sonda.' } : { resultado: 'pasa', motivo: null }; }
    };
    const nucleo = crearNucleoWeb({ bot, almas: {}, motores: falsos });
    const r = await nucleo.refrescarGo();
    check(':refrescar en pausa', r.ok && r.enPausa && r.reintentarEnMs === 12000);
    check(':refrescar sin key: 400 sin-key', (await crearNucleoWeb({ bot, almas: {}, motores: { refrescarGo: async () => ({ ok: false, sinKey: true }) } }).refrescarGo()).codigo === 400);
    check(':sondear pasa', (await nucleo.sondearGo({ modelo: 'mimo-v2.6-flash', perfil: 'sin-tools' })).resultado.resultado === 'pasa');
    check(':sondear 404 y 409', (await nucleo.sondearGo({ modelo: 'nada', perfil: 'lectura' })).codigo === 404 && (await nucleo.sondearGo({ modelo: 'ocupado', perfil: 'lectura' })).codigo === 409);
    check('sin motores: 503', (await crearNucleoWeb({ bot, almas: {} }).sondearGo({})).codigo === 503);
    const fuenteBot = fs.readFileSync(path.join(ROOT, 'telegram-bridge', 'bot.js'), 'utf8');
    check('bot: la capacidad y la validación de :sondear (400 perfil/modelo, 404, 409)', /catalogoGo: true/.test(fuenteBot) && /codigo: 404/.test(fuenteBot) && /codigo: 409/.test(fuenteBot) && /campo: 'perfil'/.test(fuenteBot));
    const contrato = JSON.parse(fs.readFileSync(path.join(ROOT, 'telegram-bridge', 'web', 'contrato-v2.json'), 'utf8'));
    check('el contrato declara catalogoGo', contrato.agregados.capacidades.properties.capacidades.properties.catalogoGo.type === 'boolean');
  });

  for (const d of temporales) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
  process.exit(report() ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
