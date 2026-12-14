/**
 * FEAT-248 S1 — Los modelos de Go que hablan otras APIs (Responses, Messages, Google), por la traducción del
 * chat-completions de Go.
 *
 *   D1  se ofrecen los de chat con cualquiera de las cinco APIs; `traducido` y `apiReal` salen de `apis`
 *   D2  sin `user_id` en los tres cuerpos (armar, lectura/edición, sonda) para un traducido; con él, para el resto
 *   D3  la huella de la sonda de un traducido, con su propia forma
 *   D5  la casilla «Modelos de otras APIs»: piezas, selectores, disponible, ficha, sondas
 *   D6  la proyección v2, la capacidad y el contrato
 *   R3 F3  la edición no se sondea sola sin un `pasa` de lectura, ni en la misma corrida si la lectura falló
 *   R3 F4  un 400 real de un derivado deja `falla` en su sonda; uno de la tabla, no
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { check, group, report } = require('./lib/assert');
const ROOT = path.join(__dirname, '..');
const MCP = path.join(ROOT, 'mcp-server');
const M = (f) => require(path.join(MCP, 'motores', f));
const niveles = M('niveles.js');
const catalogoGo = M('catalogo-go.js');
const go = M('opencode-go.js');
const roles = M('roles.js');
const admiten = M('admiten.js');
const sondasGo = M('sondas-opencode-go.js');
const sondas = M('sondas.js');
const proy = M('proyeccion.js');
const motores = M('index.js');
const configMotores = M('config-motores.js');
const causas = M('causas.js');
const lectura = M('lectura-api.js');
const ed = M('edicion-api.js');
const { loadConfig } = require(path.join(MCP, 'lib', 'config.js'));
const ajustesGeneral = require(path.join(MCP, 'lib', 'ajustes-general.js'));

const temporales = [];
const tmp = (p) => { const d = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), p)); temporales.push(d); return d; };
const conHome = async (home, fn) => {
  const viejoHome = process.env.HOME; const viejoUp = process.env.USERPROFILE;
  process.env.HOME = home; process.env.USERPROFILE = home;
  try { return await fn(); } finally { process.env.HOME = viejoHome; process.env.USERPROFILE = viejoUp; }
};
const globalCon = (home, datos) => {
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'antigravity.json'), JSON.stringify(datos));
};

/** Una entrada cruda de `/models`, con la forma de S0. */
const crudo = (id, api, extra = {}) => ({
  id, object: 'model', name: id, type: extra.type || 'chat',
  modalities: { input: ['text'], output: ['text'] },
  capabilities: { tools: { supported: extra.tools !== false }, reasoning: { supported: true, effort: extra.effort || [] } },
  limit: { context: 200000, output: 32000 },
  cost: { text: { input: { price: extra.entrada ?? 0 }, output: { price: extra.salida ?? 0 } } },
  api: Object.fromEntries(api.map((a) => [a, { base_url: 'x' }])),
  go: { monthly_usage: { go: extra.tope ?? 60 }, training: Boolean(extra.training), zdr: true }
});
const DATOS = [
  crudo('deepseek-v4.1-flash', ['chat-completions'], { effort: ['low', 'high', 'max'], tope: 100, entrada: 0.15, salida: 0.6 }),
  crudo('glm-5.3', ['chat-completions'], { tope: 200, entrada: 1.4, salida: 4.4 }),
  crudo('mimo-v2.6-flash', ['chat-completions'], { tope: 60, entrada: 0.14, salida: 0.28 }),
  crudo('muse-ember-1.1-free', ['responses']),
  crudo('subq-savant-1.4-free', ['responses']),
  crudo('qwen3.8-flash', ['messages'], { entrada: 0.1, salida: 0.4 }),
  crudo('gemini-4-argon', ['generate-content', 'interactions'], { entrada: 4, salida: 18 }),
  crudo('muse-spark-1.3', ['responses'], { training: true }),
  crudo('asis-1', ['assistants']),
  crudo('jev-1.14', ['systemone'], { type: 'decision' })
];
const FICHAS = catalogoGo.normalizar(DATOS);
const EMBER = 'muse-ember-1.1-free';
const SERVIDO = { modelosServidos: async () => ({ ok: true, ids: DATOS.map((d) => d.id) }), cupoSinEsperar: () => null };
const APAGADA = { motores: { 'opencode-go': { modelos_traducidos: false } } };

