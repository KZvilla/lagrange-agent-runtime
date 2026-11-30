/**
 * FEAT-222 S1 — Las LoRAs de Ajustes también entran con el flujo que elige el refinador. Los huecos que `flujoDePropia`
 * agrega a una propia (y que, puenteados, dan el grafo original), `claveNormal`/`buscarLora`, la lectura tolerante de una
 * repetida, `lorasModelo`, la consigna, `sanear` con las LoRAs nombradas en el mensaje y la red (b), la casilla «Con LoRAs»
 * (`sinLoras` en la biblioteca, la ruta y `plantillas()`), la cola y la línea del log.
 *
 * Sin red, sin agy y sin ComfyUI.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat222-'));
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
const C = require('../mcp-server/imagenes/casos.js');
const R = require('../mcp-server/imagenes/refinador.js');
const sondaVision = require('../mcp-server/imagenes/sonda-vision.js');

const PNG = sondaVision.pngSolido(8, [10, 200, 10]);
const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hasta = async (cond, ms = 3000) => { const fin = Date.now() + ms; while (Date.now() < fin) { if (cond()) return true; await new Promise((r) => setTimeout(r, 5)); } return cond(); };
const config = (extra = {}, comfy = {}) => { const d = A.defectos(); return { ...d, orden: ['comfyui'], alma_la_ve: false, ...extra, comfyui: { ...d.comfyui, ...comfy } }; };
const auto = { manual: () => false };

const WAI = 'WAI-Nsfw-Illustrious-17.safetensors';
const BASE = 'sd_xl_base_1.0.safetensors';
const FLUX = 'flux1-dev.safetensors';
const LORAS = [
  { archivo: 'a.safetensors', clave: 'Acuarela', familias: ['sdxl'], fuerza: 0.8, activo: true },
  { archivo: 'm.safetensors', clave: 'Micro detalles', familias: ['sdxl'], fuerza: 0.8, activo: true, palabra: 'addmicrodetails' },
  { archivo: 'g.safetensors', clave: 'Gótico', familias: ['sdxl'], fuerza: 0.8, activo: true }
];

/** Una propia SDXL como las que guarda el taller. */
const propia = ({ extra = {} } = {}) => ({
  3: { class_type: 'KSampler', inputs: { seed: 123, steps: 25, cfg: 6, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] } },
  4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: WAI } },
  5: { class_type: 'EmptyLatentImage', inputs: { width: 832, height: 1216, batch_size: 1 } },
  6: { class_type: 'CLIPTextEncode', inputs: { text: 'masterpiece, a fox', clip: ['4', 1] }, _meta: { title: 'Prompt' } },
  7: { class_type: 'CLIPTextEncode', inputs: { text: 'lowres', clip: ['4', 1] }, _meta: { title: 'Negativo' } },
  8: { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
  9: { class_type: 'SaveImage', inputs: { filename_prefix: 'x', images: ['8', 0] } },
  ...extra
});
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
/** Con cero LoRAs, el grafo con huecos puenteado tiene que ser el de `conLoras: false`. */
const puenteaIgual = (g) => {
  const con = F.flujoDePropia(g, null, 'x');
  const sin = F.flujoDePropia(g, null, 'x', { conLoras: false });
  return con.ok && sin.ok && igual(F.puentear(con.flujo, con.huecos, 0), sin.flujo);
};

