/**
 * FEAT-246 — «Restaurar ▸» en el taller: «Fiel» (SeedVR2) y «Reparar defectos» (Qwen-Image 2.1), una foto del disco en lugar
 * de una de la galería (`archivo`), el aviso y la marca de una foto chica, y el umbral en Ajustes.
 *
 * Sin red y sin ComfyUI: un ComfyUI falso con su historial y sus archivos.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat246-'));
process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(raiz, 'datos');
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
process.env.LAGRANGE_COMFYUI_DIR = path.join(raiz, 'comfyui');
process.env.LAGRANGE_TALLER_DIR = path.join(raiz, 'taller');
process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '1234567890:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
for (const d of ['datos/adjuntos', 'almas/alya', 'almas/bananero', 'fotos', 'privadas']) fs.mkdirSync(path.join(raiz, d), { recursive: true });

const { check, group, report } = require('./lib/assert');
const importar = (rel) => import(pathToFileURL(path.join(__dirname, '..', rel)).href);
const indice = require('../mcp-server/imagenes/indice.js');
const A = require('../mcp-server/lib/ajustes-imagenes.js');
const F = require('../mcp-server/imagenes/flujos.js');
const D = require('../mcp-server/imagenes/disposicion.js');
const catalogo = require('../mcp-server/imagenes/catalogo.js');
const sondaVision = require('../mcp-server/imagenes/sonda-vision.js');
const formato = require('../mcp-server/lib/imagen-formato.js');

const SDXL = 'sd_xl_base_1.0.safetensors';
const QWEN = 'qwen-image-2.1-step90000-INT8-ConvRot-comfy.safetensors';
const SEED_DIT = 'seedvr2_3b_int8_convrot.safetensors';
const SEED_VAE = 'seedvr2_ema_vae_fp16.safetensors';
let tono = 0;
const png = (lado = 8) => sondaVision.pngSolido(lado, [tono++ % 250, 70, 120]);
/** Un JPEG mínimo que se puede medir (SOI + SOF0 con su alto y ancho). */
function jpeg(ancho, alto) {
  const b = Buffer.alloc(40);
  b.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08]);
  b.writeUInt16BE(alto, 7); b.writeUInt16BE(ancho, 9);
  return b;
}
/** Un WebP VP8X mínimo que se puede medir. */
function webp(ancho, alto) {
  const b = Buffer.alloc(40);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(32, 4); b.write('WEBP', 8, 'ascii'); b.write('VP8X', 12, 'ascii');
  b.writeUIntLE(ancho - 1, 24, 3); b.writeUIntLE(alto - 1, 27, 3);
  return b;
}
const ventana = 'v-aaaaaaaaaaaaaaaa';
const config = (comfy = {}, taller = {}, deny = []) => {
  const d = A.defectos();
  return { ...d, comfyui: { ...d.comfyui, ...comfy }, taller: { ...d.taller, ...taller }, [F.DENY]: deny };
};

function catalogoCon({ sin = [], unets = [SEED_DIT, QWEN], vaes = [SEED_VAE, 'qwen_image_2.1_vae_bf16.safetensors'], clips = ['qwen3vl_8b_int8_convrot.safetensors'] } = {}) {
  const clases = new Set(['PreviewImage', 'DualCLIPLoader']);
  for (const f of ['sdxl/nueva', 'sdxl/variacion', 'taller/ampliar', 'taller/restaurar', 'taller/reparar', 'qwen-image/edicion']) for (const n of Object.values(JSON.parse(fs.readFileSync(path.join(F.DIR_PLANTILLAS, `${f}.json`), 'utf8')))) clases.add(n.class_type);
  const info = Object.fromEntries([...clases].filter((c) => !sin.includes(c)).map((c) => [c, { input: { required: {} } }]));
  if (info.CheckpointLoaderSimple) info.CheckpointLoaderSimple.input.required.ckpt_name = [[SDXL]];
  if (info.UNETLoader) info.UNETLoader.input.required.unet_name = [unets];
  if (info.VAELoader) info.VAELoader.input.required.vae_name = [vaes];
  if (info.DualCLIPLoader) info.DualCLIPLoader.input.required.clip_name1 = [clips];
  if (info.UpscaleModelLoader) info.UpscaleModelLoader.input.required.model_name = [['4x-UltraSharp.safetensors']];
  return catalogo.leerObjectInfo(info);
}

