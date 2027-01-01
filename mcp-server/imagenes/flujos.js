'use strict';

/**
 * FEAT-212 §2 — Los flujos de ComfyUI: las reglas de ruta, la lectura por caso, la ficha y quién resuelve cuál se usa.
 *
 * `resolverFlujo` es la única que dice qué flujo usa un caso (el propio del perfil o la plantilla del plugin): la usan
 * la vista de Ajustes, lo disponible, Probar y la generación.
 */

const fs = require('node:fs');
const path = require('node:path');
const { crearMatcher } = require('../lib/glob-rutas.js');
const perfiles = require('./perfiles.js');
const nodos = require('./nodos.js');

const DIR_PLANTILLAS = path.join(__dirname, '..', '..', 'telegram-bridge', 'imagenes', 'plantillas');
const TOPE_FLUJO = 2 * 1024 * 1024;
const CASOS_PROPIOS = Object.freeze(['nueva', 'variacion', 'edicion']);
const CONTROLES = /[\u0000-\u001f\u007f-\u009f]/;

/** Los marcadores que se pueden usar en cualquier caso, y los que suma cada uno. */
// FEAT-218 — `hires_*`: los números de la segunda pasada (los pone siempre `datosDe`; un flujo propio también los puede usar).
const COMUNES = Object.freeze(['semilla', 'ancho', 'alto', 'pasos', 'cfg', 'guia', 'fuerza', 'prompt', 'negativo', 'modelo', 'unet', 'clip_1', 'clip_2', 'vae', 'sampler', 'scheduler', 'hires_escala', 'hires_pasos', 'hires_fuerza', 'hires_metodo', 'hires_modelo', 'hires_ancho', 'hires_alto']);
const DEL_CASO = Object.freeze({ nueva: [], variacion: ['foto'], retoque: ['foto', 'zona'], edicion: ['foto', 'instruccion'] });
// FEAT-218 S1.1 — `hires_metodo` y `hires_modelo` son texto: no van a ninguno de los dos.
const ENTEROS = new Set(['semilla', 'ancho', 'alto', 'pasos', 'hires_pasos', 'hires_ancho', 'hires_alto']);
// La escala y la fuerza de la segunda pasada van solo acá: en ENTEROS, 1,5 se redondearía a 2.
const DECIMALES = new Set(['cfg', 'guia', 'fuerza', 'lora_1_fuerza', 'lora_2_fuerza', 'lora_3_fuerza', 'lora_4_fuerza', 'hires_escala', 'hires_fuerza']);
const MAX_HUECOS = 4;
/** La política de lectura (`permissions.deny_paths`) que acompaña a la sección normalizada: no viaja en JSON. */
const DENY = Symbol('deny_paths');

const esObjeto = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Los marcadores `{{…}}` de un valor JSON ya parseado. */
function marcadoresDe(valor, salida = new Set()) {
  if (typeof valor === 'string') for (const m of valor.matchAll(/\{\{(\w+)\}\}/g)) salida.add(m[1]);
  else if (Array.isArray(valor)) valor.forEach((v) => marcadoresDe(v, salida));
  else if (esObjeto(valor)) Object.values(valor).forEach((v) => marcadoresDe(v, salida));
  return salida;
}

const conBarras = (r) => String(r).replace(/\\/g, '/');

/** La ruta real (sin symlinks), o `null` si no existe. */
function rutaReal(r) {
  try { return fs.realpathSync(r); } catch { return null; }
}

const ANTIGUAS = /\/telegram-bridge\/imagenes\/plantillas\/sdxl-(txt2img|img2img)\.json$/i;

/** ¿Es una plantilla del plugin? (las de ahora, o las dos de 2.18 en cualquier carpeta de instalación). */
function esPlantilla(ruta) {
  if (typeof ruta !== 'string' || !ruta.trim()) return false;
  const r = path.resolve(ruta.trim());
  if (ANTIGUAS.test(conBarras(r))) return true;
  const igual = (a) => (process.platform === 'win32' ? a.toLowerCase() : a);
  const base = igual(conBarras(rutaReal(DIR_PLANTILLAS) || DIR_PLANTILLAS));
  return [r, rutaReal(r)].filter(Boolean).some((x) => { const y = igual(conBarras(x)); return y === base || y.startsWith(`${base}/`); });
}

/**
 * La forma de la ruta de un flujo propio: absoluta, local, `.json`, sin `..`, fuera de `deny_paths` (la original y la
 * real) y que no sea una plantilla del plugin. No lee el archivo. `{ ok, ruta }` (normalizada) o `{ ok: false, motivo }`.
 */
function formaDeFlujo(ruta, { denyPaths = [] } = {}) {
  if (typeof ruta !== 'string' || !ruta.trim() || ruta.length > 500 || CONTROLES.test(ruta)) return { ok: false, motivo: 'tiene que ser una ruta' };
  const r = ruta.trim();
  if (/^[\\/]{2}/.test(r)) return { ok: false, motivo: 'tiene que ser una ruta de esta máquina' };
  if (r.split(/[\\/]/).includes('..')) return { ok: false, motivo: 'no puede tener ..' };
  if (!path.isAbsolute(r)) return { ok: false, motivo: 'tiene que ser una ruta absoluta' };
  if (!/\.json$/i.test(r)) return { ok: false, motivo: 'tiene que ser un archivo .json' };
  const denegada = crearMatcher(denyPaths, { absolutas: true });
  if (denegada(r)) return { ok: false, motivo: 'está en deny_paths' };
  const real = rutaReal(r);
  if (real && /^[\\/]{2}/.test(real)) return { ok: false, motivo: 'tiene que ser una ruta de esta máquina' };
  if (real && denegada(real)) return { ok: false, motivo: 'está en deny_paths' };
  if (esPlantilla(r)) return { ok: false, motivo: 'es una plantilla del plugin: elegí «Usar la plantilla»', plantilla: true };
  return { ok: true, ruta: conBarras(path.resolve(r)) };
}

/**
 * FEAT-218 — Lo ya leído, por ruta, `mtime` y tamaño: con los candidatos, cada imagen resuelve los flujos de varios
 * modelos dos veces. Guarda el texto (no el objeto: quien lo usa puede tocarlo) y se parsea en cada lectura.
 */
const CACHE_JSON = new Map();
const TOPE_CACHE_JSON = 64;

