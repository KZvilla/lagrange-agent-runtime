'use strict';

/**
 * FEAT-266 S1 — El grupo «Imágenes (ComfyUI)» del inventario.
 *
 * Lo pedido sale de la configuración ya normalizada (`leerImagenes`), con las mismas funciones que usa la generación
 * (`casos.modeloDeCaso`, `perfiles.perfilDe`, `casos.valoresDeCarga`, `perfiles.hiresModeloDe`), y de los nodos de carga
 * con nombre fijo de las plantillas de los casos en uso. Se busca en la carpeta de modelos de la instalación que
 * resuelve `comfyui-proceso.resolverInstalacion` (`<dirname(main)>\models`). Nunca se consulta ComfyUI.
 */

const fs = require('node:fs');
const path = require('node:path');
const casos = require('../imagenes/casos.js');
const perfiles = require('../imagenes/perfiles.js');
const proceso = require('../imagenes/comfyui-proceso.js');
const flujos = require('../imagenes/flujos.js');
const turbos = require('../imagenes/turbo.js');
const { EXT_MODELO, sinEnlace, esCarpeta, esArchivo, tamanoDe, tramos, dentroSinEnlaces, elemento, grupo } = require('./comun.js');
const { descargaDe } = require('./fuentes.js');

const G = 'imagenes';

/** Dónde busca ComfyUI cada tipo (la primera es donde va una descarga). */
const CARPETAS = Object.freeze({
  checkpoint: ['checkpoints'],
  unet: ['diffusion_models', 'unet'],
  clip: ['text_encoders', 'clip'],
  vae: ['vae'],
  lora: ['loras'],
  reescalador: ['upscale_models'],
  sam2: ['sam2'],
  'grounding-dino': ['grounding-dino'],
  florence2: ['LLM'],
  bert: ['bert-base-uncased']
});
/** Tipos que son una carpeta entera (los baja el nodo como repo), no un archivo. */
const CARPETA_ENTERA = new Set(['florence2', 'bert']);

/** GroundingDINO: el nombre del combo → el archivo que baja ComfyUI-SAM2 (su `groundingdino_model_list`). */
const GROUNDING = Object.freeze({
  'GroundingDINO_SwinT_OGC (694MB)': 'groundingdino_swint_ogc.pth',
  'GroundingDINO_SwinB (938MB)': 'groundingdino_swinb_cogcoor.pth'
});

/**
 * Los nodos de carga con nombre fijo: clase → `[{ entrada, tipo, archivo(valor) }]`. Los marcadores (`{{modelo}}`…) los
 * resuelve la configuración y no se miran acá. ComfyUI-SAM2 nombra `sam2_1_…` y guarda el archivo de su URL, `sam2.1_…`.
 */
const CARGADORES = Object.freeze({
  CheckpointLoaderSimple: [{ entrada: 'ckpt_name', tipo: 'checkpoint' }],
  UNETLoader: [{ entrada: 'unet_name', tipo: 'unet' }],
  CLIPLoader: [{ entrada: 'clip_name', tipo: 'clip' }],
  DualCLIPLoader: [{ entrada: 'clip_name1', tipo: 'clip' }, { entrada: 'clip_name2', tipo: 'clip' }],
  VAELoader: [{ entrada: 'vae_name', tipo: 'vae' }],
  LoraLoader: [{ entrada: 'lora_name', tipo: 'lora' }],
  LoraLoaderModelOnly: [{ entrada: 'lora_name', tipo: 'lora' }],
  UpscaleModelLoader: [{ entrada: 'model_name', tipo: 'reescalador' }],
  'SAM2ModelLoader (segment anything2)': [{ entrada: 'model_name', tipo: 'sam2', archivo: (v) => v.replace(/^sam2_1_/, 'sam2.1_') }],
  'GroundingDinoModelLoader (segment anything2)': [
    { entrada: 'model_name', tipo: 'grounding-dino', archivo: (v) => GROUNDING[v] || null },
    { entrada: 'model_name', tipo: 'bert', archivo: () => 'bert-base-uncased' }
  ],
  DownloadAndLoadFlorence2Model: [{ entrada: 'model', tipo: 'florence2', archivo: (v) => (v.includes('/') ? v.split('/').pop() : v) }]
});

