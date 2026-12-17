/**
 * FEAT-266 S1 — El grupo «Imágenes (ComfyUI)» del inventario y las fuentes de descarga.
 *
 * Una instalación portable falsa en una carpeta temporal: lo pedido por la configuración (modelo, perfil, hires,
 * LoRAs, máscara, taller) presente o faltante, «Lagrange no lo usa», los custom nodes, los enlaces que no se siguen y
 * las fuentes que se aceptan o se descartan. Nada consulta ComfyUI ni la red.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { check, group, report } = require('./lib/assert');
const { leerSeccion } = require('../mcp-server/lib/ajustes-imagenes.js');
const { grupoImagenes } = require('../mcp-server/inventario/imagenes.js');
const fuentesLib = require('../mcp-server/inventario/fuentes.js');
const { armar } = require('../mcp-server/inventario/index.js');

const borrar = (d) => { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); } catch {} };
const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat266-'));
const escribir = (p, t = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };

/** Un ComfyUI portable: `python_embeded\python.exe` y `ComfyUI\main.py`. Devuelve la carpeta de modelos. */
function portable(nombre) {
  const r = path.join(raiz, nombre);
  escribir(path.join(r, 'python_embeded', 'python.exe'));
  escribir(path.join(r, 'ComfyUI', 'main.py'));
  fs.mkdirSync(path.join(r, 'ComfyUI', 'custom_nodes'), { recursive: true });
  return { carpeta: r, modelos: path.join(r, 'ComfyUI', 'models'), nodos: path.join(r, 'ComfyUI', 'custom_nodes') };
}

const lora = (archivo, extra = {}) => ({ archivo, clave: archivo.slice(0, 8).replace(/[^a-z0-9]/gi, 'x'), familias: ['sdxl'], fuerza: 0.8, activo: true, ...extra });
const imagenesDe = (comfyui, extra = {}) => leerSeccion({ imagenes: { comfyui, ...extra } }).imagenes;
const por = (g, nombre) => g.elementos.find((e) => e.nombre === nombre);
const enSinUso = (g, archivo) => g.sin_uso.some((x) => path.basename(x.ruta) === archivo);

