'use strict';

/**
 * FEAT-212 §2 y §3 — Los casos de una imagen: quién puede hacer cada uno ahora, la bajada y el ajuste al caso.
 *
 * `disponiblesDe` corre al empezar el trabajo y otra vez justo antes de generar.
 * `bajarCaso` es la única bajada; `ajustarAlCaso` corre después de cada una.
 */

const { limpiarSalida } = require('../almas/mediador.js');
const { enModoManual } = require('../motores/antigravity/modo.js');
const perfiles = require('./perfiles.js');
const flujos = require('./flujos.js');
const turbos = require('./turbo.js');

const { CASOS, PROPORCIONES } = perfiles;
/** El orden de la bajada, de lo más específico a lo más general. */
const BAJADA = Object.freeze(['edicion', 'retoque', 'variacion', 'nueva']);
/** Los casos que declara cada proveedor. */
const DECLARA = Object.freeze({ comfyui: CASOS, antigravity: ['nueva'], openai: ['nueva'], gemini: ['nueva'] });
/** Los proveedores que, por su forma, nunca generan: cableados pero no funcionales. */
const NO_IMPLEMENTADOS = Object.freeze(['openai', 'gemini']);
const TOPE_AGY = 900;
const MAX_NEGATIVO = 500;
const MAX_ZONA = 120;
const MAX_INSTRUCCION = 2000;
// FEAT-213 — Cuánto cambia una variación, y lo que le suma a la fuerza del perfil.
const CAMBIOS = Object.freeze(['leve', 'medio', 'fuerte']);
const SUMA_FUERZA = Object.freeze({ leve: -0.15, medio: 0, fuerte: 0.2 });
const FUERZA_MIN = 0.1;
const FUERZA_MAX = 0.95;

/** FEAT-213 — La fuerza de una variación para ese cambio. `null`: la del perfil (una de 0 o 1 no se ajusta). */
function fuerzaDeCambio(cambio, fuerza) {
  if (!CAMBIOS.includes(cambio) || !Number.isFinite(fuerza) || fuerza < FUERZA_MIN || fuerza > FUERZA_MAX) return null;
  return Math.round(Math.min(FUERZA_MAX, Math.max(FUERZA_MIN, fuerza + SUMA_FUERZA[cambio])) * 100) / 100;
}

const declara = (proveedor, caso) => (DECLARA[proveedor] || []).includes(caso);

/**
 * FEAT-218 — ¿El caso usa `comfyui.modelo`? Nueva, variación y el retoque `crop-stitch`. Es la única condición de
 * dónde se puede elegir el modelo: edición y los retoques `fill` y `qwen` tienen el suyo (Kontext, Fill y el de edición).
 */
function usaModeloPrincipal(imagenes, caso) {
  if (caso === 'nueva' || caso === 'variacion') return true;
  return caso === 'retoque' && !['fill', 'qwen'].includes(imagenes.comfyui.retoque);
}

/** El modelo de ComfyUI de un caso, o `null`. FEAT-218 — `modelo` reemplaza a `comfyui.modelo` donde se usa. */
function modeloDeCaso(imagenes, caso, modelo = null) {
  const c = imagenes.comfyui;
  if (caso === 'edicion') return c.modelo_edicion || null;
  if (caso === 'retoque' && c.retoque === 'fill') return c.modelo_retoque || null;
  // FEAT-234 S4 (D1) — El retoque `qwen` usa el modelo de edición.
  if (caso === 'retoque' && c.retoque === 'qwen') return c.modelo_edicion || null;
  return modelo || c.modelo || null;
}

/** Lo que el modelo y su perfil ponen en los marcadores de carga. */
function valoresDeCarga(modelo, perfil) {
  const v = { modelo };
  if (perfil.carga.tipo === 'unet') v.unet = modelo;
  if (perfil.carga.clip1) v.clip_1 = perfil.carga.clip1;
  if (perfil.carga.clip2) v.clip_2 = perfil.carga.clip2;
  if (perfil.carga.vae) v.vae = perfil.carga.vae;
  return v;
}

