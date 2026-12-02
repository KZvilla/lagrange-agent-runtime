/**
 * FEAT-226 S1 — Usuario, alma y refinador: quién decide qué. El orden del JSON (P1), quién manda y las entradas (P2), el
 * pedido del alma hasta 900 cortado por palabra (P3), las LoRAs y plantillas negadas (P5.2), el corte del prompt por
 * palabra con `promptCortado` para el registro y el pedido en el turno y el contrato (P6a).
 *
 * Sin red, sin agy y sin ComfyUI.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat226-'));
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
const bloque = require('../mcp-server/almas/bloque.js');
const { NEGACION } = require('../mcp-server/almas/pide-imagen.js');
const sondaVision = require('../mcp-server/imagenes/sonda-vision.js');

const PNG = sondaVision.pngSolido(8, [10, 200, 10]);
const hasta = async (cond, ms = 3000) => { const fin = Date.now() + ms; while (Date.now() < fin) { if (cond()) return true; await new Promise((r) => setTimeout(r, 5)); } return cond(); };
const config = (extra = {}, comfy = {}) => { const d = A.defectos(); return { ...d, orden: ['comfyui'], alma_la_ve: false, ...extra, comfyui: { ...d.comfyui, ...comfy } }; };
const auto = { manual: () => false };

const WAI = 'WAI-Nsfw-Illustrious-17.safetensors';
const PONY = 'ponyDiffusionV6XL.safetensors';
const BASE = 'sd_xl_base_1.0.safetensors';
const GOTICO = { archivo: 'gotico.safetensors', clave: 'Gótico', familias: ['sdxl'], fuerza: 0.8, activo: true };
const ACUARELA = { archivo: 'acuarela.safetensors', clave: 'Acuarela', familias: ['sdxl'], fuerza: 0.8, activo: true };
const V15 = { archivo: 'v15.safetensors', clave: 'v1.5', familias: ['sdxl'], fuerza: 0.8, activo: true };
const cfgLoras = (comfy = {}) => config({ refinar: true }, { modelo: BASE, loras: [GOTICO, ACUARELA, V15], seguro_de: { 'sdxl-pony': false, 'sdxl-illustrious': false }, ...comfy });

/** Una propia SDXL como las que guarda el taller. */
const propia = () => ({
  3: { class_type: 'KSampler', inputs: { seed: 123, steps: 25, cfg: 6, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] } },
  4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: WAI } },
  5: { class_type: 'EmptyLatentImage', inputs: { width: 832, height: 1216, batch_size: 1 } },
  6: { class_type: 'CLIPTextEncode', inputs: { text: 'masterpiece, a fox', clip: ['4', 1] }, _meta: { title: 'Prompt' } },
  7: { class_type: 'CLIPTextEncode', inputs: { text: 'lowres', clip: ['4', 1] }, _meta: { title: 'Negativo' } },
  8: { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
  9: { class_type: 'SaveImage', inputs: { filename_prefix: 'x', images: ['8', 0] } }
});
const REF = 'propia:aaaaaaaaaaaaaaaa';
const FOTO_REALISTA = { ref: REF, nombre: 'Foto realista', para: 'fotos realistas', grafo: propia(), marcas: null };

const JSON_SOLO = 'Answer ONLY with one JSON object: {"caso": "nueva|variacion|retoque|edicion", "loras": [], "proporcion": "1:1|3:4|4:3|16:9|9:16", "zona": "...", "instruccion": "...", "prompt": "...", "negativo": "..."}.';
const REGLA = 'Follow the user\'s message first: its explicit choices (model, workflow, LoRA, proportion) and its exclusions ("sin X", "no Y", "without X") win over the assistant\'s request. Take the scene and its details from the assistant\'s request when they do not contradict the user\'s message.';