(async () => {
  await group('sin carpeta o con una que no es ComfyUI', () => {
    const g = grupoImagenes({ imagenes: imagenesDe({}) });
    check('sin carpeta: ComfyUI no-configurado, pista I', g.elementos.length === 1 && g.elementos[0].estado === 'no-configurado' && g.elementos[0].pista === 'I');
    const vacia = path.join(raiz, 'vacia');
    fs.mkdirSync(vacia);
    const g2 = grupoImagenes({ imagenes: imagenesDe({ arranque: { carpeta: vacia } }) });
    check('carpeta sin ComfyUI: falta con el motivo', g2.elementos[0].estado === 'falta' && /no encontré ComfyUI/.test(g2.elementos[0].detalle), g2.elementos[0].detalle);
  });

  await group('lo pedido: presente, falta, fuente y «sin uso»', () => {
    const p = portable('a');
    escribir(path.join(p.modelos, 'checkpoints', 'WAI-Nsfw-Illustrious-17.safetensors'), 'abcd');
    escribir(path.join(p.modelos, 'loras', 'activa.safetensors'));
    escribir(path.join(p.modelos, 'loras', 'inactiva.safetensors'));
    escribir(path.join(p.modelos, 'loras', 'suelta.safetensors'), '1234567890');
    escribir(path.join(p.modelos, 'vae_approx', 'taesd_decoder.safetensors'));
    escribir(path.join(p.modelos, 'controlnet', 'sub', 'cn.pth'));
    fs.mkdirSync(path.join(p.modelos, 'LLM', 'Otro-modelo'), { recursive: true });
    escribir(path.join(p.modelos, 'LLM', 'Otro-modelo', 'model.safetensors'));
    fs.mkdirSync(path.join(p.nodos, 'ComfyUI-SAM2'));
    const imagenes = imagenesDe({
      arranque: { carpeta: p.carpeta },
      modelo: 'WAI-Nsfw-Illustrious-17.safetensors',
      perfil_de: { 'WAI-Nsfw-Illustrious-17.safetensors': 'sdxl-illustrious' },
      hires_de: { 'sdxl-illustrious': true },
      hires_modelo_de: { 'sdxl-illustrious': '4x-UltraSharp.safetensors' },
      loras: [lora('activa.safetensors'), lora('inactiva.safetensors', { activo: false }), lora('perdida.safetensors', { activo: false })],
      mascara: 'sam2',
      retoque: 'crop-stitch'
    }, { taller: { activo: true } });
    const { fuentes } = fuentesLib.cargar();
    const g = grupoImagenes({ imagenes, fuentes });
    const wai = por(g, 'WAI-Nsfw-Illustrious-17.safetensors');
    check('el modelo principal está, con su tamaño y sus usos', wai && wai.estado === 'presente' && wai.tamano === 4 && wai.usos.includes('modelo principal'), JSON.stringify(wai));
    const hires = por(g, '4x-UltraSharp.safetensors');
    check('el reescalador del hires falta y tiene fuente (Hugging Face, sin la URL ni el hash)',
      hires && hires.estado === 'falta' && hires.descarga && hires.descarga.fuente === 'huggingface.co' && hires.descarga.token === null && !('url' in hires.descarga) && !('sha256' in hires.descarga), JSON.stringify(hires));
    check('la ruta esperada de lo que falta es la primera carpeta de su tipo', hires.ruta === path.join(p.modelos, 'upscale_models', '4x-UltraSharp.safetensors'));
    check('la LoRA activa está', por(g, 'activa.safetensors').estado === 'presente');
    check('la LoRA inactiva que está se lista como inactiva y no va a «sin uso»', por(g, 'inactiva.safetensors').usos.includes('LoRA inactiva') && !enSinUso(g, 'inactiva.safetensors'));
    check('la LoRA inactiva que falta no se pide', !por(g, 'perdida.safetensors'));
    check('la máscara sam2: el archivo de la URL del nodo (sam2.1_…), con fuente', por(g, 'sam2.1_hiera_base_plus.pt') && por(g, 'sam2.1_hiera_base_plus.pt').estado === 'falta' && por(g, 'sam2.1_hiera_base_plus.pt').descarga);
    check('GroundingDINO y BERT, que baja el nodo', por(g, 'groundingdino_swint_ogc.pth') && por(g, 'bert-base-uncased') && /ComfyUI-SAM2/.test(por(g, 'bert-base-uncased').detalle));
    check('el taller pide SeedVR2', por(g, 'seedvr2_3b_int8_convrot.safetensors') && por(g, 'seedvr2_ema_vae_fp16.safetensors'));
    check('custom nodes: SAM2 está, CropAndStitch falta', por(g, 'ComfyUI-SAM2').estado === 'presente' && por(g, 'ComfyUI-Inpaint-CropAndStitch').estado === 'falta');
    check('sin Florence2 si la máscara es sam2', !por(g, 'ComfyUI-Florence2') && !por(g, 'Florence-2-large'));
    check('«sin uso»: la LoRA suelta, el controlnet de una subcarpeta y la carpeta de LLM', enSinUso(g, 'suelta.safetensors') && enSinUso(g, 'cn.pth') && enSinUso(g, 'Otro-modelo'));
    check('«sin uso» no lista las vistas previas de ComfyUI (vae_approx)', !enSinUso(g, 'taesd_decoder.safetensors'));
    check('el total de «sin uso» suma los bytes', g.sin_uso_total.cantidad === g.sin_uso.length && g.sin_uso_total.bytes >= 10);
    check('los ids son estables y únicos', new Set(g.elementos.map((e) => e.id)).size === g.elementos.length && wai.id === 'imagenes:checkpoint/WAI-Nsfw-Illustrious-17.safetensors');
  });

  await group('enlaces, extra_model_paths y armar', async () => {
    const p = portable('b');
    const afuera = path.join(raiz, 'afuera');
    escribir(path.join(afuera, 'v6.safetensors'));
    fs.mkdirSync(p.modelos, { recursive: true });
    let junction = false;
    try { execFileSync('cmd', ['/c', 'mklink', '/J', path.join(p.modelos, 'checkpoints'), afuera], { stdio: 'ignore' }); junction = true; } catch {}
    const imagenes = imagenesDe({ arranque: { carpeta: p.carpeta }, modelo: 'v6.safetensors', retoque: 'no', mascara: 'no' });
    const g = grupoImagenes({ imagenes });
    if (junction) {
      check('un junction en models\\checkpoints no se sigue: el modelo falta', por(g, 'v6.safetensors').estado === 'falta');
      check('ni aparece en «sin uso»', !enSinUso(g, 'v6.safetensors'));
    } else {
      check('(sin mklink: se saltea el junction)', true);
    }
    escribir(path.join(p.carpeta, 'ComfyUI', 'extra_model_paths.yaml'), 'a: b');
    const g2 = grupoImagenes({ imagenes });
    check('con extra_model_paths.yaml lo que no está es desconocido, con aviso', por(g2, 'v6.safetensors').estado === 'desconocido' && g2.avisos.length === 1);
    const inv = await armar({ config: { imagenes: { comfyui: { arranque: { carpeta: p.carpeta }, modelo: 'v6.safetensors' } } }, rutaConfig: 'x', bridge: { datos: null, envArchivo: null, envBridge: {}, daemon: null }, motores: { resolverAgy: () => null, resolverClaude: () => ({ ok: false }), buscar: () => null }, ahora: () => new Date('2026-12-17T00:00:00Z') });
    check('armar: versión, fecha y el grupo de imágenes', inv.version === 1 && inv.generado === '2026-12-17T00:00:00.000Z' && inv.grupos[0].id === 'imagenes');
    if (junction) fs.rmdirSync(path.join(p.modelos, 'checkpoints'));
  });

  await group('fuentes: qué se acepta', () => {
    const sha = 'a'.repeat(64);
    const base = { destino: 'vae/x.safetensors', url: 'https://huggingface.co/o/r/resolve/main/x.safetensors', sha256: sha, token: null };
    const { fuentes, avisos } = fuentesLib.validar({ fuentes: [
      base,
      { ...base, destino: 'vae/x.safetensors' },
      { ...base, destino: 'vae/http.safetensors', url: 'http://huggingface.co/o/r/resolve/main/x.safetensors' },
      { ...base, destino: 'vae/otro.safetensors', url: 'https://example.com/x.safetensors' },
      { ...base, destino: 'vae/tok.safetensors', url: 'https://civitai.com/api/download/models/1?token=abc', token: 'civitai' },
      { ...base, destino: 'vae/civ.safetensors', url: 'https://civitai.com/api/download/models/1?fileId=2&type=VAE', token: 'civitai' },
      { ...base, destino: 'vae/sinsha.safetensors', sha256: 'corto' },
      { ...base, destino: '../fuera.safetensors' },
      { ...base, destino: 'C:/abs.safetensors' },
      { ...base, destino: 'solo.safetensors' },
      { ...base, destino: 'vae/tokmal.safetensors', token: 'github' },
      { ...base, destino: 'vae/hfconsulta.safetensors', url: 'https://huggingface.co/o/r/resolve/main/x.safetensors?download=1' }
    ] });
    check('quedan la de HF y la de Civitai con fileId y type', fuentes.size === 2 && fuentes.has('vae/x.safetensors') && fuentes.has('vae/civ.safetensors'), [...fuentes.keys()].join(', '));
    for (const m of ['repetida', 'solo https', 'host no aceptado', 'el token nunca va en la URL', 'sin sha256', 'destino inválido', 'token inválido', 'Hugging Face: /<repo>/resolve']) {
      check(`descarta: ${m}`, avisos.some((a) => a.includes(m)), avisos.join(' | '));
    }
    const reales = fuentesLib.cargar();
    check('fuentes.json del plugin carga entero, sin avisos', reales.avisos.length === 0 && reales.fuentes.size >= 20, reales.avisos.join(' | '));
  });

  borrar(raiz);
  report();
})();