/** Los mismos valores, con el nombre exacto que lista ComfyUI (si el catálogo los tiene): es lo que su combo acepta. */
function comoLosLista(valores, catalogo) {
  if (!catalogo) return valores;
  const de = { modelo: [...(catalogo.checkpoints || []), ...(catalogo.unets || [])], unet: catalogo.unets, clip_1: catalogo.clips, clip_2: catalogo.clips, vae: catalogo.vaes };
  return Object.fromEntries(Object.entries(valores).map(([k, v]) => [k, perfiles.enLista(de[k], v) || v]));
}

/**
 * FEAT-218 — ¿La LoRA va con ese modelo? Sin `modelos`, con todos los de su familia. Con `modelos`, solo con esos (y sin
 * saber el modelo, con ninguno).
 */
function loraVaCon(l, modelo) {
  if (!Array.isArray(l.modelos) || !l.modelos.length) return true;
  return typeof modelo === 'string' && l.modelos.some((m) => perfiles.mismoArchivo(m, modelo));
}

/** Los LoRAs activos de una familia de plantillas. FEAT-218 — Y que van con `modelo`, si la LoRA lo restringe. */
function lorasDe(imagenes, familia, modelo = null) {
  const c = imagenes.comfyui;
  if (c.loras_activos === false || !Array.isArray(c.loras)) return [];
  // FEAT-220 — Con su palabra clave, solo si tiene (sin la clave si no: la proyección de la consigna no cambia).
  // FEAT-284 (D8) — El LoRA Turbo nunca entra como uno común: va solo con su receta (`turbo.js`).
  return c.loras.filter((l) => l.activo && !turbos.esLoraTurbo(l.archivo) && l.familias.includes(familia) && loraVaCon(l, modelo)).map((l) => conPalabra({ clave: l.clave, archivo: l.archivo, fuerza: l.fuerza }, l.palabra));
}

/** FEAT-220 — `lora` con `palabra` si vale (`formaDePalabra`: también la de un preparado editado a mano); sin la clave si no. */
function conPalabra(lora, palabra) {
  return perfiles.formaDePalabra(palabra) === null ? { ...lora, palabra: palabra.trim() } : lora;
}

/**
 * FEAT-220 — Las palabras clave que entran al prompt con estas LoRAs: ninguna con `activas === false`; si no, la de cada
 * una, sin las etiquetas que el modo seguro saca y, en un perfil sin pesos (Flux, Kontext), sin pesos. Sin las vacías.
 */
function palabrasDe(loras, perfil, seguro = false, activas = true) {
  if (activas === false || !Array.isArray(loras)) return [];
  const q = perfil && perfil.prompt ? perfil.prompt : {};
  const s = seguro && q.seguro ? q.seguro : null;
  const salida = [];
  for (const l of loras) {
    if (!l || perfiles.formaDePalabra(l.palabra) !== null) continue;
    // Sin pesos también por etiqueta: `(a:1.2, b:1.3)` deja `a, b`, no `a:1.2, b`.
    let t = q.pesos === false ? perfiles.etiquetasDe(sinPesos(l.palabra)).map((e) => e.replace(/\s*:\s*-?(?:\d+(?:\.\d+)?|\.\d+)\s*$/, '')).join(', ') : l.palabra;
    if (s) t = perfiles.quitarEtiquetas(t, s.quitar);
    t = perfiles.unirEtiquetas(t);
    if (t && perfiles.clavesDe(t).some((k) => /[\p{L}\p{N}]/u.test(k))) salida.push(t);
  }
  return salida;
}

/** El tope del prompt de un caso: si el primero que puede es agy, como mucho 900. Nunca `null`. */
function topeDelPrompt(proveedores, perfil) {
  return proveedores[0] === 'antigravity' ? Math.min(TOPE_AGY, perfil.prompt.tope) : perfil.prompt.tope;
}

