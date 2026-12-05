/**
 * FEAT-231 S1 — El caso lo decide un clasificador aparte: el módulo (D1), el modo `clasificar` de la visión (D2), cuándo
 * corre en la cola (D3), el refinador con el caso dado (D4), el caso que corre (D5 con el orden de D10), el respaldo
 * (D6/D7), el ajuste (D8) y las reglas de D10 (la consigna del clasificador y la zona del retoque).
 *
 * Sin red, sin agy y sin ComfyUI.
 */
require('./lib/home-falso').asegurarHomeFalso();
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat231-'));
process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(raiz, 'datos');
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
process.env.LAGRANGE_TALLER_DIR = path.join(raiz, 'taller');
process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '1234567890:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
for (const d of ['datos/adjuntos', 'almas/alya']) fs.mkdirSync(path.join(raiz, d), { recursive: true });

const { check, group, report } = require('./lib/assert');
const RAIZ = path.join(__dirname, '..');
const importar = (rel) => import(pathToFileURL(path.join(RAIZ, rel)).href);
const A = require('../mcp-server/lib/ajustes-imagenes.js');
const C = require('../mcp-server/imagenes/casos.js');
const R = require('../mcp-server/imagenes/refinador.js');
const K = require('../mcp-server/imagenes/clasificador.js');
const V = require('../mcp-server/imagenes/vision.js');
const sondaVision = require('../mcp-server/imagenes/sonda-vision.js');

const PNG = sondaVision.pngSolido(8, [200, 10, 10]);
const hasta = async (cond, ms = 3000) => { const fin = Date.now() + ms; while (Date.now() < fin) { if (cond()) return true; await new Promise((r) => setTimeout(r, 5)); } return cond(); };
const QWEN = 'qwen-image-edit-2511.safetensors';
const config = (extra = {}, comfy = {}) => { const d = A.defectos(); return { ...d, orden: ['comfyui'], alma_la_ve: false, ...extra, comfyui: { ...d.comfyui, modelo_edicion: QWEN, ...comfy } }; };
const auto = { manual: () => false };
const WAI = 'WAI-Nsfw-Illustrious-17.safetensors';
const PONY = 'ponyDiffusionV6XL.safetensors';
const CANDIDATOS = [{ archivo: WAI, para: 'anime' }, { archivo: PONY, para: 'pony' }];
const json = (o) => JSON.stringify(o);
/** FEAT-234 D1 — La línea entera, con las alternativas. */
const LINEA_D1 = 'Si hay foto de partida y el asistente parte de ella, nueva no corresponde: elegí entre edicion, retoque y variacion.';
/** Una visión falsa que responde `texto` y anota cada llamada. */
const visionQue = (r) => ({ vistas: [], async llamar(o) { this.vistas.push(o); return typeof r === 'function' ? r(o) : r; } });

