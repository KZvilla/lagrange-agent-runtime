/**
 * FEAT-242 S1 — Un turno con herramientas nativas de punta a punta: encadena, se guarda una vez y el siguiente lo recuerda;
 * cuándo corre en nativo; lo de afuera dentro del turno (D7); fallos y cancelación; los ajustes (D1) y lo que se ve (D10).
 *
 * Sin red: el ejecutor de Go, la web, el mediador y el buscador se inyectan.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat242-t-'));
process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(raiz, 'datos');
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '1234567890:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
for (const d of ['datos', 'almas']) fs.mkdirSync(path.join(raiz, d), { recursive: true });

const { check, group, report } = require('./lib/assert');
// FEAT-244 — Las de pendientes y avisos van al final de la lista y tienen su suite: acá se miran las de antes.
const DE_PENDIENTES = ['pendiente', 'ver-pendientes', 'cerrar-pendiente', 'aviso', 'cancelar-aviso'];
const NOMBRES_PENDIENTES = ['anotar_pendiente', 'ver_pendientes', 'cerrar_pendiente', 'programar_aviso', 'cancelar_aviso'];
const sinP = (lista) => lista.filter((t) => !DE_PENDIENTES.includes(t) && !NOMBRES_PENDIENTES.includes(t));
const RAIZ = path.join(__dirname, '..');
const MCP = path.join(RAIZ, 'mcp-server');
const H = require(path.join(MCP, 'almas', 'herramientas.js'));
const hiloLocal = require(path.join(MCP, 'almas', 'hilo-local.js'));
const contaminados = require(path.join(MCP, 'almas', 'contaminados.js'));
const charla = require(path.join(MCP, 'almas', 'charla.js'));
const hilos = require(path.join(MCP, 'almas', 'hilos.js'));
const diario = require(path.join(MCP, 'almas', 'diario.js'));
const semilla = require(path.join(MCP, 'almas', 'semilla.js'));
const webReal = require(path.join(MCP, 'almas', 'web.js'));
const webConfig = require(path.join(MCP, 'almas', 'web-config.js'));
const ajustesGeneral = require(path.join(MCP, 'lib', 'ajustes-general.js'));
const { loadConfig } = require(path.join(MCP, 'lib', 'config.js'));
const { ejecutarOpencodeGo } = require(path.join(MCP, 'motores', 'opencode-go-ejecutar.js'));

const MODELO = 'deepseek-v4.1-flash';
const env = { ...process.env };
const J = JSON.stringify;
const ll = (nombre, args, id = 'c1') => ({ id, type: 'function', function: { name: nombre, arguments: J(args) } });
const bienFormado = (ms) => ms.every((m, i) => !m.tool_calls || m.tool_calls.every((c, k) => ms[i + 1 + k] && ms[i + 1 + k].role === 'tool' && ms[i + 1 + k].tool_call_id === c.id));

async function main() {
  semilla.sembrar('alya', { name: 'Alya', description: 'x', personality: 'y', language: 'es' }, { env });
  const home = fs.mkdtempSync(path.join(raiz, 'home-'));
  const RESULTADOS = [
    { titulo: 'Comunicado', url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AAA', dominio: 'prensa.org', texto: 'abre el sábado' },
    { titulo: 'La nota', url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/BBB', dominio: 'diario.com', texto: 'entrevista' }
  ];
  /** Un Go con guion: texto, lista de llamadas o `{ falla }`. Guarda los cuerpos y las sesiones. */
  const goCon = (guion) => {
    const reg = [];
    const f = async (spec) => {
      reg.push({ cuerpo: structuredClone(spec.cuerpo), sesion: spec.headers['x-opencode-session'] });
      const g = guion[reg.length - 1];
      if (g && g.falla) return { success: false, error: 'OpenCode Go caído', causa: 'caido', status: g.status || 503 };
      const message = typeof g === 'string' ? { role: 'assistant', content: g } : { role: 'assistant', content: '', reasoning_content: 'mm', tool_calls: g };
      return { success: true, hilo: spec.hiloPrevisto, user: spec.user, respuesta: { model: MODELO, choices: [{ message, finish_reason: 'stop' }], usage: { prompt_tokens: 100 * reg.length, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 50 }, opencode: { allowance: 0.001 } } } };
    };
    f.reg = reg;
    return f;
  };
  const leidos = [];
  const web = { ...webReal, buscarWeb: async () => ({ ok: true, resultados: RESULTADOS }), leerLink: async (url) => { leidos.push(url); return { ok: true, titulo: 'La nota', texto: 'texto https://otra.com/pagina', dominio: 'diario.com' }; } };
  const signals = [];
  const mediador = { sintetizar: async (_, op) => { signals.push(op.signal || null); return { ok: true, texto: 'Abre el sábado a las 17.', falta: null, orden: false, tokens: ['sabado', 'marta'] }; } };
  const buscador = { buscarEnArchivo: async ({ estricto }) => ({ resultados: estricto === false ? [{ id: 'tm4', texto: 'El bar se llama Boyarin', fecha: '2026-08-14' }] : [], omitidas: [] }) };
  const config = (extra = {}) => ({ almasHerramientas: 'nativas', almasHerramientasFuera: [], almasWeb: null, motores: { roles: { alma: { motor: 'opencode-go', modelo: MODELO, esfuerzo: 'high' } } }, ...extra });
  const turno = (ejecutor, texto, { opciones = {}, cfg = config(), ...resto } = {}) => {
    const usos = [];
    const reinicios = [];
    return charla.charlar({
      clave: 'alya', texto, agyBin: 'agy', ejecutar: async () => ({ success: false, error: 'agy no' }), ejecutarOpencodeGo: ejecutor, homeDir: home, env, web, mediador, buscador,
      registrarUso: (u) => usos.push(u), contextoMotor: { config: cfg, leerKeyOpencodeGo: () => 'sk-falsa-feat242-abcdef', modelosServidos: () => null, cupoSinEsperar: () => null, leerKeyGo: () => 'k', leerKeyDeepseek: () => 'k' },
      opciones: { herramientas: H.tiposDeLaConfig(cfg), onReinicio: (p) => reinicios.push(p.tipo), ...opciones }, ...resto
    }).then((t) => ({ ...t, usos, reinicios }));
  };
  const hiloActual = () => hilos.hiloDe('alya', { env, motor: 'opencode-go' });

  await group('un turno encadena, se guarda una vez y el siguiente lo recuerda', async () => {
    const g = goCon([[ll('buscar_web', { consulta: 'feria del libro' })], [ll('leer_link', { resultado: 2 })], 'Abre el sábado.\n<alma>\nrecordar: le interesa la feria\n</alma>']);
    const t = await turno(g, 'buscá la feria del libro y leé la nota', { opciones: { fresco: true } });
    check('contesta', t.ok && t.respuesta === 'Abre el sábado.', J({ ok: t.ok, motivo: t.motivo, r: t.respuesta }));
    check('el prompt no ofrece los pedidos en texto', !/buscar-web:/.test(J(g.reg[0].cuerpo.messages)) && sinP(g.reg[0].cuerpo.tools.map((x) => x.function.name)).length === 3);
    check('el alma ve números, no URL', /r2\. La nota \(diario\.com\)/.test(J(g.reg[1].cuerpo.messages)) && !/grounding-api-redirect/.test(J(g.reg[1].cuerpo.messages)));
    check('leyó la URL de ese número', leidos.length === 1 && leidos[0] === RESULTADOS[1].url);
    check('la misma sesión y la misma lista en todo el turno', new Set(g.reg.map((x) => x.sesion)).size === 1 && new Set(g.reg.map((x) => J(x.cuerpo.tools))).size === 1);
    check('las dos a la vista, y `herramienta` es la última', J(t.herramientas.map((h) => h.tipo)) === '["web","link"]' && t.herramienta.tipo === 'link' && t.herramientas[1].dominio === 'diario.com', J(t.herramientas));
    check('el estado en vivo dice cada una', J(t.reinicios) === '["web","link"]');
    check('una anotación de uso por petición (más las del mediador)', t.usos.filter((u) => u.tool === 'charla').length === 3 && t.usos.filter((u) => u.tool === 'mediador').length === 2);
    check('el costo del turno es la suma', Math.abs(t.costoUsd - 0.003) < 1e-12);
    check('el mediador recibe el signal del turno', signals.slice(-2).every((s) => s && typeof s.aborted === 'boolean'));
    const h = hiloLocal.leerHilo('alya', t.hilo, env);
    check('un turno en el hilo, con sus dos pasos', h.mensajes.length === 2 && h.mensajes[1].pasos.length === 2 && h.mensajes[1].content === 'Abre el sábado.');
    check('la cabecera: costo del turno, un turno, y el prompt y la caché de la última petición', Math.abs(h.cabecera.costo_usd - 0.003) < 1e-12 && h.cabecera.turnos_con_costo === 1 && h.cabecera.prompt_tokens === 300 && h.cabecera.ultimo.cache_tokens === 50, J(h.cabecera));
    check('el hilo queda contaminado y la memoria, en cuarentena', contaminados.contaminado('alya', t.hilo, env) && t.bloqueado && !t.aplicadas.length && t.retenido);
    const d = diario.ultimas('alya', 5, env).find((e) => e.herramientas);
    check('el diario guarda la lista', d && d.herramientas.length === 2 && d.herramienta.tipo === 'link');

    const g2 = goCon([[ll('leer_link', { resultado: 1 })], 'Dice poco.']);
    const t2 = await turno(g2, 'leeme la primera');
    const previos = g2.reg[0].cuerpo.messages;
    check('el turno siguiente manda las llamadas de antes', t2.ok && t2.continuado && previos.some((m) => m.tool_calls && m.tool_calls[0].function.name === 'buscar_web') && bienFormado(previos));
    check('y puede leer un resultado del turno anterior por su número', leidos[1] === RESULTADOS[0].url);
    const t3 = await turno(goCon([[ll('leer_link', { resultado: 9 })], 'No lo tengo.']), 'leeme la novena');
    check('un número que no existe se rechaza', t3.ok && /no hay un resultado r9/.test(t3.herramienta.rechazo) && leidos.length === 2);
    const g4 = goCon([[ll('buscar_web', { consulta: 'feria libro' })], 'Ya está.']);
    await turno(g4, 'buscá de nuevo la feria libro');
    check('la numeración sigue en el hilo', /r3\. Comunicado/.test(J(g4.reg[1].cuerpo.messages)));

    const g5 = goCon(['Seguimos.']);
    const t5 = await turno(g5, 'y entonces', { cfg: config({ almasHerramientas: null }) });
    check('con el ajuste apagado, el mismo hilo sigue en texto', t5.ok && t5.continuado && !g5.reg[0].cuerpo.tools && !J(g5.reg[0].cuerpo.messages).includes('tool_calls') && J(g5.reg[0].cuerpo.messages).includes('buscar-web: feria del libro') && !t5.herramientas);
    const nLeidos = leidos.length;
    const t6 = await turno(goCon(['leer-link: r2', 'Dice más.']), 'leeme la segunda', { cfg: config({ almasHerramientas: null }) });
    check('en texto, «leer-link: r2» lee ese resultado del hilo (R2 F2)', t6.ok && t6.respuesta === 'Dice más.' && leidos.length === nLeidos + 1 && leidos.at(-1) === RESULTADOS[1].url && t6.herramienta.n === 1, J(t6.herramienta));
    const t7 = await turno(goCon(['leer-link: r99', 'No lo tengo.']), 'leeme la 99', { cfg: config({ almasHerramientas: null }) });
    check('… y uno que no existe se rechaza', t7.ok && Boolean(t7.herramienta.rechazo) && leidos.length === nLeidos + 1, J(t7.herramienta));
  });

  await group('cuándo corre en nativo', async () => {
    const uno = async (op) => { const g = goCon(['Hola.']); await turno(g, 'hola', op); return Boolean(g.reg[0].cuerpo.tools); };
    check('con el ajuste', await uno({ opciones: { fresco: true } }));
    check('sin el ajuste, no', !(await uno({ opciones: { fresco: true }, cfg: config({ almasHerramientas: null }) })));
    check('aislado, no', !(await uno({ opciones: { aislado: true, fresco: true } })));
    check('una reacción (sin herramientas), no', !(await uno({ opciones: { fresco: true, herramientas: [] } })));
    check('con un modelo sin el perfil, en texto', !(await uno({ opciones: { fresco: true }, cfg: config({ motores: { roles: { alma: { motor: 'opencode-go', modelo: 'glm-5.3' } } } }) })));
    const g = goCon(['Hola.']);
    await turno(g, 'hola', { opciones: { fresco: true }, cfg: config({ almasHerramientasFuera: ['leer_link'] }) });
    check('una apagada no está en la lista', J(sinP(g.reg[0].cuerpo.tools.map((x) => x.function.name))) === '["buscar_memoria","buscar_web"]');
  });

  await group('apagada en el modo texto', async () => {
    const cfg = config({ almasHerramientas: null, almasHerramientasFuera: ['leer_link'] });
    const g = goCon(['leer-link: https://diario.com/nota', 'No puedo.']);
    const n = leidos.length;
    const t = await turno(g, 'leé https://diario.com/nota', { opciones: { fresco: true }, cfg });
    const primero = J(g.reg[0].cuerpo.messages);
    check('no se ofrece en la consigna, y las otras sí', !primero.includes('leer-link:') && primero.includes('buscar-web:') && primero.includes('buscar:'));
    check('si igual la pide, no se ejecuta', t.ok && leidos.length === n && t.respuesta === 'No puedo.', J(t.herramienta));
  });

  await group('lo de afuera, dentro del turno (D7)', async () => {
    fs.writeFileSync(path.join(env.LAGRANGE_ALMAS_DIR, 'usuario.md'), '# Usuario\n\n- [u1] [2026-12-01] Vive en Tandilia y colecciona mates\n');
    check('el alma sabe algo del usuario', charla.loQueSabeDelUsuario('alya', env).includes('tandilia'), J(charla.loQueSabeDelUsuario('alya', env)));
    const limpio = goCon([[ll('buscar_memoria', { consulta: 'bar' })], [ll('buscar_web', { consulta: 'bares Tandilia Boyarin' })], 'Abre a las 20.']);
    const a = await turno(limpio, 'acordate del bar y buscá si abre hoy', { opciones: { fresco: true } });
    check('memoria y después web en un hilo limpio: pasa (R1 F7)', a.ok && a.herramientas.length === 2 && !a.herramientas[1].rechazo, J(a.herramientas));
    const sucio = goCon([[ll('buscar_web', { consulta: 'feria' })], [ll('buscar_web', { consulta: 'eventos Tandilia' })], 'Nada más.']);
    const b = await turno(sucio, 'buscá la feria', { opciones: { fresco: true } });
    check('web y después otra web con un dato de la memoria: se rechaza', b.ok && /algo que sé de vos|memoria|sabe/.test(b.herramientas[1].rechazo || '') && !b.herramientas[0].rechazo, J(b.herramientas));
    const n = leidos.length;
    const pagina = goCon([[ll('buscar_web', { consulta: 'feria' })], [ll('leer_link', { resultado: 1 })], [ll('leer_link', { url: 'https://otra.com/pagina' })], 'Listo.']);
    const c = await turno(pagina, 'buscá la feria y leé', { opciones: { fresco: true } });
    check('un link sacado de una página leída: se rechaza', c.ok && /solo leo links/.test(c.herramientas[2].rechazo || '') && leidos.length === n + 1, J(c.herramientas));
    const despues = await turno(goCon([[ll('buscar_web', { consulta: 'feria' })], [ll('buscar_memoria', { consulta: 'bar' })], 'El Boyarin.']), 'buscá la feria y acordate del bar', { opciones: { fresco: true } });
    check('memoria después de la web: se puede, y el turno sigue contaminado', despues.ok && despues.herramientas[1].tipo === 'archivo' && despues.herramientas[1].n === 1 && !despues.herramientas[1].rechazo && contaminados.contaminado('alya', despues.hilo, env), J(despues.herramientas));
    const solo = goCon([[ll('buscar_memoria', { consulta: 'bar' })], 'La Boyarin.\n<alma>\nrecordar: preguntó por el bar\n</alma>']);
    const d = await turno(solo, 'cómo se llamaba el bar', { opciones: { fresco: true } });
    check('solo la memoria: no contamina y guarda', d.ok && !d.bloqueado && d.aplicadas.length === 1);
    const conImagen = goCon([[ll('buscar_web', { consulta: 'feria' })], 'Listo.']);
    await turno(conImagen, 'buscá la feria', { opciones: { fresco: true, puedePedirImagen: true } });
    check('después de la web, el resultado le avisa que no puede hacer imágenes', /no podés hacer una imagen en esta respuesta/.test(J(conImagen.reg[1].cuerpo.messages.at(-1))));
    const pidio = goCon([[ll('buscar_web', { consulta: 'feria' })], 'Listo.']);
    await turno(pidio, 'buscá la feria y haceme una imagen de la feria', { opciones: { fresco: true, puedePedirImagen: true } });
    check('… salvo que la haya pedido en este mensaje', !/no podés hacer una imagen/.test(J(pidio.reg[1].cuerpo.messages.at(-1))));
  });

  await group('fallos, respaldo, cancelación y el pedido en texto', async () => {
    const antes = hiloActual();
    const roto = goCon([[ll('buscar_web', { consulta: 'feria' })], { falla: true }]);
    let agy = 0;
    const a = await turno(roto, 'buscá la feria', { ejecutar: async () => { agy += 1; return { success: false, error: 'x' }; } });
    check('falla después de buscar: no cae al respaldo y lo dice', !a.ok && agy === 0 && roto.reg.length === 2 && /caído/.test(a.motivo), J(a.motivo));
    check('y el hilo queda como estaba', hiloActual() === antes);
    let cancelado = false;
    const g = goCon([[ll('buscar_web', { consulta: 'feria' })], 'no llega']);
    const c = await turno(g, 'buscá', { opciones: { fresco: true, cancelado: () => cancelado }, web: { ...web, buscarWeb: async () => { cancelado = true; return { ok: true, resultados: RESULTADOS }; } } });
    check('cancelado en medio: nada en el hilo', c.cancelled && g.reg.length === 1 && hiloActual() === antes);
    // R1 F1 — Con el ejecutor de verdad y una petición colgada: el cancelador que recibe el bot (`onSpawn`) la corta.
    let n1 = 0;
    const colgado = async (url, op) => {
      n1 += 1;
      if (n1 === 1) return { ok: true, status: 200, text: async () => J({ choices: [{ message: { content: '', tool_calls: [ll('buscar_memoria', { consulta: 'bar' })] } }], usage: {} }) };
      return new Promise((_, mal) => op.signal.addEventListener('abort', () => mal(new Error('abort')), { once: true }));
    };
    let cortar = null; let ya = false;
    const t0 = Date.now();
    const real = (spec, op) => ejecutarOpencodeGo(spec, { ...op, leer: () => 'sk-falsa', fetchImpl: colgado });
    const pr = turno(real, 'cómo se llamaba', { opciones: { fresco: true, cancelado: () => ya, onSpawn: (c) => { cortar = () => { ya = true; c(); }; if (n1 === 1) setTimeout(() => cortar(), 30); } } });
    const rr = await pr;
    check('cancelar con la segunda petición en vuelo la corta enseguida', rr.cancelled && n1 === 2 && Date.now() - t0 < 5000 && hiloActual() === antes, J({ n1, ms: Date.now() - t0, c: rr.cancelled }));
    const t = goCon(['<alma>\nbuscar: el bar\n</alma>', 'Era el Boyarin.']);
    const r = await turno(t, 'cómo se llamaba', { opciones: { fresco: true } });
    const h = hiloLocal.leerHilo('alya', r.hilo, env);
    check('«buscar:» en texto: un paso, una escritura, sin segunda pasada', r.ok && r.respuesta === 'Era el Boyarin.' && h.mensajes.length === 2 && h.mensajes[1].pasos.length === 1 && t.reg[1].cuerpo.tools && r.herramientas.length === 1, J(h.mensajes));
    const l = goCon([[ll('buscar_web', { consulta: 'feria' })], 'leer-link: 2', 'Listo.']);
    const n = leidos.length;
    await turno(l, 'buscá la feria', { opciones: { fresco: true } });
    check('«leer-link: 2» vale como el resultado 2 (S0)', leidos.length === n + 1 && leidos.at(-1) === RESULTADOS[1].url);
    const prosa = goCon(['Dale, te cuento.\n<alma>\nbuscar: el bar\n</alma>']);
    const p = await turno(prosa, 'hola', { opciones: { fresco: true } });
    check('un pedido con prosa alrededor se ignora y vale la prosa', p.respuesta === 'Dale, te cuento.' && prosa.reg.length === 1);
  });

  await group('D1: los ajustes', async () => {
    const ap = (d, p) => { try { return ajustesGeneral.aplicarGeneral(d, p); } catch (e) { return e; } };
    check('almas_herramientas: nativas y null', ap({}, { almas_herramientas: 'nativas' }).almas_herramientas === 'nativas' && !('almas_herramientas' in ap({ almas_herramientas: 'nativas' }, { almas_herramientas: null })));
    check('inválido: ErrorAjuste', ap({}, { almas_herramientas: 'si' }).campo === 'general.almas_herramientas' && ap({}, { almas_herramientas_fuera: ['x'] }).campo === 'general.almas_herramientas_fuera' && ap({}, { almas_herramientas_fuera: 'leer_link' }).campo === 'general.almas_herramientas_fuera');
    check('la lista: en orden, sin repetidos, y vacía no se guarda', J(ap({}, { almas_herramientas_fuera: ['pedir_imagen', 'buscar_web', 'buscar_web'] }).almas_herramientas_fuera) === '["buscar_web","pedir_imagen"]' && !('almas_herramientas_fuera' in ap({ almas_herramientas_fuera: ['buscar_web'] }, { almas_herramientas_fuera: [] })));
    const crudo = (d) => J(ajustesGeneral.crudoGeneral(d));
    check('las dos están en la versión de la sección (409)', crudo({}) !== crudo({ almas_herramientas: 'nativas' }) && crudo({}) !== crudo({ almas_herramientas_fuera: ['leer_link'] }));
    const malo = webConfig.desdeDatos({ almas_herramientas: 3, almas_herramientas_fuera: ['leer_link', 'x'] });
    check('al leer, lo inválido se avisa y lo apagado sigue apagado', malo.herramientas === null && J(malo.fuera) === '["leer_link"]' && malo.avisos.length === 2);
    const proyecto = path.join(raiz, 'proyecto');
    fs.mkdirSync(path.join(proyecto, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(proyecto, '.claude', 'antigravity.json'), J({ almas_herramientas: 'nativas', almas_herramientas_fuera: ['buscar_web'] }));
    const cp = loadConfig(proyecto);
    check('la config del proyecto las ignora, con aviso', cp.almasHerramientas === null && !cp.almasHerramientasFuera.length && cp.avisos.some((a) => a.includes('almas_herramientas')), J(cp.avisos));

    const v2 = await import(pathToFileURL(path.join(RAIZ, 'telegram-bridge', 'web', 'v2', 'ajustes.js')).href);
    const g = (o) => v2.ajustesV2({ general: o }).general;
    check('la v2 las proyecta', g({ almas_herramientas: 'nativas' }).almas_herramientas === 'nativas' && J(g({ almas_herramientas_fuera: ['leer_link', 'x'] }).almas_herramientas_fuera) === '["leer_link"]' && g({}).almas_herramientas === null && J(g({}).almas_herramientas_fuera) === '[]');
    const guardado = v2.validarPedidoV2({ general: { versionSeccion: 'v1', almas_herramientas: 'nativas', almas_herramientas_fuera: [] } });
    check('la v2 acepta un guardado con ellas', !guardado || guardado.ok !== false, J(guardado));
    const escrito = ajustesGeneral.aplicarGeneral({}, { almas_herramientas: 'nativas', almas_herramientas_fuera: ['leer_link'] });
    const releido = ajustesGeneral.leerGeneral(JSON.parse(J(escrito))).general;
    check('lo guardado se relee igual, hasta la v2', releido && J(g(releido).almas_herramientas_fuera) === '["leer_link"]' && g(releido).almas_herramientas === 'nativas', J(releido));
    check('set_config no las gana', !/almas_herramientas/.test(fs.readFileSync(path.join(MCP, 'index.js'), 'utf8')));
  });

  await group('D10: el bot, el pie y la v2', async () => {
    const bot = await import(pathToFileURL(path.join(RAIZ, 'telegram-bridge', 'bot.js')).href);
    check('herramientasDeCharla respeta las apagadas', J(sinP(bot.herramientasDeCharla({}, { almasHerramientasFuera: ['buscar_memoria'] }))) === '["web","link"]');
    const todas = { almasHerramientasFuera: ['buscar_memoria', 'buscar_web', 'leer_link'] };
    check('apagar las tres no apaga la visión', bot.visionDelTurno({}, { vision_propia: true }) !== null && !sinP(bot.herramientasDeCharla({}, todas)).length);
    check('pedir_imagen apagada: ni la línea', bot.puedePedirImagen({ clave: 'alya' }, {}, { almasHerramientasFuera: ['pedir_imagen'] }) === false);
    const base = { ok: true, aplicadas: [], rechazadas: [] };
    const pie = String(bot.pieDeMemoria({ ...base, herramienta: { tipo: 'link', dominio: 'diario.com', n: 1 }, herramientas: [{ tipo: 'web', consulta: 'feria', n: 2, fuentes: ['a.com'] }, { tipo: 'archivo', consulta: 'bar', n: 0, rechazo: 'ya la usaste 3 veces en este turno' }, { tipo: 'web', n: 0, rechazo: 'falta la consulta' }, { tipo: 'link', dominio: 'diario.com', n: 1 }] }));
    check('el pie: una línea por herramienta, sin undefined', (pie.match(/🔎|🔗/gu) || []).length === 4 && !/undefined/.test(pie), pie);
    const uno = String(bot.pieDeMemoria({ ...base, herramienta: { tipo: 'web', consulta: 'feria', n: 1, fuentes: ['a.com'] } }));
    check('sin lista, la de siempre', /buscó en internet: «feria» \(1 fuente: a\.com\)/.test(uno), uno);
    check('el turno le pasa la config a puedePedirImagen', /puedePedirImagen\(task, configImagenes, contextoDelTurno\.config\)/.test(fs.readFileSync(path.join(RAIZ, 'telegram-bridge', 'bot.js'), 'utf8')));

    const { memoriaDe } = await import(pathToFileURL(path.join(RAIZ, 'telegram-bridge', 'web', 'v2', 'productores.js')).href);
    const m = memoriaDe({ recordo: 0, herramienta: { tipo: 'link', dominio: 'd', n: 1 }, herramientas: [{ tipo: 'web', consulta: 'x', n: 1, raro: 1 }, { tipo: 'otro' }, ...Array(12).fill({ tipo: 'archivo', consulta: 'y', n: 0 })] });
    check('v2: la lista tipada, sin lo que no encaja y con tope', m.herramientas.length === 10 && !('raro' in m.herramientas[0]) && m.herramienta.tipo === 'link');
    check('v2: sin herramientas, el campo no viaja', !('herramientas' in memoriaDe({ recordo: 1 })));
    const contrato = JSON.parse(fs.readFileSync(path.join(RAIZ, 'telegram-bridge', 'web', 'contrato-v2.json'), 'utf8'));
    const buscar = (o) => {
      if (!o || typeof o !== 'object') return null;
      if (o.herramienta && o.herramientas) return o;
      for (const v of Object.values(o)) { const r = buscar(v); if (r) return r; }
      return null;
    };
    const props = buscar(contrato);
    // S2 y FEAT-244 — La lista suma, en este orden, los tipos de imágenes y los de pendientes; `herramienta` (la de
    // FEAT-172) se queda con los tres de siempre. La diferencia se afirma entera; lo demás tiene que ser igual.
    const items = structuredClone(props && props.herramientas.items);
    const enumUna = props && props.herramienta.properties.tipo.enum;
    check('el contrato: una sola, los tres de FEAT-172', J(enumUna) === '["archivo","web","link"]', J(enumUna));
    check('el contrato: la lista, esos tres + imágenes + pendientes + encargos (FEAT-249) + cambios (FEAT-252)', items && J(items.properties.tipo.enum) === J([...enumUna, 'imagen', 'ver-imagen', 'pendiente', 'ver-pendientes', 'cerrar-pendiente', 'aviso', 'cancelar-aviso', 'encargo', 'cancelar-encargo', 'encargo-cambio', 'preparados']), J(items && items.properties.tipo.enum));
    if (items) items.properties.tipo.enum = enumUna;
    check('el contrato: fuera del enum, la lista tiene el mismo esquema que una', items && props.herramientas.type === 'array' && J(items) === J(props.herramienta));
  });

  fs.rmSync(raiz, { recursive: true, force: true });
  report();
}

main().then(() => setTimeout(() => process.exit(process.exitCode || 0), 50), (err) => { console.error(err); process.exit(1); });