/**
 * Lo que ComfyUI puede con un caso, sin preguntarle: `{ puede, motivo, modelo, perfil, resuelto, faltan, faltanLoras, aviso }`.
 * Lo usan `disponiblesDe` y Probar.
 * FEAT-284 — `turbo`: la receta Turbo de Qwen (`turbo.turboDe`) o `null`.
 * FEAT-218 — `{ modelo }` reemplaza a `comfyui.modelo` en los casos que lo usan (`usaModeloPrincipal`); en los otros se
 * ignora.
 */
function estadoComfyui(imagenes, caso, catalogo = null, { modelo: elegido = null } = {}) {
  const c = imagenes.comfyui;
  const modelo = modeloDeCaso(imagenes, caso, elegido);
  const base = perfiles.perfilDe(imagenes, modelo || c.modelo, catalogo);
  const salida = { puede: false, motivo: null, modelo, perfil: base.perfil, cargaDelModelo: base.cargaDelModelo, aviso: base.aviso, fuente: base.fuente, resuelto: null, faltan: { nodos: [], archivos: [] }, faltanLoras: [], turbo: null };
  const no = (motivo) => ({ ...salida, motivo });
  if (caso === 'retoque' && (c.retoque === 'no' || c.mascara === 'no')) return no('el retoque está apagado');
  if (!modelo) return no('falta el modelo');
  salida.resuelto = flujos.resolverFlujo(imagenes, base.perfil, caso);
  if (!salida.resuelto.ok) return no(salida.resuelto.motivo);
  if (flujos.inyectaModelo(salida.resuelto.flujo) && base.cargaDelModelo !== base.perfil.carga.tipo) return no('la carga del modelo no coincide con el perfil');
  const f = flujos.faltantes(salida.resuelto, valoresDeCarga(modelo, base.perfil), catalogo, lorasDe(imagenes, base.perfil.plantillas, modelo).map((l) => l.archivo));
  salida.faltan = f.faltan;
  salida.faltanLoras = f.faltanLoras;
  if (f.faltan.archivos.length) return no(f.faltan.archivos.includes(modelo) ? 'falta el modelo' : 'falta un archivo del modelo');
  if (f.faltan.nodos.length) return no('faltan nodos de ComfyUI');
  return { ...salida, puede: true, turbo: turbos.turboDe({ imagenes, perfil: base.perfil, modelo, catalogo, caso, resuelto: salida.resuelto }) };
}

/**
 * Qué puede hacer cada caso ahora: `{ <caso>: { proveedores, afuera, modelo, perfil, huecos, loras, tope, motivo, resuelto } }`.
 * Un caso está disponible si `proveedores` no está vacía.
 * FEAT-218 — `modelo`: el de los casos que usan `comfyui.modelo` (el elegido por el refinador, o el de una repetición).
 */
