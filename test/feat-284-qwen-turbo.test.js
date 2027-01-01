/**
 * FEAT-284 S1 — Turbo para Qwen-Image 2.1 v0.2. La regla principal: nunca salen los pasos de la receta sin su LoRA en el
 * grafo, ni el LoRA con los pasos del perfil. La tabla de combinaciones, los huecos, el negativo, el refinador, la cola,
 * el taller («abrir», los preparados y «Reparar»), los ajustes y el inventario.
 *
 * Sin red, sin agy y sin ComfyUI.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat284-'));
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
const P = require('../mcp-server/imagenes/perfiles.js');
const F = require('../mcp-server/imagenes/flujos.js');
const C = require('../mcp-server/imagenes/casos.js');
const R = require('../mcp-server/imagenes/refinador.js');
const T = require('../mcp-server/imagenes/turbo.js');
const catalogos = require('../mcp-server/imagenes/catalogo.js');
const sondaVision = require('../mcp-server/imagenes/sonda-vision.js');
const { grupoImagenes } = require('../mcp-server/inventario/imagenes.js');

const V1 = 'qwen-image-2.1-step90000-INT8-ConvRot-comfy.safetensors';
const V2 = 'qwen-image-2.1-omni-v0.2-INT8-ConvRot-comfy.safetensors';
const SDXL = 'sd_xl_base_1.0.safetensors';
const WAI = 'WAI-Nsfw-Illustrious-17.safetensors';
const TURBO = T.RECETA.archivo;
const LORAS = ['uno', 'dos', 'tres', 'cuatro'].map((k) => ({ archivo: `${k}.safetensors`, clave: k, familias: ['qwen-image'], fuerza: 0.7, activo: true }));
const COMO_COMUN = { archivo: TURBO, clave: 'turbo a mano', familias: ['qwen-image'], fuerza: 1, activo: true };
const auto = { manual: () => false, desdeFoto: true };
const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hasta = async (cond, ms = 3000) => { const fin = Date.now() + ms; while (Date.now() < fin) { if (cond()) return true; await new Promise((r) => setTimeout(r, 5)); } return cond(); };
const config = (comfy = {}, extra = {}) => { const d = A.defectos(); return { ...d, orden: ['comfyui'], alma_la_ve: false, ...extra, comfyui: { ...d.comfyui, modelo: V2, modelo_edicion: V2, retoque: 'qwen', mascara: 'florence2', ...comfy } }; };

const DEL_PLUGIN = ['sdxl/nueva', 'sdxl/variacion', 'qwen-image/nueva', 'qwen-image/edicion', 'qwen-image/retoque-florence2', 'qwen-image/retoque-sam2', 'taller/reparar'];
const plantilla = (f) => JSON.parse(fs.readFileSync(path.join(F.DIR_PLANTILLAS, `${f}.json`), 'utf8'));
function infoCon({ loras = [TURBO, ...LORAS.map((l) => l.archivo)], unets = [V1, V2], sin = [] } = {}) {
  const clases = new Set(['PreviewImage', 'DualCLIPLoader', 'CLIPLoader', 'CLIPTextEncode', 'EmptySD3LatentImage']);
  for (const f of DEL_PLUGIN) for (const n of Object.values(plantilla(f))) clases.add(n.class_type);
  const info = Object.fromEntries([...clases].filter((c) => !sin.includes(c)).map((c) => [c, { input: { required: {} } }]));
  const pon = (clase, k, v) => { if (info[clase]) info[clase].input.required[k] = [v]; };
  pon('CheckpointLoaderSimple', 'ckpt_name', [SDXL, WAI]);
  pon('UNETLoader', 'unet_name', unets);
  pon('VAELoader', 'vae_name', ['qwen_image_2.1_vae_bf16.safetensors']);
  pon('DualCLIPLoader', 'clip_name1', ['qwen3vl_8b_int8_convrot.safetensors']);
  pon('LoraLoaderModelOnly', 'lora_name', loras);
  return info;
}
const catalogoCon = (o) => catalogos.leerObjectInfo(infoCon(o));
const CON = catalogoCon();
const SIN = catalogoCon({ loras: LORAS.map((l) => l.archivo) });
const QWEN = P.PERFILES.get('qwen-image');
const nodo = (g, clase) => Object.values(g).find((n) => n.class_type === clase);

async function main() {
  const { armarPedido, lineaDeImagen } = await importar('telegram-bridge/imagenes/comfyui.js');
  const { crearColaImagenes, camposDeImagen } = await importar('telegram-bridge/imagenes-cola.js');
  const { crearTaller } = await importar('telegram-bridge/imagenes/taller.js');
  const tareas = await importar('telegram-bridge/tareas.js');
  const { ajustesV2 } = await importar('telegram-bridge/web/v2/ajustes.js');
  const final = (p) => F.aplicarMarcadores(p.armado, { ...p.datos, foto: 'base.png' });
  /** ¿Con Turbo, sin Turbo, o la receta partida? Mira solo el grafo final. */
  const como = (g) => {
    const ks = nodo(g, 'KSampler').inputs;
    const loras = Object.values(g).filter((n) => n.class_type === 'LoraLoaderModelOnly').map((n) => n.inputs.lora_name);
    const conLora = loras.includes(TURBO);
    if (conLora && ks.steps === 8 && ks.cfg === 1) return 'turbo';
    if (!conLora && ks.steps === 35 && ks.cfg === 5) return 'perfil';
    return `partida: ${ks.steps} pasos, cfg ${ks.cfg}, loras ${loras.join()}`;
  };
  const armar = (cfg, caso, { catalogo = CON, alArmar = catalogo, modelo = V2, loras = [], ...op } = {}) => {
    const e = C.estadoComfyui(cfg, caso, catalogo, { modelo });
    return armarPedido({ seccion: cfg, caso, modelo: e.modelo, perfil: e.perfil, catalogo: alArmar, turbo: e.turbo, loras, pedido: { prompt: 'a cat', negativo: 'blur', instruccion: 'make it red', zona: 'the shirt', ancho: 1024, alto: 1024, semilla: 7 }, ...op });
  };

  await group('La regla principal: la receta y el LoRA, juntos o ninguno', () => {
    const propio = path.join(raiz, 'propio.json');
    fs.writeFileSync(propio, JSON.stringify(F.puentear(plantilla('qwen-image/edicion'), ['101', '102', '103', '104'], 0)));
    const mal = [];
    let conTurbo = 0;
    for (const clave of [true, false, undefined]) for (const modelo of [V1, V2]) for (const [nc, catalogo] of [['con', CON], ['sin', SIN], ['nada', null]]) for (const [na, alArmar] of [['con', CON], ['sin', SIN], ['nada', null]]) for (const flujo of ['plugin', 'propio']) for (const caso of ['nueva', 'edicion', 'retoque']) for (const loras of [[], LORAS, [COMO_COMUN]]) {
      if (flujo === 'propio' && caso !== 'edicion') continue;
      const cfg = config({ modelo, modelo_edicion: modelo, qwen_turbo: clave, ...(flujo === 'propio' ? { flujos: { 'qwen-image': { edicion: { archivo: propio, salida: null } } } } : {}) });
      const p = armar(cfg, caso, { catalogo, alArmar, modelo, loras });
      const nombre = `${clave}/${modelo === V2 ? 'v0.2' : 'v0.1'}/${nc}→${na}/${flujo}/${caso}/${loras.length}`;
      if (!p.ok) { mal.push(`${nombre}: ${p.codigo} ${p.detalle || ''}`); continue; }
      // Elegida sin catálogo nunca va; con uno, hace falta que el LoRA siga al armar (o que no se sepa).
      const espera = clave !== false && modelo === V2 && nc === 'con' && na !== 'sin' && flujo === 'plugin' ? 'turbo' : 'perfil';
      const sale = como(final(p));
      if (espera === 'turbo') conTurbo++;
      if (sale !== espera || Boolean(p.turbo) !== (espera === 'turbo')) mal.push(`${nombre}: ${sale}, esperaba ${espera}`);
    }
    check('la tabla entera', mal.length === 0, mal.slice(0, 6).join(' | '));
    check('y la tabla tiene de los dos', conTurbo > 10, String(conTurbo));
    const elegido = { ...F.resolverFlujo(config(), QWEN, 'nueva'), elegido: true, nombre: 'Mía' };
    const e = armar(config(), 'nueva', { flujo: elegido });
    check('un flujo elegido por el refinador: sin Turbo y con su negativo', como(final(e)) === 'perfil' && e.turbo === null && e.datos.negativo === 'blur');
    const sinHuecos = { ...F.resolverFlujo(config(), QWEN, 'edicion') };
    sinHuecos.flujo = F.puentear(sinHuecos.flujo, sinHuecos.huecos, 0); sinHuecos.huecos = [];
    check('un flujo sin huecos: sin Turbo', como(final(armar(config(), 'edicion', { resolverFlujo: () => sinHuecos }))) === 'perfil');
    const sub = catalogoCon({ loras: [`qwen\\${TURBO}`] });
    check('el LoRA en una subcarpeta va con el nombre que lista ComfyUI', nodo(final(armar(config(), 'edicion', { catalogo: sub })), 'LoraLoaderModelOnly').inputs.lora_name === `qwen\\${TURBO}`);
  });

  await group('Qué modelos la admiten', () => {
    check('la v0.2, en cualquier carpeta y con cualquier mayúscula', T.admiteModelo(V2) && T.admiteModelo(`qwen/${V2}`) && T.admiteModelo(`qwen\\${V2.toUpperCase()}`));
    check('la v0.1, otra versión o nada, no', !T.admiteModelo(V1) && !T.admiteModelo('qwen-omni-v0.20.safetensors') && !T.admiteModelo('omni-v0.2/otro.safetensors') && !T.admiteModelo(null));
    check('otra familia, no', T.turboDe({ imagenes: config(), perfil: P.PERFILES.get('sdxl'), modelo: V2, catalogo: CON, caso: 'nueva' }) === null);
    check('una variación, no', T.turboDe({ imagenes: config(), perfil: QWEN, modelo: V2, catalogo: CON, caso: 'variacion' }) === null);
    const con = (prompt) => T.turboDe({ imagenes: config(), perfil: { ...QWEN, prompt: { ...QWEN.prompt, ...prompt } }, modelo: V2, catalogo: CON, caso: 'edicion' });
    check('un perfil con negativo fijo, no', con({}) !== null && con({ negativoFijo: 'lowres' }) === null);
    const seguro = { ...QWEN, id: 'mio', prompt: { ...QWEN.prompt, seguro: { positivo: 'safe', negativo: 'nsfw', quitar: [] } } };
    const pide = (s) => T.turboDe({ imagenes: config({ seguro_de: { mio: s } }), perfil: seguro, modelo: V2, catalogo: CON, caso: 'edicion' });
    check('uno con el modo seguro y negativo: solo si está apagado', pide(true) === null && pide(false) !== null);
  });

  await group('Los huecos', () => {
    const g = (loras, logs = []) => { const p = armar(config(), 'edicion', { loras, log: (l) => logs.push(l) }); return { p, l: Object.values(final(p)).filter((n) => n.class_type === 'LoraLoaderModelOnly').map((n) => [n.inputs.lora_name, n.inputs.strength_model]), logs }; };
    check('solo: un LoRA', igual(g([]).l, [[TURBO, 1]]));
    check('con tres: los cuatro, Turbo primero', igual(g(LORAS.slice(0, 3)).l, [[TURBO, 1], ['uno.safetensors', 0.7], ['dos.safetensors', 0.7], ['tres.safetensors', 0.7]]));
    const c = g(LORAS);
    check('con cuatro: entran tres y el log nombra la que no', c.l.length === 4 && igual(c.p.usadas.map((l) => l.clave), ['uno', 'dos', 'tres']) && c.logs.some((l) => /Con Turbo entran 3 LoRAs: no va "cuatro"/.test(l)), c.logs.join());
    // Cada plantilla de Qwen: la cadena real hasta el KSampler, no solo los nodos que hay.
    const cadena = (grafo) => { const v = []; let n = grafo[nodo(grafo, 'KSampler').inputs.model[0]]; while (n && n.class_type === 'LoraLoaderModelOnly') { v.unshift(n.inputs.lora_name.replace('.safetensors', '')); n = grafo[n.inputs.model[0]]; } return v; };
    const T0 = TURBO.replace('.safetensors', '');
    for (const [nombre, caso, mascara] of [['nueva', 'nueva', 'florence2'], ['edicion', 'edicion', 'florence2'], ['retoque-florence2', 'retoque', 'florence2'], ['retoque-sam2', 'retoque', 'sam2']]) {
      const de = (n, o = {}) => cadena(final(armar(config({ mascara, ...o }), caso, { loras: LORAS.slice(0, n) })));
      check(`${nombre}: la cadena con 0, 3 y 4 LoRAs, y sin Turbo`, igual(de(0), [T0]) && igual(de(3), [T0, 'uno', 'dos', 'tres']) && igual(de(4), [T0, 'uno', 'dos', 'tres']) && igual(de(0, { qwen_turbo: false }), []) && igual(de(4, { qwen_turbo: false }), ['uno', 'dos', 'tres', 'cuatro']), JSON.stringify([de(0), de(4)]));
    }
    check('sin Turbo, cuatro como siempre', armar(config({ qwen_turbo: false }), 'edicion', { loras: LORAS }).usadas.length === 4);
    check('«Usar LoRAs» apagado no apaga Turbo', como(final(armar(config({ loras_activos: false }), 'edicion'))) === 'turbo');
    const d = C.disponiblesDe(config({ loras: [COMO_COMUN, ...LORAS] }), { ...auto, catalogo: CON }).edicion;
    check('el refinador ve un hueco menos, y el resuelto los cuatro', d.huecos === 3 && d.resuelto.huecos.length === 4 && d.turbo.archivo === TURBO);
    check('el LoRA Turbo no se ofrece como común', d.loras.length === 4 && d.lorasModelo.length === 4 && !d.loras.some((l) => l.archivo === TURBO));
    const off = C.disponiblesDe(config({ qwen_turbo: false, loras: [COMO_COMUN, ...LORAS] }), { ...auto, catalogo: CON }).edicion;
    check('ni con Turbo apagado', off.turbo === null && off.huecos === 4 && !off.loras.some((l) => l.archivo === TURBO));
    // Sin Turbo, el grafo es el de la plantilla, tal cual.
    const quieto = ['nueva', 'edicion', 'retoque'].every((caso) => { const cfg = config({ qwen_turbo: false }); const p = armar(cfg, caso); const r = F.resolverFlujo(cfg, QWEN, caso); return igual(p.armado, F.puentear(r.flujo, r.huecos, 0)) && p.datos.pasos === 35 && p.datos.cfg === 5 && p.datos.negativo === 'blur'; });
    check('sin Turbo, los tres casos salen como antes', quieto);
    const l = (turbo) => lineaDeImagen({ caso: 'edicion', perfil: QWEN, modelo: V2, resuelto: F.resolverFlujo(config(), QWEN, 'edicion'), datos: {}, hires: false, pedida: { ancho: 8, alto: 8 }, real: { ancho: 8, alto: 8 }, segundos: 12, turbo });
    check('el log dice «con Turbo» solo cuando fue', /, con Turbo, 12 s\.$/.test(l(true)) && !/Turbo/.test(l(false)), l(true));
  });

  await group('El negativo y el refinador', () => {
    const disp = (o = {}, cat = CON) => C.disponiblesDe(config(o), { ...auto, catalogo: cat });
    const con = R.consigna(disp());
    const sin = R.consigna(disp({ qwen_turbo: false }));
    check('con Turbo: no hay negativo', /no negative prompt/.test(con) && !/negative prompt is optional/i.test(con), con.match(/[^\n]*negative[^\n]*/gi)?.join(' | '));
    check('sin Turbo no dice que no haya', !/no negative prompt/.test(sin));
    check('en la edición y en la consigna fija también', ['edicion', 'retoque', 'nueva'].every((caso) => /no negative prompt/.test(R.consigna(disp(), { caso })) && !/no negative prompt/.test(R.consigna(disp({ qwen_turbo: false }), { caso }))));
    const d = disp().edicion;
    check('ajustarAlCaso: un negativo que llega igual no viaja', C.ajustarAlCaso({ prompt: 'x', instruccion: 'y', negativo: 'blur' }, 'edicion', d).negativo === '' && C.ajustarAlCaso({ prompt: 'x', instruccion: 'y', negativo: 'blur' }, 'edicion', { ...d, turbo: null }).negativo === 'blur');
    check('armarPedido tampoco lo deja pasar', armar(config(), 'edicion').datos.negativo === '');
    const dos = (a, b) => { const cfg = config({ modelo_automatico: true, candidatos: [{ archivo: a, para: 'uno' }, { archivo: b, para: 'otro' }] }); return R.consigna(C.disponiblesDe(cfg, { ...auto, desdeFoto: false, catalogo: CON }), { candidatos: C.candidatosDe(cfg, { ...auto, desdeFoto: false, catalogo: CON }) }); };
    check('un Qwen con Turbo y otro sin: no son «Same profile»', !/Same profile as/.test(dos(V2, V1).split('Cases:')[0]), dos(V2, V1).slice(0, 2500));
    const V2b = V2.replace('INT8', 'FP8');
    const catB = catalogoCon({ unets: [V1, V2, V2b] });
    const cfgB = config({ modelo_automatico: true, candidatos: [{ archivo: V2, para: 'uno' }, { archivo: V2b, para: 'otro' }] });
    check('dos con Turbo sí', /Same profile as/.test(R.consigna(C.disponiblesDe(cfgB, { ...auto, desdeFoto: false, catalogo: catB }), { candidatos: C.candidatosDe(cfgB, { ...auto, desdeFoto: false, catalogo: catB }) })));
    // D10 — Con un flujo elegido el negativo escrito queda.
    const dn = C.disponiblesDe(config(), { ...auto, desdeFoto: false, catalogo: CON });
    const w = { clave: 'w1', ref: 'propia:aaaaaaaaaaaaaaaa', nombre: 'Mía', para: 'cuadros', compatibles: [C.FIJO], conLoras: true };
    const s = (flujo) => R.sanear({ caso: 'nueva', prompt: 'a fox', negativo: 'blur', flujo }, { disponibles: dn, flujos: [w] });
    check('sanear: con el flujo elegido queda el negativo; sin él, no', s('w1').flujoRef === w.ref && s('w1').negativo === 'blur' && s('').negativo === '');
  });

  await group('Los ajustes', async () => {
    const leer = (comfyui) => A.leerImagenes({ imagenes: { comfyui } });
    check('prendido de fábrica; solo false lo apaga', leer({}).imagenes.comfyui.qwen_turbo === true && leer({ qwen_turbo: false }).imagenes.comfyui.qwen_turbo === false && leer({ qwen_turbo: 'no' }).imagenes.comfyui.qwen_turbo === true);
    const v2 = (comfyui) => ajustesV2({ imagenes: leer(comfyui).imagenes }).imagenes.comfyui.qwen_turbo;
    check('el GET v2 lo trae siempre, booleano', v2({}) === true && v2({ qwen_turbo: false }) === false);
    const d = {};
    check('se guarda apagado y prendido', A.aplicarImagenes(d, { comfyui: { qwen_turbo: false } }).ok !== false && A.leerImagenes(d.imagenes ? d : A.aplicarImagenes({}, { comfyui: { qwen_turbo: false } })).imagenes.comfyui.qwen_turbo === false);
    let malo; try { malo = A.aplicarImagenes({}, { comfyui: { qwen_turbo: 'si' } }); } catch (e) { malo = { ok: false, motivo: e.message }; }
    check('otra cosa que un booleano se rechaza', malo.ok === false || Boolean(malo.error || malo.codigo), JSON.stringify(malo).slice(0, 200));
    const vista = (o) => A.leerImagenes({ imagenes: config(o) }).vistaFlujos.edicion;
    const url = config().url || config().comfyui.url;
    const nada = vista({});
    const ver = async (info) => { await catalogos.catalogoDe(url, { forzar: true, fetchImpl: async () => new Response(JSON.stringify(info)) }); };
    await ver(infoCon({ loras: ['uno.safetensors'] }));
    const falta = vista({}); const apagado = vista({ qwen_turbo: false }); const v1 = vista({ modelo_edicion: V1 });
    await ver(infoCon());
    const esta = vista({});
    catalogos.olvidarParaTests();
    check('sin el LoRA: avisa, y el flujo sirve igual', falta.ok === true && falta.motivo === T.AVISO_SIN_LORA, JSON.stringify(falta));
    check('no avisa con el LoRA, sin catálogo, apagado o con la v0.1', [esta, nada, apagado, v1].every((v) => v.motivo === null));
  });

  await group('El inventario', () => {
    const carpeta = path.join(raiz, 'portable');
    const loras = path.join(carpeta, 'ComfyUI', 'models', 'loras');
    fs.mkdirSync(loras, { recursive: true }); fs.mkdirSync(path.join(carpeta, 'python_embeded'), { recursive: true });
    fs.writeFileSync(path.join(carpeta, 'python_embeded', 'python.exe'), 'x'); fs.writeFileSync(path.join(carpeta, 'ComfyUI', 'main.py'), 'x');
    fs.writeFileSync(path.join(loras, TURBO), 'abc');
    const g = (o) => { const r = grupoImagenes({ imagenes: config({ arranque: { carpeta }, ...o }) }); return { e: r.elementos.find((x) => x.nombre === TURBO), suelto: r.sin_uso.some((x) => path.basename(x.ruta) === TURBO) }; };
    const con = g({});
    check('con la v0.2: presente, con su uso, y no es «sin uso» ni inactiva', con.e && con.e.estado === 'presente' && igual(con.e.usos, ['Turbo de Qwen-Image']) && !con.suelto, JSON.stringify(con));
    check('apagado o con la v0.1: «Lagrange no lo usa»', !g({ qwen_turbo: false }).e && g({ qwen_turbo: false }).suelto && !g({ modelo: V1, modelo_edicion: V1 }).e);
    for (const activo of [false, true]) {
      const r = grupoImagenes({ imagenes: config({ arranque: { carpeta }, loras: [{ ...COMO_COMUN, activo }] }) }).elementos.filter((x) => x.nombre === TURBO);
      check(`en la lista del usuario, ${activo ? 'activa' : 'inactiva'}: una sola vez y solo como Turbo`, r.length === 1 && igual(r[0].usos, ['Turbo de Qwen-Image']), JSON.stringify(r));
    }
    fs.rmSync(path.join(loras, TURBO));
    check('si no está: falta', g({}).e.estado === 'falta');
  });

  // ------------------------------------------------------------- la cola
  const clave = 'alya';
  const registro = { tarea: (id) => tareas.obtener(id), actualizar: (id, c) => tareas.actualizar(id, c) };
  const nuevaTarea = () => { const t = tareas.crear({ carril: 'alma', origen: 'telegram', sujeto: { tipo: 'alma', clave }, pedido: 'hola' }); tareas.actualizar(t.id, { estado: 'ok' }); return t.id; };
  const entrada = (id, n = 1) => (tareas.obtener(id).imagenes || []).find((e) => e.n === n);
  let tono = 0;
  const png = () => sondaVision.pngSolido(8, [tono++ % 250, 70, 120]);
  /** Un proveedor que arma el pedido de verdad y falla si se le pide. */
  const prov = ({ falla = () => false, catalogo = CON } = {}) => ({
    id: 'comfyui', vistos: [],
    async generar(op) {
      const p = armarPedido({ seccion: config(), caso: op.caso, modelo: op.modelo, perfil: op.perfil, catalogo, loras: op.loras, flujo: op.flujo || null, turbo: op.turbo || null, pedido: op });
      this.vistos.push({ op, p });
      if (falla(op)) return { ok: false, codigo: 'fallo-del-flujo' };
      const ruta = `${op.destino}.png`; fs.mkdirSync(path.dirname(ruta), { recursive: true }); fs.writeFileSync(ruta, png());
      return { ok: true, ruta, tipo: 'image/png', ancho: 8, alto: 8, semilla: 5, proveedor: 'comfyui', modelo: op.modelo, loras: [], turbo: Boolean(p.turbo) };
    }
  });
  const REF = 'propia:aaaaaaaaaaaaaaaa';
  /** Una propia del taller con la v0.2: sus textos en CLIPTextEncode, que es lo que `flujoDePropia` sabe llenar. */
  const grafoMio = () => ({
    1: { class_type: 'UNETLoader', inputs: { unet_name: V2, weight_dtype: 'default' } },
    2: { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3vl_8b_int8_convrot.safetensors', type: 'qwen_image' } },
    3: { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_2.1_vae_bf16.safetensors' } },
    5: { class_type: 'EmptySD3LatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } },
    6: { class_type: 'CLIPTextEncode', inputs: { text: 'a fox', clip: ['2', 0] }, _meta: { title: 'Prompt' } },
    7: { class_type: 'CLIPTextEncode', inputs: { text: 'lowres', clip: ['2', 0] }, _meta: { title: 'Negativo' } },
    12: { class_type: 'KSampler', inputs: { seed: 7, steps: 20, cfg: 4, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: ['1', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] } },
    8: { class_type: 'VAEDecode', inputs: { samples: ['12', 0], vae: ['3', 0] } },
    9: { class_type: 'SaveImage', inputs: { filename_prefix: 'x', images: ['8', 0] } }
  });
  const correr = async (p, { flujo = '', negativo = 'blur', cfg = config({}, { refinar: true }), elegibles = [] } = {}) => {
    const id = nuevaTarea();
    const ref = { async refinar(o) { return { ...R.sanear({ caso: 'nueva', prompt: 'a fox', negativo, flujo }, { disponibles: o.disponibles, candidatos: o.candidatos, desdeFoto: o.desdeFoto, base: o.base, flujos: o.flujos, mensaje: o.mensaje }) }; } };
    const cola = crearColaImagenes({ registro, proveedor: () => p, leerConfig: () => cfg, refinador: ref, vision: { llamar: async () => ({ ok: false }) }, manual: () => false, catalogoDe: async () => CON, catalogoEnCache: () => CON, taller: { flujosElegibles: () => elegibles, preparar() {}, fallo() {} }, log: () => {}, env: process.env, dirAdjuntos: () => path.join(raiz, 'datos', 'adjuntos') });
    cola.encolar({ tareaId: id, clave, pedido: 'un zorro' });
    await hasta(() => entrada(id) && entrada(id).estado !== 'generando');
    return { id, e: entrada(id), idx: indice.leer(clave, id, 1) };
  };
  await group('La cola', async () => {
    const a = prov();
    const r = await correr(a);
    check('la imagen sale con Turbo y el índice lo guarda', a.vistos.length === 1 && como(final(a.vistos[0].p)) === 'turbo' && r.idx.turbo === true && r.idx.negativo === '', JSON.stringify(r.e));
    const b = prov();
    const s = await correr(b, { cfg: config({ qwen_turbo: false }, { refinar: true }) });
    check('apagado: con los pasos del perfil, su negativo y turbo false', como(final(b.vistos[0].p)) === 'perfil' && !('turbo' in b.vistos[0].op) && s.idx.turbo === false && s.idx.negativo === 'blur');
    const c = prov({ catalogo: SIN });
    const t = await correr(c);
    check('el LoRA se va entre refinar y generar: 35 pasos, y el índice dice que no', como(final(c.vistos[0].p)) === 'perfil' && t.idx.turbo === false);
    const eleg = [{ ref: REF, nombre: 'Mía', para: 'zorros', grafo: grafoMio(), marcas: null }];
    const d = prov();
    const u = await correr(d, { flujo: 'w1', elegibles: eleg });
    check('un flujo elegido: sin Turbo y con el negativo', d.vistos[0].op.flujo && !d.vistos[0].p.turbo && d.vistos[0].op.negativo === 'blur' && u.idx.turbo === false && u.idx.negativo === 'blur', JSON.stringify(u.e));
    const e = prov({ falla: (op) => Boolean(op.flujo) });
    const v = await correr(e, { flujo: 'w1', elegibles: eleg });
    check('si falla, el de siempre recupera Turbo', e.vistos.length === 2 && como(final(e.vistos[1].p)) === 'turbo' && v.idx.turbo === true && v.idx.negativo === '', JSON.stringify(v.e));
    check('camposDeImagen: turbo booleano', camposDeImagen({ turbo: true }).turbo === true && camposDeImagen({}).turbo === false && camposDeImagen({ turbo: 'x' }).turbo === false);
  });

  // ------------------------------------------------------------ el taller
  let nImg = 0;
  const foto = path.join(raiz, 'datos', 'adjuntos', 'foto.png');
  fs.writeFileSync(foto, png());
  const poner = (extra = {}) => {
    const id = `t_img${String(nImg++).padStart(4, '0')}`;
    const archivo = path.join(indice.dirImagenes(clave), `${id}-1-1.png`);
    fs.mkdirSync(path.dirname(archivo), { recursive: true });
    const bytes = png(); fs.writeFileSync(archivo, bytes);
    const num = indice.tomarNumero(clave);
    indice.actualizar(clave, id, 1, () => ({ archivo, tipo: 'image/png', lista: true, intento: 1, externo: false, sha256: indice.sha256(bytes), prompt: 'a fox', negativo: '', caso: 'nueva', perfil: 'qwen-image', proveedor: 'comfyui', modelo: V2, ancho: 1024, alto: 1024, semilla: 7, creada: new Date().toISOString(), baseNum: null, ...extra, num }));
    return { alma: clave, tareaId: id, n: 1, intento: 1 };
  };
  const taller = (cfg, cat = CON) => crearTaller({
    leerConfig: () => cfg, proceso: { comprobar: async () => 'ok', levantar: () => null, estado: async () => ({}), anotarUso: () => {} }, dirAdjuntos: () => path.join(raiz, 'datos', 'adjuntos'),
    fetchImpl: async (url) => (/upload/.test(String(url)) ? { ok: true, status: 200, json: async () => ({ name: 'sub.png', subfolder: '', type: 'input' }) } : /history|queue/.test(String(url)) ? { ok: true, status: 200, json: async () => (/queue/.test(String(url)) ? { queue_running: [], queue_pending: [] } : {}) } : { ok: false, status: 404 }),
    catalogoDe: () => cat, cola: { podar: () => {}, invalidarMapas: () => {}, referenciaDe: () => null }, tiempos: { vuelta: 1e9, levantar: 50 }
  });
  const ventana = 'v-aaaaaaaaaaaaaaaa';
  const abre = async (op, cfg = config(), cat = CON) => { const t = taller(cfg, cat); try { return await t.abrir({ alma: clave, ventana, ...op }); } finally { t.parar(); } };
  await group('El taller: abrir una imagen', async () => {
    const con = poner({ turbo: true });
    const vieja = poner();
    const off = config({ qwen_turbo: false });
    const a = await abre({ desde: con }, off);
    check('una hecha con Turbo abre con Turbo, aunque ahora esté apagado', a.ok && como(a.grafo) === 'turbo' && !a.aviso, JSON.stringify(a).slice(0, 300));
    const b = await abre({ desde: vieja });
    check('una sin Turbo abre con los pasos del perfil, aunque esté prendido', b.ok && como(b.grafo) === 'perfil' && !b.aviso);
    const c = await abre({ desde: con }, config(), SIN);
    check('sin el LoRA: los pasos del perfil, y lo avisa', c.ok && como(c.grafo) === 'perfil' && /Se hizo con Turbo y ahora no se puede/.test(c.aviso), c.aviso);
    const d = await abre({ desde: poner({ modelo: V1 }) }, config(), catalogoCon({ unets: [V2] }));
    check('si el modelo ya no está, avisa cuál', d.ok && String(d.aviso).includes(V1) && como(d.grafo) === 'perfil', d.aviso || d.mensaje);
    check('sin catálogo no avisa del modelo', !(await abre({ desde: vieja }, config(), null)).aviso);
  });
  await group('El taller: plantillas, preparados y «Reparar»', async () => {
    const base = poner({ perfil: 'sdxl', modelo: SDXL });
    check('la plantilla de edición, con Turbo y sin', como((await abre({ plantilla: 'plugin:edicion', base })).grafo) === 'turbo' && como((await abre({ plantilla: 'plugin:edicion', base }, config({ qwen_turbo: false }))).grafo) === 'perfil');
    const r = await abre({ plantilla: 'plugin:reparar', base });
    check('«Reparar» con Turbo', r.ok && como(r.grafo) === 'turbo' && nodo(r.grafo, 'TextEncodeQwenImage21').inputs.negative_prompt === '' && !JSON.stringify(r.grafo).includes('{{'), r.mensaje);
    check('y el LoRA va entre la caché y el KSampler', igual(nodo(r.grafo, 'KSampler').inputs.model, ['101', 0]) && r.grafo[r.grafo['101'].inputs.model[0]].class_type === 'QwenImage21Cache');
    for (const [que, cfg, cat] of [['apagado', config({ qwen_turbo: false }), CON], ['sin el LoRA', config(), SIN], ['con la v0.1', config({ modelo_edicion: V1 }), CON]]) {
      const s = await abre({ plantilla: 'plugin:reparar', base }, cfg, cat);
      check(`«Reparar» ${que}: el de antes`, s.ok && como(s.grafo) === 'perfil' && !nodo(s.grafo, 'LoraLoaderModelOnly') && s.grafo[nodo(s.grafo, 'KSampler').inputs.model[0]].class_type === 'QwenImage21Cache', s.mensaje);
    }
    const sinNodo = catalogoCon({ sin: ['LoraLoaderModelOnly'] });
    check('sin el nodo de LoRA, «Reparar» sigue disponible', (() => { const t = taller(config(), sinNodo); const f = t.plantillas().plantillas.find((x) => x.id === 'plugin:reparar'); t.parar(); return f.disponible; })());
    const t = taller(config());
    const id = t.preparar({ clave, tareaId: 't_prep1', caso: 'edicion', modelo: V2, perfil: 'qwen-image', prompt: 'a fox', negativo: '', instruccion: 'make it red', proporcion: 'cuadrada', ancho: 1024, alto: 1024, loras: LORAS, base: { ruta: foto, externo: false }, externo: false });
    const pr = typeof id === 'string' ? id : id && (id.id || id.preparado);
    const ab = await t.abrir({ alma: clave, ventana, preparado: pr });
    check('un preparado con cuatro LoRAs: Turbo y tres', ab.ok && como(ab.grafo) === 'turbo' && Object.values(ab.grafo).filter((n) => n.class_type === 'LoraLoaderModelOnly').length === 4, JSON.stringify(ab).slice(0, 300));
    t.parar();
  });
}

main().then(() => { report(); }).catch((err) => { console.error(err); process.exitCode = 1; }).finally(() => { try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {} });
