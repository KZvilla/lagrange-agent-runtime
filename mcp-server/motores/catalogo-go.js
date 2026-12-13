'use strict';

/**
 * FEAT-247 (D1) — El catálogo de OpenCode Go (`GET /models`), normalizado y guardado en disco.
 *
 * Una hoja: solo `node:fs`, `node:path` y otras hojas (`niveles.js`, `ruta-config-global.js`, `fs-atomico.js`). La carga
 * `lib/config.js` antes de validar los roles, así un rol guardado con un modelo del catálogo se sigue validando al
 * reiniciar sin red (D7), y la usa `opencode-go-ejecutar.js` al leer `/models`.
 *
 * - `normalizar(datos)`: el `data` crudo de `/models` → fichas con una lista blanca de campos. Nada más del proveedor
 *   pasa: ni la descripción, ni las URL, ni los SDK.
 * - El archivo: `~/.claude/lagrange-opencode-go/catalogo.json` (R1 F4), junto al resto del estado global, por la misma
 *   guarda de tests que `antigravity.json`. Escritura atómica con reintento (`escribirAtomico`, R2 F8). Sin la key: el
 *   catálogo no la trae y acá nunca se escribe.
 * - Un archivo legible cuenta como catálogo conocido aunque tenga más de 6 h (R3 F12): el TTL solo dice cuándo se vuelve a
 *   leer `/models`. Uno roto vale como ausente.
 */

const fs = require('node:fs');
const path = require('node:path');
const niveles = require('./niveles.js');
const rutaGlobal = require('../lib/ruta-config-global.js');
const { escribirAtomico } = require('../lib/fs-atomico.js');

