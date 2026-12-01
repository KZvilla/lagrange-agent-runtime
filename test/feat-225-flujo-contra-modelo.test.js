/**
 * FEAT-225 — Cuando la plantilla no acepta el modelo que eligió el refinador, se descarta la plantilla (salvo que el mensaje
 * la nombre o nombre LoRAs que solo entran con ella), y el registro dice la verdad: sin «no puede este pedido» en una edición,
 * «va el flujo de siempre» y la línea de `modeloCambiado`.
 *
 * Sin red, sin agy y sin ComfyUI.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat225-'));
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
const sondaVision = require('../mcp-server/imagenes/sonda-vision.js');

const PNG = sondaVision.pngSolido(8, [10, 200, 10]);
const hasta = async (cond, ms = 3000) => { const fin = Date.now() + ms; while (Date.now() < fin) { if (cond()) return true; await new Promise((r) => setTimeout(r, 5)); } return cond(); };
const config = (extra = {}, comfy = {}) => { const d = A.defectos(); return { ...d, orden: ['comfyui'], alma_la_ve: false, ...extra, comfyui: { ...d.comfyui, ...comfy } }; };
const auto = { manual: () => false };

// Los candidatos de la prueba del usuario (2026-12-01), en su orden.
const WAI = 'WAI-Nsfw-Illustrious-17.safetensors';
const BASE = 'sd_xl_base_1.0.safetensors';
const PONY = 'v6.safetensors';
const QWEN = 'qwen-image-2.1-step90000-INT8-ConvRot-comfy.safetensors';
const K = { wai: 'wai-nsfw-illustrious-17', base: 'sd_xl_base_1.0', pony: 'v6', qwen: 'qwen-image-2.1-step90000-int8-convrot-comfy' };
const CANDIDATOS = [{ archivo: WAI, para: 'anime, personajes' }, { archivo: BASE, para: 'base' }, { archivo: PONY, para: 'pony' }, { archivo: QWEN, para: 'realista' }];
const LORAS = [
  { archivo: 'acuarela.safetensors', clave: 'acuarela', familias: ['sdxl'], fuerza: 0.8, activo: true },
  { archivo: 'ponista.safetensors', clave: 'ponista', familias: ['sdxl'], modelos: [PONY], fuerza: 0.8, activo: true }
];
const cfgUsuario = (comfy = {}) => config({ refinar: true }, {
  modelo: WAI, modelo_edicion: QWEN, candidatos: CANDIDATOS, loras: LORAS,
  perfil_de: { [BASE]: 'sdxl', [PONY]: 'sdxl-pony', [WAI]: 'sdxl-illustrious' }, seguro_de: { 'sdxl-pony': false, 'sdxl-illustrious': false }, ...comfy
});
// «Foto realista»: una propia SDXL; Qwen no entra.
const FOTO = { clave: 'w1', ref: 'propia:15bff46485b96e7b', nombre: 'Foto realista', para: 'fotos realistas', compatibles: [K.wai, K.base, K.pony], conLoras: true };

async function main() {
  await group('flujoNombrado: la compuerta', () => {
    const f = { nombre: 'Foto realista' };
    check('«haceme una foto realista»: no', R.flujoNombrado('haceme una foto realista', f) === false);
    check('«usá la plantilla Foto realista»: sí', R.flujoNombrado('usá la plantilla Foto realista', f) === true);
    check('«con el workflow foto realista»: sí', R.flujoNombrado('con el workflow foto realista', f) === true);
    check('«el flujo foto-realista»: no (el borde no une palabras)', R.flujoNombrado('el flujo foto-realista', f) === false);
    const t = { nombre: 'Fotografía nítida' };
    check('un nombre con tilde, tal cual y sin tilde', R.flujoNombrado('con la plantilla Fotografía nítida', t) === true && R.flujoNombrado('con la plantilla fotografia nitida', t) === true);
    check('«plantillas» sin el nombre: no', R.flujoNombrado('qué plantillas hay', f) === false);
    check('sin flujo o sin mensaje: no', R.flujoNombrado('', f) === false && R.flujoNombrado('la plantilla x', null) === false);
  });

  const cfg = cfgUsuario();
  const cands = C.candidatosDe(cfg, auto);
  const disp = C.disponiblesDe(cfg, auto);
  const s = (o, extra = {}) => R.sanear({ caso: 'nueva', prompt: 'a realistic photo of a woman', ...o }, { disponibles: disp, candidatos: cands, flujos: [FOTO], ...extra });

  await group('sanear: la plantilla contra el modelo elegido', () => {
    check('los candidatos de la prueba, con Qwen entre los que hacen nueva', Array.isArray(cands) && cands.map((c) => c.clave).join() === [K.wai, K.base, K.pony, K.qwen].join() && cands[3].puede.includes('nueva'), JSON.stringify(cands && cands.map((c) => [c.clave, c.puede])));
    const a = s({ flujo: 'w1', modelo: K.qwen });
    check('#96: Qwen elegido con «Foto realista» → Qwen sin plantilla, con el motivo', a && !a.flujoRef && a.modelo === QWEN && a.modeloAuto === true && a.caso === 'nueva' && a.flujoDescartado === 'w1' && a.flujoNombre === 'Foto realista' && a.flujoMotivo === `el refinador eligió ${K.qwen} y «Foto realista» no lo acepta`.slice(0, 120) && !a.modeloCambiado, JSON.stringify(a));
    check('el motivo cabe en 120', a.flujoMotivo.length <= 120);
    const b = s({ flujo: 'w1', modelo: K.base });
    check('un candidato compatible: la plantilla con ese', b.flujoRef === FOTO.ref && b.modelo === BASE && !b.modeloCambiado && !b.flujoMotivo, JSON.stringify(b));
    const c = s({ flujo: 'w1' });
    check('sin modelo: el primero de compatibles, como en FEAT-221, sin modeloCambiado', c.flujoRef === FOTO.ref && c.modelo === WAI && !c.modeloCambiado, JSON.stringify(c));
    const d = s({ flujo: 'w1', modelo: 'no-existe' });
    check('una clave inválida: el primero de compatibles, con modeloCambiado', d.flujoRef === FOTO.ref && d.modelo === WAI && d.modeloCambiado === 'no-existe', JSON.stringify(d));
    const e = s({ flujo: 'w1', modelo: K.qwen }, { mensaje: 'haceme una foto realista con la plantilla Foto realista' });
    check('el mensaje nombra la plantilla: manda la plantilla, con modeloCambiado', e.flujoRef === FOTO.ref && e.modelo === WAI && e.modeloCambiado === K.qwen, JSON.stringify(e));
    const e2 = s({ flujo: 'w1', modelo: K.qwen }, { mensaje: 'haceme una foto realista' });
    check('«haceme una foto realista» no la nombra: Qwen sin plantilla', !e2.flujoRef && e2.modelo === QWEN, JSON.stringify(e2));
    const sinNueva = cands.map((x) => (x.clave === K.qwen ? { ...x, puede: ['variacion'] } : x));
    const f = R.sanear({ caso: 'nueva', prompt: 'a photo', flujo: 'w1', modelo: K.qwen }, { disponibles: disp, candidatos: sinNueva, flujos: [FOTO] });
    check('un candidato que no puede nueva: la plantilla se queda, con modeloCambiado', f.flujoRef === FOTO.ref && f.modelo === WAI && f.modeloCambiado === K.qwen, JSON.stringify(f));
    const g = R.sanear({ caso: 'nueva', prompt: 'a photo', flujo: 'w1', modelo: K.qwen }, { disponibles: disp, candidatos: null, flujos: [{ ...FOTO, compatibles: [C.FIJO] }] });
    check('sin candidatos: como hoy (la plantilla con el fijo)', g.flujoRef === FOTO.ref && !g.modelo && g.modeloAuto === false && !g.modeloCambiado, JSON.stringify(g));
  });

  await group('sanear: la variación y las LoRAs nombradas', () => {
    const cfoto = C.candidatosDe(cfg, { ...auto, desdeFoto: true });
    const dfoto = C.disponiblesDe(cfg, { ...auto, desdeFoto: true });
    const v = R.sanear({ caso: 'variacion', prompt: 'a photo', flujo: 'w1', modelo: K.qwen }, { disponibles: dfoto, candidatos: cfoto, flujos: [FOTO], desdeFoto: true });
    check('una variación con plantilla y un candidato incompatible: flujoDescartado sin flujoMotivo (condición 5)', v && v.flujoDescartado === 'w1' && !v.flujoMotivo && !v.flujoRef, JSON.stringify(v));
    const l = s({ flujo: 'w1', modelo: K.qwen }, { mensaje: 'fotorrealista con la lora acuarela' });
    check('una LoRA nombrada que solo entra con la plantilla: manda la plantilla, con la LoRA y modeloCambiado (condición 6)', l.flujoRef === FOTO.ref && l.modelo === WAI && l.loras.some((x) => x.clave === 'acuarela') && l.modeloCambiado === K.qwen, JSON.stringify(l));
    const p = s({ flujo: 'w1', modelo: K.qwen }, { mensaje: 'fotorrealista con la lora ponista' });
    check('una LoRA restringida a un modelo que no es compatibles[0]: no cuenta, Qwen sin plantilla (F10)', !p.flujoRef && p.modelo === QWEN && /no lo acepta/.test(p.flujoMotivo), JSON.stringify(p));
    const sinLora = s({ flujo: 'w1', modelo: K.qwen }, { mensaje: 'fotorrealista' });
    check('sin la LoRA en el mensaje: Qwen sin plantilla', !sinLora.flujoRef && sinLora.modelo === QWEN);
  });

  // ---------------------------------------------------------------- la cola: el registro
  const tareas = await importar('telegram-bridge/tareas.js');
  const { crearColaImagenes } = await importar('telegram-bridge/imagenes-cola.js');
  const clave = 'alya';
  const registro = { tarea: (id) => tareas.obtener(id), actualizar: (id, c) => tareas.actualizar(id, c) };
  const nuevaTarea = () => { const t = tareas.crear({ carril: 'alma', origen: 'telegram', sujeto: { tipo: 'alma', clave }, pedido: 'hola' }); tareas.actualizar(t.id, { estado: 'ok' }); return t.id; };
  const entrada = (id, n = 1) => (tareas.obtener(id).imagenes || []).find((e) => e.n === n);
  const termina = (id, n = 1) => hasta(() => entrada(id, n) && entrada(id, n).estado !== 'generando');
  const prov = (id) => ({ id, vistos: [], async generar(op) { this.vistos.push(op); const ruta = `${op.destino}.png`; fs.writeFileSync(ruta, PNG); return { ok: true, ruta, tipo: 'image/png', ancho: op.ancho, alto: op.alto, semilla: 5, proveedor: id, modelo: op.modelo || null }; } });
  const propia = () => ({
    3: { class_type: 'KSampler', inputs: { seed: 123, steps: 25, cfg: 6, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] } },
    4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: WAI } },
    5: { class_type: 'EmptyLatentImage', inputs: { width: 832, height: 1216, batch_size: 1 } },
    6: { class_type: 'CLIPTextEncode', inputs: { text: 'a fox', clip: ['4', 1] }, _meta: { title: 'Prompt' } },
    7: { class_type: 'CLIPTextEncode', inputs: { text: 'lowres', clip: ['4', 1] }, _meta: { title: 'Negativo' } },
    8: { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    9: { class_type: 'SaveImage', inputs: { filename_prefix: 'x', images: ['8', 0] } }
  });
  let elegibles = [];
  const armar = ({ cfgCola, ref, logs }) => crearColaImagenes({ registro, proveedor: (id) => (id === 'comfyui' ? prov('comfyui') : null), leerConfig: cfgCola, refinador: ref, vision: { llamar: async () => ({ ok: false }) }, manual: () => false, catalogoDe: async () => null, catalogoEnCache: () => null, log: (m) => logs.push(m), env: process.env, taller: { flujosElegibles: () => elegibles, preparar() {}, fallo() {} } });
  /** Un refinador falso que devuelve lo dado (A19: el de feat-221 fija `caso: 'nueva'` y no pasa `mensaje`). */
  const fijo = (r) => ({ async refinar() { return { refinado: true, ...r }; }, sinRefinar: R.sinRefinar });
  /** Uno con el `sanear` de verdad, con el mensaje del trabajo. */
  const conSanear = (o) => ({ async refinar(x) { return { ...R.sanear({ caso: 'nueva', prompt: 'a realistic photo', ...o }, { disponibles: x.disponibles, candidatos: x.candidatos, desdeFoto: x.desdeFoto, base: x.base, flujos: x.flujos, mensaje: x.mensaje }), refinado: true }; }, sinRefinar: R.sinRefinar });
  const correr = async (ref, { pedido = 'x', mensaje = '', comfy = {} } = {}) => {
    const logs = [];
    const id = nuevaTarea();
    armar({ cfgCola: () => cfgUsuario(comfy), ref, logs }).encolar({ tareaId: id, clave, pedido, mensaje });
    await termina(id);
    return { logs, e: entrada(id) };
  };

  await group('La cola: el registro', async () => {
    const ed = await correr(fijo({ caso: 'edicion', instruccion: 'change the hair', prompt: 'change the hair', modeloDescartado: K.qwen }));
    check('una edición con Qwen elegido: sin «que no puede este pedido»', !ed.logs.some((l) => /que no puede este pedido/.test(l)), JSON.stringify(ed.logs));
    const va = await correr(fijo({ caso: 'variacion', prompt: 'a fox', modeloDescartado: K.qwen }));
    check('una variación con un candidato que no varía: sí lo escribe', va.logs.some((l) => l.includes(`el refinador eligió "${K.qwen}", que no puede este pedido`)), JSON.stringify(va.logs));
    const fd = await correr(fijo({ caso: 'nueva', prompt: 'a fox', flujoDescartado: 'w1', flujoNombre: 'Foto realista', flujoMotivo: 'el refinador eligió qwen y «Foto realista» no lo acepta' }));
    check('el flujo descartado: «va el flujo de siempre», con el motivo', fd.logs.some((l) => /que no sirve para este pedido \(el refinador eligió qwen y «Foto realista» no lo acepta\); va el flujo de siempre\./.test(l)), JSON.stringify(fd.logs));
    elegibles = [{ ref: FOTO.ref, nombre: 'Foto realista', para: 'fotos realistas', grafo: propia(), marcas: null }];
    const nom = await correr(conSanear({ flujo: 'w1', modelo: K.qwen }), { mensaje: 'una foto con la plantilla Foto realista' });
    check('la plantilla nombrada: la línea de modeloCambiado, con el modelo final', nom.e.flujoAuto === true && nom.logs.some((l) => l.includes(`el refinador eligió "${K.qwen}"; la plantilla "Foto realista" no lo acepta y va con "${WAI}".`)), JSON.stringify({ logs: nom.logs, e: nom.e && { flujoAuto: nom.e.flujoAuto, flujoMotivo: nom.e.flujoMotivo } }));
    const q = await correr(conSanear({ flujo: 'w1', modelo: K.qwen }), { mensaje: 'una foto realista' });
    check('#96 en la cola: sin plantilla, el motivo en la entrada (el visor lo muestra) y sin modeloCambiado', q.e.flujoAuto === false && q.e.flujoNombre === 'Foto realista' && /no lo acepta/.test(q.e.flujoMotivo || '') && !q.logs.some((l) => /no lo acepta y va con/.test(l)), JSON.stringify({ logs: q.logs, e: q.e && { flujoAuto: q.e.flujoAuto, flujoNombre: q.e.flujoNombre, flujoMotivo: q.e.flujoMotivo, modelo: q.e.modelo } }));
    elegibles = [];
  });
}

main().then(() => { report(); try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {} }).catch((err) => { console.error(err); try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {} process.exit(1); });
