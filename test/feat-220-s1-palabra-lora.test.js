/**
 * FEAT-220 S1 — La palabra clave de cada LoRA: la validación (estricta en el PUT, tolerante al leer), lo que ve Desktop
 * (v2), cómo entra al prompt (`componerPrompt`, `palabrasDe`, `armarPedido`, la edición), que el peso del usuario gana,
 * `ajustarAlCaso` y la línea de daemon.log. El taller (abrir una imagen, los preparados y la plantilla) va en
 * feat-214-s0-taller.
 *
 * Sin red, sin agy y sin ComfyUI.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat220-'));
process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(raiz, 'datos');
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '1234567890:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
fs.mkdirSync(process.env.TELEGRAM_BRIDGE_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.LAGRANGE_ALMAS_DIR, { recursive: true });

const { check, group, report } = require('./lib/assert');
const RAIZ = path.join(__dirname, '..');
const importar = (rel) => import(pathToFileURL(path.join(RAIZ, rel)).href);
const A = require('../mcp-server/lib/ajustes-imagenes.js');
const P = require('../mcp-server/imagenes/perfiles.js');
const C = require('../mcp-server/imagenes/casos.js');
const sondaVision = require('../mcp-server/imagenes/sonda-vision.js');

const PNG = sondaVision.pngSolido(8, [10, 200, 10]);
const copia = (o) => JSON.parse(JSON.stringify(o));
const config = (comfy = {}) => { const d = A.defectos(); return { ...d, comfyui: { ...d.comfyui, ...comfy } }; };
const WAI = 'WAI-Nsfw-Illustrious-17.safetensors';
const BASE = 'sd_xl_base_1.0.safetensors';
const PI = P.PERFILES.get('sdxl-illustrious');
const SD = P.PERFILES.get('sdxl');
const KONTEXT = P.PERFILES.get('flux-kontext');
const PONY = P.PERFILES.get('sdxl-pony');
const lora = (extra = {}) => ({ archivo: 'char.safetensors', clave: 'personaje', familias: ['sdxl'], fuerza: 0.8, activo: true, ...extra });
const tira = (f) => { try { f(); return null; } catch (e) { return e; } };
const aplica = (pedido, datos = {}) => A.aplicarImagenes({ imagenes: copia(datos) }, pedido).imagenes;

async function main() {
  const { datosDe, armarPedido, crearComfyui, lineaDeImagen } = await importar('telegram-bridge/imagenes/comfyui.js');
  const { ajustesV2 } = await importar('telegram-bridge/web/v2/ajustes.js');

  // ---------------------------------------------------------- validación
  await group('La palabra: validación estricta (PUT)', () => {
    const v = A.validarLoras([lora({ palabra: '  char_name, red coat  ' })]);
    check('vale, recortada', v.ok && v.loras[0].palabra === 'char_name, red coat');
    check('sin palabra, sin la clave', !('palabra' in A.validarLoras([lora()]).loras[0]));
    check("null y '' no dejan la clave", !('palabra' in A.validarLoras([lora({ palabra: null })]).loras[0]) && !('palabra' in A.validarLoras([lora({ palabra: '' })]).loras[0]));
    for (const [mala, qué] of [['x'.repeat(121), 'más de 120'], ['a\nb', 'salto de línea'], ['a\u0007', 'control'], ['{{prompt}}', '{{'], ['a}}', '}}'], ['((((', 'sin etiqueta'], [',,', 'solo comas'], [5, 'un número']]) {
      const r = A.validarLoras([lora({ palabra: mala })]);
      check(`${qué}: 400 con su campo`, !r.ok && r.campo === 'loras.0.palabra', JSON.stringify(r));
    }
    check('el PUT con una mala: ErrorAjuste en imagenes.comfyui.loras.0.palabra', tira(() => aplica({ comfyui: { loras: [lora({ palabra: 'a\nb' })] } })).campo === 'imagenes.comfyui.loras.0.palabra');
    const guardado = aplica({ comfyui: { loras: [lora({ palabra: 'char_name' })] } });
    check('el PUT la guarda', guardado.comfyui.loras[0].palabra === 'char_name');
    check('un PUT sin la clave conserva la guardada', aplica({ comfyui: { loras: [lora({ fuerza: 0.5 })] } }, guardado).comfyui.loras[0].palabra === 'char_name');
    check('null la saca', !('palabra' in aplica({ comfyui: { loras: [lora({ palabra: null })] } }, guardado).comfyui.loras[0]));
    check("'' la saca", !('palabra' in aplica({ comfyui: { loras: [lora({ palabra: '' })] } }, guardado).comfyui.loras[0]));
    const aMano = { comfyui: { loras: [lora({ palabra: 5 })] } };
    check('una guardada que no vale (puesta a mano) no se copia', !('palabra' in aplica({ comfyui: { loras: [lora()] } }, aMano).comfyui.loras[0]));
    check('modelos y palabra se conservan juntas', (() => { const g = aplica({ comfyui: { loras: [lora({ palabra: 'w', modelos: [WAI] })] } }); const n = aplica({ comfyui: { loras: [lora()] } }, g).comfyui.loras[0]; return n.palabra === 'w' && n.modelos[0] === WAI; })());
    check('loras_palabras: booleano en el PUT', aplica({ comfyui: { loras_palabras: false } }).comfyui.loras_palabras === false && /loras_palabras/.test(tira(() => aplica({ comfyui: { loras_palabras: 'no' } })).campo));
  });

  await group('La palabra: lectura tolerante (normalizar)', () => {
    const n = A.normalizar({ comfyui: { loras: [lora({ palabra: 'a\nb' }), lora({ archivo: 'otra.safetensors', clave: 'otra', palabra: 'ok_word' })] } });
    check('una palabra mala no tira las LoRAs: quedan las dos', n.imagenes.comfyui.loras.length === 2);
    check('la mala queda sin palabra; la buena con la suya', !('palabra' in n.imagenes.comfyui.loras[0]) && n.imagenes.comfyui.loras[1].palabra === 'ok_word');
    check('con un aviso que nombra la LoRA', n.avisos.some((a) => /loras\.0\.palabra/.test(a) && /«personaje»/.test(a)), JSON.stringify(n.avisos));
    const otro = A.normalizar({ comfyui: { loras: [lora({ fuerza: 5 }), lora({ archivo: 'b.st', clave: 'b' })] } });
    check('otro campo malo sigue tirando la lista entera, con un aviso', otro.imagenes.comfyui.loras.length === 0 && otro.avisos.filter((a) => /se ignoran los LoRAs/.test(a)).length === 1);
    check('loras_palabras: true por defecto, false se respeta', A.defectos().comfyui.loras_palabras === true && A.normalizar({ comfyui: { loras_palabras: false } }).imagenes.comfyui.loras_palabras === false);
  });

  await group('Lo que ve Desktop (v2)', () => {
    const v = ajustesV2({ imagenes: A.leerImagenes({ imagenes: { comfyui: { loras: [lora({ palabra: 'char_name' }), lora({ archivo: 'b.st', clave: 'b' })] } } }).imagenes }).imagenes;
    check('loras_palabras (la señal) y la palabra', v.comfyui.loras_palabras === true && v.comfyui.loras[0].palabra === 'char_name');
    check('una LoRA sin palabra va sin la clave', !('palabra' in v.comfyui.loras[1]));
    const apagada = ajustesV2({ imagenes: A.leerImagenes({ imagenes: { comfyui: { loras_palabras: false } } }).imagenes }).imagenes;
    check('loras_palabras: false llega como false', apagada.comfyui.loras_palabras === false);
  });

  // ---------------------------------------------------------- el prompt
  await group('componerPrompt y palabrasDe', () => {
    check('sdxl sin palabras: el texto exacto (feat-216:85)', JSON.stringify(P.componerPrompt(SD, { prompt: 'a cat,  on a roof', negativo: 'blurry', seguro: true })) === JSON.stringify({ prompt: 'a cat,  on a roof', negativo: 'blurry' }));
    const sd = P.componerPrompt(SD, { prompt: 'a cat,  on a roof', palabras: ['char_name'] });
    check('sdxl con palabra: al principio, y el prompt se normaliza', sd.prompt === 'char_name, a cat, on a roof' && sd.agregadas === 1, JSON.stringify(sd));
    const w = P.componerPrompt(PI, { prompt: '1girl, smile', seguro: false, palabras: ['char_name'] });
    check('WAI: después del prefijo, antes del prompt', w.prompt.endsWith('char_name, 1girl, smile') && w.prompt.indexOf('char_name') > w.prompt.indexOf('masterpiece'), w.prompt);
    const peso = P.componerPrompt(SD, { prompt: '1girl, (red_coat:1.3)', palabras: ['red coat'] });
    check('ya escrita con peso: gana la del usuario, sin agregar', peso.prompt === '1girl, (red_coat:1.3)' && peso.agregadas === 0, JSON.stringify(peso));
    const varias = P.componerPrompt(SD, { prompt: 'Red Coat, smile', palabras: ['char_name, red coat'] });
    check('una palabra con varias etiquetas: solo la que falta', varias.prompt === 'char_name, Red Coat, smile' && varias.agregadas === 1, JSON.stringify(varias));
    const pony = copia(PONY);
    check('palabrasDe con modo seguro: se saca lo que el modo seguro quita', JSON.stringify(C.palabrasDe([{ palabra: 'char_name, nsfw' }], pony, true)) === JSON.stringify(['char_name']), JSON.stringify(C.palabrasDe([{ palabra: 'char_name, nsfw' }], pony, true)));
    check('palabrasDe: una que queda vacía no cuenta', C.palabrasDe([{ palabra: 'nsfw' }], pony, true).length === 0);
    check('palabrasDe con activas: false, ninguna', C.palabrasDe([{ palabra: 'x' }], SD, false, false).length === 0);
    check('palabrasDe en un perfil sin pesos (Kontext): sin pesos', C.palabrasDe([{ palabra: '(char_name:1.3)' }], KONTEXT)[0] === 'char_name');
    check('palabrasDe en uno con pesos: los deja', C.palabrasDe([{ palabra: '(char_name:1.3)' }], SD)[0] === '(char_name:1.3)');
    check('conPalabra: sin texto, sin la clave', !('palabra' in C.conPalabra({ clave: 'a' }, '  ')) && C.conPalabra({ clave: 'a' }, ' w ').palabra === 'w');
    const l = C.lorasDe(config({ loras: [lora({ palabra: 'w' }), lora({ archivo: 'b.st', clave: 'b' })] }), 'sdxl');
    check('lorasDe: con palabra si tiene; sin la clave si no', l[0].palabra === 'w' && !('palabra' in l[1]));
  });

  await group('La edición: las palabras solo en el positivo del flujo', () => {
    const base = { caso: 'edicion', modelo: 'k.safetensors', perfil: KONTEXT, instruccion: 'make it night', ancho: 1024, alto: 1024, palabras: ['char_name'] };
    const solo = datosDe({ ...base, marcadores: ['instruccion'] });
    check('Kontext con {{instruccion}}: van en la instrucción, no en el prompt', solo.instruccion === 'char_name, make it night' && !String(solo.prompt).includes('char_name'), JSON.stringify({ i: solo.instruccion, p: solo.prompt }));
    const sinMarcador = datosDe({ ...base, marcadores: ['prompt'] });
    check('sin {{instruccion}}: el prompt es la instrucción, con la palabra', sinMarcador.prompt === 'char_name, make it night');
    const dos = datosDe({ ...base, prompt: 'a cat', marcadores: ['prompt', 'instruccion'] });
    check('con los dos marcadores: solo en la instrucción', dos.instruccion.startsWith('char_name') && dos.prompt === 'a cat');
  });

  await group('armarPedido', () => {
    const arma = ({ sec = config({ loras: [lora({ palabra: 'char_name' })] }), loras = [{ clave: 'personaje', archivo: 'char.safetensors', fuerza: 0.8, palabra: 'char_name' }], cat = null, prompt = '1girl', perfil = SD, modelo = BASE, ancho = 1024 } = {}) =>
      armarPedido({ seccion: sec, caso: 'nueva', modelo, perfil, pedido: { prompt, negativo: '', ancho, alto: ancho, semilla: 7 }, loras, catalogo: cat, log: () => {} });
    const a = arma();
    check('la palabra entra, y lora_1 sigue', a.ok && a.datos.prompt === 'char_name, 1girl' && a.datos.lora_1 === 'char.safetensors' && a.palabras === 1, JSON.stringify(a.datos && a.datos.prompt));
    const cat = { checkpoints: [{ valor: BASE }], unets: [], clips: [], vaes: [], loras: [{ valor: 'otra.safetensors' }], nodos: new Set() };
    const salteada = arma({ cat });
    check('una LoRA que ComfyUI no tiene no pone su palabra', salteada.datos.prompt === '1girl' && salteada.palabras === 0);
    const apagada = arma({ sec: config({ loras_palabras: false }) });
    check('loras_palabras: false, ninguna', apagada.datos.prompt === '1girl' && apagada.palabras === 0 && apagada.datos.lora_1 === 'char.safetensors');
    const hires = arma({ sec: config({ hires_de: { 'sdxl-illustrious': true } }), perfil: PI, modelo: WAI, ancho: 1088 });
    check('con la plantilla hires y una LoRA: lora_1 y la palabra', hires.ok && hires.hires === 'latente' && hires.datos.lora_1 === 'char.safetensors' && hires.datos.prompt.includes('char_name, 1girl'));
    const ya = arma({ prompt: '(char_name:1.2), 1girl' });
    check('ya en el pedido con peso: queda la del pedido y no cuenta', ya.datos.prompt === '(char_name:1.2), 1girl' && ya.palabras === 0);
  });

  await group('Ronda 1 de la implementación', () => {
    check('controles en los bordes también se rechazan', !A.validarLoras([lora({ palabra: 'char_name\n' })]).ok && !A.validarLoras([lora({ palabra: '\tchar_name' })]).ok);
    check('palabrasDe no deja pasar una sin etiqueta con letra (un preparado a mano)', C.palabrasDe([{ palabra: '(((( ' }, { palabra: '---' }, { palabra: 'a\nb' }, { palabra: '{{prompt}}' }], SD).length === 0);
    check('conPalabra valida: una mala no se copia', !('palabra' in C.conPalabra({ clave: 'x' }, 'a\nb')) && !('palabra' in C.conPalabra({ clave: 'x' }, 'a}}')));
    const ya = P.componerPrompt(SD, { prompt: 'a cat,  on a roof', palabras: ['a cat'] });
    check('todas ya escritas: el prompt igual se normaliza, sin agregar', ya.prompt === 'a cat, on a roof' && ya.agregadas === 0, JSON.stringify(ya));
    const grupo = P.componerPrompt(SD, { prompt: '1girl', palabras: ['(char_name, red coat:1.2)'] });
    check('un grupo con peso cuenta sus partes', grupo.agregadas === 2 && grupo.prompt === '(char_name, red coat:1.2), 1girl', JSON.stringify(grupo));
    const l = (palabra) => [{ clave: 'personaje', archivo: 'char.safetensors', fuerza: 0.8, palabra }];
    const kontext = 'flux1-kontext.safetensors';
    const ed = armarPedido({ seccion: config({ modelo_edicion: kontext }), caso: 'edicion', modelo: kontext, perfil: KONTEXT, pedido: { prompt: '', instruccion: 'make it night', ancho: 1024, alto: 1024 }, loras: l('char_name'), catalogo: null, log: () => {} });
    check('armarPedido en edición (Kontext): la palabra en la instrucción, y cuenta', ed.ok && ed.datos.instruccion === 'char_name, make it night' && ed.palabras === 1, JSON.stringify(ed.ok ? { i: ed.datos.instruccion, n: ed.palabras } : ed));
    const peso = armarPedido({ seccion: config(), caso: 'nueva', modelo: BASE, perfil: SD, pedido: { prompt: C.ajustarAlCaso({ caso: 'nueva', prompt: '1girl, (red_coat:1.3), smile', loras: ['personaje'] }, 'nueva', { perfil: SD, seguro: false, tope: 450, huecos: 4, loras: l('red_coat') }).prompt, ancho: 1024, alto: 1024 }, loras: l('red_coat'), catalogo: null, log: () => {} });
    check('ajustarAlCaso → armarPedido: (red_coat:1.3) queda y no se agrega red_coat', peso.ok && peso.datos.prompt === '1girl, (red_coat:1.3), smile' && peso.palabras === 0, peso.datos && peso.datos.prompt);
    const seguro = armarPedido({ seccion: config(), caso: 'nueva', modelo: 'ponyDiffusionV6XL.safetensors', perfil: PONY, pedido: { prompt: '1girl', ancho: 1024, alto: 1024 }, loras: l('nsfw'), catalogo: null, log: () => {} });
    check('Pony con modo seguro y la palabra nsfw: no entra ni cuenta', seguro.ok && !/(^|, )nsfw(,|$)/.test(seguro.datos.prompt) && seguro.palabras === 0, seguro.datos && seguro.datos.prompt);
  });

  await group('Ronda 2 de la implementación', () => {
    check('Kontext (sin pesos): una palabra con varias etiquetas pesadas queda sin ningún peso', C.palabrasDe([{ palabra: '(char_name:1.2, red coat:1.3)' }], KONTEXT)[0] === 'char_name, red coat', JSON.stringify(C.palabrasDe([{ palabra: '(char_name:1.2, red coat:1.3)' }], KONTEXT)));
    const pony = P.componerPrompt(PONY, { prompt: '1girl', seguro: true, palabras: C.palabrasDe([{ palabra: 'nsfw, char_name' }], PONY, true) });
    check('palabrasDe + componerPrompt con modo seguro (Pony): char_name sí, nsfw no', /char_name, 1girl$/.test(pony.prompt) && !/(^|, )nsfw(,|$)/.test(pony.prompt) && pony.agregadas === 1, pony.prompt);
    const F = require('../mcp-server/imagenes/flujos.js');
    const kontext = 'flux1-kontext.safetensors';
    const sec = config({ modelo_edicion: kontext });
    const real = F.resolverFlujo(sec, KONTEXT, 'edicion');
    const dos = armarPedido({ seccion: sec, caso: 'edicion', modelo: kontext, perfil: KONTEXT, pedido: { prompt: 'a cat', instruccion: 'make it night', ancho: 1024, alto: 1024 }, loras: [{ clave: 'p', archivo: 'p.safetensors', fuerza: 1, palabra: 'char_name' }], catalogo: null, log: () => {},
      resolverFlujo: () => ({ ...real, marcadores: [...new Set([...real.marcadores, 'prompt', 'instruccion'])] }) });
    check('armarPedido con un flujo de los dos marcadores: solo en la instrucción', dos.ok && dos.datos.instruccion === 'char_name, make it night' && !String(dos.datos.prompt).includes('char_name'), JSON.stringify(dos.ok ? { i: dos.datos.instruccion, p: dos.datos.prompt } : dos));
  });

  await group('ajustarAlCaso: el peso del usuario llega intacto', () => {
    const l = { clave: 'personaje', archivo: 'char.safetensors', fuerza: 0.8, palabra: 'red_coat' };
    const d = { perfil: SD, seguro: false, tope: 450, huecos: 4, loras: [l] };
    const r = C.ajustarAlCaso({ caso: 'nueva', prompt: '1girl, (red_coat:1.3), smile', loras: ['personaje'] }, 'nueva', d);
    check('el prompt conserva (red_coat:1.3) y la LoRA va con su palabra', r && r.prompt.includes('(red_coat:1.3)') && r.loras[0].palabra === 'red_coat');
    const fin = P.componerPrompt(SD, { prompt: r.prompt, palabras: C.palabrasDe(r.loras, SD) });
    check('el positivo final no agrega red_coat', fin.prompt === '1girl, (red_coat:1.3), smile' && fin.agregadas === 0);
  });

  await group('La línea de daemon.log', async () => {
    const r = { nombre: 'sdxl/nueva' };
    const base = { caso: 'nueva', perfil: SD, modelo: BASE, resuelto: r, datos: {}, hires: false, pedida: { ancho: 8, alto: 8 }, real: { ancho: 8, alto: 8 }, segundos: 3 };
    check('1 palabra, después de las LoRA', lineaDeImagen({ ...base, loras: 1, palabras: 1 }) === `[imagenes] Lista (nueva): perfil sdxl, modelo ${BASE}, 8×8, sin hires, flujo sdxl/nueva, 1 LoRA, 1 palabra, 3 s.`);
    check('2 palabras', lineaDeImagen({ ...base, loras: 2, palabras: 2 }).includes(', 2 LoRA, 2 palabras, 3 s.'));
    check('sin palabras, la línea de siempre', lineaDeImagen({ ...base, loras: 1 }) === `[imagenes] Lista (nueva): perfil sdxl, modelo ${BASE}, 8×8, sin hires, flujo sdxl/nueva, 1 LoRA, 3 s.`);
    // generar entero: la cuenta llega al log, sin el prompt.
    const logs = [];
    const resp = (cuerpo) => ({ ok: true, status: 200, json: async () => cuerpo });
    const fetchImpl = async (url) => {
      const u = new URL(url);
      if (u.pathname === '/prompt') return resp({ prompt_id: 'p1', node_errors: {} });
      if (u.pathname === '/queue') return resp({ queue_running: [], queue_pending: [] });
      if (u.pathname === '/history/p1') return resp({ p1: { status: { completed: true }, outputs: { 9: { images: [{ filename: 'a.png', subfolder: '', type: 'output' }] } } } });
      if (u.pathname === '/view') return { ok: true, status: 200, arrayBuffer: async () => PNG.buffer.slice(PNG.byteOffset, PNG.byteOffset + PNG.length) };
      return resp({});
    };
    const g = crearComfyui({ config: config(), catalogoDe: () => null, fetchImpl, esperar: async () => {}, log: (m) => logs.push(m) });
    const out = await g.generar({ caso: 'nueva', modelo: BASE, perfil: SD, prompt: 'un faro secreto', ancho: 1024, alto: 1024, loras: [{ clave: 'personaje', archivo: 'char.safetensors', fuerza: 0.8, palabra: 'char_name' }], destino: path.join(raiz, 'lista') });
    const linea = logs.find((x) => x.startsWith('[imagenes] Lista')) || '';
    check('generar: «1 LoRA, 1 palabra» en el log, sin el prompt', out.ok && linea.includes(', 1 LoRA, 1 palabra,') && !logs.some((x) => x.includes('faro')), linea);
    check('generar: el turno sigue con {clave, fuerza}', JSON.stringify(out.loras) === JSON.stringify([{ clave: 'personaje', fuerza: 0.8 }]));
  });

  try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {}
  report();
}

main().catch((err) => { try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {} console.error(err); process.exit(1); });
