'use strict';

/**
 * FEAT-212 §1 — Los perfiles de modelo: cómo se usa una familia (prompting, muestreo, medidas, carga y casos).
 *
 * Los del plugin están en `perfiles/*.json`; los propios, enteros, en
 * `imagenes.perfiles_propios`. No hay fusión: lo que se guarda es lo que se usa.
 * `perfilDe` es la única que decide qué perfil usa un modelo.
 */

const fs = require('node:fs');
const path = require('node:path');

// FEAT-235 — anima: Anima (CircleStone Labs, sobre Cosmos-Predict2), carga unet con un codificador (Qwen3 0.6B).
const FAMILIAS = Object.freeze(['sdxl', 'flux', 'flux-fp8', 'flux-fill', 'flux-kontext', 'qwen-image', 'anima']);
/** La carga de las plantillas que trae el plugin, por familia. */
const CARGA_DE_FAMILIA = Object.freeze({ sdxl: 'checkpoint', 'flux-fp8': 'checkpoint', flux: 'unet', 'flux-fill': 'unet', 'flux-kontext': 'unet', 'qwen-image': 'unet', anima: 'unet' });
/** FEAT-224 — Los codificadores que pide la carga `unet` de cada familia: Flux usa dos (DualCLIPLoader), Qwen uno (CLIPLoader). */
const CLIPS_DE_FAMILIA = Object.freeze({ flux: Object.freeze(['clip1', 'clip2']), 'flux-fill': Object.freeze(['clip1', 'clip2']), 'flux-kontext': Object.freeze(['clip1', 'clip2']), 'qwen-image': Object.freeze(['clip1']), anima: Object.freeze(['clip1']) });
const CASOS = Object.freeze(['nueva', 'variacion', 'retoque', 'edicion']);
const PROPORCIONES = Object.freeze(['1:1', '3:4', '4:3', '16:9', '9:16']);
// FEAT-235 (D4) — mixto: unas etiquetas y después oraciones (Anima). El texto del refinador no pasa por `unirEtiquetas`.
const ESTILOS = Object.freeze(['etiquetas', 'natural', 'instruccion', 'mixto']);
const NEGATIVOS = Object.freeze(['si', 'no', 'opcional']);
const RESERVADAS = Object.freeze(['__proto__', 'constructor', 'prototype']);
const RE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_PROPIOS = 20;
const FUERZA_RETOQUE = 0.9;
const MAX_FIJO = 300;
const MAX_SEGURO = 200;
// FEAT-218 — La segunda pasada (hires): los topes de sus números.
const HIRES_ESCALA = Object.freeze({ min: 1.25, max: 2 });
// FEAT-218 S1.1 — Los métodos de LatentUpscaleBy (ComfyUI, nodes.py), y el de siempre.
const METODOS_LATENTE = Object.freeze(['nearest-exact', 'bilinear', 'area', 'bicubic', 'bislerp']);
const METODO_LATENTE = 'nearest-exact';
const HIRES_FUERZA = Object.freeze({ min: 0.2, max: 0.8 });
const CONTROLES = /[\u0000-\u001f\u007f-\u009f]/;
// Las reglas llevan saltos de línea.
const CONTROLES_TEXTO = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

const esObjeto = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const tiene = (o, k) => Object.hasOwn(o, k);

/** Un nombre de archivo de ComfyUI (un modelo, un LoRA, un CLIP): relativo, sin `..`. `null` si vale, o el motivo. */
function formaDeArchivo(v, max = 200) {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > max || CONTROLES.test(v)) return `tiene que ser un nombre de archivo (hasta ${max} caracteres)`;
  const r = v.trim();
  if (r.startsWith('\\') || r.startsWith('/') || /^[A-Za-z]:/.test(r)) return 'tiene que ser relativo a la carpeta de modelos de ComfyUI';
  if (r.split(/[\\/]/).includes('..')) return 'no puede tener ..';
  return null;
}