async function main() {
  const tareas = await importar('telegram-bridge/tareas.js');
  const { crearColaImagenes } = await importar('telegram-bridge/imagenes-cola.js');
  const { imagenesDe, turnoDe } = await importar('telegram-bridge/web/v2/productores.js');
  const { validar } = await importar('telegram-bridge/web/v2/esquema.js');

  const cfg = cfgLoras();
  const disp = C.disponiblesDe(cfg, auto);

  // ------------------------------------------------------------- P1 y P2: la consigna
  await group('P1: primero las decisiones, después el prompt', () => {
    const l = R.consigna(disp).split('\n');
    check('sin modelo ni flujo: la línea nueva de BASE', l[3] === JSON_SOLO, l[3]);
    const caso = '{"caso": "nueva|variacion|retoque|edicion", ';
    const resto = '"loras": [], "proporcion": "1:1|3:4|4:3|16:9|9:16", "zona": "...", "instruccion": "...", "prompt": "...", "negativo": "..."}.';
    const con = (medio) => `Answer ONLY with one JSON object: ${caso}${medio}${resto}`;
    check('con modelo', R.lineaDelJson(JSON_SOLO, { conModelo: true }) === con('"modelo": "<model key>", '));
    check('con flujo', R.lineaDelJson(JSON_SOLO, { conFlujo: true }) === con('"flujo": "<workflow key, or empty>", '));
    check('con los dos: modelo y flujo, antes de las LoRAs', R.lineaDelJson(JSON_SOLO, { conModelo: true, conFlujo: true }) === con('"modelo": "<model key>", "flujo": "<workflow key, or empty>", '));
    check('sin los dos: la misma', R.lineaDelJson(JSON_SOLO, {}) === JSON_SOLO);
    const cc = config({ refinar: true }, { modelo: BASE, candidatos: [{ archivo: WAI, para: 'anime' }, { archivo: PONY, para: 'pony' }] });
    const dc = C.disponiblesDe(cc, auto);
    const cands = C.candidatosDe(cc, auto);
    const flujos = C.elegiblesDe({ elegibles: [FOTO_REALISTA], imagenes: cc, candidatos: cands, modeloFijo: BASE, disponibles: dc });
    const s = R.consigna(dc, { candidatos: cands, flujos }).split('\n');
    check('en la consigna con candidatos y flujos, la línea con los dos', flujos.length === 1 && s[3] === con('"modelo": "<model key>", "flujo": "<workflow key, or empty>", '), s[3]);
    check('parsearSalida no depende del orden', R.parsearSalida('{"prompt": "a fox", "caso": "nueva", "modelo": "x"}').caso === 'nueva' && R.parsearSalida('{"caso": "nueva", "modelo": "x", "prompt": "a fox"}').prompt === 'a fox');
  });

  await group('P2: manda el usuario, el alma da el contexto', async () => {
    const l = R.consigna(disp).split('\n');
    check('la regla en BASE, después de la línea de las entradas', l[2] === REGLA && /^You receive an assistant's request/.test(l[1]));
    const vistos = [];
    const vision = { llamar: async (o) => { vistos.push(o); return { ok: true, texto: '{"caso": "nueva", "prompt": "a fox"}' }; } };
    await R.refinar({ pedido: 'un zorro', mensaje: 'sin fondo', disponibles: disp, vision });
    const t1 = vistos[0].partes.texto.split('\n');
    check('primero el mensaje del usuario, después el pedido del alma', t1.length === 2 && t1[0] === 'User\'s message (decides: its choices and exclusions win): sin fondo' && t1[1] === 'Assistant\'s request (the scene and the details from the conversation): un zorro', JSON.stringify(t1));
    await R.refinar({ pedido: 'otra parecida', mensaje: '', disponibles: disp, vision });
    await R.refinar({ pedido: 'otra parecida', mensaje: '   ', disponibles: disp, vision });
    check('con el mensaje vacío, sin su línea', vistos[1].partes.texto === 'Assistant\'s request (the scene and the details from the conversation): otra parecida' && vistos[2].partes.texto === vistos[1].partes.texto, vistos[1].partes.texto);
  });

  // ------------------------------------------------------------- P3: el pedido hasta 900, por palabra
  await group('P3: el pedido del alma hasta 900, cortado por palabra', async () => {
    check('MAX_IMAGEN y MAX_PEDIDO: 900', bloque.MAX_IMAGEN === 900 && R.MAX_PEDIDO === 900);
    const largo = 'palabras '.repeat(150);
    const p = bloque.parsearImagen(`imagen: ${largo}`);
    check('parsearImagen: en el último espacio', p.texto.length <= 900 && p.texto.length > 880 && p.texto.endsWith('palabras'), p.texto.length);
    check('parsearImagen: sin espacios, en seco', bloque.parsearImagen(`imagen: ${'x'.repeat(1200)}`).texto.length === 900);
    check('cortarEnPalabra: lo que entra, igual', bloque.cortarEnPalabra('un faro', 900) === 'un faro');
    const vistos = [];
    const vision = { llamar: async (o) => { vistos.push(o); return { ok: true, texto: '{"caso": "nueva", "prompt": "a fox"}' }; } };
    await R.refinar({ pedido: largo, mensaje: '', disponibles: disp, vision });
    const linea = vistos[0].partes.texto.replace('Assistant\'s request (the scene and the details from the conversation): ', '');
    check('refinar: el pedido hasta 900, en el último espacio', linea.length <= 900 && linea.length > 880 && linea.endsWith('palabras'), linea.length);
    const texto = bloque.instruccionDeCierre({ puedePedirImagen: true });
    check('la línea imagen: pide la escena entera', texto.includes('imagen: <la escena entera: quién o qué, dónde, cómo se ve, el estilo y lo que no tiene que aparecer, en tus palabras>'));
    // FEAT-227 (P1b) — La frase queda ligada a `imagen:` (las `imagen-desde-…` reciben la imagen).
    check('el alma sabe que el otro modelo no lee la charla', texto.replace(/\n/g, ' ').includes('Con `imagen:` ese modelo no lee esta charla ni ve tus imágenes anteriores') && texto.includes('Respetá lo que el usuario pidió que no aparezca.'));
  });

  // ------------------------------------------------------------- P5.2: las negaciones
  await group('P5.2: las LoRAs y plantillas negadas', () => {
    const L = [GOTICO, ACUARELA, V15];
    const nombradas = (m) => R.lorasDelMensaje(m, L).join();
    const negadas = (m) => R.lorasNegadasDelMensaje(m, L).join();
    check('NEGACION es la de pide-imagen', NEGACION.test('sin') && NEGACION.test('do not use'));
    check('«sin la LoRA Gótico»: negada, no se fuerza', nombradas('sin la LoRA Gótico') === '' && negadas('sin la LoRA Gótico') === 'Gótico');
    check('«con la LoRA Gótico y sin Acuarela»: Gótico sí, Acuarela no', nombradas('con la LoRA Gótico y sin Acuarela') === 'Gótico' && negadas('con la LoRA Gótico y sin Acuarela') === 'Acuarela');
    check('«usá la lora v1.5»: se fuerza (la clave con punto no se parte)', nombradas('usá la lora v1.5') === 'v1.5' && negadas('usá la lora v1.5') === '');
    check('«sin la lora v1.5»: negada', nombradas('sin la lora v1.5') === '' && negadas('sin la lora v1.5') === 'v1.5');
    check('otra cláusula negada no niega la LoRA', nombradas('no quiero fondo, usá la lora Gótico') === 'Gótico' && nombradas('sin fondo pero con la lora Gótico') === 'Gótico');
    check('«do not» en dos palabras', negadas('do not use the Gótico lora') === 'Gótico');
    const F = { nombre: 'Foto realista' };
    check('«do not use the Foto realista workflow»: negada', R.flujoNegado('do not use the Foto realista workflow', F) && !R.flujoNombrado('do not use the Foto realista workflow', F));
    check('«no uses la plantilla Foto realista»: no nombrada', R.flujoNegado('no uses la plantilla Foto realista', F) && !R.flujoNombrado('no uses la plantilla Foto realista', F));
    check('«usá la plantilla Foto realista»: nombrada', R.flujoNombrado('usá la plantilla Foto realista', F) && !R.flujoNegado('usá la plantilla Foto realista', F));
    check('sin «plantilla», ni nombrada ni negada', !R.flujoNombrado('no quiero una foto realista', F) && !R.flujoNegado('no quiero una foto realista', F));

    const flujos = C.elegiblesDe({ elegibles: [FOTO_REALISTA], imagenes: cfg, candidatos: null, modeloFijo: BASE, disponibles: disp });
    check('el flujo de prueba se ofrece', flujos.length === 1 && flujos[0].clave === 'w1');
    const conFlujo = R.sanear({ caso: 'nueva', prompt: 'a gothic castle', loras: ['Gótico', 'Acuarela'], flujo: 'w1' }, { disponibles: disp, flujos, mensaje: 'un castillo, sin la LoRA Gótico' });
    check('una LoRA negada que el refinador puso sale, y no vuelve en lorasPedidas', conFlujo.flujoRef === REF && !conFlujo.loras.some((l) => l.clave === 'Gótico') && conFlujo.loras.some((l) => l.clave === 'Acuarela') && !conFlujo.lorasPedidas.includes('Gótico') && conFlujo.lorasNegadas.join() === 'Gótico', JSON.stringify({ loras: conFlujo.loras.map((l) => l.clave), pedidas: conFlujo.lorasPedidas, negadas: conFlujo.lorasNegadas }));
    const sinFlujo = R.sanear({ caso: 'nueva', prompt: 'a gothic castle', loras: ['gotico'] }, { disponibles: disp, mensaje: 'sin la lora Gótico' });
    check('sin flujo también, aunque el refinador la escriba sin tilde', !sinFlujo.loras.length && sinFlujo.lorasNegadas.join() === 'gotico', JSON.stringify(sinFlujo.loras));
    const nada = R.sanear({ caso: 'nueva', prompt: 'a castle', loras: [] }, { disponibles: disp, mensaje: 'sin la lora Gótico' });
    check('una negada que no puso: ni se fuerza ni se registra', !nada.loras.length && !('lorasNegadas' in nada));
    const negada = R.sanear({ caso: 'nueva', prompt: 'a portrait', flujo: 'w1' }, { disponibles: disp, flujos, mensaje: 'no uses la plantilla Foto realista' });
    check('una plantilla negada que eligió: se descarta con su motivo', !negada.flujoRef && negada.flujoDescartado === 'w1' && negada.flujoNombre === 'Foto realista' && negada.flujoMotivo === 'el mensaje pide no usarla', JSON.stringify(negada));
    const pedida = R.sanear({ caso: 'nueva', prompt: 'a portrait', flujo: 'w1' }, { disponibles: disp, flujos, mensaje: 'usá la plantilla Foto realista' });
    check('la misma plantilla pedida: va', pedida.flujoRef === REF);
  });

  // ------------------------------------------------------------- el corte por palabra
  await group('El corte del prompt por palabra', () => {
    check('etiquetas: en la última coma, sin partir la etiqueta', C.cortarPrompt('red hat, blue coat, green scarf', 22, 'etiquetas') === 'red hat, blue coat');
    check('prosa: en el último espacio', C.cortarPrompt('A red hat on a wooden table', 20, 'natural') === 'A red hat on a');
    check('prosa: cortado en un punto, el punto queda', C.cortarPrompt('A red hat.Then a blue coat', 11, 'natural') === 'A red hat.' && C.cortarPrompt('A red hat. A blue coat', 11, 'natural') === 'A red hat.');
    const enElTope = C.cortarPrompt('a'.repeat(19) + '. more words here', 19, 'natural');
    check('prosa: un punto justo en el tope no lo pasa (b8f9ac F1)', enElTope.length <= 19, enElTope.length);
    check('sin separador en la segunda mitad: en seco', C.cortarPrompt('red, ' + 'x'.repeat(40), 20, 'etiquetas') === ('red, ' + 'x'.repeat(40)).slice(0, 20));
    check('lo que entra, igual', C.cortarPrompt('red hat', 20, 'etiquetas') === 'red hat');
    const d = disp.nueva;
    const largo = Array.from({ length: 200 }, (_, i) => `tag${i}`).join(', ');
    const r = C.ajustarAlCaso({ prompt: largo }, 'nueva', d);
    check('ajustarAlCaso: promptCortado con de y a, y termina en una etiqueta entera', r.promptCortado && r.promptCortado.de === largo.length && r.promptCortado.a === r.prompt.length && r.prompt.length <= d.tope && /tag\d+$/.test(r.prompt), JSON.stringify(r.promptCortado));
    check('ajustarAlCaso: sin cortar, sin promptCortado', !('promptCortado' in C.ajustarAlCaso({ prompt: 'a fox' }, 'nueva', d)));
    const s = R.sanear({ caso: 'nueva', prompt: largo }, { disponibles: disp });
    check('sanear lo pasa', s.promptCortado && s.promptCortado.de === largo.length);
    const sr = R.sinRefinar(largo, { disponibles: disp });
    check('sinRefinar lo pasa', sr.promptCortado && sr.promptCortado.de === largo.length);
  });

  // ------------------------------------------------------------- la cola: el registro
  const clave = 'alya';
  const registro = { tarea: (id) => tareas.obtener(id), actualizar: (id, c) => tareas.actualizar(id, c) };
  const nuevaTarea = () => { const t = tareas.crear({ carril: 'alma', origen: 'telegram', sujeto: { tipo: 'alma', clave }, pedido: 'hola' }); tareas.actualizar(t.id, { estado: 'ok' }); return t.id; };
  const entrada = (id, n = 1) => (tareas.obtener(id).imagenes || []).find((e) => e.n === n);
  const prov = (id) => ({ id, vistos: [], async generar(op) { this.vistos.push(op); const ruta = `${op.destino}.png`; fs.writeFileSync(ruta, PNG); return { ok: true, ruta, tipo: 'image/png', ancho: op.ancho, alto: op.alto, semilla: 5, proveedor: id, modelo: op.modelo || null }; } });
  const armar = ({ provs, ref, logs }) => crearColaImagenes({ registro, proveedor: (id) => provs[id] || null, leerConfig: () => cfg, refinador: ref, vision: { llamar: async () => ({ ok: false }) }, manual: () => false, catalogoDe: async () => null, catalogoEnCache: () => null, log: (m) => logs.push(m), env: process.env, taller: { flujosElegibles: () => [], preparar() {}, fallo() {} } });
  const termina = (id, n = 1) => hasta(() => entrada(id, n) && entrada(id, n).estado !== 'generando');
  const corrida = async (refinado, pedido = 'un castillo') => {
    const logs = [];
    const c = prov('comfyui');
    const id = nuevaTarea();
    armar({ provs: { comfyui: c }, ref: { async refinar() { return { refinado: true, ...refinado }; }, sinRefinar: R.sinRefinar }, logs }).encolar({ tareaId: id, clave, pedido, mensaje: 'sin la LoRA Gótico' });
    await termina(id);
    return { logs, c, e: entrada(id) };
  };

  await group('La cola: el registro del corte y de las LoRAs negadas', async () => {
    const tope = disp.nueva.tope;
    const largo = Array.from({ length: 200 }, (_, i) => `tag${i}`).join(', ');
    const base = { caso: 'nueva', casoPedido: 'nueva', negativo: '', proporcion: '1:1', zona: '', instruccion: '', loras: [], cambio: null, fuerza: null };
    const corteAca = await corrida({ ...base, prompt: largo });
    const l1 = corteAca.logs.find((m) => /el prompt se cortó/.test(m));
    check('cortó la cola: la línea con de y a', l1 && l1.includes(`de ${largo.length} a `) && corteAca.e.estado === 'lista' && corteAca.e.prompt.length <= tope, l1);
    const yaCortado = C.ajustarAlCaso({ prompt: largo }, 'nueva', disp.nueva);
    const corteAntes = await corrida({ ...base, prompt: yaCortado.prompt, promptCortado: yaCortado.promptCortado });
    const l2 = corteAntes.logs.find((m) => /el prompt se cortó/.test(m));
    check('cortó al refinar: la línea con el de y el a del refinado', l2 && l2.includes(`de ${largo.length} a ${yaCortado.prompt.length} caracteres`), l2);
    const dos = await corrida({ ...base, prompt: largo, promptCortado: { de: 5000, a: largo.length } });
    const l3 = dos.logs.find((m) => /el prompt se cortó/.test(m));
    check('cortaron los dos: el de del refinado y el a de la cola', l3 && l3.includes('de 5000 a ') && !l3.includes(`a ${largo.length} `), l3);
    const nada = await corrida({ ...base, prompt: 'a castle' });
    check('sin corte, sin la línea', !nada.logs.some((m) => /el prompt se cortó/.test(m)));
    const negadas = await corrida({ ...base, prompt: 'a castle', lorasNegadas: ['Gótico'] });
    check('las LoRAs negadas, una línea cada una', negadas.logs.some((m) => m.includes('el mensaje pide no usar la LoRA "Gótico"; se saca.')), JSON.stringify(negadas.logs));
    const conPedido = await corrida({ ...base, prompt: 'a castle' }, 'p'.repeat(1200));
    check('el pedido de la entrada, hasta 900', conPedido.e.pedido.length === 900);
  });

  // ------------------------------------------------------------- P6a: el turno y el contrato
  await group('P6a: el pedido en el turno y el contrato', () => {
    check('imagenesDe conserva un pedido de 900', imagenesDe([{ n: 1, estado: 'lista', pedido: 'p'.repeat(900) }])[0].pedido.length === 900);
    check('imagenesDe recorta uno de 901', imagenesDe([{ n: 1, estado: 'lista', pedido: 'p'.repeat(901) }])[0].pedido.length === 900);
    check('sin pedido, no lo emite', !('pedido' in imagenesDe([{ n: 1, estado: 'lista' }])[0]));
    const c = JSON.parse(fs.readFileSync(path.join(RAIZ, 'telegram-bridge/web/contrato-v2.json'), 'utf8'));
    check('el contrato sigue en 2.0', c.version === '2.0');
    const tm = tareas.crear({ carril: 'alma', origen: 'telegram', sujeto: { tipo: 'alma', clave: 'alya' }, pedido: 'hola' });
    tareas.actualizar(tm.id, { estado: 'ok', imagenes: [{ n: 1, estado: 'lista', proveedor: 'comfyui', pedido: 'un faro en un acantilado' }, { n: 2, estado: 'lista' }] });
    const turno = turnoDe(tareas.obtener(tm.id), { recorte: '…' });
    const malo = JSON.parse(JSON.stringify(turno)); malo.imagenes[0].pedido = 7;
    check('un turno con pedido vale contra el contrato; con un número, no', turno.imagenes[0].pedido === 'un faro en un acantilado' && validar(c, 'turno', turno).length === 0 && validar(c, 'turno', malo).length > 0, JSON.stringify(validar(c, 'turno', turno)));
  });
}

main().then(() => { report(); try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {} }).catch((err) => { console.error(err); try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {} process.exit(1); });
