/**
 * FEAT-224 S1 — Qwen-Image 2.1: la familia `qwen-image` (un solo codificador), su perfil y sus dos plantillas, la edición
 * escrita como instrucción aunque el perfil sea `natural`, el pedido con foto que no termina en una «nueva» del elegido, y
 * la API v2 de Ajustes con las familias de perfiles.js.
 *
 * Sin red y sin ComfyUI: el catálogo se arma a mano.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat224-'));
process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(raiz, 'datos');
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '1234567890:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
fs.mkdirSync(process.env.TELEGRAM_BRIDGE_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.LAGRANGE_ALMAS_DIR, { recursive: true });

const { check, group, report } = require('./lib/assert');
const RAIZ = path.join(__dirname, '..');
const importar = (rel) => import(pathToFileURL(path.join(RAIZ, rel)).href);
const A = require('../mcp-server/lib/ajustes-imagenes.js');
const P = require('../mcp-server/imagenes/perfiles.js');
const F = require('../mcp-server/imagenes/flujos.js');
const C = require('../mcp-server/imagenes/casos.js');
const R = require('../mcp-server/imagenes/refinador.js');

const copia = (o) => JSON.parse(JSON.stringify(o));
const config = (extra = {}, comfy = {}) => { const d = A.defectos(); return { ...d, ...extra, comfyui: { ...d.comfyui, ...comfy } }; };
const auto = { manual: () => false };

const QWEN = 'qwen-image-2.1-step90000-INT8-ConvRot-comfy.safetensors';
const QWEN_CLIP = 'qwen3vl_8b_int8_convrot.safetensors';
const QWEN_VAE = 'qwen_image_2.1_vae_bf16.safetensors';
const BASE = 'sd_xl_base_1.0.safetensors';
const DIR_QWEN = path.join(F.DIR_PLANTILLAS, 'qwen-image');
const leerPlantilla = (caso) => JSON.parse(fs.readFileSync(path.join(DIR_QWEN, `${caso}.json`), 'utf8'));
const DEL_PLAN = JSON.parse(fs.readFileSync(path.join(RAIZ, 'mcp-server', 'imagenes', 'perfiles', 'qwen-image.json'), 'utf8'));

/** Un catálogo con Qwen (modelo, codificador y VAE), el SDXL base y los nodos de las plantillas. */
const catalogo = ({ sinClip = false } = {}) => ({
  checkpoints: [{ valor: BASE }], unets: [{ valor: QWEN }], clips: sinClip ? [] : [{ valor: QWEN_CLIP }], vaes: [{ valor: QWEN_VAE }], loras: [],
  nodos: new Set(['UNETLoader', 'CLIPLoader', 'VAELoader', 'QwenImage21Cache', 'TextEncodeQwenImage21', 'KSampler', 'EmptyLatentImage', 'VAEDecode', 'SaveImage', 'LoadImage', 'LoraLoaderModelOnly'])
});
const marcadoresDe = (o) => (JSON.stringify(o).match(/\{\{\w+\}\}/g) || []);