/** Valida un perfil entero. `{ ok, perfil }` (con las claves conocidas, en orden) o `{ ok: false, campo, motivo }`. */
function validarPerfil(id, p) {
  const mal = (campo, motivo) => ({ ok: false, campo, motivo });
  if (typeof id !== 'string' || !RE_ID.test(id) || RESERVADAS.includes(id)) return mal('id', 'el id va con minúsculas, números y guiones (hasta 40)');
  if (!esObjeto(p)) return mal('', 'tiene que ser un objeto');
  const raiz = ['id', 'nombre', 'plantillas', 'carga', 'prompt', 'muestreo', 'medidas', 'casos'];
  for (const k of Object.keys(p)) if (!raiz.includes(k)) return mal(k, 'no está permitido');
  if (typeof p.nombre !== 'string' || !p.nombre.trim() || p.nombre.trim().length > 40 || CONTROLES.test(p.nombre)) return mal('nombre', 'tiene que tener de 1 a 40 caracteres');
  if (!FAMILIAS.includes(p.plantillas)) return mal('plantillas', `tiene que ser ${FAMILIAS.join(', ')}`);
  const esFlux = p.plantillas.startsWith('flux');

  if (!esObjeto(p.carga)) return mal('carga', 'tiene que ser un objeto { tipo }');
  if (p.carga.tipo !== 'checkpoint' && p.carga.tipo !== 'unet') return mal('carga.tipo', 'tiene que ser checkpoint o unet');
  const permitidasCarga = p.carga.tipo === 'unet' ? ['tipo', 'clip1', 'clip2', 'vae'] : ['tipo'];
  for (const k of Object.keys(p.carga)) if (!permitidasCarga.includes(k)) return mal(`carga.${k}`, 'no está permitido en esta carga');
  const carga = { tipo: p.carga.tipo };
  for (const k of ['clip1', 'clip2', 'vae']) {
    if (p.carga[k] === undefined || p.carga[k] === null || p.carga[k] === '') continue;
    const m = formaDeArchivo(p.carga[k]);
    if (m) return mal(`carga.${k}`, m);
    carga[k] = p.carga[k].trim();
  }

  const q = p.prompt;
  if (!esObjeto(q)) return mal('prompt', 'tiene que ser un objeto');
  for (const k of Object.keys(q)) if (!['estilo', 'reglas', 'tope', 'negativo', 'negativoPorDefecto', 'pesos', 'prefijo', 'negativoFijo', 'seguro'].includes(k)) return mal(`prompt.${k}`, 'no está permitido');
  if (!ESTILOS.includes(q.estilo)) return mal('prompt.estilo', `tiene que ser ${ESTILOS.join(', ')}`);
  if (typeof q.reglas !== 'string' || q.reglas.length > 4000 || CONTROLES_TEXTO.test(q.reglas)) return mal('prompt.reglas', 'tiene que ser un texto de hasta 4000 caracteres');
  if (!Number.isInteger(q.tope) || q.tope < 100 || q.tope > 2000) return mal('prompt.tope', 'tiene que ser un entero de 100 a 2000');
  if (!NEGATIVOS.includes(q.negativo)) return mal('prompt.negativo', `tiene que ser ${NEGATIVOS.join(', ')}`);
  if (typeof q.negativoPorDefecto !== 'string' || q.negativoPorDefecto.length > 500 || CONTROLES_TEXTO.test(q.negativoPorDefecto)) return mal('prompt.negativoPorDefecto', 'tiene que ser un texto de hasta 500 caracteres');
  if (typeof q.pesos !== 'boolean') return mal('prompt.pesos', 'tiene que ser true o false');
  // FEAT-216 — Lo que el sistema agrega siempre (no lo escribe el refinador ni cuenta para el tope).
  const fijo = (k) => {
    const v = q[k] === undefined || q[k] === null ? '' : q[k];
    if (typeof v !== 'string' || v.length > MAX_FIJO || CONTROLES.test(v)) return { mal: mal(`prompt.${k}`, `tiene que ser un texto de una línea de hasta ${MAX_FIJO} caracteres`) };
    return { v: v.trim() };
  };
  const prefijo = fijo('prefijo');
  if (prefijo.mal) return prefijo.mal;
  const negativoFijo = fijo('negativoFijo');
  if (negativoFijo.mal) return negativoFijo.mal;
  // FEAT-216 — «Solo contenido seguro»: qué agrega al prompt y al negativo, y qué etiquetas de rating saca de lo del refinador.
  let seguro = null;
  if (q.seguro !== undefined && q.seguro !== null) {
    if (!esObjeto(q.seguro)) return mal('prompt.seguro', 'tiene que ser un objeto { positivo, negativo, quitar } o null');
    for (const k of Object.keys(q.seguro)) if (!['positivo', 'negativo', 'quitar'].includes(k)) return mal(`prompt.seguro.${k}`, 'no está permitido');
    seguro = {};
    for (const k of ['positivo', 'negativo', 'quitar']) {
      const v = q.seguro[k] === undefined || q.seguro[k] === null ? '' : q.seguro[k];
      if (typeof v !== 'string' || v.length > MAX_SEGURO || CONTROLES.test(v)) return mal(`prompt.seguro.${k}`, `tiene que ser un texto de una línea de hasta ${MAX_SEGURO} caracteres`);
      seguro[k] = v.trim();
    }
    if (!seguro.positivo && !seguro.negativo && !seguro.quitar) return mal('prompt.seguro', 'tiene que tener al menos una etiqueta');
  }

  const s = p.muestreo;
  if (!esObjeto(s)) return mal('muestreo', 'tiene que ser un objeto');
  for (const k of Object.keys(s)) if (!['pasos', 'cfg', 'guia', 'sampler', 'scheduler', 'fuerza', 'fuerzaRetoque', 'hires'].includes(k)) return mal(`muestreo.${k}`, 'no está permitido');
  if (!Number.isInteger(s.pasos) || s.pasos < 1 || s.pasos > 150) return mal('muestreo.pasos', 'tiene que ser un entero de 1 a 150');
  if (!Number.isFinite(s.cfg) || s.cfg < 0 || s.cfg > 30) return mal('muestreo.cfg', 'tiene que ser un número de 0 a 30');
  const guia = s.guia === undefined ? null : s.guia;
  if (guia !== null && (!Number.isFinite(guia) || guia < 0 || guia > 30)) return mal('muestreo.guia', 'tiene que ser un número de 0 a 30, o null');
  if (esFlux && guia === null) return mal('muestreo.guia', 'un perfil de Flux necesita la guía');
  for (const k of ['sampler', 'scheduler']) {
    if (typeof s[k] !== 'string' || !s[k].trim() || s[k].trim().length > 40 || CONTROLES.test(s[k])) return mal(`muestreo.${k}`, 'tiene que ser un nombre de hasta 40 caracteres');
  }
  if (!Number.isFinite(s.fuerza) || s.fuerza < 0 || s.fuerza > 1) return mal('muestreo.fuerza', 'tiene que ser un número de 0 a 1');
  // Repintar una zona pide más fuerza que variar la foto entera (con 0,6 casi no cambia).
  const fuerzaRetoque = s.fuerzaRetoque === undefined ? FUERZA_RETOQUE : s.fuerzaRetoque;
  if (!Number.isFinite(fuerzaRetoque) || fuerzaRetoque < 0 || fuerzaRetoque > 1) return mal('muestreo.fuerzaRetoque', 'tiene que ser un número de 0 a 1');
  // FEAT-218 — La segunda pasada: opcional y solo en la familia sdxl (sus plantillas son las que la tienen).
  let hires = null;
  if (s.hires !== undefined && s.hires !== null) {
    const h = s.hires;
    if (!esObjeto(h)) return mal('muestreo.hires', 'tiene que ser un objeto { escala, fuerza, pasos, metodo? } o null');
    for (const k of Object.keys(h)) if (!['escala', 'fuerza', 'pasos', 'metodo'].includes(k)) return mal(`muestreo.hires.${k}`, 'no está permitido');
    if (p.plantillas !== 'sdxl') return mal('muestreo.hires', 'solo los perfiles de la familia sdxl tienen la segunda pasada');
    if (!Number.isFinite(h.escala) || h.escala < HIRES_ESCALA.min || h.escala > HIRES_ESCALA.max) return mal('muestreo.hires.escala', `tiene que ser un número de ${HIRES_ESCALA.min} a ${HIRES_ESCALA.max}`);
    if (!Number.isFinite(h.fuerza) || h.fuerza < HIRES_FUERZA.min || h.fuerza > HIRES_FUERZA.max) return mal('muestreo.hires.fuerza', `tiene que ser un número de ${HIRES_FUERZA.min} a ${HIRES_FUERZA.max}`);
    if (!Number.isInteger(h.pasos) || h.pasos < 1 || h.pasos > 150) return mal('muestreo.hires.pasos', 'tiene que ser un entero de 1 a 150');
    // FEAT-218 S1.1 — El método del latente: opcional (sin él, nearest-exact), y se devuelve para que no se pierda al guardar.
    if (h.metodo !== undefined && !METODOS_LATENTE.includes(h.metodo)) return mal('muestreo.hires.metodo', `tiene que ser uno de ${METODOS_LATENTE.join(', ')}`);
    hires = { escala: h.escala, fuerza: h.fuerza, pasos: h.pasos, ...(h.metodo !== undefined ? { metodo: h.metodo } : {}) };
  }

  if (!esObjeto(p.medidas)) return mal('medidas', 'tiene que ser un objeto');
  for (const k of Object.keys(p.medidas)) if (!PROPORCIONES.includes(k)) return mal(`medidas.${k}`, 'no es una proporción');
  const medidas = [];
  for (const k of PROPORCIONES) {
    const m = tiene(p.medidas, k) ? p.medidas[k] : undefined;
    if (!Array.isArray(m) || m.length !== 2) return mal(`medidas.${k}`, 'tiene que ser [ancho, alto]');
    if (!m.every((x) => Number.isInteger(x) && x >= 256 && x <= 2048 && x % 64 === 0)) return mal(`medidas.${k}`, 'cada lado va de 256 a 2048, en múltiplos de 64');
    if (m[0] * m[1] > 2_500_000) return mal(`medidas.${k}`, 'el área máxima es 2,5 megapíxeles');
    medidas.push([k, [m[0], m[1]]]);
  }

  if (!Array.isArray(p.casos) || !p.casos.length || !p.casos.every((c) => CASOS.includes(c)) || new Set(p.casos).size !== p.casos.length) return mal('casos', `tiene que ser una lista sin repetidos de ${CASOS.join(', ')}`);

  return {
    ok: true,
    perfil: {
      id, nombre: p.nombre.trim(), plantillas: p.plantillas, carga,
      prompt: { estilo: q.estilo, reglas: q.reglas, tope: q.tope, negativo: q.negativo, negativoPorDefecto: q.negativoPorDefecto, pesos: q.pesos, prefijo: prefijo.v, negativoFijo: negativoFijo.v, seguro },
      muestreo: { pasos: s.pasos, cfg: s.cfg, guia, sampler: s.sampler.trim(), scheduler: s.scheduler.trim(), fuerza: s.fuerza, fuerzaRetoque, ...(hires ? { hires } : {}) },
      medidas: Object.fromEntries(medidas), casos: CASOS.filter((c) => p.casos.includes(c))
    }
  };
}

