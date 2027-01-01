/**
 * FEAT-234 S4 — El retoque con Qwen dentro del recorte (`comfyui.retoque: "qwen"`): el modelo y la plantilla (D1, D3), la
 * guardia inversa con `crop-stitch` (R1 F2), sin respaldo automático (D2), el prompt como instrucción (D4, R2 F1), la
 * consigna ampliada del clasificador solo con el modo elegido y disponible (D5, D6, R2 F3) y la señal para Desktop (R2 F2).
 *
 * Sin red, sin agy y sin ComfyUI.
 */
require('./lib/home-falso').asegurarHomeFalso();
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat234q-'));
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
const F = require('../mcp-server/imagenes/flujos.js');
const P = require('../mcp-server/imagenes/perfiles.js');
const R = require('../mcp-server/imagenes/refinador.js');
const K = require('../mcp-server/imagenes/clasificador.js');
const sondaVision = require('../mcp-server/imagenes/sonda-vision.js');

const PNG = sondaVision.pngSolido(8, [200, 10, 10]);
const json = (o) => JSON.stringify(o);
const hasta = async (cond, ms = 3000) => { const fin = Date.now() + ms; while (Date.now() < fin) { if (cond()) return true; await new Promise((r) => setTimeout(r, 5)); } return cond(); };
const QWEN = 'qwen-image-2.1-step90000-INT8-ConvRot-comfy.safetensors';
const WAI = 'WAI-Nsfw-Illustrious-17.safetensors';
const KONTEXT = 'flux1-kontext-dev.safetensors';
const config = (extra = {}, comfy = {}) => { const d = A.defectos(); return { ...d, orden: ['comfyui'], alma_la_ve: false, ...extra, comfyui: { ...d.comfyui, modelo: WAI, modelo_edicion: QWEN, ...comfy } }; };
const qwen = (comfy = {}) => config({}, { retoque: 'qwen', ...comfy });
const auto = { manual: () => false };
const leer = (rel) => JSON.parse(fs.readFileSync(path.join(RAIZ, 'telegram-bridge/imagenes/plantillas', rel), 'utf8'));
const visionQue = (r) => ({ vistas: [], async llamar(o) { this.vistas.push(o); return typeof r === 'function' ? r(o) : r; } });

