/**
 * FEAT-243 S3 — El taller a partir de una imagen: «Ampliar» (la plantilla, el tamaño con su tope, el modelo, los motivos y lo
 * que se guarda), «Variación» con el prompt de la escena, y «partió de la #N» solo en la misma alma.
 *
 * Sin red y sin ComfyUI: un ComfyUI falso con su historial y sus archivos.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat243-'));
process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(raiz, 'datos');
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
process.env.LAGRANGE_COMFYUI_DIR = path.join(raiz, 'comfyui');
process.env.LAGRANGE_TALLER_DIR = path.join(raiz, 'taller');
process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '1234567890:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
for (const d of ['datos/adjuntos', 'almas/alya', 'almas/bananero']) fs.mkdirSync(path.join(raiz, d), { recursive: true });

const { check, group, report } = require('./lib/assert');
const importar = (rel) => import(pathToFileURL(path.join(__dirname, '..', rel)).href);
const indice = require('../mcp-server/imagenes/indice.js');
const A = require('../mcp-server/lib/ajustes-imagenes.js');
const F = require('../mcp-server/imagenes/flujos.js');
const D = require('../mcp-server/imagenes/disposicion.js');
const catalogo = require('../mcp-server/imagenes/catalogo.js');
const sondaVision = require('../mcp-server/imagenes/sonda-vision.js');

const MODELO = 'sd_xl_base_1.0.safetensors';
let tono = 0;
const png = () => sondaVision.pngSolido(8, [tono++ % 250, 70, 120]);
const config = (comfy = {}) => { const d = A.defectos(); return { ...d, comfyui: { ...d.comfyui, ...comfy } }; };
const ventana = 'v-aaaaaaaaaaaaaaaa';

function catalogoCon({ upscalers = ['4x-UltraSharp.safetensors', 'RealESRGAN_x2.pth'], sin = [] } = {}) {
  const clases = new Set(['PreviewImage']);
  for (const f of ['sdxl/nueva', 'sdxl/variacion', 'sdxl/retoque-a-mano', 'taller/ampliar']) for (const n of Object.values(JSON.parse(fs.readFileSync(path.join(F.DIR_PLANTILLAS, `${f}.json`), 'utf8')))) clases.add(n.class_type);
  const info = Object.fromEntries([...clases].filter((c) => !sin.includes(c)).map((c) => [c, { input: { required: {} } }]));
  info.CheckpointLoaderSimple.input.required.ckpt_name = [[MODELO]];
  if (info.UpscaleModelLoader) info.UpscaleModelLoader.input.required.model_name = ['COMBO', { options: upscalers }];
  return catalogo.leerObjectInfo(info);
}

function comfyFalso() {
  const c = { historia: {}, archivos: new Map(), n: 0 };
  c.fetch = async (url, op = {}) => {
    const u = new URL(url);
    const json = (v) => ({ ok: true, status: 200, json: async () => v });
    if (u.pathname === '/upload/image') {
      const nombre = `subida-${c.n++}.png`;
      c.archivos.set(`input//${nombre}`, Buffer.from(await op.body.get('image').arrayBuffer()));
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
  const { crearTaller, medidaAmpliada, TOPE_AREA_AMPLIAR } = await importar('telegram-bridge/imagenes/taller.js');
  const { crearColaImagenes } = await importar('telegram-bridge/imagenes-cola.js');
  const { claveValida } = await importar('telegram-bridge/imagenes/biblioteca.js');
  const esquema = await importar('telegram-bridge/web/v2/esquema.js');
  const { capacidadesV2 } = await importar('telegram-bridge/bot.js');

  let cfg = config();
  let nImg = 0;
  const poner = (extra = {}, clave = 'alya') => {
    const id = `t_img${String(nImg++).padStart(4, '0')}`;
    const archivo = path.join(indice.dirImagenes(clave), `${id}-1-1.png`);
    fs.mkdirSync(path.dirname(archivo), { recursive: true });
    const bytes = png();
    fs.writeFileSync(archivo, bytes);
    const num = extra.num || indice.tomarNumero(clave);
    indice.actualizar(clave, id, 1, () => ({
      archivo, tipo: 'image/png', lista: true, intento: 1, externo: false, sha256: indice.sha256(bytes), prompt: 'a lighthouse', negativo: 'blurry', caso: 'nueva', perfil: 'sdxl', proveedor: 'comfyui',
      modelo: MODELO, ancho: 1024, alto: 1344, semilla: 7, creada: new Date().toISOString(), baseNum: null, ...extra, num
    }));
    return { id, num, ref: { alma: clave, tareaId: id, n: 1, intento: 1 } };
  };
  const registro = { tarea: () => null, actualizar: () => null };
  const cola = crearColaImagenes({ registro, proveedor: () => null, leerConfig: () => cfg, log: () => {}, env: process.env, dirAdjuntos: () => path.join(raiz, 'datos', 'adjuntos') });
  const armar = (cat = catalogoCon()) => {
    const comfy = comfyFalso();
    const t = crearTaller({
      leerConfig: () => cfg, proceso: { comprobar: async () => 'ok', levantar: () => null, estado: async () => ({}), anotarUso: () => {} }, dirAdjuntos: () => path.join(raiz, 'datos', 'adjuntos'), fetchImpl: comfy.fetch,
      catalogoDe: () => cat, cola: { podar: () => {}, invalidarMapas: () => {}, referenciaDe: (c, e) => cola.referenciaDe(c, e) }, tiempos: { vuelta: 1e9, levantar: 50 }
    });
    return { t, comfy };
  };
  const abrir = (t, plantilla, base, alma = 'alya') => t.abrir({ alma, ventana, plantilla, base: base.ref });
  const nodo = (g, clase) => Object.values(g).find((n) => n.class_type === clase);
  const textos = (g) => Object.values(g).filter((n) => n.class_type === 'CLIPTextEncode').map((n) => n.inputs.text);
  /** Corre la sesión, se queda con lo que salió en `alma` y devuelve su entrada del índice. */
  let nPid = 0;
  const quedarse = async ({ t, comfy }, r, alma, grafo = r.grafo) => {
    comfy.correr(`p${nPid++}`, grafo, r.sesion);
    await t._vuelta();
    const img = t.estado(r.sesion).imagenes.find((i) => i.estado === 'lista');
    const q = await t.quedar(r.sesion, img.id, { alma });
    return { ...q, e: indice.leer(alma, q.tareaId, 1), ref: { alma, tareaId: q.tareaId, n: 1, intento: 1 } };
  };

  await group('La medida: al doble, con el tope por peso', () => {
    const m = (a, b) => medidaAmpliada(a, b);
    check('1024×1344: al doble', JSON.stringify(m(1024, 1344)) === '{"ancho":2048,"alto":2688}');
    check('1536×2048 (la más grande de hoy): al doble', JSON.stringify(m(1536, 2048)) === '{"ancho":3072,"alto":4096}');
    const g = m(2560, 2560);
    check('2560²: la escala que entra, con su proporción', g.ancho === g.alto && g.ancho > 2560 * 1.25 && g.ancho * g.alto <= TOPE_AREA_AMPLIAR);
    check('3000²: ya es grande', m(3000, 3000) === null);
    check('ningún lado pasa de 16384', m(10000, 200).ancho <= 16384);
  });

  await group('Abrir «Ampliar»', async () => {
    const { t } = armar();
    const base = poner();
    const r = await abrir(t, 'plugin:ampliar', base);
    check('abre con la base subida y el doble escrito', r.ok && /^subida-/.test(nodo(r.grafo, 'LoadImage').inputs.image) && nodo(r.grafo, 'ImageScale').inputs.width === 2048 && nodo(r.grafo, 'ImageScale').inputs.height === 2688);
    check('sin marcadores sueltos, y a la carpeta de la sesión', !JSON.stringify(r.grafo).includes('{{') && nodo(r.grafo, 'SaveImage').inputs.filename_prefix === `lagrange-taller/${r.sesion}/img`);
    check('el primer modelo que tiene ComfyUI', nodo(r.grafo, 'UpscaleModelLoader').inputs.model_name === '4x-UltraSharp.safetensors');
    check('con su disposición', r.disposicion && r.disposicion.clave === 'plugin:taller/ampliar' && Boolean(r.disposicion.delPlugin) && D.delPlugin('plugin:taller/ampliar') !== null);
    const o = t.estado(r.sesion);
    check('el origen dice el número y el alma; nada privado sale', o.origen.num === base.num && o.origen.alma === 'alya' && !JSON.stringify(o).includes('lighthouse'));
    check('sin base: 400', (await t.abrir({ alma: 'alya', ventana, plantilla: 'plugin:ampliar' })).status === 400);
    const sinMedidas = await abrir(t, 'plugin:ampliar', poner({ ancho: null, alto: null }));
    check('sin medidas en el índice, las del archivo (8×8)', sinMedidas.ok && nodo(sinMedidas.grafo, 'ImageScale').inputs.width === 16);
    const grande = await abrir(t, 'plugin:ampliar', poner({ ancho: 3000, alto: 3000 }));
    check('una que ya es grande lo dice', grande.status === 409 && /ya es grande/.test(grande.mensaje));
    check('una de otro proveedor también', (await abrir(t, 'plugin:ampliar', poner({ proveedor: 'agy', perfil: null, modelo: null }))).ok);
    t.parar();
  });

  await group('El modelo y los motivos', async () => {
    const modeloCon = async (comfy, extra) => { cfg = config(comfy); const { t } = armar(); const r = await abrir(t, 'plugin:ampliar', poner(extra)); t.parar(); cfg = config(); return nodo(r.grafo, 'UpscaleModelLoader').inputs.model_name; };
    check('el de la segunda pasada del perfil que la hizo', await modeloCon({ hires_modelo_de: { sdxl: 'RealESRGAN_x2.pth' } }) === 'RealESRGAN_x2.pth');
    check('el de otro perfil no', await modeloCon({ hires_modelo_de: { sdxl: 'RealESRGAN_x2.pth' } }, { perfil: 'flux' }) === '4x-UltraSharp.safetensors');
    check('uno que ya no está instalado cuenta como no elegido', await modeloCon({ hires_modelo_de: { sdxl: 'borrado.pth' } }) === '4x-UltraSharp.safetensors');
    const fila = (cat) => { const { t } = armar(cat); const f = t.plantillas().plantillas.find((p) => p.id === 'plugin:ampliar'); t.parar(); return f; };
    const f = fila(catalogoCon());
    check('la fila: con base, disponible y con su disposición', f.disponible && f.conBase && f.baseImagen === 'requerida' && f.caso === null && f.disposicionDelPlugin === true);
    check('sin modelos', fila(catalogoCon({ upscalers: [] })).motivo === 'falta un modelo de ampliado (carpeta upscale_models)');
    check('sin los nodos', fila(catalogoCon({ sin: ['ImageUpscaleWithModel'] })).motivo === 'faltan nodos de ComfyUI');
    check('sin catálogo', fila(null).motivo === 'ComfyUI no respondió');
    const { t } = armar(catalogoCon({ upscalers: [] }));
    const r = await abrir(t, 'plugin:ampliar', poner());
    check('y al abrir, el mismo motivo', r.status === 409 && r.mensaje === 'No se puede: falta un modelo de ampliado (carpeta upscale_models).');
    t.parar();
    cfg = config({ perfil: 'flux' });
    const { t: t2 } = armar();
    check('no hace falta un perfil SDXL', (await abrir(t2, 'plugin:ampliar', poner())).ok);
    t2.parar(); cfg = config();
  });

  await group('«Variación» abre con el prompt de la escena', async () => {
    const { t } = armar();
    const nueva = poner({ prompt: 'a knight with wings', negativo: 'lowres' });
    const v = await abrir(t, 'plugin:variacion', nueva);
    check('de una nueva: su prompt y su negativo, sin aviso', textos(v.grafo).some((x) => x.includes('a knight with wings')) && textos(v.grafo).some((x) => x.includes('lowres')) && !v.aviso);
    const edicion = poner({ caso: 'edicion', prompt: 'remove it', instruccion: 'remove the wings', negativo: 'feathers', baseNum: nueva.num });
    const ve = await abrir(t, 'plugin:variacion', edicion);
    check('de una edición: el de la original, con su negativo', textos(ve.grafo).some((x) => x.includes('a knight with wings')) && textos(ve.grafo).some((x) => x.includes('lowres')) && !textos(ve.grafo).some((x) => /remove|feathers/.test(x)));
    check('y el cambio, en el aviso', ve.aviso === `El prompt es el de la #${nueva.num}. Después se le cambió: remove the wings. Ajustalo.`);
    const deOtra = await abrir(t, 'plugin:variacion', edicion, 'bananero');
    check('en una sesión de otra alma, sin nombrar el número (F2)', /^El prompt es el de la original\. /.test(deOtra.aviso));
    const larga = await abrir(t, 'plugin:variacion', poner({ caso: 'edicion', instruccion: 'x'.repeat(2000), baseNum: nueva.num }));
    check('el aviso se corta', larga.aviso.length < 400 && larga.aviso.includes('…'));
    const palabras = await abrir(t, 'plugin:variacion', poner({ caso: 'edicion', instruccion: 'make the night darker, '.repeat(20), baseNum: nueva.num }));
    check('y en una palabra entera', /darker…|night…|make…|the…/.test(palabras.aviso) && !/,…/.test(palabras.aviso), palabras.aviso.slice(-40));
    const afuera = await abrir(t, 'plugin:variacion', poner({ externo: true, prompt: 'de afuera' }));
    check('de una de afuera: vacía, como antes', afuera.ok && !textos(afuera.grafo).some((x) => x.includes('de afuera')) && !afuera.aviso);
    const mano = await abrir(t, 'plugin:retoque-a-mano', nueva);
    check('las demás siguen vacías', mano.ok && !textos(mano.grafo).some((x) => x.includes('a knight')));
    t.parar();
  });

  await group('Quedarse una ampliada', async () => {
    const x = armar();
    const nueva = poner({ prompt: 'a red house', negativo: 'fog' });
    const edicion = poner({ caso: 'edicion', prompt: 'make it blue', instruccion: 'paint it blue', negativo: '', baseNum: nueva.num });
    const r = await abrir(x.t, 'plugin:ampliar', edicion);
    const q = await quedarse(x, r, 'alya');
    check('en la misma alma: partió de la suya, con su prompt y sin caso', q.e.baseNum === edicion.num && q.e.prompt === 'make it blue' && q.e.caso === null && q.e.origen === 'taller' && q.e.externo === false);
    const v = await abrir(x.t, 'plugin:variacion', q);
    check('y una variación de ella trae la escena y el cambio', textos(v.grafo).some((y) => y.includes('a red house')) && v.aviso === `El prompt es el de la #${nueva.num}. Después se le cambió: paint it blue. Ajustalo.`);
    const r2 = await abrir(x.t, 'plugin:ampliar', edicion);
    const q2 = await quedarse(x, r2, 'bananero');
    check('en otra alma: sin «partió de»', q2.e.baseNum === null && q2.e.prompt === 'make it blue');
    const v2 = await abrir(x.t, 'plugin:variacion', q2, 'bananero');
    check('y conserva la escena, sin nombrar un número de otra', textos(v2.grafo).some((y) => y.includes('a red house')) && /^El prompt es el de la original\. /.test(v2.aviso));
    // En esa ventana se hizo otra cosa: un flujo con su propio prompt, o con otra imagen.
    const r3 = await abrir(x.t, 'plugin:ampliar', nueva);
    const otro = { ...r3.grafo, 3: { class_type: 'KSampler', inputs: { positive: ['6', 0], seed: 5 } }, 6: { class_type: 'CLIPTextEncode', inputs: { text: 'a whale' } } };
    const q3 = await quedarse(x, r3, 'alya', otro);
    check('con un prompt propio, el suyo', q3.e.prompt === 'a whale' && !q3.e.referencia);
    const r4 = await abrir(x.t, 'plugin:ampliar', nueva);
    const id = Object.keys(r4.grafo).find((k) => r4.grafo[k].class_type === 'LoadImage');
    const q4 = await quedarse(x, r4, 'alya', { ...r4.grafo, [id]: { class_type: 'LoadImage', inputs: { image: 'otra.png' } } });
    check('con otra imagen cargada, no lleva el prompt de la base', q4.e.prompt === '' && !q4.e.referencia && q4.e.externo === true);
    // Auditoría S3a F1 — Con una base de afuera pasa lo mismo: lo decide qué imagen cargó la corrida, no si es de afuera.
    const deAfuera = poner({ externo: true, prompt: 'from outside' });
    const r5 = await abrir(x.t, 'plugin:ampliar', deAfuera);
    const q5 = await quedarse(x, r5, 'alya');
    check('una de afuera: con su prompt, sigue siendo de afuera y sin referencia', q5.e.prompt === 'from outside' && q5.e.externo === true && !q5.e.referencia && q5.e.baseNum === deAfuera.num);
    const r6 = await abrir(x.t, 'plugin:ampliar', deAfuera);
    const id6 = Object.keys(r6.grafo).find((k) => r6.grafo[k].class_type === 'LoadImage');
    const q6 = await quedarse(x, r6, 'alya', { ...r6.grafo, [id6]: { class_type: 'LoadImage', inputs: { image: 'otra.png' } } });
    check('una de afuera con otra imagen cargada: sin el prompt de la base', q6.e.prompt === '');
    x.t.parar();
  });

  await group('«Partió de la #N» solo en la misma alma, con las dos formas', async () => {
    const x = armar();
    const base = poner();
    const numDe = async (pedido, alma) => (await quedarse(x, await x.t.abrir({ alma: 'alya', ventana, ...pedido }), alma)).e.baseNum;
    check('plantilla, misma alma', await numDe({ plantilla: 'plugin:variacion', base: base.ref }, 'alya') === base.num);
    check('plantilla, otra alma', await numDe({ plantilla: 'plugin:variacion', base: base.ref }, 'bananero') === null);
    check('desde, misma alma', await numDe({ desde: base.ref }, 'alya') === base.num);
    check('desde, otra alma', await numDe({ desde: base.ref }, 'bananero') === null);
    x.t.parar();
  });

  await group('La biblioteca, la capacidad y el contrato', () => {
    check('la clave vale en la biblioteca', claveValida('plugin:ampliar') && !claveValida('plugin:otra'));
    const caps = capacidadesV2({ leerConfig: () => cfg });
    check('tallerAmpliar, válida en el contrato', caps.capacidades.tallerAmpliar === true && esquema.validar(esquema.cargarContrato(), 'capacidades', caps).length === 0);
  });

  fs.rmSync(raiz, { recursive: true, force: true });
  process.exit(report() ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