const congelar = (o) => { for (const v of Object.values(o)) if (v && typeof v === 'object') congelar(v); return Object.freeze(o); };

/** Los perfiles que trae el plugin, en el orden en que los ofrece la pestaña. */
const PERFILES = new Map(['sdxl', 'sdxl-rapido', 'sdxl-pony', 'sdxl-illustrious', 'sdxl-anything', 'flux', 'flux-fp8', 'flux-fill', 'flux-kontext', 'qwen-image', 'anima'].map((id) => {
  const r = validarPerfil(id, JSON.parse(fs.readFileSync(path.join(__dirname, 'perfiles', `${id}.json`), 'utf8')));
  if (!r.ok) throw new Error(`El perfil ${id} del plugin no vale: ${r.campo} ${r.motivo}`);
  return [id, congelar(r.perfil)];
}));

const propiosDe = (imagenes) => (imagenes && esObjeto(imagenes.perfiles_propios) ? imagenes.perfiles_propios : {});

/** El perfil efectivo con ese id: el propio si existe; si no, el del plugin; si no, `null`. */
function perfil(imagenes, id) {
  const propios = propiosDe(imagenes);
  if (typeof id !== 'string' || !id) return null;
  if (tiene(propios, id)) return { ...propios[id], id };
  return PERFILES.get(id) || null;
}

