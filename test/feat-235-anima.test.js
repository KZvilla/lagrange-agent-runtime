/**
 * FEAT-235 S1 — Anima: la familia `anima` (unet, un codificador Qwen3 0.6B, el VAE de Qwen-Image 1), su perfil, las
 * plantillas de nueva y variación, el nombre del archivo (`RE_ANIMA` con la carga), el estilo `mixto` con su composición
 * por trozos (`componerPrompt`, `sinFijas`) y la consigna del refinador. El plan: lagrange-desktop
 * `docs/future-implementations/feat-235-anima.md` (D1 a D7, con las auditorías R1 a R3).
 *
 * Sin red y sin ComfyUI: el catálogo se arma a mano.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat235-'));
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

const ANIMA = 'anima-turbo-v1.2.safetensors';
const ANIMA_CLIP = 'qwen_3_06b_base.safetensors';
const ANIMA_VAE = 'qwen_image_vae.safetensors';
const WAI = 'WAI-Nsfw-Illustrious-17.safetensors';
const QWEN = 'qwen-image-2.1-step90000-INT8-ConvRot-comfy.safetensors';
const PREFIJO = 'masterpiece, best quality, score_7';
const DEL_PLUGIN = JSON.parse(fs.readFileSync(path.join(RAIZ, 'mcp-server', 'imagenes', 'perfiles', 'anima.json'), 'utf8'));
const marcadoresDe = (o) => (JSON.stringify(o).match(/\{\{\w+\}\}/g) || []);

/** Un catálogo con Anima (modelo, codificador y VAE), WAI y los nodos de las plantillas. */
const catalogo = ({ sinClip = false } = {}) => ({
  checkpoints: [{ valor: WAI }], unets: [{ valor: ANIMA }], clips: sinClip ? [] : [{ valor: ANIMA_CLIP }], vaes: [{ valor: ANIMA_VAE }], loras: [{ valor: 'anima-estilo.safetensors' }],
  nodos: new Set(['UNETLoader', 'CLIPLoader', 'VAELoader', 'CLIPTextEncode', 'KSampler', 'EmptyLatentImage', 'VAEDecode', 'VAEEncode', 'ImageScale', 'SaveImage', 'LoadImage', 'LoraLoader', 'CheckpointLoaderSimple'])
});

