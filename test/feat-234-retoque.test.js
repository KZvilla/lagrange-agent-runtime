/**
 * FEAT-234 S3 — El refinador en el retoque: la zona cortada en la primera relación (D1), el prompt sin etiquetas de
 * escena (D2), el negativo del perfil (D3, decisión del usuario), la silueta con el caso libre (D4) y la línea del log.
 *
 * Sin red, sin agy y sin ComfyUI.
 */
require('./lib/home-falso').asegurarHomeFalso();
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat234r-'));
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
const K = require('../mcp-server/imagenes/clasificador.js');
const sondaVision = require('../mcp-server/imagenes/sonda-vision.js');

const PNG = sondaVision.pngSolido(8, [200, 10, 10]);
const json = (o) => JSON.stringify(o);
const hasta = async (cond, ms = 3000) => { const fin = Date.now() + ms; while (Date.now() < fin) { if (cond()) return true; await new Promise((r) => setTimeout(r, 5)); } return cond(); };
const QWEN = 'qwen-image-edit-2511.safetensors';
const WAI = 'WAI-Nsfw-Illustrious-17.safetensors';
const PONY = 'ponyDiffusionV6XL.safetensors';
const config = (extra = {}, comfy = {}) => { const d = A.defectos(); return { ...d, orden: ['comfyui'], alma_la_ve: false, ...extra, comfyui: { ...d.comfyui, modelo_edicion: QWEN, ...comfy } }; };
const auto = { manual: () => false };
const NEGATIVO_SDXL = 'blurry, low quality, distorted, deformed, watermark, text artifacts';
const FRASE = 'In a retouch leave "negativo" empty: the system takes care of it.';
const LINEAS_NEGATIVO = ['  Write a "negativo".', '  Write a "negativo" only if something specific must be avoided.'];
const visionQue = (r) => ({ vistas: [], async llamar(o) { this.vistas.push(o); return typeof r === 'function' ? r(o) : r; } });