/** Los perfiles efectivos con su origen: `plugin`, `propio` (id nuevo) o `copia` (uno propio con el id del plugin). */
function perfilesEfectivos(imagenes) {
  const propios = propiosDe(imagenes);
  const salida = [];
  for (const [id, p] of PERFILES) salida.push(tiene(propios, id) ? { ...propios[id], id, origen: 'copia' } : { ...p, origen: 'plugin' });
  for (const id of Object.keys(propios)) if (!PERFILES.has(id)) salida.push({ ...propios[id], id, origen: 'propio' });
  return salida;
}

/** El perfil del plugin que le da de partida a uno: el de su mismo id o, si el id es nuevo, el primero de su familia. */
function perfilDePartida(p) {
  if (PERFILES.has(p.id)) return PERFILES.get(p.id);
  return [...PERFILES.values()].find((x) => x.plantillas === p.plantillas) || PERFILES.get('sdxl');
}

/**
 * FEAT-235 (D2) — «anima» como palabra: anima-turbo-v1.2, Anima_base. No atrapa animagine, animate ni Anima Pencil XL (un
 * SDXL), con -, _, espacio o punto antes de «pencil». La misma para `idPorNombre` y `pareceUnet` (R1-F3).
 */
const RE_ANIMA = /(^|[^a-z])anima(?![-_ .]?pencil)([^a-z]|$)/i;

/** El id que le toca a un modelo solo por su nombre, dada su carga. */
function idPorNombre(modelo, carga) {
  const m = String(modelo || '').toLowerCase();
  // FEAT-235 — Antes de «turbo» (anima-turbo-v1.2). Anima se distribuye solo como unet: un checkpoint con «anima» en el
  // nombre o la carpeta es un SDXL y sigue con las reglas de siempre.
  if (carga !== 'checkpoint' && RE_ANIMA.test(m)) return 'anima';
  if (m.includes('kontext')) return 'flux-kontext';
  if (/(^|[^a-z])fill([^a-z]|$)/.test(m)) return 'flux-fill';
  if (m.includes('flux')) return carga === 'checkpoint' ? 'flux-fp8' : 'flux';
  // FEAT-224 — Antes de «turbo»: Qwen también tiene versión Turbo.
  if (m.includes('qwen')) return 'qwen-image';
  if (/lightning|turbo|hyper/.test(m)) return 'sdxl-rapido';
  // FEAT-216 — Las familias de anime: «pony» al principio de una palabra (ponyDiffusionV6XL, no ponytail), «illustrious»,
  // «noob» o la palabra «wai» (no waiting), y «anything».
  if (/(^|[^a-z])pony(?!tail)/.test(m)) return 'sdxl-pony';
  if (/illustrious|(^|[^a-z])noob|(^|[^a-z])wai([^a-z]|$)/.test(m)) return 'sdxl-illustrious';
  if (/(^|[^a-z])anything/.test(m)) return 'sdxl-anything';
  return 'sdxl';
}

// ---------------------------------------------------------------- FEAT-216: el prompt final

/** Un peso al final: `:1.2`, `: -0.5`, `:.8`, con espacios antes del cierre. */
const RE_PESO = /\s*:\s*-?(?:\d+(?:\.\d+)?|\.\d+)\s*$/;
/** Un peso suelto, sin paréntesis, lleva decimal: `nsfw:1.2` sí, `year:2024` o `re:0` no. */
const RE_PESO_SUELTO = /\s*:\s*-?(?:\d+\.\d+|\.\d+)\s*$/;

/** La forma con que se compara una etiqueta: sin peso ni paréntesis, en minúsculas, con «_» como espacio. */
function claveEtiqueta(etiqueta) {
  let t = String(etiqueta || '').trim();
  for (let i = 0; i < 5; i++) {
    let n = t;
    let envuelta = false;
    if (/^\(.*\)$/s.test(n)) { n = n.slice(1, -1); envuelta = true; } else if (/^\[.*\]$/s.test(n)) n = n.slice(1, -1);
    // El peso, envuelta o no: `nsfw:1.2` dentro de un grupo también es `nsfw`.
    n = n.replace(envuelta ? RE_PESO : RE_PESO_SUELTO, '').trim();
    if (n === t) break;
    t = n;
  }
  return t.toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
}

/** Las etiquetas de un texto separado por comas, sin vacías. Una coma dentro de paréntesis o corchetes no separa. */
function etiquetasDe(texto) {
  const salida = [];
  let prof = 0;
  let actual = '';
  for (const ch of String(texto || '')) {
    if (ch === '(' || ch === '[') prof++;
    else if ((ch === ')' || ch === ']') && prof > 0) prof--;
    if (ch === ',' && prof === 0) { salida.push(actual); actual = ''; } else actual += ch;
  }
  salida.push(actual);
  return salida.map((x) => x.trim()).filter(Boolean);
}