function comfyFalso() {
  const c = { historia: {}, archivos: new Map(), n: 0, subidas: [] };
  c.fetch = async (url, op = {}) => {
    const u = new URL(url);
    const json = (v) => ({ ok: true, status: 200, json: async () => v });
    if (u.pathname === '/upload/image') {
      const nombre = `subida-${c.n++}.png`;
      const bytes = Buffer.from(await op.body.get('image').arrayBuffer());
      c.archivos.set(`input//${nombre}`, bytes);
      c.subidas.push(bytes);
      return json({ name: nombre, subfolder: '', type: 'input' });
    }
    if (u.pathname === '/history') return json(c.historia);
    if (u.pathname === '/queue') return json({ queue_running: [], queue_pending: [] });
    if (u.pathname === '/view') {
      const b = c.archivos.get(`${u.searchParams.get('type')}/${u.searchParams.get('subfolder') || ''}/${u.searchParams.get('filename')}`);
      return b ? { ok: true, status: 200, body: null, arrayBuffer: async () => b } : { ok: false, status: 404 };
    }
    return { ok: false, status: 404 };
  };
  c.correr = (pid, grafo, sesion) => {
    const subfolder = `lagrange-taller/${sesion}`;
    c.archivos.set(`output/${subfolder}/${pid}.png`, png());
    c.historia[pid] = { prompt: [c.n++, pid, grafo, { client_id: 'web-1' }, ['9']], outputs: { 9: { images: [{ filename: `${pid}.png`, subfolder, type: 'output' }] } }, status: { status_str: 'success', completed: true } };
  };
  return c;
}