/** Los paquetes de custom nodes que piden las plantillas (los demás nodos son del núcleo; §7). */
const PAQUETES = Object.freeze([
  { id: 'ComfyUI-Florence2', clases: /^(DownloadAndLoadFlorence2Model|Florence2Run)$/ },
  { id: 'ComfyUI-Inpaint-CropAndStitch', clases: /^Inpaint(Crop|Stitch)/ },
  { id: 'ComfyUI-SAM2', clases: /\(segment anything2\)$/ }
]);
/** Lo que baja solo el nodo al usarlo (no hay descarga suelta). */
const LO_BAJA_EL_NODO = { florence2: 'ComfyUI-Florence2', bert: 'ComfyUI-SAM2', 'grounding-dino': 'ComfyUI-SAM2', sam2: 'ComfyUI-SAM2' };

const NOMBRE_TIPO = { checkpoint: 'checkpoint', unet: 'modelo de difusión', clip: 'codificador de texto', vae: 'VAE', lora: 'LoRA', reescalador: 'reescalador', sam2: 'SAM2', 'grounding-dino': 'GroundingDINO', florence2: 'Florence-2', bert: 'BERT (GroundingDINO)' };

/** Lo pedido: `Map<tipo|archivo, { tipo, archivo, usos:Set }>`, más los paquetes de nodos. */
function pedidos(imagenes) {
  const c = imagenes.comfyui;
  const lista = new Map();
  const paquetes = new Map();
  const agregar = (tipo, archivo, uso) => {
    if (typeof archivo !== 'string' || !archivo.trim()) return;
    const k = `${tipo}|${archivo.toLowerCase().replace(/\\/g, '/')}`;
    if (!lista.has(k)) lista.set(k, { tipo, archivo, usos: new Set() });
    lista.get(k).usos.add(uso);
  };
  const grafos = new Map(); // nombre para el uso → grafo de la plantilla (o flujo propio) que corre
  const usarGrafo = (nombre, grafo) => { if (grafo && typeof grafo === 'object' && !grafos.has(nombre)) grafos.set(nombre, grafo); };
  const leer = (fn) => { try { return fn(); } catch { return null; } };
  /** Un modelo con su perfil: su carga, los clip/vae del perfil, el reescalador del hires y la plantilla del caso. */
  const modelo = (archivo, uso, caso) => {
    if (!archivo) return;
    const { perfil, cargaDelModelo } = perfiles.perfilDe(imagenes, archivo);
    agregar(cargaDelModelo === 'unet' ? 'unet' : 'checkpoint', archivo, uso);
    if (!perfil) return;
    const v = casos.valoresDeCarga(archivo, perfil);
    for (const k of ['clip_1', 'clip_2']) if (v[k]) agregar('clip', v[k], `perfil ${perfil.id}`);
    if (v.vae) agregar('vae', v.vae, `perfil ${perfil.id}`);
    const hires = perfiles.hiresActivo(imagenes, perfil) ? perfiles.hiresModeloDe(imagenes, perfil) : '';
    if (hires) agregar('reescalador', hires, `hires de ${perfil.id}`);
    if (!caso) return;
    // La plantilla (o el flujo propio) que corre de verdad, con su variante de hires: `flujos.resolverFlujo`.
    const r = leer(() => flujos.resolverFlujo(imagenes, perfil, caso));
    // FEAT-284 (D15)
    if (turbos.corresponde({ imagenes, perfil, modelo: archivo, caso, resuelto: r })) agregar('lora', turbos.RECETA.archivo, 'Turbo de Qwen-Image');
    if (r && r.ok) usarGrafo(r.propio ? `flujo propio ${r.nombre}` : `plantilla ${r.nombre || `${perfil.plantillas}/${caso}`}`, r.flujo);
  };

  modelo(casos.modeloDeCaso(imagenes, 'nueva'), 'modelo principal', 'nueva');
  for (const x of Array.isArray(c.candidatos) ? c.candidatos : []) modelo(x && x.archivo, 'candidato', 'nueva');
  modelo(c.modelo_edicion, 'modelo de edición', 'edicion');
  if (c.retoque !== 'no' && c.mascara !== 'no') modelo(casos.modeloDeCaso(imagenes, 'retoque'), 'retoque', 'retoque');
  for (const [archivo, id] of Object.entries(c.perfil_de || {})) modelo(archivo, `asignado al perfil ${id}`, null);
  for (const l of Array.isArray(c.loras) ? c.loras : []) {
    if (l && l.activo !== false && !turbos.esLoraTurbo(l.archivo)) agregar('lora', l.archivo, 'LoRA activa');
  }
  if (imagenes.taller && imagenes.taller.activo) {
    usarGrafo(`taller: ${flujos.NOMBRE_RESTAURAR}`, leer(flujos.plantillaRestaurar));
    usarGrafo(`taller: ${flujos.NOMBRE_REPARAR}`, leer(flujos.plantillaReparar));
    usarGrafo(`taller: ${flujos.NOMBRE_AMPLIAR}`, leer(flujos.plantillaAmpliar));
    const sdxl = perfiles.perfil(imagenes, 'sdxl');
    const a = leer(() => flujos.resolverPlantillaTaller(sdxl, 'retoque-a-mano'));
    if (a && a.ok) usarGrafo('taller: retoque a mano', a.flujo);
  }

  for (const [uso, j] of grafos) {
    for (const n of Object.values(j)) {
      if (!n || typeof n !== 'object' || typeof n.class_type !== 'string') continue;
      for (const p of PAQUETES) if (p.clases.test(n.class_type)) {
        if (!paquetes.has(p.id)) paquetes.set(p.id, new Set());
        paquetes.get(p.id).add(uso);
      }
      for (const cg of CARGADORES[n.class_type] || []) {
        const v = n.inputs && n.inputs[cg.entrada];
        if (typeof v !== 'string' || v.includes('{{')) continue;
        agregar(cg.tipo, cg.archivo ? cg.archivo(v) : v, uso);
      }
    }
  }
  // FEAT-284 — El LoRA Turbo no es uno de la lista: o lo pide su receta, o Lagrange no lo usa.
  return { lista, paquetes, lorasInactivas: (Array.isArray(c.loras) ? c.loras : []).filter((l) => l && l.activo === false && !turbos.esLoraTurbo(l.archivo)).map((l) => l.archivo) };
}