/**
 * Un grupo con peso, como `(masterpiece, best quality:1.2)`: sus etiquetas y cómo rearmarlo con las que queden. `null` si
 * la etiqueta no es un grupo (un solo paréntesis que la envuelve entera, con más de una etiqueta adentro).
 */
function grupoDe(e) {
  if (!/^\(.*\)$/s.test(e)) return null;
  let prof = 0;
  for (let i = 0; i < e.length - 1; i++) {
    if (e[i] === '(') prof++;
    else if (e[i] === ')') prof--;
    if (prof === 0) return null; // el primer paréntesis cierra antes del final: `(a) (b)`.
  }
  const adentro = e.slice(1, -1);
  const peso = (RE_PESO.exec(adentro) || [''])[0];
  const partes = etiquetasDe(peso ? adentro.slice(0, -peso.length) : adentro);
  if (partes.length < 2 && !(partes.length === 1 && grupoDe(partes[0]))) return null;
  // Si la que queda última ya trae su peso (`(nsfw:1.2, explicit:1.3)` sin `explicit`), el del grupo no se le suma.
  return { partes, armar: (quedan) => `(${quedan.join(', ')}${RE_PESO.test(quedan[quedan.length - 1]) ? '' : peso})` };
}

/** La etiqueta sin las partes que `fuera(clave)` descarta: un grupo se rearma con las que quedan. `''` si no queda nada. */
function filtrarEtiqueta(e, fuera) {
  const g = grupoDe(e);
  if (!g) return fuera(claveEtiqueta(e)) ? '' : e;
  const quedan = g.partes.map((x) => filtrarEtiqueta(x, fuera)).filter(Boolean);
  if (!quedan.length) return '';
  return quedan.length === g.partes.length && quedan.every((x, i) => x === g.partes[i]) ? e : g.armar(quedan);
}

/** Une textos de etiquetas en orden: una que ya está (por `claveEtiqueta`, también dentro de un grupo) no se repite. */
function unirEtiquetas(...partes) {
  const vistas = new Set();
  const fuera = (k) => {
    if (!k || vistas.has(k)) return true;
    vistas.add(k);
    return false;
  };
  const salida = [];
  for (const p of partes) for (const e of etiquetasDe(p)) {
    const f = filtrarEtiqueta(e, fuera);
    if (f) salida.push(f);
  }
  return salida.join(', ');
}

/** Las claves de un texto de etiquetas, con las de cada grupo por separado. */
function clavesDe(texto) {
  const salida = [];
  for (const e of etiquetasDe(texto)) {
    const g = grupoDe(e);
    if (g) salida.push(...g.partes.flatMap((x) => clavesDe(x)));
    else salida.push(claveEtiqueta(e));
  }
  return salida.filter(Boolean);
}

/**
 * FEAT-222 — La clave de una LoRA como se compara: sin tildes ni marcas, en minúsculas, recortada y con un solo espacio entre
 * palabras. Dos claves son la misma si dan lo mismo («Gótico» y «gotico»): lo que devuelve el refinador, las repetidas de Ajustes.
 */
const claveNormal = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ');
const mismaClave = (a, b) => claveNormal(a) === claveNormal(b);
/** FEAT-222 — La LoRA de `lista` con esa clave: la exacta y, si no hay, la única que da lo mismo normalizada (dos: ninguna). */
function buscarLora(lista, clave) {
  if (!Array.isArray(lista) || typeof clave !== 'string') return null;
  const exacta = lista.find((x) => x && x.clave === clave);
  if (exacta) return exacta;
  const parecidas = lista.filter((x) => x && mismaClave(x.clave, clave));
  return parecidas.length === 1 ? parecidas[0] : null;
}

/** FEAT-220 — La palabra clave de una LoRA: hasta 120, en una línea, sin `{{`/`}}`, con al menos una etiqueta con letra o dígito. */
const MAX_PALABRA = 120;
const CONTROLES_PALABRA = /[\u0000-\u001f\u007f-\u009f]/;
/** `null` si vale (una vez recortada), o el motivo. Los controles se miran antes de recortar: tampoco valen en los bordes. */
function formaDePalabra(v) {
  if (typeof v !== 'string') return 'tiene que ser un texto';
  if (CONTROLES_PALABRA.test(v)) return 'no puede tener saltos de línea ni caracteres de control';
  const t = v.trim();
  if (!t || t.length > MAX_PALABRA) return `tiene que tener de 1 a ${MAX_PALABRA} caracteres`;
  if (t.includes('{{') || t.includes('}}')) return 'no puede tener {{ ni }}';
  if (!clavesDe(t).some((k) => /[\p{L}\p{N}]/u.test(k))) return 'tiene que tener al menos una etiqueta';
  return null;
}

/**
 * FEAT-234 (S3, D2) — El texto sin las etiquetas que `fuera(clave)` descarta, también dentro de un grupo (con o sin peso,
 * que se rearma con las que quedan). Las claves que salen se juntan en `sacadas`, en orden.
 */
function filtrarEtiquetas(texto, fuera) {
  const sacadas = [];
  const anota = (k) => { const s = Boolean(fuera(k)); if (s) sacadas.push(k); return s; };
  const queda = etiquetasDe(texto).map((e) => filtrarEtiqueta(e, anota)).filter(Boolean).join(', ');
  return { texto: queda, sacadas };
}