/** Lee un JSON de 2 MB como mucho, de un archivo regular. `{ ok, valor }` o `{ ok: false, motivo }`. */
function leerJson(ruta, que) {
  let st;
  try { st = fs.statSync(ruta); } catch { return { ok: false, motivo: `el archivo ${que} no existe`, falta: true }; }
  if (!st.isFile()) return { ok: false, motivo: `${que === 'del flujo' ? 'el flujo' : 'la ficha'} no es un archivo` };
  if (st.size > TOPE_FLUJO) return { ok: false, motivo: `${que === 'del flujo' ? 'el flujo' : 'la ficha'} pesa más de 2 MB` };
  let crudo;
  const visto = CACHE_JSON.get(ruta);
  if (visto && visto.mtimeMs === st.mtimeMs && visto.size === st.size) crudo = visto.crudo;
  else {
    try { crudo = fs.readFileSync(ruta, 'utf8'); } catch { return { ok: false, motivo: `el archivo ${que} no se puede leer` }; }
    CACHE_JSON.delete(ruta);
    if (CACHE_JSON.size >= TOPE_CACHE_JSON) CACHE_JSON.delete(CACHE_JSON.keys().next().value);
    CACHE_JSON.set(ruta, { mtimeMs: st.mtimeMs, size: st.size, crudo });
  }
  try { return { ok: true, valor: JSON.parse(crudo.replace(/^\uFEFF/, '')) }; } catch { return { ok: false, motivo: `${que === 'del flujo' ? 'el flujo' : 'la ficha'} no es JSON` }; }
}

const rutaDeFicha = (ruta) => ruta.replace(/\.json$/i, '.ficha.json');

/** Los nodos `SaveImage` de un flujo, en su orden. */
const salidasDe = (flujo) => Object.entries(flujo).filter(([, n]) => esObjeto(n) && n.class_type === 'SaveImage').map(([id]) => id);

/** Con qué loaders conocidos carga el modelo: `{ checkpoint, unet }`. */
function cargasDe(flujo) {
  const clases = new Set(Object.values(flujo).filter(esObjeto).map((n) => n.class_type));
  return { checkpoint: clases.has('CheckpointLoaderSimple'), unet: clases.has('UNETLoader') };
}

/** ¿El loader del flujo sirve para esa carga? Sin ningún loader conocido (un GGUF), no se contrasta. */
function cargaCoincide(flujo, tipo) {
  const c = cargasDe(flujo);
  return (!c.checkpoint && !c.unet) || c[tipo] === true;
}

/** Qué archivos inyecta el flujo en loaders conocidos: `{ checkpoints, unets, clips, vaes }` (marcador de cada uno). */
function inyectados(flujo) {
  const salida = { checkpoints: new Set(), unets: new Set(), clips: new Set(), vaes: new Set() };
  const marcador = (v) => { const m = typeof v === 'string' ? /^\{\{(\w+)\}\}$/.exec(v) : null; return m ? m[1] : null; };
  for (const n of Object.values(flujo)) {
    if (!esObjeto(n) || !esObjeto(n.inputs)) continue;
    const sumar = (donde, v) => { const m = marcador(v); if (m) salida[donde].add(m); };
    if (n.class_type === 'CheckpointLoaderSimple') sumar('checkpoints', n.inputs.ckpt_name);
    if (n.class_type === 'UNETLoader') sumar('unets', n.inputs.unet_name);
    if (n.class_type === 'DualCLIPLoader') { sumar('clips', n.inputs.clip_name1); sumar('clips', n.inputs.clip_name2); }
    // FEAT-224 — Qwen carga un solo codificador.
    if (n.class_type === 'CLIPLoader') sumar('clips', n.inputs.clip_name);
    if (n.class_type === 'VAELoader') sumar('vaes', n.inputs.vae_name);
  }
  return salida;
}

/** ¿El flujo mete el modelo del caso en un loader conocido? (si no, el modelo de Ajustes no lo frena). */
function inyectaModelo(flujo) {
  const i = inyectados(flujo);
  return [...i.checkpoints, ...i.unets].some((m) => m === 'modelo' || m === 'unet');
}

/** Valida la ficha contra el flujo. `{ ok, salida, salidaMascara, huecos }` o `{ ok: false }`. */
function validarFicha(ficha, flujo) {
  const mal = { ok: false };
  if (!esObjeto(ficha)) return mal;
  for (const k of Object.keys(ficha)) if (!['salida', 'salidaMascara', 'loras'].includes(k)) return mal;
  const nodo = (id) => (typeof id === 'string' && Object.hasOwn(flujo, id) && esObjeto(flujo[id]) ? flujo[id] : null);
  let salida = null;
  if (ficha.salida !== undefined) {
    const n = nodo(ficha.salida);
    if (!n || n.class_type !== 'SaveImage') return mal;
    salida = ficha.salida;
  }
  let salidaMascara = null;
  if (ficha.salidaMascara !== undefined) {
    const n = nodo(ficha.salidaMascara);
    if (!n || !['PreviewImage', 'SaveImage'].includes(n.class_type)) return mal;
    salidaMascara = ficha.salidaMascara;
  }
  const huecos = [];
  if (ficha.loras !== undefined) {
    if (!Array.isArray(ficha.loras) || ficha.loras.length > MAX_HUECOS) return mal;
    for (const [k, h] of ficha.loras.entries()) {
      const n = esObjeto(h) ? nodo(h.nodo) : null;
      if (!n || !esObjeto(n.inputs) || huecos.includes(h.nodo)) return mal;
      const i = k + 1;
      if (n.inputs.lora_name !== `{{lora_${i}}}` || n.inputs.strength_model !== `{{lora_${i}_fuerza}}`) return mal;
      if (n.class_type === 'LoraLoader') { if (n.inputs.strength_clip !== `{{lora_${i}_fuerza}}`) return mal; } else if (n.class_type !== 'LoraLoaderModelOnly') return mal;
      huecos.push(h.nodo);
    }
  }
  return { ok: true, salida, salidaMascara, huecos };
}

/**
 * FEAT-214 — La forma de un grafo ya leído (formato API): un objeto de nodos de ComfyUI, sin el envoltorio de
 * `graphToPrompt()` y, con `conSalida`, con algún `SaveImage` o `PreviewImage` y hasta 2 MB. No pide marcadores.
 * `{ ok }` o `{ ok: false, motivo }`.
 */
function formaDeGrafo(grafo, { conSalida = true } = {}) {
  if (!esObjeto(grafo)) return { ok: false, motivo: 'el flujo no es un objeto de nodos de ComfyUI (formato API)' };
  if (esObjeto(grafo.output) && (Object.hasOwn(grafo, 'workflow') || Object.keys(grafo).length === 1)) return { ok: false, motivo: 'mandá output (el formato API), no lo que devuelve graphToPrompt entero' };
  if (!Object.values(grafo).some((n) => esObjeto(n) && typeof n.class_type === 'string')) return { ok: false, motivo: 'el flujo no es un objeto de nodos de ComfyUI (formato API)' };
  for (const n of Object.values(grafo)) {
    if (!esObjeto(n) || typeof n.class_type !== 'string' || !n.class_type || n.class_type.length > 200 || !esObjeto(n.inputs)) return { ok: false, motivo: 'un nodo del flujo no tiene class_type o sus inputs' };
  }
  if (!conSalida) return { ok: true };
  if (Object.keys(grafo).length > 2000) return { ok: false, motivo: 'el flujo tiene más de 2000 nodos' };
  if (!Object.values(grafo).some((n) => n.class_type === 'SaveImage' || n.class_type === 'PreviewImage')) return { ok: false, motivo: 'el flujo no tiene SaveImage ni PreviewImage' };
  let largo = 0;
  try { largo = Buffer.byteLength(JSON.stringify(grafo)); } catch { return { ok: false, motivo: 'el flujo no es JSON' }; }
  if (largo > TOPE_FLUJO) return { ok: false, motivo: 'el flujo pesa más de 2 MB' };
  return { ok: true };
}