async function main() {
  const { armarPedido, aplicarMarcadores } = await importar('telegram-bridge/imagenes/comfyui.js');
  const { ajustesV2 } = await importar('telegram-bridge/web/v2/ajustes.js');

  // ------------------------------------------------------------ perfiles
  await group('perfiles.js: la familia qwen-image', async () => {
    const v = P.validarPerfil('qwen-image', copia(DEL_PLAN));
    check('el perfil de §5.3 vale, con plantillas qwen-image', v.ok && v.perfil.plantillas === 'qwen-image', JSON.stringify(v));
    check('la familia, su carga unet y un solo codificador', P.FAMILIAS.includes('qwen-image') && P.CARGA_DE_FAMILIA['qwen-image'] === 'unet' && P.CLIPS_DE_FAMILIA['qwen-image'].join() === 'clip1');
    check('Flux sigue con dos codificadores', ['flux', 'flux-fill', 'flux-kontext'].every((f) => P.CLIPS_DE_FAMILIA[f].join() === 'clip1,clip2'));
    check('idPorNombre: el modelo de chatrlabs', P.idPorNombre(QWEN, 'unet') === 'qwen-image');
    check('idPorNombre: un Qwen Turbo es Qwen, no SDXL rápido', P.idPorNombre('qwen_image_2.1_turbo_int8_convrot.safetensors', 'unet') === 'qwen-image');
    check('idPorNombre: sd_xl_turbo sigue siendo sdxl-rapido', P.idPorNombre('sd_xl_turbo_1.0.safetensors', 'checkpoint') === 'sdxl-rapido');
    check('pareceUnet con qwen', P.pareceUnet(QWEN) === true && P.pareceUnet(BASE) === false);
    const p = P.perfil(A.defectos(), 'qwen-image');
    check('perfil() da el del plugin, no null', p !== null && p.id === 'qwen-image' && p.carga.clip1 === QWEN_CLIP && p.carga.vae === QWEN_VAE && !p.carga.clip2);
    check('los valores de S0: B (35, CFG 5, er_sde/simple), negativo opcional y vacío', p.muestreo.pasos === 35 && p.muestreo.cfg === 5 && p.muestreo.guia === null && p.muestreo.sampler === 'er_sde' && p.muestreo.scheduler === 'simple' && p.prompt.negativo === 'opcional' && p.prompt.negativoPorDefecto === '' && p.prompt.estilo === 'natural');
    // FEAT-234 S4 (R2 F4) — Y el retoque, con `comfyui.retoque: "qwen"`.
    check('nueva, retoque y edición', p.casos.join() === 'nueva,retoque,edicion');
    const pd = P.perfilDe(config(), QWEN, catalogo());
    check('perfilDe con el catálogo: qwen-image, carga unet', pd.perfil && pd.perfil.id === 'qwen-image' && pd.cargaDelModelo === 'unet');
    check('perfilDe sin catálogo, solo por el nombre: igual', P.perfilDe(config(), QWEN, null).perfil.id === 'qwen-image' && P.perfilDe(config(), QWEN, null).cargaDelModelo === 'unet');
  });

  // ------------------------------------------------------------ flujos
  await group('flujos.js: un codificador', async () => {
    const qwen = P.perfil(A.defectos(), 'qwen-image');
    const pn = F.plantillaDe(config(), qwen, 'nueva');
    check('plantillaDe qwen con clip1 y vae, sin clip2: ok', pn.ok && pn.nombre === 'qwen-image/nueva', JSON.stringify(pn));
    check('plantillaDe qwen edición: ok', F.plantillaDe(config(), qwen, 'edicion').ok);
    const sinVae = { ...copia(qwen), carga: { tipo: 'unet', clip1: QWEN_CLIP } };
    check('plantillaDe qwen sin vae: falta el clip o el vae', F.plantillaDe(config(), sinVae, 'nueva').motivo === 'falta el clip o el vae');
    const flux = P.perfil(A.defectos(), 'flux');
    const fluxSinClip2 = { ...copia(flux), carga: { tipo: 'unet', clip1: flux.carga.clip1, vae: flux.carga.vae } };
    check('plantillaDe flux sin clip2: sigue en «falta el clip o el vae»', F.plantillaDe(config(), fluxSinClip2, 'nueva').motivo === 'falta el clip o el vae');
    for (const caso of ['nueva', 'edicion']) {
      const iny = F.inyectados(leerPlantilla(caso));
      check(`inyectados de qwen-image/${caso}: clips = {clip_1}, unet y vae`, [...iny.clips].join() === 'clip_1' && [...iny.unets].join() === 'unet' && [...iny.vaes].join() === 'vae' && iny.checkpoints.size === 0);
    }
    const rn = F.resolverFlujo(config(), qwen, 'nueva');
    const re = F.resolverFlujo(config(), qwen, 'edicion');
    check('resolverFlujo nueva: ok, 4 huecos, salida 9', rn.ok && rn.huecos.length === 4 && rn.salida === '9', JSON.stringify(rn.motivo));
    check('resolverFlujo edición: ok, 4 huecos, salida 9, pide foto e instrucción', re.ok && re.huecos.length === 4 && re.salida === '9' && re.marcadores.includes('foto') && re.marcadores.includes('instruccion'), JSON.stringify(re.motivo));
    check('resolverFlujo variación: el perfil no la tiene', !F.resolverFlujo(config(), qwen, 'variacion').ok);
    const valores = C.valoresDeCarga(QWEN, qwen);
    const sinClip = F.faltantes(re, valores, catalogo({ sinClip: true }));
    check('faltantes sin el codificador: lo nombra', sinClip.faltan.archivos.join() === QWEN_CLIP && !sinClip.faltan.nodos.length, JSON.stringify(sinClip));
    const completo = F.faltantes(re, valores, catalogo());
    check('faltantes con todo: nada', !completo.faltan.archivos.length && !completo.faltan.nodos.length, JSON.stringify(completo));
  });

  // ------------------------------------------------------------ armarPedido
  await group('armarPedido: una edición con Qwen', async () => {
    const qwen = P.perfil(A.defectos(), 'qwen-image');
    const cfg = config({}, { modelo_edicion: QWEN });
    const r = armarPedido({ seccion: cfg, caso: 'edicion', modelo: QWEN, perfil: qwen, pedido: { prompt: 'x', instruccion: 'Change the shirt to red. Keep the face.', negativo: '', ancho: 1024, alto: 1024, semilla: 7 } });
    check('arma', r.ok, JSON.stringify(r));
    if (!r.ok) return;
    const armado = aplicarMarcadores(r.armado, { ...r.datos, foto: 'lagrange-subida.png' });
    const n6 = armado['6'].inputs;
    check('el LoadImage lleva la foto subida', armado['10'].class_type === 'LoadImage' && armado['10'].inputs.image === 'lagrange-subida.png');
    check('la foto entra por images.image_1 = ["10", 0]', JSON.stringify(n6['images.image_1']) === '["10",0]' && !('image_1' in n6) && !('images.image1' in n6));
    check('el prompt del nodo 6 es la instrucción compuesta', n6.prompt === 'Change the shirt to red. Keep the face.' && n6.prompt === r.datos.instruccion);
    check('el nodo 6 lleva el VAE (la referencia se codifica)', JSON.stringify(n6.vae) === '["14",0]');
    check('el lienzo sale del codificador: latent_image = ["6", 2]', JSON.stringify(armado['3'].inputs.latent_image) === '["6",2]' && !Object.values(armado).some((n) => n.class_type === 'EmptyLatentImage'));
    check('el muestreo del perfil', armado['3'].inputs.steps === 35 && armado['3'].inputs.cfg === 5 && armado['3'].inputs.sampler_name === 'er_sde');
    check('los cargadores: modelo, codificador qwen_image y VAE', armado['4'].inputs.unet_name === QWEN && armado['13'].inputs.clip_name === QWEN_CLIP && armado['13'].inputs.type === 'qwen_image' && armado['14'].inputs.vae_name === QWEN_VAE);
    check('la caché en RAM (S0)', armado['15'].class_type === 'QwenImage21Cache' && armado['15'].inputs.device === 'cpu');
    check('sin LoRAs: los 4 huecos puenteados, el KSampler toma la caché', !['101', '102', '103', '104'].some((id) => id in armado) && JSON.stringify(armado['3'].inputs.model) === '["15",0]');
    check('no quedan marcadores', marcadoresDe(armado).length === 0, marcadoresDe(armado).join());
    const nueva = armarPedido({ seccion: config({}, { modelo: QWEN }), caso: 'nueva', modelo: QWEN, perfil: qwen, pedido: { prompt: 'a sign that reads "HOLA"', negativo: '', ancho: 896, alto: 1152, semilla: 7 } });
    const an = nueva.ok ? aplicarMarcadores(nueva.armado, nueva.datos) : {};
    check('una nueva: EmptyLatentImage con las medidas, sin foto, sin marcadores', nueva.ok && an['5'].inputs.width === 896 && an['5'].inputs.height === 1152 && !('10' in an) && !('images.image_1' in an['6'].inputs) && an['6'].inputs.prompt === 'a sign that reads "HOLA"' && marcadoresDe(an).length === 0, JSON.stringify(nueva.detalle || ''));
    // Auditoría c53256 F3 — La caché en RAM también en la nueva.
    check('una nueva: la caché en RAM (S0) y el KSampler la toma', nueva.ok && an['15'].class_type === 'QwenImage21Cache' && an['15'].inputs.device === 'cpu' && JSON.stringify(an['3'].inputs.model) === '["15",0]');
  });

  // ------------------------------------------------------------ casos
  await group('disponiblesDe con Qwen de edición', async () => {
    const cfg = config({ orden: ['comfyui'], alma_la_ve: false }, { modelo_edicion: QWEN });
    // Auditoría c53256 F1 — Con el catálogo: es el camino de producción cuando ComfyUI responde.
    const d = C.disponiblesDe(cfg, { ...auto, desdeFoto: true, catalogo: catalogo() });
    check('con el catálogo completo: edición por comfyui, con el perfil qwen-image', d.edicion.proveedores.join() === 'comfyui' && d.edicion.perfil.id === 'qwen-image', JSON.stringify(d.edicion.proveedores));
    const sin = C.disponiblesDe(cfg, { ...auto, desdeFoto: true, catalogo: catalogo({ sinClip: true }) });
    check('sin el codificador en el catálogo: la edición no está', sin.edicion.proveedores.length === 0, JSON.stringify(sin.edicion));
  });

  // ------------------------------------------------------------ consigna
  await group('La consigna: la edición siempre con la línea de la instrucción', async () => {
    const INSTRUCCION = 'Model profile: Qwen-Image 2.1 (general y edición). Write one imperative instruction';
    const cfg = config({ orden: ['comfyui'], alma_la_ve: false }, { modelo_edicion: QWEN });
    const s = R.consigna(C.disponiblesDe(cfg, { ...auto, desdeFoto: true }), {});
    const bloque = (s.split('- edicion:')[1] || '').split('\n- ')[0];
    check('sin candidatos: el bloque edicion de Qwen pide una instrucción', bloque.includes(INSTRUCCION) && bloque.includes('"instruccion" has at most') && !bloque.includes('Write one or two plain English sentences'), bloque.slice(0, 400));
    // Qwen candidato y modelo de edición a la vez: la configuración del checklist.
    const conCand = config({ orden: ['comfyui'], alma_la_ve: false }, { modelo_edicion: QWEN, candidatos: [{ archivo: BASE, para: 'fotos' }, { archivo: QWEN, para: 'general, realista, con texto escrito' }] });
    const cands = C.candidatosDe(conCand, { ...auto, desdeFoto: true });
    check('Qwen es candidato y solo puede nueva', Array.isArray(cands) && cands.find((c) => c.archivo === QWEN).puede.join() === 'nueva');
    const sc = R.consigna(C.disponiblesDe(conCand, { ...auto, desdeFoto: true }), { candidatos: cands });
    const modelos = sc.split('\nCases:\n')[0];
    const qwenEnModelos = modelos.split(`- "${cands.find((c) => c.archivo === QWEN).clave}":`)[1] || '';
    check('en «Models:», Qwen con la línea de natural', qwenEnModelos.includes('Model profile: Qwen-Image 2.1 (general y edición). Write one or two plain English sentences'), qwenEnModelos.slice(0, 300));
    const ed = ((sc.split('\nCases:\n')[1] || '').split('- edicion:')[1] || '').split('\n- ')[0];
    check('en «Cases:», la edición con la línea de la instrucción y sin «Same profile as»', ed.includes(INSTRUCCION) && !ed.includes('Same profile as'), ed.slice(0, 400));
    // Kontext no cambia: su estilo ya es instrucción (el fixture byte por byte lo cubre feat-218-s1).
    const kon = config({ orden: ['comfyui'], alma_la_ve: false }, { modelo_edicion: 'flux1-kontext.safetensors' });
    const sk = R.consigna(C.disponiblesDe(kon, { ...auto, desdeFoto: true }), {});
    check('Kontext sin candidatos: su bloque de siempre', sk.includes('Model profile: Flux.1 Kontext (edición). Write one imperative instruction'));
  });

  // ------------------------------------------------------------ sanear
  await group('sanear: un pedido con foto no termina en una «nueva» de Qwen', async () => {
    const cfg = config({ orden: ['comfyui'], alma_la_ve: false }, { candidatos: [{ archivo: BASE, para: 'fotos' }, { archivo: QWEN, para: 'general, realista, con texto escrito' }] });
    const op = { ...auto, desdeFoto: true };
    const disp = C.disponiblesDe(cfg, op);
    const cands = C.candidatosDe(cfg, op);
    const clave = cands && cands.find((c) => c.archivo === QWEN).clave;
    check('sin modelo_edicion: la edición no está, la variación del fijo sí', !C.estaDisponible(disp, 'edicion') && C.estaDisponible(disp, 'variacion'));
    const r = R.sanear({ caso: 'edicion', instruccion: 'make the shirt red', prompt: 'a man in a red shirt', modelo: clave }, { disponibles: disp, candidatos: cands, desdeFoto: true, base: 'opcional' });
    check('edición pedida, Qwen elegido: variación del fijo, Qwen descartado, sin modelo', r && r.caso === 'variacion' && r.modeloDescartado === clave && !('modelo' in r) && !r.modeloAuto, JSON.stringify(r));
    const n = R.sanear({ caso: 'nueva', prompt: 'a sign that reads "HOLA"', modelo: clave }, { disponibles: disp, candidatos: cands, desdeFoto: true, base: 'opcional' });
    check('nueva pedida, Qwen elegido: nueva con Qwen', n && n.caso === 'nueva' && n.modelo === QWEN && n.modeloAuto === true, JSON.stringify(n));
  });

  // ------------------------------------------------------------ ajustes
  await group('Las LoRAs y la API v2 de Ajustes', async () => {
    const lora = { archivo: 'qwen-algo.safetensors', clave: 'q', familias: ['qwen-image'], fuerza: 1, activo: true };
    const v = A.validarLoras([lora]);
    check('validarLoras con familias: ["qwen-image"]', v && v.ok !== false && !v.campo, JSON.stringify(v));
    const propios = {};
    for (const fam of P.FAMILIAS) {
      const base = [...P.PERFILES.values()].find((x) => x.plantillas === fam);
      propios[`mio-${fam}`] = { ...copia(base), nombre: `Mío ${fam}`.slice(0, 40) };
      delete propios[`mio-${fam}`].id;
    }
    const loras = P.FAMILIAS.map((fam, i) => ({ archivo: `l${i}.safetensors`, clave: `l${i}`, familias: [fam], fuerza: 1, activo: true }));
    const datos = A.aplicarImagenes({}, { perfiles_propios: propios, comfyui: { loras } });
    const l = A.leerImagenes(datos);
    const vista = { ok: true, versiones: { imagenes: 'v' }, imagenes: { ...l.imagenes, flujos: l.flujos, perfiles: l.perfiles, vistaFlujos: l.vistaFlujos, invalidos: l.invalidos } };
    const get = ajustesV2(vista, { completo: true }).imagenes;
    const malos = P.FAMILIAS.filter((fam) => !get.perfiles_propios || !get.perfiles_propios[`mio-${fam}`] || get.perfiles_propios[`mio-${fam}`].plantillas !== fam);
    check(`GET: un perfil propio de cada familia (${P.FAMILIAS.length}) vuelve con su plantillas`, malos.length === 0, malos.join());
    const lorasMal = P.FAMILIAS.filter((fam, i) => { const x = get.comfyui.loras.find((y) => y.clave === `l${i}`); return !x || x.familias.join() !== fam; });
    check('GET: una LoRA de cada familia vuelve con su familia', lorasMal.length === 0, lorasMal.join());
    const delPlugin = get.perfiles.find((p) => p.id === 'qwen-image');
    check('GET: el perfil qwen-image del plugin, con plantillas', delPlugin && delPlugin.plantillas === 'qwen-image' && get.perfiles.every((p) => p.plantillas !== null), JSON.stringify(get.perfiles.map((p) => p.plantillas)));
  });

  for (const d of [raiz]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
  report();
}

main().catch((err) => { try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {} console.error(err); process.exit(1); });