/**
 * FEAT-235 (D4, R2-F2) — Los trozos de un texto `mixto` (etiquetas y prosa). Separan, fuera de paréntesis y corchetes, la
 * coma, el punto y coma, el salto de línea y un punto, `!` o `?` seguido de espacio o al final (el de `v1.2` no; impl
 * R1-F2: `nsfw! She stands` son dos trozos). Cada trozo es
 * `{ texto, sep }`, con `sep` el separador que lo sigue y sus espacios: `texto + sep`, en orden, rearma el original.
 */
function trozosDe(texto) {
  const t = String(texto || '');
  const salida = [];
  let prof = 0;
  let inicio = 0;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === '(' || ch === '[') prof++;
    else if ((ch === ')' || ch === ']') && prof > 0) prof--;
    if (prof) continue;
    if (!(ch === ',' || ch === ';' || ch === '\n' || ('.!?'.includes(ch) && (i + 1 === t.length || /\s/.test(t[i + 1]))))) continue;
    let j = i + 1;
    while (j < t.length && /\s/.test(t[j])) j++;
    salida.push({ texto: t.slice(inicio, i), sep: t.slice(i, j) });
    inicio = j;
    i = j - 1;
  }
  salida.push({ texto: t.slice(inicio), sep: '' });
  return salida;
}

/** Cuánto separa un separador de `trozosDe`: el que cierra una oración (`.`, `!`, `?`, salto de línea) más que la coma y el punto y coma. */
const fuerzaSep = (s) => (/[.!?\n]/.test(s) ? 2 : s ? 1 : 0);

/**
 * FEAT-235 (D4, R2-F2, R3-F1) — El texto sin los trozos que `fuera(clave)` descarta, comparados con `filtrarEtiqueta`
 * (así cubre `(nsfw)`, `[nsfw]`, `nsfw:1.2` y un grupo, que se rearma) y sin un `!` o `?` final. Lo demás queda letra
 * por letra. De los separadores que rodean un trozo que sale queda el más fuerte; el primero se va con el que lo sigue, y
 * el último con el que lo precede, aunque el `.`, `!` o `?` final queda. `soloAlPrincipio`: para en el primer trozo que
 * queda. Un trozo que no sale va letra por letra (impl R1-F1: rearmarlo contra el limpio duplicaba su `!` o `?`).
 */
function sacarTrozos(texto, fuera, { soloAlPrincipio = false } = {}) {
  const quedan = [];
  let parar = false;
  for (const x of trozosDe(texto)) {
    const limpio = x.texto.trim().replace(/[!?]+$/, '');
    const f = parar || !limpio ? x.texto : filtrarEtiqueta(limpio, fuera);
    if (f === '' && limpio) {
      const prev = quedan[quedan.length - 1];
      if (prev) prev.sep = x.sep === '' ? (/[.!?]/.exec(prev.sep) || [''])[0] : fuerzaSep(x.sep) > fuerzaSep(prev.sep) ? x.sep : prev.sep;
      continue;
    }
    if (!limpio && !quedan.length && !parar) continue;
    quedan.push({ texto: parar || !limpio || f === limpio ? x.texto : f + x.texto.trim().slice(limpio.length), sep: x.sep });
    if (soloAlPrincipio) parar = true;
  }
  return quedan.map((x) => x.texto + x.sep).join('').replace(/[\s,;]+$/, '');
}

/** El texto sin las etiquetas de la lista `quitar` (también las de un grupo, de los dos lados). */
function quitarEtiquetas(texto, quitar) {
  const lista = new Set(clavesDe(quitar));
  if (!lista.size) return String(texto || '');
  return etiquetasDe(texto).map((e) => filtrarEtiqueta(e, (k) => lista.has(k))).filter(Boolean).join(', ');
}

/**
 * FEAT-218 — ¿La segunda pasada está prendida para este perfil? Solo con `comfyui.hires_de[id] === true` y en la familia
 * sdxl (la única con plantilla hires). Apagada por defecto.
 */
function hiresActivo(imagenes, p) {
  if (!p || p.plantillas !== 'sdxl') return false;
  const c = imagenes && esObjeto(imagenes.comfyui) ? imagenes.comfyui : {};
  const tabla = esObjeto(c.hires_de) ? c.hires_de : {};
  return tiene(tabla, p.id) && tabla[p.id] === true;
}

/**
 * FEAT-218 — Los números de la segunda pasada de un perfil: los suyos, o `{ 1,5, 0,5, la mitad de sus pasos }`.
 * S1.1 — Y el método del latente, `nearest-exact` si no lo tiene.
 */
function hiresDe(p) {
  const h = p && p.muestreo && esObjeto(p.muestreo.hires) ? p.muestreo.hires : null;
  const metodo = h && METODOS_LATENTE.includes(h.metodo) ? h.metodo : METODO_LATENTE;
  if (h) return { escala: h.escala, fuerza: h.fuerza, pasos: h.pasos, metodo };
  const pasos = p && p.muestreo && Number.isInteger(p.muestreo.pasos) ? p.muestreo.pasos : 30;
  return { escala: 1.5, fuerza: 0.5, pasos: Math.max(1, Math.round(pasos / 2)), metodo };
}

/**
 * FEAT-218 S1.1 — El modelo de reescalado de la segunda pasada de un perfil (`comfyui.hires_modelo_de[id]`), o `''` si
 * reescala en el latente. Solo en la familia sdxl.
 */