async function main() {
  await group('D1 — la zona', async () => {
    const casos = [
      ['the cup on the right side of the table', 'the cup on the right side'],
      ['the teacup on the saucer', 'the teacup'],
      ['the teacup on the saucer on the table', 'the teacup'],
      ['the teacup on the right', 'the teacup on the right'],
      ['the cup to the left of the table', 'the cup to the left'],
      ['the teacup on top of the table', 'the teacup'],
      ['the cup on the top right', 'the cup on the top right'],
      ['the cup on the bottom left side of the tray', 'the cup on the bottom left side'],
      ['the cup at the far left', 'the cup at the far left'],
      ['the cup on the upper right', 'the cup on the upper right'],
      ['the girl sitting on the chair', 'the girl'],
      ['the girl sitting on the left', 'the girl on the left'],
      ['the eyes of the girl', 'the eyes of the girl'],
      ['the woman in red', 'the woman in red'],
      ['the girl with red hair', 'the girl with red hair'],
      ['the onion', 'the onion'],
      ['the tea set on the table', 'the tea set'],
      ['the ring', 'the ring'],
      ['on the table', 'on the table'],
      ['the teacup', 'the teacup']
    ];
    for (const [z, esperada] of casos) check(`«${z}» → «${esperada}»`, R.cortarZona(z) === esperada, R.cortarZona(z));
    // Una por cada relación de la lista.
    for (const rel of ['in front of', 'next to', 'against', 'beside', 'behind', 'below', 'above', 'under', 'near', 'over', 'on', 'at', 'by']) {
      check(`corta en «${rel}»`, R.cortarZona(`the cup ${rel} the vase`) === 'the cup', R.cortarZona(`the cup ${rel} the vase`));
    }
    check('dos veces da lo mismo que una', R.cortarZona(R.cortarZona('the cup on the right side of the table')) === 'the cup on the right side');
  });

  await group('D2 — el prompt', async () => {
    const l126 = R.limpiarRetoque({ zona: 'the teacup on the table', prompt: '1girl, solo, teacup, cup on table, glossy red ceramic cup, white interior, small handle, tableware, still life, close-up' });
    check('#126: sin 1girl, solo, still life ni close-up', l126.prompt === 'teacup, cup on table, glossy red ceramic cup, white interior, small handle, tableware' && json(l126.sacado.prompt) === json(['1girl', 'solo', 'still life', 'close-up']), json(l126));
    const l131 = R.limpiarRetoque({ zona: 'the teacup on the right', prompt: 'red porcelain teacup, glossy glaze, gold rim, small teacup body, clean white background' });
    check('#131: sin clean white background', l131.prompt === 'red porcelain teacup, glossy glaze, gold rim, small teacup body' && json(l131.sacado.prompt) === json(['clean white background']), json(l131));
    const limpio = 'red ceramic cup, glossy glaze, small handle, (red:1.2)';
    check('sin nada que sacar, igual palabra por palabra y sin sacado', R.limpiarRetoque({ zona: 'the cup', prompt: limpio }).prompt === limpio && !R.limpiarRetoque({ zona: 'the cup', prompt: limpio }).sacado.prompt);
    check('close-up of a red ceramic cup y rating_general quedan', R.limpiarRetoque({ zona: 'the cup', prompt: 'close-up of a red ceramic cup, rating_general' }).prompt === 'close-up of a red ceramic cup, rating_general');
    check('(solo:1.2), close_up y close up salen', R.limpiarRetoque({ zona: 'the cup', prompt: 'red cup, (solo:1.2), close_up, close up' }).prompt === 'red cup');
    check('un grupo con peso pierde solo el fondo', R.limpiarRetoque({ zona: 'the cup', prompt: '(red ceramic cup, white background:1.2), glossy glaze' }).prompt === '(red ceramic cup:1.2), glossy glaze');
    check('…y uno sin peso también', R.limpiarRetoque({ zona: 'the cup', prompt: '(red ceramic cup, white background), glossy glaze' }).prompt.startsWith('(red ceramic cup') && !R.limpiarRetoque({ zona: 'the cup', prompt: '(red ceramic cup, white background), glossy glaze' }).prompt.includes('background'));
    check('el prompt vacío: se limpia la instruccion', R.limpiarRetoque({ zona: 'the cup', prompt: '', instruccion: '1girl, solo, red cup' }).prompt === 'red cup');
    check('solo escena: va la zona, no el original', R.limpiarRetoque({ zona: 'the cup', prompt: '1girl, solo, close-up, still life' }).prompt === 'the cup');
    check('solo escena con instruccion: va la instruccion limpia', R.limpiarRetoque({ zona: 'the cup', prompt: '1girl, white background', instruccion: 'solo, red cup' }).prompt === 'red cup');
    check('una frase larga con el fondo, en un perfil de etiquetas, queda (I1, F5)', R.limpiarRetoque({ zona: 'the cup', prompt: 'a red cup on a white background' }).prompt === 'a red cup on a white background');
    check('…pero junto a otras etiquetas, una frase larga con el fondo sale (I2, F1)', R.limpiarRetoque({ zona: 'the cup', prompt: 'red cup, a blurred street background with bokeh' }).prompt === 'red cup');
    check('una zona vacía no la inventa (I1, F2)', R.limpiarRetoque({ zona: '', prompt: 'red cup' }).zona === '');
    check('el participio: lo sacado es la zona como vino (I1, F3)', R.limpiarRetoque({ zona: 'the girl sitting on the left', prompt: 'x' }).sacado.zona === 'the girl sitting on the left');
    check('en un perfil de prosa no corre', R.limpiarRetoque({ zona: 'the cup', prompt: 'a red cup on a white background' }, { estilo: 'natural' }).prompt === 'a red cup on a white background');
    const una = R.limpiarRetoque({ zona: 'the cup on the right side of the table', prompt: '1girl, red cup, white background' });
    const dos = R.limpiarRetoque({ zona: una.zona, prompt: una.prompt });
    check('dos veces dan los mismos campos que una', dos.zona === una.zona && dos.prompt === una.prompt && !Object.keys(dos.sacado).length);
  });

  await group('D3 — el negativo, en sanear', async () => {
    const sdxl = C.disponiblesDe(config(), { ...auto, desdeFoto: true });
    const r = R.sanear({ caso: 'retoque', zona: 'the cup on the saucer', prompt: 'red cup, white background', negativo: 'saucer, table' }, { disponibles: sdxl, desdeFoto: true, base: 'fija', caso: 'retoque', casoPedido: 'retoque' });
    check('sdxl: el negativo del perfil', r && r.negativo === NEGATIVO_SDXL, json(r));
    check('…con la zona y el prompt limpios', r.zona === 'the cup' && r.prompt.startsWith('red cup') && !r.prompt.includes('background'), json(r));
    check('…negativoRefinador y retoqueLimpio con lo sacado', r.negativoRefinador === 'saucer, table' && json(r.retoqueLimpio) === json({ zona: 'on the saucer', prompt: ['white background'], negativo: 'saucer, table' }), json(r));
    const sin = R.sanear({ caso: 'retoque', zona: 'the cup', prompt: 'red cup, clean' }, { disponibles: sdxl, desdeFoto: true, base: 'fija', caso: 'retoque', casoPedido: 'retoque', mensaje: 'cambiá la taza a rojo, sin manchas' });
    check('también con «sin manchas» en el mensaje: el del perfil', sin.negativo === NEGATIVO_SDXL && !sin.retoqueLimpio, json(sin));
    const conManchas = R.sanear({ caso: 'retoque', zona: 'the cup', prompt: 'red cup', negativo: 'stains' }, { disponibles: sdxl, desdeFoto: true, base: 'fija', caso: 'retoque', casoPedido: 'retoque', mensaje: 'cambiá la taza a rojo, sin manchas' });
    check('…aunque el refinador escriba «stains»', conManchas.negativo === NEGATIVO_SDXL && conManchas.negativoRefinador === 'stains');
    // Un perfil de prueba que distingue: negativo opcional con un por defecto propio.
    const prueba = JSON.parse(JSON.stringify(sdxl));
    prueba.retoque.perfil.prompt.negativo = 'opcional';
    prueba.retoque.perfil.prompt.negativoPorDefecto = 'por defecto de prueba';
    const p = R.sanear({ caso: 'retoque', zona: 'the cup', prompt: 'red cup', negativo: 'saucer' }, { disponibles: prueba, desdeFoto: true, base: 'fija', caso: 'retoque', casoPedido: 'retoque' });
    check('un perfil opcional con por defecto: el por defecto', p.negativo === 'por defecto de prueba', json(p));
    const fill = C.disponiblesDe(config({}, { retoque: 'fill', modelo_retoque: 'flux1-fill-dev.safetensors' }), { ...auto, desdeFoto: true });
    if (C.estaDisponible(fill, 'retoque')) {
      const f = R.sanear({ caso: 'retoque', zona: 'the cup on the saucer', prompt: 'a red cup on a white background', negativo: 'saucer' }, { disponibles: fill, desdeFoto: true, base: 'fija', caso: 'retoque', casoPedido: 'retoque' });
      check('flux-fill: negativo vacío y el prompt de prosa sin tocar', f.negativo === '' && f.prompt === 'a red cup on a white background' && f.zona === 'the cup', json(f));
    } else check('flux-fill disponible en el arnés', false, json(fill.retoque));
    for (const caso of ['nueva', 'variacion']) {
      const o = R.sanear({ caso, prompt: 'red cup, white background', negativo: 'saucer, table', zona: 'the cup on the saucer' }, { disponibles: sdxl, desdeFoto: true, base: caso === 'nueva' ? null : 'fija', caso, casoPedido: caso });
      check(`${caso}: el negativo del refinador y sin limpiar`, o && o.negativo === 'saucer, table' && o.prompt.includes('white background') && !o.retoqueLimpio && !o.negativoRefinador, json(o));
    }
    const ed = R.sanear({ caso: 'edicion', instruccion: 'make the cup red', prompt: 'red cup', negativo: 'saucer' }, { disponibles: sdxl, desdeFoto: true, base: 'fija', caso: 'edicion', casoPedido: 'edicion' });
    check('edicion: sin limpiar', ed && !ed.retoqueLimpio && !ed.negativoRefinador, json(ed));
    const rr = R.sanear({ caso: 'retoque', zona: 'the cup', prompt: '1girl, solo, close-up, still life' }, { disponibles: sdxl, desdeFoto: true, base: 'fija', caso: 'retoque', casoPedido: 'retoque' });
    check('un prompt que se vaciaría: sigue retoque, con la zona como prompt', rr && rr.caso === 'retoque' && rr.prompt === 'the cup' && rr.refinado === undefined, json(rr));
    check('retoqueLimpio solo cuando algo cambió', !R.sanear({ caso: 'retoque', zona: 'the cup', prompt: 'red cup' }, { disponibles: sdxl, desdeFoto: true, base: 'fija', caso: 'retoque', casoPedido: 'retoque' }).retoqueLimpio);
  });

  await group('D3 — el caso que baja en la cola', async () => {
    const sdxl = C.disponiblesDe(config(), { ...auto, desdeFoto: true });
    const r = R.sanear({ caso: 'retoque', zona: 'the cup', prompt: 'red cup', negativo: 'saucer, table' }, { disponibles: sdxl, desdeFoto: true, base: 'fija', caso: 'retoque', casoPedido: 'retoque' });
    const v = C.ajustarAlCaso(r, 'variacion', sdxl.variacion);
    check('bajado a variación: vuelve el negativo del refinador', v && v.negativo === 'saucer, table', json(v));
    const sigue = C.ajustarAlCaso(r, 'retoque', sdxl.retoque);
    check('sigue retoque: el del perfil', sigue && sigue.negativo === NEGATIVO_SDXL, json(sigue));
  });

  await group('D3 y D4 — la consigna', async () => {
    const d = C.disponiblesDe(config(), { ...auto, desdeFoto: true });
    const libre = R.consigna(d, { base: 'fija', conFoto: true });
    const lineaRetoque = libre.split('\n').find((l) => l.startsWith('- retoque:'));
    check('sin caso fijo: la línea del retoque tiene la frase del negativo y la silueta', lineaRetoque.includes(FRASE) && lineaRetoque.includes(R.SILUETA.slice(2)), lineaRetoque);
    const bloque = (s, caso) => { const l = s.split('\n'); const i = l.findIndex((x) => x.startsWith(`- ${caso}:`)); const fin = l.findIndex((x, j) => j > i && x.startsWith('- ')); return l.slice(i + 1, fin < 0 ? undefined : fin); };
    check('…su bloque no pide el negativo', !bloque(libre, 'retoque').some((x) => LINEAS_NEGATIVO.includes(x)));
    check('…y el de nueva sí, como hoy', bloque(libre, 'nueva').some((x) => LINEAS_NEGATIVO.includes(x)));
    const fija = R.consigna(d, { base: 'fija', conFoto: true, caso: 'retoque' });
    check('con el caso fijo: la frase del negativo, sin la silueta ni pedir el negativo', fija.includes(FRASE) && !fija.includes(R.SILUETA.slice(2)) && !fija.split('\n').some((x) => LINEAS_NEGATIVO.includes(x)), fija);
    check('…y la cláusula de siempre queda', fija.includes('if what must change is not there, choose "variacion" instead'));
    // Con candidatos y el retoque fijo: ni el bloque «Models:» ni SOBRE_MODELO_FIN piden el negativo.
    const cfg = config({}, { modelo: WAI, modelo_automatico: true, candidatos: [{ archivo: WAI, para: 'anime' }, { archivo: PONY, para: 'pony' }] });
    const dc = C.disponiblesDe(cfg, { ...auto, desdeFoto: true });
    const cands = C.candidatosDe(cfg, { ...auto, desdeFoto: true });
    check('el arnés tiene candidatos que retocan', Array.isArray(cands) && cands.some((c) => c.puede.includes('retoque')), json(cands));
    const conC = R.consigna(dc, { base: 'fija', conFoto: true, candidatos: cands, caso: 'retoque' });
    check('con candidatos y retoque fijo: ninguna línea pide el negativo', conC.includes('Models:') && !conC.split('\n').some((x) => LINEAS_NEGATIVO.includes(x)) && !conC.includes('Write "prompt" and "negativo"') && conC.includes('Write "prompt" with the rules of the model you chose.') && conC.includes(FRASE), conC);
    const conCLibre = R.consigna(dc, { base: 'fija', conFoto: true, candidatos: cands });
    check('con candidatos y caso libre: Models y SOBRE_MODELO_FIN como hoy, y la silueta', conCLibre.includes('Write "prompt" and "negativo" with the rules of the model you chose.') && conCLibre.includes(R.SILUETA.slice(2)));
    // sinNegativo no toca la edición: la consigna de una edición fija sale igual con y sin el cambio (ningún candidato edita).
    const edicion = R.consigna(dc, { base: 'fija', conFoto: true, candidatos: cands, caso: 'edicion' });
    check('edición fija: sin la frase del retoque en su bloque y pide la instrucción como hoy', !edicion.includes(R.SILUETA.slice(2)) && edicion.includes('- edicion:'), edicion);
    check('la consigna del clasificador también tiene la silueta', /contorno cambia/.test(K.CONSIGNA) && /coleta/.test(K.CONSIGNA));
    // flux-fill conserva su línea de «no negative».
    const fill = C.disponiblesDe(config({}, { retoque: 'fill', modelo_retoque: 'flux1-fill-dev.safetensors' }), { ...auto, desdeFoto: true });
    if (C.estaDisponible(fill, 'retoque')) {
      const cf = R.consigna(fill, { base: 'fija', conFoto: true, caso: 'retoque' });
      check('flux-fill: queda «This model has no negative prompt» y está la frase', cf.includes('This model has no negative prompt: leave "negativo" empty.') && cf.includes(FRASE), cf);
    }
  });

  await group('la cola: la línea «se sacó» y la ficha', async () => {
    const tareas = await importar('telegram-bridge/tareas.js');
    const { crearColaImagenes } = await importar('telegram-bridge/imagenes-cola.js');
    const clave = 'alya';
    const registro = { tarea: (id) => tareas.obtener(id), actualizar: (id, c) => tareas.actualizar(id, c) };
    const nuevaTarea = () => { const t = tareas.crear({ carril: 'alma', origen: 'telegram', sujeto: { tipo: 'alma', clave }, pedido: 'hola' }); tareas.actualizar(t.id, { estado: 'ok' }); return t.id; };
    const entrada = (id, n = 1) => (tareas.obtener(id).imagenes || []).find((e) => e.n === n);
    const prov = (id) => ({ id, async generar(op) { const ruta = `${op.destino}.png`; fs.writeFileSync(ruta, PNG); return { ok: true, ruta, tipo: 'image/png', ancho: op.ancho, alto: op.alto, semilla: 5, proveedor: id, modelo: op.modelo || null }; } });
    const adjuntos = path.join(raiz, 'datos', 'adjuntos');
    const foto = path.join(adjuntos, 'foto.png');
    fs.writeFileSync(foto, PNG);
    // Un refinador falso que responde como el real: la salida cruda pasa por `sanear` con el caso que da el clasificador.
    const refinadorQue = (salida) => ({ async refinar(o) { return { ...R.sanear(salida, { disponibles: o.disponibles, desdeFoto: o.desdeFoto, base: o.base, caso: o.caso, casoPedido: o.casoPedido }), refinado: true }; }, sinRefinar: R.sinRefinar });
    const clasificador = { async clasificar() { return { caso: 'retoque', cambio: '', motivo: 'solo el color' }; } };
    const corrida = async (salida) => {
      const logs = [];
      const id = nuevaTarea();
      const cola = crearColaImagenes({ registro, proveedor: (p) => (p === 'comfyui' ? prov('comfyui') : null), leerConfig: () => config(), refinador: refinadorQue(salida), clasificador, vision: { llamar: async () => ({ ok: false }) }, manual: () => false, catalogoDe: async () => null, catalogoEnCache: () => null, log: (m) => logs.push(m), env: process.env, dirAdjuntos: () => adjuntos, taller: { flujosElegibles: () => [], preparar() {}, fallo() {} } });
      cola.encolar({ tareaId: id, clave, pedido: 'la taza roja', mensaje: 'cambiá la taza a rojo', desdeFoto: true, baseFija: true, foto: { ruta: foto, segura: true } });
      await hasta(() => entrada(id) && entrada(id).estado !== 'generando');
      return { logs, e: entrada(id) };
    };
    const sucia = await corrida({ caso: 'retoque', zona: 'the cup on the right side of the table', prompt: 'red cup, clean white background', negativo: 'saucer, table' });
    const linea = sucia.logs.find((m) => /se sacó\.$/.test(m));
    check('sucio: la línea con lo sacado', linea && linea.includes('el refinador puso en el retoque «of the table» (zona), «clean white background» (prompt) y «saucer, table» (negativo); se sacó.'), sucia.logs.join(' | '));
    check('…la ficha con los valores finales', sucia.e && sucia.e.estado === 'lista' && sucia.e.caso === 'retoque' && sucia.e.zona === 'the cup on the right side' && !/background/.test(sucia.e.prompt) && sucia.e.negativo === NEGATIVO_SDXL, json(sucia.e && { estado: sucia.e.estado, caso: sucia.e.caso, zona: sucia.e.zona, prompt: sucia.e.prompt, negativo: sucia.e.negativo, codigo: sucia.e.codigo }));
    const limpia = await corrida({ caso: 'retoque', zona: 'the cup', prompt: 'red cup' });
    check('limpio: sin la línea', !limpia.logs.some((m) => /se sacó\.$/.test(m)) && limpia.e && limpia.e.estado === 'lista', limpia.logs.join(' | '));
  });

  report();
}

main().catch((err) => { console.error(err); process.exit(1); });