function disponiblesDe(imagenes, { desdeFoto = false, catalogo = null, manual = enModoManual, modelo = null } = {}) {
  const salida = {};
  for (const caso of CASOS) {
    const e = estadoComfyui(imagenes, caso, catalogo, { modelo });
    const proveedores = [];
    const afuera = [];
    let motivo = null;
    if (caso !== 'nueva' && !desdeFoto) motivo = 'falta la foto';
    else {
      for (const id of imagenes.orden || []) {
        if (!declara(id, caso)) continue;
        if (NO_IMPLEMENTADOS.includes(id)) afuera.push({ proveedor: id, codigo: 'no-implementado' });
        else if (id === 'antigravity') { if (manual()) afuera.push({ proveedor: id, codigo: 'manual' }); else proveedores.push(id); } else if (e.puede) proveedores.push(id);
        else { afuera.push({ proveedor: id, codigo: 'no-disponible' }); motivo = e.motivo; }
      }
      if (proveedores.length) motivo = null;
      else if (!motivo) motivo = 'ningún proveedor puede hacerlo';
    }
    const conComfy = proveedores.includes('comfyui');
    const turbo = conComfy ? e.turbo : null;
    salida[caso] = {
      // FEAT-284 (D7) — Turbo ocupa un hueco: se ofrece uno menos. `resuelto.huecos` no cambia.
      proveedores, afuera, modelo: e.modelo, perfil: e.perfil, turbo, huecos: conComfy ? e.resuelto.huecos.length - (turbo ? 1 : 0) : 0,
      loras: conComfy && e.resuelto.huecos.length ? lorasDe(imagenes, e.perfil.plantillas, e.modelo) : [],
      // FEAT-222 — Las del modelo aunque el flujo de siempre no tenga huecos: las usa una propia elegida, que sí los tiene.
      lorasModelo: conComfy ? lorasDe(imagenes, e.perfil.plantillas, e.modelo) : [],
      tope: topeDelPrompt(proveedores, e.perfil), motivo, resuelto: conComfy ? e.resuelto : null,
      // FEAT-216 — Con ComfyUI: lo que el sistema agrega al prompt (la consigna se lo dice al refinador). Sin ComfyUI
      // nadie lo agrega.
      seguro: conComfy && perfiles.seguroActivo(imagenes, e.perfil)
    };
  }
  return salida;
}

const estaDisponible = (disponibles, caso) => Boolean(disponibles[caso] && disponibles[caso].proveedores.length);

/** FEAT-218 — Hasta cuántos candidatos lleva la consigna. */
const MAX_CANDIDATOS = 4;

/** FEAT-218 — La clave con que el refinador ve un modelo: el archivo sin carpeta ni extensión, en minúsculas. */
const claveDeModelo = (archivo) => String(archivo).replace(/^.*[\\/]/, '').replace(/\.(safetensors|ckpt|pt|bin|gguf|sft)$/i, '').toLowerCase();

/**
 * FEAT-218 — Los modelos entre los que elige el refinador, o `null` si no elige.
 * Elige con `comfyui.modelo_automatico` prendido y al menos 2 candidatos que puedan un mismo caso de los que usan
 * `comfyui.modelo`. `puede` de cada uno: esos casos en los que ComfyUI es el primero de los `proveedores` de sus
 * `disponibles` (respeta la foto y el orden). Un candidato que no puede nada no vuelve.
 * `[{ clave, archivo, para, disponibles, puede }]`.
 */
function candidatosDe(imagenes, { desdeFoto = false, catalogo = null, manual = enModoManual } = {}) {
  const c = imagenes.comfyui;
  if (c.modelo_automatico === false || !Array.isArray(c.candidatos) || c.candidatos.length < 2) return null;
  const usadas = new Set();
  const salida = [];
  for (const cand of c.candidatos.slice(0, MAX_CANDIDATOS)) {
    const disponibles = disponiblesDe(imagenes, { desdeFoto, catalogo, manual, modelo: cand.archivo });
    // ComfyUI tiene que ir primero en el caso: si va otro (agy), el modelo no se usaría.
    const puede = CASOS.filter((k) => usaModeloPrincipal(imagenes, k) && disponibles[k].proveedores[0] === 'comfyui');
    if (!puede.length) continue;
    const raiz = claveDeModelo(cand.archivo);
    let clave = raiz;
    for (let n = 2; usadas.has(clave); n++) clave = `${raiz}-${n}`;
    usadas.add(clave);
    salida.push({ clave, archivo: cand.archivo, para: cand.para, disponibles, puede });
  }
  const algunoEnComun = CASOS.some((k) => salida.filter((x) => x.puede.includes(k)).length >= 2);
  return algunoEnComun ? salida : null;
}