/**
 * Lee un flujo para un caso, con su ficha si la trae al lado.
 * `{ ok, flujo, marcadores, salidas, ficha, conFicha }` o `{ ok: false, motivo, … }`.
 */
function leerFlujo(ruta, { caso = 'nueva', denyPaths = null } = {}) {
  const l = leerJson(ruta, 'del flujo');
  if (!l.ok) return { ok: false, motivo: l.motivo };
  const flujo = l.valor;
  const forma = formaDeGrafo(flujo, { conSalida: false });
  if (!forma.ok) return { ok: false, motivo: forma.motivo };
  const marcadores = [...marcadoresDe(flujo)].sort();
  const salidas = salidasDe(flujo);
  const parcial = { flujo, marcadores, salidas };
  const mal = (motivo) => ({ ok: false, motivo, ...parcial });

  let ficha = { salida: null, salidaMascara: null, huecos: [] };
  let conFicha = false;
  const rf = rutaDeFicha(ruta);
  if (denyPaths === null || formaDeFlujo(rf, { denyPaths }).ok) {
    const f = leerJson(rf, 'de la ficha');
    if (f.ok) {
      const v = validarFicha(f.valor, flujo);
      conFicha = true;
      parcial.conFicha = true;
      if (!v.ok) return mal('la ficha no coincide con el flujo');
      ficha = { salida: v.salida, salidaMascara: v.salidaMascara, huecos: v.huecos };
    } else if (!f.falta) { parcial.conFicha = true; return mal(f.motivo); }
  }

  if (caso === 'edicion') { if (!marcadores.includes('instruccion') && !marcadores.includes('prompt')) return mal('el flujo no tiene {{instruccion}} ni {{prompt}}'); } else if (!marcadores.includes('prompt')) return mal('el flujo no tiene {{prompt}}');
  for (const m of DEL_CASO[caso] || []) if (m !== 'instruccion' && !marcadores.includes(m)) return mal(`el flujo no tiene {{${m}}}`);
  const deLora = new Set();
  ficha.huecos.forEach((_, k) => { deLora.add(`lora_${k + 1}`); deLora.add(`lora_${k + 1}_fuerza`); });
  const admitidos = new Set([...COMUNES, ...(DEL_CASO[caso] || []), ...deLora]);
  const ajeno = marcadores.find((m) => !admitidos.has(m));
  if (ajeno) return mal(`el flujo usa {{${ajeno}}} y este caso no lo da`);
  if (!salidas.length) return mal('el flujo no tiene SaveImage');
  return { ok: true, ...parcial, ficha, conFicha };
}

/**
 * El archivo de la plantilla del plugin para un perfil y un caso, o `{ ok: false, motivo }`.
 * FEAT-218 — Una nueva con la segunda pasada prendida usa `<familia>/nueva-hires`, si existe. `{ hires: false }` la apaga
 * para un pedido (el tope de 4 MP de `armarPedido`).
 * S1.1 — Con un modelo de reescalado (`hires_modelo_de`), `<familia>/nueva-hires-modelo`; `{ conModelo: false }` da la del
 * latente (el modelo no está instalado).
 */
function plantillaDe(imagenes, perfil, caso, { hires = true, conModelo = true } = {}) {
  // Con `fill`, el modelo de retoque tiene que ser un Fill: otro repintaría con Crop and Stitch sin que nadie lo pidiera.
  if (caso === 'retoque' && imagenes.comfyui.retoque === 'fill' && perfil.plantillas !== 'flux-fill') return { ok: false, motivo: 'el modelo de retoque no es un Fill' };
  // FEAT-234 S4 (D1) — Con `qwen`, el modelo de edición tiene que ser Qwen-Image; y al revés (R1 F2), Qwen solo retoca
  // con `qwen`: con `crop-stitch` un Qwen principal o candidato no retoca, como hasta 3.5.3.
  if (caso === 'retoque' && imagenes.comfyui.retoque === 'qwen' && perfil.plantillas !== 'qwen-image') return { ok: false, motivo: 'el modelo de edición no es Qwen-Image' };
  if (caso === 'retoque' && imagenes.comfyui.retoque !== 'qwen' && perfil.plantillas === 'qwen-image') return { ok: false, motivo: 'para retocar con Qwen, elegí «Qwen dentro del recorte»' };
  const nombre = caso === 'retoque' ? `retoque-${imagenes.comfyui.mascara}` : caso;
  const ruta = path.join(DIR_PLANTILLAS, perfil.plantillas, `${nombre}.json`);
  if (!fs.existsSync(ruta)) return { ok: false, motivo: 'no hay plantilla para este caso' };
  if (perfil.carga.tipo !== perfiles.CARGA_DE_FAMILIA[perfil.plantillas]) return { ok: false, motivo: 'no hay plantilla para esta carga' };
  if (perfil.carga.tipo === 'unet') {
    // FEAT-224 — Cuántos codificadores pide la familia: Flux dos, Qwen uno.
    const clips = perfiles.CLIPS_DE_FAMILIA[perfil.plantillas] || ['clip1', 'clip2'];
    if (!clips.every((k) => perfil.carga[k]) || !perfil.carga.vae) return { ok: false, motivo: 'falta el clip o el vae' };
  }
  // FEAT-218 — Después de los chequeos de carga: un sdxl con carga unet sigue sin plantilla.
  if (caso === 'nueva' && hires && perfiles.hiresActivo(imagenes, perfil)) {
    if (conModelo && perfiles.hiresModeloDe(imagenes, perfil)) {
      const conModeloRuta = path.join(DIR_PLANTILLAS, perfil.plantillas, 'nueva-hires-modelo.json');
      if (fs.existsSync(conModeloRuta)) return { ok: true, ruta: conModeloRuta, nombre: `${perfil.plantillas}/nueva-hires-modelo` };
    }
    const conHires = path.join(DIR_PLANTILLAS, perfil.plantillas, 'nueva-hires.json');
    if (fs.existsSync(conHires)) return { ok: true, ruta: conHires, nombre: `${perfil.plantillas}/nueva-hires` };
  }
  return { ok: true, ruta, nombre: `${perfil.plantillas}/${nombre}` };
}

