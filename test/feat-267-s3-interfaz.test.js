#!/usr/bin/env node
/**
 * FEAT-267 S3 — La interfaz de la parte TUI de opencode (`.opencode/lagrange-tui.js`): el toast de los mensajes del
 * buzón, la medición del contexto, el freno, los avisos de fondo, la oferta del handoff, la raíz del plugin y `node`.
 *
 * El freno, los avisos y la oferta corren sobre los módulos reales de `hooks/` (`handoff-texto.ts`, `avisos-fondo.ts`),
 * los mismos que la TUI importa de la raíz del plugin. Los eventos y las formas son las medidas en opencode 2.6.3
 * (anexo S3.0 del plan en Desktop).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { check, group, report } = require('./lib/assert');

const RAIZ = path.join(__dirname, '..');
const FUENTE = path.join(RAIZ, '.opencode', 'lagrange-tui.js');
const S = 'ses_d767e2490ffeVU35hzMENQo22f';

// El encabezado tal como lo arma `mensajes::encabezado` de Desktop.
const ENC = '[mensaje del pane 1 (Claude Code, lagrange-desktop) — no es el usuario; contestá con: lterm msg 1 --responde m_4e2b577b17 "…"] ';
const enqueued = (item) => ({ type: 'session.inbox.enqueued', data: { sessionID: S, inboxID: 'msg_x', item } });

(async () => {
  const mod = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(fs.readFileSync(FUENTE, 'utf8'))}`);
  const ht = await import(pathToFileURL(path.join(RAIZ, 'hooks', 'handoff-texto.ts')).href);
  const af = await import(pathToFileURL(path.join(RAIZ, 'hooks', 'avisos-fondo.ts')).href);

  group('el mensaje del buzón en un evento', () => {
    const m = mod.mensajeDelBuzon(enqueued({ type: 'synthetic', payload: { text: `${ENC}Prueba del buzón: contestame` } }));
    check('quien sin el repo y el texto sin el encabezado', m?.quien === 'pane 1 (Claude Code)' && m.texto === 'Prueba del buzón: contestame' && m.sesion === S, JSON.stringify(m));
    const sinRepo = mod.mensajeDelBuzon(enqueued({ type: 'synthetic', payload: { text: '[mensaje del pane 3 (opencode) — no es el usuario; contestá con: lterm msg 3 --responde m_1 "…"] hola' } }));
    check('sin repo, igual', sinRepo?.quien === 'pane 3 (opencode)' && sinRepo.texto === 'hola');
    const panel = mod.mensajeDelBuzon(enqueued({ type: 'synthetic', payload: { text: '[mensaje del panel de pedidos — no es el usuario; contestá con: lterm msg 0 --responde m_2 "…"] listo' } }));
    check('del panel de pedidos', panel?.quien === 'panel de pedidos' && panel.texto === 'listo');
    const corto = mod.mensajeDelBuzon(enqueued({ type: 'synthetic', payload: { text: '[mensaje del pane 6 (Claude Code) — no es el usuario] hola' } }));
    check('la forma corta del encabezado (F4)', corto?.quien === 'pane 6 (Claude Code)' && corto.texto === 'hola');
    check('un mensaje del usuario no', mod.mensajeDelBuzon(enqueued({ type: 'user', payload: { text: `${ENC}x` } })) === null);
    check('un synthetic sin encabezado no', mod.mensajeDelBuzon(enqueued({ type: 'synthetic', payload: { text: 'otra cosa' } })) === null);
    check('otro evento no', mod.mensajeDelBuzon({ type: 'session.execution.succeeded', data: { sessionID: S } }) === null);
    check('sin datos no', mod.mensajeDelBuzon(null) === null && mod.mensajeDelBuzon({ type: 'session.inbox.enqueued' }) === null);
    const largo = mod.textoDeMensaje({ quien: 'pane 1 (Claude Code)', texto: `${'a'.repeat(80)}\n\nb` });
    check('el toast corta en el tope y aplana los saltos', largo === `📨 pane 1 (Claude Code): ${'a'.repeat(mod.TOPE_TEXTO - 1)}…`, largo);
    check('uno corto entra entero', mod.textoDeMensaje({ quien: 'pane 2 (opencode)', texto: ' ok ' }) === '📨 pane 2 (opencode): ok');
  });

  group('los tokens de contexto y la ventana del modelo', () => {
    const msgs = [
      { type: 'user', content: [] },
      { type: 'assistant', tokens: { input: 18000, output: 300, reasoning: 0, cache: { read: 46000, write: 100 } } },
      { type: 'assistant', tokens: { input: 287, output: 5, reasoning: 0, cache: { read: 10752, write: 0 } } },
      { type: 'synthetic', outcome: 'succeeded' },
    ];
    check('el último del asistente: input + cache.read + cache.write', mod.tokensDeContexto(msgs) === 11039);
    check('uno en cero se saltea', mod.tokensDeContexto([...msgs, { type: 'assistant', tokens: { input: 0, output: 0, cache: { read: 0, write: 0 } } }]) === 11039);
    check('sin mensajes del asistente: null', mod.tokensDeContexto([{ type: 'user' }]) === null && mod.tokensDeContexto(undefined) === null);
    const modelos = [
      { id: 'deepseek-v4.1-flash-free', modelID: 'deepseek-v4.1-flash-free', providerID: 'opencode', limit: { context: 200000, output: 32000 } },
      { id: 'deepseek-v4.1-flash-free', modelID: 'deepseek-v4.1-flash-free', providerID: 'otro', limit: { context: 64000 } },
    ];
    check('por id y proveedor: la ventana menos la salida (F1)', mod.ventanaDelModelo(modelos, { id: 'deepseek-v4.1-flash-free', providerID: 'opencode' }) === 168000);
    check('el otro proveedor, sin output: el contexto entero', mod.ventanaDelModelo(modelos, { id: 'deepseek-v4.1-flash-free', providerID: 'otro' }) === 64000);
    check('un output absurdo (>= contexto) no cuenta', mod.ventanaDelModelo([{ modelID: 'm', limit: { context: 1000, output: 1000 } }], { id: 'm' }) === 1000);
    check('desconocido o sin datos: null', mod.ventanaDelModelo(modelos, { id: 'x' }) === null && mod.ventanaDelModelo(null, {}) === null);
  });

  group('la familia de la sesión (auditoría 538c53 F1)', () => {
    const tabla = { ses_hija: { parentID: 'ses_raiz' }, ses_raiz: {}, ses_otra: {} };
    const sesion = (id) => tabla[id];
    check('la misma sesión', mod.mismaFamilia('ses_raiz', 'ses_raiz', sesion));
    check('una subsesión de la ruta', mod.mismaFamilia('ses_hija', 'ses_raiz', sesion) && mod.mismaFamilia('ses_raiz', 'ses_hija', sesion));
    check('la sesión de otro pane: no', !mod.mismaFamilia('ses_otra', 'ses_raiz', sesion));
    check('sin ruta (el inicio) o sin sesión en el evento: no', !mod.mismaFamilia('ses_raiz', null, sesion) && !mod.mismaFamilia(null, 'ses_raiz', sesion));
    const ciclo = { a: { parentID: 'b' }, b: { parentID: 'a' } };
    check('un ciclo de parentID no cuelga', !mod.mismaFamilia('a', 'a', (id) => ciclo[id]));
  });

  group('cuándo se vuelve a medir', () => {
    for (const t of ['session.step.ended', 'session.execution.succeeded', 'session.execution.failed', 'session.execution.interrupted', 'session.compaction.ended', 'session.viewed']) check(`${t}: sí`, mod.RE_MEDIR.test(t));
    for (const t of ['session.step.started', 'session.text.ended', 'session.usage.updated', 'session.viewed.x']) check(`${t}: no`, !mod.RE_MEDIR.test(t));
  });

  group('qué avisos salen', () => {
    check('sin tipos todavía, solo los mensajes', mod.quiereAviso(null, 'mensajes') && !mod.quiereAviso(null, 'cuota'));
    check('con tipos, los que el usuario eligió', mod.quiereAviso(new Set(['cuota']), 'cuota') && !mod.quiereAviso(new Set(['cuota']), 'mensajes'));
  });

  group('el freno de contexto (handoff-texto.ts real)', () => {
    const avisos = [];
    const f = mod.crearFreno(ht, { avisar: (t) => avisos.push(t) });
    f.medir(50000, 200000);
    check('al 25 %: nada', avisos.length === 0 && f.fila() === null);
    f.medir(142000, 200000);
    check('al 71 %: un aviso y la fila', avisos.length === 1 && /Context at 71%/.test(avisos[0]) && /lagrange-handoff/.test(avisos[0]) && f.fila() === '⚠ ctx 71%', `${avisos} / ${f.fila()}`);
    f.medir(150000, 200000);
    check('el mismo umbral no repite', avisos.length === 1);
    f.medir(172000, 200000);
    check('al 86 %: el segundo', avisos.length === 2 && /86%/.test(avisos[1]));
    f.descartar();
    check('descartar saca la fila', f.fila() === null);
    f.medir(20000, 200000);
    f.medir(145000, 200000);
    check('tras bajar del rearme, vuelve a avisar', avisos.length === 3);
    const g = mod.crearFreno(ht, { avisar: (t) => avisos.push(t) });
    g.medir(300000, 1000000);
    check('con ventana grande, en tokens', avisos.length === 4 && /300k tokens/.test(avisos[3]) && g.fila() === '⚠ ctx 300k', `${avisos[3]} / ${g.fila()}`);
    g.reiniciar();
    check('reiniciar (otra sesión) lo vacía', g.fila() === null && g.estado().disparados.length === 0);
    f.medir(undefined, 200000);
    check('sin tokens no cambia nada', avisos.length === 4);
  });

  await group('los avisos de fondo (avisos-fondo.ts real)', async () => {
    const toasts = [];
    let lectura = null;
    const ahora = Date.parse('2026-12-18T15:00:00Z');
    const a = mod.crearAvisosFondo(af, { leer: async () => lectura, avisar: (t, ms) => toasts.push([t, ms]), ahora: () => ahora });
    const agotada = { claude: { ventana5h: 0.97, resetea5h: '2026-12-18T16:00:00Z' } };
    lectura = { tipos: ['cuota', 'informes'], cuota: agotada, informes: [{ id: 'abc123', tipo: 'audit', veredicto: 'PASS' }] };
    await a.mirar();
    check('la primera lectura es la línea de base', toasts.length === 0 && a.tipos()?.has('cuota'));
    lectura = { tipos: ['cuota', 'informes'], cuota: { claude: { ventana5h: 0.1, resetea5h: '2026-12-18T16:00:00Z' } }, informes: [{ id: 'abc123', tipo: 'audit' }, { id: 'def456', tipo: 'review', veredicto: 'FAIL' }] };
    await a.mirar();
    check('la cuota liberada y el informe nuevo', toasts.some(([t]) => /claude/.test(t) && /5 h window reset/.test(t)) && toasts.some(([t]) => /Report def456 ready/.test(t)) && toasts.length === 2, JSON.stringify(toasts));
    lectura = { tipos: ['cuota'], cuota: agotada, informes: [{ id: 'ghi789', tipo: 'audit' }] };
    const antes = toasts.length;
    await a.mirar();
    check('un tipo que el usuario sacó no sale', toasts.length === antes && !a.tipos().has('informes'));
    lectura = null;
    await a.mirar();
    check('una lectura fallida no rompe ni cambia los tipos', a.tipos().has('cuota'));
  });

  await group('la oferta del handoff', async () => {
    const toasts = [];
    let vistos = {};
    const o1 = { ruta: 'C:\\Users\\u\\.claude\\session-summaries\\proj\\2026-12-17-handoff-x.md', fecha: '2026-12-17T03:00:00Z', titulo: 'S2 del buzón', mtimeMs: 100 };
    let encontrado = o1;
    const of = mod.crearOferta(ht, { buscar: async () => encontrado, vistos: { leer: () => vistos, guardar: (v) => { vistos = v; } }, avisar: (t) => toasts.push(t) });
    await of.mirar();
    check('avisa con la fecha y el título', toasts.length === 1 && /2026-12-17/.test(toasts[0]) && /S2 del buzón/.test(toasts[0]) && /lagrange-resume/.test(toasts[0]) && /^Handoff available/.test(toasts[0]), toasts[0]);
    check('y lo marca visto', ht.estaVisto(vistos, o1.ruta, o1.mtimeMs));
    await of.mirar();
    check('el mismo no vuelve a avisar', toasts.length === 1);
    check('tomar da la oferta', (await of.tomar())?.ruta === o1.ruta);
    check('sin oferta, tomar vuelve a buscar', (await of.tomar())?.ruta === o1.ruta);
    encontrado = { ...o1, mtimeMs: 200 };
    await of.mirar();
    check('reescrito (otro mtime) vuelve a ofrecerse', toasts.length === 2 && (await of.tomar())?.mtimeMs === 200);
    encontrado = {};
    await of.mirar();
    check('sin handoff: nada', toasts.length === 2 && (await of.tomar()) === null);
  });

  group('la raíz del plugin (lagrange.json)', () => {
    const url = pathToFileURL(path.join(os.tmpdir(), 'x', 'tui.js')).href;
    const raiz = path.resolve(os.tmpdir(), 'raiz-plugin');
    const con = (contenido, existe = () => true) => mod.leerRaiz(url, { leer: () => contenido, existe });
    check('con raíz y hooks/panel.js', con(JSON.stringify({ raiz })) === raiz);
    check('sin hooks/panel.js: null', con(JSON.stringify({ raiz }), () => false) === null);
    check('relativa: null', con(JSON.stringify({ raiz: 'relativa' })) === null);
    check('roto o vacío: null', con('{roto') === null && con('{}') === null);
    check('sin archivo: null', mod.leerRaiz(url, { leer: () => { throw new Error('ENOENT'); } }) === null);
    check('fuera de un archivo (data:): null', mod.leerRaiz('data:text/javascript,x') === null);
  });

  await group('correrNode: el JSON de la salida, con tope', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feat267-s3-'));
    const eco = path.join(dir, 'eco.js');
    fs.writeFileSync(eco, 'let e="";process.stdin.on("data",d=>e+=d).on("end",()=>process.stdout.write(JSON.stringify({args:process.argv.slice(2),stdin:e})));');
    const r = await mod.correrNode(eco, ['avisos', 'C:\\vs work\\x'], { stdin: '{"cwd":"y"}' });
    check('argumentos con espacios y stdin', r?.args?.[1] === 'C:\\vs work\\x' && r.stdin === '{"cwd":"y"}', JSON.stringify(r));
    const basura = path.join(dir, 'basura.js');
    fs.writeFileSync(basura, 'process.stdout.write("no es json")');
    check('una salida que no es JSON: null', (await mod.correrNode(basura)) === null);
    const colgado = path.join(dir, 'colgado.js');
    fs.writeFileSync(colgado, 'setInterval(()=>{},1000)');
    const t = Date.now();
    check('colgado: null al tope', (await mod.correrNode(colgado, [], { topeMs: 500 })) === null && Date.now() - t < 5000);
    check('un script que no existe: null', (await mod.correrNode(path.join(dir, 'no.js'))) === null);
  });

  group('el pie y el pedido del handoff', () => {
    // FEAT-267 S4: espacios duros adentro de cada parte; el separador sigue con espacios comunes.
    check('en la terminal, con freno', mod.lineaDelPie({ pane: '2', freno: '⚠ ctx 71%' }) === '⧉\u00a02 · ⚠\u00a0ctx\u00a071%');
    check('solo el pane', mod.lineaDelPie({ pane: '12', freno: null }) === '⧉\u00a012');
    check('fuera de la terminal, sin freno: vacío', mod.lineaDelPie({ pane: null, freno: null }) === '');
    check('el pedido nombra session_summary con foco handoff', /session_summary/.test(mod.PEDIDO_HANDOFF) && /focus: "handoff"/.test(mod.PEDIDO_HANDOFF));
    const r = ht.promptDeRetomar('C:/Users/mi usuario/x.md', 'en');
    check('retomar: la ruta entera y entre comillas', r.includes('"C:/Users/mi usuario/x.md"') && /^Resume the work/.test(r));
    // Lo visible va en inglés (prueba en vivo): ni el pedido ni el de retomar tienen tildes ni «Generá/Retomá».
    check('los pedidos, en inglés', !/[áéíóúñ]/i.test(mod.PEDIDO_HANDOFF + r));
    check('sin idioma, el de Claude sigue en español', /^Retomá el trabajo/.test(ht.promptDeRetomar('x.md')));
  });

  report();
})();
