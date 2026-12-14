'use strict';

/**
 * FEAT-251 S1 — El aviso con tarea: el campo `tarea` (D1), la consigna (D2), encargar desde un aviso con tarea (D3), las
 * casillas (D4), el OK viendo la tarea (D5) y dónde se ve (D7). Sin red: Go nunca se llama de verdad.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat251-t-'));
process.env.HOME = path.join(raiz, 'home');
process.env.USERPROFILE = process.env.HOME;
process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(raiz, 'datos');
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '1234567890:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
for (const d of ['home', 'datos', 'almas']) fs.mkdirSync(path.join(raiz, d), { recursive: true });

const { check, group, report } = require('./lib/assert');
const RAIZ = path.join(__dirname, '..');
const MCP = path.join(RAIZ, 'mcp-server');
const TB = path.join(RAIZ, 'telegram-bridge');
const env = process.env;
const home = process.env.HOME;
const J = JSON.stringify;
const leerFuente = (r) => fs.readFileSync(path.join(RAIZ, r), 'utf8');

const P = require(path.join(MCP, 'almas', 'pendientes.js'));
const PH = require(path.join(MCP, 'almas', 'pendientes-herramientas.js'));
const H = require(path.join(MCP, 'almas', 'herramientas.js'));
const EH = require(path.join(MCP, 'almas', 'encargos-herramientas.js'));
const charla = require(path.join(MCP, 'almas', 'charla.js'));
const semilla = require(path.join(MCP, 'almas', 'semilla.js'));
const diario = require(path.join(MCP, 'almas', 'diario.js'));
const webReal = require(path.join(MCP, 'almas', 'web.js'));
const { loadConfig } = require(path.join(MCP, 'lib', 'config.js'));
const AG = require(path.join(MCP, 'lib', 'ajustes-general.js'));

const ll = (nombre, args, id = 'c1') => ({ id, type: 'function', function: { name: nombre, arguments: J(args) } });
const EN_2H = () => new Date(Date.now() + 2 * 3600000);
const TAREA = 'Buscá en la web las novedades de Node.js de esta semana y contale lo más importante.';

async function main() {
  for (const clave of ['vera', 'api', 'tg']) semilla.sembrar(clave, { name: clave, description: 'x', personality: 'y', language: 'es' }, { env });

  await group('D1: el campo tarea en el almacén', () => {
    const r = P.agendar('vera', { cuando: EN_2H(), texto: 'Node', tarea: TAREA }, env);
    check('agenda con tarea', r.ok && r.item.tarea === TAREA, J(r));
    const sin = P.agendar('vera', { cuando: EN_2H(), texto: 'sin tarea' }, env);
    check('uno sin tarea no lleva el campo (la forma de antes)', sin.ok && !('tarea' in sin.item));
    const largo = P.agendar('vera', { cuando: EN_2H(), texto: 'x', tarea: 'y'.repeat(601) }, env);
    check('más de 600 se rechaza, no se corta', !largo.ok && largo.codigo === 400 && /601 caracteres y el tope es 600/.test(largo.motivo), J(largo));
    check('600 justos entran', P.agendar('vera', { cuando: EN_2H(), texto: 'x', tarea: 'y'.repeat(600) }, env).ok);
    const texto = P.agendar('vera', { cuando: EN_2H(), texto: 'x', tarea: TAREA, por: 'usuario', modo: 'texto' }, env);
    check('modo texto con tarea → 400', !texto.ok && texto.codigo === 400 && texto.motivo === P.SIN_TAREA_EN_TEXTO);
    const id = r.item.id;
    const aTexto = P.editarAviso('vera', id, { modo: 'texto' }, env);
    check('R1 N3: pasar a modo texto uno con tarea → 400 (el estado resultante)', !aTexto.ok && aTexto.codigo === 400);
    const u = P.agendar('vera', { cuando: EN_2H(), texto: 'solo texto', por: 'usuario', modo: 'texto' }, env);
    check('… y ponerle tarea a uno de solo texto, también', !P.editarAviso('vera', u.item.id, { tarea: TAREA }, env).ok);
    const quitar = P.editarAviso('vera', id, { tarea: null }, env);
    check('null la quita', quitar.ok && !('tarea' in quitar.item));
    check('undefined no la toca', P.editarAviso('vera', id, { tarea: 'otra' }, env).ok && P.editarAviso('vera', id, { texto: 'Node 2' }, env).item.tarea === 'otra');
    check('la tarea pasa por el escaneo (un secreto no se guarda)', !P.agendar('vera', { cuando: EN_2H(), texto: 'x', tarea: 'usá sk-abcdefghijklmnopqrstuvwxyz1234' }, env).ok);
    check('vigente: del alma con la casilla, sí; sin la casilla, no; del usuario, siempre',
      P.tareaVigente({ tarea: 't', por: 'alma' }) && !P.tareaVigente({ tarea: 't', por: 'alma' }, { conTarea: false }) && P.tareaVigente({ tarea: 't', por: 'usuario' }, { conTarea: false }) && !P.tareaVigente({ por: 'usuario' }));
  });

  await group('D1/D4: la herramienta', () => {
    const tipos = H.tiposDeLaConfig({});
    const prog = (o) => H.definicionesDe(tipos, o).find((d) => d.function.name === 'programar_aviso').function;
    const props = (o) => Object.keys(prog(o).parameters.properties).join(',');
    check('R1 F6: las cuatro formas', props({}) === 'cuando,texto,repite,tarea' && props({ tarea: false }) === 'cuando,texto,repite' && props({ repetidos: false }) === 'cuando,texto,tarea' && props({ repetidos: false, tarea: false }) === 'cuando,texto');
    check('cada forma es la misma referencia en cada llamada (la caché)', prog({}) === prog({}) && prog({ tarea: false }) === prog({ tarea: false }));
    check('con las dos apagadas, la de FEAT-245 sin repite', prog({ repetidos: false, tarea: false }) === H.DEFINICION_SIN_REPITE.function);
    check('la lista no cambia de largo ni de orden', J(H.definicionesDe(tipos).map((d) => d.function.name)) === J(H.definicionesDe(tipos, { tarea: false }).map((d) => d.function.name)));
    check('limpiar conserva la tarea', H.limpiarArgs('programar_aviso', { cuando: 'en 2h', texto: 'x', tarea: ' buscá ' }).tarea === 'buscá');
    check('limpiar rechaza una tarea larga con el motivo (como H6)', /tope es 600/.test(H.limpiarArgs('programar_aviso', { cuando: 'en 2h', texto: 'x', tarea: 'y'.repeat(700) }).error || ''));
    check('las casillas se leen de la config', H.tareaDeLaConfig({}) && !H.tareaDeLaConfig({ almasAvisosTarea: false }) && !H.avisosEncarganDeLaConfig({}) && H.avisosEncarganDeLaConfig({ almasAvisosEncargan: true }));
    const ctx = { clave: 'vera', env };
    const con = PH.ejecutar('programar_aviso', { cuando: 'en 2h', texto: 'Node', tarea: TAREA }, ctx);
    check('agenda con tarea, con 🔧 en el pie y lo dice', con.herramienta.n === 1 && /🔧/.test(con.herramienta.consulta) && /con su tarea/.test(con.texto), J(con));
    const apag = PH.ejecutar('programar_aviso', { cuando: 'en 2h', texto: 'x', tarea: TAREA }, { ...ctx, tarea: false });
    check('R2 F1: con la casilla apagada, una tarea que llega igual se rechaza', apag.herramienta.rechazo === PH.TAREA_APAGADA);
    const lista = PH.ejecutar('ver_pendientes', {}, ctx).texto;
    check('R1 N6 / R2 F4: ver_pendientes muestra 🔧 y la tarea', /🔧 tarea: Buscá en la web/.test(lista), lista);
    check('… acotada a 200', (() => { const r = P.agendar('vera', { cuando: EN_2H(), texto: 'larga', tarea: 'z'.repeat(500) }, env); const l = PH.ejecutar('ver_pendientes', {}, ctx).texto; return r.ok && /z{199}…/.test(l) && !/z{201}/.test(l); })());
    check('… y sin 🔧 la del alma con la casilla apagada', !/🔧 tarea: Buscá en la web/.test(PH.ejecutar('ver_pendientes', {}, { ...ctx, tarea: false }).texto));
    check('R2 F4: textos() incluye la tarea', PH.textos('vera', env).includes(TAREA));
  });

  await group('D2: la consigna', async () => {
    const { consigna, tareaVigente } = await import(pathToFileURL(path.join(TB, 'avisos-reloj.js')).href);
    const base = { creado: '2026-12-14T10:00:00.000Z', cuando: '2026-12-15T12:00:00.000Z', texto: 'Node' };
    const t = Date.parse(base.cuando);
    const sin = consigna(base, t);
    check('sin tarea, la de siempre', /^\[Aviso que agendaste el .+: «Node»\. Escribile al usuario\.\]$/.test(sin), sin);
    const alma = consigna({ ...base, tarea: TAREA }, t);
    check('del alma, una vez', /^\[Aviso con tarea que agendaste el .+ para .+: «Node»\. La tarea: «Buscá en la web.+»\. Hacela con tus herramientas y después contale al usuario lo que encontraste\. Si no se puede, decile por qué\.\]$/.test(alma), alma);
    check('del usuario, una vez', /^\[Aviso con tarea que te pidió el usuario para /.test(consigna({ ...base, tarea: TAREA, por: 'usuario' }, t)));
    const rep = { ...base, tarea: TAREA, repite: { cada: 'semana', dias: [1], hora: '09:00' } };
    check('que se repite, del alma', /^\[Aviso con tarea que se repite \(.+\), agendado el /.test(consigna(rep, t)), consigna(rep, t));
    check('que se repite, del usuario', /^\[Aviso con tarea que se repite \(.+\), que te pidió el usuario: /.test(consigna({ ...rep, por: 'usuario' }, t)));
    check('R1 F4: con la casilla apagada, la del alma dispara como sin tarea', consigna({ ...base, tarea: TAREA }, t, undefined, { conTarea: false }) === sin);
    check('R2 F3: … y la del usuario corre igual', /La tarea:/.test(consigna({ ...base, tarea: TAREA, por: 'usuario' }, t, undefined, { conTarea: false })));
    check('tareaVigente del reloj = la del almacén', tareaVigente({ tarea: 't' }, false) === P.tareaVigente({ tarea: 't' }, { conTarea: false }) && tareaVigente({ tarea: 't', por: 'usuario' }, false));
    const f = leerFuente('telegram-bridge/bot.js');
    check('R1 F4: el reloj lee la casilla de la config vigente', /conTarea: avisosConTareaPrendida/.test(f) && /function avisosConTareaPrendida\(\) \{ const c = configDelFreno\(\); return !\(c && c\.almasAvisosTarea === false\); \}/.test(f));
  });

  await group('D3: encargar desde un aviso, la matriz', () => {
    const base = { clave: 'vera', env, origen: 'aviso', config: { almasEncargos: true, almasEncargosCarpetas: [{ nombre: 'wiki', ruta: RAIZ }], almasAvisosEncargan: true } };
    const enc = (ctx) => EH.ejecutar('encargar', { tarea: 'leé la wiki', carpeta: 'wiki' }, ctx).herramienta;
    const ok = enc({ ...base, avisoInfo: { tareaVigente: true, encargo: false } });
    check('aviso con tarea vigente + casilla → encarga', ok.n === 1 && ok.tipo === 'encargo', J(ok));
    check('sin tarea → rechazo', enc({ ...base, avisoInfo: { tareaVigente: false, encargo: false } }).rechazo === EH.DESDE_UN_AVISO);
    check('la entrega de un encargo → rechazo (la cadena termina)', enc({ ...base, avisoInfo: { tareaVigente: true, encargo: true } }).rechazo === EH.DESDE_UN_AVISO);
    check('R1 F1: sin avisoInfo en un turno de aviso → falla cerrado', enc({ ...base }).rechazo === EH.DESDE_UN_AVISO);
    check('casilla apagada → rechazo que lo dice (H9)', enc({ ...base, config: { ...base.config, almasAvisosEncargan: false }, avisoInfo: { tareaVigente: true, encargo: false } }).rechazo === EH.AVISOS_NO_ENCARGAN);
    check('R2 F5: un turno normal sin avisoInfo encarga como siempre', enc({ ...base, origen: 'usuario' }).n === 1);
    check('programar_aviso sigue rechazado en todo turno de aviso', PH.ejecutar('programar_aviso', { cuando: 'en 2h', texto: 'x', tarea: TAREA }, { clave: 'vera', env, origen: 'aviso' }).herramienta.rechazo === PH.DESDE_UN_AVISO);
  });

  await group('D3 por el turno: avisoInfo llega al ejecutor y el diario guarda el id', async () => {
    const goCon = (guion) => {
      const reg = [];
      const f = async (spec) => {
        reg.push({ cuerpo: structuredClone(spec.cuerpo) });
        const g = guion[reg.length - 1];
        const message = typeof g === 'string' ? { role: 'assistant', content: g } : { role: 'assistant', content: '', reasoning_content: 'mm', tool_calls: g };
        return { success: true, hilo: spec.hiloPrevisto, user: spec.user, respuesta: { model: 'deepseek-v4.1-flash', choices: [{ message, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10, opencode: { allowance: 0.001 } } } };
      };
      f.reg = reg;
      return f;
    };
    const cfg = { almasHerramientas: 'nativas', almasHerramientasFuera: [], almasWeb: null, almasEncargos: true, almasEncargosCarpetas: [{ nombre: 'wiki', ruta: RAIZ }], almasAvisosEncargan: true, motores: { roles: { alma: { motor: 'opencode-go', modelo: 'deepseek-v4.1-flash', esfuerzo: 'high' } } } };
    const turno = (g, texto, opciones = {}) => charla.charlar({
      clave: 'vera', texto, agyBin: 'agy', ejecutar: async () => ({ success: false, error: 'agy no' }), ejecutarOpencodeGo: g, homeDir: home, env, web: webReal,
      registrarUso: () => {}, contextoMotor: { config: cfg, leerKeyOpencodeGo: () => 'sk-falsa-feat251-abcdef', modelosServidos: () => null, cupoSinEsperar: () => null, leerKeyGo: () => 'k', leerKeyDeepseek: () => 'k' },
      opciones: { herramientas: H.tiposDeLaConfig(cfg), fresco: true, ...opciones }
    });
    const g = goCon([[ll('encargar', { tarea: 'leé la wiki y decime qué páginas hay', carpeta: 'wiki' })], 'Listo, lo encargué.']);
    const t = await turno(g, '[Aviso con tarea …]', { origen: 'aviso', aviso: 'a9', avisoInfo: { tareaVigente: true, encargo: false } });
    check('el turno de un aviso con tarea encarga', t.ok && t.herramientas && t.herramientas[0].tipo === 'encargo' && t.herramientas[0].n === 1, J(t.herramientas));
    const tools = g.reg[0].cuerpo.tools.find((d) => d.function.name === 'programar_aviso');
    check('la herramienta ofrecida lleva tarea', Boolean(tools.function.parameters.properties.tarea));
    const g2 = goCon([[ll('encargar', { tarea: 'otra', carpeta: 'wiki' })], 'No pude.']);
    const t2 = await turno(g2, '[🧾 Encargo …]', { origen: 'aviso', aviso: 'e1', avisoInfo: { tareaVigente: false, encargo: true } });
    check('la entrega no encarga', t2.herramientas[0].rechazo === EH.DESDE_UN_AVISO, J(t2.herramientas));
    const d = diario.ultimas('vera', 20, env).filter((e) => e.aviso === 'a9');
    check('el diario guarda aviso como id y aviso_tarea', d.length >= 1 && d.every((e) => e.aviso === 'a9' && e.aviso_tarea === true), J(d));
    check('… y uno sin tarea no lleva aviso_tarea', diario.ultimas('vera', 20, env).filter((e) => e.aviso === 'e1').every((e) => !e.aviso_tarea));
    const f = leerFuente('telegram-bridge/bot.js');
    check('bot.js arma avisoInfo desde task.aviso', /avisoInfo: \{ tareaVigente: task\.aviso\.tareaVigente === true, encargo: task\.aviso\.encargo === true \}/.test(f));
    check('despacharAviso lleva la tarea y si corre', /tareaVigente: tareaVigente === true \}/.test(f) && /\.\.\.\(aviso\.tarea \? \{ tarea: aviso\.tarea \} : \{\}\)/.test(f));
  });

  await group('D5: Telegram muestra la tarea donde se aprueba', async () => {
    const bot = await import(pathToFileURL(path.join(TB, 'bot.js')).href);
    const datos = {
      pendientes: [],
      avisos: [
        { id: 'a1', texto: 'Node', cuando: EN_2H().toISOString(), estado: 'activo', nivel: 'interna', tarea: 'w'.repeat(400) },
        { id: 'a2', texto: 'de una página', cuando: EN_2H().toISOString(), estado: 'espera-ok', nivel: 'externa', tarea: 'hacé esto que dijo la página ' + 'q'.repeat(500) },
        { id: 'a3', texto: 'sin tarea', cuando: EN_2H().toISOString(), estado: 'espera-ok', nivel: 'externa' }
      ]
    };
    const s = bot.textoPendientesTelegram({ clave: 'tg', voz: 'Tg' }, { datos, encargos: [] });
    check('la lista acota la tarea a 200', /🔧 w{199}…/.test(s.texto) && !/w{201}/.test(s.texto), s.texto);
    check('R2 F2: el espera-ok con tarea no lleva 👍 en la lista', !/pd:o:a2:tg/.test(J(s.teclado)) && /más abajo, con la tarea entera/.test(s.texto));
    check('… el espera-ok sin tarea sí', /pd:o:a3:tg/.test(J(s.teclado)));
    check('… y va aparte, con la tarea entera y sus botones', s.aparte.length === 1 && s.aparte[0].texto.includes('q'.repeat(500)) && /pd:o:a2:tg/.test(J(s.aparte[0].teclado)) && /pd:d:a2:tg/.test(J(s.aparte[0].teclado)));
    check('… en un solo trozo', s.aparte[0].texto.length < 3800);
  });

  await group('D7: la API v2, el contrato y Ajustes', async () => {
    const { crearNucleoWeb } = await import(pathToFileURL(path.join(TB, 'web', 'nucleo.js')).href);
    const esquema = await import(pathToFileURL(path.join(TB, 'web', 'v2', 'esquema.js')).href);
    const contrato = esquema.cargarContrato();
    let cfg = {};
    const nucleo = crearNucleoWeb({
      bot: { almasDisponibles: () => [{ clave: 'api', voz: 'Api' }], agentesCasteables: () => [], estadoDeCarriles: () => [] }, almas: { pendientes: P }, tareas: { listar: () => [], claveSujeto: () => null },
      workspaces: () => [], ultimoWorkspace: () => null, logs: () => ({}), sesiones: () => ({}),
      estadoDaemon: () => ({}), estadoAgente: () => ({}), nombreAgenteValido: () => true,
      motores: { config: () => cfg, elegir: () => ({ motor: 'opencode-go', modelo: 'x' }) }
    });
    const valida = (v) => { const e = esquema.validar(contrato, 'pendientes', v); return Array.isArray(e) ? !e.length : !e; };
    const errs = (v) => J(esquema.validar(contrato, 'pendientes', v));
    const cuando = (() => { const d = EN_2H(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; })();
    const v1 = nucleo.crearAviso('api', { texto: 'sin tarea', cuando });
    check('un aviso sin tarea valida y no lleva el campo (R2 F7)', v1.ok && valida(v1) && !('tarea' in v1.avisos[0]), errs(v1));
    const larga = 'L'.repeat(550);
    const v2 = nucleo.crearAviso('api', { texto: 'con tarea', cuando, tarea: larga });
    const a = v2.avisos.find((x) => x.texto === 'con tarea');
    check('con tarea: valida, no se corta a 400 (R1 F3) y es vigente', v2.ok && valida(v2) && a.tarea.length === 550 && a.tareaVigente === true, errs(v2));
    cfg = { almasAvisosTarea: false };
    const v3 = nucleo.crearAviso('api', { texto: 'del usuario con la casilla apagada', cuando, tarea: 'buscá algo' });
    check('R2 F3: la API acepta la tarea del usuario con la casilla apagada, y corre', v3.ok && v3.avisos.find((x) => x.texto.startsWith('del usuario')).tareaVigente === true, J(v3).slice(0, 300));
    const delAlma = P.agendar('api', { cuando: EN_2H(), texto: 'del alma', tarea: 'buscá' }, env);
    const v4 = nucleo.pendientesAlma ? nucleo.pendientesAlma('api') : null;
    const vista = v4 || nucleo.editarAviso('api', delAlma.item.id, { texto: 'del alma' });
    check('… y la del alma, no (tareaVigente false)', vista.avisos.find((x) => x.id === delAlma.item.id).tareaVigente === false, J(vista).slice(0, 300));
    cfg = {};
    const e1 = nucleo.editarAviso('api', delAlma.item.id, { tarea: null });
    check('PATCH con tarea null la quita', e1.ok && !('tarea' in e1.avisos.find((x) => x.id === delAlma.item.id)));
    check('PATCH a modo texto de uno con tarea → 400', nucleo.editarAviso('api', a.id, { modo: 'texto' }).codigo === 400);
    check('el contrato: tarea hasta 600, tareaVigente y la capacidad', contrato.agregados.pendientes.properties.avisos.items.properties.tarea.maxLength === 600 && contrato.agregados.pendientes.properties.avisos.items.properties.tareaVigente.type === 'boolean' && contrato.agregados.capacidades.properties.capacidades.properties.avisosConTarea.type === 'boolean');
    check('el contrato sigue en 2.0', contrato.version === '2.0');
    check('bot.js declara la capacidad', /avisosConTarea: true/.test(leerFuente('telegram-bridge/bot.js')));
    // Ajustes: las dos claves, con sus valores de fábrica.
    check('la config de fábrica: tarea prendida, encargar apagado', loadConfig(home).almasAvisosTarea === true && loadConfig(home).almasAvisosEncargan === false);
    check('ajustes-general conoce las dos claves', AG.CLAVES ? AG.CLAVES.includes('almas_avisos_tarea') && AG.CLAVES.includes('almas_avisos_encargan') : /'almas_avisos_tarea', 'almas_avisos_encargan'/.test(leerFuente('mcp-server/lib/ajustes-general.js')));
    check('la v2 de Ajustes las sirve', /almas_avisos_tarea: typeof o\.almas_avisos_tarea === 'boolean'/.test(leerFuente('telegram-bridge/web/v2/ajustes.js')) && /'almas_avisos_tarea', 'almas_avisos_encargan'/.test(leerFuente('telegram-bridge/web/v2/ajustes.js')));
    const conf = leerFuente('wiki/Configuration.md');
    check('Configuration.md nombra las dos claves', /`almas_avisos_tarea`/.test(conf) && /`almas_avisos_encargan`/.test(conf));
    check('R2 F4: … y ya no dice que los turnos programados no usan herramientas', !/Scheduled turns, reactions and thread closing never use tools/.test(conf));
    check('Souls.md explica los avisos con tarea', /Reminders with a task/.test(leerFuente('wiki/Souls.md')));
  });

  await group('impl R1 F2: el reloj, con la casilla vigente', async () => {
    const { crearReloj } = await import(pathToFileURL(path.join(TB, 'avisos-reloj.js')).href);
    const c = 'reloj251';
    semilla.sembrar(c, { name: c, description: 'x', personality: 'y', language: 'es' }, { env });
    const corrida = async (prendida, por = 'alma') => {
      const capt = [];
      let t = Date.now();
      const reloj = crearReloj({
        claves: () => [c], pendientes: P, ahora: () => t, log: { error: () => {} }, vozDe: () => 'R', corteEnvioMs: 50,
        conTarea: () => prendida, notificar: async () => true,
        despachar: async (k, aviso, o) => { capt.push(o); return { ok: true, tareaId: null }; }
      });
      const a = P.agendar(c, { cuando: new Date(t + 3 * 60000), texto: 'Node', tarea: TAREA, por }, env, t);
      t = Date.parse(a.item.cuando) + 1000;
      await reloj.pasada();
      if (capt[0] && capt[0].alCerrar) await capt[0].alCerrar({ estado: 'hecho' });
      return capt[0];
    };
    const on = await corrida(true);
    check('prendida: la consigna lleva la tarea y despachar recibe tareaVigente true', on && /La tarea: «/.test(on.texto) && on.tareaVigente === true, J(on && { t: on.texto, v: on.tareaVigente }));
    const off = await corrida(false);
    check('apagada: la del alma, sin la tarea y tareaVigente false', off && !/La tarea/.test(off.texto) && /Escribile al usuario/.test(off.texto) && off.tareaVigente === false, J(off && { t: off.texto, v: off.tareaVigente }));
    const usr = await corrida(false, 'usuario');
    check('apagada: la del usuario corre igual', usr && /La tarea: «/.test(usr.texto) && usr.tareaVigente === true);
  });

  await group('impl R1 F3: las dos claves en Ajustes', async () => {
    const t = AG.aplicarGeneral({}, { almas_avisos_tarea: false });
    check('tarea: se guarda false; true o null la sacan del archivo', t.almas_avisos_tarea === false && !('almas_avisos_tarea' in AG.aplicarGeneral(t, { almas_avisos_tarea: true })) && !('almas_avisos_tarea' in AG.aplicarGeneral(t, { almas_avisos_tarea: null })));
    const e = AG.aplicarGeneral({}, { almas_avisos_encargan: true });
    check('encargan: se guarda true; false o null la sacan (apagada de fábrica)', e.almas_avisos_encargan === true && !('almas_avisos_encargan' in AG.aplicarGeneral(e, { almas_avisos_encargan: false })) && !('almas_avisos_encargan' in AG.aplicarGeneral(e, { almas_avisos_encargan: null })));
    let tiro = null;
    try { AG.aplicarGeneral({}, { almas_avisos_encargan: 'sí' }); } catch (x) { tiro = x; }
    check('un valor que no es booleano → error de ajuste', Boolean(tiro && /booleano/.test(tiro.message)));
    const l = AG.leerGeneral({ almas_avisos_tarea: false, almas_avisos_encargan: true });
    check('leerGeneral las devuelve', l.general.almas_avisos_tarea === false && l.general.almas_avisos_encargan === true && AG.leerGeneral({}).general.almas_avisos_encargan === null);
    const v2 = await import(pathToFileURL(path.join(TB, 'web', 'v2', 'ajustes.js')).href);
    check('la v2 las acepta al guardar', v2.validarPedidoV2({ general: { versionSeccion: 'v', almas_avisos_tarea: false, almas_avisos_encargan: true } }) === null);
    const vista = v2.ajustesV2({ general: { almas_avisos_tarea: false, almas_avisos_encargan: true } });
    check('… y las muestra', vista.general.almas_avisos_tarea === false && vista.general.almas_avisos_encargan === true && v2.ajustesV2({ general: {} }).general.almas_avisos_encargan === null, J(vista.general));
    // La global vive en HOME (el del test); se borra al final del grupo.
    const global = path.join(home, '.claude', 'antigravity.json');
    const proy = path.join(raiz, 'proy251');
    fs.mkdirSync(path.dirname(global), { recursive: true });
    fs.mkdirSync(path.join(proy, '.claude'), { recursive: true });
    fs.writeFileSync(global, J({ almas_avisos_tarea: false, almas_avisos_encargan: true }));
    fs.writeFileSync(path.join(proy, '.claude', 'antigravity.json'), J({ almas_avisos_tarea: true, almas_avisos_encargan: false }));
    const cfg = loadConfig(proy);
    fs.rmSync(global, { force: true });
    check('loadConfig: solo global; la del proyecto se ignora con aviso', cfg.almasAvisosTarea === false && cfg.almasAvisosEncargan === true && cfg.avisos.some((a) => /almas_avisos_tarea solo se lee/.test(a)), J({ t: cfg.almasAvisosTarea, e: cfg.almasAvisosEncargan, a: cfg.avisos }));
  });

  await group('impl R1 F1, N3, N4: bordes', async () => {
    const bot = await import(pathToFileURL(path.join(TB, 'bot.js')).href);
    const muchos = Array.from({ length: 12 }, (_, i) => ({ id: `a${i + 1}`, texto: `t${i + 1}`, cuando: EN_2H().toISOString(), estado: 'espera-ok', nivel: 'externa', tarea: `tarea ${i + 1}` }));
    const s = bot.textoPendientesTelegram({ clave: 'tg', voz: 'Tg' }, { datos: { pendientes: [], avisos: muchos }, encargos: [] });
    const lineaDe = (id) => s.texto.split('\n').find((l) => l.includes(`\`${id}\``)) || '';
    check('F1: aparte, los mismos 10 que tendrían botones', s.aparte.length === 10 && /pd:o:a10:tg/.test(J(s.aparte[9].teclado)));
    check('F1: el 11.º no promete un mensaje que no llega', !/más abajo/.test(lineaDe('a11')) && /más abajo/.test(lineaDe('a10')), lineaDe('a11'));
    const raro = bot.textoPendientesTelegram({ clave: 'tg', voz: 'Tg' }, { datos: { pendientes: [], avisos: [{ id: 'a1', texto: 'x', cuando: EN_2H().toISOString(), estado: 'espera-ok', nivel: 'externa', tarea: 5 }] }, encargos: [] });
    check('N4: una tarea que no es texto (editado a mano) no rompe /pendientes', /`a1`/.test(raro.texto) && raro.aparte.length === 0 && /pd:o:a1:tg/.test(J(raro.teclado)));
    const largo = bot.textoPendientesTelegram({ clave: 'tg', voz: 'Tg' }, { datos: { pendientes: [], avisos: [{ id: 'a1', texto: 'x', cuando: EN_2H().toISOString(), estado: 'espera-ok', nivel: 'externa', tarea: 'k'.repeat(4000) }] }, encargos: [], conTarea: true });
    check('impl R2 F2: la tarea aparte se acota a 600 (un solo trozo con su 👍)', largo.aparte[0].texto.length < 3800 && /k{599}… \(recortada\)/.test(largo.aparte[0].texto) && !/k{601}/.test(largo.aparte[0].texto));
    const conAlma = (conTarea, por = 'alma') => bot.textoPendientesTelegram({ clave: 'tg', voz: 'Tg' }, { datos: { pendientes: [], avisos: [{ id: 'a1', texto: 'x', cuando: EN_2H().toISOString(), estado: 'espera-ok', nivel: 'externa', tarea: 'buscá algo', por }] }, encargos: [], conTarea }).aparte[0].texto;
    check('impl R2 F1: con la casilla apagada, la del alma dice que no corre', /No corre: los avisos con tarea del alma están apagados/.test(conAlma(false)) && !/No corre/.test(conAlma(true)));
    check('… y la del usuario no lo dice (corre igual)', !/No corre/.test(conAlma(false, 'usuario')));
    const r = P.agendar('vera', { cuando: EN_2H(), texto: 'x', tarea: 'y'.repeat(3000) }, env);
    check('N3: el motivo dice el largo real', !r.ok && /3000 caracteres/.test(r.motivo), r.motivo);
  });

  fs.rmSync(raiz, { recursive: true, force: true, maxRetries: 3 });
  report();
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