async function main() {
  const { armarPedido, aplicarMarcadores, datosDe } = await importar('telegram-bridge/imagenes/comfyui.js');
  const anima = P.perfil(A.defectos(), 'anima');

  // ------------------------------------------------------------ D1, D3: la familia y el perfil
  await group('perfiles.js: la familia anima y su perfil', async () => {
    const v = P.validarPerfil('anima', copia(DEL_PLUGIN));
    check('el perfil del plugin vale, con plantillas anima y estilo mixto', v.ok && v.perfil.plantillas === 'anima' && v.perfil.prompt.estilo === 'mixto', JSON.stringify(v));
    check('la familia: carga unet y un solo codificador', P.FAMILIAS.includes('anima') && P.CARGA_DE_FAMILIA.anima === 'unet' && P.CLIPS_DE_FAMILIA.anima.join() === 'clip1');
    check('perfil(…, "anima") existe y es el del plugin', anima && anima.id === 'anima' && anima.carga.clip1 === ANIMA_CLIP && anima.carga.vae === ANIMA_VAE);
    check('S0: 8 pasos, CFG 1, euler/simple, fuerza 0,6', anima.muestreo.pasos === 8 && anima.muestreo.cfg === 1 && anima.muestreo.sampler === 'euler' && anima.muestreo.scheduler === 'simple' && anima.muestreo.fuerza === 0.6);
    check('casos: nueva y variación, sin retoque ni edición (D3)', anima.casos.join() === 'nueva,variacion');
    check('sin negativo, sin pesos, con prefijo y modo seguro con safe', anima.prompt.negativo === 'no' && anima.prompt.pesos === false && anima.prompt.prefijo === PREFIJO && anima.prompt.seguro.positivo === 'safe' && anima.prompt.seguro.negativo === '');
    check('fuerzaRetoque no va en el JSON y toma el defecto (R1-F8)', !('fuerzaRetoque' in DEL_PLUGIN.muestreo) && anima.muestreo.fuerzaRetoque === 0.9);
    check('las reglas no piden rating ni etiquetas de calidad (R1-F8)', !/rating/i.test(anima.prompt.reglas) && !/quality/i.test(anima.prompt.reglas));
    const otro = P.validarPerfil('mio', { ...copia(DEL_PLUGIN), prompt: { ...copia(DEL_PLUGIN.prompt), estilo: 'raro' } });
    check('validarPerfil acepta mixto y el mensaje nombra los cuatro estilos', P.ESTILOS.includes('mixto') && !otro.ok && otro.motivo === 'tiene que ser etiquetas, natural, instruccion, mixto', JSON.stringify(otro));
  });

  // ------------------------------------------------------------ D2: el nombre del archivo
  await group('idPorNombre y pareceUnet con RE_ANIMA y la carga (D2, R1-F3)', async () => {
    for (const n of ['anima-turbo-v1.2.safetensors', 'anima-turbo-v1.2b.safetensors', 'Anima_base.safetensors', 'anima/anima-aesthetic-v1.1.safetensors']) {
      check(`${n}: unet por el nombre, y anima con carga unet`, P.pareceUnet(n) && P.idPorNombre(n, 'unet') === 'anima');
      check(`${n}: con carga checkpoint no es anima`, P.idPorNombre(n, 'checkpoint') !== 'anima');
    }
    for (const n of ['animagineXLV31.safetensors', 'anima_pencil-XL-v5.safetensors', 'anima.pencil-xl.safetensors', 'Anima Pencil XL.safetensors', 'anima-pencil-xl.safetensors', 'wan2.2_animate_14B.safetensors']) {
      check(`${n}: no parece unet y no es anima`, !P.pareceUnet(n) && P.idPorNombre(n, 'checkpoint') !== 'anima' && P.idPorNombre(n, 'unet') !== 'anima');
    }
    check('animagine y Anima Pencil XL siguen en la familia SDXL', P.idPorNombre('animagineXLV31.safetensors', 'checkpoint') === 'sdxl' && P.idPorNombre('anima_pencil-XL-v5.safetensors', 'checkpoint') === 'sdxl');
    check('Qwen sigue en qwen-image y dreamshaperXL_turbo en sdxl-rapido', P.idPorNombre(QWEN, 'unet') === 'qwen-image' && P.idPorNombre('dreamshaperXL_turbo.safetensors', 'checkpoint') === 'sdxl-rapido');
    const sinCat = P.perfilDe(A.defectos(), ANIMA, null);
    check('perfilDe sin catálogo: unet y anima, por el nombre', sinCat.perfil.id === 'anima' && sinCat.cargaDelModelo === 'unet' && sinCat.fuente === 'nombre');
    const conCat = P.perfilDe(A.defectos(), ANIMA, catalogo());
    check('perfilDe con catálogo: unet y anima, por la carpeta', conCat.perfil.id === 'anima' && conCat.cargaDelModelo === 'unet' && conCat.fuente === 'catalogo');
    const enCheckpoints = P.perfilDe(A.defectos(), 'checkpoints/anima/wai.safetensors', { checkpoints: [{ valor: 'checkpoints/anima/wai.safetensors' }], unets: [] });
    check('un checkpoint en una carpeta «anima» no es anima', enCheckpoints.perfil.id !== 'anima' && enCheckpoints.cargaDelModelo === 'checkpoint');
  });

  // ------------------------------------------------------------ D4: los trozos y la composición
  await group('trozosDe: rearma el texto y no parte lo que no debe', async () => {
    for (const t of ['1girl, alya. She stands by the window, smiling.', '@artist.name, v1.2, Mr. Smith... she waits', '(a. b, c), [x; y]', 'tags\nShe smiles.\n', '1girl; solo; (unclosed, paren', '']) {
      check(`rearmar: ${JSON.stringify(t)}`, P.trozosDe(t).map((x) => x.texto + x.sep).join('') === t);
    }
    const trozos = P.trozosDe('@artist.name, v1.2. Next').map((x) => x.texto);
    check('@artist.name y v1.2 quedan enteros', trozos[0] === '@artist.name' && trozos[1] === 'v1.2' && trozos[2] === 'Next', JSON.stringify(trozos));
    check('un punto dentro de un grupo no parte', P.trozosDe('(a. b), c').map((x) => x.texto).join('|') === '(a. b)|c');
  });

  await group('componerPrompt con mixto: el modo seguro (R1-F1, R2-F2, R3-F1)', async () => {
    const compuesto = (prompt, seguro = true, palabras = []) => P.componerPrompt(anima, { prompt, negativo: 'lowres', seguro, palabras });
    const casos = [
      ['1girl, nsfw. She stands by the window.', `${PREFIJO}, safe, 1girl. She stands by the window.`],
      ['1girl, nsfw\nShe stands by the window.', `${PREFIJO}, safe, 1girl\nShe stands by the window.`],
      ['(nsfw), [nsfw], nsfw:1.2, NSFW!, 1girl; nsfw; red dress', `${PREFIJO}, safe, 1girl; red dress`],
      ['1girl, nsfw.', `${PREFIJO}, safe, 1girl.`],
      ['1girl, (nsfw, red dress), smiling', `${PREFIJO}, safe, 1girl, (red dress), smiling`],
      ['nsfw. She stands.', `${PREFIJO}, safe, She stands.`],
      ['She smiles. nsfw', `${PREFIJO}, safe, She smiles.`],
      ['1girl, explicit, sensitive, solo', `${PREFIJO}, safe, 1girl, solo`],
      // Impl R1-F2 — `!` y `?` seguidos de espacio también separan.
      ['1girl, nsfw! She stands.', `${PREFIJO}, safe, 1girl! She stands.`],
      ['She smiles! nsfw', `${PREFIJO}, safe, She smiles!`],
      ['1girl, nsfw?', `${PREFIJO}, safe, 1girl?`],
      ['nsfw', `${PREFIJO}, safe`]
    ];
    for (const [entra, sale] of casos) {
      const r = compuesto(entra);
      check(`seguro: ${JSON.stringify(entra)}`, r.prompt === sale, JSON.stringify(r.prompt));
    }
    check('«an explicit smile» y anima-turbo-v1.2 quedan', compuesto('1girl, an explicit smile, anima-turbo-v1.2').prompt === `${PREFIJO}, safe, 1girl, an explicit smile, anima-turbo-v1.2`);
    check('sin coma al final si el texto queda vacío', !compuesto('nsfw').prompt.endsWith(','));
    check('el negativo va vacío (negativo: "no")', compuesto('1girl, nsfw').negativo === '');
    const libre = compuesto('1girl, nsfw. She stands.', false);
    check('sin el modo seguro el rating queda y no hay safe', libre.prompt === `${PREFIJO}, 1girl, nsfw. She stands.`, libre.prompt);
  });

  await group('componerPrompt con mixto: la prosa entera (R1-F1)', async () => {
    const prosa = '1girl, smiling. She stands by the window, smiling, holding tea. The light, warm and soft, falls on her.';
    const r = P.componerPrompt(anima, { prompt: prosa, seguro: true });
    check('una palabra repetida entre comas en la prosa queda las dos veces', r.prompt === `${PREFIJO}, safe, ${prosa}`, r.prompt);
    const conPalabras = P.componerPrompt(anima, { prompt: 'style a, 1girl. She smiles.', seguro: true, palabras: ['style_a, style_b'] });
    check('palabras de LoRA etiqueta por etiqueta: solo entra la que falta (R3-F2)', conPalabras.prompt === `${PREFIJO}, safe, style_b, style a, 1girl. She smiles.` && conPalabras.agregadas === 1, JSON.stringify(conPalabras));
    const todas = P.componerPrompt(anima, { prompt: '1girl. She smiles.', seguro: true, palabras: ['anima style'] });
    check('una palabra nueva va con lo fijo, antes del texto', todas.prompt === `${PREFIJO}, safe, anima style, 1girl. She smiles.` && todas.agregadas === 1, JSON.stringify(todas));
  });

  await group('idempotencia y sinFijas con mixto (R2-F1, R2-F3)', async () => {
    const c1 = P.componerPrompt(anima, { prompt: '1girl, alya. She smiles, nsfw.', seguro: true });
    check('componer dos veces da lo mismo', P.componerPrompt(anima, { prompt: c1.prompt, seguro: true }).prompt === c1.prompt, c1.prompt);
    const d1 = datosDe({ caso: 'nueva', modelo: ANIMA, perfil: anima, prompt: '1girl, alya. She smiles.', ancho: 1024, alto: 1024, semilla: 1, seguro: true });
    const d2 = datosDe({ caso: 'nueva', modelo: ANIMA, perfil: anima, prompt: d1.prompt, ancho: 1024, alto: 1024, semilla: 1, seguro: true });
    check('por datosDe también (el taller, «otra versión»)', d1.prompt === d2.prompt && d1.prompt === `${PREFIJO}, safe, 1girl, alya. She smiles.`, d2.prompt);
    const conLora = P.componerPrompt(anima, { prompt: '1girl. She smiles.', seguro: true, palabras: ['anima style'] });
    check('con palabras de LoRA, también', P.componerPrompt(anima, { prompt: conLora.prompt, seguro: true, palabras: ['anima style'] }).prompt === conLora.prompt);
    check('sinFijas devuelve el texto del refinador', P.sinFijas(anima, c1.prompt, true) === '1girl, alya. She smiles.', P.sinFijas(anima, c1.prompt, true));
    check('sinFijas con una fija cerrada con punto', P.sinFijas(anima, `${PREFIJO}, safe. She stands.`, true) === 'She stands.');
    check('sinFijas con una fija cerrada con salto de línea', P.sinFijas(anima, 'safe\nShe stands.', true) === 'She stands.');
    check('sinFijas para en el primer trozo que no es fijo', P.sinFijas(anima, `1girl, ${PREFIJO}. She stands.`, true) === `1girl, ${PREFIJO}. She stands.`);
    const apagado = P.componerPrompt(anima, { prompt: c1.prompt, seguro: false });
    check('seguro prendido y después apagado: no duplica el prefijo', apagado.prompt === c1.prompt, apagado.prompt);
    const libre = P.componerPrompt(anima, { prompt: '1girl, nsfw. She smiles!', seguro: false });
    const prendido = P.componerPrompt(anima, { prompt: libre.prompt, seguro: true });
    check('seguro apagado y después prendido: saca el rating y pone safe (impl R1-F3)', prendido.prompt === `${PREFIJO}, safe, 1girl. She smiles!`, prendido.prompt);
    // Impl R1-F1 — Un trozo que queda va letra por letra: su `!` o `?` final no se duplica, ni al componer otra vez.
    for (const texto of ['1girl. She smiles!', '1girl. Who is there?', '1girl. Wow! She smiles?']) {
      const una = P.componerPrompt(anima, { prompt: texto, seguro: true }).prompt;
      check(`«${texto}»: sale igual y componer otra vez no cambia nada`, una === `${PREFIJO}, safe, ${texto}` && P.componerPrompt(anima, { prompt: una, seguro: true }).prompt === una, una);
      check(`«${texto}»: sinFijas lo devuelve igual`, P.sinFijas(anima, una, true) === texto, P.sinFijas(anima, una, true));
    }
  });

  await group('Los otros estilos no cambian (tabla sacada de main 3.5.4)', async () => {
    const wai = P.perfil(A.defectos(), 'sdxl-illustrious');
    const qwen = P.perfil(A.defectos(), 'qwen-image');
    const kontext = P.perfil(A.defectos(), 'flux-kontext');
    // Las salidas, de `componerPrompt` y `sinFijas` en main 3.5.4 (84cc5df), con las mismas entradas.
    const tabla = [
      [wai, { prompt: '1girl, nsfw, smiling, masterpiece', negativo: 'lowres', seguro: true }, { prompt: 'masterpiece, best quality, amazing quality, general, 1girl, smiling', negativo: 'bad quality, worst quality, worst detail, sketch, censor, nsfw, lowres' }, '1girl, smiling'],
      [wai, { prompt: '1girl, smiling', negativo: '', seguro: false, palabras: ['addmicrodetails'] }, { prompt: 'masterpiece, best quality, amazing quality, addmicrodetails, 1girl, smiling', negativo: 'bad quality, worst quality, worst detail, sketch, censor', agregadas: 1 }, 'addmicrodetails, 1girl, smiling'],
      [qwen, { prompt: 'A girl stands by the window, smiling, holding tea.', negativo: 'blur', seguro: true }, { prompt: 'A girl stands by the window, smiling, holding tea.', negativo: 'blur' }, 'A girl stands by the window, smiling, holding tea.'],
      [qwen, { prompt: 'A girl stands, smiling, by the window, smiling.', negativo: '', seguro: false, palabras: ['qwen style'] }, { prompt: 'qwen style, A girl stands, smiling, by the window, smiling.', negativo: '', agregadas: 1 }, 'qwen style, A girl stands, smiling, by the window, smiling.'],
      [kontext, { prompt: 'Change the hat to red, keep everything else.', negativo: 'x', seguro: true }, { prompt: 'Change the hat to red, keep everything else.', negativo: '' }, 'Change the hat to red, keep everything else.']
    ];
    for (const [p, entra, sale, sin] of tabla) {
      const r = P.componerPrompt(p, entra);
      check(`${p.id} (${p.prompt.estilo}): componerPrompt igual que en 3.5.4`, JSON.stringify(r) === JSON.stringify(sale), JSON.stringify(r));
      check(`${p.id}: sinFijas igual que en 3.5.4`, P.sinFijas(p, r.prompt, entra.seguro) === sin);
    }
  });

  // ------------------------------------------------------------ D5: las plantillas
  await group('flujos.js: las plantillas anima/nueva y anima/variacion (D5)', async () => {
    const pn = F.plantillaDe(config(), anima, 'nueva');
    const pv = F.plantillaDe(config(), anima, 'variacion');
    check('plantillaDe nueva y variación: ok', pn.ok && pn.nombre === 'anima/nueva' && pv.ok && pv.nombre === 'anima/variacion', JSON.stringify([pn, pv]));
    const sinClip = { ...copia(anima), carga: { tipo: 'unet', vae: ANIMA_VAE } };
    const sinVae = { ...copia(anima), carga: { tipo: 'unet', clip1: ANIMA_CLIP } };
    check('sin clip1 o sin vae: falta el clip o el vae', F.plantillaDe(config(), sinClip, 'nueva').motivo === 'falta el clip o el vae' && F.plantillaDe(config(), sinVae, 'nueva').motivo === 'falta el clip o el vae');
    const rr = F.resolverFlujo(config(), anima, 'retoque');
    check('resolverFlujo retoque: el perfil no tiene este caso', !rr.ok && rr.motivo === 'el perfil no tiene este caso', JSON.stringify(rr));
    check('resolverFlujo edición: tampoco', !F.resolverFlujo(config(), anima, 'edicion').ok);
    check('el taller no tiene retoque a mano para anima', !F.resolverPlantillaTaller(anima, 'retoque-a-mano').ok);
    for (const caso of ['nueva', 'variacion']) {
      const r = F.resolverFlujo(config(), anima, caso);
      check(`resolverFlujo ${caso}: ok, 4 huecos, salida 9`, r.ok && r.huecos.join() === '101,102,103,104' && r.salida === '9', JSON.stringify(r.motivo));
      const g = JSON.parse(fs.readFileSync(path.join(F.DIR_PLANTILLAS, 'anima', `${caso}.json`), 'utf8'));
      check(`${caso}: ids fijos 4, 13, 14 y 9 (R1-F5)`, g['4'].class_type === 'UNETLoader' && g['13'].class_type === 'CLIPLoader' && g['14'].class_type === 'VAELoader' && g['9'].class_type === 'SaveImage');
      check(`${caso}: CLIPLoader con type stable_diffusion`, g['13'].inputs.type === 'stable_diffusion' && g['13'].inputs.clip_name === '{{clip_1}}');
      check(`${caso}: los huecos son LoraLoader (D5: las LoRAs de Anima pueden tocar el codificador)`, ['101', '102', '103', '104'].every((id) => g[id].class_type === 'LoraLoader') && JSON.stringify(g['101'].inputs.clip) === '["13",0]');
      const iny = F.inyectados(g);
      check(`${caso}: inyectados clip_1, unet y vae`, [...iny.clips].join() === 'clip_1' && [...iny.unets].join() === 'unet' && [...iny.vaes].join() === 'vae' && iny.checkpoints.size === 0);
    }
    const rv = F.resolverFlujo(config(), anima, 'variacion');
    check('variación: pide la foto y usa la fuerza', rv.marcadores.includes('foto') && rv.marcadores.includes('fuerza'));
    const valores = C.valoresDeCarga(ANIMA, anima);
    check('faltantes sin el codificador: lo nombra', F.faltantes(rv, valores, catalogo({ sinClip: true })).faltan.archivos.join() === ANIMA_CLIP);
    check('faltantes con todo: nada', (() => { const f = F.faltantes(rv, valores, catalogo()); return !f.faltan.archivos.length && !f.faltan.nodos.length; })());
  });

  await group('armarPedido con Anima: nueva y variación', async () => {
    const cfg = config({}, { modelo: ANIMA });
    const n = armarPedido({ seccion: cfg, caso: 'nueva', modelo: ANIMA, perfil: anima, catalogo: catalogo(), pedido: { prompt: '1girl, nsfw. She stands.', negativo: 'lowres', ancho: 896, alto: 1152, semilla: 7 } });
    check('nueva: arma', n.ok, JSON.stringify(n));
    if (n.ok) {
      const g = aplicarMarcadores(n.armado, n.datos);
      check('los cargadores: el modelo, el codificador y el VAE de Anima', g['4'].inputs.unet_name === ANIMA && g['13'].inputs.clip_name === ANIMA_CLIP && g['13'].inputs.type === 'stable_diffusion' && g['14'].inputs.vae_name === ANIMA_VAE);
      check('el muestreo del perfil', g['3'].inputs.steps === 8 && g['3'].inputs.cfg === 1 && g['3'].inputs.sampler_name === 'euler' && g['3'].inputs.scheduler === 'simple' && g['3'].inputs.denoise === 1);
      check('las medidas', g['5'].inputs.width === 896 && g['5'].inputs.height === 1152);
      check('el prompt con el prefijo y safe, sin nsfw; el negativo vacío', g['6'].inputs.text === `${PREFIJO}, safe, 1girl. She stands.` && g['7'].inputs.text === '', JSON.stringify([g['6'].inputs.text, g['7'].inputs.text]));
      check('sin LoRAs: los huecos puenteados (modelo y codificador)', !['101', '102', '103', '104'].some((id) => id in g) && JSON.stringify(g['3'].inputs.model) === '["4",0]' && JSON.stringify(g['6'].inputs.clip) === '["13",0]' && JSON.stringify(g['7'].inputs.clip) === '["13",0]');
      check('no quedan marcadores', marcadoresDe(g).length === 0, marcadoresDe(g).join());
    }
    const conLora = armarPedido({ seccion: cfg, caso: 'nueva', modelo: ANIMA, perfil: anima, catalogo: catalogo(), loras: [{ archivo: 'anima-estilo.safetensors', clave: 'Estilo', fuerza: 0.8, familias: ['anima'] }], pedido: { prompt: '1girl', negativo: '', ancho: 1024, alto: 1024, semilla: 7 } });
    const gl = conLora.ok ? aplicarMarcadores(conLora.armado, conLora.datos) : {};
    check('con una LoRA: el LoraLoader 101 con modelo y codificador, y el texto toma su codificador', conLora.ok && gl['101'].inputs.lora_name === 'anima-estilo.safetensors' && gl['101'].inputs.strength_model === 0.8 && gl['101'].inputs.strength_clip === 0.8 && JSON.stringify(gl['6'].inputs.clip) === '["101",1]' && JSON.stringify(gl['3'].inputs.model) === '["101",0]', JSON.stringify(conLora.detalle || ''));
    const v = armarPedido({ seccion: cfg, caso: 'variacion', modelo: ANIMA, perfil: anima, catalogo: catalogo(), pedido: { prompt: '1girl. She smiles.', negativo: '', ancho: 896, alto: 1152, semilla: 7, fuerza: 0.6 } });
    check('variación: arma', v.ok, JSON.stringify(v));
    if (v.ok) {
      const g = aplicarMarcadores(v.armado, { ...v.datos, foto: 'lagrange-subida.png' });
      check('variación: LoadImage → ImageScale → VAEEncode con el VAE de Anima, denoise 0,6', g['10'].inputs.image === 'lagrange-subida.png' && g['12'].inputs.width === 896 && JSON.stringify(g['11'].inputs.vae) === '["14",0]' && JSON.stringify(g['3'].inputs.latent_image) === '["11",0]' && g['3'].inputs.denoise === 0.6 && !('5' in g));
      check('variación: no quedan marcadores', marcadoresDe(g).length === 0, marcadoresDe(g).join());
    }
  });

  // ------------------------------------------------------------ los casos y la bajada (R1-F7)
  await group('Los casos con Anima como principal (R1-F7)', async () => {
    const op = { ...auto, desdeFoto: true, catalogo: catalogo() };
    for (const modo of ['crop-stitch', 'no']) {
      const d = C.disponiblesDe(config({ orden: ['comfyui'], alma_la_ve: false }, { modelo: ANIMA, retoque: modo }), op);
      check(`retoque «${modo}»: no está, y baja a la variación de Anima`, !C.estaDisponible(d, 'retoque') && C.bajarPorDisponibilidad('retoque', d) === 'variacion' && d.variacion.perfil.id === 'anima');
    }
    const conQwen = C.disponiblesDe(config({ orden: ['comfyui'], alma_la_ve: false }, { modelo: ANIMA, retoque: 'qwen', modelo_edicion: QWEN }), { ...auto, desdeFoto: true });
    check('retoque «qwen» con modelo de edición: lo hace Qwen, no Anima', C.estaDisponible(conQwen, 'retoque') && conQwen.retoque.perfil.id === 'qwen-image');
    check('y la edición también es de Qwen', C.estaDisponible(conQwen, 'edicion') && conQwen.edicion.perfil.id === 'qwen-image');
    // Impl R1-F3 — El cuarto modo: con `fill` el retoque es del modelo de relleno, no de Anima.
    const conFill = C.disponiblesDe(config({ orden: ['comfyui'], alma_la_ve: false }, { modelo: ANIMA, retoque: 'fill', modelo_retoque: 'flux1-fill-dev.safetensors' }), { ...auto, desdeFoto: true });
    check('retoque «fill» con modelo de relleno: lo hace Flux Fill, no Anima', C.estaDisponible(conFill, 'retoque') && conFill.retoque.perfil.id === 'flux-fill', JSON.stringify(conFill.retoque.motivo || conFill.retoque.perfil && conFill.retoque.perfil.id));
    const sinEdicion = C.disponiblesDe(config({ orden: ['comfyui'], alma_la_ve: false }, { modelo: ANIMA, retoque: 'qwen' }), op);
    check('retoque «qwen» sin modelo de edición: no está y baja a la variación', !C.estaDisponible(sinEdicion, 'retoque') && C.bajarPorDisponibilidad('retoque', sinEdicion) === 'variacion');
    check('una edición sin modelo de edición baja a la variación', C.bajarPorDisponibilidad('edicion', sinEdicion) === 'variacion');
    const soloNueva = { ...copia(anima), casos: ['nueva'] };
    const propia = config({ orden: ['comfyui'], alma_la_ve: false, perfiles_propios: { anima: soloNueva } }, { modelo: ANIMA, retoque: 'crop-stitch' });
    const dn = C.disponiblesDe(propia, op);
    check('una copia de Anima sin variación, base fija y sin edición: el retoque queda sin caso (R2-F4)', C.bajarPorDisponibilidad('retoque', dn, { base: true }) === null);
  });

  await group('Anima como candidato (R1-F7)', async () => {
    const cfg = config({ orden: ['comfyui'], alma_la_ve: false }, { modelo: WAI, candidatos: [{ archivo: WAI, para: 'anime con etiquetas' }, { archivo: ANIMA, para: 'anime con prompt en prosa' }] });
    const op = { ...auto, desdeFoto: true };
    const cands = C.candidatosDe(cfg, op);
    const yo = Array.isArray(cands) && cands.find((c) => c.archivo === ANIMA);
    check('candidato: puede nueva y variación', yo && yo.puede.join() === 'nueva,variacion', JSON.stringify(yo && yo.puede));
    const soloNueva = config({ orden: ['comfyui'], alma_la_ve: false, perfiles_propios: { anima: { ...copia(anima), casos: ['nueva'] } } }, { modelo: WAI, candidatos: [{ archivo: WAI, para: 'anime con etiquetas' }, { archivo: ANIMA, para: 'anime' }] });
    const cn = C.candidatosDe(soloNueva, op);
    const c2 = cn.find((c) => c.archivo === ANIMA);
    check('una copia sin variación: solo nueva', c2 && c2.puede.join() === 'nueva');
    const disp = C.disponiblesDe(soloNueva, op);
    const r = R.sanear({ caso: 'variacion', prompt: '1girl. She smiles.', modelo: c2.clave, cambio: 'medio' }, { disponibles: disp, candidatos: cn, desdeFoto: true, base: 'opcional' });
    check('con foto, Anima sin variación se descarta y la hace el fijo', r && r.caso === 'variacion' && r.modeloDescartado === c2.clave && !('modelo' in r), JSON.stringify(r));
  });

  // ------------------------------------------------------------ el refinador
  await group('La consigna del refinador con Anima (R1-F2)', async () => {
    const cfg = config({ orden: ['comfyui'], alma_la_ve: false }, { modelo: ANIMA });
    const s = R.consigna(C.disponiblesDe(cfg, { ...auto, catalogo: catalogo() }), {});
    const bloque = (s.split('- nueva:')[1] || '').split('\n- ')[0];
    check('la línea de mixto con prefijo', bloque.includes(`Model profile: Anima Turbo (anime). ${R.ESTILOS.mixto} Do not write quality tags.`), bloque.slice(0, 500));
    check('no dice «No tag lists» ni la línea de natural', !bloque.includes('No tag lists') && !bloque.includes('Write one or two plain English sentences'));
    check('lleva las reglas del perfil', bloque.includes('An artist goes as @name, and only if the request names that artist.'));
    check('no pide negativo', bloque.includes('This model has no negative prompt: leave "negativo" empty.') && !bloque.includes('Write a "negativo"'));
    check('el modo seguro: safe lo agrega el sistema y no escribe ratings', bloque.includes('the system adds "safe" to the prompt') && bloque.includes('Do not write rating tags (safe, sensitive, nsfw, explicit)'));
    check('el prefijo lo pone el sistema', bloque.includes(`The system starts the prompt with "${PREFIJO}" by itself`));
    check('los textos de los otros estilos no cambian', R.ESTILOS.natural === 'Write one or two plain English sentences describing subject, setting, lighting and style. No tag lists, no weights.' && R.ESTILOS.etiquetas.startsWith('Write comma-separated tags and short phrases'));
  });

  await group('ajustarAlCaso con mixto: el tope cuenta solo el texto', async () => {
    const d = C.disponiblesDe(config({ orden: ['comfyui'], alma_la_ve: false }, { modelo: ANIMA }), { ...auto, catalogo: catalogo() }).nueva;
    const r = C.ajustarAlCaso({ prompt: `${PREFIJO}, safe, 1girl. She smiles, warm light.` }, 'nueva', d);
    check('el refinado pierde las fijas y la prosa queda entera', r && r.prompt === '1girl. She smiles, warm light.', JSON.stringify(r));
    const largo = `1girl. ${'She walks along the river at dusk. '.repeat(60)}`;
    const corto = C.ajustarAlCaso({ prompt: largo }, 'nueva', d);
    // Como `natural` (casos.js:336): en el último punto, coma o espacio que entra, no a mitad de palabra.
    check('un texto largo se corta dentro del tope, en un límite de palabra', corto.prompt.length <= anima.prompt.tope && largo.startsWith(corto.prompt) && /[\s.,]/.test(largo[corto.prompt.length]) && corto.promptCortado, String(corto.prompt.length));
  });

  for (const dir of [raiz]) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
  report();
}

main().catch((err) => { try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {} console.error(err); process.exit(1); });
