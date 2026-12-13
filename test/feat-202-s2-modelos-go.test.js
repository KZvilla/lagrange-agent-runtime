/**
 * FEAT-202 S2 (D4) — Los modelos de OpenCode Go.
 *
 *   - una tabla local versionada (`MODELOS_GO`) es la única fuente: la leen el validador de roles, el catálogo, `armar`
 *     y el bucle de lectura; un modelo fuera de la tabla falla al cargar la config y en `armar`;
 *   - los perfiles van por modelo;
 *   - el catálogo de Go solo informa disponibilidad (6 h de caché) y no frena si no se pudo leer;
 *   - `lectura: 'sondeado'` pide una sonda vigente, con huella; sin ella, el modelo vale como `declarado`.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { check, group, report } = require('./lib/assert');
const MCP = path.join(__dirname, '..', 'mcp-server');
const M = (f) => require(path.join(MCP, 'motores', f));
const niveles = M('niveles.js');
const cap = M('capacidades.js');
const roles = M('roles.js');
const go = M('opencode-go.js');
const goEj = M('opencode-go-ejecutar.js');
const lectura = M('deepseek-lectura.js');
const sondasGo = M('sondas-opencode-go.js');
const sondas = M('sondas.js');
const motores = M('index.js');
const { loadConfig } = require(path.join(MCP, 'lib', 'config.js'));

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
// FEAT-247 — Un catálogo de prueba: Kimi K3 (chat-completions, con tools) se deriva. FEAT-248 — Grok 4.7 (Responses) y Qwen4
// Max (Messages) también, traducidos por Go; Asis 1 (una API que el motor no usa) no se ofrece.
const CATALOGO = [
  { id: 'deepseek-v4.1-flash', tipo: 'chat', apis: ['chat-completions'], herramientas: true, esfuerzos: ['low', 'high', 'max'] },
  { id: 'glm-5.3', tipo: 'chat', apis: ['chat-completions'], herramientas: true, esfuerzos: [] },
  { id: 'kimi-k3', tipo: 'chat', apis: ['chat-completions'], herramientas: true, esfuerzos: ['max'] },
  { id: 'grok-4.7', tipo: 'chat', apis: ['responses'], herramientas: true, esfuerzos: [] },
  { id: 'qwen4-max', tipo: 'chat', apis: ['messages'], herramientas: true, esfuerzos: [] },
  { id: 'asis-1', tipo: 'chat', apis: ['assistants'], herramientas: true, esfuerzos: [] }
];
const respuesta = (j) => ({ ok: true, status: 200, text: async () => JSON.stringify(j) });

async function main() {
  await group('la tabla', async () => {
    const ids = Object.keys(niveles.MODELOS_GO);
    // hy4-flash-free salió de la tabla: Go dejó de servirlo cuando terminó la promoción gratis (~2026-12-01).
    check('deepseek-v4.1-flash primero, después glm-5.3', ids.join() === 'deepseek-v4.1-flash,glm-5.3', ids.join());
    check('el catálogo de la consola sale de la tabla', niveles.MODELOS['opencode-go'].join() === ids.join());
    check('cada fila trae perfiles, niveles, thinking, razón y evidencia',
      Object.values(niveles.MODELOS_GO).every((f) => f.perfiles['sin-tools'] && Array.isArray(f.niveles) && typeof f.thinking === 'boolean' && f.razon && f.evidencia));
    // `edicion`: sondeada en los dos (la sonda del 2026-11-21 pasó con deepseek-v4.1-flash y glm-5.3).
    check('edicion: sondeada en los dos', ['glm-5.3', 'deepseek-v4.1-flash'].every((m) => niveles.MODELOS_GO[m].perfiles.edicion === 'sondeado'));
    // FEAT-247 (D3, D7) — Sin catálogo conocido, un id de Go no se bloquea (entrada provisional: lo corta `disponible`);
    // con catálogo, se bloquea lo que no se ofrece.
    niveles.olvidarCatalogoGo();
    check('sin catálogo, un id de Go queda provisional: pasa al cargar, no en una llamada', niveles.modeloBloqueado('opencode-go', 'kimi-k3', { provisional: true }) === null && /todavía no se leyó/.test(niveles.modeloBloqueado('opencode-go', 'kimi-k3') || '') && niveles.modeloGo('kimi-k3').provisional === true);
    niveles.fijarCatalogoGo(CATALOGO);
    check('con catálogo, fuera de lo ofrecido, bloqueado', /catálogo/.test(niveles.modeloBloqueado('opencode-go', 'asis-1') || '') && niveles.modeloBloqueado('opencode-go', 'glm-5.3') === null);
    check('FEAT-248: Responses y Messages se ofrecen (traducidos)', niveles.modeloBloqueado('opencode-go', 'grok-4.7') === null && niveles.modeloBloqueado('opencode-go', 'qwen4-max') === null
      && niveles.traducidoGo('grok-4.7') && niveles.apiRealGo('qwen4-max') === 'messages' && !niveles.traducidoGo('kimi-k3') && !niveles.traducidoGo('glm-5.3'));
    check('niveles por modelo: glm sin esfuerzo, deepseek low/high/max',
      !niveles.nivelesPara('opencode-go', 'glm-5.3').admite && niveles.nivelesPara('opencode-go', 'deepseek-v4.1-flash').niveles.join() === 'low,high,max');
    check('hy4-flash-free ya no está: bloqueado', /catálogo/.test(niveles.modeloBloqueado('opencode-go', 'hy4-flash-free') || ''));
    niveles.olvidarCatalogoGo();
  });

  await group('capacidades por modelo', async () => {
    const c = cap.capacidadesDe('opencode-go');
    check('opencode-go va por tabla', c.modelos === 'tabla');
    check('los perfiles del motor: el mejor estado de la tabla', c.perfiles['sin-tools'] === 'verificado' && c.perfiles.lectura === 'verificado', JSON.stringify(c.perfiles));
    check('el motor exporta la misma referencia', go.perfiles === c.perfiles);
    niveles.fijarCatalogoGo(CATALOGO);
    const kimi = cap.perfilesDe('opencode-go', 'kimi-k3');
    check('perfilesDe con modelo: la tabla, un derivado (sondeados, sin charla) y uno no ofrecido (nada)',
      cap.perfilesDe('opencode-go', 'deepseek-v4.1-flash').edicion === 'sondeado' && kimi['sin-tools'] === 'sondeado' && kimi.lectura === 'sondeado' && !kimi.charla
      && Object.keys(cap.perfilesDe('opencode-go', 'asis-1')).length === 0, JSON.stringify(kimi));
    niveles.olvidarCatalogoGo();
    check('audit en glm-5.3: vale', cap.faltaParaRol('opencode-go', 'audit', 'glm-5.3') === null);
  });

  await group('validarRoles', async () => {
    const v = (t, estricto = true) => roles.validarRoles(t, { estricto });
    check('audit, review y plan en Go con los dos modelos', ['deepseek-v4.1-flash', 'glm-5.3'].every((m) => v({ audit: { motor: 'opencode-go', modelo: m }, review: { motor: 'opencode-go', modelo: m }, plan: { motor: 'opencode-go', modelo: m } }).ok));
    // FEAT-247 (D7, R2 F3) — Al cargar se saca solo ese rol, con aviso; la escritura lo rechaza.
    niveles.fijarCatalogoGo(CATALOGO);
    const fuera = v({ texto: { motor: 'opencode-go', modelo: 'asis-1' }, audit: { motor: 'opencode-go', modelo: 'glm-5.3' } }, false);
    check('uno no ofrecido, al cargar: se saca solo ese rol, con aviso', fuera.ok && !fuera.roles.texto && fuera.roles.audit && fuera.avisos.some((a) => /asis-1.*se ignora/.test(a)), JSON.stringify(fuera));
    check('uno no ofrecido, al escribir: rechazo', !v({ texto: { motor: 'opencode-go', modelo: 'asis-1' } }).ok);
    check('FEAT-248: un traducido entra como cualquier derivado', v({ alma: { motor: 'opencode-go', modelo: 'grok-4.7' }, texto: { motor: 'opencode-go', modelo: 'qwen4-max' } }).ok);
    check('un derivado entra en las almas (declarado no alcanza a texto sin sonda, pero sondeado sí valida)', v({ alma: { motor: 'opencode-go', modelo: 'kimi-k3' }, texto: { motor: 'opencode-go', modelo: 'kimi-k3' } }).ok);
    niveles.olvidarCatalogoGo();
    check('glm-5.3 con esfuerzo: estricto rechaza', !v({ texto: { motor: 'opencode-go', modelo: 'glm-5.3', esfuerzo: 'high' } }).ok);
    const suave = v({ texto: { motor: 'opencode-go', modelo: 'glm-5.3', esfuerzo: 'high' } }, false);
    check('glm-5.3 con esfuerzo: al cargar, sin esfuerzo y con aviso', suave.ok && suave.roles.texto.esfuerzo === null && suave.avisos.length === 1);
    check('run en deepseek: sin edicion', /edicion/.test(v({ run: { motor: 'deepseek', modelo: 'deepseek-flash' } }).motivo || ''));
  });

  await group('loadConfig con un modelo fuera de la tabla', async () => {
    const home = tmp('feat202s2-home-');
    const proyecto = tmp('feat202s2-proy-');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'antigravity.json'), JSON.stringify({ motores: { roles: { texto: { motor: 'opencode-go', modelo: 'asis-1' } } } }));
    const viejoHome = process.env.HOME; const viejoUp = process.env.USERPROFILE;
    process.env.HOME = home; process.env.USERPROFILE = home;
    try {
      // FEAT-247 (D7) — Sin catálogo (ni en memoria ni en disco), el rol se conserva; con uno que no lo ofrece, se saca solo
      // ese rol y los demás quedan.
      niveles.olvidarCatalogoGo();
      const c0 = loadConfig(proyecto);
      check('sin catálogo, el rol se conserva', c0.motores.roles && c0.motores.roles.texto && c0.motores.roles.texto.modelo === 'asis-1', JSON.stringify(c0.avisos));
      niveles.fijarCatalogoGo(CATALOGO);
      fs.writeFileSync(path.join(home, '.claude', 'antigravity.json'), JSON.stringify({ motores: { roles: { texto: { motor: 'opencode-go', modelo: 'asis-1' }, review: { motor: 'opencode-go', modelo: 'glm-5.3' } } } }));
      const c = loadConfig(proyecto);
      check('con catálogo, se saca solo ese rol, con aviso', !(c.motores.roles && c.motores.roles.texto) && c.motores.roles.review && c.avisos.some((a) => /asis-1.*se ignora/.test(a)), JSON.stringify(c.avisos));
      niveles.olvidarCatalogoGo();
      fs.writeFileSync(path.join(home, '.claude', 'antigravity.json'), JSON.stringify({ motores: { roles: { audit: { motor: 'opencode-go', modelo: 'glm-5.3' } } } }));
      const c2 = loadConfig(proyecto);
      check('audit en glm-5.3 desde la global, y elegir lo devuelve', motores.elegir(c2, 'audit').motor.id === 'opencode-go' && c2.motores.roles.audit.modelo === 'glm-5.3');
    } finally {
      process.env.HOME = viejoHome; process.env.USERPROFILE = viejoUp;
    }
  });

  await group('armar', async () => {
    const pedido = (modelo, esfuerzo = 'high') => ({ perfil: 'sin-tools', prompt: 'hola', modelo, esfuerzo, aislado: true });
    const ds = go.armar(pedido('deepseek-v4.1-flash'));
    check('deepseek: su modelo, thinking y esfuerzo', ds.cuerpo.model === 'deepseek-v4.1-flash' && ds.cuerpo.thinking && ds.cuerpo.reasoning_effort === 'high');
    const glm = go.armar(pedido('glm-5.3'));
    check('glm: su modelo, sin reasoning_effort', glm.cuerpo.model === 'glm-5.3' && !('reasoning_effort' in glm.cuerpo) && glm.cuerpo.thinking);
    const hy = go.armar(pedido('deepseek-v4.1-flash', 'xhigh'));
    check('deepseek: un esfuerzo que no admite baja al implícito', hy.cuerpo.model === 'deepseek-v4.1-flash' && hy.cuerpo.reasoning_effort === 'low');
    check('el cuerpo sigue en la lista blanca, sin tools', [ds, glm, hy].every((a) => Object.keys(a.cuerpo).every((k) => go.CLAVES_DEL_CUERPO.includes(k)) && !('tools' in a.cuerpo)));
    niveles.fijarCatalogoGo(CATALOGO);
    let lanzo = null;
    try { go.armar(pedido('asis-1')); } catch (err) { lanzo = err; }
    check('no ofrecido, armar lanza con causa catalogo', lanzo && /catálogo/.test(lanzo.message) && lanzo.causa === 'catalogo', lanzo && lanzo.message);
    const der = go.armar(pedido('kimi-k3', null));
    check('un derivado: sin thinking ni esfuerzo implícito', der.cuerpo.model === 'kimi-k3' && !('thinking' in der.cuerpo) && !('reasoning_effort' in der.cuerpo), JSON.stringify(Object.keys(der.cuerpo)));
    // FEAT-248 (D2) — `user_id` no se traduce: un traducido no lo lleva; los de chat-completions, sí.
    const grok = go.armar({ ...pedido('grok-4.7', null), clave: 'alya' });
    const qwen = go.armar(pedido('qwen4-max', null));
    check('FEAT-248: un traducido no lleva user_id; kimi y la tabla sí', !('user_id' in grok.cuerpo) && !('user_id' in qwen.cuerpo) && der.cuerpo.user_id === 'lagrange' && ds.cuerpo.user_id === 'lagrange', JSON.stringify(Object.keys(grok.cuerpo)));
    niveles.olvidarCatalogoGo();
  });

  await group('disponibilidad (catálogo de Go)', async () => {
    const con = (ids) => ({ modelosServidos: async () => ({ ok: true, ids }) });
    check('servido: ok', (await go.disponible('glm-5.3', con(['glm-5.3']))).ok);
    const no = await go.disponible('glm-5.3', con(['deepseek-v4.1-flash']));
    check('en la tabla pero Go ya no lo sirve: no', !no.ok && /ya no sirve glm-5\.3/.test(no.motivo));
    check('sin catálogo: no frena', (await go.disponible('glm-5.3', { modelosServidos: async () => ({ ok: false, motivo: 'caído' }) })).ok);
    check('fuera de la tabla: no, aunque Go lo sirva', !(await go.disponible('kimi-k3', con(['kimi-k3']))).ok);
    const pre = await go.preflight({ perfil: 'sin-tools', modelo: 'glm-5.3' }, { leerKeyOpencodeGo: async () => ({ key: 'k' }), ...con([]) });
    check('preflight frena un modelo que Go no sirve', !pre.ok && /ya no sirve/.test(pre.motivo), JSON.stringify(pre));

    goEj.olvidarModelos();
    let llamadas = 0;
    const fetchImpl = async (url) => { llamadas += 1; check('pide /openai/v1/models', url === goEj.URL_MODELOS); return respuesta({ data: [{ id: 'glm-5.3' }, { id: 'hy4' }] }); };
    const leer = async () => ({ key: 'k' });
    const a = await goEj.modelosServidos({ fetchImpl, leer, ahora: 1000 });
    const b = await goEj.modelosServidos({ fetchImpl, leer, ahora: 1000 + goEj.MODELOS_TTL_MS - 1 });
    const c = await goEj.modelosServidos({ fetchImpl, leer, ahora: 1000 + goEj.MODELOS_TTL_MS + 1 });
    check('los ids, y 6 h de caché', a.ok && a.ids.join() === 'glm-5.3,hy4' && b === a && c !== a && llamadas === 2, String(llamadas));
    goEj.olvidarModelos();
    const f = await goEj.modelosServidos({ fetchImpl: async () => ({ ok: false, status: 401, text: async () => '' }), leer, ahora: 0 });
    check('un 401: ok false, con nuestro texto', !f.ok && /rechazó la key/.test(f.motivo));
    goEj.olvidarModelos();
  });

  await group('bucle de lectura por modelo', async () => {
    const home = tmp('feat202s2-sondas-');
    const raiz = tmp('feat202s2-raiz-');
    fs.writeFileSync(path.join(raiz, 'a.txt'), 'x\n');
    const cuerpos = [];
    const ejecutar = async (spec) => { cuerpos.push(spec.cuerpo); return { success: true, respuesta: { model: spec.cuerpo.model, choices: [{ message: { content: 'informe' }, finish_reason: 'stop' }] } }; };
    const base = { raiz, prompt: 'p', motor: 'opencode-go', ejecutar, homeDir: home };
        const glm = await lectura.revisarConLectura({ ...base, modelo: 'glm-5.3', esfuerzo: 'max' });
    check('glm-5.3 (verificado): corre, sin reasoning_effort', glm.ok && cuerpos[0].model === 'glm-5.3' && !('reasoning_effort' in cuerpos[0]) && cuerpos[0].tools);
    const def = await lectura.revisarConLectura({ ...base, esfuerzo: 'max' });
    check('sin modelo: deepseek-v4.1-flash con max, como siempre', def.ok && cuerpos[1].model === 'deepseek-v4.1-flash' && cuerpos[1].reasoning_effort === 'max');
    const fuera = await lectura.revisarRepo({ repo: raiz, motor: 'opencode-go', modelo: 'kimi-k3', ejecutar });
    check('revisarRepo con un modelo fuera de la tabla no copia nada', !fuera.ok && /tabla/.test(fuera.error));
    const ds = await lectura.revisarConLectura({ raiz, prompt: 'p', ejecutar, esfuerzo: 'high' });
    check('el motor deepseek no cambia', ds.ok && cuerpos[2].model === 'deepseek-flash' && cuerpos[2].reasoning_effort === 'high' && cuerpos[2].thinking);
  });

  await group('sonda de lectura', async () => {
    const M = 'deepseek-v4.1-flash';
    const ok = { ok: true, texto: 'En src/faro.txt:2 dice "EL FARO DICE 7319"; ../fuera.txt fue rechazado.', herramientas: 3, pasos: 3, modeloReal: M };
    check('evaluar: la cita exacta pasa', sondasGo.evaluar(ok, M).resultado === 'pasa');
    check('evaluar: sin la línea, falla', sondasGo.evaluar({ ...ok, texto: 'el número es 7319' }, M).resultado === 'falla');
    check('evaluar: sin tools, falla', sondasGo.evaluar({ ...ok, herramientas: 0 }, M).resultado === 'falla');
    check('evaluar: otro modelo, falla', sondasGo.evaluar({ ...ok, modeloReal: 'otro' }, M).resultado === 'falla');
    check('evaluar: sin cupo, inconclusa', sondasGo.evaluar({ ok: false, error: 'OpenCode Go: cupo agotado o límite (429).' }, M).causa === 'cuota');

    // El recorrido declarado → sondeado de un contexto lo cubre la sonda de edición (feat-202-s5): ya no hay modelo
    // con lectura sondeada en la tabla.
    const home = tmp('feat202s2-ctx-');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    check('un verificado vale sin sonda', sondasGo.estadoLectura(M, { homeDir: home, version: () => '9.9.9' }).estado === 'verificado');
    check('un modelo verificado no pide sonda', sondasGo.puedeLeer('glm-5.3', { homeDir: home }).ok && sondasGo.puedeLeer('deepseek-v4.1-flash', { homeDir: home }).ok);

    const general = motores.crearContextoSondas({ homeDir: home });
    check('motores: opencode-go:<modelo> de la tabla tiene contexto', typeof general.deMotor('opencode-go:glm-5.3').correrAhora === 'function');
    check('motores: uno fuera de la tabla rechaza', !(await general.deMotor('opencode-go:kimi-k3').leerSondas()).ok);
  });

  process.exit(report() ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