/**
 * La única bajada: desde el caso pedido hacia abajo, salta lo no disponible y lo que no tiene su campo. `null` si no queda nada.
 * FEAT-213 — Con `base` (la imagen tiene que partir de una foto) nunca da `nueva`: un `nueva` sube a `variacion`.
 */
function bajarCaso(caso, disponibles, { zona = '', instruccion = '', prompt = '' } = {}, { base = false } = {}) {
  if (base && caso === 'nueva') caso = 'variacion';
  const desde = BAJADA.indexOf(caso);
  if (desde < 0) return null;
  for (const c of BAJADA.slice(desde)) {
    if (!estaDisponible(disponibles, c) || (base && c === 'nueva')) continue;
    if (c === 'retoque' && !zona) continue;
    if (c === 'edicion' && !instruccion && !prompt) continue;
    return c;
  }
  return null;
}

/**
 * FEAT-231 (D5 y D10) — Por dónde sigue el caso del clasificador cuando no está disponible, antes de refinar. No es
 * `BAJADA`: una edición sin su flujo va directo a variación (sin `zona`, un retoque tendría que inventar la parte) y un
 * retoque sin su flujo sube a edición (Qwen hace cualquier retoque; una variación no conserva la imagen).
 */
const SIGUE_A = Object.freeze({
  edicion: ['edicion', 'variacion', 'nueva'],
  retoque: ['retoque', 'edicion', 'variacion', 'nueva'],
  variacion: ['variacion', 'nueva'],
  nueva: ['nueva']
});

/**
 * FEAT-231 (D5) — El caso que corre, solo por disponibilidad: `bajarCaso` sin mirar `zona`, `instruccion` ni `prompt`, que
 * todavía no existen. Con `base`, `nueva` sube a `variacion` y nunca se da. `null` si no queda ninguno.
 */
function bajarPorDisponibilidad(caso, disponibles, { base = false } = {}) {
  if (base && caso === 'nueva') caso = 'variacion';
  for (const c of SIGUE_A[caso] || []) {
    if (base && c === 'nueva') continue;
    if (estaDisponible(disponibles, c)) return c;
  }
  return null;
}

/**
 * FEAT-231 (D5) — Lo mismo, en el fijo y en cada candidato: gana el que queda más cerca del pedido (el primero en
 * `SIGUE_A[caso]`; con el retoque que sube a edición, «el más alto en `BAJADA`» elegiría la edición sobre el retoque de un
 * candidato).
 */
function casoQueCorre(caso, disponibles, candidatos = null, { base = false } = {}) {
  const orden = SIGUE_A[base && caso === 'nueva' ? 'variacion' : caso] || [];
  let mejor = null;
  for (const d of [disponibles, ...(Array.isArray(candidatos) ? candidatos.map((c) => c.disponibles) : [])]) {
    const k = d ? bajarPorDisponibilidad(caso, d, { base }) : null;
    if (k && (mejor === null || orden.indexOf(k) < orden.indexOf(mejor))) mejor = k;
  }
  return mejor;
}

/** Saca la sintaxis de pesos: `(red hat:1.2)` queda `red hat`. */
function sinPesos(texto) {
  let t = String(texto || '');
  for (let i = 0; i < 5; i++) {
    const n = t.replace(/\(([^()]+?):\s*\d+(?:\.\d+)?\)/g, '$1');
    if (n === t) break;
    t = n;
  }
  return t;
}

const limpio = (v, max) => limpiarSalida(typeof v === 'string' ? v : '', max).texto;

/**
 * FEAT-285 (D4) — ¿Un retoque al que le salió mal la máscara se puede rehacer como edición? Solo con Qwen en los dos casos, donde
 * el prompt del retoque ya es una instrucción (el de SDXL y el de Fill describen la parte), y si la edición la hace ComfyUI.
 */
function puedeRehacerse(caso, disponibles) {
  const { retoque: de, edicion: a } = disponibles;
  const qwen = (d) => Boolean(d && d.proveedores.includes('comfyui') && d.perfil && d.perfil.plantillas === 'qwen-image');
  return caso === 'retoque' && qwen(de) && qwen(a);
}

