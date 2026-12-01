/**
 * FEAT-221 S1 — El refinador elige el flujo: una propia del taller marcada como elegible. `nodos.js` (las clases y
 * `ramaDeTexto`), `validarPropia` y `flujoDePropia`, la familia y la compatibilidad por modelo, `elegiblesDe`, la consigna
 * (sin flujos, idéntica), `sanear`, `armarPedido` y la línea del log, el tope de tiempo, `flujo_automatico`, la biblioteca
 * (`elegible`, `para`, `marcas`, la ruta y `plantillas()`), la cola (la comprobación antes de generar, el reintento, lo que
 * se guarda, «otra versión») y el contrato.
 *
 * Sin red, sin agy y sin ComfyUI.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat221-'));
process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(raiz, 'datos');
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
process.env.LAGRANGE_TALLER_DIR = path.join(raiz, 'taller');
process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '1234567890:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
for (const d of ['datos/adjuntos', 'almas/alya']) fs.mkdirSync(path.join(raiz, d), { recursive: true });

const { check, group, report } = require('./lib/assert');
const RAIZ = path.join(__dirname, '..');
const importar = (rel) => import(pathToFileURL(path.join(RAIZ, rel)).href);
const indice = require('../mcp-server/imagenes/indice.js');
const A = require('../mcp-server/lib/ajustes-imagenes.js');
const P = require('../mcp-server/imagenes/perfiles.js');
const F = require('../mcp-server/imagenes/flujos.js');
const N = require('../mcp-server/imagenes/nodos.js');
const C = require('../mcp-server/imagenes/casos.js');
const R = require('../mcp-server/imagenes/refinador.js');
const sondaVision = require('../mcp-server/imagenes/sonda-vision.js');

const PNG = sondaVision.pngSolido(8, [10, 200, 10]);
const copia = (o) => JSON.parse(JSON.stringify(o));
const hasta = async (cond, ms = 3000) => { const fin = Date.now() + ms; while (Date.now() < fin) { if (cond()) return true; await new Promise((r) => setTimeout(r, 5)); } return cond(); };
const tira = (f) => { try { f(); return null; } catch (e) { return e; } };
const config = (extra = {}, comfy = {}) => { const d = A.defectos(); return { ...d, orden: ['comfyui'], alma_la_ve: false, ...extra, comfyui: { ...d.comfyui, ...comfy } }; };
const auto = { manual: () => false };

const WAI = 'WAI-Nsfw-Illustrious-17.safetensors';
const PONY = 'ponyDiffusionV6XL.safetensors';
const BASE = 'sd_xl_base_1.0.safetensors';
const FLUX = 'flux1-dev.safetensors';
const CANDIDATOS = [{ archivo: WAI, para: 'anime' }, { archivo: PONY, para: 'pony y furry' }, { archivo: BASE, para: 'fotos reales' }];
const conCandidatos = (comfy = {}) => config({}, { modelo: BASE, candidatos: CANDIDATOS, ...comfy });

/** Una propia SDXL como las que guarda el taller: literales, con los títulos «Prompt» y «Negativo». */
const propia = ({ ckpt = WAI, titulos = ['Prompt', 'Negativo'], extra = {} } = {}) => ({
  3: { class_type: 'KSampler', inputs: { seed: 123, steps: 25, cfg: 6, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] } },
  4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt } },
  5: { class_type: 'EmptyLatentImage', inputs: { width: 832, height: 1216, batch_size: 1 } },
  6: { class_type: 'CLIPTextEncode', inputs: { text: 'masterpiece, a fox', clip: ['4', 1] }, _meta: { title: titulos[0] } },
  7: { class_type: 'CLIPTextEncode', inputs: { text: 'lowres', clip: ['4', 1] }, _meta: { title: titulos[1] } },
  8: { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
  9: { class_type: 'SaveImage', inputs: { filename_prefix: 'x', images: ['8', 0] } },
  ...extra
});
/** Una de Flux: UNETLoader, FluxGuidance en el positivo y ConditioningZeroOut en el negativo. */
const propiaFlux = () => ({
  1: { class_type: 'UNETLoader', inputs: { unet_name: FLUX, weight_dtype: 'default' } },
  2: { class_type: 'DualCLIPLoader', inputs: { clip_name1: 'clip_l.safetensors', clip_name2: 't5xxl.safetensors', type: 'flux' } },
  3: { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
  6: { class_type: 'CLIPTextEncode', inputs: { text: 'a fox', clip: ['2', 0] } },
  10: { class_type: 'FluxGuidance', inputs: { guidance: 3.5, conditioning: ['6', 0] } },
  11: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['6', 0] } },
  5: { class_type: 'EmptySD3LatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } },
  12: { class_type: 'KSampler', inputs: { seed: 7, steps: 20, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: ['1', 0], positive: ['10', 0], negative: ['11', 0], latent_image: ['5', 0] } },
  8: { class_type: 'VAEDecode', inputs: { samples: ['12', 0], vae: ['3', 0] } },
  9: { class_type: 'SaveImage', inputs: { filename_prefix: 'x', images: ['8', 0] } }
});
const resumen = (g) => F.resumenDeGrafo(g);
const valida = (g, m) => F.validarPropia(resumen(g), m);

/** Un catálogo con esos checkpoints y los nodos de una propia sdxl. */
const catalogo = (checkpoints, extra = {}) => ({
  checkpoints: checkpoints.map((valor) => ({ valor })), unets: [], clips: [], vaes: [], loras: [], upscalers: [],
  nodos: new Set(['CheckpointLoaderSimple', 'KSampler', 'CLIPTextEncode', 'EmptyLatentImage', 'VAEDecode', 'SaveImage', 'LoraLoader', 'UpscaleModelLoader', 'ImageUpscaleWithModel']), ...extra
});