/** La entrada propia de un perfil y un caso, o `null`. */
function flujoPropio(imagenes, perfilId, caso) {
  const f = imagenes && imagenes.comfyui && imagenes.comfyui.flujos;
  if (!esObjeto(f) || !Object.hasOwn(f, perfilId) || !CASOS_PROPIOS.includes(caso)) return null;
  const e = f[perfilId];
  return esObjeto(e) && Object.hasOwn(e, caso) && esObjeto(e[caso]) ? e[caso] : null;
}

/**
 * Qué flujo usa un caso con un perfil.
 * `{ ok, flujo, ficha, salida, salidaMascara, huecos, marcadores, salidas, propio, archivo, nombre, conFicha, motivo }`.
 */
function resolverFlujo(imagenes, perfil, caso, { hires = true, conModelo = true } = {}) {
  const propio = flujoPropio(imagenes, perfil.id, caso);
  const base = propio
    ? { propio: true, archivo: propio.archivo, nombre: path.basename(propio.archivo), conFicha: false }
    : { propio: false, archivo: null, nombre: null, conFicha: false };
  const vacio = { flujo: null, salida: null, salidaMascara: null, huecos: [], marcadores: [], salidas: [] };
  const mal = (motivo, extra = {}) => ({ ok: false, ...vacio, ...base, ...extra, motivo });
  if (!perfil.casos.includes(caso)) return mal('el perfil no tiene este caso');
  let ruta = propio ? propio.archivo : null;
  if (!propio) {
    const p = plantillaDe(imagenes, perfil, caso, { hires, conModelo });
    if (!p.ok) return mal(p.motivo);
    ruta = p.ruta;
    base.nombre = p.nombre;
  }
  const deny = (imagenes && imagenes[DENY]) || [];
  if (propio) {
    const forma = formaDeFlujo(ruta, { denyPaths: deny });
    if (!forma.ok) return mal(`el flujo ${forma.motivo}`);
  }
  const l = leerFlujo(ruta, { caso, denyPaths: propio ? deny : null });
  const visto = { marcadores: l.marcadores || [], salidas: l.salidas || [], conFicha: propio ? Boolean(l.conFicha) : false };
  if (!l.ok) return mal(l.motivo, visto);
  visto.huecos = l.ficha.huecos;
  let salida = l.ficha.salida;
  if (propio) {
    // La salida tiene una sola fuente: la entrada. La ficha solo se contrasta.
    if (propio.salida) {
      if (!l.salidas.includes(propio.salida)) return mal('el nodo de salida no es un SaveImage del flujo', visto);
      if (l.ficha.salida && l.ficha.salida !== propio.salida) return mal('la ficha no coincide con el flujo', visto);
      salida = propio.salida;
    } else if (l.salidas.length === 1) salida = l.salidas[0];
    else return mal('varios SaveImage sin salida', visto);
    if (!cargaCoincide(l.flujo, perfil.carga.tipo)) return mal('la carga del flujo no coincide con el perfil', { ...visto, salida });
  }
  return { ok: true, ...vacio, ...base, ...visto, flujo: l.flujo, ficha: l.ficha, salida, salidaMascara: l.ficha.salidaMascara, motivo: null };
}

/** FEAT-214 — Las plantillas del plugin que solo existen en el taller. */
const PLANTILLAS_TALLER = Object.freeze(['retoque-a-mano']);

/**
 * FEAT-214 — Una plantilla del taller, sin pasar por `plantillaDe` (que arma `retoque-<mascara>`): la misma forma que
 * `resolverFlujo`. Hoy solo «Retoque a mano», de la familia SDXL; parte de una imagen, como una variación.
 */
function resolverPlantillaTaller(perfil, nombre) {
  const vacio = { flujo: null, salida: null, salidaMascara: null, huecos: [], marcadores: [], salidas: [], propio: false, archivo: null, conFicha: false };
  const mal = (motivo) => ({ ok: false, ...vacio, nombre: null, motivo });
  if (!PLANTILLAS_TALLER.includes(nombre)) return mal('no es una plantilla del taller');
  if (!perfil || typeof perfil.plantillas !== 'string') return mal('solo con un perfil SDXL');
  const ruta = path.join(DIR_PLANTILLAS, perfil.plantillas, `${nombre}.json`);
  if (!fs.existsSync(ruta)) return mal('solo con un perfil SDXL');
  if (perfil.carga.tipo !== perfiles.CARGA_DE_FAMILIA[perfil.plantillas]) return mal('no hay plantilla para esta carga');
  const l = leerFlujo(ruta, { caso: 'variacion' });
  if (!l.ok) return mal(l.motivo);
  return { ok: true, ...vacio, marcadores: l.marcadores, salidas: l.salidas, flujo: l.flujo, ficha: l.ficha, salida: l.ficha.salida || l.salidas[0], huecos: l.ficha.huecos, nombre: `${perfil.plantillas}/${nombre}`, motivo: null };
}

/**
 * FEAT-243 S3 — «Ampliar»: la plantilla del taller que no depende de un perfil ni lleva prompt (por eso no pasa por `leerFlujo`
 * ni por `resolverPlantillaTaller`). Sus marcadores: `foto`, `hires_modelo`, `hires_ancho` y `hires_alto`. Una copia nueva cada vez.
 */
const NOMBRE_AMPLIAR = 'taller/ampliar';
const plantillaAmpliar = () => JSON.parse(fs.readFileSync(path.join(DIR_PLANTILLAS, `${NOMBRE_AMPLIAR}.json`), 'utf8'));

/**
 * FEAT-246 — «Restaurar ▸» del taller: dos plantillas que, como «Ampliar», no pasan por `leerFlujo` ni por un perfil SDXL.
 * - «Fiel» (`taller/restaurar`): SeedVR2 3B, con la entrada agrandada con lanczos a `hires_ancho`×`hires_alto` (S0). Los
 *   pesos van fijos en el grafo. Marcadores: `foto`, `hires_ancho`, `hires_alto`.
 * - «Reparar defectos» (`taller/reparar`): la edición de Qwen-Image 2.1, con un solo hueco de LoRA, el de Turbo (FEAT-284). Marcadores: los de carga del
 *   perfil (`unet`, `clip_1`, `vae`), el muestreo, `semilla`, `negativo`, `instruccion` y `foto`.
 */
const NOMBRE_RESTAURAR = 'taller/restaurar';
const NOMBRE_REPARAR = 'taller/reparar';
const HUECOS_REPARAR = Object.freeze(['101']);
const plantillaRestaurar = () => JSON.parse(fs.readFileSync(path.join(DIR_PLANTILLAS, `${NOMBRE_RESTAURAR}.json`), 'utf8'));
const plantillaReparar = () => JSON.parse(fs.readFileSync(path.join(DIR_PLANTILLAS, `${NOMBRE_REPARAR}.json`), 'utf8'));