/**
 * FEAT-285 (D6) — La instrucción de un retoque, para toda la foto: su prompt nunca dice dónde está la parte (el modelo veía solo
 * el recorte), así que la nombra la zona.
 */
function instruccionDeRetoque(zona, prompt) {
  const punto = (t) => (/[.!?]$/.test(t) ? t : `${t}.`);
  return `Change only ${punto(zona)} ${punto(prompt)} Keep everything else in the image exactly the same.`.slice(0, MAX_INSTRUCCION);
}

/** El refinado, limpio para el caso que quedó. `null` si se quedó sin prompt. */
function ajustarAlCaso(r, caso, d) {
  const { prompt: reglas } = d.perfil;
  const pesos = (t) => (reglas.pesos ? t : sinPesos(t));
  let instruccion = pesos(limpio(r.instruccion, MAX_INSTRUCCION));
  let prompt = pesos(limpio(r.prompt, 2000)) || instruccion;
  if (caso === 'edicion') instruccion = (instruccion || prompt).slice(0, MAX_INSTRUCCION);
  // FEAT-216 — Lo que el sistema agrega no cuenta para el tope: un prompt ya compuesto (el del taller) lo pierde acá y
  // `componerPrompt` lo vuelve a poner.
  // FEAT-226 — Cortado en el último separador que entra, no a mitad de palabra; si cortó, cuánto (solo para el registro).
  const completo = perfiles.sinFijas(d.perfil, prompt, d.seguro);
  prompt = cortarPrompt(completo, d.tope, reglas.estilo);
  if (!prompt) return null;
  const cortado = prompt.length < completo.length ? { promptCortado: { de: completo.length, a: prompt.length } } : {};
  // FEAT-234 (S3, D3) — Un retoque que la cola bajó a otro caso vuelve al negativo que había escrito el refinador: el del
  // perfil es solo para el retoque.
  const propio = limpio(caso !== 'retoque' && r.negativoRefinador ? r.negativoRefinador : r.negativo, MAX_NEGATIVO);
  // FEAT-284 (D9) — Con Turbo (CFG 1) el negativo no tiene efecto.
  const negativo = reglas.negativo === 'no' || d.turbo ? '' : propio || reglas.negativoPorDefecto;
  const pedidas = (Array.isArray(r.loras) ? r.loras : []).map((l) => (typeof l === 'string' ? l : l && l.clave)).filter((l) => typeof l === 'string');
  const loras = [];
  for (const clave of pedidas) {
    // FEAT-222 — Sin distinguir mayúsculas, tildes ni espacios: «micro detalles» es «Micro detalles» (la exacta primero).
    const l = perfiles.buscarLora(d.loras, clave);
    if (l && !loras.includes(l) && loras.length < Math.min(d.huecos, flujos.MAX_HUECOS)) loras.push(l);
  }
  // FEAT-213 — La fuerza de una variación, según cuánto cambia. Una que ya viene (se repite, o ya pasó por acá) se respeta.
  let fuerza = null;
  if (caso === 'variacion' && CAMBIOS.includes(r.cambio)) {
    fuerza = Number.isFinite(r.fuerza) && r.fuerza >= 0 && r.fuerza <= 1 ? r.fuerza : fuerzaDeCambio(r.cambio, d.perfil.muestreo.fuerza);
  }
  return {
    prompt, negativo, proporcion: PROPORCIONES.includes(r.proporcion) ? r.proporcion : '1:1',
    zona: caso === 'retoque' ? limpio(r.zona, MAX_ZONA) : '', instruccion: caso === 'edicion' ? instruccion : '', loras,
    cambio: fuerza === null ? null : r.cambio, fuerza, ...cortado
  };
}