async function main() {
  const { armarPedido, crearComfyui, lineaDeImagen } = await importar('telegram-bridge/imagenes/comfyui.js');
  const tareas = await importar('telegram-bridge/tareas.js');
  const { crearColaImagenes, camposDeImagen } = await importar('telegram-bridge/imagenes-cola.js');
  const { crearGaleria } = await importar('telegram-bridge/imagenes/galeria.js');
  const { ajustesV2 } = await importar('telegram-bridge/web/v2/ajustes.js');
  const { imagenesDe, turnoDe } = await importar('telegram-bridge/web/v2/productores.js');
  const { validar } = await importar('telegram-bridge/web/v2/esquema.js');
  const { crearTaller } = await importar('telegram-bridge/imagenes/taller.js');
  const { rutasMutacionV2 } = await importar('telegram-bridge/web/v2/mutaciones.js');

  // ------------------------------------------------------------- nodos.js
  await group('nodos.js: las clases y ramaDeTexto', () => {
    const g = propia();
    check('SDXL: el positivo y el negativo llegan directo', JSON.stringify(N.ramaDeTexto(g, '3', 'positive')) === '{"nodo":"6","ceroDe":null}' && N.ramaDeTexto(g, '3', 'negative').nodo === '7');
    const f = propiaFlux();
    check('Flux: el positivo sube por FluxGuidance', N.ramaDeTexto(f, '12', 'positive').nodo === '6');
    check('Flux: el negativo es ConditioningZeroOut del mismo nodo (ceroDe)', JSON.stringify(N.ramaDeTexto(f, '12', 'negative')) === '{"nodo":null,"ceroDe":"6"}');
    const largo = { s: { class_type: 'KSampler', inputs: { seed: 1, positive: ['c0', 0] } }, t: { class_type: 'CLIPTextEncode', inputs: { text: 'x' } } };
    for (let i = 0; i < 12; i++) largo[`c${i}`] = { class_type: 'FluxGuidance', inputs: { guidance: 1, conditioning: [i === 11 ? 't' : `c${i + 1}`, 0] } };
    check('sube a lo sumo 8 intermedios', N.ramaDeTexto(largo, 's', 'positive') === null);
    const dos = { s: { class_type: 'KSampler', inputs: { seed: 1, positive: ['m', 0] } }, m: { class_type: 'ConditioningCombine', inputs: { conditioning_1: ['t', 0], conditioning_2: ['t', 0] } }, t: { class_type: 'CLIPTextEncode', inputs: { text: 'x' } } };
    check('un nodo con dos enlaces no es intermedio', N.ramaDeTexto(dos, 's', 'positive') === null);
    check('esSampler: KSampler con seed y KSamplerAdvanced con noise_seed', N.esSampler(g['3']) && N.esSampler({ class_type: 'KSamplerAdvanced', inputs: { noise_seed: 1 } }) && !N.esSampler({ class_type: 'KSamplerSelect', inputs: { sampler_name: 'x' } }));
    check('esCargadorDeImagen: literal o enlazado', N.esCargadorDeImagen({ class_type: 'LoadImage', inputs: { image: 'a.png' } }) && N.esCargadorDeImagen({ class_type: 'LoadImageMask', inputs: { image: ['1', 0] } }));
    check('cargadoresDe y semillaDe se mudaron (siguen igual)', N.cargadoresDe({ 1: { class_type: 'LoadImage', inputs: { image: 'a.png' } } })[0][1] === 'a.png' && N.semillaDe(g) === 123);
    check('RE_NODO vive en nodos.js', N.RE_NODO.test('12') && N.RE_NODO.test('40:2') && !N.RE_NODO.test('a b'));
  });

  // ---------------------------------------------------------- validarPropia
  await group('validarPropia: qué propia puede elegir el refinador', () => {
    const ok = valida(propia());
    check('con «Prompt» y «Negativo»: vale, con el loader y su archivo', ok.ok && ok.prompt === '6' && ok.negativo === '7' && ok.tipo === 'checkpoint' && ok.literal === WAI && ok.loader === '4');
    const es = valida(propia({ titulos: ['Codificar texto CLIP (Prompt)', 'Codificar texto CLIP (Prompt)'] }));
    check('S0: con el título por defecto en español, por el único nodo del positivo y del negativo (detalle 13)', es.ok && es.prompt === '6' && es.negativo === '7');
    const g2 = propia({ titulos: ['', ''], extra: { 13: { class_type: 'KSampler', inputs: { seed: 5, model: ['4', 0], positive: ['14', 0], negative: ['7', 0], latent_image: ['5', 0] } }, 14: { class_type: 'CLIPTextEncode', inputs: { text: 'otro', clip: ['4', 1] } } } });
    const dosP = valida(g2);
    check('dos textos en el positivo, sin título: necesita el prompt', !dosP.ok && dosP.necesita.join() === 'prompt' && /prompt/.test(dosP.motivo));
    check('…y con marcas.prompt: vale', valida(g2, { prompt: '14' }).ok && valida(g2, { prompt: '14' }).prompt === '14');
    check('las marcas ganan sobre el título', valida(propia(), { prompt: '6', negativo: null }).negativo === null && valida(propia({ titulos: ['Prompt', 'Negativo'] }), { prompt: '6' }).negativo === '7');
    const mala = valida(propia(), { prompt: '9' });
    check('una marca que no es un texto del positivo: necesita el prompt', !mala.ok && mala.necesita.includes('prompt'));
    check('una marca de negativo que no llega al negative: necesita el negativo', valida(propia(), { negativo: '6' }).necesita.join() === 'negativo');
    check('marcas que no son ids (ronda 1): no se ignoran', valida(propia(), { prompt: 1 }).necesita.join() === 'prompt' && valida(propia(), { negativo: 1 }).necesita.join() === 'negativo' && !valida(propia(), { otro: '6' }).ok && valida(propia(), { prompt: 'no-existe' }).necesita.join() === 'prompt');
    check('FIJO no choca con la clave de un candidato «fijo.safetensors»', C.claveDeModelo('fijo.safetensors') !== C.FIJO && C.FIJO.includes('/'));
    const dosN = propia({ titulos: ['Prompt', ''], extra: { 13: { class_type: 'KSampler', inputs: { seed: 5, model: ['4', 0], positive: ['6', 0], negative: ['15', 0], latent_image: ['5', 0] } }, 15: { class_type: 'CLIPTextEncode', inputs: { text: 'otro neg', clip: ['4', 1] } } } });
    check('dos negativos sin título: necesita el negativo', valida(dosN).necesita.join() === 'negativo' && valida(dosN, { negativo: '15' }).ok);
    const flux = valida(propiaFlux());
    check('Flux: vale sin negativo (ConditioningZeroOut cuenta como «sin negativo»)', flux.ok && flux.prompt === '6' && flux.negativo === null && flux.tipo === 'unet');
    const motivo = (g) => valida(g).motivo || '';
    check('con un LoadImage: no', /LoadImage/.test(motivo(propia({ extra: { 20: { class_type: 'LoadImage', inputs: { image: 'a.png' } } } }))));
    check('con dos SaveImage: no', /SaveImage/.test(motivo(propia({ extra: { 20: { class_type: 'SaveImage', inputs: { images: ['8', 0] } } } }))));
    check('con un subgrafo (id con «:»): no', /subgrafo/.test(motivo(propia({ extra: { '30:1': { class_type: 'VAEDecode', inputs: {} } } }))));
    check('sin semilla entera: no', /semilla/.test(motivo((() => { const g = propia(); g[3].inputs.seed = ['20', 0]; return g; })())));
    check('sin latente con tamaño: no', /latente/.test(motivo((() => { const g = propia(); delete g[5]; return g; })())));
    check('latentes de distinto tamaño: no (dos pasadas)', /distinto tamaño/.test(motivo(propia({ extra: { 21: { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } } } }))));
    check('latentes del mismo tamaño: sí', valida(propia({ extra: { 21: { class_type: 'EmptyLatentImage', inputs: { width: 832, height: 1216, batch_size: 1 } } } })).ok);
    check('dos loaders, o el archivo enlazado: no', /un solo/.test(motivo(propia({ extra: { 22: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: BASE } } } }))) && /un solo/.test(motivo((() => { const g = propia(); g[4].inputs.ckpt_name = '{{modelo}}'; return g; })())));
    check('un {{lora_1}} que quedó fuera del texto: no', /\{\{/.test(motivo(propia({ extra: { 23: { class_type: 'LoraLoader', inputs: { lora_name: '{{lora_1}}', strength_model: 1, strength_clip: 1, model: ['4', 0], clip: ['4', 1] } } } }))));
    check('un {{…}} dentro del texto del prompt: sí (se reemplaza entero)', valida((() => { const g = propia(); g[6].inputs.text = 'a {{raro}} fox'; return g; })()).ok);
    check('un {{…}} en el texto de otro nodo que no se reemplaza: no', /\{\{/.test(motivo(propia({ extra: { 24: { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}', clip: ['4', 1] } } } }))));
    const sinPos = propia(); sinPos[3].inputs.positive = ['30', 0]; sinPos[30] = { class_type: 'ConditioningCombine', inputs: { conditioning_1: ['6', 0], conditioning_2: ['7', 0] } };
    check('sin ningún texto en el positive: necesita vacío (no se corrige eligiendo, ronda 2)', !valida(sinPos).ok && valida(sinPos).necesita.length === 0 && valida(sinPos, { prompt: '6' }).necesita.length === 0);
    const marcaEnRama = propia({ titulos: ['Prompt', 'Negativo'], extra: { 13: { class_type: 'KSampler', inputs: { seed: 5, model: ['4', 0], positive: ['14', 0], negative: ['7', 0], latent_image: ['5', 0] } }, 14: { class_type: 'CLIPTextEncode', inputs: { text: 'x {{lora_1}}', clip: ['4', 1] } } } });
    check('un {{…}} en un texto que llega al positive: necesita el prompt (elegirlo lo arregla, ronda 2)', valida(marcaEnRama).necesita.join() === 'prompt' && valida(marcaEnRama, { prompt: '14' }).ok);
    const enlazado = propia({ extra: { 15: { class_type: 'CLIPTextEncode', inputs: { text: ['16', 0], clip: ['4', 1] } } } });
    check('nodosDeTexto no ofrece un texto enlazado (ronda 2)', !F.nodosDeTexto(resumen(enlazado)).some((x) => x.nodo === '15'));
    check('formaDePara', F.formaDePara(' para retratos ') === null && F.formaDePara('') && F.formaDePara('a\nb') && F.formaDePara('x'.repeat(201)) && F.formaDePara('{{prompt}}') && F.formaDePara(5));
    const muchos = propia();
    for (let i = 0; i < 30; i++) muchos[`t${i}`] = { class_type: 'CLIPTextEncode', inputs: { text: `texto ${i}` } };
    muchos['40:2'] = { class_type: 'CLIPTextEncode', inputs: { text: 'dentro' } };
    const nt = F.nodosDeTexto(resumen(muchos));
    check('nodosDeTexto: hasta 20, con título e inicio, sin ids con «:» (detalle 9)', nt.length === 20 && nt[0].nodo === '6' && nt[0].titulo === 'Prompt' && nt[0].inicio === 'masterpiece, a fox' && nt.every((x) => !x.nodo.includes(':')));
  });

  // ---------------------------------------------------------- flujoDePropia
  await group('flujoDePropia: los marcadores en una copia', () => {
    const g = propia();
    const antes = JSON.stringify(g);
    const r = F.flujoDePropia(g, null, 'Retratos');
    // FEAT-222 — Con los 4 huecos de LoRA; sin LoRAs (`conLoras: false`), ninguno, como en 2.29.
    check('el resuelto que consume armarPedido', r.ok && r.propio === true && r.elegido === true && r.salida === '9' && r.huecos.length === 4 && r.nombre === 'Retratos' && F.flujoDePropia(propia(), null, 'Retratos', { conLoras: false }).huecos.length === 0);
    check('prompt, negativo, semilla, tamaño y modelo como marcadores', r.flujo[6].inputs.text === '{{prompt}}' && r.flujo[7].inputs.text === '{{negativo}}' && r.flujo[3].inputs.seed === '{{semilla}}' && r.flujo[5].inputs.width === '{{ancho}}' && r.flujo[5].inputs.height === '{{alto}}' && r.flujo[4].inputs.ckpt_name === '{{modelo}}');
    check('lo demás queda literal (pasos, cfg, sampler)', r.flujo[3].inputs.steps === 25 && r.flujo[3].inputs.cfg === 6 && r.flujo[3].inputs.sampler_name === 'euler');
    check('marcadores, literal, tipo y samplers', r.marcadores.filter((m) => !m.startsWith('lora_')).join() === 'alto,ancho,modelo,negativo,prompt,semilla' && r.marcadores.filter((m) => m.startsWith('lora_')).length === 8 && r.literal === WAI && r.tipo === 'checkpoint' && r.samplers === 1, r.marcadores.join());
    check('el grafo original no cambia', JSON.stringify(g) === antes);
    const f = F.flujoDePropia(propiaFlux(), null, 'Flux');
    check('Flux: {{unet}} y sin {{negativo}}', f.ok && f.flujo[1].inputs.unet_name === '{{unet}}' && !f.marcadores.includes('negativo') && f.flujo[12].inputs.seed === '{{semilla}}');
    const sinNeg = F.flujoDePropia(propia(), { negativo: null }, 'x');
    check('con negativo: null, el texto del negativo queda literal', sinNeg.ok && sinNeg.flujo[7].inputs.text === 'lowres' && !sinNeg.marcadores.includes('negativo'));
    const no = F.flujoDePropia(propia({ extra: { 20: { class_type: 'LoadImage', inputs: { image: 'a.png' } } } }), null, 'x');
    check('una que no vale: ok false con su motivo', !no.ok && /LoadImage/.test(no.motivo));
  });

  // ------------------------------------------------------- familia y literales
  await group('familiaDe y literalesFaltantes', () => {
    const cfg = config();
    check('un checkpoint de anime: sdxl', F.familiaDe(cfg, WAI, 'checkpoint') === 'sdxl');
    check('un UNETLoader con Flux: flux', F.familiaDe(cfg, FLUX, 'unet') === 'flux');
    check('un checkpoint de Flux: flux-fp8 (la carga sugerida)', F.familiaDe(cfg, 'flux1-dev-fp8.safetensors', 'checkpoint') === 'flux-fp8');
    check('un UNETLoader con un archivo desconocido: no es elegible (cae en sdxl, que es checkpoint)', F.familiaDe(cfg, 'modelo.safetensors', 'unet') === null);
    const ambos = catalogo([FLUX], { unets: [{ valor: FLUX }] });
    check('un archivo en las dos carpetas: se resuelve por el tipo del loader', F.familiaDe(cfg, FLUX, 'unet', ambos) === 'flux' && F.familiaDe(cfg, FLUX, 'checkpoint', ambos) === 'flux-fp8');
    const conLora = propia({ extra: { 23: { class_type: 'LoraLoader', inputs: { lora_name: 'estilo.safetensors', strength_model: 1, strength_clip: 1, model: ['4', 0], clip: ['4', 1] } }, 24: { class_type: 'UpscaleModelLoader', inputs: { model_name: '4x.pth' } }, 25: { class_type: 'MiLoaderRaro', inputs: { cosa_name: 'raro.bin' } } } });
    const cat = catalogo([WAI], { loras: [{ valor: 'estilo.safetensors' }], upscalers: [{ valor: '4x.pth' }] });
    check('con todo en el catálogo: nada falta (upscalers por clase, detalle 3)', F.literalesFaltantes(F.flujoDePropia(conLora, null, 'x').flujo, { ...cat, upscalers: [{ valor: '4x.pth' }], loras: [...cat.loras, { valor: 'raro.bin' }] }).length === 0);
    check('una LoRA, un upscaler y un loader desconocido que no están: faltan', F.literalesFaltantes(F.flujoDePropia(conLora, null, 'x').flujo, catalogo([WAI])).join() === 'estilo.safetensors,4x.pth,raro.bin');
    check('los clip_name1…2 de DualCLIPLoader que no están: faltan (ronda 2)', F.literalesFaltantes(propiaFlux(), catalogo([], { unets: [{ valor: FLUX }], vaes: [{ valor: 'ae.safetensors' }] })).join() === 'clip_l.safetensors,t5xxl.safetensors' && F.literalesFaltantes(propiaFlux(), catalogo([], { unets: [{ valor: FLUX }], vaes: [{ valor: 'ae.safetensors' }], clips: [{ valor: 'clip_l.safetensors' }, { valor: 't5xxl.safetensors' }] })).length === 0);
    check('sin catálogo: no se sabe (nada)', F.literalesFaltantes(conLora, null).length === 0);
  });

  // ------------------------------------------------------------ compatibleCon
  await group('compatibleCon: qué modelo sirve para el flujo', () => {
    const cfg = config({}, { modelo: BASE, seguro_de: { 'sdxl-pony': false, 'sdxl-illustrious': false, 'sdxl-anything': false } });
    const r = F.flujoDePropia(propia(), null, 'x');
    check('un sdxl con otro sdxl: sí', C.compatibleCon(cfg, PONY, r, null, { puedeNueva: true }).ok && C.compatibleCon(cfg, BASE, r, null, { puedeNueva: true }).ok);
    check('con Flux: no (otra familia)', /familia/.test(C.compatibleCon(cfg, FLUX, r, null, { puedeNueva: true }).motivo));
    const sinNeg = F.flujoDePropia(propia(), { negativo: null }, 'x');
    check('sin negativo y un perfil con negativo fijo (Illustrious): no', /negativo/.test(C.compatibleCon(cfg, WAI, sinNeg, null, { puedeNueva: true }).motivo));
    check('…y con un sdxl sin negativo fijo ni modo seguro: sí', C.compatibleCon(cfg, BASE, sinNeg, null, { puedeNueva: true }).ok);
    check('sin negativo y el modo seguro de Pony prendido: no', !C.compatibleCon(config({}, { modelo: BASE }), PONY, sinNeg, null, { puedeNueva: true }).ok && C.compatibleCon(cfg, PONY, sinNeg, null, { puedeNueva: true }).ok);
    check('un modelo que no hace nuevas con ComfyUI: no (la cuarta condición)', /nuevas/.test(C.compatibleCon(cfg, PONY, r, null, { puedeNueva: false }).motivo));
    check('sin puedeNueva lo calcula con disponiblesDe', C.compatibleCon(cfg, PONY, r, null, { manual: () => false }).ok && !C.compatibleCon(config({ orden: ['antigravity', 'comfyui'] }, { modelo: BASE }), PONY, r, null, { manual: () => false }).ok);
    check('el modelo que el catálogo no tiene: no', /falta el modelo/.test(C.compatibleCon(cfg, PONY, r, catalogo([WAI]), { puedeNueva: true }).motivo));
    check('una clase que ComfyUI no tiene: no', /nodos/.test(C.compatibleCon(cfg, PONY, r, { ...catalogo([PONY]), nodos: new Set(['KSampler']) }, { puedeNueva: true }).motivo));
    const flux = F.flujoDePropia(propiaFlux(), null, 'f');
    const fp8 = 'flux1-dev-fp8.safetensors';
    const catFp8 = catalogo([fp8], { unets: [{ valor: 'flux1-schnell.safetensors' }], nodos: new Set(['UNETLoader', 'DualCLIPLoader', 'VAELoader', 'CLIPTextEncode', 'FluxGuidance', 'ConditioningZeroOut', 'EmptySD3LatentImage', 'KSampler', 'VAEDecode', 'SaveImage']) });
    check('Flux con un Flux de UNET: sí; sin catálogo, la carga del flujo decide (§5)', C.compatibleCon(cfg, 'flux1-schnell.safetensors', flux, null, { puedeNueva: true }).ok && C.compatibleCon(cfg, fp8, flux, null, { puedeNueva: true }).ok);
    check('con el catálogo, un checkpoint de Flux: no (otra carga)', /familia|carga/.test(C.compatibleCon(cfg, fp8, flux, catFp8, { puedeNueva: true }).motivo || ''), JSON.stringify(C.compatibleCon(cfg, fp8, flux, catFp8, { puedeNueva: true })));
  });

  // -------------------------------------------------------------- elegiblesDe
  await group('elegiblesDe: los flujos que se ofrecen', () => {
    const cfg = conCandidatos({ seguro_de: { 'sdxl-pony': false, 'sdxl-illustrious': false } });
    const cands = C.candidatosDe(cfg, auto);
    const disp = C.disponiblesDe(cfg, auto);
    const e = (o = {}) => ({ ref: 'propia:aaaaaaaaaaaaaaaa', nombre: 'Retratos', para: 'retratos de estudio', grafo: propia(), marcas: null, ...o });
    const logs = [];
    const base = { imagenes: cfg, candidatos: cands, modeloFijo: BASE, disponibles: disp, log: (m) => logs.push(m) };
    const l = C.elegiblesDe({ ...base, elegibles: [e(), e({ ref: 'propia:bbbbbbbbbbbbbbbb', nombre: 'Flux', grafo: propiaFlux() }), e({ ref: 'propia:cccccccccccccccc', nombre: 'Con foto', grafo: propia({ extra: { 20: { class_type: 'LoadImage', inputs: { image: 'a.png' } } } }) })] });
    check('el que sirve, con su clave w1 y sus compatibles (los candidatos y el fijo, detalle 6)', l.length === 1 && l[0].clave === 'w1' && l[0].ref === 'propia:aaaaaaaaaaaaaaaa' && l[0].compatibles.join() === 'wai-nsfw-illustrious-17,ponydiffusionv6xl,sd_xl_base_1.0,/fijo', JSON.stringify(l.map((x) => x.compatibles)));
    check('los que no, con su línea en el log', logs.some((x) => /"Flux" no se ofrece: ningún modelo/.test(x)) && logs.some((x) => /"Con foto" no se ofrece: parte de una imagen/.test(x)), JSON.stringify(logs));
    check('flujo_automatico apagado: ninguno', C.elegiblesDe({ ...base, imagenes: conCandidatos({ flujo_automatico: false }), elegibles: [e()] }).length === 0);
    check('«que lo prepare el alma» o la base fija: ninguno', C.elegiblesDe({ ...base, destino: 'taller', elegibles: [e()] }).length === 0 && C.elegiblesDe({ ...base, base: 'fija', elegibles: [e()] }).length === 0);
    const sinCands = C.elegiblesDe({ ...base, candidatos: null, elegibles: [e()] });
    check('sin candidatos: el fijo', sinCands.length === 1 && sinCands[0].compatibles.join() === C.FIJO);
    const siete = Array.from({ length: 7 }, (_, i) => e({ ref: `propia:${String(i).repeat(16)}`, nombre: `F${i}` }));
    check('a lo sumo TOPE_FLUJOS (6), con claves w1…w6', F.TOPE_FLUJOS === 6 && C.elegiblesDe({ ...base, elegibles: siete }).map((x) => x.clave).join() === 'w1,w2,w3,w4,w5,w6');
    const conLora = e({ grafo: propia({ extra: { 23: { class_type: 'LoraLoader', inputs: { lora_name: 'no-esta.safetensors', strength_model: 1, strength_clip: 1, model: ['4', 0], clip: ['4', 1] } } } }) });
    check('un literal que el catálogo no tiene: no se ofrece', C.elegiblesDe({ ...base, catalogo: catalogo([WAI, PONY, BASE]), elegibles: [conLora] }).length === 0 && logs.some((x) => /ComfyUI no tiene un archivo/.test(x)));
  });

  // ---------------------------------------------------------------- consigna
  await group('La consigna: el bloque «Workflows:»', () => {
    const cfg = conCandidatos({ seguro_de: { 'sdxl-pony': false, 'sdxl-illustrious': false } });
    const cands = C.candidatosDe(cfg, auto);
    const disp = C.disponiblesDe(cfg, auto);
    const hoy = R.consigna(disp, { candidatos: cands });
    check('sin flujos, idéntica (null y [])', R.consigna(disp, { candidatos: cands, flujos: null }) === hoy && R.consigna(disp, { candidatos: cands, flujos: [] }) === hoy && R.consigna(disp, { flujos: [] }) === R.consigna(disp));
    // FEAT-226 (P1) — "modelo" y "flujo" van después de "caso" y antes de "loras"; "prompt" y "negativo", al final.
    check('lineaDelJson: solo con modelo, después de "caso"', hoy.includes('{"caso": "nueva|variacion|retoque|edicion", "modelo": "<model key>", "loras": [], ') && hoy.includes('"prompt": "...", "negativo": "..."}.') && !hoy.includes('"flujo"'));
    const flujos = C.elegiblesDe({ elegibles: [{ ref: 'propia:aaaaaaaaaaaaaaaa', nombre: 'Retratos', para: 'retratos de estudio', grafo: propia() }], imagenes: cfg, candidatos: cands, modeloFijo: BASE, disponibles: disp });
    const con = R.consigna(disp, { candidatos: cands, flujos });
    check('con flujos: el JSON pide "flujo" (y "modelo")', con.includes('{"caso": "nueva|variacion|retoque|edicion", "modelo": "<model key>", "flujo": "<workflow key, or empty>", "loras": [], '));
    check('la línea del flujo, con sus modelos (el fijo como «the usual model»)', con.includes('- "w1" (Retratos): retratos de estudio. Works with models: "wai-nsfw-illustrious-17", "ponydiffusionv6xl", "sd_xl_base_1.0", the usual model.'));
    check('después de «Models:» y antes de «Cases:» (detalle 11)', con.indexOf('Models:') < con.indexOf('Workflows:') && con.indexOf('Workflows:') < con.indexOf('Cases:'));
    // FEAT-222 — Las LoRAs también entran, salvo en una plantilla «(no LoRAs)».
    check('las reglas: que lo nombre el usuario, vacío si no hay uno mejor y las LoRAs (FEAT-222)', /names one of these workflows, use it/.test(con) && /Leave "flujo" empty/.test(con) && /LoRAs work with these workflows too/.test(con) && /do not choose a workflow marked \(no LoRAs\)/.test(con) && !/LoRAs are not used/.test(con));
    const sin = R.consigna(C.disponiblesDe(config({}, { modelo: BASE }), auto), { flujos: [{ ...flujos[0], compatibles: [C.FIJO] }] });
    check('sin candidatos: en lugar de «Models:», con «the current model»', sin.includes('Works with the current model.') && !sin.includes('Models:') && sin.includes('{"caso": "nueva|variacion|retoque|edicion", "flujo": "<workflow key, or empty>", "loras": [], ') && sin.indexOf('Workflows:') < sin.indexOf('Cases:'));
  });

  // ------------------------------------------------------------------ sanear
  await group('sanear: manda el flujo', () => {
    const cfg = conCandidatos({ seguro_de: { 'sdxl-pony': false, 'sdxl-illustrious': false }, loras: [{ archivo: 'a.safetensors', clave: 'acuarela', familias: ['sdxl'], fuerza: 0.8, activo: true }] });
    const cands = C.candidatosDe(cfg, auto);
    const disp = C.disponiblesDe(cfg, auto);
    const w = { clave: 'w1', ref: 'propia:aaaaaaaaaaaaaaaa', nombre: 'Retratos', compatibles: ['ponydiffusionv6xl', C.FIJO] };
    const s = (o, extra = {}) => R.sanear({ caso: 'nueva', prompt: 'a fox', ...o }, { disponibles: disp, candidatos: cands, flujos: [w], ...extra });
    const a = s({ flujo: 'W1', modelo: 'ponydiffusionv6xl', loras: ['acuarela'] });
    check('el flujo y un candidato compatible: ese, con modeloAuto, flujoRef y la LoRA (FEAT-222)', a.flujoRef === w.ref && a.flujoAuto === true && a.modelo === PONY && a.modeloAuto === true && a.loras.length === 1 && a.loras[0].clave === 'acuarela' && a.flujoNombre === 'Retratos' && a.caso === 'nueva', JSON.stringify(a));
    const sl = s({ flujo: 'w1', modelo: 'ponydiffusionv6xl', loras: ['acuarela'] }, { flujos: [{ ...w, conLoras: false }] });
    check('una plantilla sin LoRAs: sin LoRAs, como en 2.29', sl.flujoRef === w.ref && sl.loras.length === 0 && sl.lorasPedidas.join() === 'acuarela', JSON.stringify(sl));
    const b = s({ flujo: 'w1', modelo: 'wai-nsfw-illustrious-17' });
    // FEAT-225 — Antes iba el primero de compatibles; ahora se descarta la plantilla y va el elegido, con el motivo.
    check('un candidato que no es compatible: sin la plantilla, con el elegido y el motivo (FEAT-225)', !b.flujoRef && b.modelo === WAI && b.modeloAuto === true && b.flujoDescartado === 'w1' && /wai-nsfw-illustrious-17 y «Retratos» no lo acepta/.test(b.flujoMotivo), JSON.stringify(b));
    const bn = s({ flujo: 'w1', modelo: 'wai-nsfw-illustrious-17' }, { mensaje: 'hacelo con la plantilla Retratos' });
    check('el mensaje nombra la plantilla: el primero de compatibles, con modeloCambiado (FEAT-225)', bn.flujoRef === w.ref && bn.modelo === PONY && bn.modeloAuto === true && bn.modeloCambiado === 'wai-nsfw-illustrious-17', JSON.stringify(bn));
    const c = R.sanear({ caso: 'nueva', prompt: 'a fox', flujo: 'w1' }, { disponibles: disp, candidatos: cands, flujos: [{ ...w, compatibles: [C.FIJO] }] });
    check('compatibles = fijo: sin modelo y modeloAuto false', c.flujoRef && !c.modelo && c.modeloAuto === false);
    const v = R.sanear({ caso: 'variacion', prompt: 'a fox', flujo: 'w1' }, { disponibles: C.disponiblesDe(cfg, { ...auto, desdeFoto: true }), candidatos: C.candidatosDe(cfg, { ...auto, desdeFoto: true }), flujos: [w], desdeFoto: true });
    check('una variación: se descarta (flujoDescartado) y sigue como hoy', !v.flujoRef && v.flujoDescartado === 'w1' && v.caso === 'variacion');
    const f = R.sanear({ caso: 'nueva', prompt: 'a fox', flujo: 'w1' }, { disponibles: C.disponiblesDe(cfg, { ...auto, desdeFoto: true }), flujos: [w], desdeFoto: true, base: 'fija' });
    check('con base fija: se descarta', !f.flujoRef && f.flujoDescartado === 'w1');
    check('una clave que no se ofreció: flujoDescartado', s({ flujo: 'w9' }).flujoDescartado === 'w9' && !s({ flujo: 'w9' }).flujoRef);
    check('sin flujos: sanear como hoy (ni flujoDescartado)', !('flujoDescartado' in R.sanear({ caso: 'nueva', prompt: 'a fox', flujo: 'w1' }, { disponibles: disp, candidatos: cands })));
    check('sin "flujo": como hoy (con LoRAs)', !s({ loras: ['acuarela'] }).flujoRef && s({ loras: ['acuarela'] }).loras.length === 1);
  });

  // ------------------------------------------------------ armarPedido y el log
  await group('armarPedido con el flujo, y la línea del log', () => {
    const cfg = config({}, { modelo: WAI, hires_de: { 'sdxl-illustrious': true } });
    const pi = P.PERFILES.get('sdxl-illustrious');
    const flujo = F.flujoDePropia(propia(), null, 'Retratos');
    const a = armarPedido({ seccion: cfg, caso: 'nueva', modelo: PONY, perfil: pi, pedido: { prompt: 'a fox', negativo: 'blurry', ancho: 832, alto: 1216 }, loras: [{ clave: 'x', archivo: 'x.safetensors', fuerza: 1 }], flujo });
    check('usa el flujo, sin hires del plugin y con la LoRA en un hueco (FEAT-222)', a.ok && a.resuelto === flujo && !a.hires && a.usadas.length === 1);
    const sinL = armarPedido({ seccion: cfg, caso: 'nueva', modelo: PONY, perfil: pi, pedido: { prompt: 'a fox', negativo: 'blurry', ancho: 832, alto: 1216 }, loras: [{ clave: 'x', archivo: 'x.safetensors', fuerza: 1 }], flujo: F.flujoDePropia(propia(), null, 'Retratos', { conLoras: false }) });
    check('una plantilla sin LoRAs: ninguna', sinL.ok && sinL.usadas.length === 0);
    check('los datos de una nueva, con el prefijo y el negativo fijo del perfil una sola vez', a.datos.prompt.split(pi.prompt.prefijo || '§').length <= 2 && a.datos.negativo.includes('blurry') && a.datos.modelo === PONY && a.datos.ancho === 832);
    const l = lineaDeImagen({ caso: 'nueva', perfil: pi, modelo: PONY, resuelto: flujo, datos: a.datos, hires: false, pedida: { ancho: 832, alto: 1216 }, real: { ancho: 832, alto: 1216 }, segundos: 12, sinHires: true });
    check('la línea: «lo eligió el refinador» y «sin la segunda pasada del plugin»', l === `[imagenes] Lista (nueva): perfil sdxl-illustrious, modelo ${PONY}, 832×1216, flujo Retratos (lo eligió el refinador); sin la segunda pasada del plugin, 12 s.`, l);
    const propio = { ...flujo, elegido: undefined, nombre: 'mio.json' };
    check('un flujo propio (FEAT-212) sigue diciendo «flujo propio»', /flujo propio, flujo mio\.json/.test(lineaDeImagen({ caso: 'nueva', perfil: pi, modelo: PONY, resuelto: propio, datos: a.datos, hires: false, pedida: { ancho: 1, alto: 1 }, real: { ancho: 1, alto: 1 } })));
    const v = armarPedido({ seccion: cfg, caso: 'nueva', modelo: PONY, perfil: pi, pedido: { prompt: 'a', ancho: 1024, alto: 1024 }, flujo: { ok: false } });
    check('un flujo que no vale no se usa (va el de siempre)', v.ok && !v.resuelto.elegido);
  });

  await group('generar: el tope de tiempo de un flujo con dos samplers', async () => {
    const cuanto = async (flujo) => {
      let t = 1_000_000;
      const inicio = t;
      const resp = (cuerpo) => ({ ok: true, status: 200, json: async () => cuerpo });
      const fetchImpl = async (url) => {
        const u = new URL(url);
        if (u.pathname === '/prompt') return resp({ prompt_id: 'p1', node_errors: {} });
        if (u.pathname === '/queue') return resp({ queue_running: [[0, 'p1']], queue_pending: [] });
        return resp({});
      };
      const p = crearComfyui({ config: config({}, { tiempo_s: 10 }), catalogoDe: () => null, fetchImpl, ahora: () => t, esperar: async (ms) => { t += ms; await new Promise((r) => setImmediate(r)); } });
      const r = await p.generar({ caso: 'nueva', modelo: WAI, perfil: P.PERFILES.get('sdxl-illustrious'), prompt: 'x', ancho: 832, alto: 1216, destino: path.join(raiz, `tiempo-${flujo ? flujo.samplers : 0}`), flujo });
      return { codigo: r.codigo, ms: t - inicio };
    };
    const uno = await cuanto(F.flujoDePropia(propia(), null, 'uno'));
    const dos = await cuanto(F.flujoDePropia(propia({ extra: { 13: { class_type: 'KSampler', inputs: { seed: 9, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['3', 0] } } } }), null, 'dos'));
    check('con dos samplers espera 20 s más (10 s × 3 contra 10 s)', uno.codigo === 'tiempo' && dos.codigo === 'tiempo' && dos.ms - uno.ms === 20000, JSON.stringify({ uno, dos }));
  });

  // ------------------------------------------------------------- Ajustes
  await group('flujo_automatico en Ajustes', () => {
    check('prendido por defecto', A.defectos().comfyui.flujo_automatico === true);
    check('normalizar respeta false y avisa con otro tipo', A.normalizar({ comfyui: { flujo_automatico: false } }).imagenes.comfyui.flujo_automatico === false && A.normalizar({ comfyui: { flujo_automatico: 'no' } }).avisos.some((x) => /flujo_automatico/.test(x)));
    const aplica = (pedido, datos = {}) => A.aplicarImagenes({ imagenes: copia(datos) }, pedido).imagenes;
    check('el PUT lo acepta como booleano y rechaza otro tipo', aplica({ comfyui: { flujo_automatico: false } }).comfyui.flujo_automatico === false && /flujo_automatico/.test(tira(() => aplica({ comfyui: { flujo_automatico: 1 } })).campo));
    const v = ajustesV2({ imagenes: A.leerImagenes({ imagenes: { comfyui: { flujo_automatico: false } } }).imagenes }).imagenes;
    check('la vista v2 lo trae (la señal de Desktop)', v.comfyui.flujo_automatico === false && ajustesV2({ imagenes: A.defectos() }).imagenes.comfyui.flujo_automatico === true);
  });

  // ---------------------------------------------------- biblioteca y taller
  await group('La biblioteca: marcar una propia para el refinador', async () => {
    const cfg = config({}, { modelo: WAI });
    const logs = [];
    const t = crearTaller({ leerConfig: () => cfg, proceso: { comprobar: async () => 'ok', levantar: () => null, estado: async () => ({}), anotarUso() {} }, dirAdjuntos: () => path.join(raiz, 'datos', 'adjuntos'), fetchImpl: async () => ({ ok: false, status: 404 }), catalogoDe: () => null, cola: { podar() {}, invalidarMapas() {} }, publicar() {}, tiempos: { vuelta: 1e9 }, log: (m) => logs.push(m) });
    const g1 = t.guardarPlantilla({ nombre: 'Retratos', grafo: propia() });
    const dos = t.guardarPlantilla({ nombre: 'Sin títulos', grafo: propia({ titulos: ['', ''], extra: { 13: { class_type: 'KSampler', inputs: { seed: 5, model: ['4', 0], positive: ['14', 0], negative: ['7', 0], latent_image: ['5', 0] } }, 14: { class_type: 'CLIPTextEncode', inputs: { text: 'otro', clip: ['4', 1] } } } }) });
    const foto = t.guardarPlantilla({ nombre: 'Con foto', grafo: propia({ extra: { 20: { class_type: 'LoadImage', inputs: { image: 'a.png' } } } }) });
    const lista = t.plantillas();
    const fila = (id) => lista.plantillas.find((x) => x.id === id);
    check('plantillas(): la señal flujos.tope y los campos de cada propia', lista.flujos && lista.flujos.tope === 6 && fila(g1.id).elegible === false && fila(g1.id).motivoNoElegible === null && fila(g1.id).necesita.length === 0 && fila(g1.id).nodosDeTexto.length === 2);
    check('una que necesita el prompt, y una que no puede', fila(dos.id).necesita.join() === 'prompt' && /LoadImage/.test(fila(foto.id).motivoNoElegible) && fila(foto.id).necesita.length === 0);
    check('las plugin: también traen elegible false (sin motivo)', fila('plugin:nueva').elegible === false && !('motivoNoElegible' in fila('plugin:nueva')));
    check('400: una plugin:, sin elegible, sin para', t.elegible({ id: 'plugin:nueva', elegible: true, para: 'x' }).motivo === 'id' && t.elegible({ id: g1.id }).motivo === 'elegible' && t.elegible({ id: g1.id, elegible: true }).motivo === 'para' && t.elegible({ id: g1.id, elegible: true, para: 'a\nb' }).motivo === 'para');
    check('404: una que no existe', t.elegible({ id: 'propia:zzzzzzzzzzzzzzzz', elegible: true, para: 'x' }).status === 404);
    const nec = t.elegible({ id: dos.id, elegible: true, para: 'otro' });
    check('400 con necesita, y con las marcas sí', nec.status === 400 && nec.necesita.join() === 'prompt' && t.elegible({ id: dos.id, elegible: true, para: 'otro', marcas: { prompt: '14' } }).ok);
    check('400 con marcas mal formadas, o una que no puede', t.elegible({ id: dos.id, elegible: true, para: 'x', marcas: { prompt: 'a b' } }).motivo === 'marcas' && t.elegible({ id: foto.id, elegible: true, para: 'x' }).motivo === 'grafo');
    const ok = t.elegible({ id: g1.id, elegible: true, para: '  retratos de estudio  ' });
    check('marcarla: { ok, id, elegible, para } recortado', ok.ok && ok.id === g1.id && ok.elegible === true && ok.para === 'retratos de estudio');
    const fe = t.flujosElegibles();
    check('flujosElegibles: las dos marcadas, con su grafo y sus marcas', fe.length === 2 && fe.find((x) => x.ref === g1.id).grafo[6].inputs.text === 'masterpiece, a fox' && fe.find((x) => x.ref === dos.id).marcas.prompt === '14');
    check('plantillas() la muestra marcada', t.plantillas().plantillas.find((x) => x.id === g1.id).elegible === true && t.plantillas().plantillas.find((x) => x.id === g1.id).para === 'retratos de estudio');
    const des = t.elegible({ id: dos.id, elegible: false });
    const b = JSON.parse(fs.readFileSync(path.join(raiz, 'taller', 'biblioteca.json'), 'utf8'));
    check('desmarcar: se borran elegible y marcas, y para queda', des.ok && des.para === 'otro' && !b.items[dos.id].elegible && !b.items[dos.id].marcas && b.items[dos.id].para === 'otro');
    // El tope: 6, contando solo las que existen.
    const mas = [];
    for (let i = 0; i < 6; i++) mas.push(t.guardarPlantilla({ nombre: `Más ${i}`, grafo: propia() }).id);
    for (const id of mas.slice(0, 5)) t.elegible({ id, elegible: true, para: 'x' });
    const septima = t.elegible({ id: mas[5], elegible: true, para: 'x' });
    check('la séptima: 409', septima.status === 409 && septima.motivo === 'tope');
    t.borrarPlantilla({ id: mas[0] });
    check('borrar una marcada libera el lugar', t.elegible({ id: mas[5], elegible: true, para: 'x' }).ok);
    const ruta = path.join(raiz, 'taller', 'biblioteca.json');
    const crudo = JSON.parse(fs.readFileSync(ruta, 'utf8'));
    crudo.items[mas[1]].para = '';
    crudo.items['plugin:nueva'] = { carpeta: null, usos: 1, elegible: true, para: 'x' };
    crudo.items[mas[2]].marcas = { prompt: 'a b' };
    fs.writeFileSync(ruta, JSON.stringify(crudo));
    const fe2 = t.flujosElegibles();
    check('leer(): elegible sin para se baja (con una línea en el log, una vez), una plugin: no cuenta y una marca mala se descarta', !fe2.some((x) => x.ref === mas[1]) && !fe2.some((x) => x.ref === 'plugin:nueva') && fe2.find((x) => x.ref === mas[2]).marcas === null && logs.filter((m) => m.includes(mas[1])).length === 1 && (t.flujosElegibles(), logs.filter((m) => m.includes(mas[1])).length === 1), JSON.stringify(logs));
    const muchos = propia();
    for (let i = 0; i < 20; i++) muchos[`t${i}`] = { class_type: 'CLIPTextEncode', inputs: { text: 'x'.repeat(500) } };
    t.guardarPlantilla({ nombre: 'Veinte textos', grafo: muchos });
    check('la caché de la lista sigue sin el grafo, también con 20 nodos de texto', t.plantillas().ok && [...t._cacheFilas.values()].every((c) => !('grafo' in c.fila) && JSON.stringify(c).length < 20000));
    // La ruta.
    const ruta2 = rutasMutacionV2({ nucleo: {}, cola: {}, ctx: {}, chatTerminal: 'x', registro: {}, idem: { porId: () => null }, recorte: '', imagenes: {}, taller: () => t }).find((x) => x.patron.test('/api/v2/taller/biblioteca:elegible'));
    const resp = ruta2 ? await ruta2.fn({ cuerpo: { id: 'plugin:nueva', elegible: true, para: 'x' }, p: [], url: new URL('http://x/') }) : null;
    check('la ruta POST /api/v2/taller/biblioteca:elegible llega a elegible', Boolean(ruta2) && ruta2.metodo === 'POST' && JSON.stringify(resp).includes('id'), JSON.stringify(resp));
    cfg.taller = { ...cfg.taller, activo: false };
    check('con el taller apagado: flujosElegibles da []', t.flujosElegibles().length === 0);
    t.parar();
  });

  // ---------------------------------------------------------------- cola
  const clave = 'alya';
  const registro = { tarea: (id) => tareas.obtener(id), actualizar: (id, c) => tareas.actualizar(id, c) };
  const nuevaTarea = () => { const t = tareas.crear({ carril: 'alma', origen: 'telegram', sujeto: { tipo: 'alma', clave }, pedido: 'hola' }); tareas.actualizar(t.id, { estado: 'ok' }); return t.id; };
  const entrada = (id, n = 1) => (tareas.obtener(id).imagenes || []).find((e) => e.n === n);
  const prov = (id, fn = () => ({ ok: true })) => ({ id, vistos: [], async generar(op) { this.vistos.push(op); const r = await fn(op, this.vistos.length); if (!r.ok) return { proveedor: id, ...r }; const ruta = `${op.destino}.png`; fs.writeFileSync(ruta, PNG); return { ok: true, ruta, tipo: 'image/png', ancho: op.ancho, alto: op.alto, semilla: 5, proveedor: id, modelo: op.modelo || null }; } });
  /** Un refinador que elige el flujo y el modelo (con el `sanear` de verdad). */
  const elige = (flujo, modelo = '') => ({ async refinar(o) { return { ...R.sanear({ caso: 'nueva', prompt: 'a fox', loras: ['acuarela'], flujo, modelo }, { disponibles: o.disponibles, candidatos: o.candidatos, desdeFoto: o.desdeFoto, base: o.base, flujos: o.flujos }), refinado: true, vistos: o.flujos }; }, sinRefinar: R.sinRefinar });
  const REF = 'propia:aaaaaaaaaaaaaaaa';
  let elegibles = [];
  const unElegible = (o = {}) => ({ ref: REF, nombre: 'Retratos', para: 'retratos', grafo: propia(), marcas: null, ...o });
  const armar = ({ provs, cfg, ref, logs = [] }) => crearColaImagenes({ registro, proveedor: (id) => provs[id] || null, leerConfig: cfg, refinador: ref, vision: { llamar: async () => ({ ok: false }) }, manual: () => false, catalogoDe: async () => null, catalogoEnCache: () => null, log: (m) => logs.push(m), env: process.env, taller: { flujosElegibles: () => elegibles, preparar() {}, fallo() {} } });
  const termina = (id, n = 1) => hasta(() => entrada(id, n) && entrada(id, n).estado !== 'generando');
  const cfgCola = (comfy = {}) => config({ refinar: true }, { modelo: BASE, loras: [{ archivo: 'a.safetensors', clave: 'acuarela', familias: ['sdxl'], fuerza: 0.8, activo: true }], seguro_de: { 'sdxl-pony': false, 'sdxl-illustrious': false }, ...comfy });

  await group('La cola: el flujo elegido', async () => {
    elegibles = [unElegible()];
    const c = prov('comfyui');
    const id = nuevaTarea();
    const cola = armar({ provs: { comfyui: c }, cfg: () => cfgCola({ hires_de: { sdxl: true } }), ref: elige('w1') });
    cola.encolar({ tareaId: id, clave, pedido: 'un retrato' });
    await termina(id);
    const e = entrada(id);
    const priv = indice.leer(clave, id, 1);
    check('a generar llegan el flujo (el resuelto), la LoRA (FEAT-222) y sinHires (el perfil tenía hires)', c.vistos[0].flujo && c.vistos[0].flujo.elegido === true && c.vistos[0].loras.length === 1 && c.vistos[0].sinHires === true, JSON.stringify(c.vistos[0] && { loras: c.vistos[0].loras, sinHires: c.vistos[0].sinHires }));
    check('la entrada del turno: flujoAuto, flujoNombre y sinHires', e.estado === 'lista' && e.flujoAuto === true && e.flujoNombre === 'Retratos' && e.sinHires === true && !e.flujoMotivo && !e.loras);
    check('el índice: flujoRef (privado), flujoNombre, flujoAuto, sinHires', priv.flujoRef === REF && priv.flujoNombre === 'Retratos' && priv.flujoAuto === true && priv.sinHires === true && priv.loras.join() === 'acuarela');
    const fila = crearGaleria({ cola, registro, leerConfig: () => cfgCola() }).listar({ alma: clave }).imagenes.find((i) => i.tareaId === id);
    check('la galería: los cuatro, nunca flujoRef', fila.flujoNombre === 'Retratos' && fila.flujoAuto === true && fila.sinHires === true && fila.flujoMotivo === null && !('flujoRef' in fila));
    // «Otra versión»: el mismo flujo, validado otra vez.
    const c2 = prov('comfyui');
    const o = armar({ provs: { comfyui: c2 }, cfg: () => cfgCola(), ref: elige('') }).otra(id, 1);
    await termina(id, o.n);
    check('otra versión: con el mismo flujo', c2.vistos[0] && c2.vistos[0].flujo && c2.vistos[0].flujo.nombre === 'Retratos' && entrada(id, o.n).flujoAuto === true);
    // Con el fijo (modeloAuto false) y el fijo cambiado después: el modelo de la imagen (ronda 1).
    const cf = prov('comfyui');
    const of = armar({ provs: { comfyui: cf }, cfg: () => cfgCola({ modelo: 'otro_sdxl.safetensors' }), ref: elige('') }).otra(id, 1);
    await termina(id, of.n);
    check('otra versión con el fijo cambiado: el modelo de la imagen, el flujo y modeloAuto false', cf.vistos[0] && cf.vistos[0].modelo === BASE && cf.vistos[0].flujo && entrada(id, of.n).modeloAuto === false && entrada(id, of.n).flujoAuto === true, JSON.stringify(cf.vistos[0] && cf.vistos[0].modelo));
    // …y desmarcada en el medio: el de siempre, con su motivo.
    elegibles = [];
    const c3 = prov('comfyui');
    const logs = [];
    const o3 = armar({ provs: { comfyui: c3 }, cfg: () => cfgCola(), ref: elige(''), logs }).otra(id, 1);
    await termina(id, o3.n);
    check('otra versión de una desmarcada: el de siempre, flujoMotivo (con su nombre) y su log', c3.vistos[0] && !c3.vistos[0].flujo && entrada(id, o3.n).flujoAuto === false && /ya no se puede elegir/.test(entrada(id, o3.n).flujoMotivo) && entrada(id, o3.n).flujoNombre === 'Retratos' && logs.some((l) => /el flujo elegido no va/.test(l)));
  });

  await group('La cola: el reintento con el flujo de siempre', async () => {
    elegibles = [unElegible()];
    const c = prov('comfyui', (op, n) => (n === 1 ? { ok: false, codigo: 'fallo-del-flujo' } : { ok: true }));
    const id = nuevaTarea();
    const logs = [];
    armar({ provs: { comfyui: c }, cfg: () => cfgCola(), ref: elige('w1'), logs }).encolar({ tareaId: id, clave, pedido: 'un retrato' });
    await termina(id);
    const e = entrada(id);
    const priv = indice.leer(clave, id, 1);
    check('falla el flujo: una vez más sin él', c.vistos.length === 2 && c.vistos[0].flujo && !c.vistos[1].flujo && e.estado === 'lista');
    check('el primero con la LoRA (FEAT-222); el reintento con las que pidió el refinador (ronda 1)', c.vistos[0].loras.length === 1 && c.vistos[1].loras.length === 1 && c.vistos[1].loras[0].clave === 'acuarela' && priv.loras.join() === 'acuarela', JSON.stringify(c.vistos.map((v) => v.loras)));
    // Desmarcada mientras refinaba: el de siempre, con las LoRAs.
    const c5 = prov('comfyui');
    const id5 = nuevaTarea();
    const quita = { async refinar(o) { const r = await elige('w1').refinar(o); elegibles = []; return r; }, sinRefinar: R.sinRefinar };
    armar({ provs: { comfyui: c5 }, cfg: () => cfgCola(), ref: quita }).encolar({ tareaId: id5, clave, pedido: 'un retrato' });
    await termina(id5);
    check('desmarcada en el medio: sin el flujo y con la LoRA', !c5.vistos[0].flujo && c5.vistos[0].loras.length === 1 && /ya no se puede elegir/.test(entrada(id5).flujoMotivo || ''));
    elegibles = [unElegible()];
    check('la entrada: flujoAuto false, flujoMotivo «<nombre> falló» y el nombre se conserva', e.flujoAuto === false && e.flujoMotivo === 'Retratos falló' && e.flujoNombre === 'Retratos' && !e.sinHires);
    check('el turno dice sinHires false al volver al flujo de siempre (ronda 2)', e.sinHires === false);
    check('el índice sin flujoRef (reintentar ya no lo usa)', priv.flujoRef === null && priv.flujoMotivo === 'Retratos falló' && logs.some((l) => /falló \(fallo-del-flujo\); va otra vez/.test(l)));
    const t = prov('comfyui', () => ({ ok: false, codigo: 'tiempo' }));
    const id2 = nuevaTarea();
    const logs2 = [];
    armar({ provs: { comfyui: t }, cfg: () => cfgCola(), ref: elige('w1'), logs: logs2 }).encolar({ tareaId: id2, clave, pedido: 'un retrato' });
    await termina(id2);
    check('tiempo: no se reintenta, y el log lo dice (detalle 7)', t.vistos.length === 1 && entrada(id2).estado === 'error' && logs2.some((l) => /se pasó del tiempo; no se reintenta/.test(l)));
    check('una que falló por tiempo conserva flujoRef para reintentar', indice.leer(clave, id2, 1).flujoRef === REF);
  });

  await group('La cola: cuándo no se ofrece y el modelo', async () => {
    elegibles = [unElegible()];
    const c = prov('comfyui');
    const id = nuevaTarea();
    let vistos = null;
    const ref = { async refinar(o) { vistos = o.flujos; return R.sinRefinar('x', { disponibles: o.disponibles }); }, sinRefinar: R.sinRefinar };
    armar({ provs: { comfyui: c }, cfg: () => cfgCola({ flujo_automatico: false }), ref }).encolar({ tareaId: id, clave, pedido: 'x' });
    await termina(id);
    check('con flujo_automatico apagado: el refinador no recibe flujos', vistos === null && !c.vistos[0].flujo);
    const id2 = nuevaTarea();
    const c2 = prov('comfyui');
    armar({ provs: { comfyui: c2 }, cfg: () => cfgCola({ candidatos: CANDIDATOS }), ref: elige('w1', 'ponydiffusionv6xl') }).encolar({ tareaId: id2, clave, pedido: 'x' });
    await termina(id2);
    check('con candidatos: el flujo y el candidato compatible', c2.vistos[0].flujo && c2.vistos[0].modelo === PONY && entrada(id2).modeloAuto === true && entrada(id2).flujoAuto === true);
    const id3 = nuevaTarea();
    const c3 = prov('comfyui');
    elegibles = [unElegible({ grafo: propiaFlux() })];
    const logs = [];
    armar({ provs: { comfyui: c3 }, cfg: () => cfgCola(), ref: elige('w1'), logs }).encolar({ tareaId: id3, clave, pedido: 'x' });
    await termina(id3);
    check('un flujo sin modelo compatible no se ofrece (y sin flujos ofrecidos, "w1" no cuenta)', !c3.vistos[0].flujo && logs.some((l) => /ningún modelo sirve/.test(l)) && !entrada(id3).flujoNombre);
    // ComfyUI no responde y la hace agy: no la hizo ComfyUI.
    elegibles = [unElegible()];
    const agy = prov('antigravity');
    const caido = prov('comfyui', () => ({ ok: false, codigo: 'no-responde' }));
    const id4 = nuevaTarea();
    armar({ provs: { antigravity: agy, comfyui: caido }, cfg: () => ({ ...cfgCola(), orden: ['comfyui', 'antigravity'] }), ref: elige('w1') }).encolar({ tareaId: id4, clave, pedido: 'x' });
    await termina(id4);
    const e4 = entrada(id4);
    check('elegido pero la hizo agy: flujoAuto false, «no la hizo ComfyUI» y agy sin flujo', caido.vistos[0].flujo && !agy.vistos[0].flujo && e4.proveedor === 'antigravity' && e4.flujoAuto === false && e4.flujoMotivo === 'no la hizo ComfyUI' && indice.leer(clave, id4, 1).flujoRef === null, JSON.stringify(e4));
  });

  // --------------------------------------------------- turno y contrato
  await group('El turno y el contrato', () => {
    const n = tareas.normalizarImagen({ n: 1, estado: 'lista', flujoNombre: 'x'.repeat(100), flujoAuto: 1, flujoMotivo: 'y'.repeat(200), sinHires: true });
    check('normalizarImagen: topes y booleanos', n.flujoNombre.length === 80 && n.flujoAuto === true && n.flujoMotivo.length === 120 && n.sinHires === true);
    check('camposDeImagen: por defecto, sin flujo', (() => { const c = camposDeImagen({ archivo: 'a', tipo: 'image/png', externo: false, sha256: 'x', proveedor: 'comfyui', bytes: 1 }); return c.flujoRef === null && c.flujoAuto === false && c.flujoNombre === null && c.sinHires === false && !('flujo' in c); })());
    check('imagenesDe: los emite solo si están', imagenesDe([{ n: 1, estado: 'lista', flujoNombre: 'R', flujoAuto: true, sinHires: true }])[0].flujoNombre === 'R' && !('flujoNombre' in imagenesDe([{ n: 1, estado: 'lista' }])[0]) && !('flujoRef' in imagenesDe([{ n: 1, estado: 'lista', flujoRef: REF }])[0]));
    const c = JSON.parse(fs.readFileSync(path.join(RAIZ, 'telegram-bridge/web/contrato-v2.json'), 'utf8'));
    const tm = tareas.crear({ carril: 'alma', origen: 'telegram', sujeto: { tipo: 'alma', clave: 'alya' }, pedido: 'hola' });
    tareas.actualizar(tm.id, { estado: 'ok', imagenes: [{ n: 1, estado: 'lista', proveedor: 'comfyui', flujoNombre: 'Retratos', flujoAuto: true, sinHires: true }, { n: 2, estado: 'lista', proveedor: 'comfyui', flujoNombre: 'Retratos', flujoAuto: false, flujoMotivo: 'Retratos falló' }, { n: 3, estado: 'lista' }] });
    const turno = turnoDe(tareas.obtener(tm.id), { recorte: '…' });
    const malo = copia(turno); malo.imagenes[0].flujoAuto = 'si';
    check('un turno con los campos y otro sin ellos valen contra el contrato; con un texto en flujoAuto, no', validar(c, 'turno', turno).length === 0 && validar(c, 'turno', malo).length > 0 && !('flujoNombre' in turno.imagenes[2]), JSON.stringify(validar(c, 'turno', turno)));
  });
}

main().then(() => { report(); try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {} }).catch((err) => { console.error(err); try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {} process.exit(1); });