/** Saca los huecos de LoRA que no se usan (los que siguen a los primeros `usados`) y reconecta lo que colgaba de ellos. */
function puentear(flujo, huecos, usados) {
  const fuera = new Set(huecos.slice(usados));
  if (!fuera.size) return flujo;
  const destino = (enlace) => {
    let e = enlace;
    for (let v = 0; v <= huecos.length && Array.isArray(e) && e.length === 2 && fuera.has(String(e[0])); v++) {
      const n = flujo[String(e[0])];
      e = e[1] === 1 ? n.inputs.clip : n.inputs.model;
    }
    return e;
  };
  return Object.fromEntries(Object.entries(flujo).filter(([id]) => !fuera.has(id)).map(([id, n]) => [
    id, esObjeto(n) && esObjeto(n.inputs) ? { ...n, inputs: Object.fromEntries(Object.entries(n.inputs).map(([k, v]) => [k, destino(v)])) } : n
  ]));
}

/** El primer marcador del grafo que los datos no dan (o que es un número que no lo es), o `null`. */
function marcadorFaltante(flujo, datos) {
  for (const m of [...marcadoresDe(flujo)].sort()) {
    if (!Object.hasOwn(datos, m)) return m;
    const v = datos[m];
    if ((ENTEROS.has(m) || DECIMALES.has(m)) && (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)))) return m;
  }
  return null;
}

/** Reemplaza los marcadores sobre el flujo parseado. Un valor que es exactamente `{{numérico}}` queda como número. */
function aplicarMarcadores(valor, datos) {
  if (typeof valor === 'string') {
    const solo = /^\{\{(\w+)\}\}$/.exec(valor);
    if (solo && Object.hasOwn(datos, solo[1])) {
      const v = datos[solo[1]];
      if (ENTEROS.has(solo[1])) return Math.round(Number(v));
      if (DECIMALES.has(solo[1])) return Number(v);
      return v == null ? '' : String(v);
    }
    return valor.replace(/\{\{(\w+)\}\}/g, (m, k) => (Object.hasOwn(datos, k) ? String(datos[k] ?? '') : m));
  }
  if (Array.isArray(valor)) return valor.map((v) => aplicarMarcadores(v, datos));
  if (esObjeto(valor)) return Object.fromEntries(Object.entries(valor).map(([k, v]) => [k, aplicarMarcadores(v, datos)]));
  return valor;
}

/** Los nodos de la rama de máscara: `salidaMascara` y sus ancestros, menos `LoadImage` y los cargadores del modelo. */
function ramaDeMascara(flujo, salidaMascara) {
  const rama = new Set();
  const ver = (id) => {
    const n = Object.hasOwn(flujo, id) ? flujo[id] : null;
    if (!esObjeto(n) || rama.has(id) || ['LoadImage', 'CheckpointLoaderSimple', 'UNETLoader', 'DualCLIPLoader', 'VAELoader'].includes(n.class_type)) return;
    rama.add(id);
    for (const v of Object.values(esObjeto(n.inputs) ? n.inputs : {})) if (Array.isArray(v) && v.length === 2) ver(String(v[0]));
  };
  if (salidaMascara) ver(String(salidaMascara));
  return rama;
}

/**
 * Lo que le falta a ComfyUI para un flujo, según el catálogo: `{ faltan: { nodos, archivos }, faltanLoras }`.
 * `valores` son los del caso (`modelo`, `unet`, `clip_1`…); `loras`, los archivos que podrían usarse.
 */
function faltantes(resuelto, valores, catalogo, loras = []) {
  const vacio = { faltan: { nodos: [], archivos: [] }, faltanLoras: [] };
  if (!catalogo || !resuelto.flujo) return vacio;
  const huecos = new Set(resuelto.huecos);
  // Un hueco de LoRA se puede puentear: su nodo no cuenta.
  const clases = new Set(Object.entries(resuelto.flujo).filter(([id, n]) => esObjeto(n) && !huecos.has(id)).map(([, n]) => n.class_type).filter((c) => typeof c === 'string'));
  const nodos = [...clases].filter((c) => !catalogo.nodos.has(c)).sort();
  const iny = inyectados(resuelto.flujo);
  const archivos = [];
  const mirar = (marcadores, lista) => {
    for (const m of marcadores) {
      const v = valores[m];
      if (typeof v === 'string' && v && !perfiles.enLista(lista, v) && !archivos.includes(v)) archivos.push(v);
    }
  };
  mirar(iny.checkpoints, catalogo.checkpoints);
  mirar(iny.unets, catalogo.unets);
  mirar(iny.clips, catalogo.clips);
  mirar(iny.vaes, catalogo.vaes);
  const faltanLoras = resuelto.huecos.length ? loras.filter((a) => !perfiles.enLista(catalogo.loras, a)) : [];
  return { faltan: { nodos, archivos }, faltanLoras };
}

// ---------------------------------------------------------------- FEAT-221: una propia como flujo que elige el refinador

/** Cuántas propias puede elegir el refinador: la única constante (la ruta del taller, la señal de `plantillas()`, la cola). */
const TOPE_FLUJOS = 6;
/** Cuántos nodos de texto ve el modal, y el largo de su título y de su comienzo. */
const TOPE_NODOS_DE_TEXTO = 20;
const LARGO_TITULO = 80;
const LARGO_INICIO = 60;
/** Los loaders conocidos del modelo, y el input de su archivo. */
const LOADERS_DEL_MODELO = Object.freeze({ CheckpointLoaderSimple: { tipo: 'checkpoint', input: 'ckpt_name', marcador: 'modelo' }, UNETLoader: { tipo: 'unet', input: 'unet_name', marcador: 'unet' } });
const MARCADOR = /\{\{\w+\}\}/;

/** «Para qué sirve»: una sola línea de 1 a 200, sin controles ni `{{`/`}}`. El motivo si no vale, o `null`. */
function formaDePara(texto) {
  if (typeof texto !== 'string') return 'tiene que ser un texto';
  const t = texto.trim();
  if (!t) return 'no puede estar vacío';
  if (t.length > 200) return 'tiene que tener hasta 200 caracteres';
  if (CONTROLES.test(t)) return 'tiene que ser una sola línea, sin caracteres de control';
  if (t.includes('{{') || t.includes('}}')) return 'no puede tener {{ ni }}';
  return null;
}

/** ¿Algún valor tiene un `{{…}}`? */
const conMarcador = (v) => marcadoresDe(v).size > 0;