function hiresModeloDe(imagenes, p) {
  if (!p || p.plantillas !== 'sdxl') return '';
  const c = imagenes && esObjeto(imagenes.comfyui) ? imagenes.comfyui : {};
  const tabla = esObjeto(c.hires_modelo_de) ? c.hires_modelo_de : {};
  return tiene(tabla, p.id) && typeof tabla[p.id] === 'string' ? tabla[p.id] : '';
}

/** ¿El modo seguro está prendido para este perfil? Si el perfil lo define, sí, salvo `comfyui.seguro_de[id] === false`. */
function seguroActivo(imagenes, p) {
  if (!p || !p.prompt || !p.prompt.seguro) return false;
  const c = imagenes && esObjeto(imagenes.comfyui) ? imagenes.comfyui : {};
  const tabla = esObjeto(c.seguro_de) ? c.seguro_de : {};
  return !(tiene(tabla, p.id) && tabla[p.id] === false);
}

/**
 * El prompt y el negativo que van a ComfyUI: el prefijo y el negativo fijo del perfil, y con el modo seguro sus etiquetas
 * (y sin las de rating que escribió el refinador), todo sin repetidos. Sin modo seguro no se agrega ni se saca nada de él.
 */
function componerPrompt(p, { prompt = '', negativo = '', seguro = false, palabras = [] } = {}) {
  const q = p && p.prompt ? p.prompt : {};
  const s = seguro && q.seguro ? q.seguro : null;
  if (q.estilo === 'mixto') return componerMixto(q, s, { prompt, negativo, palabras });
  const positivo = s ? quitarEtiquetas(prompt, s.quitar) : prompt;
  // Del negativo del refinador también salen las de rating (y la segura: negar «general» sería pedir lo contrario); el
  // modo seguro pone las suyas.
  const neg = s ? quitarEtiquetas(negativo, unirEtiquetas(s.quitar, s.positivo)) : negativo;
  // FEAT-220 — Las palabras clave de las LoRAs (ya filtradas por `casos.palabrasDe`), sin las que ya están: gana la del
  // usuario, con su peso. Van después del prefijo y del modo seguro, antes del prompt.
  const lista = Array.isArray(palabras) ? palabras.filter((x) => typeof x === 'string' && x.trim()) : [];
  const nuevas = lista.length ? quitarEtiquetas(unirEtiquetas(...lista), unirEtiquetas(q.prefijo, s ? s.positivo : '', positivo)) : '';
  return {
    prompt: q.prefijo || s || lista.length ? unirEtiquetas(q.prefijo, s ? s.positivo : '', nuevas, positivo) : String(prompt || ''),
    negativo: q.negativo === 'no' ? '' : q.negativoFijo || s ? unirEtiquetas(q.negativoFijo, s ? s.negativo : '', neg) : String(negativo || ''),
    // Cuántas etiquetas de palabras entraron (para el log). Solo con palabras: sin ellas, la forma de siempre.
    ...(lista.length ? { agregadas: nuevas ? clavesDe(nuevas).length : 0 } : {})
  };
}

/**
 * FEAT-235 (D4) — `componerPrompt` con el estilo `mixto`: lo fijo (el prefijo, la etiqueta del modo seguro y las palabras
 * de las LoRAs) se arma con `unirEtiquetas`; el texto del refinador no, para no reordenar ni recortar la prosa.
 * - Primero pierde las fijas del principio: volver a componer un prompt compuesto no repite nada (R2-F1).
 * - Con el modo seguro, pierde los ratings que son un trozo entero (`sacarTrozos`).
 * - Una palabra de LoRA que ya está en el texto, etiqueta por etiqueta, no se agrega (R3-F2).
 */
function componerMixto(q, s, { prompt, negativo, palabras }) {
  const fijas = new Set(clavesDe(unirEtiquetas(q.prefijo, s ? s.positivo : '')));
  let texto = sacarTrozos(prompt, (k) => fijas.has(k), { soloAlPrincipio: true });
  if (s && s.quitar) {
    const quitar = new Set(clavesDe(s.quitar));
    texto = sacarTrozos(texto, (k) => quitar.has(k));
  }
  const neg = s ? quitarEtiquetas(negativo, unirEtiquetas(s.quitar, s.positivo)) : negativo;
  const lista = Array.isArray(palabras) ? palabras.filter((x) => typeof x === 'string' && x.trim()) : [];
  const presentes = trozosDe(texto).map((x) => x.texto.trim()).filter(Boolean).join(', ');
  const nuevas = lista.length ? quitarEtiquetas(unirEtiquetas(...lista), unirEtiquetas(q.prefijo, s ? s.positivo : '', presentes)) : '';
  return {
    prompt: [unirEtiquetas(q.prefijo, s ? s.positivo : '', nuevas), texto].filter(Boolean).join(', '),
    negativo: q.negativo === 'no' ? '' : q.negativoFijo || s ? unirEtiquetas(q.negativoFijo, s ? s.negativo : '', neg) : String(negativo || ''),
    ...(lista.length ? { agregadas: nuevas ? clavesDe(nuevas).length : 0 } : {})
  };
}