async function main() {
  // ------------------------------------------------------------------ D1: el módulo
  await group('D1 — clasificar: la salida', async () => {
    const usos = [];
    const v = visionQue({ ok: true, texto: '```json\n{"caso": "edicion", "cambio": "", "motivo": "conserva el personaje y cambia la hora"}\n```', uso: { prompt_tokens: 500 }, modelo: 'deepseek-v4.1-flash' });
    const r = await K.clasificar({ mensaje: 'otra igual pero de noche', pedido: 'la misma de noche', foto: { ruta: 'x.png', descripcion: { ok: true, texto: 'una chica en un pasillo' } }, base: 'fija', vision: v, registrarUso: (u) => usos.push(u), clave: 'alya' });
    check('válida: caso, cambio vacío y motivo', r && r.caso === 'edicion' && r.cambio === '' && r.motivo === 'conserva el personaje y cambia la hora', json(r));
    check('llama en modo clasificar con su consigna, solo texto', v.vistas.length === 1 && v.vistas[0].modo === 'clasificar' && v.vistas[0].sistema === K.CONSIGNA && !v.vistas[0].partes.imagen);
    check('el texto: mensaje, pedido y la foto con su descripción', /Mensaje del usuario: otra igual pero de noche/.test(v.vistas[0].partes.texto) && /el asistente parte de ella\): una chica en un pasillo/.test(v.vistas[0].partes.texto));
    check('registra el uso como clasificador_imagen', usos.length === 1 && usos[0].tool === 'clasificador_imagen' && usos[0].rol === 'alma:alya' && usos[0].motor === 'opencode-go');
    const var1 = await K.clasificar({ pedido: 'x', foto: {}, vision: visionQue({ ok: true, texto: json({ caso: 'variacion', cambio: 'fuerte', motivo: 'otro estilo' }) }) });
    check('una variación con su cambio', var1 && var1.caso === 'variacion' && var1.cambio === 'fuerte');
    const logs = [];
    const log = (m) => logs.push(m);
    check('caso inválido → null', (await K.clasificar({ pedido: 'x', vision: visionQue({ ok: true, texto: json({ caso: 'collage', cambio: '' }) }), log })) === null);
    const malCambio = await K.clasificar({ pedido: 'x', vision: visionQue({ ok: true, texto: json({ caso: 'variacion', cambio: 'enorme', motivo: 'm' }) }) });
    check('cambio inválido → vacío', malCambio && malCambio.cambio === '');
    check('sin JSON → null, con su motivo', (await K.clasificar({ pedido: 'x', vision: visionQue({ ok: true, texto: 'es una edición' }), log })) === null && logs.some((m) => /no es el JSON/.test(m)));
    check('error de Go → null, con su motivo', (await K.clasificar({ pedido: 'x', vision: visionQue({ ok: false, motivo: 'OpenCode Go rechazó el pedido (429)' }), log })) === null && logs.some((m) => /429/.test(m)));
    check('una visión que lanza → null (nunca lanza)', (await K.clasificar({ pedido: 'x', vision: { llamar: async () => { throw new Error('boom'); } }, log })) === null);
    const cancel = await K.clasificar({ pedido: 'x', vision: visionQue({ ok: false, cancelado: true }) });
    check('cancelado → { cancelado: true }', cancel && cancel.cancelado === true);
    const largo = await K.clasificar({ pedido: 'x', vision: visionQue({ ok: true, texto: json({ caso: 'nueva', motivo: 'a'.repeat(400) }) }) });
    check(`motivo cortado a ${K.MAX_MOTIVO}`, largo && largo.motivo.length === K.MAX_MOTIVO);
  });

  await group('D1 — la entrada (F8: un reintentar sin mensaje ni descripción)', async () => {
    const v = visionQue({ ok: true, texto: json({ caso: 'variacion', cambio: 'leve', motivo: 'm' }) });
    const r = await K.clasificar({ mensaje: '', pedido: 'la misma', foto: { ruta: 'x.png', descripcion: null }, base: 'fija', vision: v });
    const t = v.vistas[0].partes.texto;
    check('clasifica igual', r && r.caso === 'variacion');
    check('mensaje vacío y foto sin descripción', t.includes('Mensaje del usuario: (vacío)') && t.includes('(el asistente parte de ella): (sin descripción)'), t);
    check('una foto que vino con el mensaje', K.entrada({ pedido: 'x', foto: {}, base: 'opcional' }).includes('vino con el mensaje; puede no ser sobre ella'));
    check('sin foto', K.entrada({ pedido: 'x' }).endsWith('Sin foto.'));
    check('el pedido se corta como en el refinador', K.entrada({ pedido: 'palabra '.repeat(400) }).split('\n')[1].length <= 'Pedido del asistente: '.length + R.MAX_PEDIDO);
  });

  await group('D10 — la consigna del clasificador', async () => {
    const s = K.CONSIGNA;
    check('el retoque con el límite de silueta', s.includes('El cambio respeta la forma y el contorno de esa parte') && s.includes('el pelo suelto pasa a una coleta') && s.includes('las alas, toda la ropa'));
    check('el verbo no decide', s.includes('El verbo no decide: decide qué cambia. «cambiale los ojos a dorado» es retoque; «cambiale el fondo» es edicion.'));
    const edicion = s.split('\n').find((l) => l.startsWith('- edicion:'));
    check('«cambiale» sale de las órdenes de la edición', edicion && !edicion.includes('cambiale') && edicion.includes('«ponele», «sacale», «hacela»'));
    check('el rechazo no es «otra vez»', s.includes('salvo que el usuario rechace la imagen («no me convence», «no me gusta», «probá de nuevo»): ahí es variacion medio'));
    check('las otras correcciones de S0 siguen', s.includes('Sacar algo de la foto es edicion') && s.includes('poner al asistente u otro personaje en una escena distinta es nueva'));
    check('termina con la línea del JSON', s.split('\n').pop().startsWith('Respondé SOLO un objeto JSON'));
  });

  await group('D10 — la zona y el prompt del retoque (QUE_ES)', async () => {
    const q = R.QUE_ES.retoque;
    check('la zona nombra solo la cosa', q.includes('only the thing itself, never what it rests on or what is next to it: "teacup", never "the teacup on the saucer"'));
    check('el prompt no describe lo que se conserva', q.includes('never what stays as it is, least of all with its color'));
    check('el ejemplo de la taza sigue', q.includes('A cup on a saucer is only the cup'));
  });

  // ------------------------------------------------------------------ D2: la visión
  await group('D2 — vision.llamar en modo clasificar', async () => {
    check('tope de 200 tokens, salida cruda', V.TOPES.clasificar && V.TOPES.clasificar.tokens === 200 && V.TOPES.clasificar.salida === null);
    const sin = await V.llamar({ partes: { texto: 'x' }, modo: 'clasificar', ejecutar: async () => { throw new Error('no debería llamar'); } });
    check('sin consigna no llama', sin.ok === false && /consigna/.test(sin.motivo));
    const specs = [];
    const crudo = '  {"caso": "edicion"}\n<!-- nota -->  ';
    const r = await V.llamar({ partes: { texto: 'x' }, modo: 'clasificar', sistema: 'S', ejecutar: async (spec) => { specs.push(spec); return { success: true, respuesta: { choices: [{ message: { content: crudo } }], usage: { prompt_tokens: 1 }, model: 'm' } }; } });
    check('devuelve el texto crudo (sin limpiarSalida)', r.ok && r.texto === crudo.trim() && r.orden === undefined, json(r));
    check('el cuerpo con la consigna y 200 tokens', specs.length === 1 && specs[0].cuerpo.max_tokens === 200 && specs[0].cuerpo.messages[0].content === 'S');
  });

  // ------------------------------------------------------------------ D5: el caso que corre
  await group('D5 y D10 — bajarPorDisponibilidad', async () => {
    const todo = C.disponiblesDe(config(), { ...auto, desdeFoto: true });
    const sinEdicion = C.disponiblesDe(config({}, { modelo_edicion: null }), { ...auto, desdeFoto: true });
    const sinRetoque = C.disponiblesDe(config({}, { retoque: 'no' }), { ...auto, desdeFoto: true });
    const ni = C.disponiblesDe(config({}, { retoque: 'no', modelo_edicion: null }), { ...auto, desdeFoto: true });
    check('lo disponible queda', ['nueva', 'variacion', 'retoque', 'edicion'].every((k) => C.bajarPorDisponibilidad(k, todo) === k));
    check('no mira campos (un retoque sin zona queda retoque)', C.bajarPorDisponibilidad('retoque', todo) === 'retoque' && C.bajarCaso('retoque', todo, {}) !== 'retoque');
    check('una edición sin edición va a variación, nunca a retoque', sinEdicion.retoque.proveedores.length > 0 && C.bajarPorDisponibilidad('edicion', sinEdicion) === 'variacion');
    check('un retoque sin retoque sube a edición', C.bajarPorDisponibilidad('retoque', sinRetoque) === 'edicion');
    check('sin retoque ni edición, variación', C.bajarPorDisponibilidad('retoque', ni) === 'variacion');
    check('con base fija, nueva sube a variación', C.bajarPorDisponibilidad('nueva', todo, { base: true }) === 'variacion');
    const soloNueva = C.disponiblesDe(config(), { ...auto, desdeFoto: false });
    check('con base fija nunca da nueva', C.bajarPorDisponibilidad('variacion', soloNueva, { base: true }) === null && C.bajarPorDisponibilidad('variacion', soloNueva) === 'nueva');
    check('un caso desconocido → null', C.bajarPorDisponibilidad('collage', todo) === null);
  });

  await group('D5 — casoQueCorre: el fijo y los candidatos', async () => {
    const cfg = config({}, { candidatos: CANDIDATOS, retoque: 'no' });
    const disp = C.disponiblesDe(cfg, { ...auto, desdeFoto: true });
    const cands = C.candidatosDe(cfg, { ...auto, desdeFoto: true });
    check('el fijo sin retoque: la edición', C.casoQueCorre('retoque', disp, null) === 'edicion');
    // Un candidato que retoca le gana a la edición del fijo: es el pedido, no algo más arriba en BAJADA.
    const conRetoque = [{ ...cands[0], disponibles: C.disponiblesDe(config(), { ...auto, desdeFoto: true, modelo: WAI }) }];
    check('un candidato que puede el retoque gana', C.casoQueCorre('retoque', disp, conRetoque) === 'retoque');
    check('con base fija, nueva corre como variación', C.casoQueCorre('nueva', disp, cands, { base: true }) === 'variacion');
    check('sin nada → null', C.casoQueCorre('nueva', C.disponiblesDe(config({ orden: [] }), auto), null) === null);
  });

  // ------------------------------------------------------------------ D4 y D7: la consigna con el caso dado
  await group('D4 — la consigna con caso', async () => {
    const disp = C.disponiblesDe(config(), { ...auto, desdeFoto: true });
    const completa = R.consigna(disp, { base: 'fija', fuerzaAutomatica: true, conFoto: true });
    const ed = R.consigna(disp, { base: 'fija', fuerzaAutomatica: true, conFoto: true, caso: 'edicion' });
    const casosEn = (s) => s.split('\n').filter((l) => /^- (nueva|variacion|retoque|edicion):/.test(l)).map((l) => l.slice(2, l.indexOf(':')));
    check('solo ese caso, y más corta', json(casosEn(ed)) === '["edicion"]' && ed.length < completa.length && json(casosEn(completa)) === json(['nueva', 'variacion', 'retoque', 'edicion']));
    check('el JSON con el caso fijo', ed.includes('Answer ONLY with one JSON object: {"caso": "edicion", "loras": []') && !ed.includes('"nueva|variacion|retoque|edicion"'));
    check('la primera oración cambia y «Fill "prompt" always» queda', ed.includes('The case is already decided: "edicion". Do not change it. Fill "prompt" always, also for "edicion".') && !ed.includes('Choose "caso" by what was asked'));
    check('sin las líneas de la foto', !ed.includes('never choose "nueva"') && !R.consigna(disp, { base: 'opcional', conFoto: true, caso: 'edicion' }).includes('choose "nueva" unless'));
    const SOBRE = 'Add "cambio" to the JSON only for "variacion"';
    check('SOBRE_CAMBIO: en una variación sin cambio del clasificador', R.consigna(disp, { fuerzaAutomatica: true, caso: 'variacion' }).includes(SOBRE));
    check('SOBRE_CAMBIO: no con el cambio del clasificador, ni en otro caso', !R.consigna(disp, { fuerzaAutomatica: true, caso: 'variacion', conCambio: true }).includes(SOBRE) && !ed.includes(SOBRE) && !R.consigna(disp, { fuerzaAutomatica: false, caso: 'variacion' }).includes(SOBRE));
    check('el retoque lleva su QUE_ES nuevo', R.consigna(disp, { caso: 'retoque' }).includes(R.QUE_ES.retoque));
    // Con candidatos: solo los que pueden el caso; ninguno → sin «Models:».
    const cfg = config({}, { candidatos: CANDIDATOS });
    const dc = C.disponiblesDe(cfg, { ...auto, desdeFoto: true });
    const cands = C.candidatosDe(cfg, { ...auto, desdeFoto: true });
    const vari = R.consigna(dc, { candidatos: cands, conFoto: true, caso: 'variacion' });
    check('con candidatos: Models y el caso fijo', vari.includes('\nModels:\n') && vari.includes('{"caso": "variacion", "modelo": "<model key>", ') && json(casosEn(vari)) === '["variacion"]');
    const soloUno = R.consigna(dc, { candidatos: [{ ...cands[0], puede: ['nueva'] }, cands[1]], conFoto: true, caso: 'variacion' });
    check('candidatos filtrados por el caso', soloUno.includes(`"${cands[1].clave}"`) && !soloUno.includes(`- "${cands[0].clave}"`));
    const edc = R.consigna(dc, { candidatos: cands, conFoto: true, caso: 'edicion' });
    check('ninguno puede la edición: sin Models', !edc.includes('Models:') && !edc.includes('"modelo"') && edc.includes('{"caso": "edicion", '));
  });

  await group('D4 — refinar con el caso: flujos y candidatos', async () => {
    const disp = C.disponiblesDe(config(), { ...auto, desdeFoto: true });
    const flujos = [{ clave: 'w1', ref: 'propia:x', nombre: 'Foto realista', para: 'fotos', compatibles: [C.FIJO], conLoras: true }];
    const v = visionQue({ ok: true, texto: json({ caso: 'nueva', instruccion: 'make it night, keep the girl', prompt: 'night' }) });
    const r = await R.refinar({ pedido: 'de noche', mensaje: 'igual pero de noche', foto: { descripcion: { ok: true, texto: 'una chica' } }, disponibles: disp, flujos, base: 'fija', fuerzaAutomatica: true, vision: v, caso: 'edicion', casoPedido: 'edicion' });
    const s = v.vistas[0].sistema;
    check('un caso que no es nueva: ni Workflows ni "flujo"', !s.includes('Workflows:') && !s.includes('"flujo"'));
    check('el caso es el fijo aunque el refinador escriba otro', r.caso === 'edicion' && r.casoPedido === 'edicion' && r.instruccion.startsWith('make it night'), json(r));
    const v2 = visionQue({ ok: true, texto: json({ caso: 'nueva', prompt: 'a castle' }) });
    await R.refinar({ pedido: 'x', disponibles: C.disponiblesDe(config(), auto), flujos, vision: v2, caso: 'nueva', casoPedido: 'nueva' });
    check('con caso nueva, los flujos quedan', v2.vistas[0].sistema.includes('Workflows:') && v2.vistas[0].sistema.includes('"flujo"'));
  });

  await group('D7 — sin caso, la consigna de siempre', async () => {
    const cfg = config({}, { candidatos: CANDIDATOS });
    for (const desdeFoto of [false, true]) {
      const d = C.disponiblesDe(cfg, { ...auto, desdeFoto });
      const cands = C.candidatosDe(cfg, { ...auto, desdeFoto });
      for (const o of [{}, { base: 'fija', fuerzaAutomatica: true }, { base: 'opcional' }, { candidatos: cands, conFoto: desdeFoto }]) {
        check(`igual sin caso, con caso null y con uno inválido (${desdeFoto ? 'foto' : 'sin foto'} ${json(Object.keys(o))})`, R.consigna(d, o) === R.consigna(d, { ...o, caso: null }) && R.consigna(d, o) === R.consigna(d, { ...o, caso: 'collage' }));
      }
    }
    const v = visionQue({ ok: true, texto: json({ caso: 'variacion', prompt: 'x', cambio: 'leve' }) });
    const d = C.disponiblesDe(config(), { ...auto, desdeFoto: true });
    await R.refinar({ pedido: 'x', foto: {}, disponibles: d, base: 'fija', fuerzaAutomatica: true, vision: v });
    check('refinar sin caso manda la consigna completa', v.vistas[0].sistema === R.consigna(d, { base: 'fija', fuerzaAutomatica: true, conFoto: true }));
  });

  // ------------------------------------------------------------------ D4: sanear con el caso dado
  await group('D4 — sanear con casoPedido', async () => {
    const sinEdicion = C.disponiblesDe(config({}, { modelo_edicion: null }), { ...auto, desdeFoto: true });
    const corre = C.casoQueCorre('edicion', sinEdicion);
    const r = R.sanear({ caso: 'variacion', prompt: 'night scene', cambio: 'medio' }, { disponibles: sinEdicion, desdeFoto: true, base: 'fija', fuerzaAutomatica: true, caso: corre, casoPedido: 'edicion' });
    check('un clasificado edicion sin edición: sale variación y casoPedido edicion', corre === 'variacion' && r && r.caso === 'variacion' && r.casoPedido === 'edicion', json(r));
    const todo = C.disponiblesDe(config(), { ...auto, desdeFoto: true });
    const ret = R.sanear({ caso: 'retoque', prompt: 'red cup' }, { disponibles: todo, desdeFoto: true, base: 'fija', caso: 'retoque', casoPedido: 'retoque' });
    check('un retoque sin zona baja como hoy', ret && ret.caso !== 'retoque' && ret.casoPedido === 'retoque' && ret.caso === C.bajarCaso('retoque', todo, { prompt: 'red cup' }, { base: true }), json(ret && { caso: ret.caso, casoPedido: ret.casoPedido }));
    const sinRetoque = C.disponiblesDe(config({}, { retoque: 'no' }), { ...auto, desdeFoto: true });
    const sube = R.sanear({ caso: 'edicion', instruccion: 'make the cup red', prompt: 'red cup' }, { disponibles: sinRetoque, desdeFoto: true, base: 'fija', caso: C.casoQueCorre('retoque', sinRetoque), casoPedido: 'retoque' });
    check('un retoque sin flujo corre como edición y conserva lo pedido', sube && sube.caso === 'edicion' && sube.casoPedido === 'retoque' && sube.instruccion === 'make the cup red', json(sube));
    const gana = R.sanear({ caso: 'variacion', prompt: 'x', cambio: 'leve' }, { disponibles: todo, desdeFoto: true, base: 'fija', fuerzaAutomatica: true, caso: 'variacion', casoPedido: 'variacion', cambio: 'fuerte' });
    const queda = R.sanear({ caso: 'variacion', prompt: 'x', cambio: 'leve' }, { disponibles: todo, desdeFoto: true, base: 'fija', fuerzaAutomatica: true, caso: 'variacion', casoPedido: 'variacion' });
    check('el cambio del clasificador gana; sin él, el del refinador', gana.cambio === 'fuerte' && queda.cambio === 'leve' && gana.fuerza > queda.fuerza);
    const nuevaFija = R.sanear({ caso: 'nueva', prompt: 'x' }, { disponibles: todo, desdeFoto: true, base: 'fija', caso: 'variacion', casoPedido: 'nueva' });
    check('una nueva clasificada con base fija se informa como variación', nuevaFija.caso === 'variacion' && nuevaFija.casoPedido === 'variacion');
    const hoy = R.sanear({ caso: 'retoque', zona: 'cup', prompt: 'red cup' }, { disponibles: todo, desdeFoto: true, base: 'fija' });
    check('sin caso dado, como hoy', hoy.caso === 'retoque' && hoy.casoPedido === 'retoque');
    // Auditoría, F2: un caso fijo que solo puede un candidato no baja sobre el fijo si el refinador no eligió modelo.
    const soloCand = [{ clave: 'c1', archivo: 'c1.safetensors', para: 'x', puede: ['nueva', 'variacion', 'retoque'], disponibles: todo }];
    const sinRet = C.disponiblesDe(config({}, { retoque: 'no' }), { ...auto, desdeFoto: true });
    const porCand = R.sanear({ caso: 'retoque', zona: 'cup', prompt: 'red cup' }, { disponibles: sinRet, candidatos: soloCand, desdeFoto: true, base: 'fija', caso: C.casoQueCorre('retoque', sinRet, soloCand, { base: true }), casoPedido: 'retoque' });
    check('un retoque que solo puede un candidato va con ese candidato', porCand && porCand.caso === 'retoque' && porCand.modelo === 'c1.safetensors', json(porCand && { caso: porCand.caso, modelo: porCand.modelo }));
  });

  // ------------------------------------------------------------------ D3 y D6: la cola
  const tareas = await importar('telegram-bridge/tareas.js');
  const { crearColaImagenes } = await importar('telegram-bridge/imagenes-cola.js');
  const ajustesV2 = await importar('telegram-bridge/web/v2/ajustes.js');
  const clave = 'alya';
  const registro = { tarea: (id) => tareas.obtener(id), actualizar: (id, c) => tareas.actualizar(id, c) };
  const nuevaTarea = () => { const t = tareas.crear({ carril: 'alma', origen: 'telegram', sujeto: { tipo: 'alma', clave }, pedido: 'hola' }); tareas.actualizar(t.id, { estado: 'ok' }); return t.id; };
  const entrada = (id, n = 1) => (tareas.obtener(id).imagenes || []).find((e) => e.n === n);
  const prov = (id) => ({ id, vistos: [], async generar(op) { this.vistos.push(op); const ruta = `${op.destino}.png`; fs.writeFileSync(ruta, PNG); return { ok: true, ruta, tipo: 'image/png', ancho: op.ancho, alto: op.alto, semilla: 5, proveedor: id, modelo: op.modelo || null }; } });
  const adjuntos = path.join(raiz, 'datos', 'adjuntos');
  const foto = path.join(adjuntos, 'foto.png');
  fs.writeFileSync(foto, PNG);
  /** Un refinador falso que anota lo que recibe y devuelve una edición (o lo que pida el caso fijo). */
  const refinador = () => ({ vistos: [], async refinar(o) { this.vistos.push(o); const caso = o.caso || 'variacion'; return { ...R.sanear({ caso, prompt: 'x', instruccion: caso === 'edicion' ? 'make it night' : '' }, { disponibles: o.disponibles, desdeFoto: o.desdeFoto, base: o.base, caso: o.caso, casoPedido: o.casoPedido, cambio: o.cambio }), refinado: true }; }, sinRefinar: R.sinRefinar });
  const clasificadorQue = (salida) => ({ vistos: [], async clasificar(o) { this.vistos.push(o); return typeof salida === 'function' ? salida(o) : salida; } });
  const corrida = async ({ cfg = config(), k = clasificadorQue({ caso: 'edicion', cambio: '', motivo: 'conserva la cara' }), job = {}, taller = { flujosElegibles: () => [], preparar() {}, fallo() {} } } = {}) => {
    const logs = [];
    const ref = refinador();
    const id = nuevaTarea();
    const cola = crearColaImagenes({ registro, proveedor: (p) => (p === 'comfyui' ? prov('comfyui') : null), leerConfig: () => cfg, refinador: ref, clasificador: k, vision: { llamar: async () => ({ ok: false }) }, manual: () => false, catalogoDe: async () => null, catalogoEnCache: () => null, log: (m) => logs.push(m), env: process.env, dirAdjuntos: () => adjuntos, taller });
    cola.encolar({ tareaId: id, clave, pedido: 'la misma de noche', mensaje: 'otra igual pero de noche', desdeFoto: true, baseFija: true, foto: { ruta: foto, segura: true }, ...job });
    await hasta(() => entrada(id) && entrada(id).estado !== 'generando');
    return { logs, k, ref, e: entrada(id) };
  };

  await group('D3 — cuándo corre el clasificador', async () => {
    const con = await corrida();
    check('con foto: corre antes del refinador y le pasa el caso', con.k.vistos.length === 1 && con.ref.vistos.length === 1 && con.ref.vistos[0].caso === 'edicion' && con.ref.vistos[0].casoPedido === 'edicion');
    check('le pasa la foto, el mensaje y la base', con.k.vistos[0].foto && con.k.vistos[0].mensaje === 'otra igual pero de noche' && con.k.vistos[0].base === 'fija');
    check('el log: el clasificador eligió', con.logs.some((m) => /el clasificador eligió edicion \(conserva la cara\)$/.test(m)), con.logs.join(' | '));
    check('la imagen sale como edición', con.e && con.e.estado === 'lista' && con.e.caso === 'edicion', json(con.e && { estado: con.e.estado, caso: con.e.caso, codigo: con.e.codigo }));
    const sinFoto = await corrida({ job: { desdeFoto: false, baseFija: false, foto: null } });
    check('sin foto: no corre', sinFoto.k.vistos.length === 0 && sinFoto.ref.vistos.length === 1 && sinFoto.ref.vistos[0].caso === undefined);
    const variar = await corrida({ job: { origenImagen: 'variante', mensaje: '' } });
    check('«Variar esta»: no corre', variar.k.vistos.length === 0 && variar.ref.vistos.length === 1);
    const apagado = await corrida({ cfg: config({ clasificar_caso: false }) });
    check('con clasificar_caso apagado: no corre', apagado.k.vistos.length === 0 && apagado.ref.vistos[0].caso === undefined && !apagado.logs.some((m) => /clasificador/.test(m)));
    const sinRef = await corrida({ cfg: config({ refinar: false }) });
    check('con el refinador apagado: no corre', sinRef.k.vistos.length === 0 && sinRef.ref.vistos.length === 0);
    const variacion = await corrida({ k: clasificadorQue({ caso: 'variacion', cambio: 'fuerte', motivo: 'otro estilo' }) });
    check('una variación lleva su cambio al refinador', variacion.ref.vistos[0].caso === 'variacion' && variacion.ref.vistos[0].cambio === 'fuerte' && variacion.logs.some((m) => /eligió variacion\/fuerte/.test(m)));
    const sube = await corrida({ cfg: config({}, { retoque: 'no' }), k: clasificadorQue({ caso: 'retoque', cambio: '', motivo: 'el color de la taza' }) });
    check('un retoque sin flujo corre como edición, y el log lo dice', sube.ref.vistos[0].caso === 'edicion' && sube.ref.vistos[0].casoPedido === 'retoque' && sube.logs.some((m) => /eligió retoque \(el color de la taza\); corre edicion, que sí está disponible$/.test(m)), sube.logs.join(' | '));
    const sinMotivo = await corrida({ k: clasificadorQue({ caso: 'edicion', cambio: '', motivo: '' }) });
    check('sin motivo, el paréntesis igual', sinMotivo.logs.some((m) => /el clasificador eligió edicion \(sin motivo\)$/.test(m)));
  });

  await group('D3 — el clasificador real en la cola (auditoría, F4)', async () => {
    const vistas = [];
    const vision = { async llamar(o) { vistas.push(o.modo); return o.modo === 'clasificar' ? { ok: true, texto: json({ caso: 'edicion', cambio: '', motivo: 'conserva la cara' }) } : { ok: false }; } };
    const logs = [];
    const ref = refinador();
    const id = nuevaTarea();
    const cola = crearColaImagenes({ registro, proveedor: (p) => (p === 'comfyui' ? prov('comfyui') : null), leerConfig: () => config(), refinador: ref, vision, manual: () => false, catalogoDe: async () => null, catalogoEnCache: () => null, log: (m) => logs.push(m), env: process.env, dirAdjuntos: () => adjuntos, taller: { flujosElegibles: () => [], preparar() {}, fallo() {} } });
    cola.encolar({ tareaId: id, clave, pedido: 'la misma de noche', mensaje: 'otra igual pero de noche', desdeFoto: true, baseFija: true, foto: { ruta: foto, segura: true } });
    await hasta(() => entrada(id) && entrada(id).estado !== 'generando');
    check('el módulo real llama a la visión en modo clasificar y el refinador recibe el caso', vistas.includes('clasificar') && ref.vistos.length === 1 && ref.vistos[0].caso === 'edicion' && logs.some((m) => /el clasificador eligió edicion \(conserva la cara\)/.test(m)), `${vistas.join()} | ${logs.join(' | ')}`);
  });

  await group('D6 — si el clasificador falla, elige el refinador', async () => {
    const nulo = await corrida({ k: clasificadorQue((o) => { o.log('OpenCode Go rechazó el pedido (500)'); return null; }) });
    check('null: el refinador sin caso, con la consigna completa', nulo.ref.vistos.length === 1 && nulo.ref.vistos[0].caso === undefined);
    check('el log: sin clasificador, con el motivo', nulo.logs.some((m) => /sin clasificador \(OpenCode Go rechazó el pedido \(500\)\); elige el refinador/.test(m)), nulo.logs.join(' | '));
    const nada = await corrida({ cfg: config({ orden: ['antigravity'] }), k: clasificadorQue({ caso: 'edicion', cambio: '', motivo: 'm' }) });
    check('ningún caso disponible: elige el refinador, y el log no dice que falló', nada.k.vistos.length === 1 && nada.ref.vistos.length === 1 && nada.ref.vistos[0].caso === undefined && nada.logs.some((m) => /eligió edicion \(m\), pero ningún caso está disponible; elige el refinador/.test(m)) && !nada.logs.some((m) => /sin clasificador/.test(m)), nada.logs.join(' | '));
    const cancel = await corrida({ k: clasificadorQue({ cancelado: true }) });
    check('cancelado: no refina', cancel.ref.vistos.length === 0 && cancel.e.estado !== 'lista');
  });

  // ------------------------------------------------------------------ FEAT-234 S1: nueva con base fija (la #129)
  await group('FEAT-234 D1 — la consigna: con foto de partida, nueva no corresponde', async () => {
    const lineas = K.CONSIGNA.split('\n');
    const i = lineas.indexOf(LINEA_D1);
    check('la línea está, justo antes de la del JSON', i >= 0 && i === lineas.length - 2 && lineas[i + 1].startsWith('Respondé SOLO un objeto JSON'));
  });

  await group('FEAT-234 D2 — con base fija, el nueva del clasificador se descarta', async () => {
    const nueva = () => clasificadorQue({ caso: 'nueva', cambio: '', motivo: 'Sin foto de partida, no hay imagen que editar' });
    const fija = await corrida({ k: nueva() });
    check('el refinador recibe el trabajo sin caso (elige él)', fija.k.vistos.length === 1 && fija.ref.vistos.length === 1 && fija.ref.vistos[0].caso === undefined && fija.ref.vistos[0].casoPedido === undefined, json(fija.ref.vistos[0] && { caso: fija.ref.vistos[0].caso, casoPedido: fija.ref.vistos[0].casoPedido }));
    check('el log dice que se descartó, y no que corre una variación', fija.logs.some((m) => /el clasificador eligió nueva con base fija \(Sin foto de partida, no hay imagen que editar\); se descarta y elige el refinador$/.test(m)) && !fija.logs.some((m) => /corre variacion/.test(m)), fija.logs.join(' | '));
    check('la imagen sale igual (no queda en error)', fija.e && fija.e.estado === 'lista', json(fija.e && { estado: fija.e.estado, codigo: fija.e.codigo }));

    const preparados = [];
    const taller = { flujosElegibles: () => [], preparar(p) { preparados.push(p); return { ok: true }; }, fallo() {} };
    const enTaller = await corrida({ k: nueva(), job: { destino: 'taller' }, taller });
    check('con destino taller, lo mismo: sin caso y el log', enTaller.ref.vistos.length === 1 && enTaller.ref.vistos[0].caso === undefined && enTaller.logs.some((m) => /nueva con base fija .*; se descarta y elige el refinador$/.test(m)), enTaller.logs.join(' | '));
    check('y el preparado llega al taller', preparados.length === 1, json(preparados.length));

    const opcional = await corrida({ k: nueva(), job: { baseFija: false, fotoOpcional: true } });
    check('con fotoOpcional, nueva pasa como siempre', opcional.k.vistos[0].base === 'opcional' && opcional.ref.vistos.length === 1 && opcional.ref.vistos[0].caso === 'nueva' && opcional.ref.vistos[0].casoPedido === 'nueva' && !opcional.logs.some((m) => /se descarta/.test(m)), json(opcional.ref.vistos[0] && { caso: opcional.ref.vistos[0].caso, casoPedido: opcional.ref.vistos[0].casoPedido }) + ' | ' + opcional.logs.join(' | '));

    const edicion = await corrida();
    check('con base fija y edicion, igual que antes', edicion.ref.vistos[0].caso === 'edicion' && edicion.ref.vistos[0].casoPedido === 'edicion' && !edicion.logs.some((m) => /se descarta/.test(m)));
  });

  await group('FEAT-234 D2 — con el clasificador real: la entrada de la #129', async () => {
    const vistas = [];
    const vision = { async llamar(o) { vistas.push(o); return o.modo === 'clasificar' ? { ok: true, texto: json({ caso: 'nueva', cambio: '', motivo: 'no hay foto' }) } : { ok: false }; } };
    const logs = [];
    const ref = refinador();
    const id = nuevaTarea();
    const cola = crearColaImagenes({ registro, proveedor: (p) => (p === 'comfyui' ? prov('comfyui') : null), leerConfig: () => config(), refinador: ref, vision, manual: () => false, catalogoDe: async () => null, catalogoEnCache: () => null, log: (m) => logs.push(m), env: process.env, dirAdjuntos: () => adjuntos, taller: { flujosElegibles: () => [], preparar() {}, fallo() {} } });
    cola.encolar({ tareaId: id, clave, pedido: 'las dos manos con cinco dedos, el resto de la escena sin cambios', mensaje: 'procede con tu plan/prompt, genera la imagen', desdeFoto: true, baseFija: true, foto: { ruta: foto, segura: true } });
    await hasta(() => entrada(id) && entrada(id).estado !== 'generando');
    const k = vistas.find((o) => o.modo === 'clasificar');
    check('el clasificador recibe la foto de partida sin descripción y la consigna con D1', k && /Foto de partida \(el asistente parte de ella\): \(sin descripción\)/.test(k.partes.texto) && k.sistema === K.CONSIGNA && k.sistema.split('\n').includes(LINEA_D1), k && k.partes.texto);
    check('y su nueva se descarta: el refinador elige', ref.vistos.length === 1 && ref.vistos[0].caso === undefined && logs.some((m) => /nueva con base fija \(no hay foto\); se descarta y elige el refinador$/.test(m)), logs.join(' | '));
  });

  // ------------------------------------------------------------------ D8: el ajuste
  await group('D8 — el ajuste clasificar_caso', async () => {
    check('por defecto prendido', A.defectos().clasificar_caso === true && A.BOOLEANOS.includes('clasificar_caso'));
    const datos = A.aplicarImagenes({}, { clasificar_caso: false });
    check('se guarda', A.leerSeccion(datos).imagenes.clasificar_caso === false);
    check('valida el tipo', (() => { try { A.aplicarImagenes({}, { clasificar_caso: 'no' }); return false; } catch (err) { return /clasificar_caso/.test(err.message); } })());
    const v = ajustesV2.ajustesV2({ imagenes: A.leerImagenes(datos).imagenes }).imagenes;
    check('la v2 lo muestra', v.clasificar_caso === false && ajustesV2.ajustesV2({ imagenes: A.leerImagenes({}).imagenes }).imagenes.clasificar_caso === true);
    const guardado = [];
    const r = await ajustesV2.guardarAjustesV2({ guardarAjustes: async (p) => { guardado.push(p); return { ok: true, guardado: true }; } }, { imagenes: { versionSeccion: 'x', clasificar_caso: false } }, {});
    check('la v2 lo guarda', r.ok && guardado.length === 1 && guardado[0].imagenes.clasificar_caso === false, json(r));
  });

  try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {}
  report();
}

main().catch((err) => { try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {} console.error(err); process.exit(1); });