async function main() {
  const { armarPedido, lineaDeImagen } = await importar('telegram-bridge/imagenes/comfyui.js');
  const tareas = await importar('telegram-bridge/tareas.js');
  const { crearColaImagenes } = await importar('telegram-bridge/imagenes-cola.js');
  const { crearTaller } = await importar('telegram-bridge/imagenes/taller.js');

  // ------------------------------------------------------------ los huecos
  await group('flujoDePropia: los huecos de LoRA', () => {
    const r = F.flujoDePropia(propia(), null, 'Retratos');
    const [h1, h2, h3, h4] = r.huecos;
    check('cuatro huecos LoraLoader, después del mayor id', r.huecos.join() === '10,11,12,13' && r.huecos.every((h) => r.flujo[h].class_type === 'LoraLoader'), r.huecos.join());
    check('encadenados desde el cargador (model y clip)', igual(r.flujo[h1].inputs.model, ['4', 0]) && igual(r.flujo[h1].inputs.clip, ['4', 1]) && igual(r.flujo[h2].inputs.model, [h1, 0]) && igual(r.flujo[h4].inputs.clip, [h3, 1]));
    check('los marcadores de las plantillas', r.flujo[h1].inputs.lora_name === '{{lora_1}}' && r.flujo[h4].inputs.strength_model === '{{lora_4_fuerza}}' && r.flujo[h4].inputs.strength_clip === '{{lora_4_fuerza}}');
    check('el sampler y los textos toman el último hueco; la VAE (salida 2) no se toca', igual(r.flujo[3].inputs.model, [h4, 0]) && igual(r.flujo[6].inputs.clip, [h4, 1]) && igual(r.flujo[7].inputs.clip, [h4, 1]) && igual(r.flujo[8].inputs.vae, ['4', 2]));
    check('con cero LoRAs, puentear da el grafo original', puenteaIgual(propia()));
    const dos = F.puentear(r.flujo, r.huecos, 2);
    check('con dos LoRAs, el sampler toma el segundo hueco', igual(dos[3].inputs.model, [h2, 0]) && igual(dos[6].inputs.clip, [h2, 1]) && !(h3 in dos) && !(h4 in dos));
    check('conLoras false: sin huecos, como en 2.29', F.flujoDePropia(propia(), null, 'x', { conLoras: false }).huecos.length === 0);
    // Dos samplers y una LoRA propia de la plantilla.
    const conDos = propia({ extra: { 11: { class_type: 'KSampler', inputs: { seed: 1, steps: 10, cfg: 6, sampler_name: 'euler', scheduler: 'normal', denoise: 0.5, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['3', 0] } } } });
    const r2 = F.flujoDePropia(conDos, null, 'x');
    check('dos samplers: los dos toman el último hueco, y puenteado es el original', igual(r2.flujo[3].inputs.model, [r2.huecos[3], 0]) && igual(r2.flujo[11].inputs.model, [r2.huecos[3], 0]) && puenteaIgual(conDos));
    const conPropia = propia({ extra: { 20: { class_type: 'LoraLoader', inputs: { model: ['4', 0], clip: ['4', 1], lora_name: 'mia.safetensors', strength_model: 1, strength_clip: 1 } } } });
    conPropia[3].inputs.model = ['20', 0]; conPropia[6].inputs.clip = ['20', 1]; conPropia[7].inputs.clip = ['20', 1];
    const r3 = F.flujoDePropia(conPropia, null, 'x');
    check('una LoRA propia queda después de los huecos, y puenteado es el original', igual(r3.flujo[20].inputs.model, [r3.huecos[3], 0]) && r3.flujo[20].inputs.lora_name === 'mia.safetensors' && puenteaIgual(conPropia));
    // Auditoría de la implementación (3) — CLIPSetLastLayer entre el cargador y los textos, y un ModelSampling* al sampler.
    const conCapa = propia({ extra: { 21: { class_type: 'CLIPSetLastLayer', inputs: { stop_at_clip_layer: -2, clip: ['4', 1] } }, 22: { class_type: 'ModelSamplingDiscrete', inputs: { sampling: 'v_prediction', zsnr: false, model: ['4', 0] } } } });
    conCapa[6].inputs.clip = ['21', 0]; conCapa[7].inputs.clip = ['21', 0]; conCapa[3].inputs.model = ['22', 0];
    const r7 = F.flujoDePropia(conCapa, null, 'x');
    check('CLIPSetLastLayer y ModelSampling toman el último hueco; los textos siguen en la capa; puenteado, el original', igual(r7.flujo[21].inputs.clip, [r7.huecos[3], 1]) && igual(r7.flujo[22].inputs.model, [r7.huecos[3], 0]) && igual(r7.flujo[6].inputs.clip, ['21', 0]) && puenteaIgual(conCapa));
    // Un par literal no es un id libre.
    const conLiteral = propia({ extra: { 15: { class_type: 'Nota', inputs: { tam: [30, 0] } } } });
    const r4 = F.flujoDePropia(conLiteral, null, 'x');
    check('los ids saltan el primer número de un par literal', r4.ok && Number(r4.huecos[0]) > 30 && igual(r4.flujo[15].inputs.tam, [30, 0]), r4.huecos.join());
    // UNET.
    const rf = F.flujoDePropia(propiaFlux(), null, 'Flux');
    check('UNET: LoraLoaderModelOnly sin clip, el DualCLIPLoader no se toca', rf.ok && rf.huecos.every((h) => rf.flujo[h].class_type === 'LoraLoaderModelOnly' && !('clip' in rf.flujo[h].inputs)) && igual(rf.flujo[12].inputs.model, [rf.huecos[3], 0]) && igual(rf.flujo[6].inputs.clip, ['2', 0]), rf.motivo);
    check('UNET: con cero LoRAs, el original', puenteaIgual(propiaFlux()));
    // Ronda 2 (H4) — Un checkpoint de Flux (flux-fp8): LoraLoaderModelOnly, como su plantilla; el CLIP no se toca.
    const fp8 = propia({ extra: { 30: { class_type: 'FluxGuidance', inputs: { guidance: 3.5, conditioning: ['6', 0] } } } });
    fp8[4].inputs.ckpt_name = 'flux1-dev-fp8.safetensors'; fp8[3].inputs.positive = ['30', 0];
    const r5 = F.flujoDePropia(fp8, null, 'x');
    check('checkpoint de Flux: LoraLoaderModelOnly y el CLIP sigue del cargador', r5.ok && r5.huecos.every((h) => r5.flujo[h].class_type === 'LoraLoaderModelOnly') && igual(r5.flujo[6].inputs.clip, ['4', 1]) && puenteaIgual(fp8), r5.motivo);
    // Ronda 2 (H7) — Un literal con el primer elemento en texto tampoco es un id libre.
    const conTexto = propia({ extra: { 15: { class_type: 'Nota', inputs: { tam: ['40', 0] } } } });
    const r6 = F.flujoDePropia(conTexto, null, 'x');
    check('los ids saltan también un literal ["40", 0]', Number(r6.huecos[0]) > 40 && igual(F.puentear(r6.flujo, r6.huecos, 0)[15].inputs.tam, ['40', 0]), r6.huecos.join());
    check('el grafo de entrada no cambia', (() => { const g = propia(); const antes = JSON.stringify(g); F.flujoDePropia(g, null, 'x'); return JSON.stringify(g) === antes; })());
  });

  // --------------------------------------------------- claves y repetidas
  await group('Arreglo (a): claveNormal y buscarLora', () => {
    check('claveNormal: tildes, mayúsculas y espacios', P.claveNormal('  Micro   Detálles ') === 'micro detalles' && P.mismaClave('Gótico', 'gotico'));
    const lista = [{ clave: 'Gótico' }, { clave: 'Micro detalles' }];
    check('buscarLora: la exacta, y la única normalizada', P.buscarLora(lista, 'Gótico') === lista[0] && P.buscarLora(lista, 'micro detalles') === lista[1] && P.buscarLora(lista, 'MICRO  DETALLES') === lista[1]);
    const ambigua = [{ clave: 'Gótico' }, { clave: 'Gotico' }];
    check('buscarLora: exacta antes que parecida; dos parecidas, ninguna', P.buscarLora(ambigua, 'Gotico') === ambigua[1] && P.buscarLora(ambigua, 'gotico') === null && P.buscarLora(lista, 'otra') === null);
    const d = { loras: LORAS, huecos: 4, perfil: P.PERFILES.get('sdxl-illustrious'), proveedores: ['comfyui'], tope: 900 };
    const r = C.ajustarAlCaso({ prompt: 'a fox', loras: ['micro detalles', 'ACUARELA'] }, 'nueva', d);
    check('ajustarAlCaso: el refinador en minúsculas igual encuentra las LoRAs', r.loras.map((l) => l.clave).join() === 'Micro detalles,Acuarela', JSON.stringify(r.loras));
  });

  await group('validarLoras: una repetida', () => {
    const rep = [LORAS[0], { ...LORAS[1] }, { ...LORAS[1], archivo: 'otro.safetensors', clave: 'micro DETALLES' }];
    const estricta = A.validarLoras(rep);
    check('estricta (el PUT): 400 está repetida', estricta.ok === false && /repetida/.test(estricta.motivo));
    const tol = A.validarLoras(rep, { tolerante: true });
    check('tolerante (la lectura): las demás quedan y avisa', tol.ok !== false && tol.loras.length === 2 && tol.avisos.some((a) => /repite otra/.test(a)), JSON.stringify(tol));
    check('«Gótico» y «Gotico» siguen valiendo juntas', A.validarLoras([LORAS[2], { ...LORAS[2], archivo: 'h.safetensors', clave: 'Gotico' }]).ok !== false);
  });

  // ---------------------------------------------------------- lorasModelo
  await group('disponiblesDe: lorasModelo', () => {
    const cfg = config({}, { modelo: WAI, loras: LORAS });
    const disp = C.disponiblesDe(cfg, auto);
    check('lorasModelo: las del modelo, como loras con huecos', disp.nueva.lorasModelo.length === 3 && igual(disp.nueva.lorasModelo, disp.nueva.loras));
  });

  // ------------------------------------------------------- la consigna
  await group('La consigna: (no LoRAs) y lorasModelo', () => {
    const disp = C.disponiblesDe(config({}, { modelo: WAI, loras: LORAS }), auto);
    const ws = [{ clave: 'w1', ref: 'propia:a', nombre: 'Pintura', para: 'pinturas', compatibles: [C.FIJO], conLoras: true }, { clave: 'w2', ref: 'propia:b', nombre: 'Boceto', para: 'bocetos', compatibles: [C.FIJO], conLoras: false }];
    const con = R.consigna(disp, { flujos: ws });
    check('la plantilla sin LoRAs dice (no LoRAs); la otra no', /"w2" \(Boceto\): bocetos\. Works with the current model\. \(no LoRAs\)/.test(con) && !/"w1".*\(no LoRAs\)/.test(con));
    check('con el flujo de siempre con huecos, sin la línea de lorasModelo', !/with a workflow not marked/.test(con));
    const sinHuecos = { ...disp, nueva: { ...disp.nueva, loras: [], huecos: 0 } };
    check('sin huecos en el de siempre: las del modelo para las plantillas', /LoRAs you may add to "loras" with a workflow not marked \(no LoRAs\) \(at most 4.*"Acuarela"/.test(R.consigna(sinHuecos, { flujos: ws })));
    check('todas sin LoRAs: sin esa línea', !/with a workflow not marked/.test(R.consigna(sinHuecos, { flujos: [ws[1]] })));
  });

  // ------------------------------------------------- sanear y la red (b)
  await group('sanear: las LoRAs nombradas y la red (b)', () => {
    const disp = C.disponiblesDe(config({}, { modelo: WAI, loras: LORAS }), auto);
    const w = { clave: 'w1', ref: 'propia:aaaaaaaaaaaaaaaa', nombre: 'Pintura', para: 'pinturas', compatibles: [C.FIJO], conLoras: true };
    const s = (o, extra = {}) => R.sanear({ caso: 'nueva', prompt: 'a fox', ...o }, { disponibles: disp, flujos: [w], ...extra });
    check('lorasDelMensaje: con «lora» y la clave entera', R.lorasDelMensaje('hacelo con la LoRA de micro detalles', LORAS).join() === 'Micro detalles' && R.lorasDelMensaje('estilo gótico, con loras', LORAS).join() === 'Gótico');
    check('lorasDelMensaje: sin la palabra lora, o la clave dentro de otra palabra, nada', R.lorasDelMensaje('estilo gótico', LORAS).length === 0 && R.lorasDelMensaje('lora acuarelada', LORAS).length === 0 && R.lorasDelMensaje('lora v1x5', [{ clave: 'v1.5' }]).length === 0);
    const a = s({ flujo: 'w1' }, { mensaje: 'con la lora acuarela' });
    check('con una plantilla con LoRAs: la nombrada entra aunque el refinador no la ponga', a.flujoRef === w.ref && a.loras.map((l) => l.clave).join() === 'Acuarela', JSON.stringify(a.loras));
    const b = s({ flujo: 'w1', loras: [] }, { flujos: [{ ...w, conLoras: false }], mensaje: 'usá la lora Gotico' });
    check('(b) sin LoRAs + nombra una: se descarta con su motivo y sale con la LoRA', !b.flujoRef && b.flujoDescartado === 'w1' && b.flujoNombre === 'Pintura' && /pediste LoRAs y «Pintura» no las usa/.test(b.flujoMotivo) && b.loras.map((l) => l.clave).join() === 'Gótico', JSON.stringify(b));
    const c = s({ flujo: 'w1', loras: ['Acuarela'] }, { flujos: [{ ...w, conLoras: false }], mensaje: 'estilo gótico' });
    check('(b) sin la palabra «lora» no descarta (ni por las del refinador)', c.flujoRef === w.ref && c.loras.length === 0 && c.lorasPedidas.join() === 'Acuarela');
    const d = R.sanear({ caso: 'nueva', prompt: 'a fox' }, { disponibles: disp, mensaje: 'con la lora micro detalles' });
    check('sin plantilla: la nombrada también entra', d.loras.map((l) => l.clave).join() === 'Micro detalles');
    // Ronda 2 (H2, H3, H9) — La nombrada primero (entra aunque el refinador llene los huecos), vuelve en lorasPedidas y
    // entra también sin refinador.
    const cinco = [...LORAS, { archivo: 'x.safetensors', clave: 'Equis', familias: ['sdxl'], fuerza: 1, activo: true }, { archivo: 'y.safetensors', clave: 'Ye', familias: ['sdxl'], fuerza: 1, activo: true }];
    const disp5 = C.disponiblesDe(config({}, { modelo: WAI, loras: cinco }), auto);
    const h2 = R.sanear({ caso: 'nueva', prompt: 'a fox', flujo: 'w1', loras: ['Acuarela', 'Micro detalles', 'Equis', 'Ye'] }, { disponibles: disp5, flujos: [w], mensaje: 'con la lora gótico' });
    check('4 del refinador + 1 nombrada: entra la nombrada', h2.loras.length === 4 && h2.loras[0].clave === 'Gótico' && h2.lorasPedidas[0] === 'Gótico', JSON.stringify(h2.loras.map((l) => l.clave)));
    const sr = R.sinRefinar('a fox', { disponibles: disp, mensaje: 'con la lora acuarela' });
    check('sin refinador: la nombrada entra', sr.loras.map((l) => l.clave).join() === 'Acuarela');
    // Auditoría de la implementación (2) — Dos claves que normalizan igual: la mención tal cual elige esa; otra, ninguna.
    const dobles = [{ clave: 'Gótico' }, { clave: 'Gotico' }, { clave: 'Acuarela' }];
    check('dos claves parecidas: «gotico» ninguna, «Gotico» esa', R.lorasDelMensaje('la lora gotico y la acuarela', dobles).join() === 'Acuarela' && R.lorasDelMensaje('la lora Gotico', dobles).join() === 'Gotico' && R.lorasDelMensaje('lora Gótico', dobles).join() === 'Gótico');
    // Auditoría de la implementación, ronda 2 — Una variación descarta la plantilla por FEAT-221, no por las LoRAs.
    const dispFoto = C.disponiblesDe(config({}, { modelo: WAI, loras: LORAS }), { ...auto, desdeFoto: true });
    const vf = R.sanear({ caso: 'variacion', prompt: 'a fox', flujo: 'w1' }, { disponibles: dispFoto, flujos: [{ ...w, conLoras: false }], desdeFoto: true, mensaje: 'con la lora acuarela' });
    check('una variación con una plantilla sin LoRAs: flujoDescartado sin el motivo de las LoRAs', vf.flujoDescartado === 'w1' && !vf.flujoMotivo && vf.caso === 'variacion', JSON.stringify(vf));
    check('sin mensaje: como antes', s({ flujo: 'w1', loras: ['acuarela'] }).loras.map((l) => l.clave).join() === 'Acuarela');
    // F2 — El flujo de siempre sin huecos: la propia igual las lleva (lorasModelo).
    const sinHuecos = { ...disp, nueva: { ...disp.nueva, loras: [], huecos: 0 } };
    const e = R.sanear({ caso: 'nueva', prompt: 'a fox', flujo: 'w1', loras: ['Acuarela'] }, { disponibles: sinHuecos, flujos: [w] });
    check('el de siempre sin huecos: la plantilla elegida lleva la LoRA', e.flujoRef === w.ref && e.loras.map((l) => l.clave).join() === 'Acuarela', JSON.stringify(e.loras));
  });

  // -------------------------------------------------- armarPedido y el log
  await group('armarPedido con huecos, y la línea del log', () => {
    const cfg = config({}, { modelo: WAI });
    const pi = P.PERFILES.get('sdxl-illustrious');
    const flujo = F.flujoDePropia(propia(), null, 'Pintura');
    const a = armarPedido({ seccion: cfg, caso: 'nueva', modelo: WAI, perfil: pi, pedido: { prompt: 'a fox', negativo: '', ancho: 832, alto: 1216 }, loras: [{ clave: 'M', archivo: 'm.safetensors', fuerza: 0.8, palabra: 'addmicrodetails' }, { clave: 'A', archivo: 'a.safetensors', fuerza: 1 }], flujo });
    const usados = a.ok ? Object.values(a.grafo || a.prompt || {}).filter((n) => n && n.class_type === 'LoraLoader') : [];
    check('dos LoRAs: dos LoraLoader, los demás puenteados, y la palabra en el prompt', a.ok && a.usadas.length === 2 && a.palabras === 1 && /addmicrodetails/.test(a.datos.prompt), JSON.stringify({ usadas: a.usadas && a.usadas.length, palabras: a.palabras, n: usados.length }));
    const l = lineaDeImagen({ caso: 'nueva', perfil: pi, modelo: WAI, resuelto: flujo, datos: a.datos, hires: false, pedida: { ancho: 832, alto: 1216 }, real: { ancho: 832, alto: 1216 }, loras: 2, palabras: 1, segundos: 12 });
    check('la línea del flujo elegido: LoRAs y palabras antes de los segundos', l === `[imagenes] Lista (nueva): perfil sdxl-illustrious, modelo ${WAI}, 832×1216, flujo Pintura (lo eligió el refinador), 2 LoRA, 1 palabra, 12 s.`, l);
  });

  // ----------------------------------------- la casilla en la biblioteca
  await group('La biblioteca: la casilla «Con LoRAs»', async () => {
    const cfg = config({}, { modelo: WAI });
    const t = crearTaller({ leerConfig: () => cfg, proceso: { comprobar: async () => 'ok', levantar: () => null, estado: async () => ({}), anotarUso() {} }, dirAdjuntos: () => path.join(raiz, 'datos', 'adjuntos'), fetchImpl: async () => ({ ok: false, status: 404 }), catalogoDe: () => null, cola: { podar() {}, invalidarMapas() {} }, publicar() {}, tiempos: { vuelta: 1e9 }, log: () => {} });
    const g = t.guardarPlantilla({ nombre: 'Pintura', grafo: propia() });
    const fila = () => t.plantillas().plantillas.find((x) => x.id === g.id);
    const lista = t.plantillas();
    check('plantillas(): la señal flujos.loras, conLoras true por defecto y nada en las plugin:', lista.flujos.loras === true && lista.flujos.tope === 6 && fila().conLoras === true && !('conLoras' in lista.plantillas.find((x) => x.id === 'plugin:nueva')));
    check('400 con conLoras que no es booleano (también al desmarcar)', t.elegible({ id: g.id, elegible: true, para: 'pinturas', conLoras: 'no' }).motivo === 'conLoras' && t.elegible({ id: g.id, elegible: false, conLoras: 'si' }).motivo === 'conLoras');
    const apagada = t.elegible({ id: g.id, elegible: true, para: 'pinturas', conLoras: false });
    check('conLoras false: lo guarda y lo responde', apagada.ok && apagada.conLoras === false && fila().conLoras === false && t.flujosElegibles()[0].conLoras === false);
    check('sin la clave (un Desktop 0.30): se conserva', t.elegible({ id: g.id, elegible: true, para: 'pinturas 2' }).conLoras === false && fila().conLoras === false);
    const des = t.elegible({ id: g.id, elegible: false, conLoras: true });
    check('desmarcada: conLoras se ignora y se conserva, como para', des.ok && des.conLoras === false && fila().conLoras === false && fila().para === 'pinturas 2');
    check('marcada otra vez con conLoras true: lo borra', t.elegible({ id: g.id, elegible: true, para: 'pinturas', conLoras: true }).conLoras === true && fila().conLoras === true && t.flujosElegibles()[0].conLoras === true);
    // Una entrada que solo tiene sinLoras (su «para» se invalidó a mano) no lo pierde al escribir.
    const ruta = path.join(raiz, 'taller', 'biblioteca.json');
    const b = JSON.parse(fs.readFileSync(ruta, 'utf8'));
    b.items[g.id] = { sinLoras: true, para: 'a\nb', elegible: true };
    fs.writeFileSync(ruta, JSON.stringify(b));
    t.elegible({ id: g.id, elegible: false });
    check('escribir conserva una entrada que solo tiene sinLoras', JSON.parse(fs.readFileSync(ruta, 'utf8')).items[g.id].sinLoras === true && fila().conLoras === false);
    t.parar();
  });

  // ------------------------------------------------------------- la cola
  const clave = 'alya';
  const registro = { tarea: (id) => tareas.obtener(id), actualizar: (id, c) => tareas.actualizar(id, c) };
  const nuevaTarea = () => { const t = tareas.crear({ carril: 'alma', origen: 'telegram', sujeto: { tipo: 'alma', clave }, pedido: 'hola' }); tareas.actualizar(t.id, { estado: 'ok' }); return t.id; };
  const entrada = (id, n = 1) => (tareas.obtener(id).imagenes || []).find((e) => e.n === n);
  const prov = (id) => ({ id, vistos: [], async generar(op) { this.vistos.push(op); const ruta = `${op.destino}.png`; fs.writeFileSync(ruta, PNG); return { ok: true, ruta, tipo: 'image/png', ancho: op.ancho, alto: op.alto, semilla: 5, proveedor: id, modelo: op.modelo || null }; } });
  const elige = (flujo, loras = ['acuarela']) => ({ async refinar(o) { return { ...R.sanear({ caso: 'nueva', prompt: 'a fox', loras, flujo }, { disponibles: o.disponibles, candidatos: o.candidatos, desdeFoto: o.desdeFoto, base: o.base, flujos: o.flujos, mensaje: o.mensaje }), refinado: true }; }, sinRefinar: R.sinRefinar });
  const REF = 'propia:aaaaaaaaaaaaaaaa';
  let elegibles = [];
  const unElegible = (o = {}) => ({ ref: REF, nombre: 'Pintura', para: 'pinturas', grafo: propia(), marcas: null, ...o });
  const armar = ({ provs, cfg, ref, logs = [] }) => crearColaImagenes({ registro, proveedor: (id) => provs[id] || null, leerConfig: cfg, refinador: ref, vision: { llamar: async () => ({ ok: false }) }, manual: () => false, catalogoDe: async () => null, catalogoEnCache: () => null, log: (m) => logs.push(m), env: process.env, taller: { flujosElegibles: () => elegibles, preparar() {}, fallo() {} } });
  const termina = (id, n = 1) => hasta(() => entrada(id, n) && entrada(id, n).estado !== 'generando');
  const cfgCola = () => config({ refinar: true }, { modelo: BASE, loras: [{ archivo: 'a.safetensors', clave: 'Acuarela', familias: ['sdxl'], fuerza: 0.8, activo: true }], seguro_de: { 'sdxl-pony': false, 'sdxl-illustrious': false } });

  await group('La cola: el flujo elegido con LoRAs', async () => {
    elegibles = [unElegible()];
    const c = prov('comfyui');
    const id = nuevaTarea();
    armar({ provs: { comfyui: c }, cfg: cfgCola, ref: elige('w1') }).encolar({ tareaId: id, clave, pedido: 'un cuadro' });
    await termina(id);
    check('el flujo con 4 huecos y la LoRA (en minúsculas del refinador)', c.vistos[0].flujo && c.vistos[0].flujo.huecos.length === 4 && c.vistos[0].loras.map((l) => l.clave).join() === 'Acuarela' && indice.leer(clave, id, 1).loras.join() === 'Acuarela', JSON.stringify(c.vistos[0] && c.vistos[0].loras));
    const c2 = prov('comfyui');
    const o = armar({ provs: { comfyui: c2 }, cfg: cfgCola, ref: elige('') }).otra(id, 1);
    await termina(id, o.n);
    check('otra versión: el mismo flujo y la misma LoRA', c2.vistos[0] && c2.vistos[0].flujo && c2.vistos[0].loras.map((l) => l.clave).join() === 'Acuarela');
    elegibles = [unElegible({ conLoras: false })];
    const c3 = prov('comfyui');
    const id3 = nuevaTarea();
    armar({ provs: { comfyui: c3 }, cfg: cfgCola, ref: elige('w1') }).encolar({ tareaId: id3, clave, pedido: 'un cuadro' });
    await termina(id3);
    check('una plantilla sin LoRAs: sin huecos y sin LoRAs', c3.vistos[0].flujo && c3.vistos[0].flujo.huecos.length === 0 && c3.vistos[0].loras.length === 0 && entrada(id3).flujoAuto === true);
    const c4 = prov('comfyui');
    const id4 = nuevaTarea();
    const logs = [];
    armar({ provs: { comfyui: c4 }, cfg: cfgCola, ref: elige('w1', []), logs }).encolar({ tareaId: id4, clave, pedido: 'un cuadro', mensaje: 'hacelo con la lora acuarela' });
    await termina(id4);
    const e4 = entrada(id4);
    // Auditoría de la implementación (1) — El de siempre sin huecos (un flujo propio de FEAT-212): la propia elegida
    // lleva la LoRA, y «otra versión» también.
    const sinHuecos = path.join(raiz, 'sin-huecos.json');
    const g0 = propia();
    g0[4].inputs.ckpt_name = '{{modelo}}'; g0[6].inputs.text = '{{prompt}}'; g0[7].inputs.text = '{{negativo}}'; g0[3].inputs.seed = '{{semilla}}';
    fs.writeFileSync(sinHuecos, JSON.stringify(g0));
    const cfgSin = () => { const c = cfgCola(); c.comfyui.flujos = { sdxl: { nueva: { archivo: sinHuecos, salida: null } } }; return c; };
    check('el de siempre de la prueba no tiene huecos (loras vacío, lorasModelo no)', C.disponiblesDe(cfgSin(), auto).nueva.loras.length === 0 && C.disponiblesDe(cfgSin(), auto).nueva.lorasModelo.length === 1);
    elegibles = [unElegible()];
    const c5 = prov('comfyui');
    const id5 = nuevaTarea();
    armar({ provs: { comfyui: c5 }, cfg: cfgSin, ref: elige('w1') }).encolar({ tareaId: id5, clave, pedido: 'un cuadro' });
    await termina(id5);
    const c6 = prov('comfyui');
    const o6 = armar({ provs: { comfyui: c6 }, cfg: cfgSin, ref: elige('') }).otra(id5, 1);
    await termina(id5, o6.n);
    check('sin huecos en el de siempre: la primera y otra versión llevan la LoRA', c5.vistos[0].flujo && c5.vistos[0].loras.map((l) => l.clave).join() === 'Acuarela' && c6.vistos[0] && c6.vistos[0].flujo && c6.vistos[0].loras.map((l) => l.clave).join() === 'Acuarela', JSON.stringify([c5.vistos[0] && c5.vistos[0].loras, c6.vistos[0] && c6.vistos[0].loras]));
    check('(b) sin LoRAs y el mensaje nombra una: el de siempre, con la LoRA y el motivo en el turno', !c4.vistos[0].flujo && c4.vistos[0].loras.map((l) => l.clave).join() === 'Acuarela' && e4.flujoAuto === false && /pediste LoRAs/.test(e4.flujoMotivo) && e4.flujoNombre === 'Pintura' && logs.some((l) => /pediste LoRAs/.test(l)), JSON.stringify({ e4, logs }));
  });
}

main().then(() => { report(); try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {} }).catch((err) => { console.error(err); try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {} process.exit(1); });