/** Dónde está un archivo pedido: la primera carpeta de su tipo que lo tiene, sin enlaces. */
function ubicar(modelos, tipo, archivo) {
  // BERT es la carpeta `models\bert-base-uncased` misma (la busca ComfyUI-SAM2 ahí).
  const t = tipo === 'bert' ? [] : tramos(archivo);
  if (!t) return { ruta: null, invalido: true };
  for (const carpeta of CARPETAS[tipo]) {
    const p = dentroSinEnlaces(modelos, [carpeta, ...t]);
    if (p && (CARPETA_ENTERA.has(tipo) ? esCarpeta(p) : esArchivo(p))) return { ruta: p, relativa: [carpeta, ...t].join('/') };
  }
  return { ruta: null, esperada: path.join(modelos, CARPETAS[tipo][0], ...t), relativa: [CARPETAS[tipo][0], ...t].join('/') };
}

/** Lo que es de ComfyUI mismo (las vistas previas TAESD), no un modelo que alguien eligió: no va a «sin uso». */
const DE_COMFYUI = new Set(['vae_approx']);

/** «Lagrange no lo usa»: los archivos de modelo de `models\` que nada pide (en `LLM` y `diffusers`, cada carpeta). */
function sinUsoEn(modelos, usados) {
  const sobra = [];
  let carpetas;
  try { carpetas = fs.readdirSync(modelos, { withFileTypes: true }); } catch { return sobra; }
  for (const d of carpetas) {
    if (!d.isDirectory() || d.isSymbolicLink() || DE_COMFYUI.has(d.name)) continue;
    const base = path.join(modelos, d.name);
    if (d.name === 'bert-base-uncased') {
      if (!usados.has('bert-base-uncased')) { const t = tamanoDe(base); sobra.push({ ruta: base, tipo: d.name, tamano: t ? t.bytes : null }); }
      continue;
    }
    if (d.name === 'LLM' || d.name === 'diffusers') {
      let hijos;
      try { hijos = fs.readdirSync(base, { withFileTypes: true }); } catch { continue; }
      for (const h of hijos) {
        if (h.isSymbolicLink()) continue;
        const rel = `${d.name}/${h.name}`.toLowerCase();
        if (usados.has(rel)) continue;
        const p = path.join(base, h.name);
        if (h.isDirectory() || EXT_MODELO.test(h.name)) { const t = tamanoDe(p); sobra.push({ ruta: p, tipo: d.name, tamano: t ? t.bytes : null }); }
      }
      continue;
    }
    const pila = [[base, d.name]];
    let vistas = 0;
    while (pila.length && vistas < 20000) {
      const [dir, rel] = pila.pop();
      let es;
      try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of es) {
        if (++vistas > 20000 || e.isSymbolicLink()) continue;
        const p = path.join(dir, e.name);
        const r = `${rel}/${e.name}`;
        if (e.isDirectory()) pila.push([p, r]);
        else if (e.isFile() && EXT_MODELO.test(e.name) && !usados.has(r.toLowerCase())) {
          const s = sinEnlace(p);
          sobra.push({ ruta: p, tipo: d.name, tamano: s ? s.size : null });
        }
      }
    }
  }
  return sobra;
}