/**
 * FEAT-226 — El prompt hasta `tope`, cortado en el último separador que entra: `,` en un perfil de etiquetas (no parte una
 * etiqueta); `.`, `,` o un espacio en uno de prosa. Sin separador en la segunda mitad, en seco, como antes.
 */
function cortarPrompt(texto, tope, estilo) {
  const t = String(texto || '');
  if (t.length <= tope) return t;
  const cabe = t.slice(0, tope + 1);
  const seps = estilo === 'etiquetas' ? [','] : ['.', ',', ' '];
  const i = Math.max(...seps.map((s) => cabe.lastIndexOf(s)));
  if (i <= tope / 2) return t.slice(0, tope);
  // El punto queda (cierra la oración) si entra; la coma o el espacio, no. Nunca pasa el tope (auditoría b8f9ac, F1).
  return t.slice(0, t[i] === '.' && i < tope ? i + 1 : i).replace(/[\s,;:]+$/, '');
}

/** El prompt para agy cuando es el respaldo: hasta 900, en el último límite de palabra. */
function recortarParaAgy(prompt) {
  const t = String(prompt || '');
  if (t.length <= TOPE_AGY) return t;
  const corte = t.slice(0, TOPE_AGY + 1).lastIndexOf(' ');
  return t.slice(0, corte > TOPE_AGY / 2 ? corte : TOPE_AGY);
}


// ---------------------------------------------------------------- FEAT-221: los flujos que puede elegir el refinador

/** El modelo fijo entre los `compatibles` de un flujo: con `/`, que `claveDeModelo` nunca da (no choca con un candidato). */
const FIJO = '/fijo';

/**
 * ¿El modelo sirve para el flujo elegido (`resuelto` de `flujos.flujoDePropia`)? `{ ok }` o `{ ok: false, motivo }`. Las
 * cuatro condiciones del §4: la misma familia; la carga del perfil y la del modelo son las del loader del flujo; el negativo,
 * si el perfil lo agrega siempre (o con el modo seguro); y que el modelo pueda hacer una `nueva` con ComfyUI primero
 * (`puedeNueva`, si quien llama ya lo sabe). Además, lo que el catálogo no tiene.
 */
function compatibleCon(imagenes, modelo, resuelto, catalogo = null, { puedeNueva = null, manual = enModoManual } = {}) {
  const no = (motivo) => ({ ok: false, motivo });
  if (typeof modelo !== 'string' || !modelo || !resuelto || !resuelto.ok || !resuelto.elegido) return no('no hay flujo o modelo');
  const familia = flujos.familiaDe(imagenes, resuelto.literal, resuelto.tipo, catalogo);
  if (!familia) return no('el loader del flujo no coincide con su perfil');
  // Sin catálogo, que el nombre no decida la carga (un checkpoint flux-fp8 en «otra versión»).
  const base = perfiles.perfilDe(imagenes, modelo, catalogo, { cargaSugerida: resuelto.tipo });
  const p = base.perfil;
  if (p.plantillas !== familia) return no('es de otra familia');
  if (p.carga.tipo !== resuelto.tipo || base.cargaDelModelo !== p.carga.tipo) return no('la carga del modelo no es la del flujo');
  const q = p.prompt || {};
  const conNegativo = q.negativo !== 'no' && (Boolean(q.negativoFijo) || (perfiles.seguroActivo(imagenes, p) && Boolean(q.seguro && q.seguro.negativo)));
  if (conNegativo && !resuelto.marcadores.includes('negativo')) return no('el perfil agrega un negativo y el flujo no tiene');
  const nueva = puedeNueva !== null ? puedeNueva : disponiblesDe(imagenes, { catalogo, manual, modelo }).nueva.proveedores[0] === 'comfyui';
  if (!nueva) return no('el modelo no hace imágenes nuevas con ComfyUI');
  const f = flujos.faltantes(resuelto, valoresDeCarga(modelo, p), catalogo);
  if (f.faltan.archivos.length) return no('falta el modelo en ComfyUI');
  if (f.faltan.nodos.length) return no('faltan nodos de ComfyUI');
  if (flujos.literalesFaltantes(resuelto.flujo, catalogo).length) return no('falta un archivo del flujo en ComfyUI');
  return { ok: true };
}