/**
 * El resumen compacto de un grafo, del que sale `validarPropia` (así sirve en `plantillas()`, que no guarda el grafo):
 * `{ textos, ramas, salidas, cargaImagen, subgrafo, loaders, semilla, latentes, latenteSinTamano, fuera, samplers }`.
 * - `textos`: los nodos de texto, `{ nodo, titulo, inicio, conTexto, conMarcador }`;
 * - `ramas`: por cada sampler y entrada, `{ sampler, entrada, nodo, ceroDe }` (`ramaDeTexto`);
 * - `loaders`: los del modelo, `{ nodo, tipo, archivo }` (`archivo: null` si no es literal);
 * - `latentes`: los tamaños literales `"<ancho>x<alto>"` de los `LATENTES` (`latenteSinTamano` si alguno no lo tiene);
 * - `fuera`: si hay un `{{…}}` fuera de los `inputs.text` de los nodos de texto.
 */
function resumenDeGrafo(grafo) {
  const r = { textos: [], ramas: [], salidas: 0, cargaImagen: false, subgrafo: false, loaders: [], semilla: false, latentes: [], latenteSinTamano: false, fuera: false, samplers: 0 };
  if (!esObjeto(grafo)) return r;
  for (const [id, n] of Object.entries(grafo)) {
    if (!esObjeto(n)) continue;
    if (id.includes(':')) r.subgrafo = true;
    const inputs = esObjeto(n.inputs) ? n.inputs : {};
    if (n.class_type === 'SaveImage') r.salidas++;
    if (nodos.esCargadorDeImagen(n)) r.cargaImagen = true;
    if (Object.hasOwn(LOADERS_DEL_MODELO, n.class_type)) {
      const v = inputs[LOADERS_DEL_MODELO[n.class_type].input];
      r.loaders.push({ nodo: id, tipo: LOADERS_DEL_MODELO[n.class_type].tipo, archivo: typeof v === 'string' && v && !MARCADOR.test(v) ? v : null });
    }
    if (nodos.esSampler(n)) {
      r.samplers++;
      if (Number.isInteger(inputs.seed) || Number.isInteger(inputs.noise_seed)) r.semilla = true;
      for (const entrada of ['positive', 'negative']) {
        const rama = nodos.ramaDeTexto(grafo, id, entrada);
        if (rama) r.ramas.push({ sampler: id, entrada, nodo: rama.nodo, ceroDe: rama.ceroDe });
      }
    }
    if (nodos.LATENTES.includes(n.class_type)) {
      if (Number.isFinite(inputs.width) && Number.isFinite(inputs.height)) r.latentes.push(`${inputs.width}x${inputs.height}`);
      else r.latenteSinTamano = true;
    }
    const esTexto = nodos.NODOS_DE_TEXTO.includes(n.class_type);
    if (esTexto) {
      const titulo = esObjeto(n._meta) && typeof n._meta.title === 'string' ? n._meta.title.slice(0, LARGO_TITULO) : '';
      const conTexto = typeof inputs.text === 'string';
      r.textos.push({ nodo: id, titulo, inicio: conTexto ? inputs.text.replace(/\s+/g, ' ').trim().slice(0, LARGO_INICIO) : '', conTexto, conMarcador: conTexto && MARCADOR.test(inputs.text) });
    }
    // Lo de afuera de los textos que se reemplazan: cualquier otro input (y el resto de los inputs de un nodo de texto).
    for (const [k, v] of Object.entries(inputs)) if (!(esTexto && k === 'text') && conMarcador(v)) r.fuera = true;
  }
  return r;
}

/** El nodo de texto con ese título exacto entre `candidatos` (uno solo), o `null`. Los títulos se comparan exactos (S0). */
function porTitulo(resumen, candidatos, titulo) {
  const con = candidatos.filter((id) => resumen.textos.some((t) => t.nodo === id && t.titulo === titulo));
  return con.length === 1 ? con[0] : null;
}

/**
 * ¿Una propia puede ser un flujo elegido? Con su resumen y las `marcas` que eligió el usuario (`{ prompt?, negativo? }`;
 * `negativo: null` es «ninguno»). `{ ok, prompt, negativo, loader, tipo, literal, necesita: [] }` o
 * `{ ok: false, motivo, necesita }`: `necesita` dice qué se arregla eligiendo un nodo (`'prompt'`, `'negativo'`).
 */
function validarPropia(resumen, marcas = null) {
  const no = (motivo, necesita = []) => ({ ok: false, motivo, necesita });
  if (!resumen || !Array.isArray(resumen.textos)) return no('no es un grafo de ComfyUI');
  if (resumen.salidas !== 1) return no('tiene que tener exactamente un SaveImage');
  if (resumen.cargaImagen) return no('parte de una imagen (tiene un LoadImage)');
  if (resumen.subgrafo) return no('tiene subgrafos');
  const loaders = resumen.loaders;
  if (loaders.length !== 1 || !loaders[0].archivo) return no('tiene que cargar el modelo con un solo CheckpointLoaderSimple o UNETLoader, con su archivo');
  if (!resumen.semilla) return no('ningún sampler tiene una semilla');
  if (!resumen.latentes.length) return no('no tiene un latente con ancho y alto');
  if (resumen.latenteSinTamano || new Set(resumen.latentes).size > 1) return no('tiene latentes de distinto tamaño (dos pasadas)');
  if (resumen.fuera) return no('tiene un {{…}} fuera del prompt');
  const m = esObjeto(marcas) ? marcas : {};
  // Una marca que no es un id de nodo (o una clave que no es prompt ni negativo) no se ignora: pide elegir otra vez.
  if (Object.keys(m).some((k) => k !== 'prompt' && k !== 'negativo')) return no('las marcas no valen', ['prompt']);
  const marcaMala = (k, nulo) => Object.hasOwn(m, k) && !(nulo && m[k] === null) && !(typeof m[k] === 'string' && nodos.RE_NODO.test(m[k]) && resumen.textos.some((t) => t.nodo === m[k]));
  const malas = [...(marcaMala('prompt', false) ? ['prompt'] : []), ...(marcaMala('negativo', true) ? ['negativo'] : [])];
  if (malas.length) return no('el nodo elegido no es un nodo de texto del flujo', malas);
  const conTexto = (id) => resumen.textos.some((t) => t.nodo === id && t.conTexto);
  const unicos = (lista) => [...new Set(lista)];
  const positivos = unicos(resumen.ramas.filter((x) => x.entrada === 'positive' && x.nodo).map((x) => x.nodo)).filter(conTexto);
  const necesita = [];
  let prompt = null;
  let motivo = null;
  if (typeof m.prompt === 'string') {
    if (positivos.includes(m.prompt)) prompt = m.prompt;
    else { if (positivos.length) necesita.push('prompt'); motivo = 'el nodo elegido no es un texto que llega al positive'; }
  } else {
    // Las marcas ganan sobre el título; sin ninguno de los dos, el único que llega al positive.
    prompt = porTitulo(resumen, positivos, 'Prompt') || (positivos.length === 1 ? positivos[0] : null);
    // Solo se pide elegir si hay entre cuáles: sin ningún texto en el positive, no se corrige desde el modal (ronda 2).
    if (!prompt) { if (positivos.length) necesita.push('prompt'); motivo = positivos.length ? 'no se sabe cuál es el nodo del prompt' : 'ningún nodo de texto llega al positive de un sampler'; }
  }
  if (!prompt) return no(motivo, necesita);
  // El negativo: lo que llega al negative sin un ConditioningZeroOut, y distinto del prompt. Sin ninguno, «sin negativo».
  const negativos = unicos(resumen.ramas.filter((x) => x.entrada === 'negative' && x.nodo).map((x) => x.nodo)).filter((id) => conTexto(id) && id !== prompt);
  let negativo = null;
  if (Object.hasOwn(m, 'negativo') && (m.negativo === null || typeof m.negativo === 'string')) {
    if (m.negativo !== null) {
      if (negativos.includes(m.negativo)) negativo = m.negativo;
      else { necesita.push('negativo'); motivo = motivo || 'el nodo elegido no es un texto que llega al negative'; }
    }
  } else if (negativos.length) {
    // S0 (detalle 13) — Como el prompt: el título exacto o el único que llega al negative.
    negativo = porTitulo(resumen, negativos, 'Negativo') || (negativos.length === 1 ? negativos[0] : null);
    if (!negativo) { necesita.push('negativo'); motivo = motivo || 'no se sabe cuál es el nodo del negativo'; }
  }
  if (necesita.length) return no(motivo, necesita);
  // Un `{{…}}` en el texto de un nodo que no se reemplaza quedaría sin datos. Si ese nodo llega a un sampler, elegirlo lo
  // arregla (su texto se reemplaza entero): `necesita` lo dice (ronda 2).
  const conMarca = resumen.textos.filter((t) => t.conMarcador && t.nodo !== prompt && t.nodo !== negativo).map((t) => t.nodo);
  if (conMarca.length) {
    const deRama = (entrada) => conMarca.some((id) => resumen.ramas.some((x) => x.entrada === entrada && x.nodo === id));
    return no('tiene un {{…}} fuera del prompt', [...(deRama('positive') ? ['prompt'] : []), ...(deRama('negative') ? ['negativo'] : [])]);
  }
  return { ok: true, prompt, negativo, loader: loaders[0].nodo, tipo: loaders[0].tipo, literal: loaders[0].archivo, necesita: [] };
}