/**
 * El grupo. `imagenes`: la sección normalizada (`leerImagenes`). `fuentes`: el `Map` de `fuentes.cargar()`.
 * `resolver` se inyecta en los tests.
 */
function grupoImagenes({ imagenes, fuentes = new Map(), resolver = proceso.resolverInstalacion } = {}) {
  const c = imagenes && imagenes.comfyui ? imagenes.comfyui : {};
  const carpeta = c.arranque && c.arranque.carpeta;
  const nombre = 'Imágenes (ComfyUI)';
  if (!carpeta) {
    return grupo({ id: G, nombre, elementos: [elemento({ grupo: G, clave: 'comfyui', nombre: 'ComfyUI', tipo: 'app', estado: 'no-configurado', pista: 'I', detalle: 'No hay una carpeta de ComfyUI elegida (Ajustes → Imágenes). Sin ella no se sabe dónde están los modelos.' })] });
  }
  const inst = resolver(carpeta);
  if (!inst.ok) {
    return grupo({ id: G, nombre, carpetas: [{ ruta: carpeta, existe: esCarpeta(carpeta) }], elementos: [elemento({ grupo: G, clave: 'comfyui', nombre: 'ComfyUI', tipo: 'app', estado: 'falta', ruta: carpeta, pista: 'I', detalle: inst.motivo })] });
  }
  const raizComfy = path.dirname(inst.main);
  const modelos = path.join(raizComfy, 'models');
  const nodos = path.join(raizComfy, 'custom_nodes');
  const conExtra = esArchivo(path.join(raizComfy, 'extra_model_paths.yaml'));
  const avisos = conExtra ? ['Hay un extra_model_paths.yaml: lo que no está en models\\ puede estar en una de sus rutas (no se leen).'] : [];
  const elementos = [elemento({ grupo: G, clave: 'comfyui', nombre: `ComfyUI (${inst.tipo})`, tipo: 'app', estado: 'presente', ruta: inst.cwd, pista: 'I' })];

  const { lista, paquetes, lorasInactivas } = pedidos(imagenes);
  const usados = new Set();
  for (const p of lista.values()) {
    const u = ubicar(modelos, p.tipo, p.archivo);
    const clave = `${p.tipo}/${p.archivo.replace(/\\/g, '/')}`;
    if (u.invalido) {
      elementos.push(elemento({ grupo: G, clave, nombre: p.archivo, tipo: p.tipo, estado: 'desconocido', usos: [...p.usos], pista: 'I', detalle: 'El nombre no es una ruta relativa válida.' }));
      continue;
    }
    usados.add(u.relativa.toLowerCase());
    if (u.ruta) {
      const t = tamanoDe(u.ruta);
      elementos.push(elemento({ grupo: G, clave, nombre: p.archivo, tipo: p.tipo, estado: 'presente', ruta: u.ruta, tamano: t ? t.bytes : null, usos: [...p.usos], pista: 'I' }));
      continue;
    }
    const f = fuentes.get(u.relativa.toLowerCase());
    const nodo = LO_BAJA_EL_NODO[p.tipo];
    const detalle = f ? `Falta en ${CARPETAS[p.tipo].join(' o ')}.`
      : nodo ? `Lo baja ${nodo} la primera vez que se usa.`
      : `Falta en ${CARPETAS[p.tipo].join(' o ')}. No hay una fuente conocida: se baja a mano (${NOMBRE_TIPO[p.tipo]}).`;
    elementos.push(elemento({
      grupo: G, clave, nombre: p.archivo, tipo: p.tipo, estado: conExtra ? 'desconocido' : 'falta', ruta: u.esperada,
      usos: [...p.usos], pista: 'I', descarga: descargaDe(f), detalle
    }));
  }
  // Las LoRAs inactivas: si están, son de Lagrange (no van a «sin uso»); si faltan, no se piden.
  for (const archivo of lorasInactivas) {
    const u = ubicar(modelos, 'lora', archivo);
    if (!u.ruta) continue;
    usados.add(u.relativa.toLowerCase());
    const t = tamanoDe(u.ruta);
    elementos.push(elemento({ grupo: G, clave: `lora/${archivo.replace(/\\/g, '/')}`, nombre: archivo, tipo: 'lora', estado: 'presente', ruta: u.ruta, tamano: t ? t.bytes : null, usos: ['LoRA inactiva'], pista: 'I' }));
  }
  for (const [id, usos] of paquetes) {
    let hallado = null;
    try { hallado = fs.readdirSync(nodos, { withFileTypes: true }).find((e) => e.isDirectory() && !e.isSymbolicLink() && e.name.toLowerCase() === id.toLowerCase()); } catch {}
    elementos.push(elemento({
      grupo: G, clave: `nodos/${id}`, nombre: id, tipo: 'custom-node', estado: hallado ? 'presente' : 'falta',
      ruta: path.join(nodos, hallado ? hallado.name : id), usos: [...usos], pista: 'I',
      detalle: hallado ? null : 'Falta el paquete de nodos: se instala desde el Manager de ComfyUI o con git clone en custom_nodes.'
    }));
  }
  return grupo({
    id: G, nombre, avisos,
    carpetas: [{ ruta: inst.cwd, existe: true }, { ruta: modelos, existe: esCarpeta(modelos) }, { ruta: nodos, existe: esCarpeta(nodos) }],
    elementos,
    sinUso: sinUsoEn(modelos, usados)
  });
}

module.exports = { CARPETAS, CARGADORES, PAQUETES, pedidos, ubicar, sinUsoEn, grupoImagenes };