/**
 * Los flujos que se le ofrecen al refinador, una vez por trabajo: `[{ clave: 'w1'…, ref, nombre, para, resuelto, compatibles }]`.
 * `compatibles`: las claves de los candidatos que sirven y, si el fijo también sirve, `FIJO` (al final). Vacío con
 * `flujo_automatico` apagado, en «que lo prepare el alma» (`destino: 'taller'`) o con la base fija (nunca sale una nueva).
 * `elegibles`: lo que da `taller.flujosElegibles()`. `log` recibe por qué se salta cada uno.
 */
function elegiblesDe({ elegibles = [], imagenes, catalogo = null, candidatos = null, modeloFijo = null, disponibles = null, base = null, destino = null, log = () => {} } = {}) {
  if (!imagenes || imagenes.comfyui.flujo_automatico === false || destino === 'taller' || base === 'fija') return [];
  if (!Array.isArray(elegibles) || !elegibles.length) return [];
  const fijoNueva = Boolean(modeloFijo && disponibles && disponibles.nueva && disponibles.nueva.proveedores[0] === 'comfyui');
  const salida = [];
  for (const e of elegibles.slice(0, flujos.TOPE_FLUJOS)) {
    if (!e || typeof e.ref !== 'string') continue;
    const nombre = String(e.nombre || '').slice(0, 80);
    const conLoras = e.conLoras !== false;
    const resuelto = flujos.flujoDePropia(e.grafo, e.marcas || null, nombre, { conLoras });
    if (!resuelto.ok) { log(`el flujo "${nombre}" no se ofrece: ${resuelto.motivo}`); continue; }
    const faltan = flujos.literalesFaltantes(resuelto.flujo, catalogo);
    if (faltan.length) { log(`el flujo "${nombre}" no se ofrece: ComfyUI no tiene ${faltan.length === 1 ? 'un archivo' : `${faltan.length} archivos`} que usa`); continue; }
    const compatibles = [];
    for (const c of Array.isArray(candidatos) ? candidatos : []) {
      if (c.puede.includes('nueva') && compatibleCon(imagenes, c.archivo, resuelto, catalogo, { puedeNueva: true }).ok) compatibles.push(c.clave);
    }
    // Detalle 6 — El fijo también cuenta cuando hay candidatos.
    if (fijoNueva && compatibleCon(imagenes, modeloFijo, resuelto, catalogo, { puedeNueva: true }).ok) compatibles.push(FIJO);
    if (!compatibles.length) { log(`el flujo "${nombre}" no se ofrece: ningún modelo sirve para él`); continue; }
    salida.push({ clave: `w${salida.length + 1}`, ref: e.ref, nombre, para: String(e.para || '').slice(0, 200), compatibles, conLoras });
  }
  return salida;
}
module.exports = {
  CASOS, PROPORCIONES, CAMBIOS, fuerzaDeCambio, BAJADA, DECLARA, NO_IMPLEMENTADOS, TOPE_AGY, MAX_NEGATIVO, MAX_ZONA, MAX_INSTRUCCION,
  declara, modeloDeCaso, valoresDeCarga, comoLosLista, lorasDe, topeDelPrompt, estadoComfyui, disponiblesDe, estaDisponible, bajarCaso, SIGUE_A, bajarPorDisponibilidad, casoQueCorre, sinPesos, puedeRehacerse, instruccionDeRetoque, ajustarAlCaso, cortarPrompt, recortarParaAgy,
  MAX_CANDIDATOS, usaModeloPrincipal, loraVaCon, claveDeModelo, candidatosDe, conPalabra, palabrasDe,
  compatibleCon, elegiblesDe, FIJO
};