/** Los nodos de texto que ve el modal para elegir: hasta 20, sin los de un subgrafo (`:`). */
function nodosDeTexto(resumen) {
  return (resumen && Array.isArray(resumen.textos) ? resumen.textos : []).filter((t) => t.conTexto && !t.nodo.includes(':')).slice(0, TOPE_NODOS_DE_TEXTO).map((t) => ({ nodo: t.nodo, titulo: t.titulo, inicio: t.inicio }));
}

/**
 * Una propia como el `resuelto` que consume `armarPedido`: repone en una copia del grafo `{{prompt}}`, `{{negativo}}`,
 * `{{semilla}}`, `{{ancho}}`/`{{alto}}` y `{{modelo}}`/`{{unet}}`, solo donde hay un literal (nunca corta un enlace). Lo demás
 * queda como lo dejó el usuario. `{ ok, flujo, salida, salidas, marcadores, huecos, ficha: null, salidaMascara: null,
 * propio: true, elegido: true, nombre, literal, tipo, samplers }` o `{ ok: false, motivo, necesita }`.
 * FEAT-222 — Con `conLoras` (por defecto), los huecos de LoRA van después del cargador (`agregarHuecos`); sin, `huecos: []`.
 */
function flujoDePropia(grafo, marcas, nombre, { conLoras = true } = {}) {
  const resumen = resumenDeGrafo(grafo);
  const v = validarPropia(resumen, marcas);
  if (!v.ok) return { ok: false, motivo: v.motivo, necesita: v.necesita, flujo: null, salida: null, salidas: [], marcadores: [], huecos: [], propio: true, elegido: true };
  const flujo = JSON.parse(JSON.stringify(grafo));
  flujo[v.prompt].inputs.text = '{{prompt}}';
  if (v.negativo) flujo[v.negativo].inputs.text = '{{negativo}}';
  for (const n of Object.values(flujo)) {
    if (!esObjeto(n) || !esObjeto(n.inputs)) continue;
    if (nodos.esSampler(n)) for (const k of ['seed', 'noise_seed']) if (Number.isInteger(n.inputs[k])) n.inputs[k] = '{{semilla}}';
    if (nodos.LATENTES.includes(n.class_type)) {
      if (Number.isFinite(n.inputs.width)) n.inputs.width = '{{ancho}}';
      if (Number.isFinite(n.inputs.height)) n.inputs.height = '{{alto}}';
    }
  }
  const loader = LOADERS_DEL_MODELO[flujo[v.loader].class_type];
  flujo[v.loader].inputs[loader.input] = `{{${loader.marcador}}}`;
  // FEAT-222 — Los huecos de LoRA, como en las plantillas del plugin: `armarPedido` llena los primeros y `puentear` saca el resto.
  // Un checkpoint de Flux (la familia `flux-fp8`) va como en su plantilla: `LoraLoaderModelOnly`, sin tocar el CLIP. Se
  // reconoce por un `FluxGuidance` en el grafo o por «flux» en el nombre del checkpoint.
  const esFlux = loader.tipo === 'checkpoint' && (Object.values(grafo).some((n) => esObjeto(n) && n.class_type === 'FluxGuidance') || /flux/i.test(String(v.literal || '')));
  const huecos = conLoras ? agregarHuecos(flujo, v.loader, esFlux ? 'unet' : loader.tipo) : [];
  const salidas = salidasDe(flujo);
  return {
    ok: true, flujo, salida: salidas[0], salidas, marcadores: [...marcadoresDe(flujo)].sort(), huecos, ficha: null, salidaMascara: null,
    propio: true, elegido: true, nombre: String(nombre || 'propia').slice(0, 80), literal: v.literal, tipo: v.tipo, samplers: resumen.samplers,
    conFicha: false, archivo: null, motivo: null
  };
}

/**
 * FEAT-222 — Agrega `MAX_HUECOS` huecos de LoRA después del cargador `loader` de `flujo` (lo cambia) y devuelve sus ids.
 * Con un checkpoint, `LoraLoader` sobre MODEL (0) y CLIP (1); con un UNET, `LoraLoaderModelOnly` sobre MODEL. Toda entrada
 * que tomaba esas salidas del cargador pasa a tomar las del último hueco (la VAE, salida 2, no se toca). Los ids son los
 * enteros libres que siguen al mayor id numérico. Con los huecos puenteados (cero LoRAs), `puentear` devuelve el original.
 */