async function main() {
  await group('D1 — el modo, el modelo y la plantilla', async () => {
    check('RETOQUES suma qwen y el defecto sigue en crop-stitch', A.RETOQUES.includes('qwen') && A.defectos().comfyui.retoque === 'crop-stitch');
    check('leerImagenes acepta qwen', A.leerImagenes({ imagenes: { comfyui: { retoque: 'qwen' } } }).imagenes.comfyui.retoque === 'qwen');
    const malo = A.leerImagenes({ imagenes: { comfyui: { retoque: 'qwen2' } } });
    check('un valor desconocido sigue rechazándose', malo.imagenes.comfyui.retoque === 'crop-stitch' && malo.avisos.some((a) => a.includes('imagenes.comfyui.retoque')), json(malo.avisos));
    check('aplicarImagenes guarda qwen', A.aplicarImagenes({}, { comfyui: { retoque: 'qwen' } }).imagenes.comfyui.retoque === 'qwen');
    let tiro = false;
    try { A.aplicarImagenes({}, { comfyui: { retoque: 'otro' } }); } catch { tiro = true; }
    check('aplicarImagenes rechaza un modo desconocido', tiro);

    check('modeloDeCaso: con qwen, el de edición', C.modeloDeCaso(qwen(), 'retoque') === QWEN);
    check('modeloDeCaso: con crop-stitch, el principal (como antes)', C.modeloDeCaso(config(), 'retoque') === WAI);
    check('usaModeloPrincipal: el retoque qwen no usa el principal; crop-stitch sí', !C.usaModeloPrincipal(qwen(), 'retoque') && C.usaModeloPrincipal(config(), 'retoque'));

    const pq = P.perfil(A.defectos(), 'qwen-image');
    const ps = P.perfil(A.defectos(), 'sdxl-illustrious');
    check('el perfil qwen-image tiene el retoque', pq.casos.includes('retoque'));
    const t1 = F.plantillaDe(qwen(), pq, 'retoque');
    const t2 = F.plantillaDe(qwen({ mascara: 'sam2' }), pq, 'retoque');
    check('qwen + Qwen-Image: qwen-image/retoque-florence2 y -sam2', t1.ok && t1.nombre === 'qwen-image/retoque-florence2' && t2.ok && t2.nombre === 'qwen-image/retoque-sam2', json([t1, t2]));
    const t3 = F.plantillaDe(qwen(), ps, 'retoque');
    check('qwen + un modelo de edición que no es Qwen-Image: no', !t3.ok && t3.motivo === 'el modelo de edición no es Qwen-Image', json(t3));
    // R1 F2 — La guardia inversa: con crop-stitch, Qwen no retoca; SDXL sale como en 3.5.3.
    const t4 = F.plantillaDe(config(), pq, 'retoque');
    check('crop-stitch + Qwen-Image: no (la guardia inversa)', !t4.ok && t4.motivo.includes('Qwen dentro del recorte'), json(t4));
    const t5 = F.plantillaDe(config(), ps, 'retoque');
    check('crop-stitch + SDXL: sdxl/retoque-florence2, como antes', t5.ok && t5.nombre === 'sdxl/retoque-florence2', json(t5));
    const t6 = F.plantillaDe(config({}, { retoque: 'fill' }), pq, 'retoque');
    check('fill + Qwen-Image: sigue diciendo que no es un Fill', !t6.ok && t6.motivo === 'el modelo de retoque no es un Fill');
    const conQwenPrincipal = config({}, { modelo: QWEN });
    check('Qwen como principal con crop-stitch: el retoque no está disponible', !C.estadoComfyui(conQwenPrincipal, 'retoque').puede);
  });

  await group('D2 — sin respaldo automático', async () => {
    const sin = C.disponiblesDe(qwen({ modelo_edicion: null }), { ...auto, desdeFoto: true });
    check('qwen sin modelo de edición: ni retoque ni edición', !C.estaDisponible(sin, 'retoque') && !C.estaDisponible(sin, 'edicion'));
    check('…y la bajada termina en variación', C.bajarPorDisponibilidad('retoque', sin, { base: true }) === 'variacion', json(C.bajarPorDisponibilidad('retoque', sin, { base: true })));
    const kontext = C.disponiblesDe(qwen({ modelo_edicion: KONTEXT }), { ...auto, desdeFoto: true });
    check('qwen con un Kontext como modelo de edición: baja a la edición (R1 F10)', !C.estaDisponible(kontext, 'retoque') && C.bajarPorDisponibilidad('retoque', kontext, { base: true }) === 'edicion');
    const con = C.disponiblesDe(qwen(), { ...auto, desdeFoto: true });
    check('qwen con Qwen: el retoque está, con el perfil qwen-image y el modelo de edición', C.estaDisponible(con, 'retoque') && con.retoque.perfil.id === 'qwen-image' && con.retoque.modelo === QWEN, json(con.retoque && { perfil: con.retoque.perfil.id, modelo: con.retoque.modelo, motivo: con.retoque.motivo }));
  });

  await group('D3 — las plantillas', async () => {
    for (const m of ['florence2', 'sam2']) {
      const g = leer(`qwen-image/retoque-${m}.json`);
      const ficha = leer(`qwen-image/retoque-${m}.ficha.json`);
      check(`${m}: el recorte y la resolución de Qwen son iguales (768)`, g['40'].inputs.output_target_width === 768 && g['40'].inputs.output_target_height === 768 && g['6'].inputs.resolution === 768);
      check(`${m}: Qwen recibe el recorte, no la foto entera`, json(g['6'].inputs['images.image_1']) === json(['40', 1]) && g['6'].class_type === 'TextEncodeQwenImage21');
      check(`${m}: el stitch pega lo que sale de Qwen`, json(g['43'].inputs.inpainted_image) === json(['8', 0]) && json(g['9'].inputs.images) === json(['43', 0]));
      // R1 F8 — La salida de la máscara mira la máscara cruda (contra la foto entera), no la del recorte.
      check(`${m}: salidaMascara 21 → 22 → 20 → la máscara cruda ["31", 1]`, ficha.salidaMascara === '21' && json(g['21'].inputs.images) === json(['22', 0]) && json(g['22'].inputs.image) === json(['20', 0]) && json(g['20'].inputs.mask) === json(['31', 1]));
      check(`${m}: los 4 huecos de LoRA, en la ficha y en cadena hasta el KSampler`, ficha.loras.map((l) => l.nodo).join() === '101,102,103,104' && json(g['101'].inputs.model) === json(['15', 0]) && json(g['3'].inputs.model) === json(['104', 0]));
      check(`${m}: denoise 1 y sin DifferentialDiffusion ni InpaintModelConditioning`, g['3'].inputs.denoise === 1 && !Object.values(g).some((n) => ['DifferentialDiffusion', 'InpaintModelConditioning'].includes(n.class_type)));
      const r = F.resolverFlujo(qwen({ mascara: m }), P.perfil(A.defectos(), 'qwen-image'), 'retoque');
      check(`${m}: resolverFlujo ok, 4 huecos, salida 9 y máscara 21, con foto, zona y prompt`, r.ok && r.huecos.length === 4 && r.salida === '9' && r.salidaMascara === '21' && ['foto', 'zona', 'prompt'].every((k) => r.marcadores.includes(k)), json(r.motivo));
      for (const usados of [0, 1, 4]) {
        const p = F.puentear(r.flujo, r.huecos, usados);
        const ids = new Set(Object.keys(p));
        check(`${m}: puentear con ${usados} LoRAs no deja enlaces colgados`, Object.values(p).every((n) => Object.values(n.inputs).every((v) => !Array.isArray(v) || ids.has(String(v[0])))));
      }
    }
    const d = leer('qwen-image/retoque-florence2.disposicion.json');
    const g = leer('qwen-image/retoque-florence2.json');
    check('la disposición tiene todos los nodos, con su tipo', Object.keys(g).every((k) => d.nodos[k] && d.nodos[k].tipo === g[k].class_type));
  });

  await group('D4 — el refinador escribe una instrucción', async () => {
    const dq = C.disponiblesDe(qwen(), { ...auto, desdeFoto: true });
    const fijo = R.consigna(dq, { base: 'fija', conFoto: true, caso: 'retoque' });
    check('retoque qwen fijo: la frase de la instrucción', fijo.includes(R.RETOQUE_QWEN.slice(2)), fijo);
    // M2: Qwen ve solo el recorte; la ubicación va en la zona, no en la instrucción (#131).
    check('…y la ubicación fuera de la instrucción', /sees only a close crop/.test(R.RETOQUE_QWEN) && /where it is goes in "zona"/.test(R.RETOQUE_QWEN));
    check('…y lo que toca la parte (el plato) queda como está', /the saucer under a cup/.test(R.RETOQUE_QWEN) && /says it stays as it is/.test(R.RETOQUE_QWEN));
    check('…y el estilo de la instrucción, no el natural', fijo.includes(R.ESTILOS.instruccion) && !fijo.includes(R.ESTILOS.natural));
    const libre = R.consigna(dq, { base: 'fija', conFoto: true });
    const bloque = libre.slice(libre.indexOf('- retoque:'), libre.indexOf('- edicion:'));
    check('caso libre: el bloque del retoque con la frase y la instrucción', bloque.includes(R.RETOQUE_QWEN.slice(2)) && bloque.includes(R.ESTILOS.instruccion), bloque);
    const dw = C.disponiblesDe(config(), { ...auto, desdeFoto: true });
    const wai = R.consigna(dw, { base: 'fija', conFoto: true, caso: 'retoque' });
    check('crop-stitch: sin la frase y sin la instrucción (como antes)', !wai.includes(R.RETOQUE_QWEN.slice(2)) && !wai.includes(R.ESTILOS.instruccion));
    const sinQwen = C.disponiblesDe(qwen({ modelo_edicion: null }), { ...auto, desdeFoto: true });
    check('qwen no disponible: sin la frase', !R.consigna(sinQwen, { base: 'fija', conFoto: true }).includes(R.RETOQUE_QWEN.slice(2)));
    check('esInstruccion: edición siempre; retoque solo con Qwen-Image', R.esInstruccion('edicion', null) && R.esInstruccion('retoque', dq.retoque) && !R.esInstruccion('retoque', dw.retoque) && !R.esInstruccion('nueva', dq.nueva));

    // R2 F1 — Con candidatos (uno es Qwen) y el caso libre, el retoque no hereda «Same profile as» del Qwen de «Models:».
    const cfg = qwen({ modelo_automatico: true, candidatos: [{ archivo: WAI, para: 'anime' }, { archivo: QWEN, para: 'fotos' }] });
    const dc = C.disponiblesDe(cfg, { ...auto, desdeFoto: true });
    const cands = C.candidatosDe(cfg, { ...auto, desdeFoto: true });
    check('el arnés tiene candidatos, uno de ellos Qwen', Array.isArray(cands) && cands.some((c) => c.archivo === QWEN), json(cands));
    const conC = R.consigna(dc, { base: 'fija', conFoto: true, candidatos: cands });
    const casosC = conC.slice(conC.indexOf('Cases:'));
    const bq = casosC.slice(casosC.indexOf('- retoque:'), casosC.indexOf('- edicion:'));
    check('con candidatos: el retoque con su instrucción, no «Same profile as»', bq.includes(R.ESTILOS.instruccion) && !bq.includes('Same profile as') && bq.includes(R.RETOQUE_QWEN.slice(2)), bq);
  });

  await group('D5 y D6 — el clasificador', async () => {
    check('CONSIGNA_QWEN: el retoque saca, pone encima y cambia del mismo tamaño', K.CONSIGNA_QWEN.includes('cambia, saca o reemplaza una sola parte chica'));
    check('CONSIGNA_QWEN: lo que no es retoque, en su propia línea (M3)', K.CONSIGNA_QWEN.split('\n').some((l) => l.startsWith('Aunque cambie una sola cosa, NO es retoque') && l.includes('una taza que pasa a copa') && l.includes('las dos manos') && l.includes('los dos guantes') && l.includes('expresión')));
    check('CONSIGNA_QWEN: sin «Sacar algo de la foto es edicion» y sin los ojos como ejemplo', !K.CONSIGNA_QWEN.includes('Sacar algo de la foto es edicion') && !K.CONSIGNA_QWEN.includes('los ojos a dorado') && K.CONSIGNA_QWEN.includes('«cambiale la taza a rojo» es retoque'));
    const a = K.CONSIGNA.split('\n');
    const b = K.CONSIGNA_QWEN.split('\n');
    check('CONSIGNA_QWEN: cambian solo las líneas de edicion, retoque, el verbo y la de sacar', a.length === b.length && a.filter((l) => !b.includes(l)).length === 4 && b.filter((l) => !a.includes(l)).length === 4, json({ fuera: a.filter((l) => !b.includes(l)).map((l) => l.slice(0, 30)), nuevas: b.filter((l) => !a.includes(l)).map((l) => l.slice(0, 30)) }));
    check('CONSIGNA (la de siempre): no cambió', K.CONSIGNA.includes('- retoque: cambia solo el color o el material de una sola parte chica') && K.CONSIGNA.includes('Sacar algo de la foto es edicion, aunque se vea.'));
    // R1-F3 (impl): la copia congelada. Los hashes salen de main 3.5.3 (49050e6): con otro modo, nada cambia letra por letra.
    // Si una FEAT cambia a propósito la consigna o el refinador, se actualizan acá.
    const sha = (t) => require('node:crypto').createHash('sha256').update(t).digest('hex');
    // FEAT-236 — Cambian a propósito: la línea del estilo en el clasificador (D6) y la de no agregar personas en el refinador
    // (D5). Sin esas líneas, las tres vuelven a los hashes de 3.5.3: no cambió nada más.
    const sinLinea = (t, inicio) => t.split('\n').filter((l) => !l.startsWith(inicio)).join('\n');
    // BE-190 — Y la del pedido que trae un cambio: sin ella, la de 3.7.0 (c9f40108…); sin las dos, la de 3.5.3.
    check('CONSIGNA: la de 3.5.3 más la línea del estilo (FEAT-236 D6) y la del pedido con un cambio (BE-190)', sha(K.CONSIGNA) === 'b821152bfb68203021ec8d89dea4313d2d6346972c82816f16cf628eda519dbc' && sha(sinLinea(K.CONSIGNA, 'Si el pedido del asistente trae un cambio')) === 'c9f40108252cfc6eb2942cb8da1cfd8294a28c9823f4cadb1365f53f97098ce4' && sha(sinLinea(sinLinea(K.CONSIGNA, 'Si el pedido del asistente trae un cambio'), 'Si cambia el estilo de dibujo')) === '689e7882da78538f99d4cc4786c5cbd500edd3aa73365ce7b9dc2a1e3aab9e12', sha(K.CONSIGNA));
    const dw = C.disponiblesDe(config(), { ...auto, desdeFoto: true });
    const fijo = R.consigna(dw, { base: 'fija', conFoto: true, caso: 'retoque' });
    const libre = R.consigna(dw, { base: 'fija', conFoto: true });
    // FEAT-284 (D9) — De las reglas de Qwen salió a propósito el renglón del negativo: con él de vuelta, es la de antes.
    const conNegativo = libre.split('\n').flatMap((l) => (l.includes('Call the photo "the image".') ? [l, `${l.match(/^\s*/)[0]}A negative prompt is optional: use it only for something specific to avoid, as a short comma-separated list.`] : [l])).join('\n');
    check('refinador con crop-stitch: la consigna del retoque fijo, la de 3.5.3 más la de las personas (FEAT-236 D5)', sha(fijo) === '70e80f996163c28723b90795e006147588525789c3e0ccd0e1f047af862a2703' && sha(sinLinea(fijo, 'Count only the people')) === '49eb136063098edb857c6508c3ae03a36eaa04f570d9d02862dd5ed0b42324db', sha(fijo));
    check('refinador con crop-stitch: la consigna del caso libre, la de 3.5.3 más la de las personas (FEAT-236 D5) y menos la del negativo (FEAT-284 D9)', sha(libre) === 'b058b0bd4f85d5b3387617f538d18a9f27d11431c0dbf04169bd9e521ee8e67a' && sha(conNegativo) === 'f7ff30822b6069ddf90ea0fc2cc2d099a7f82c9c7b4eeced6a4c95e8b6f4ff66' && sha(sinLinea(conNegativo, 'Count only the people')) === 'f136c9fc5313c6c6140e70f9f517d6a3584eff77149849fda57c229148f6ce2b', sha(libre));
    const ok = { ok: true, texto: '{"caso": "retoque", "cambio": "", "motivo": "x"}' };
    const v1 = visionQue(ok);
    await K.clasificar({ mensaje: 'sacale la flor', pedido: 'x', foto: { ruta: 'f' }, base: 'fija', vision: v1 });
    const v2 = visionQue(ok);
    await K.clasificar({ mensaje: 'sacale la flor', pedido: 'x', foto: { ruta: 'f' }, base: 'fija', retoque: 'qwen', vision: v2 });
    check('clasificar: sin retoque, CONSIGNA; con qwen, CONSIGNA_QWEN', v1.vistas[0].sistema === K.CONSIGNA && v2.vistas[0].sistema === K.CONSIGNA_QWEN);
  });

  await group('La cola: lo que recibe el clasificador y lo que va a ComfyUI', async () => {
    const tareas = await importar('telegram-bridge/tareas.js');
    const { crearColaImagenes } = await importar('telegram-bridge/imagenes-cola.js');
    const clave = 'alya';
    const registro = { tarea: (id) => tareas.obtener(id), actualizar: (id, c) => tareas.actualizar(id, c) };
    const nuevaTarea = () => { const t = tareas.crear({ carril: 'alma', origen: 'telegram', sujeto: { tipo: 'alma', clave }, pedido: 'hola' }); tareas.actualizar(t.id, { estado: 'ok' }); return t.id; };
    const entrada = (id, n = 1) => (tareas.obtener(id).imagenes || []).find((e) => e.n === n);
    const adjuntos = path.join(raiz, 'datos', 'adjuntos');
    const foto = path.join(adjuntos, 'foto.png');
    fs.writeFileSync(foto, PNG);
    const refinador = { async refinar(o) { return { ...R.sanear({ caso: 'retoque', zona: 'the flower', prompt: 'Remove the flower from her hair.', negativo: 'saucer, table' }, { disponibles: o.disponibles, desdeFoto: o.desdeFoto, base: o.base, caso: o.caso, casoPedido: o.casoPedido }), refinado: true }; }, sinRefinar: R.sinRefinar };
    const corrida = async (cfg) => {
      const vistos = [];
      const recibido = [];
      const prov = (id) => ({ id, async generar(op) { vistos.push(op); const ruta = `${op.destino}.png`; fs.writeFileSync(ruta, PNG); return { ok: true, ruta, tipo: 'image/png', ancho: op.ancho, alto: op.alto, semilla: 5, proveedor: id, modelo: op.modelo || null }; } });
      const clasificador = { async clasificar(o) { recibido.push(o.retoque); return { caso: 'retoque', cambio: '', motivo: 'sacar la flor' }; } };
      const id = nuevaTarea();
      const cola = crearColaImagenes({ registro, proveedor: (p) => (p === 'comfyui' ? prov('comfyui') : null), leerConfig: () => cfg, refinador, clasificador, vision: { llamar: async () => ({ ok: false }) }, manual: () => false, catalogoDe: async () => null, catalogoEnCache: () => null, log: () => {}, env: process.env, dirAdjuntos: () => adjuntos, taller: { flujosElegibles: () => [], preparar() {}, fallo() {} } });
      cola.encolar({ tareaId: id, clave, pedido: 'sacale la flor del pelo', mensaje: 'sacale la flor', desdeFoto: true, baseFija: true, foto: { ruta: foto, segura: true } });
      await hasta(() => entrada(id) && entrada(id).estado !== 'generando');
      return { vistos, recibido, e: entrada(id) };
    };
    const conQwen = await corrida(qwen());
    check('qwen disponible: el clasificador recibe qwen', conQwen.recibido[0] === 'qwen', json(conQwen.recibido));
    check('…y a ComfyUI le llega el retoque con qwen-image y el modelo de edición', conQwen.vistos[0] && conQwen.vistos[0].caso === 'retoque' && conQwen.vistos[0].perfil.id === 'qwen-image' && conQwen.vistos[0].modelo === QWEN, json(conQwen.vistos[0] && { caso: conQwen.vistos[0].caso, perfil: conQwen.vistos[0].perfil.id, modelo: conQwen.vistos[0].modelo }));
    check('…con la instrucción y sin negativo propio', conQwen.vistos[0] && conQwen.vistos[0].prompt.includes('Remove the flower') && conQwen.vistos[0].negativo === '' && conQwen.e && conQwen.e.estado === 'lista', json(conQwen.vistos[0] && conQwen.vistos[0].negativo));
    const sinQwen = await corrida(qwen({ modelo_edicion: null }));
    check('qwen elegido pero no disponible: el clasificador recibe la consigna base (R2 F3)', sinQwen.recibido[0] === 'otro', json(sinQwen.recibido));
    // R1-F3 (impl): una copia propia de qwen-image sin «retoque» (anterior a 3.5.4) apaga el retoque qwen.
    const { id: _i, ...pq } = P.perfil(A.defectos(), 'qwen-image');
    const copia = qwen();
    copia.perfiles_propios = { 'qwen-image': { ...pq, casos: ['nueva', 'edicion'] } };
    check('copia propia sin retoque: el retoque qwen no está disponible', !C.estaDisponible(C.disponiblesDe(copia, { ...auto, desdeFoto: true }), 'retoque'));
    const conCopia = await corrida(copia);
    check('…y el clasificador recibe la consigna base', conCopia.recibido[0] === 'otro', json(conCopia.recibido));
    const wai = await corrida(config());
    check('crop-stitch: el clasificador recibe la base y el retoque va con WAI, como antes', wai.recibido[0] === 'otro' && wai.vistos[0] && wai.vistos[0].modelo === WAI && wai.vistos[0].perfil.id !== 'qwen-image', json(wai.vistos[0] && { perfil: wai.vistos[0].perfil.id, modelo: wai.vistos[0].modelo }));
  });

  await group('R2 F2 — la señal para Desktop y Probar', async () => {
    const { ajustesV2 } = await importar('telegram-bridge/web/v2/ajustes.js');
    const v = ajustesV2({ imagenes: A.leerImagenes({ imagenes: { comfyui: { retoque: 'qwen' } } }).imagenes }).imagenes;
    check('comfyuiV2: retoque qwen y la lista retoques', v.comfyui.retoque === 'qwen' && Array.isArray(v.comfyui.retoques) && v.comfyui.retoques.includes('qwen') && v.comfyui.retoques.join() === A.RETOQUES.join(), json({ retoque: v.comfyui.retoque, retoques: v.comfyui.retoques }));
    const { probarComfyui } = await importar('telegram-bridge/imagenes/comfyui.js');
    require('../mcp-server/imagenes/catalogo.js').olvidarParaTests();
    const fetchImpl = async (u) => { if (new URL(u).pathname === '/system_stats') return new Response('{"system":{},"devices":[]}'); throw new Error('sin catálogo'); };
    const r = await probarComfyui({ url: 'http://127.0.0.1:8188', fetchImpl, config: qwen() });
    const inv = await probarComfyui({ url: 'http://127.0.0.1:8188', fetchImpl, config: config({}, { modelo: QWEN }) });
    check('Probar con crop-stitch y Qwen de principal: el retoque no se ofrece (guardia inversa)', inv.ok && inv.casos.retoque.perfil === 'qwen-image' && /Qwen dentro del recorte/.test(inv.casos.retoque.motivo || ''), json(inv.casos && inv.casos.retoque));
    const { armarPedido } = await importar('telegram-bridge/imagenes/comfyui.js');
    const pqw = P.perfil(A.defectos(), 'qwen-image');
    const arm = armarPedido({ seccion: config({}, { modelo: QWEN }), caso: 'retoque', modelo: QWEN, perfil: pqw, pedido: { prompt: 'x', zona: 'the cup' } });
    check('el taller (armarPedido) con crop-stitch y qwen-image: no arma el retoque', !arm.ok && arm.codigo === 'fallo-del-flujo' && /Qwen dentro del recorte/.test(arm.detalle || ''), json(arm));
    check('el taller: retoque-a-mano no existe para qwen-image', !F.resolverPlantillaTaller(pqw, 'retoque-a-mano').ok);
    check('Probar con qwen: el retoque con qwen-image y el modelo de edición', r.ok && r.casos.retoque.perfil === 'qwen-image' && r.casos.retoque.modelo === QWEN, json(r.casos && r.casos.retoque));
  });

  report();
}

main().catch((err) => { console.error(err); process.exit(1); });