/**
 * El prompt sin lo que el sistema agrega por su cuenta (el prefijo y, con el modo seguro, su etiqueta): un prompt que ya
 * pasó por `componerPrompt` (el del taller, al hacer «otra versión») vuelve a ocupar solo lo suyo dentro del tope.
 * FEAT-235 (R2-F3) — Con `mixto`, por trozos: cubre una fija cerrada con punto o salto de línea.
 */
function sinFijas(p, prompt, seguro = false) {
  const q = p && p.prompt ? p.prompt : {};
  const fijas = unirEtiquetas(q.prefijo, seguro && q.seguro ? q.seguro.positivo : '');
  if (q.estilo === 'mixto') {
    const claves = new Set(clavesDe(fijas));
    return claves.size ? sacarTrozos(prompt, (k) => claves.has(k), { soloAlPrincipio: true }) : String(prompt || '');
  }
  return fijas ? quitarEtiquetas(prompt, fijas) : String(prompt || '');
}

/**
 * El `valor` exacto con que ComfyUI lista un archivo, o `null`. En Windows lo lista con `\` (`SDXL\a.safetensors`) y la
 * pestaña lo muestra con `/`: las dos formas son el mismo archivo.
 */
function enLista(lista, nombre) {
  if (!Array.isArray(lista) || typeof nombre !== 'string' || !nombre) return null;
  const igual = (v) => v.replace(/\\/g, '/');
  const a = lista.find((x) => x.valor === nombre) || lista.find((x) => igual(x.valor) === igual(nombre));
  return a ? a.valor : null;
}

/**
 * FEAT-218 — ¿Son el mismo archivo? Para listas de textos (las `modelos` de una LoRA): `enLista` es para el catálogo, que
 * trae objetos `{ valor }`. Iguala `\` con `/` y saca los espacios de los bordes.
 */
function mismoArchivo(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const igual = (v) => v.trim().replace(/\\/g, '/');
  return igual(a) !== '' && igual(a) === igual(b);
}

/** En qué listas del catálogo está el archivo: `{ checkpoint, unet }`. */
function cargasEnCatalogo(modelo, catalogo) {
  const en = (lista) => Boolean(enLista(lista, modelo));
  return { checkpoint: Boolean(catalogo) && en(catalogo.checkpoints), unet: Boolean(catalogo) && en(catalogo.unets) };
}

/** Si el modelo tiene `flux`, `kontext`, `qwen`, `fill` o (FEAT-235) `anima` como palabra en el nombre. */
const pareceUnet = (modelo) => /flux|kontext|qwen/i.test(String(modelo || '')) || /(^|[^a-z])fill([^a-z]|$)/i.test(String(modelo || '')) || RE_ANIMA.test(String(modelo || ''));

/**
 * El perfil de un modelo. `catalogo` es el de `catalogo.js` o `null`. Devuelve `{ perfil, cargaDelModelo, aviso, fuente }`:
 * - `fuente`: `asignado` (hay `perfil_de`), `catalogo`, `sugerida` o `nombre`;
 * - `cargaDelModelo`: la carpeta del catálogo; sin eso, la del perfil asignado, la `cargaSugerida` o la del nombre.
 */
function perfilDe(imagenes, modelo, catalogo = null, { cargaSugerida = null } = {}) {
  const c = imagenes && esObjeto(imagenes.comfyui) ? imagenes.comfyui : {};
  const asignaciones = esObjeto(c.perfil_de) ? c.perfil_de : {};
  let aviso = null;
  let asignado = null;
  if (typeof modelo === 'string' && tiene(asignaciones, modelo)) {
    asignado = perfil(imagenes, asignaciones[modelo]);
    if (!asignado) aviso = `El perfil "${asignaciones[modelo]}" de este modelo no existe`;
  }
  const en = cargasEnCatalogo(modelo, catalogo);
  const delCatalogo = en.checkpoint && en.unet ? (asignado ? asignado.carga.tipo : 'checkpoint') : en.checkpoint ? 'checkpoint' : en.unet ? 'unet' : null;
  if (asignado) return { perfil: asignado, cargaDelModelo: delCatalogo || asignado.carga.tipo, aviso, fuente: 'asignado' };
  const carga = delCatalogo || cargaSugerida || (pareceUnet(modelo) ? 'unet' : 'checkpoint');
  const fuente = delCatalogo ? 'catalogo' : cargaSugerida ? 'sugerida' : 'nombre';
  return { perfil: perfil(imagenes, idPorNombre(modelo, carga)), cargaDelModelo: carga, aviso, fuente };
}

module.exports = {
  FAMILIAS, CARGA_DE_FAMILIA, CLIPS_DE_FAMILIA, CASOS, PROPORCIONES, ESTILOS, NEGATIVOS, RESERVADAS, RE_ID, MAX_PROPIOS, PERFILES,
  formaDeArchivo, validarPerfil, perfil, perfilesEfectivos, perfilDePartida, idPorNombre, enLista, cargasEnCatalogo, pareceUnet, perfilDe,
  claveNormal, mismaClave, buscarLora, MAX_FIJO, MAX_SEGURO, claveEtiqueta, etiquetasDe, unirEtiquetas, quitarEtiquetas, filtrarEtiquetas, clavesDe, seguroActivo, componerPrompt, sinFijas, trozosDe, sacarTrozos, RE_ANIMA, MAX_PALABRA, formaDePalabra,
  HIRES_ESCALA, HIRES_FUERZA, hiresActivo, hiresDe, mismoArchivo, METODOS_LATENTE, METODO_LATENTE, hiresModeloDe
};
