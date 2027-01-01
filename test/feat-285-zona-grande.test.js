/**
 * FEAT-285 — Una máscara de retoque que salió vacía, que cubre toda la foto o que marca de más se rehace una sola vez como
 * edición de toda la foto. El chequeo de la máscara, `generar` y la cola.
 *
 * Sin red, sin agy y sin ComfyUI.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat285-'));
process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(raiz, 'datos');
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
process.env.LAGRANGE_COMFYUI_DIR = path.join(raiz, 'comfyui');
process.env.LAGRANGE_TALLER_DIR = path.join(raiz, 'taller');
process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '1234567890:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
for (const d of ['datos/adjuntos', 'almas/alya']) fs.mkdirSync(path.join(raiz, d), { recursive: true });

const { check, group, report } = require('./lib/assert');
const importar = (rel) => import(pathToFileURL(path.join(__dirname, '..', rel)).href);
const indice = require('../mcp-server/imagenes/indice.js');
const A = require('../mcp-server/lib/ajustes-imagenes.js');
const C = require('../mcp-server/imagenes/casos.js');
const R = require('../mcp-server/imagenes/refinador.js');
const T = require('../mcp-server/imagenes/turbo.js');
const F = require('../mcp-server/imagenes/flujos.js');
const catalogos = require('../mcp-server/imagenes/catalogo.js');
const codigos = require('../mcp-server/imagenes/codigos.js');
const sondaVision = require('../mcp-server/imagenes/sonda-vision.js');

const V2 = 'qwen-image-2.1-omni-v0.2-INT8-ConvRot-comfy.safetensors';
const hasta = async (cond, ms = 3000) => { const fin = Date.now() + ms; while (Date.now() < fin) { if (cond()) return true; await new Promise((r) => setTimeout(r, 5)); } return cond(); };
const config = (comfy = {}, extra = {}) => { const d = A.defectos(); return { ...d, orden: ['comfyui'], alma_la_ve: false, refinar: true, clasificar_caso: false, ...extra, comfyui: { ...d.comfyui, modelo: 'sd_xl_base_1.0.safetensors', modelo_edicion: V2, retoque: 'qwen', mascara: 'sam2', ...comfy } }; };

/** Un ComfyUI con todo lo que piden las plantillas del plugin y el LoRA Turbo. */
function catalogoCompleto() {
  const info = {};
  for (const f of ['sdxl/nueva', 'sdxl/variacion', 'sdxl/retoque-sam2', 'qwen-image/edicion', 'qwen-image/retoque-sam2']) {
    for (const n of Object.values(JSON.parse(fs.readFileSync(path.join(F.DIR_PLANTILLAS, `${f}.json`), 'utf8')))) info[n.class_type] = { input: { required: {} } };
  }
  const pon = (clase, k, v) => { if (info[clase]) info[clase].input.required[k] = [v]; };
  pon('CheckpointLoaderSimple', 'ckpt_name', ['sd_xl_base_1.0.safetensors']);
  pon('UNETLoader', 'unet_name', [V2]);
  pon('VAELoader', 'vae_name', ['qwen_image_2.1_vae_bf16.safetensors']);
  info.DualCLIPLoader = { input: { required: { clip_name1: [['qwen3vl_8b_int8_convrot.safetensors']] } } };
  pon('LoraLoaderModelOnly', 'lora_name', [T.RECETA.archivo]);
  return catalogos.leerObjectInfo(info);
}
const CAT = catalogoCompleto();

/** Una máscara de 100×100 en gris con esa parte marcada. */
function mascara(parte) {
  const crudo = Buffer.alloc(100 * 101);
  const marcados = Math.round(10000 * parte);
  for (let i = 0; i < marcados; i++) crudo[Math.floor(i / 100) * 101 + 1 + (i % 100)] = 255;
  const trozo = (tipo, datos) => { const h = Buffer.alloc(8); h.writeUInt32BE(datos.length); h.write(tipo, 4, 'latin1'); const c = Buffer.alloc(4); c.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(tipo, 'latin1'), datos]))); return Buffer.concat([h, datos, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(100, 0); ihdr.writeUInt32BE(100, 4); ihdr[8] = 8;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), trozo('IHDR', ihdr), trozo('IDAT', zlib.deflateSync(crudo)), trozo('IEND', Buffer.alloc(0))]);
}