function agregarHuecos(flujo, loader, tipo) {
  const conClip = tipo === 'checkpoint';
  const salidasDelLoader = conClip ? [0, 1] : [0];
  // Ni un id de nodo ni el primer número de un par literal (`[12, 0]` que no es enlace): `puentear` lo tomaría por un hueco.
  const usados = Object.keys(flujo).filter((id) => /^\d+$/.test(id)).map(Number);
  for (const n of Object.values(flujo)) {
    if (!esObjeto(n) || !esObjeto(n.inputs)) continue;
    for (const val of Object.values(n.inputs)) if (Array.isArray(val) && val.length === 2 && /^\d+$/.test(String(val[0]))) usados.push(Number(val[0]));
  }
  let siguiente = Math.max(0, ...usados.filter(Number.isSafeInteger)) + 1;
  const ids = [];
  for (let i = 0; i < MAX_HUECOS; i++) {
    while (Object.hasOwn(flujo, String(siguiente))) siguiente++;
    ids.push(String(siguiente++));
  }
  const ultimo = ids[ids.length - 1];
  // Primero la reconexión, antes de que existan los huecos: ninguno se toca a sí mismo.
  for (const n of Object.values(flujo)) {
    if (!esObjeto(n) || !esObjeto(n.inputs)) continue;
    for (const [k, val] of Object.entries(n.inputs)) {
      if (Array.isArray(val) && val.length === 2 && String(val[0]) === loader && salidasDelLoader.includes(val[1])) n.inputs[k] = [ultimo, val[1]];
    }
  }
  ids.forEach((id, i) => {
    const antes = i === 0 ? loader : ids[i - 1];
    const k = i + 1;
    flujo[id] = conClip
      ? { class_type: 'LoraLoader', inputs: { model: [antes, 0], clip: [antes, 1], lora_name: `{{lora_${k}}}`, strength_model: `{{lora_${k}_fuerza}}`, strength_clip: `{{lora_${k}_fuerza}}` }, _meta: { title: `LoRA ${k}` } }
      : { class_type: 'LoraLoaderModelOnly', inputs: { model: [antes, 0], lora_name: `{{lora_${k}}}`, strength_model: `{{lora_${k}_fuerza}}` }, _meta: { title: `LoRA ${k}` } };
  });
  return ids;
}

/**
 * La familia de un flujo elegido (`perfil.plantillas`: sdxl, flux, flux-fp8…) por el archivo de su loader y su tipo, o
 * `null` si el perfil que le toca no carga así (un UNETLoader con un archivo desconocido cae en sdxl, que es checkpoint).
 * Un archivo que el catálogo tiene en las dos carpetas: `perfilDe` ignora la carga sugerida, así que se le pasa un catálogo
 * sin la carpeta que no corresponde.
 */
function familiaDe(imagenes, literal, tipo, catalogo = null) {
  const en = perfiles.cargasEnCatalogo(literal, catalogo);
  const cat = en.checkpoint && en.unet ? { ...catalogo, [tipo === 'unet' ? 'checkpoints' : 'unets']: [] } : catalogo;
  const p = perfiles.perfilDe(imagenes, literal, cat, { cargaSugerida: tipo }).perfil;
  return p && p.carga && p.carga.tipo === tipo ? p.plantillas : null;
}

/** La lista del catálogo de cada input `*_name` de un loader conocido (§4 y detalle 3). */
const LISTA_DE_INPUT = Object.freeze({
  CheckpointLoaderSimple: { ckpt_name: 'checkpoints' }, UNETLoader: { unet_name: 'unets' }, LoraLoader: { lora_name: 'loras' }, LoraLoaderModelOnly: { lora_name: 'loras' },
  VAELoader: { vae_name: 'vaes' }, DualCLIPLoader: { clip_name1: 'clips', clip_name2: 'clips' }, CLIPLoader: { clip_name: 'clips' },
  TripleCLIPLoader: { clip_name1: 'clips', clip_name2: 'clips', clip_name3: 'clips' }, UpscaleModelLoader: { model_name: 'upscalers' }
});
const LISTAS_DE_ARCHIVOS = Object.freeze(['checkpoints', 'unets', 'loras', 'vaes', 'clips', 'upscalers']);

/**
 * Los archivos literales de un flujo que el catálogo no tiene: todo input de texto terminado en `_name` de una clase que
 * contiene `Loader`, contra la lista de su clase, o contra la unión si la clase no se conoce. Sin catálogo, `[]`.
 */
function literalesFaltantes(flujo, catalogo) {
  if (!catalogo || !esObjeto(flujo)) return [];
  const faltan = [];
  for (const n of Object.values(flujo)) {
    if (!esObjeto(n) || !esObjeto(n.inputs) || !/Loader/.test(String(n.class_type))) continue;
    for (const [k, v] of Object.entries(n.inputs)) {
      // `_name` con o sin número: `clip_name1`…`3` de DualCLIPLoader y TripleCLIPLoader (ronda 2).
      if (!/_name\d*$/.test(k) || typeof v !== 'string' || !v || MARCADOR.test(v)) continue;
      const deClase = Object.hasOwn(LISTA_DE_INPUT, n.class_type) && Object.hasOwn(LISTA_DE_INPUT[n.class_type], k) ? LISTA_DE_INPUT[n.class_type][k] : null;
      const listas = (deClase ? [deClase] : LISTAS_DE_ARCHIVOS).filter((l) => Array.isArray(catalogo[l]));
      if (!listas.length) continue;
      if (!listas.some((l) => perfiles.enLista(catalogo[l], v)) && !faltan.includes(v)) faltan.push(v);
    }
  }
  return faltan;
}

module.exports = {
  NOMBRE_AMPLIAR, plantillaAmpliar, NOMBRE_RESTAURAR, NOMBRE_REPARAR, HUECOS_REPARAR, plantillaRestaurar, plantillaReparar, DENY, DIR_PLANTILLAS, TOPE_FLUJO, CASOS_PROPIOS, COMUNES, DEL_CASO, ENTEROS, DECIMALES, MAX_HUECOS,
  marcadoresDe, esPlantilla, formaDeFlujo, formaDeGrafo, rutaDeFicha, salidasDe, cargasDe, cargaCoincide, inyectados, inyectaModelo, validarFicha, leerFlujo,
  plantillaDe, flujoPropio, resolverFlujo, PLANTILLAS_TALLER, resolverPlantillaTaller, puentear, marcadorFaltante, aplicarMarcadores, ramaDeMascara, faltantes,
  TOPE_FLUJOS, TOPE_NODOS_DE_TEXTO, formaDePara, resumenDeGrafo, validarPropia, nodosDeTexto, flujoDePropia, agregarHuecos, familiaDe, literalesFaltantes
};