/** Un ejecutor falso que contesta un final y guarda cada cuerpo. */
function ejecutorFinal(texto = 'listo') {
  const specs = [];
  const ejecutar = async (spec) => {
    specs.push(spec);
    return { success: true, respuesta: { model: spec.cuerpo.model, choices: [{ message: { role: 'assistant', content: texto }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2 } } };
  };
  return { ejecutar, specs };
}

function repoChico() {
  const padre = tmp('feat248-repo-');
  const raiz = path.join(padre, 'repo');
  fs.mkdirSync(path.join(raiz, 'src'), { recursive: true });
  fs.writeFileSync(path.join(raiz, 'src', 'a.txt'), 'uno\n');
  return raiz;
}

async function main() {
  await group('D1 — qué se ofrece y qué es traducido', async () => {
    const f = (id) => FICHAS.find((x) => x.id === id);
    check('ofrecibleGo: chat-completions, responses, messages, generate-content', ['mimo-v2.6-flash', EMBER, 'qwen3.8-flash', 'gemini-4-argon'].every((id) => niveles.ofrecibleGo(f(id))));
    check('ofrecibleGo: una API que el motor no usa, o un tipo que no es chat, no', !niveles.ofrecibleGo(f('asis-1')) && !niveles.ofrecibleGo(f('jev-1.14')));
    check('solo interactions también vale', niveles.ofrecibleGo({ tipo: 'chat', apis: ['interactions'] }));
    niveles.olvidarCatalogoGo();
    check('sin catálogo: nada es traducido', !niveles.traducidoGo(EMBER) && niveles.apiRealGo(EMBER) === null);
    niveles.fijarCatalogoGo(FICHAS);
    check('Ember: traducido desde responses', niveles.traducidoGo(EMBER) && niveles.apiRealGo(EMBER) === 'responses');
    check('Qwen3.8 Flash: messages; Gemini: generate-content (la primera aceptada)', niveles.apiRealGo('qwen3.8-flash') === 'messages' && niveles.apiRealGo('gemini-4-argon') === 'generate-content');
    check('la tabla y un derivado de chat-completions no son traducidos', !niveles.traducidoGo('glm-5.3') && !niveles.traducidoGo('mimo-v2.6-flash') && niveles.apiRealGo('mimo-v2.6-flash') === null);
    check('lo que no se ofrece no es traducido', !niveles.traducidoGo('asis-1'));
    const e = niveles.modeloGo(EMBER);
    check('la entrada derivada lleva traducido y apiReal (R1 F5)', e.derivado && e.traducido === true && e.apiReal === 'responses' && !niveles.modeloGo('mimo-v2.6-flash').traducido);
    check('un traducido es un derivado más: sondeado, sin charla', e.perfiles['sin-tools'] === 'sondeado' && !e.perfiles.charla && e.thinking === false);
    check('se ofrecen en MODELOS', niveles.MODELOS['opencode-go'].includes(EMBER) && niveles.MODELOS['opencode-go'].includes('gemini-4-argon') && !niveles.MODELOS['opencode-go'].includes('asis-1'));
    check('el motivo de bloqueo nombra las APIs nuevas', /Responses, Messages/.test(niveles.modeloBloqueado('opencode-go', 'asis-1') || ''));
    check('el catálogo en disco no cambia de formato (la ficha no lleva traducido)', !('traducido' in f(EMBER)) && catalogoGo.VERSION === 1);
  });

  await group('D2 — sin user_id para un traducido, en los tres cuerpos', async () => {
    niveles.fijarCatalogoGo(FICHAS);
    const pedido = (modelo, extra = {}) => ({ perfil: 'sin-tools', prompt: 'hola', modelo, aislado: true, ...extra });
    const ember = go.armar(pedido(EMBER, { clave: 'bananero' }));
    const mimo = go.armar(pedido('mimo-v2.6-flash'));
    check('armar: Ember sin user_id; mimo y glm con', !('user_id' in ember.cuerpo) && mimo.cuerpo.user_id === 'lagrange' && go.armar(pedido('glm-5.3')).cuerpo.user_id === 'lagrange', JSON.stringify(Object.keys(ember.cuerpo)));
    check('armar: el cuerpo de Ember sigue en la lista blanca', Object.keys(ember.cuerpo).every((k) => go.CLAVES_DEL_CUERPO.includes(k)));
    check('pedidoSinTools: Ember sin user_id; mimo con', !('user_id' in sondasGo.pedidoSinTools(EMBER).cuerpo) && sondasGo.pedidoSinTools('mimo-v2.6-flash').cuerpo.user_id === 'lagrange-sonda');
    check('armarCuerpo: con userId lo pone; con null no', lectura.armarCuerpo({ messages: [], userId: 'x' }).user_id === 'x' && !('user_id' in lectura.armarCuerpo({ messages: [], userId: null })));
    check('armarCuerpo: DeepSeek sigue con su user_id de fábrica', lectura.armarCuerpo({ messages: [] }).user_id === 'lagrange-lectura');
    const raiz = repoChico();
    const a = ejecutorFinal();
    await lectura.revisarConLectura({ raiz, prompt: 'p', motor: 'opencode-go', modelo: EMBER, sinSonda: true, esfuerzo: null, ejecutar: a.ejecutar, uuid: () => 's' });
    const b = ejecutorFinal();
    await lectura.revisarConLectura({ raiz, prompt: 'p', motor: 'opencode-go', modelo: 'mimo-v2.6-flash', sinSonda: true, esfuerzo: null, ejecutar: b.ejecutar, uuid: () => 's' });
    check('lectura (audit): Ember sin user_id; mimo con lagrange-lectura', a.specs.length && !('user_id' in a.specs[0].cuerpo) && b.specs[0].cuerpo.user_id === 'lagrange-lectura', JSON.stringify(a.specs[0] && Object.keys(a.specs[0].cuerpo)));
    const c = ejecutorFinal();
    await lectura.revisarConLectura({ raiz, prompt: 'p', motor: 'deepseek', esfuerzo: 'high', ejecutar: c.ejecutar });
    check('lectura con DeepSeek: con user_id', c.specs[0].cuerpo.user_id === 'lagrange-lectura');
    const d = ejecutorFinal('Hecho.');
    await ed.editarRepo({ repo: raiz, motor: 'opencode-go', modelo: EMBER, sinSonda: true, esfuerzo: null, ejecutar: d.ejecutar, uuid: () => 's' });
    const e = ejecutorFinal('Hecho.');
    await ed.editarRepo({ repo: raiz, motor: 'opencode-go', modelo: 'mimo-v2.6-flash', sinSonda: true, esfuerzo: null, ejecutar: e.ejecutar, uuid: () => 's' });
    check('run (editarRepo): Ember sin user_id aunque edición pase el suyo (R2 F2); mimo con lagrange-edicion',
      d.specs.length && d.specs.every((s) => !('user_id' in s.cuerpo)) && e.specs[0].cuerpo.user_id === 'lagrange-edicion', JSON.stringify(d.specs.map((s) => Object.keys(s.cuerpo))));
  });

  await group('D3 — la huella de la sonda de un traducido', async () => {
    niveles.fijarCatalogoGo(FICHAS);
    const he = sondasGo.huellaDe(EMBER, { perfil: 'sin-tools' });
    const hm = sondasGo.huellaDe('mimo-v2.6-flash', { perfil: 'sin-tools' });
    check('sin versión, como todo derivado', he && !('versionLagrange' in he));
    check('otra forma que la de chat-completions', he.forma && hm.forma && he.forma !== hm.forma && he.sonda === hm.sonda);
    check('FORMA_TRADUCIDA es FORMA_DERIVADA sin user_id', sondasGo.FORMA_TRADUCIDA.join() === sondasGo.FORMA_DERIVADA.filter((k) => k !== 'user_id').join() && sondasGo.FORMA_DERIVADA.includes('user_id'));
  });

  await group('D5 — la casilla «Modelos de otras APIs»: las piezas', async () => {
    check('roles: en CLAVES_DE_SECCION y CASILLAS_GO (R3 F1)', roles.CLAVES_DE_SECCION['opencode-go'].includes('modelos_traducidos') && roles.CASILLAS_GO.includes('modelos_traducidos'));
    check('ajustesGoDe: prendida de fábrica; false la apaga', roles.ajustesGoDe(null).traducidos === true && roles.ajustesGoDe(APAGADA).traducidos === false && roles.ajustesGoDe({ motores: { 'opencode-go': { modelos_traducidos: true } } }).traducidos === true);
    const m = configMotores.fusionarMotores({}, { 'opencode-go': { modelos_traducidos: false } });
    check('el merger la guarda', m['opencode-go'].modelos_traducidos === false);
    check('null la borra (vuelve a prendida)', !('modelos_traducidos' in configMotores.fusionarMotores(m, { 'opencode-go': { modelos_traducidos: null } })['opencode-go']));
    let tiro = null;
    try { configMotores.fusionarMotores({}, { 'opencode-go': { modelos_traducidos: 'no' } }); } catch (err) { tiro = err.message; }
    check('otro valor: rechazo', /true, false o null/.test(tiro || ''), tiro);
    const home = tmp('feat248-cas-');
    const proyecto = tmp('feat248-proy-');
    globalCon(home, { motores: { 'opencode-go': { modelos_traducidos: false } } });
    fs.mkdirSync(path.join(proyecto, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(proyecto, '.claude', 'antigravity.json'), JSON.stringify({ motores: { 'opencode-go': { modelos_traducidos: true } } }));
    const c = await conHome(home, () => loadConfig(proyecto));
    check('el loader la copia de la global e ignora la del proyecto, con aviso',
      c.motores['opencode-go'].modelos_traducidos === false && c.avisos.some((a) => /modelos_traducidos solo se lee de la configuración global/.test(a)), JSON.stringify(c.avisos));
    const datos = ajustesGeneral.aplicarGeneral({}, { go_modelos_traducidos: false });
    check('Ajustes la escribe en motores.opencode-go y la lee', datos.motores['opencode-go'].modelos_traducidos === false && ajustesGeneral.leerGeneral(datos).general.go_modelos_traducidos === false);
    check('Ajustes: de fábrica es null', ajustesGeneral.leerGeneral({}).general.go_modelos_traducidos === null);
    const vuelta = ajustesGeneral.aplicarGeneral(datos, { go_modelos_traducidos: true });
    check('Ajustes: prenderla la saca del archivo', !vuelta.motores || !vuelta.motores['opencode-go'] || !('modelos_traducidos' in vuelta.motores['opencode-go']));
    let malo = null;
    try { ajustesGeneral.aplicarGeneral({}, { go_modelos_traducidos: 'si' }); } catch (err) { malo = err; }
    check('Ajustes: un valor que no es booleano se rechaza', malo && /go_modelos_traducidos/.test(malo.message));
    const v2 = await import(require('node:url').pathToFileURL(path.join(ROOT, 'telegram-bridge', 'web', 'v2', 'ajustes.js')).href);
    const g = v2.ajustesV2({ general: { go_modelos_traducidos: false } }).general;
    check('v2: la proyección de Ajustes la trae', g.go_modelos_traducidos === false && v2.ajustesV2({ general: {} }).general.go_modelos_traducidos === null);
    const fuente = fs.readFileSync(path.join(ROOT, 'telegram-bridge', 'web', 'v2', 'ajustes.js'), 'utf8');
    check('v2: CLAVES_GENERAL la acepta en el POST', /CLAVES_GENERAL = Object\.freeze\(\[[^\]]*'go_modelos_traducidos'/.test(fuente));
    const index = fs.readFileSync(path.join(MCP, 'index.js'), 'utf8');
    check('set_config: en el schema y en la descripción', /modelos_traducidos: \{ type: \['boolean', 'null'\] \}/.test(index) && /motores\.opencode-go\.modelos_traducidos/.test(index));
  });

  await group('D5 — apagada: selectores, disponible, ficha y sondas', async () => {
    niveles.fijarCatalogoGo(FICHAS);
    const ids = (config) => admiten.admitenDe('alma', { config }).find((m) => m.motor === 'opencode-go').modelos.map((m) => m.id);
    check('de fábrica, Ember se ofrece en los selectores', ids(null).includes(EMBER));
    check('apagada: ningún traducido; los de chat-completions sí', !ids(APAGADA).some((id) => niveles.traducidoGo(id)) && ids(APAGADA).includes('mimo-v2.6-flash'));
    check('el que entrena sigue fuera de fábrica', !ids(null).includes('muse-spark-1.3'));
    const corta = await go.disponible(EMBER, { ...SERVIDO, config: APAGADA });
    check('disponible: causa apagado, el motivo nombra la casilla', !corta.ok && corta.causa === 'apagado' && /Modelos de otras APIs/.test(corta.motivo), JSON.stringify(corta));
    check('disponible: de fábrica pasa; mimo pasa con la casilla apagada', (await go.disponible(EMBER, { ...SERVIDO, config: null })).ok && (await go.disponible('mimo-v2.6-flash', { ...SERVIDO, config: APAGADA })).ok);
    check('«Todos» apagado manda: Ember se corta con su motivo', /Todos los modelos de Go/.test((await go.disponible(EMBER, { ...SERVIDO, config: { motores: { 'opencode-go': { catalogo_completo: false } } } })).motivo || ''));
    check('causas: apagado cae al respaldo, con un texto que vale para las dos', causas.CAUSAS_QUE_CAEN['opencode-go'].includes('apagado') && /una casilla del catálogo de Go/.test(causas.TEXTO_DE_CAUSA.apagado));
    check('4.6.2: la causa sondas no dice «vencidas» (vale para un modelo nunca sondeado)', causas.describirCausa('opencode-go', 'sondas') === 'OpenCode Go sin sondas vigentes');
    check('apagarla no invalida un rol guardado', roles.validarRoles({ 'alma:bananero': { motor: 'opencode-go', modelo: EMBER } }, { estricto: true }).ok);
    const estado = async (config) => (await motores.estadoDeMotores({
      config, modoManual: true,
      dependencias: { leerKey: async () => ({ key: null }), catalogoGo: () => ({ ok: true, ids: DATOS.map((d) => d.id), fichas: FICHAS, franjas: {} }) }
    })).find((x) => x.id === 'opencode-go');
    const prendida = await estado(null);
    const ficha = prendida.modelos.find((m) => m.modelo === EMBER);
    check('la ficha: Ember con traducido y apiReal; mimo sin', ficha && ficha.traducido === true && ficha.apiReal === 'responses' && prendida.modelos.find((m) => m.modelo === 'mimo-v2.6-flash').traducido === false);
    check('otros: solo asis-1 (con su API)', prendida.otrosModelos.map((m) => m.id).join() === 'asis-1' && /assistants/.test(prendida.otrosModelos[0].motivo), JSON.stringify(prendida.otrosModelos));
    const apagada = await estado(APAGADA);
    const traducidos = DATOS.map((d) => d.id).filter((id) => niveles.traducidoGo(id));
    check('apagada: los traducidos salen de la ficha y van a otros con su motivo',
      !apagada.modelos.some((m) => traducidos.includes(m.modelo)) && traducidos.every((id) => (apagada.otrosModelos.find((o) => o.id === id) || {}).motivo === 'apagado: «Modelos de otras APIs»'),
      JSON.stringify(apagada.otrosModelos.map((m) => [m.id, m.motivo])));
    // impl R1 F6 — Un rol guardado con un traducido lo sigue mostrando en la ficha aunque la casilla esté apagada.
    const conRol = await estado({ motores: { 'opencode-go': { modelos_traducidos: false }, roles: { texto: { motor: 'opencode-go', modelo: EMBER } } } });
    check('apagada con un rol en Ember: la ficha lo muestra y no va a otros', conRol.modelos.some((m) => m.modelo === EMBER) && !conRol.otrosModelos.some((o) => o.id === EMBER) && !conRol.modelos.some((m) => m.modelo === 'qwen3.8-flash'));
    const todos = await estado({ motores: { 'opencode-go': { catalogo_completo: false, modelos_traducidos: false } } });
    check('con las dos apagadas, el motivo es el de «Todos»', todos.otrosModelos.find((o) => o.id === EMBER).motivo === 'apagado: «Todos los modelos de Go»');
    // Las sondas leen la casilla de la config global (R3 F5).
    const home = tmp('feat248-sondas-');
    globalCon(home, APAGADA);
    const pedidas = [];
    const ctx = sondasGo.crearContextoSondas({ modelo: EMBER, homeDir: home, preguntar: async (s) => { pedidas.push(s); return { success: true, respuesta: { model: EMBER, choices: [{ message: { content: 'FARO7319' }, finish_reason: 'stop' }] } }; } });
    const r = await ctx.correrAhora(['sin-tools']);
    await ctx.dispararSiHaceFalta(); await new Promise((res) => setTimeout(res, 50));
    check('apagada: a un traducido no le sale ninguna sonda (ni a pedido ni sola)', pedidas.length === 0 && /Modelos de otras APIs/.test(r.motivo || ''), JSON.stringify(r));
    check('corteTraducidos: null para uno de chat-completions', catalogoGo.corteTraducidos('mimo-v2.6-flash', { homeDir: home }) === null);
    globalCon(home, {});
    await ctx.correrAhora(['sin-tools']);
    check('prendida: la sonda sale, sin user_id, y pasa', pedidas.length === 1 && !('user_id' in pedidas[0].cuerpo) && sondasGo.puede(EMBER, 'sin-tools', { homeDir: home }).ok);
  });

  await group('R3 F3 — la edición no se sondea sin un pase de la lectura', async () => {
    niveles.fijarCatalogoGo(FICHAS);
    const home = tmp('feat248-ed-');
    const corridas = [];
    const revisar = async () => { corridas.push('lectura'); return { ok: false, error: 'OpenCode Go rechazó el pedido en el paso 2 (contexto excedido o pedido inválido).', status: 400 }; };
    const editar = async () => { corridas.push('edicion'); return { ok: false, error: 'no', status: 400 }; };
    const preguntar = async () => ({ success: true, respuesta: { model: 'subq-savant-1.4-free', choices: [{ message: { content: 'FARO7319' }, finish_reason: 'stop' }] } });
    const ctx = sondasGo.crearContextoSondas({ modelo: 'subq-savant-1.4-free', homeDir: home, revisar, editar, preguntar });
    const r = await ctx.correrAhora(['sin-tools', 'lectura', 'edicion']);
    check('en una corrida: la lectura falla y la edición no sale', corridas.join() === 'lectura' && r.entradas.lectura.resultado === 'falla' && !r.entradas.edicion, JSON.stringify(Object.keys(r.entradas)));
    corridas.length = 0;
    await ctx.dispararSiHaceFalta(); await new Promise((res) => setTimeout(res, 50));
    check('sola (barato): ni la lectura que falló ni la edición se repiten', corridas.length === 0, corridas.join());
    await ctx.correrAhora(['edicion']);
    check('a mano (el botón), la edición sí sale', corridas.join() === 'edicion');
    // Con la lectura pasada, la edición se sondea sola.
    const home2 = tmp('feat248-ed2-');
    const corridas2 = [];
    const ctx2 = sondasGo.crearContextoSondas({
      modelo: EMBER, homeDir: home2, preguntar,
      revisar: async () => { corridas2.push('lectura'); return { ok: true, texto: 'src/faro.txt:2 7319', herramientas: 1, pasos: 2, modeloReal: EMBER }; },
      editar: async () => { corridas2.push('edicion'); return { ok: false, error: 'x' }; }
    });
    await ctx2.dispararSiHaceFalta(); await new Promise((res) => setTimeout(res, 80));
    check('con la lectura en pasa, la edición sale en la misma corrida', corridas2.join() === 'lectura,edicion', corridas2.join());
  });

  await group('R3 F4 — un 400 real tumba la sonda de un derivado', async () => {
    niveles.fijarCatalogoGo(FICHAS);
    const home = tmp('feat248-400-');
    const pasar = (modelo, perfil) => sondas.guardarResultado(sondasGo.claveDe(modelo), perfil, { huella: sondasGo.huellaDe(modelo, { perfil }), resultado: 'pasa', motivo: null, sondas: {}, fecha: new Date().toISOString(), inicio: new Date().toISOString() }, home);
    pasar(EMBER, 'sin-tools');
    check('Ember tiene su sonda vigente', sondasGo.puede(EMBER, 'sin-tools', { homeDir: home }).ok);
    const goMotor = motores.motorPorId('opencode-go');
    const rechazo = { ejecutarOpencodeGo: async () => ({ success: false, status: 400, error: 'OpenCode Go rechazó el pedido (400): input/2/output: must be string' }) };
    const r = await motores.despachar({ motor: goMotor, pedido: { perfil: 'sin-tools', prompt: 'hola', modelo: EMBER, aislado: true }, ejecutores: rechazo, homeDir: home });
    check('el turno falla con status 400', !r.ok && r.status === 400);
    const p = sondasGo.puede(EMBER, 'sin-tools', { homeDir: home });
    check('desde ahí la sonda está en falla: el siguiente turno no sale', !p.ok && /rechazó un pedido real \(400\)/.test(p.motivo), p.motivo);
    const preguntas = [];
    const ctx = sondasGo.crearContextoSondas({ modelo: EMBER, homeDir: home, preguntar: async (s) => { preguntas.push(s); return { success: false, status: 400 }; } });
    await ctx.dispararSiHaceFalta(); await new Promise((res) => setTimeout(res, 50));
    check('y no se re-sondea sola (D10)', preguntas.length === 0);
    const r2 = await motores.despachar({ motor: goMotor, pedido: { perfil: 'sin-tools', prompt: 'hola', modelo: 'glm-5.3', aislado: true }, ejecutores: rechazo, homeDir: home });
    check('uno de la tabla no se toca', !r2.ok && !sondas.vigencia(sondasGo.claveDe('glm-5.3'), 'sin-tools', sondasGo.huellaDe('glm-5.3', { perfil: 'sin-tools' }), home).entrada);
    const otro = await motores.despachar({ motor: goMotor, pedido: { perfil: 'sin-tools', prompt: 'hola', modelo: 'mimo-v2.6-flash', aislado: true }, ejecutores: { ejecutarOpencodeGo: async () => ({ success: false, status: 502, error: 'caído' }) }, homeDir: home });
    check('un 502 no tumba nada', !otro.ok && !sondas.vigencia(sondasGo.claveDe('mimo-v2.6-flash'), 'sin-tools', sondasGo.huellaDe('mimo-v2.6-flash', { perfil: 'sin-tools' }), home).entrada);
    // Audit (lectura) con un 400: la sonda de lectura queda en falla.
    pasar('qwen3.8-flash', 'lectura');
    const raiz = repoChico();
    const l = await lectura.revisarConLectura({ raiz, prompt: 'p', motor: 'opencode-go', modelo: 'qwen3.8-flash', esfuerzo: null, homeDir: home, ejecutar: async () => ({ success: false, status: 400, error: 'rechazo' }), uuid: () => 's' });
    check('lectura: el 400 corta y tumba la sonda de lectura', !l.ok && !sondasGo.puede('qwen3.8-flash', 'lectura', { homeDir: home }).ok, JSON.stringify(l).slice(0, 200));
    // impl R1 F2 — La sonda misma (`sinSonda`) guarda su propio resultado: un 400 ahí no escribe otra falla encima.
    pasar(EMBER, 'lectura');
    const antes = sondas.vigencia(sondasGo.claveDe(EMBER), 'lectura', sondasGo.huellaDe(EMBER, { perfil: 'lectura' }), home).entrada;
    await lectura.revisarConLectura({ raiz, prompt: 'p', motor: 'opencode-go', modelo: EMBER, esfuerzo: null, sinSonda: true, homeDir: home, ejecutar: async () => ({ success: false, status: 400, error: 'rechazo' }), uuid: () => 's' });
    const despues = sondas.vigencia(sondasGo.claveDe(EMBER), 'lectura', sondasGo.huellaDe(EMBER, { perfil: 'lectura' }), home).entrada;
    check('la corrida de la sonda (sinSonda) no tumba nada', antes && despues && despues.resultado === 'pasa' && despues.fecha === antes.fecha, JSON.stringify(despues && despues.resultado));
    check('tumbarPorRechazo no toca uno de la tabla', !sondasGo.tumbarPorRechazo('glm-5.3', 'lectura', 'x', { homeDir: home }));
  });

  await group('D6 — v2, capacidad y contrato', async () => {
    const m = proy.motorV2({ id: 'opencode-go', modelos: [{ modelo: EMBER, traducido: true, apiReal: 'responses' }, { modelo: 'x', traducido: true, apiReal: 'https://raro' }, { modelo: 'y' }] });
    check('v2: traducido y apiReal pasan; una API rara queda en null', m.modelos[0].traducido === true && m.modelos[0].apiReal === 'responses' && m.modelos[1].apiReal === null && m.modelos[2].traducido === false && m.modelos[2].apiReal === null, JSON.stringify(m.modelos));
    const fuenteBot = fs.readFileSync(path.join(ROOT, 'telegram-bridge', 'bot.js'), 'utf8');
    check('bot: la capacidad modelosTraducidosGo', /modelosTraducidosGo: true/.test(fuenteBot));
    const contrato = JSON.parse(fs.readFileSync(path.join(ROOT, 'telegram-bridge', 'web', 'contrato-v2.json'), 'utf8'));
    const caps = contrato.agregados.capacidades.properties.capacidades.properties;
    check('el contrato declara modelosTraducidosGo, y catalogoGo ya no dice «solo chat-completions»', caps.modelosTraducidosGo.type === 'boolean' && /modelosTraducidosGo/.test(caps.catalogoGo.description));
    niveles.olvidarCatalogoGo();
  });

  for (const d of temporales) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
  process.exit(report() ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