async function main() {
  const { chequearMascara } = await importar('telegram-bridge/imagenes/mascara.js');
  const { crearComfyui } = await importar('telegram-bridge/imagenes/comfyui.js');
  const { crearColaImagenes } = await importar('telegram-bridge/imagenes-cola.js');
  const tareas = await importar('telegram-bridge/tareas.js');
  const foto = path.join(raiz, 'datos', 'adjuntos', 'foto.png');
  fs.writeFileSync(foto, sondaVision.pngSolido(8, [9, 70, 120]));

  await group('La máscara', () => {
    const con = [0, 0.19, 0.2, 0.21, 0.99].map((p) => chequearMascara(mascara(p), { grande: true })).join();
    check('con `grande`: más del 20 % es grande; vacía y cubre, como siempre', con === 'vacia,ok,ok,grande,cubre', con);
    const sin = [0, 0.19, 0.21, 0.97, 0.99].map((p) => chequearMascara(mascara(p))).join();
    check('sin `grande`, lo de antes', sin === 'vacia,ok,ok,ok,cubre', sin);
  });

  // ---------------------------------------------------------- generar, con un ComfyUI falso
  const falso = ({ parte, error = null }) => {
    const pedidos = [];
    const json = (x) => new Response(JSON.stringify(x), { headers: { 'content-type': 'application/json' } });
    return {
      pedidos,
      fetchImpl: async (u, o = {}) => {
        const url = new URL(u); pedidos.push(url.pathname + url.search);
        if (url.pathname === '/upload/image') return json({ name: 'subida.png' });
        if (url.pathname === '/prompt' && o.method === 'POST') return json({ prompt_id: 'p1', node_errors: {} });
        if (url.pathname.startsWith('/history/')) {
          const salidas = { 21: { images: [{ filename: 'm.png', subfolder: '', type: 'temp' }] }, ...(error ? {} : { 9: { images: [{ filename: 'x.png', subfolder: '', type: 'output' }] } }) };
          return json({ p1: { status: error ? { status_str: 'error', completed: false, messages: [['execution_error', error]] } : { status_str: 'success', completed: true }, outputs: salidas } });
        }
        if (url.pathname === '/view') return new Response(url.searchParams.get('filename') === 'm.png' ? mascara(parte) : sondaVision.pngSolido(8, [1, 2, 3]));
        if (url.pathname === '/queue') return json({ queue_running: [], queue_pending: [] });
        return json({});
      }
    };
  };
  let n = 0;
  const generar = async (o, op = {}, comfy = {}) => {
    const f = falso(o);
    const cfg = config(comfy);
    const d = C.disponiblesDe(cfg, { desdeFoto: true, manual: () => false }).retoque;
    const g = await crearComfyui({ config: cfg, fetchImpl: f.fetchImpl, log: () => {} }).generar({ caso: 'retoque', modelo: d.modelo, perfil: d.perfil, prompt: 'Change the hand.', ancho: 1024, alto: 1024, foto, zona: 'the left hand', destino: path.join(raiz, `g${n++}`), ...op });
    return { g, f };
  };
  await group('generar', async () => {
    const a = (await generar({ parte: 0.3 }, { zonaGrande: true })).g;
    check('con zonaGrande, una máscara del 30 % es zona-no-encontrada', !a.ok && a.codigo === 'zona-no-encontrada' && a.extra.grande === true && a.extra.cubre === false, JSON.stringify(a));
    check('…con su texto', codigos.mensajeDe(a.codigo, a.extra) === 'La máscara de «the left hand» marca demasiado de la foto.');
    check('sin zonaGrande se entrega', (await generar({ parte: 0.3 })).g.ok === true);
    check('una chica se entrega', (await generar({ parte: 0.1 }, { zonaGrande: true })).g.ok === true);
    const roto = { node_id: '40', node_type: 'InpaintCropImproved', exception_message: 'x' };
    const b = (await generar({ parte: 0.3, error: roto }, { zonaGrande: true })).g;
    check('un nodo que falla después de una máscara grande: la zona es la causa', b.codigo === 'zona-no-encontrada' && b.extra.grande === true, JSON.stringify(b));
    check('…y sin zonaGrande, el error del nodo', (await generar({ parte: 0.3, error: roto })).g.codigo !== 'zona-no-encontrada');
    const v = (await generar({ parte: 0 }, { zonaGrande: true })).g;
    check('vacía: ni cubre ni grande', v.codigo === 'zona-no-encontrada' && !v.extra.grande && !v.extra.cubre && /^No encontré/.test(codigos.mensajeDe(v.codigo, v.extra)));
    const ap = await generar({ parte: 0.3 }, { zonaGrande: true }, { chequeo_zona: false });
    check('con el chequeo apagado no se baja la máscara', ap.g.ok && !ap.f.pedidos.some((p) => p.includes('m.png')));
  });

  await group('La instrucción', () => {
    const i = C.instruccionDeRetoque('the left hand', 'Change the hand into a robotic hand');
    check('nombra la zona y cierra las frases', i === 'Change only the left hand. Change the hand into a robotic hand. Keep everything else in the image exactly the same.', i);
    check('sin puntos dobles', !C.instruccionDeRetoque('the cup.', 'Make it red.').includes('..'));
  });

  // ------------------------------------------------------------- la cola
  const clave = 'alya';
  const registro = { tarea: (id) => tareas.obtener(id), actualizar: (id, c) => tareas.actualizar(id, c) };
  const nuevaTarea = () => { const t = tareas.crear({ carril: 'alma', origen: 'telegram', sujeto: { tipo: 'alma', clave }, pedido: 'hola' }); tareas.actualizar(t.id, { estado: 'ok' }); return t.id; };
  const entrada = (id, k = 1) => (tareas.obtener(id).imagenes || []).find((e) => e.n === k);
  const zonaMal = (extra = { grande: true }) => ({ ok: false, codigo: 'zona-no-encontrada', extra: { zona: 'the left hand', cubre: false, grande: false, ...extra } });
  let tono = 0;
  const prov = (fn) => ({
    id: 'comfyui', vistos: [],
    async generar(op) {
      this.vistos.push(op);
      const r = await fn(op, this.vistos.length);
      if (r && r.ok === false) return { proveedor: 'comfyui', ...r };
      const ruta = `${op.destino}.png`; fs.mkdirSync(path.dirname(ruta), { recursive: true }); fs.writeFileSync(ruta, sondaVision.pngSolido(8, [tono++ % 250, 7, 9]));
      return { ok: true, ruta, tipo: 'image/png', ancho: 8, alto: 8, semilla: 5, proveedor: 'comfyui', modelo: op.modelo, loras: [], turbo: Boolean(op.turbo) };
    }
  });
  const RETOQUE = { caso: 'retoque', prompt: 'Change the hand into a robotic hand.', zona: 'the left hand', proporcion: '3:4' };
  const armar = (p, { cfg = config(), salida = RETOQUE, logs = [], editar = (d) => d } = {}) => {
    const ref = { veces: 0, async refinar(o) { this.veces++; return { ...R.sanear(salida, { disponibles: o.disponibles, desdeFoto: o.desdeFoto }), refinado: true }; }, sinRefinar: R.sinRefinar };
    const cola = crearColaImagenes({ registro, proveedor: () => p, leerConfig: () => editar(cfg), refinador: ref, vision: { llamar: async () => ({ ok: false }) }, manual: () => false, catalogoDe: async () => CAT, catalogoEnCache: () => CAT, log: (m) => logs.push(m), env: process.env, dirAdjuntos: () => path.join(raiz, 'datos', 'adjuntos') });
    return { cola, ref, logs };
  };
  const correr = async (p, o) => {
    const id = nuevaTarea();
    const x = armar(p, o);
    x.cola.encolar({ tareaId: id, clave, pedido: 'la mano', desdeFoto: true, foto: { ruta: foto, segura: true } });
    await hasta(() => entrada(id) && entrada(id).estado !== 'generando');
    return { id, ...x, e: entrada(id), idx: indice.leer(clave, id, 1) };
  };
  const unaVez = (extra) => prov((op) => (op.caso === 'retoque' ? zonaMal(extra) : null));
  const ORDEN = C.instruccionDeRetoque(RETOQUE.zona, RETOQUE.prompt);

  await group('La cola: se rehace como edición', async () => {
    const hay = C.disponiblesDe(config(), { desdeFoto: true, manual: () => false, catalogo: CAT });
    check('el catálogo de la prueba sirve para los dos casos', hay.retoque.proveedores.includes('comfyui') && hay.edicion.proveedores.includes('comfyui'), `${hay.retoque.motivo} / ${hay.edicion.motivo}`);
    for (const [nombre, extra, texto] of [['grande', { grande: true }, /marca demasiado/], ['cubre', { cubre: true }, /cubre toda/], ['vacía', { grande: false }, /salió vacía/]]) {
      const p = unaVez(extra);
      const r = await correr(p);
      const [a, b] = p.vistos;
      check(`${nombre}: dos llamados, retoque y edición, y queda lista`, p.vistos.length === 2 && a.caso === 'retoque' && b.caso === 'edicion' && r.e.estado === 'lista', JSON.stringify(r.e));
      check(`${nombre}: el log dice por qué`, r.logs.filter((l) => /se rehace como edición/.test(l) && texto.test(l) && l.includes('the left hand')).length === 1, r.logs.join('\n'));
      check(`${nombre}: no se refina otra vez`, r.ref.veces === 1);
    }
    const p = unaVez();
    const r = await correr(p);
    const [a, b] = p.vistos;
    check('el retoque pide el chequeo de grande; la edición no', a.zonaGrande === true && !('zonaGrande' in b));
    check('la edición: la instrucción con la zona, sin zona aparte', b.instruccion === ORDEN && b.zona === '', b.instruccion);
    check('la edición: la misma foto, su modelo y su perfil', b.foto === foto && b.modelo === V2 && b.perfil.id === 'qwen-image' && b.ancho === a.ancho && b.alto === a.alto);
    check('con Turbo y sin negativo', Boolean(b.turbo) && b.turbo.archivo === T.RECETA.archivo && b.negativo === '');
    check('el turno: edición, pedida como retoque', r.e.caso === 'edicion' && r.e.casoPedido === 'retoque' && r.e.instruccion === ORDEN && !r.e.zona && r.e.perfil === 'qwen-image', JSON.stringify(r.e));
    check('el índice, igual', r.idx.caso === 'edicion' && r.idx.casoPedido === 'retoque' && r.idx.instruccion === ORDEN && !r.idx.zona && r.idx.turbo === true, JSON.stringify(r.idx));
    const q = unaVez();
    const s = await correr(q, { cfg: config({ qwen_turbo: false }) });
    const esperado = C.ajustarAlCaso({ ...RETOQUE, instruccion: ORDEN }, 'edicion', C.disponiblesDe(config({ qwen_turbo: false }), { desdeFoto: true, manual: () => false, catalogo: CAT }).edicion).negativo;
    check('sin Turbo: el negativo de una edición', !q.vistos[1].turbo && q.vistos[1].negativo === esperado && s.idx.negativo === esperado);
    const otra = prov(() => null);
    const x = armar(otra);
    x.cola.otra(r.id, 1);
    await hasta(() => entrada(r.id, 2) && entrada(r.id, 2).estado !== 'generando');
    check('«Otra versión» repite la edición, sin refinar', otra.vistos.length === 1 && otra.vistos[0].caso === 'edicion' && otra.vistos[0].instruccion === ORDEN && x.ref.veces === 0);
  });

  await group('La cola: cuándo no', async () => {
    const siempre = prov(() => zonaMal());
    const r = await correr(siempre);
    check('un solo intento más, aunque la edición devuelva lo mismo', siempre.vistos.length === 2 && r.e.estado === 'error');
    const rota = prov((op) => (op.caso === 'retoque' ? zonaMal() : { ok: false, codigo: 'fallo-del-flujo' }));
    const s = await correr(rota);
    check('si la edición falla, el error es el suyo', rota.vistos.length === 2 && s.e.codigo === 'fallo-del-flujo' && s.e.caso === 'edicion');
    const bien = prov(() => null);
    const x = armar(bien);
    x.cola.reintentar(s.id, 1);
    await hasta(() => entrada(s.id).estado === 'lista');
    check('…y «Reintentar» repite la edición', bien.vistos.length === 1 && bien.vistos[0].caso === 'edicion' && bien.vistos[0].instruccion === ORDEN);
    const otro = prov((op) => (op.caso === 'retoque' ? { ok: false, codigo: 'fallo-del-flujo' } : null));
    await correr(otro);
    check('otro error del retoque no se rehace', otro.vistos.length === 1);
    const sdxl = prov(() => zonaMal({ grande: false }));
    const t = await correr(sdxl, { cfg: config({ retoque: 'crop-stitch' }) });
    check('un retoque SDXL: ni pide el chequeo ni se rehace', sdxl.vistos.length === 1 && sdxl.vistos[0].caso === 'retoque' && !('zonaGrande' in sdxl.vistos[0]) && t.e.codigo === 'zona-no-encontrada', JSON.stringify(t.e));
    let x2 = null; let id2 = null;
    const corta = prov((op) => { if (op.caso === 'retoque') x2.cola.cancelarImagenes({ clave, tareaId: id2, n: 1 }); return zonaMal(); });
    id2 = nuevaTarea(); x2 = armar(corta);
    x2.cola.encolar({ tareaId: id2, clave, pedido: 'la mano', desdeFoto: true, foto: { ruta: foto, segura: true } });
    await hasta(() => entrada(id2) && entrada(id2).estado !== 'generando');
    await new Promise((k) => setTimeout(k, 50));
    check('cancelada entre los dos intentos: no hay segundo', corta.vistos.length === 1 && entrada(id2).codigo === 'cancelada', JSON.stringify(entrada(id2)));
  });

  await group('puedeRehacerse', () => {
    const d = C.disponiblesDe(config(), { desdeFoto: true, manual: () => false });
    const con = (k, x) => ({ ...d, [k]: { ...d[k], ...x } });
    check('con Qwen en los dos, sí', C.puedeRehacerse('retoque', d) === true);
    check('solo un retoque', ['nueva', 'variacion', 'edicion'].every((c) => C.puedeRehacerse(c, d) === false));
    check('sin la edición, no', C.puedeRehacerse('retoque', con('edicion', { proveedores: [] })) === false);
    check('si la edición no la hace ComfyUI, no', C.puedeRehacerse('retoque', con('edicion', { proveedores: ['antigravity'] })) === false);
    check('con otro perfil en cualquiera de los dos, no', ['retoque', 'edicion'].every((k) => C.puedeRehacerse('retoque', con(k, { perfil: { ...d[k].perfil, plantillas: 'flux-fill' } })) === false));
  });
}

main().then(() => { fs.rmSync(raiz, { recursive: true, force: true }); report(); }).catch((e) => { console.error(e); process.exit(1); });