async function main() {
  const { crearTaller, medidaAmpliada, ESCALA_RESTAURAR_MINIMA, INSTRUCCION_REPARAR, TOPE_AREA_AMPLIAR } = await importar('telegram-bridge/imagenes/taller.js');
  const { crearGaleria } = await importar('telegram-bridge/imagenes/galeria.js');
  const { claveValida } = await importar('telegram-bridge/imagenes/biblioteca.js');
  const esquema = await importar('telegram-bridge/web/v2/esquema.js');
  const ajustesV2 = await importar('telegram-bridge/web/v2/ajustes.js');
  const { capacidadesV2 } = await importar('telegram-bridge/bot.js');

  let cfg = config();
  let nImg = 0;
  const poner = (extra = {}, clave = 'alya') => {
    const id = `t_img${String(nImg++).padStart(4, '0')}`;
    const archivo = path.join(indice.dirImagenes(clave), `${id}-1-1.png`);
    fs.mkdirSync(path.dirname(archivo), { recursive: true });
    const bytes = png();
    fs.writeFileSync(archivo, bytes);
    const num = indice.tomarNumero(clave);
    indice.actualizar(clave, id, 1, () => ({
      archivo, tipo: 'image/png', lista: true, intento: 1, externo: false, sha256: indice.sha256(bytes), prompt: 'an old portrait', negativo: 'blurry', caso: 'nueva', perfil: 'sdxl', proveedor: 'comfyui',
      modelo: SDXL, ancho: 640, alto: 480, semilla: 7, creada: new Date().toISOString(), baseNum: null, ...extra, num
    }));
    return { id, num, ref: { alma: clave, tareaId: id, n: 1, intento: 1 } };
  };
  const foto = (nombre, bytes, dir = 'fotos') => { const r = path.join(raiz, dir, nombre); fs.writeFileSync(r, bytes); return r; };
  const armar = (cat = catalogoCon()) => {
    const comfy = comfyFalso();
    const t = crearTaller({
      leerConfig: () => cfg, proceso: { comprobar: async () => 'ok', levantar: () => null, estado: async () => ({}), anotarUso: () => {} }, dirAdjuntos: () => path.join(raiz, 'datos', 'adjuntos'), fetchImpl: comfy.fetch,
      catalogoDe: () => cat, cola: { podar: () => {}, invalidarMapas: () => {}, referenciaDe: () => null }, tiempos: { vuelta: 1e9, levantar: 50 }
    });
    return { t, comfy };
  };
  const abrir = (t, plantilla, base, alma = 'alya') => t.abrir({ alma, ventana, plantilla, base: base.ref });
  const delDisco = (t, plantilla, ruta) => t.abrir({ alma: 'alya', ventana, plantilla, archivo: { ruta } });
  const nodo = (g, clase) => Object.values(g).find((n) => n.class_type === clase);
  let nPid = 0;
  const quedarse = async ({ t, comfy }, r, alma) => {
    comfy.correr(`p${nPid++}`, r.grafo, r.sesion);
    await t._vuelta();
    const img = t.estado(r.sesion).imagenes.find((i) => i.estado === 'lista');
    const q = await t.quedar(r.sesion, img.id, { alma });
    return { ...q, e: indice.leer(alma, q.tareaId, 1) };
  };
  const sesiones = () => { try { return fs.readdirSync(path.join(raiz, 'taller', 'sesiones')); } catch { return []; } };

  await group('El lector de imágenes compartido', () => {
    check('JPEG con sus medidas', formato.formatoDeImagen(jpeg(80, 96)) === 'jpeg' && JSON.stringify(formato.dimensionesDeImagen(jpeg(80, 96), 'jpeg')) === '{"height":96,"width":80}');
    check('WebP con sus medidas', formato.formatoDeImagen(webp(640, 480)) === 'webp' && formato.dimensionesDeImagen(webp(640, 480), 'webp').width === 640);
    check('PNG', formato.formatoDeImagen(png()) === 'png');
    check('basura: nada', formato.formatoDeImagen(Buffer.from('hola, esto no es una imagen')) === null);
  });

  await group('La medida de «Fiel»: al doble, 1,5 como mínimo', () => {
    const m = (a, b) => medidaAmpliada(a, b, { minima: ESCALA_RESTAURAR_MINIMA });
    check('640×480: al doble', JSON.stringify(m(640, 480)) === '{"ancho":1280,"alto":960}');
    const g = m(2400, 2000);
    check('4,8 MP: entre 1,5 y 2, dentro del tope', g && g.ancho >= 2400 * 1.5 && g.ancho * g.alto <= TOPE_AREA_AMPLIAR);
    check('6 MP: ya es grande (no llega a 1,5)', m(3000, 2000) === null);
    check('«Ampliar» no cambia: 6 MP sigue entrando a 1,25', medidaAmpliada(3000, 2000) !== null);
  });

  await group('Abrir «Fiel» desde la galería', async () => {
    const { t, comfy } = armar();
    const base = poner();
    const r = await abrir(t, 'plugin:restaurar', base);
    check('abre con la base subida y el doble escrito', r.ok && /^subida-/.test(nodo(r.grafo, 'LoadImage').inputs.image) && nodo(r.grafo, 'ImageScale').inputs.width === 1280 && nodo(r.grafo, 'ImageScale').inputs.height === 960);
    check('los pesos de SeedVR2, fijos', nodo(r.grafo, 'UNETLoader').inputs.unet_name === SEED_DIT && nodo(r.grafo, 'VAELoader').inputs.vae_name === SEED_VAE);
    check('un paso y cfg 1', nodo(r.grafo, 'KSampler').inputs.steps === 1 && nodo(r.grafo, 'KSampler').inputs.cfg === 1);
    check('sin marcadores sueltos y a la carpeta de la sesión', !JSON.stringify(r.grafo).includes('{{') && nodo(r.grafo, 'SaveImage').inputs.filename_prefix === `lagrange-taller/${r.sesion}/img`);
    check('con su disposición', r.disposicion && r.disposicion.clave === 'plugin:taller/restaurar' && D.delPlugin('plugin:taller/restaurar') !== null);
    check('sin aviso (640×480 no es chica)', !r.aviso);
    check('una sola subida, la base', comfy.subidas.length === 1);
    const grande = await abrir(t, 'plugin:restaurar', poner({ ancho: 3000, alto: 2000 }));
    check('una de 6 MP: ya es grande', grande.status === 409 && /ya es grande para restaurarla fiel/.test(grande.mensaje));
    t.parar();
  });

  await group('Los motivos de «Fiel»', async () => {
    const fila = (cat) => { const { t } = armar(cat); const f = t.plantillas().plantillas.find((p) => p.id === 'plugin:restaurar'); t.parar(); return f; };
    const f = fila(catalogoCon());
    check('la fila: con base, disponible, con su disposición', f.disponible && f.conBase && f.baseImagen === 'requerida' && f.caso === null && f.disposicionDelPlugin === true);
    check('sin los nodos de SeedVR2', fila(catalogoCon({ sin: ['SeedVR2Conditioning'] })).motivo === 'faltan nodos de ComfyUI (SeedVR2 se midió con ComfyUI 0.46)');
    check('sin el peso del modelo', fila(catalogoCon({ unets: [QWEN] })).motivo === `falta el modelo de SeedVR2 (${SEED_DIT})`);
    check('sin el VAE', /seedvr2_ema_vae_fp16/.test(fila(catalogoCon({ vaes: ['qwen_image_2.1_vae_bf16.safetensors'] })).motivo));
    check('sin catálogo', fila(null).motivo === 'ComfyUI no respondió');
    const { t } = armar(catalogoCon({ unets: [QWEN] }));
    const r = await abrir(t, 'plugin:restaurar', poner());
    check('y al abrir, el mismo motivo', r.status === 409 && r.mensaje === `No se puede: falta el modelo de SeedVR2 (${SEED_DIT}).`);
    t.parar();
  });

  await group('«Reparar defectos»: Qwen aunque el de edición sea otro', async () => {
    cfg = config({ modelo_edicion: null, modelo: SDXL });
    const { t } = armar();
    const r = await abrir(t, 'plugin:reparar', poner());
    check('abre con el UNET de Qwen', r.ok && nodo(r.grafo, 'UNETLoader').inputs.unet_name === QWEN);
    check('con el CLIP y el VAE del perfil', nodo(r.grafo, 'CLIPLoader').inputs.clip_name === 'qwen3vl_8b_int8_convrot.safetensors' && nodo(r.grafo, 'VAELoader').inputs.vae_name === 'qwen_image_2.1_vae_bf16.safetensors');
    const enc = nodo(r.grafo, 'TextEncodeQwenImage21');
    check('con la instrucción de S0 y el negativo vacío', enc.inputs.prompt === INSTRUCCION_REPARAR && enc.inputs.negative_prompt === '');
    check('la instrucción no nombra colores', !/sepia|black and white|blanco|monochrome|colori[sz]e/i.test(INSTRUCCION_REPARAR));
    const ks = nodo(r.grafo, 'KSampler').inputs;
    check('el muestreo del perfil y una semilla', ks.steps === 35 && ks.cfg === 5 && ks.sampler_name === 'er_sde' && ks.scheduler === 'simple' && Number.isInteger(ks.seed) && ks.seed > 0);
    check('sin marcadores sueltos ni huecos de LoRA', !JSON.stringify(r.grafo).includes('{{') && !nodo(r.grafo, 'LoraLoaderModelOnly'));
    check('los marcadores de la plantilla son los que se llenan', [...F.marcadoresDe(F.plantillaReparar())].sort().join(',') === 'cfg,clip_1,foto,instruccion,lora_1,lora_1_fuerza,negativo,pasos,sampler,scheduler,semilla,unet,vae');
    check('sin aviso (640×480 no pasa de ~1 MP)', !r.aviso);
    const grande = await abrir(t, 'plugin:reparar', poner({ ancho: 2048, alto: 1536 }));
    check('una de 3,1 MP: abre y avisa que sale en ~1 MP', grande.ok && /deja en ~1 MP/.test(grande.aviso));
    t.parar();
    const fila = (cat) => { const x = armar(cat); const f = x.t.plantillas().plantillas.find((p) => p.id === 'plugin:reparar'); x.t.parar(); return f; };
    check('la fila: caso edición, perfil y modelo de Qwen', (() => { const f = fila(catalogoCon()); return f.disponible && f.caso === 'edicion' && f.perfil === 'qwen-image' && f.modelo === QWEN; })());
    check('sin ningún Qwen', fila(catalogoCon({ unets: [SEED_DIT] })).motivo === 'falta Qwen-Image 2.1');
    check('sin el nodo de Qwen 2.1', fila(catalogoCon({ sin: ['TextEncodeQwenImage21'] })).motivo === 'falta Qwen-Image 2.1 (faltan nodos de ComfyUI)');
    check('sin su CLIP', fila(catalogoCon({ clips: [] })).motivo === 'falta Qwen-Image 2.1');
    // Impl R1 F3 — Un perfil propio de la familia que no carga como UNET o no nombra CLIP y VAE no sirve.
    const propio = (carga) => { const q = A.defectos(); return { ...config({ perfil_de: { [QWEN]: 'qwen-roto' } }), perfiles_propios: { 'qwen-roto': { id: 'qwen-roto', nombre: 'roto', plantillas: 'qwen-image', carga, prompt: { estilo: 'natural', reglas: '', tope: 1500, negativo: 'opcional', negativoPorDefecto: '', pesos: false }, muestreo: { pasos: 35, cfg: 5, guia: null, sampler: 'er_sde', scheduler: 'simple', fuerza: 0.6, fuerzaRetoque: 0.9 }, medidas: { '1:1': [1024, 1024] }, casos: ['edicion'] } } }; };
    cfg = propio({ tipo: 'checkpoint' });
    const roto = fila(catalogoCon({ unets: [QWEN] }));
    check('un perfil propio de Qwen sin CLIP ni VAE: falta Qwen-Image 2.1', roto.motivo === 'falta Qwen-Image 2.1', JSON.stringify(roto));
    cfg = config();
    cfg = config({ modelo_edicion: 'otro-qwen-image.safetensors' });
    check('el orden: primero el de edición si es Qwen', fila(catalogoCon({ unets: [QWEN, 'otro-qwen-image.safetensors'] })).modelo === 'otro-qwen-image.safetensors');
    cfg = config();
  });

  await group('Una foto del disco', async () => {
    const x = armar();
    const antes = sesiones().length;
    const j = await delDisco(x.t, 'plugin:restaurar', foto('vieja.jpg', jpeg(640, 480)));
    check('un JPEG abre, al doble', j.ok && nodo(j.grafo, 'ImageScale').inputs.width === 1280);
    const s = x.t.estado(j.sesion);
    check('sin número ni alma de base', s.origen.num === null && s.origen.alma === undefined);
    const copias = fs.readdirSync(path.join(raiz, 'taller', 'sesiones', j.sesion)).filter((f) => f.startsWith('input-'));
    check('la copia queda en la sesión, como input-…', copias.length === 1 && /^input-[a-z0-9]{16}\.jpg$/.test(copias[0]));
    check('y es la que se sube', x.comfy.subidas.at(-1).equals(jpeg(640, 480)));
    check('un PNG y un WebP también', (await delDisco(x.t, 'plugin:reparar', foto('a.png', png(300)))).ok && (await delDisco(x.t, 'plugin:restaurar', foto('b.webp', webp(640, 480)))).ok);
    const no = async (pedido, re, st) => { const r = await x.t.abrir({ alma: 'alya', ventana, plantilla: 'plugin:restaurar', ...pedido }); return r.ok === false && (!st || r.status === st) && re.test(r.mensaje); };
    check('que no existe', await no({ archivo: { ruta: path.join(raiz, 'fotos', 'no.jpg') } }, /No encontré/, 404));
    check('que no es imagen', await no({ archivo: { ruta: foto('falsa.jpg', Buffer.from('esto no es una imagen, aunque se llame jpg')) } }, /JPEG, PNG o WebP/, 400));
    check('de más de 20 MB', await no({ archivo: { ruta: foto('enorme.png', Buffer.alloc(21 * 1024 * 1024)) } }, /más de 20 MB/, 413));
    check('con ..', await no({ archivo: { ruta: path.join(raiz, 'fotos', '..', 'fotos', 'vieja.jpg').replace(/fotos[\\/]vieja/, '..\\fotos\\vieja') } }, /\.\./, 400) || await no({ archivo: { ruta: `${raiz}\\fotos\\..\\fotos\\vieja.jpg` } }, /\.\./, 400));
    check('relativa', await no({ archivo: { ruta: 'fotos/vieja.jpg' } }, /absoluta/, 400));
    check('de red', await no({ archivo: { ruta: '\\\\servidor\\fotos\\vieja.jpg' } }, /esta máquina/, 400));
    check('de otra extensión', await no({ archivo: { ruta: foto('vieja.gif', png()) } }, /JPG, PNG o WebP/, 400));
    check('con campos de más', await no({ archivo: { ruta: foto('c.jpg', jpeg(64, 64)), otra: 1 } }, /\{ ruta \}/, 400));
    check('base y archivo juntos', await no({ base: poner().ref, archivo: { ruta: foto('d.jpg', jpeg(64, 64)) } }, /uno solo/, 400));
    check('archivo con otra plantilla', (await x.t.abrir({ alma: 'alya', ventana, plantilla: 'plugin:ampliar', archivo: { ruta: foto('e.jpg', jpeg(64, 64)) } })).status === 400);
    check('ninguno de los dos', (await x.t.abrir({ alma: 'alya', ventana, plantilla: 'plugin:restaurar' })).status === 400);
    // deny_paths: la ruta, y la real (por un enlace a una carpeta denegada).
    cfg = config({}, {}, ['privadas/**']);
    const privada = foto('secreta.jpg', jpeg(640, 480), 'privadas');
    check('dentro de deny_paths', await no({ archivo: { ruta: privada } }, /deny_paths/, 403));
    let enlace = null;
    try { enlace = path.join(raiz, 'fotos', 'atajo'); fs.symlinkSync(path.join(raiz, 'privadas'), enlace, 'junction'); } catch { enlace = null; }
    // Impl R1 F2 — Sin el enlace, el check falla: no pasa en silencio.
    check('por un enlace a una carpeta denegada', enlace !== null && await no({ archivo: { ruta: path.join(enlace, 'secreta.jpg') } }, /deny_paths/, 403), enlace ? '' : 'no se pudo crear el enlace');
    // Sin la política (la config no la trae), no se lee el disco.
    cfg = { ...A.defectos() };
    check('sin deny_paths en la config, no', await no({ archivo: { ruta: foto('f.jpg', jpeg(640, 480)) } }, /política de lectura/, 409));
    cfg = config();
    const fallidas = sesiones().length;
    check('lo que no abrió no deja carpetas', fallidas === antes + 3);
    // Impl R1 F1 — Una que falla con la copia ya escrita (ya es grande): la carpeta se borra.
    const grande = await delDisco(x.t, 'plugin:restaurar', foto('escaneo.jpg', jpeg(3000, 2000)));
    check('una que falla después de copiarla tampoco deja carpeta', grande.status === 409 && /ya es grande/.test(grande.mensaje) && sesiones().length === fallidas);
    x.t.parar();
  });

  await group('Fotos chicas: aviso y marca de recreación', async () => {
    const x = armar();
    const r = await delDisco(x.t, 'plugin:restaurar', foto('nokia.jpg', jpeg(80, 96)));
    check('80×96 abre con el aviso, a 2x', r.ok && /Esta foto mide 80×96/.test(r.aviso) && /recreación/.test(r.aviso) && nodo(r.grafo, 'ImageScale').inputs.width === 160);
    const q = await quedarse(x, r, 'alya');
    check('al quedársela: recreación y de un archivo, de afuera, sin número de base', q.e.recreacion === true && q.e.deArchivo === true && q.e.externo === true && q.e.baseNum === null && q.e.prompt === '');
    const rep = await delDisco(x.t, 'plugin:reparar', foto('nokia2.jpg', jpeg(80, 96)));
    const q2 = await quedarse(x, rep, 'alya');
    check('reparar también avisa y marca; es una edición con su instrucción', /Esta foto mide/.test(rep.aviso) && q2.e.recreacion === true && q2.e.caso === 'edicion' && q2.e.instruccion === INSTRUCCION_REPARAR);
    const borde = await delDisco(x.t, 'plugin:restaurar', foto('borde.jpg', jpeg(200, 300)));
    check('en el umbral justo (200), no avisa', borde.ok && !borde.aviso);
    cfg = config({}, { restaurar_umbral_px: 0 });
    const nunca = await delDisco(x.t, 'plugin:restaurar', foto('nokia3.jpg', jpeg(80, 96)));
    const q3 = await quedarse(x, nunca, 'alya');
    check('con umbral 0, ni aviso ni marca', nunca.ok && !nunca.aviso && q3.e.recreacion === undefined);
    cfg = config({}, { restaurar_umbral_px: 1000 });
    check('con umbral 1000, una de 640×480 avisa', /mide 640×480/.test((await abrir(x.t, 'plugin:restaurar', poner())).aviso));
    cfg = config();
    // La galería expone las dos marcas.
    const gal = crearGaleria({ cola: null, leerConfig: () => cfg, registro: { tarea: () => null }, env: process.env });
    const lista = gal.listar({ alma: 'alya', limite: 100 });
    const fila = lista.ok ? lista.imagenes.find((i) => i.tareaId === q.tareaId) : null;
    check('la galería dice recreacion y deArchivo', Boolean(fila) && fila.recreacion === true && fila.deArchivo === true, JSON.stringify(lista).slice(0, 200));
    const normal = lista.ok ? lista.imagenes.find((i) => i.origen !== 'taller') : null;
    check('y en una común, false', Boolean(normal) && normal.recreacion === false && normal.deArchivo === false);
    x.t.parar();
  });

  await group('Quedarse una restaurada de la galería', async () => {
    const x = armar();
    const base = poner({ prompt: 'grandma in the garden', negativo: 'blur' });
    const r = await abrir(x.t, 'plugin:restaurar', base);
    const q = await quedarse(x, r, 'alya');
    check('como una ampliada: su prompt, partió de la suya, sin caso ni marcas', q.e.prompt === 'grandma in the garden' && q.e.baseNum === base.num && q.e.caso === null && q.e.externo === false && q.e.recreacion === undefined && q.e.deArchivo === undefined);
    const deAfuera = poner({ externo: true });
    const r2 = await abrir(x.t, 'plugin:restaurar', deAfuera);
    check('desde una de afuera, sigue siendo de afuera', (await quedarse(x, r2, 'alya')).e.externo === true);
    x.t.parar();
  });

  await group('El umbral en Ajustes', () => {
    const n = A.normalizar({ taller: { restaurar_umbral_px: 120 } });
    check('se lee', n.imagenes.taller.restaurar_umbral_px === 120 && !n.avisos.length);
    check('por defecto, 200', A.normalizar({}).imagenes.taller.restaurar_umbral_px === 200);
    const mal = A.normalizar({ taller: { restaurar_umbral_px: 5000 } });
    check('fuera de rango: el de siempre, con aviso', mal.imagenes.taller.restaurar_umbral_px === 200 && mal.avisos.some((a) => a.includes('restaurar_umbral_px')));
    const datos = A.aplicarImagenes({}, { taller: { restaurar_umbral_px: 0 } });
    const crudo = datos.imagenes || {};
    check('se guarda el 0', crudo.taller && crudo.taller.restaurar_umbral_px === 0, JSON.stringify(datos));
    let tiro = null;
    try { A.aplicarImagenes({}, { taller: { restaurar_umbral_px: 2001 } }); } catch (e) { tiro = e; }
    check('2001 no', tiro && /restaurar_umbral_px/.test(tiro.campo || ''));
    let tiro2 = null;
    try { A.aplicarImagenes({}, { taller: { restaurar_umbral_px: 1.5 } }); } catch (e) { tiro2 = e; }
    check('1,5 no', Boolean(tiro2));
    const vuelta = ajustesV2.ajustesV2({ imagenes: { taller: crudo.taller } }).imagenes.taller;
    check('la API v2 lo devuelve (ida y vuelta)', vuelta.restaurar_umbral_px === 0);
    check('y sin dato, 200', ajustesV2.ajustesV2({ imagenes: {} }).imagenes.taller.restaurar_umbral_px === 200);
  });

  await group('La biblioteca, la capacidad y el contrato', () => {
    check('las claves valen en la biblioteca', claveValida('plugin:restaurar') && claveValida('plugin:reparar') && !claveValida('plugin:restaurarla'));
    check('PLANTILLAS_TALLER no cambia', JSON.stringify(F.PLANTILLAS_TALLER) === '["retoque-a-mano"]');
    const caps = capacidadesV2({ leerConfig: () => cfg });
    check('tallerRestaurar, válida en el contrato', caps.capacidades.tallerRestaurar === true && esquema.validar(esquema.cargarContrato(), 'capacidades', caps).length === 0);
  });

  fs.rmSync(raiz, { recursive: true, force: true });
  process.exit(report() ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