const VERSION = 1;
/** Topes de lo que se acepta del proveedor. */
const MAX_MODELOS = 128;
const MAX_NOMBRE = 80;
const MAX_APIS = 8;
const MAX_ESFUERZOS = 8;
const MAX_ARCHIVO = 2 * 1024 * 1024;
const RE_ESFUERZO = /^[a-z]{1,16}$/;
const RE_API = /^[a-z][a-z0-9-]{0,31}$/;
const TIPOS = Object.freeze(['chat', 'decision', 'embedding']);
const RESERVADAS = Object.freeze(['__proto__', 'constructor', 'prototype']);
/** D10 — El esfuerzo más bajo que se le puede pedir a la sonda, en este orden. */
const ORDEN_ESFUERZO = Object.freeze(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

const esObjeto = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const numero = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const SIN_CONTROLES = /[\u0000-\u001f\u007f-\u009f]/g;
const texto = (v, max) => (typeof v === 'string' && v.trim() ? v.replace(SIN_CONTROLES, '').trim().slice(0, max) : null);

/** El precio por M de tokens de `cost.text` (`{ entrada, salida }`), o `null`. */
function precioDe(cost) {
  const t = esObjeto(cost) && esObjeto(cost.text) ? cost.text : null;
  if (!t) return null;
  const entrada = esObjeto(t.input) ? numero(t.input.price) : null;
  const salida = esObjeto(t.output) ? numero(t.output.price) : null;
  return entrada === null && salida === null ? null : { entrada, salida };
}

/** Una entrada cruda de `/models` → ficha, o `null` si no se puede usar. */
function fichaDe(d) {
  if (!esObjeto(d) || typeof d.id !== 'string' || !niveles.RE_ID_GO.test(d.id) || RESERVADAS.includes(d.id)) return null;
  const tipo = TIPOS.includes(d.type) ? d.type : null;
  if (!tipo) return null;
  const capacidades = esObjeto(d.capabilities) ? d.capabilities : {};
  const razonamiento = esObjeto(capacidades.reasoning) ? capacidades.reasoning : {};
  const declarados = Array.isArray(razonamiento.effort) ? razonamiento.effort.filter((e) => typeof e === 'string' && RE_ESFUERZO.test(e)).slice(0, MAX_ESFUERZOS) : [];
  const apisCrudas = esObjeto(d.api) ? Object.keys(d.api) : [];
  const apis = apisCrudas.filter((a) => RE_API.test(a) && !RESERVADAS.includes(a)).slice(0, MAX_APIS);
  const entrada = esObjeto(d.modalities) && Array.isArray(d.modalities.input) ? d.modalities.input : [];
  const go = esObjeto(d.go) ? d.go : {};
  const uso = esObjeto(go.monthly_usage) ? go.monthly_usage : {};
  const multiplicadores = esObjeto(d.cost) && Array.isArray(d.cost.multipliers) ? d.cost.multipliers : null;
  return {
    id: d.id,
    nombre: texto(d.name, MAX_NOMBRE),
    tipo,
    apis,
    vision: entrada.some((m) => typeof m === 'string' && /^image\//.test(m)),
    herramientas: esObjeto(capacidades.tools) && capacidades.tools.supported === true,
    esfuerzos: declarados,
    esfuerzoMinimo: ORDEN_ESFUERZO.find((e) => declarados.includes(e)) || null,
    contexto: esObjeto(d.limit) ? numero(d.limit.context) : null,
    precio: precioDe(d.cost),
    tope: numero(uso.go),
    entrena: go.training === true,
    zdr: go.zdr === true,
    beta: d.status === 'beta',
    // 3.3.0 — Los multiplicadores de precio por horario, crudos: los normaliza `franjas-precio.js` (R1 F6).
    ...(multiplicadores ? { multiplicadores } : {})
  };
}

/** El `data` crudo de `/models` → fichas (hasta `MAX_MODELOS`, sin ids repetidos). */
function normalizar(datos) {
  const salida = [];
  const vistos = new Set();
  for (const d of Array.isArray(datos) ? datos : []) {
    if (salida.length >= MAX_MODELOS) break;
    const f = fichaDe(d);
    if (!f || vistos.has(f.id)) continue;
    vistos.add(f.id);
    salida.push(f);
  }
  return salida;
}

/** El home de la config: el mismo orden que `loadConfig`. */
function homeDe(env = process.env) {
  return env.HOME || env.USERPROFILE || '';
}

/** `~/.claude/lagrange-opencode-go/catalogo.json`, desviado por la guarda de tests como `antigravity.json`. */
function rutaCatalogo(homeDir = homeDe()) {
  return path.join(path.dirname(rutaGlobal.rutaConfigGlobal(homeDir)), 'lagrange-opencode-go', 'catalogo.json');
}

/**
 * FEAT-247 (D5, R1 F1 de la implementación) — El corte de privacidad para los caminos que mandan a Go con un modelo fijo,
 * sin pasar por `opencode-go.disponible()`: la visión (`vision.llamarCrudo`, también su sonda) y el mediador
 * (`mediador.llamar`). `null` si se puede mandar; si no, el motivo. Solo mira el disco cuando el modelo entrena: la
 * casilla sale de `config` si se la pasan, si no de la config global (solo global, como en `lib/config.js`). Un
 * archivo ilegible vale como casilla apagada.
 */
function cortePrivacidad(modelo, { config = null, homeDir = homeDe() } = {}) {
  if (!niveles.entrenaGo(modelo)) return null;
  let cfg = config;
  if (!cfg) {
    try { cfg = JSON.parse(fs.readFileSync(rutaGlobal.rutaConfigGlobal(homeDir), 'utf8')); } catch { cfg = null; }
  }
  const s = esObjeto(cfg) && esObjeto(cfg.motores) && esObjeto(cfg.motores['opencode-go']) ? cfg.motores['opencode-go'] : {};
  if (s.modelos_que_entrenan === true) return null;
  return `${modelo} entrena con lo que se le manda (lo declara OpenCode Go), y «Modelos que entrenan con lo que les mandás» está apagado: no se le mandó nada`;
}

/**
 * FEAT-248 (D5, R3 F5) — El corte de «Modelos de otras APIs» para quien no tiene la config en mano (las sondas): `null` si
 * se puede mandar; si no, el motivo. Solo mira el disco cuando el modelo es traducido; un archivo ilegible vale como
 * casilla prendida (su valor de fábrica). Con «Todos los modelos de Go» apagado, también corta: el derivado no se ofrece.
 */
function corteTraducidos(modelo, { config = null, homeDir = homeDe() } = {}) {
  if (!niveles.traducidoGo(modelo)) return null;
  let cfg = config;
  if (!cfg) {
    try { cfg = JSON.parse(fs.readFileSync(rutaGlobal.rutaConfigGlobal(homeDir), 'utf8')); } catch { cfg = null; }
  }
  const s = esObjeto(cfg) && esObjeto(cfg.motores) && esObjeto(cfg.motores['opencode-go']) ? cfg.motores['opencode-go'] : {};
  if (s.modelos_traducidos === false) return `${modelo} habla otra API (la traduce OpenCode Go), y «Modelos de otras APIs» está apagado: no se le mandó nada`;
  if (s.catalogo_completo === false) return `${modelo} es del catálogo de OpenCode Go, y «Todos los modelos de Go» está apagado: no se le mandó nada`;
  return null;
}

/** Guarda las fichas (lo que se leyó bien). Devuelve `true` si se escribió; un error no se propaga. */
function guardar(fichas, { homeDir = homeDe(), ahora = new Date() } = {}) {
  try {
    const ruta = rutaCatalogo(homeDir);
    fs.mkdirSync(path.dirname(ruta), { recursive: true });
    escribirAtomico(ruta, `${JSON.stringify({ version: VERSION, en: ahora.toISOString(), fichas }, null, 2)}\n`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Lee el archivo: `{ en, fichas }`, o `null` si no existe o está roto (`log` dice por qué). Las fichas vuelven a pasar
 * por la lista blanca: el archivo se puede tocar a mano.
 */
function leerDelDisco({ homeDir = homeDe(), log = () => {} } = {}) {
  const ruta = rutaCatalogo(homeDir);
  let crudo;
  try {
    const st = fs.statSync(ruta);
    if (!st.isFile() || st.size > MAX_ARCHIVO) { log(`[opencode-go] ${ruta} no se usa (no es un archivo o pasa los 2 MB)`); return null; }
    crudo = fs.readFileSync(ruta, 'utf8');
  } catch {
    return null;
  }
  try {
    const j = JSON.parse(crudo);
    if (!esObjeto(j) || j.version !== VERSION || !Array.isArray(j.fichas)) throw new Error('forma desconocida');
    const fichas = j.fichas.map(revisarFicha).filter(Boolean).slice(0, MAX_MODELOS);
    return { en: typeof j.en === 'string' ? j.en : null, fichas };
  } catch (err) {
    log(`[opencode-go] ${ruta} está roto (${err.message}); se lo trata como ausente`);
    return null;
  }
}

/** Una ficha del archivo, con la misma lista blanca que una de `/models`. */
function revisarFicha(f) {
  if (!esObjeto(f) || typeof f.id !== 'string' || !niveles.RE_ID_GO.test(f.id) || RESERVADAS.includes(f.id) || !TIPOS.includes(f.tipo)) return null;
  const esfuerzos = Array.isArray(f.esfuerzos) ? f.esfuerzos.filter((e) => typeof e === 'string' && RE_ESFUERZO.test(e)).slice(0, MAX_ESFUERZOS) : [];
  const precio = esObjeto(f.precio) ? { entrada: numero(f.precio.entrada), salida: numero(f.precio.salida) } : null;
  return {
    id: f.id, nombre: texto(f.nombre, MAX_NOMBRE), tipo: f.tipo,
    apis: Array.isArray(f.apis) ? f.apis.filter((a) => typeof a === 'string' && RE_API.test(a) && !RESERVADAS.includes(a)).slice(0, MAX_APIS) : [],
    vision: f.vision === true, herramientas: f.herramientas === true, esfuerzos,
    esfuerzoMinimo: ORDEN_ESFUERZO.find((e) => esfuerzos.includes(e)) || null,
    contexto: numero(f.contexto), precio, tope: numero(f.tope), entrena: f.entrena === true, zdr: f.zdr === true, beta: f.beta === true,
    ...(Array.isArray(f.multiplicadores) ? { multiplicadores: f.multiplicadores } : {})
  };
}

/**
 * Sin catálogo conocido, lo trae del disco y lo fija en `niveles.js`. Con uno ya conocido (de `/models` o de una carga
 * anterior) no hace nada. Devuelve `true` si quedó un catálogo conocido.
 */
// R2 F2 — El último archivo que no se pudo usar (ruta, fecha y tamaño): no se relee ni se vuelve a loguear hasta que cambie.
let fallido = null;
function cargarSiHaceFalta({ homeDir = homeDe(), log = () => {} } = {}) {
  if (niveles.catalogoGoConocido()) return true;
  const ruta = rutaCatalogo(homeDir);
  let firma = null;
  try { const st = fs.statSync(ruta); firma = `${ruta}|${st.mtimeMs}|${st.size}`; } catch { return false; }
  if (fallido === firma) return false;
  const leido = leerDelDisco({ homeDir, log });
  if (!leido) { fallido = firma; return false; }
  fallido = null;
  niveles.fijarCatalogoGo(leido.fichas);
  return true;
}

module.exports = { VERSION, MAX_MODELOS, MAX_ARCHIVO, ORDEN_ESFUERZO, normalizar, fichaDe, rutaCatalogo, guardar, leerDelDisco, cargarSiHaceFalta, cortePrivacidad, corteTraducidos };
