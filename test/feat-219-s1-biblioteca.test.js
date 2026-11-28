/**
 * FEAT-219 S1 — La biblioteca del taller: el formato UI (`workflow.js`), `biblioteca.json` y sus rutas, la forma `workflow`
 * de `:abrir`, las propias con workflow, los topes, la disposición de un workflow, renombrar, duplicar, exportar a
 * ComfyUI y la capacidad.
 *
 * Sin red y sin ComfyUI: un ComfyUI falso con su historial y su API `userdata` (la carpeta `workflows/`). El workflow de
 * prueba es el que armó la medición de S0 en la página de ComfyUI (nota, reroute, silenciado, puenteado, grupo, colores,
 * plegado y un subgrafo).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat219-'));
process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(raiz, 'datos');
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
process.env.LAGRANGE_COMFYUI_DIR = path.join(raiz, 'comfyui');
process.env.LAGRANGE_TALLER_DIR = path.join(raiz, 'taller');
process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '1234567890:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
for (const d of ['datos/adjuntos', 'almas/alya']) fs.mkdirSync(path.join(raiz, d), { recursive: true });

const { check, group, report } = require('./lib/assert');
const RAIZ = path.join(__dirname, '..');
const importar = (rel) => import(pathToFileURL(path.join(RAIZ, rel)).href);
const indice = require('../mcp-server/imagenes/indice.js');
const A = require('../mcp-server/lib/ajustes-imagenes.js');
const F = require('../mcp-server/imagenes/flujos.js');
const W = require('../mcp-server/imagenes/workflow.js');
const catalogo = require('../mcp-server/imagenes/catalogo.js');
const sondaVision = require('../mcp-server/imagenes/sonda-vision.js');

const MODELO = 'sd_xl_base_1.0.safetensors';
const WF = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'feat-219', 'workflow-de-prueba.ui.json'), 'utf8'));
const clonar = (o) => JSON.parse(JSON.stringify(o));
let tono = 0;
const png = () => sondaVision.pngSolido(8, [tono++ % 250, 60, 90]);
const adjuntos = path.join(raiz, 'datos', 'adjuntos');
const config = (taller = {}) => { const d = A.defectos(); return { ...d, taller: { ...d.taller, ...taller } }; };
const dirTaller = path.join(raiz, 'taller');
const NUEVA = JSON.parse(fs.readFileSync(path.join(F.DIR_PLANTILLAS, 'sdxl', 'nueva.json'), 'utf8'));

// El catálogo con los nodos de las plantillas SDXL (los del ejemplo de Flux no están: faltan).
const clases = new Set(['PreviewImage', 'LoadImage', 'ImageInvert', 'PrimitiveInt']);
for (const f of ['nueva', 'variacion', 'retoque-florence2', 'edicion', 'retoque-a-mano']) {
  const ruta = path.join(F.DIR_PLANTILLAS, 'sdxl', `${f}.json`);
  if (fs.existsSync(ruta)) for (const n of Object.values(JSON.parse(fs.readFileSync(ruta, 'utf8')))) clases.add(n.class_type);
}
const info = Object.fromEntries([...clases].map((c) => [c, { input: { required: {} } }]));
info.CheckpointLoaderSimple.input.required.ckpt_name = [[MODELO]];
const CATALOGO = catalogo.leerObjectInfo(info);

/** Una respuesta como la de fetch, con el cuerpo en `arrayBuffer` (así la lee `leerHasta`). */
const resp = (status, cuerpo) => {
  const b = Buffer.from(typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo ?? null));
  return { ok: status >= 200 && status < 300, status, body: null, arrayBuffer: async () => b, json: async () => JSON.parse(b.toString('utf8')) };
};

/** Un ComfyUI falso: historial, cola, subidas, `/view` y la API `userdata` con `workflows/`. */
function comfyFalso() {
  const c = { subidos: new Map(), historia: {}, archivos: new Map(), workflows: new Map(), posts: [], pedidos: [], caido: false, sinCarpeta: false, listaStatus: null, postStatus: null, leerStatus: null, cortarCuerpo: false, cortarPost: false, n: 0 };
  c.fetch = async (url, op = {}) => {
    const u = new URL(url);
    c.pedidos.push(`${op.method || 'GET'} ${u.pathname}${u.search}`);
    if (c.caido) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    if (u.pathname === '/upload/image') {
      const f = op.body.get('image');
      const nombre = `subida-${c.n++}.png`;
      c.subidos.set(nombre, Buffer.from(await f.arrayBuffer()));
      return resp(200, { name: nombre, subfolder: '', type: 'input' });
    }
    if (u.pathname === '/history') return resp(200, c.historia);
    if (u.pathname === '/queue') return resp(200, { queue_running: [], queue_pending: [] });
    if (u.pathname === '/view') {
      const b = c.archivos.get(`${u.searchParams.get('type')}/${(u.searchParams.get('subfolder') || '').replace(/\\/g, '/')}/${u.searchParams.get('filename')}`);
      return b ? { ok: true, status: 200, body: null, arrayBuffer: async () => b } : resp(404, '');
    }
    if (u.pathname === '/api/userdata') {
      if (c.listaStatus) return resp(c.listaStatus, 'error');
      if (c.sinCarpeta) return resp(404, 'Directory not found');
      return resp(200, [...c.workflows.entries()].map(([p, t], i) => ({ path: p, size: Buffer.byteLength(t), modified: c.modificado !== undefined ? c.modificado : 1795874897000 + i * 1000, created: 1795874897000 })));
    }
    if (u.pathname.startsWith('/api/userdata/')) {
      const ruta = decodeURIComponent(u.pathname.slice('/api/userdata/'.length));
      if (!ruta.startsWith('workflows/')) return resp(403, '');
      const p = ruta.slice('workflows/'.length);
      if ((op.method || 'GET') === 'GET') {
        if (c.leerStatus) return resp(c.leerStatus, '');
        if (c.cortarCuerpo && c.workflows.has(p)) return { ok: true, status: 200, body: null, arrayBuffer: async () => { throw new TypeError('terminated'); } };
        return c.workflows.has(p) ? resp(200, c.workflows.get(p)) : resp(404, '');
      }
      c.posts.push({ ruta: p, overwrite: u.searchParams.get('overwrite'), bytes: Buffer.byteLength(op.body) });
      if (c.cortarPost) { c.workflows.set(p, op.body); throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }); }
      if (c.postStatus) return resp(c.postStatus, '');
      if (c.workflows.has(p) && u.searchParams.get('overwrite') === 'false') return resp(409, 'File already exists');
      c.workflows.set(p, op.body);
      return resp(200, `"workflows\\\\${p}"`);
    }
    return resp(404, '');
  };
  /** Una entrada terminada del historial, con sus salidas en `/view`. */
  c.correr = (pid, grafo, salidas, clientId = 'web-1') => {
    const outputs = {};
    for (const s of salidas) {
      c.archivos.set(`output/${s.subfolder.replace(/\\/g, '/')}/${s.filename}`, png());
      (outputs[s.nodo || '9'] ||= { images: [] }).images.push({ filename: s.filename, subfolder: s.subfolder, type: 'output' });
    }
    c.historia[pid] = { prompt: [c.n++, pid, grafo, { client_id: clientId }, ['9']], outputs, status: { status_str: 'success', completed: true, messages: [] } };
  };
  return c;
}

const procesoFalso = () => ({ e: 'ok', comprobados: 0, levantados: 0, comprobar: async function () { this.comprobados++; return this.e; }, levantar: function () { this.levantados++; return null; }, estado: async () => ({ mensaje: 'x' }), anotarUso() {} });

async function main() {
  const { crearTaller, TOPE_PROPIA, TOPE_LISTA_WORKFLOWS } = await importar('telegram-bridge/imagenes/taller.js');
  const { rutasMutacionV2, TOPE_PLANTILLA_CUERPO } = await importar('telegram-bridge/web/v2/mutaciones.js');
  const esquema = await importar('telegram-bridge/web/v2/esquema.js');
  const contrato = esquema.cargarContrato();

  let nImg = 0;
  /** Una imagen lista en el índice, para usar de base. */
  const poner = () => {
    const id = `t_img${String(nImg++).padStart(4, '0')}`;
    const archivo = path.join(indice.dirImagenes('alya'), `${id}-1-1.png`);
    fs.mkdirSync(path.dirname(archivo), { recursive: true });
    const bytes = png();
    fs.writeFileSync(archivo, bytes);
    indice.actualizar('alya', id, 1, () => ({ archivo, tipo: 'image/png', lista: true, intento: 1, externo: false, sha256: indice.sha256(bytes), prompt: 'x', caso: 'nueva', perfil: 'sdxl', proveedor: 'comfyui', modelo: MODELO, proporcion: '1:1', semilla: 7, num: nImg, creada: new Date(Date.UTC(2026, 0, 1) + nImg * 1000).toISOString() }));
    return { alma: 'alya', tareaId: id, n: 1, intento: 1 };
  };

  let cfg = config();
  const armar = (extra = {}) => {
    const comfy = extra.comfy || comfyFalso();
    const proceso = extra.proceso || procesoFalso();
    const t = crearTaller({
      leerConfig: () => cfg, proceso, dirAdjuntos: () => adjuntos, fetchImpl: comfy.fetch, catalogoDe: () => (extra.sinCatalogo ? null : CATALOGO),
      cola: { podar() {}, invalidarMapas() {} }, publicar() {}, tiempos: { vuelta: 1e9, levantar: 50 }, ...(extra.topes ? { topes: extra.topes } : {}), ...(extra.log ? { log: extra.log } : {})
    });
    return { t, comfy, proceso };
  };
  const ventana = 'v-aaaaaaaaaaaaaaaa';
  const leerBiblio = () => JSON.parse(fs.readFileSync(path.join(dirTaller, 'biblioteca.json'), 'utf8'));
  const borrarBiblio = () => fs.rmSync(path.join(dirTaller, 'biblioteca.json'), { force: true, recursive: true });

  // ------------------------------------------------------------- workflow.js
  await group('workflow.js: la forma del formato UI', () => {
    check('el workflow de S0 vale', W.formaDeWorkflow(WF).ok);
    check('sin nodes, nodes vacío o sin links: no vale', !W.formaDeWorkflow({ links: [] }).ok && !W.formaDeWorkflow({ nodes: [], links: [] }).ok && !W.formaDeWorkflow({ nodes: WF.nodes }).ok);
    check('un id __proto__ o un tipo vacío: no vale', !W.formaDeWorkflow({ nodes: [{ id: '__proto__', type: 'X' }], links: [] }).ok && !W.formaDeWorkflow({ nodes: [{ id: 1, type: '' }], links: [] }).ok);
    check('un id de texto con controles: no vale', !W.formaDeWorkflow({ nodes: [{ id: 'a\nb', type: 'X' }], links: [] }).ok);
    check('un definitions mal formado: no vale', !W.formaDeWorkflow({ ...WF, definitions: [] }).ok && !W.formaDeWorkflow({ ...WF, definitions: { subgraphs: {} } }).ok && !W.formaDeWorkflow({ ...WF, definitions: { subgraphs: [{ id: 'x' }] } }).ok);
    check('groups que no es lista, extra que no es objeto: no vale', !W.formaDeWorkflow({ ...WF, groups: {} }).ok && !W.formaDeWorkflow({ ...WF, extra: [] }).ok);
    const grande = clonar(WF);
    grande.nodes.push({ id: 999, type: 'Note', widgets_values: ['x'.repeat(2 * 1024 * 1024)] });
    check('más de 2 MB: no vale', /2 MB/.test(W.formaDeWorkflow(grande).motivo));
    check('más de 2000 nodos: no vale', !W.formaDeWorkflow({ nodes: Array.from({ length: 2001 }, (_, i) => ({ id: i, type: 'X' })), links: [] }).ok);
  });

  await group('workflow.js: tipos, cargadores, guardadores y el prefijo', () => {
    const tipos = W.tiposDeWorkflow(WF);
    check('los tipos traen los del subgrafo', ['VAELoader', 'UNETLoader', 'KSampler', 'SaveImage', 'LoadImage'].every((t) => tipos.includes(t)));
    check('sin el id del subgrafo ni los del frontend', !tipos.includes(WF.definitions.subgraphs[0].id) && !tipos.some((t) => ['Note', 'MarkdownNote', 'Reroute', 'PrimitiveNode'].includes(t)));
    check('el LoadImage de nivel superior', JSON.stringify(W.cargadoresDeWorkflow(WF)) === '["61"]');
    check('el SaveImage activo de nivel superior', JSON.stringify(W.guardadoresDeWorkflow(WF)) === '["9"]');
    const mudo = clonar(WF);
    mudo.nodes.find((n) => n.type === 'SaveImage').mode = 2;
    check('un SaveImage silenciado no guarda', W.guardadoresDeWorkflow(mudo).length === 0);
    const conPrefijo = clonar(WF);
    conPrefijo.nodes.find((n) => n.type === 'SaveImage').widgets_values[0] = 'lagrange-taller/s-0123456789abcdef/img';
    check('sinPrefijoEnWorkflow: vuelve a ComfyUI, en una copia', W.sinPrefijoEnWorkflow(conPrefijo).nodes.find((n) => n.type === 'SaveImage').widgets_values[0] === 'ComfyUI' && conPrefijo.nodes.find((n) => n.type === 'SaveImage').widgets_values[0].startsWith('lagrange-'));
    check('un prefijo propio no se toca', W.sinPrefijoEnWorkflow(WF).nodes.find((n) => n.type === 'SaveImage').widgets_values[0] === 'Flux.1_Dev');
    const g = { 9: { class_type: 'SaveImage', inputs: { filename_prefix: 'lagrange-taller/s-x/img' } }, '5:9': { class_type: 'SaveImage', inputs: { filename_prefix: 'lagrange-taller/s-x/img' } }, 3: { class_type: 'SaveImage', inputs: { filename_prefix: 'mio' } } };
    const sg = W.sinPrefijoEnGrafo(g);
    check('sinPrefijoEnGrafo: solo en los de nivel superior', sg[9].inputs.filename_prefix === 'ComfyUI' && sg['5:9'].inputs.filename_prefix.startsWith('lagrange-') && sg[3].inputs.filename_prefix === 'mio');
  });

  await group('workflow.js: la disposición de un workflow', () => {
    const d = W.disposicionDeWorkflow(WF);
    check('nodos de nivel superior, grupos y vista', d && Object.keys(d.nodos).length === WF.nodes.length && d.grupos.length === 1 && d.vista.zoom === 0.6 && JSON.stringify(d.vista.desplazamiento) === '[100,50]');
    check('colores y plegado', d.nodos['9'].color === '#223' && d.nodos['9'].fondo === '#335' && d.nodos['57'].plegado === true);
    check('el grupo con su título y su caja', d.grupos[0].titulo === 'Grupo de prueba' && JSON.stringify(d.grupos[0].caja) === '[-650,600,1800,600]');
    const raro = clonar(WF);
    raro.nodes[0].type = 'x'.repeat(300);
    raro.nodes[1].pos = [NaN, 1];
    raro.nodes[2].color = 'rojo';
    raro.extra.ds.scale = 50;
    raro.groups[0].title = 'dos\nlíneas';
    const dr = W.disposicionDeWorkflow(raro);
    check('un tipo de 300 y una posición NaN se saltean, el zoom se acota, sin dar null', dr && !dr.nodos[String(raro.nodes[0].id)] && !dr.nodos[String(raro.nodes[1].id)] && dr.vista.zoom === 10 && Object.keys(dr.nodos).length === WF.nodes.length - 2);
    check('un color que no es #hex se limpia y el título pierde el salto', dr.nodos[String(raro.nodes[2].id)].color === undefined && dr.grupos[0].titulo === 'dos líneas');
    const nulos = clonar(WF);
    nulos.nodes[0].pos = [null, null];
    nulos.nodes[1].size = [true, '10'];
    nulos.groups[0].bounding = [null, 0, 10, 10];
    const dn = W.disposicionDeWorkflow(nulos);
    check('una posición null, un tamaño booleano o una caja con null se saltean (no pasan a 0)', dn && !dn.nodos[String(nulos.nodes[0].id)] && !dn.nodos[String(nulos.nodes[1].id)] && !dn.grupos);
    const muchos = { nodes: Array.from({ length: 301 }, (_, i) => ({ id: i, type: 'X', pos: [i, 0], size: [10, 10] })), links: [] };
    check('más de 300 nodos: null', W.disposicionDeWorkflow(muchos) === null);
  });

  await group('workflow.js: las rutas de workflows/ y el nombre al exportar', () => {
    for (const r of ['a.json', 'sub/carpeta/b.json', 'con espacios.json', 'numeral #1.json', 'ñandú.JSON']) check(`vale: ${r}`, W.rutaWorkflowValida(r));
    for (const r of ['../fuera.json', 'a/../b.json', '/a.json', 'a\\b.json', 'C:x.json', 'a//b.json', './a.json', 'a.txt', '', 'a\n.json', `${'x'.repeat(300)}.json`]) check(`no vale: ${JSON.stringify(r).slice(0, 30)}`, !W.rutaWorkflowValida(r));
    check('faro.json no queda .json.json', W.nombreDeExportacion('faro.json').archivo === 'faro.json' && W.nombreDeExportacion('faro').archivo === 'faro.json' && W.nombreDeExportacion('Faro.JSON').archivo === 'Faro.JSON');
    for (const n of ['CON', 'nul.json', 'COM1.txt', 'faro.', 'faro ', '.json', '..', '.oculto', 'a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a|b', '', 'x'.repeat(81)]) check(`nombre que no vale: ${JSON.stringify(n).slice(0, 20)}`, !W.nombreDeExportacion(n).ok);
    check('con espacios, acentos y #%&+: vale', ['mi faro', 'ñandú', 'a #1', '50%', 'y & o', 'a+b'].every((n) => W.nombreDeExportacion(n).ok));
  });

  // ------------------------------------------------------------- rutas
  await group('Las rutas por path: ninguna queda tapada', async () => {
    cfg = config();
    const { t } = armar();
    const rutas = rutasMutacionV2({ nucleo: {}, cola: {}, ctx: {}, chatTerminal: 'x', registro: {}, idem: { porId: () => null }, recorte: '', imagenes: {}, taller: () => t });
    const ruta = (metodo, p) => rutas.find((x) => x.metodo === metodo && x.patron.test(p));
    const llamar = (metodo, p, cuerpo = {}) => { const r = ruta(metodo, p); return r.fn({ p: r.patron.exec(p).slice(1).map(decodeURIComponent), cuerpo, url: new URL(`http://x${p}`) }); };
    const ex = await llamar('POST', '/api/v2/taller/plantillas:exportar', { id: 'nada' });
    check('POST plantillas:exportar responde como plantilla, no como sesión', ex.codigo === 400 && ex.motivo === 'id');
    check('renombrar, duplicar, carpeta y mover llegan a lo suyo', (await llamar('POST', '/api/v2/taller/plantillas:renombrar', { id: 'x' })).motivo === 'id' && (await llamar('POST', '/api/v2/taller/plantillas:duplicar', { id: 'x' })).motivo === 'id' && (await llamar('POST', '/api/v2/taller/biblioteca:carpeta', {})).motivo === 'accion' && (await llamar('POST', '/api/v2/taller/biblioteca:mover', {})).motivo === 'clave');
    const wfs = await llamar('GET', '/api/v2/taller/workflows');
    check('GET /taller/workflows no es el estado de una sesión', wfs.ok === true && Array.isArray(wfs.workflows));
    const n = await llamar('POST', '/api/v2/taller:abrir', { alma: 'alya', ventana, plantilla: 'plugin:nueva' });
    check('GET /taller/<sesion>/workflow no es la ruta de bytes', (await llamar('GET', `/api/v2/taller/${n.sesion}/workflow`)).motivo === 'sin-workflow');
    check('POST <sesion>:exportar llega a exportar (400 workflow)', (await llamar('POST', `/api/v2/taller/${n.sesion}:exportar`, { nombre: 'x' })).motivo === 'workflow');
    check('<x>:exportar con algo que no es sesión no coincide', !ruta('POST', '/api/v2/taller/otra:exportar'));
    check('los topes del cuerpo: :abrir 2,5 MB, plantillas 5,5 MB, :exportar 2,5 MB', ruta('POST', '/api/v2/taller:abrir').topeCuerpo === Math.round(2.5 * 1024 * 1024) && ruta('POST', '/api/v2/taller/plantillas').topeCuerpo === TOPE_PLANTILLA_CUERPO && TOPE_PLANTILLA_CUERPO === Math.round(5.5 * 1024 * 1024) && ruta('POST', `/api/v2/taller/${n.sesion}:exportar`).topeCuerpo === Math.round(2.5 * 1024 * 1024));
    check('el estado y los bytes siguen', (await llamar('GET', `/api/v2/taller/${n.sesion}`)).ok && (await llamar('GET', `/api/v2/taller/${n.sesion}/img-0123456789abcdef`)).codigo === 404);
    t.parar();
  });

  // ------------------------------------------------------------- GET /taller/workflows
  await group('GET /taller/workflows: en vivo, sin levantar ComfyUI', async () => {
    cfg = config();
    const { t, comfy, proceso } = armar();
    comfy.sinCarpeta = true;
    const vacia = await t.listarWorkflows();
    check('sin workflows/ (404): lista vacía', vacia.ok && vacia.workflows.length === 0 && vacia.truncada === false);
    comfy.sinCarpeta = false;
    comfy.workflows.set('faro.json', JSON.stringify(WF));
    comfy.workflows.set('sub/otro.json', JSON.stringify(WF));
    const l = await t.listarWorkflows();
    const f = l.workflows.find((x) => x.ruta === 'sub/otro.json');
    check('la lista: id, nombre, carpetaComfy, tamaño, fecha y lo de la biblioteca', l.ok && l.workflows.length === 2 && f.id === 'comfyui:sub/otro.json' && f.nombre === 'otro' && f.carpetaComfy === 'sub' && f.tamano > 0 && /^2026-/.test(f.modificado) && f.usos === 0 && f.carpeta === null && f.ultima === null);
    check('ordenada por fecha, la más nueva primero', l.workflows[0].ruta === 'sub/otro.json');
    comfy.modificado = 1e20;
    const raro = await t.listarWorkflows();
    check('un modified fuera de rango: sin fecha, no 500', raro.ok && raro.workflows.every((x) => x.modificado === null));
    delete comfy.modificado;
    comfy.workflows.set('../fuera.json', '{}');
    check('una ruta que no vale no aparece', !(await t.listarWorkflows()).workflows.some((x) => x.ruta.includes('..')));
    comfy.workflows.delete('../fuera.json');
    comfy.caido = true;
    const caido = await t.listarWorkflows();
    check('ComfyUI caído: 503 sin-comfy, sin levantarlo', caido.ok === false && caido.status === 503 && caido.motivo === 'sin-comfy' && /apagado/.test(caido.mensaje) && proceso.levantados === 0 && proceso.comprobados === 0);
    comfy.caido = false;
    comfy.listaStatus = 500;
    check('un 500: también 503', (await t.listarWorkflows()).status === 503);
    comfy.listaStatus = null;
    cfg = config({}, {});
    cfg.comfyui = { ...cfg.comfyui, url: 'http://192.168.0.9:8188' };
    check('fuera de loopback: 409', (await t.listarWorkflows()).motivo === 'no-loopback');
    cfg = config();
    t.parar();
  });

  await group('La poda de las entradas comfyui:', async () => {
    cfg = config();
    borrarBiblio();
    const { t, comfy } = armar();
    comfy.workflows.set('a.json', JSON.stringify(WF));
    comfy.workflows.set('b.json', JSON.stringify(WF));
    await t.listarWorkflows();
    check('mover a una carpeta', t.carpeta({ accion: 'crear', nombre: 'Uno' }).ok);
    const c1 = leerBiblio().carpetas[0].id;
    check('mover las dos', t.mover({ clave: 'comfyui:a.json', carpeta: c1 }).ok && t.mover({ clave: 'comfyui:b.json', carpeta: c1 }).ok);
    comfy.workflows.delete('b.json');
    comfy.caido = true;
    await t.listarWorkflows();
    check('ComfyUI caído: no se poda', Object.hasOwn(leerBiblio().items, 'comfyui:b.json'));
    comfy.caido = false;
    comfy.sinCarpeta = true;
    await t.listarWorkflows();
    check('un 404 de la lista: no se poda', Object.hasOwn(leerBiblio().items, 'comfyui:b.json'));
    comfy.sinCarpeta = false;
    for (let i = 0; i < TOPE_LISTA_WORKFLOWS; i++) comfy.workflows.set(`x${i}.json`, '{}');
    const trunc = await t.listarWorkflows();
    check('501 workflows: 500, truncada y sin poda', trunc.workflows.length === 500 && trunc.truncada === true && Object.hasOwn(leerBiblio().items, 'comfyui:b.json'));
    for (let i = 0; i < TOPE_LISTA_WORKFLOWS; i++) comfy.workflows.delete(`x${i}.json`);
    await t.listarWorkflows();
    check('con una lista entera: se poda la que no está, y la que está queda', !Object.hasOwn(leerBiblio().items, 'comfyui:b.json') && leerBiblio().items['comfyui:a.json'].carpeta === c1);
    check('mover un workflow que no salió en la lista: 404', t.mover({ clave: 'comfyui:b.json', carpeta: null }).status === 404);
    t.parar();
  });

  // ------------------------------------------------------------- :abrir con workflow
  await group(':abrir con un workflow de ComfyUI (formato UI)', async () => {
    cfg = config();
    borrarBiblio();
    const { t, comfy } = armar();
    comfy.workflows.set('mi faro.json', JSON.stringify(WF));
    await t.listarWorkflows();
    const a = await t.abrir({ alma: 'alya', ventana, workflow: { comfyui: 'mi faro.json' } });
    check('abre: grafo null, conWorkflow, el workflow y el prefijo', a.ok && a.grafo === null && a.conWorkflow === true && a.workflow.nodes.length === WF.nodes.length && a.prefijo === `lagrange-taller/${a.sesion}/img`);
    check('la disposición: sin clave (no hay a qué atarla)', a.disposicion.clave === null);
    check('guarda con SaveImage: sin sinGuardar', a.sinGuardar === undefined);
    check('los nodos que faltan, sin el id del subgrafo', /^Faltan nodos de ComfyUI: /.test(a.aviso) && /UNETLoader/.test(a.aviso) && !a.aviso.includes(WF.definitions.subgraphs[0].id));
    const dirS = path.join(dirTaller, 'sesiones', a.sesion);
    check('el workflow, en la carpeta de la sesión y no en sesion.json', fs.existsSync(path.join(dirS, 'workflow.json')) && !('workflow' in JSON.parse(fs.readFileSync(path.join(dirS, 'sesion.json'), 'utf8'))));
    const e = t.estado(a.sesion);
    check('el estado dice conWorkflow, sin el workflow', e.ok && e.conWorkflow === true && e.workflow === undefined && e.origen.tipo === 'workflow' && e.origen.de === 'comfyui' && e.origen.nombre === 'mi faro');
    const gw = t.workflowDeLaSesion(a.sesion);
    check('GET <sesion>/workflow lo devuelve', gw.ok && gw.workflow.nodes.length === WF.nodes.length);
    check('los usos de comfyui:mi faro.json', leerBiblio().items['comfyui:mi faro.json'].usos === 1 && /^\d{4}-/.test(leerBiblio().items['comfyui:mi faro.json'].usada));
    // Lo que sale con el prefijo vuelve a la tira de la sesión.
    comfy.correr('p-1', { 9: { class_type: 'SaveImage', inputs: { filename_prefix: a.prefijo } } }, [{ filename: 'img_00001_.png', subfolder: `lagrange-taller/${a.sesion}` }]);
    await t._vuelta();
    check('una salida con el prefijo va a la tira de la sesión', t.estado(a.sesion).imagenes.length === 1);
    // S0 con GPU: en Windows el historial trae el subfolder con barra invertida.
    comfy.correr('p-2', { 9: { class_type: 'SaveImage', inputs: { filename_prefix: a.prefijo } } }, [{ filename: 'img_00002_.png', subfolder: `lagrange-taller\\${a.sesion}` }]);
    await t._vuelta();
    check('también con el subfolder de Windows (lagrange-taller\\s-…)', t.estado(a.sesion).imagenes.length === 2);
    const r = await t.abrir({ alma: 'alya', ventana, reabrir: a.sesion });
    check('reabrir trae el workflow otra vez', r.ok && r.conWorkflow === true && r.workflow.nodes.length === WF.nodes.length);
    fs.renameSync(path.join(dirS, 'workflow.json'), path.join(dirS, 'workflow.aparte'));
    check('sin workflow.json, estado no dice conWorkflow', t.estado(a.sesion).conWorkflow === false);
    fs.renameSync(path.join(dirS, 'workflow.aparte'), path.join(dirS, 'workflow.json'));
    // Se borra con la sesión.
    const s = t._sesiones.get(a.sesion);
    s.abierta = false; s.ultimaSenal = 0;
    t.barrer();
    check('barrer borra la carpeta con su workflow', !fs.existsSync(path.join(dirS, 'workflow.json')));
    t.parar();
  });

  await group(':abrir con un workflow: los otros casos', async () => {
    cfg = config();
    const { t, comfy, proceso } = armar();
    comfy.workflows.set('api.json', JSON.stringify(NUEVA));
    const api = await t.abrir({ alma: 'alya', ventana, workflow: { comfyui: 'api.json' } });
    check('un .json API dentro de workflows/ abre como flujo propio, con el prefijo', api.ok && api.conWorkflow === false && Object.values(api.grafo).some((n) => n.class_type === 'SaveImage' && n.inputs.filename_prefix === `lagrange-taller/${api.sesion}/img`));
    check('y suma usos a su entrada', leerBiblio().items['comfyui:api.json'].usos === 1);
    const antes = proceso.comprobados;
    for (const [nombre, w] of [['con ..', { comfyui: '../x.json' }], ['con un segmento vacío', { comfyui: 'a//b.json' }], ['con :', { comfyui: 'a:b.json' }], ['con .', { comfyui: './a.json' }], ['a/../b', { comfyui: 'a/../b.json' }], ['con barra invertida', { comfyui: 'a\\b.json' }], ['absoluta', { comfyui: '/a.json' }], ['sin .json', { comfyui: 'a.txt' }], ['las dos', { comfyui: 'a.json', contenido: WF, nombre: 'x', formato: 'ui' }], ['ninguna', { nombre: 'x' }], ['formato raro', { contenido: WF, nombre: 'x', formato: 'xml' }], ['un UI que no vale', { contenido: { nodes: [] }, nombre: 'x', formato: 'ui' }], ['sin nombre', { contenido: WF, nombre: '  ', formato: 'ui' }]]) {
      const r = await t.abrir({ alma: 'alya', ventana, workflow: w });
      check(`${nombre}: 400 workflow`, r.status === 400 && r.motivo === 'workflow');
    }
    check('y nada de eso levantó ni miró ComfyUI', proceso.comprobados === antes && proceso.levantados === 0);
    const no = await t.abrir({ alma: 'alya', ventana, workflow: { comfyui: 'no-esta.json' } });
    check('uno que ya no está: 400 workflow', no.status === 400 && /ya no está/.test(no.mensaje));
    comfy.leerStatus = 403;
    const prohibido = await t.abrir({ alma: 'alya', ventana, workflow: { comfyui: 'api.json' } });
    check('un 403 de ComfyUI: 400 workflow', prohibido.status === 400 && prohibido.motivo === 'workflow');
    comfy.leerStatus = null;
    comfy.cortarCuerpo = true;
    const cortado = await t.abrir({ alma: 'alya', ventana, workflow: { comfyui: 'api.json' } });
    check('un corte leyendo el workflow: 503 sin-comfy (no un 500)', cortado.status === 503 && cortado.motivo === 'sin-comfy');
    comfy.cortarCuerpo = false;
    const mudo = clonar(WF);
    mudo.nodes.find((n) => n.type === 'SaveImage').mode = 2;
    const am = await t.abrir({ alma: 'alya', ventana, workflow: { contenido: mudo, nombre: 'mudo', formato: 'ui' } });
    check('un workflow con su SaveImage silenciado: sinGuardar', am.ok && am.sinGuardar === true);
    const enSub = { '12:9': { class_type: 'SaveImage', inputs: { images: ['12:8', 0] } }, '12:8': { class_type: 'EmptyImage', inputs: {} } };
    const as = await t.abrir({ alma: 'alya', ventana, workflow: { contenido: enSub, nombre: 'en subgrafo', formato: 'api' } });
    check('un API con el SaveImage en un subgrafo: lo prefija y no dice sinGuardar', as.ok && as.sinGuardar === undefined && as.grafo['12:9'].inputs.filename_prefix === `lagrange-taller/${as.sesion}/img`);
    const grande = clonar(WF);
    grande.nodes.push({ id: 900, type: 'Note', widgets_values: ['x'.repeat(2.2 * 1024 * 1024)] });
    comfy.workflows.set('grande.json', JSON.stringify(grande));
    const g = await t.abrir({ alma: 'alya', ventana, workflow: { comfyui: 'grande.json' } });
    check('uno de más de 2 MB: 400, sin parsearlo', g.status === 400 && /más de 2 MB/.test(g.mensaje));
    comfy.workflows.set('raro.json', JSON.stringify({ hola: 1 }));
    check('uno que no es workflow: 400', /no es un workflow/.test((await t.abrir({ alma: 'alya', ventana, workflow: { comfyui: 'raro.json' } })).mensaje));
    // Sueltos.
    const ui = await t.abrir({ alma: 'alya', ventana, workflow: { contenido: WF, nombre: 'bajado.json', formato: 'ui' } });
    check('suelto UI: grafo null y workflow, sin biblioteca', ui.ok && ui.grafo === null && ui.conWorkflow === true && t._sesiones.get(ui.sesion).biblioteca === null && t.estado(ui.sesion).origen.de === 'archivo');
    const sa = await t.abrir({ alma: 'alya', ventana, workflow: { contenido: NUEVA, nombre: 'api suelto', formato: 'api' } });
    check('suelto API: abre con su grafo', sa.ok && sa.grafo && sa.conWorkflow === false);
    const sinSave = clonar(WF);
    sinSave.nodes = sinSave.nodes.filter((n) => n.type !== 'SaveImage');
    const ss = await t.abrir({ alma: 'alya', ventana, workflow: { contenido: sinSave, nombre: 'solo vista', formato: 'ui' } });
    check('un workflow sin SaveImage: sinGuardar', ss.ok && ss.sinGuardar === true);
    const { t: t2 } = armar({ sinCatalogo: true });
    const sc = await t2.abrir({ alma: 'alya', ventana, workflow: { contenido: WF, nombre: 'x', formato: 'ui' } });
    check('sin catálogo: no se afirma que falten nodos', sc.ok && sc.aviso === null);
    t.parar(); t2.parar();
  });

  // ------------------------------------------------------------- propias con workflow
  await group('Una propia con workflow: guardar, la fila y abrir', async () => {
    cfg = config();
    borrarBiblio();
    const { t, comfy } = armar();
    const grafo = clonar(NUEVA);
    const save = Object.keys(grafo).find((k) => grafo[k].class_type === 'SaveImage');
    grafo[save].inputs.filename_prefix = 'lagrange-taller/s-0123456789abcdef/img';
    const wf = clonar(WF);
    wf.nodes.find((n) => n.type === 'SaveImage').widgets_values[0] = 'lagrange-taller/s-0123456789abcdef/img';
    const g = t.guardarPlantilla({ nombre: 'Con workflow', grafo, workflow: wf, origen: { tipo: 'comfyui', nombre: 'mi faro' } });
    const archivo = path.join(dirTaller, 'plantillas', `${g.id.slice(7)}.json`);
    const o = JSON.parse(fs.readFileSync(archivo, 'utf8'));
    check('el archivo: { nombre, grafo, workflow, creada, origen }, en ese orden', g.ok && !g.sinWorkflow && JSON.stringify(Object.keys(o)) === JSON.stringify(['nombre', 'grafo', 'workflow', 'creada', 'origen']));
    check('el prefijo del taller no queda guardado (grafo y workflow)', o.grafo[save].inputs.filename_prefix === 'ComfyUI' && o.workflow.nodes.find((n) => n.type === 'SaveImage').widgets_values[0] === 'ComfyUI');
    const fila = t.plantillas().plantillas.find((p) => p.id === g.id);
    check('la fila: conWorkflow, origen, sin LoadImage → baseImagen no', fila.conWorkflow === true && fila.origen.nombre === 'mi faro' && fila.baseImagen === 'no' && fila.conBase === false);
    check('la fila sin disposición del usuario: conDisposicionWorkflow y creada, sin disposicionDelPlugin', fila.conDisposicion === false && fila.conDisposicionWorkflow === true && typeof fila.creada === 'string' && fila.disposicionDelPlugin === undefined);
    const a = await t.abrir({ alma: 'alya', ventana, plantilla: g.id });
    check('abre con grafo, conWorkflow y el workflow', a.ok && a.grafo && a.conWorkflow === true && a.workflow.nodes.length === WF.nodes.length);
    check('su disposición: la del workflow, base workflow', a.disposicion.base === 'workflow' && a.disposicion.delPlugin && a.disposicion.deUsuario === false);
    cfg = config({ disposicion_plugin: false });
    check('con la casilla apagada, la del workflow sigue', t.estado(a.sesion).disposicion.base === 'workflow');
    cfg = config();
    // Dos estados seguidos no releen el archivo.
    const leidas = [];
    const orig = fs.readFileSync;
    fs.readFileSync = function (p, ...r) { if (String(p) === archivo) leidas.push(p); return orig.call(this, p, ...r); };
    try { t.estado(a.sesion); t.estado(a.sesion); } finally { fs.readFileSync = orig; }
    check('dos estado seguidos no releen la propia', leidas.length === 0);
    const b = t.borrarDisposicion(a.sesion);
    check('«Acomodo automático»: base workflow', b.ok && b.base === 'workflow' && b.delPlugin);
    check('los usos de la propia (s.biblioteca es el id de la fila)', leerBiblio().items[g.id].usos === 1);
    // El origen de más de 80 se descarta.
    const largo = t.guardarPlantilla({ nombre: 'Origen largo', grafo, workflow: wf, origen: { tipo: 'comfyui', nombre: 'x'.repeat(81) } });
    check('un origen de más de 80 se descarta y se guarda igual', largo.ok && !('origen' in JSON.parse(fs.readFileSync(path.join(dirTaller, 'plantillas', `${largo.id.slice(7)}.json`), 'utf8'))));
    // Un workflow corrupto en el archivo.
    const corrupta = t.guardarPlantilla({ nombre: 'Corrupta', grafo, workflow: wf });
    const rc = path.join(dirTaller, 'plantillas', `${corrupta.id.slice(7)}.json`);
    fs.writeFileSync(rc, JSON.stringify({ ...JSON.parse(fs.readFileSync(rc, 'utf8')), workflow: { nodes: 'no' } }));
    const ac = await t.abrir({ alma: 'alya', ventana, plantilla: corrupta.id });
    check('un workflow corrupto en el archivo: abre sin él, con aviso', ac.ok && ac.conWorkflow === false && /sin su workflow guardado/.test(ac.aviso));
    // Un workflow que no vale al guardar.
    const mal = t.guardarPlantilla({ nombre: 'Mal', grafo, workflow: { nodes: [] } });
    check('al guardar, un workflow que no vale: se guarda sin él, con su motivo en motivo y en motivoWorkflow', mal.ok && mal.sinWorkflow === true && /se guardó sin él/.test(mal.motivoWorkflow) && mal.motivo === mal.motivoWorkflow && mal.sinDisposicion === undefined);
    const ad = await t.abrir({ alma: 'alya', ventana, plantilla: g.id });
    check('guardarle una disposición mantiene el orden del archivo', t.guardarDisposicion(ad.sesion, { disposicion: { nodos: { 3: { tipo: 'KSampler', pos: [1, 2], tam: [300, 200] } } } }).ok && JSON.stringify(Object.keys(JSON.parse(fs.readFileSync(archivo, 'utf8')))) === JSON.stringify(['nombre', 'grafo', 'workflow', 'disposicion', 'creada', 'origen']));
    check('la caché de la lista guarda solo lo derivado (sin grafo ni workflow)', t.plantillas().ok && t._cacheFilas.size > 0 && [...t._cacheFilas.values()].every((c) => !('grafo' in c.fila) && !('workflow' in c.fila) && JSON.stringify(c).length < 20000));
    // Una derivada de más de 300 nodos.
    const muchos = clonar(WF);
    for (let i = 0; i < 300; i++) muchos.nodes.push({ id: 1000 + i, type: 'Note', pos: [i, 0], size: [10, 10], widgets_values: [''] });
    const pm = t.guardarPlantilla({ nombre: 'Muchos', grafo, workflow: muchos });
    const am = await t.abrir({ alma: 'alya', ventana, plantilla: pm.id });
    check('una derivada de más de 300 nodos: base null', am.ok && am.conWorkflow === true && am.disposicion.base === null && am.disposicion.delPlugin === null);
    t.parar();
    void comfy;
  });

  await group('La base de una propia con workflow (los subgrafos)', async () => {
    cfg = config();
    const { t } = armar();
    const ref = poner();
    // Un LoadImage dentro de un subgrafo (12:3) antes de uno de nivel superior (5).
    const grafo = { '12:3': { class_type: 'LoadImage', inputs: { image: 'sub.png' } }, 5: { class_type: 'LoadImage', inputs: { image: 'arriba.png' } }, 9: { class_type: 'SaveImage', inputs: { images: ['5', 0] } } };
    const g = t.guardarPlantilla({ nombre: 'Dos LoadImage', grafo, workflow: WF });
    const fila = t.plantillas().plantillas.find((p) => p.id === g.id);
    check('con un LoadImage de nivel superior: opcional', fila.baseImagen === 'opcional' && fila.conBase === true);
    const sin = await t.abrir({ alma: 'alya', ventana, plantilla: g.id });
    check('sin base, abre igual (el LoadImage queda con su imagen)', sin.ok && sin.grafo[5].inputs.image === 'arriba.png');
    const con = await t.abrir({ alma: 'alya', ventana, plantilla: g.id, base: ref });
    check('con base, va al de nivel superior y no al del subgrafo', con.ok && /^subida-/.test(con.grafo[5].inputs.image) && con.grafo['12:3'].inputs.image === 'sub.png');
    // El único LoadImage, silenciado: el formato API ya no lo tiene.
    const g2 = t.guardarPlantilla({ nombre: 'Silenciado', grafo: { 9: { class_type: 'SaveImage', inputs: {} } }, workflow: WF });
    const f2 = t.plantillas().plantillas.find((p) => p.id === g2.id);
    check('el único LoadImage silenciado: baseImagen no, conBase false', f2.baseImagen === 'no' && f2.conBase === false);
    // Una propia sin workflow con el LoadImage solo en un subgrafo: la base va como hoy.
    const g3 = t.guardarPlantilla({ nombre: 'Sin workflow', grafo: { '12:3': { class_type: 'LoadImage', inputs: { image: 'sub.png' } }, 9: { class_type: 'SaveImage', inputs: {} } } });
    const f3 = t.plantillas().plantillas.find((p) => p.id === g3.id);
    check('sin workflow: requerida', f3.baseImagen === 'requerida' && f3.conBase === true && (await t.abrir({ alma: 'alya', ventana, plantilla: g3.id })).motivo === 'base');
    const a3 = await t.abrir({ alma: 'alya', ventana, plantilla: g3.id, base: ref });
    check('sin workflow, la base va al del subgrafo, como hoy', a3.ok && /^subida-/.test(a3.grafo['12:3'].inputs.image));
    t.parar();
  });

  await group('Los topes de una propia', async () => {
    cfg = config();
    const disp = { nodos: { 3: { tipo: 'KSampler', pos: [0, 0], tam: [300, 200] } } };
    const relleno = (bytes) => ({ ...NUEVA, 999: { class_type: 'Note', inputs: { text: 'x'.repeat(bytes) } } });
    const wfRelleno = (bytes) => { const w = clonar(WF); w.nodes.push({ id: 999, type: 'Note', widgets_values: ['y'.repeat(bytes)] }); return w; };
    const { t: chica } = armar({ topes: { propia: 60 * 1024 } });
    const a = chica.guardarPlantilla({ nombre: 'Chica', grafo: relleno(20 * 1024), workflow: wfRelleno(30 * 1024), disposicion: disp });
    check('con un tope chico: se saca primero el workflow', a.ok && a.sinWorkflow === true && /pasaría los/.test(a.motivoWorkflow) && !a.sinDisposicion);
    const b = chica.guardarPlantilla({ nombre: 'Más chica', grafo: relleno(57 * 1024), workflow: wfRelleno(10 * 1024), disposicion: { nodos: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [String(i + 1), { tipo: 'KSampler', pos: [i, 0], tam: [300, 200] }])) } });
    check('y después la disposición', b.ok && b.sinWorkflow === true && b.sinDisposicion === true);
    check('lo que se guardó con el tope chico se sigue leyendo', chica.plantillas().plantillas.some((p) => p.id === a.id) && chica.plantillas().plantillas.some((p) => p.id === b.id));
    const antesChica = fs.readdirSync(path.join(dirTaller, 'plantillas')).length;
    const c = chica.guardarPlantilla({ nombre: 'No entra', grafo: relleno(61 * 1024) });
    check('una que ni sin workflow ni disposición entra: 413 grande, sin escribir', c.status === 413 && c.motivo === 'grande' && fs.readdirSync(path.join(dirTaller, 'plantillas')).length === antesChica);
    // La más grande que entra, a menos de 4 bytes del tope: «(copia)» suma 8.
    let justa = { ok: false };
    for (let n = 60 * 1024; !justa.ok && n > 50 * 1024; n -= 4) justa = chica.guardarPlantilla({ nombre: 'J', grafo: relleno(n) });
    const textoJusta = fs.readFileSync(path.join(dirTaller, 'plantillas', `${justa.id.slice(7)}.json`), 'utf8');
    const rj = chica.renombrarPlantilla({ id: justa.id, nombre: 'J'.repeat(80) });
    check('renombrar a un nombre que la pasa del tope: 413 grande, sin tocar el archivo', justa.ok && rj.status === 413 && rj.motivo === 'grande' && fs.readFileSync(path.join(dirTaller, 'plantillas', `${justa.id.slice(7)}.json`), 'utf8') === textoJusta);
    const antesDup = fs.readdirSync(path.join(dirTaller, 'plantillas')).length;
    const dj = chica.duplicarPlantilla({ id: justa.id });
    check('duplicar una que con «(copia)» pasa el tope: 413 grande, sin escribir', dj.status === 413 && dj.motivo === 'grande' && fs.readdirSync(path.join(dirTaller, 'plantillas')).length === antesDup);
    chica.parar();
    const { t } = armar();
    check('el tope de verdad es 5 MB', TOPE_PROPIA === 5 * 1024 * 1024);
    const g = t.guardarPlantilla({ nombre: 'Al borde', grafo: relleno(2 * 1024 * 1024 - 20 * 1024), workflow: wfRelleno(2 * 1024 * 1024 - 60 * 1024), disposicion: disp });
    const ruta = path.join(dirTaller, 'plantillas', `${g.id.slice(7)}.json`);
    check('un grafo y un workflow en sus topes se guardan con los dos', g.ok && !g.sinWorkflow && !g.sinDisposicion && fs.statSync(ruta).size > 3.9 * 1024 * 1024, JSON.stringify({ ...g, tam: g.ok ? fs.statSync(ruta).size : null }));
    check('y se sigue viendo (ya no corta a los 2,5 MB)', t.plantillas().plantillas.some((p) => p.id === g.id && p.conWorkflow));
    t.parar();
  });

  // ------------------------------------------------------------- biblioteca
  await group('La biblioteca: carpetas y mover', async () => {
    cfg = config();
    borrarBiblio();
    const { t } = armar();
    const a = t.carpeta({ accion: 'crear', nombre: '  Favoritas  ' });
    check('crear: recortado, con id c-<8>', a.ok && /^c-[0-9a-f]{8}$/.test(a.id) && a.carpetas[0].nombre === 'Favoritas');
    check('un nombre repetido (sin mayúsculas): 409', t.carpeta({ accion: 'crear', nombre: 'favoritas' }).motivo === 'repetida');
    check('un nombre vacío o de 41: 400', t.carpeta({ accion: 'crear', nombre: '  ' }).status === 400 && t.carpeta({ accion: 'crear', nombre: 'x'.repeat(41) }).status === 400);
    check('renombrar', t.carpeta({ accion: 'renombrar', id: a.id, nombre: 'Las mejores' }).carpetas[0].nombre === 'Las mejores');
    check('renombrar a su mismo nombre en otras mayúsculas', t.carpeta({ accion: 'renombrar', id: a.id, nombre: 'LAS MEJORES' }).ok);
    const p = t.guardarPlantilla({ nombre: 'P', grafo: NUEVA });
    check('mover una del plugin y una propia', t.mover({ clave: 'plugin:nueva', carpeta: a.id }).ok && t.mover({ clave: p.id, carpeta: a.id }).ok);
    const filas = t.plantillas();
    check('la lista trae las carpetas y la de cada fila', filas.biblioteca.carpetas.length === 1 && filas.plantillas.find((x) => x.id === 'plugin:nueva').carpeta === a.id && filas.plantillas.find((x) => x.id === p.id).carpeta === a.id);
    check('mover a una carpeta que no existe: 404', t.mover({ clave: 'plugin:nueva', carpeta: 'c-00000000' }).status === 404);
    check('mover una clave que no existe: 404', t.mover({ clave: 'propia:0000000000000000', carpeta: null }).status === 404 && t.mover({ clave: 'otra', carpeta: null }).status === 400);
    check('borrar la carpeta: sus entradas a «Sin carpeta»', t.carpeta({ accion: 'borrar', id: a.id }).ok && t.plantillas().plantillas.find((x) => x.id === 'plugin:nueva').carpeta === null);
    for (let i = 0; i < 50; i++) t.carpeta({ accion: 'crear', nombre: `C${i}` });
    check('el tope de 50', leerBiblio().carpetas.length === 50 && t.carpeta({ accion: 'crear', nombre: 'Otra' }).motivo === 'tope');
    check('borrar la propia borra su entrada', t.borrarPlantilla({ id: p.id }).ok && !Object.hasOwn(leerBiblio().items, p.id));
    t.parar();
  });

  await group('La biblioteca: usos y la última que se quedó', async () => {
    cfg = config();
    borrarBiblio();
    const { t, comfy } = armar();
    const a = await t.abrir({ alma: 'alya', ventana, plantilla: 'plugin:nueva' });
    check('usos de plugin:nueva', leerBiblio().items['plugin:nueva'].usos === 1);
    comfy.correr('p-9', { 9: { class_type: 'SaveImage', inputs: { filename_prefix: `lagrange-taller/${a.sesion}/img` } } }, [{ filename: 'x.png', subfolder: `lagrange-taller/${a.sesion}` }]);
    await t._vuelta();
    const img = t.estado(a.sesion).imagenes[0];
    const q = await t.quedar(a.sesion, img.id, { alma: 'alya' });
    const u = leerBiblio().items['plugin:nueva'].ultima;
    check(':quedar pone la última', q.ok && u.alma === 'alya' && u.tareaId === q.tareaId && u.n === 1);
    check('y la lista la trae', t.plantillas().plantillas.find((x) => x.id === 'plugin:nueva').ultima.tareaId === q.tareaId);
    const p = t.guardarPlantilla({ nombre: 'Para quedar', grafo: NUEVA });
    const ap = await t.abrir({ alma: 'alya', ventana, plantilla: p.id });
    comfy.correr('p-9b', { 9: { class_type: 'SaveImage', inputs: { filename_prefix: `lagrange-taller/${ap.sesion}/img` } } }, [{ filename: 'w.png', subfolder: `lagrange-taller/${ap.sesion}` }]);
    await t._vuelta();
    const qp = await t.quedar(ap.sesion, t.estado(ap.sesion).imagenes[0].id, { alma: 'alya' });
    check('usos y ultima de una propia', qp.ok && leerBiblio().items[p.id].usos === 1 && leerBiblio().items[p.id].ultima.tareaId === qp.tareaId);
    t.parar();
  });

  await group('La biblioteca: dos :abrir y un :quedar a la vez no pierden nada', async () => {
    cfg = config();
    borrarBiblio();
    const { t, comfy } = armar();
    const a = await t.abrir({ alma: 'alya', ventana, plantilla: 'plugin:nueva' });
    comfy.correr('p-10', { 9: { class_type: 'SaveImage', inputs: { filename_prefix: `lagrange-taller/${a.sesion}/img` } } }, [{ filename: 'y.png', subfolder: `lagrange-taller/${a.sesion}` }]);
    await t._vuelta();
    const img = t.estado(a.sesion).imagenes[0];
    const [x, y, q] = await Promise.all([t.abrir({ alma: 'alya', ventana, plantilla: 'plugin:nueva' }), t.abrir({ alma: 'alya', ventana, plantilla: 'plugin:nueva' }), t.quedar(a.sesion, img.id, { alma: 'alya' })]);
    const it = leerBiblio().items['plugin:nueva'];
    check('usos 3 y la última puesta', x.ok && y.ok && q.ok && it.usos === 3 && it.ultima && it.ultima.tareaId === q.tareaId);
    t.parar();
  });

  await group('La biblioteca: lo que se lee se valida', async () => {
    cfg = config();
    const logs = [];
    const { t } = armar({ log: (m) => logs.push(m) });
    fs.mkdirSync(dirTaller, { recursive: true });
    fs.writeFileSync(path.join(dirTaller, 'biblioteca.json'), '{ esto no es json');
    const l = t.plantillas();
    check('corrupto: cuenta como vacío, con aviso en el log', l.ok && l.biblioteca.carpetas.length === 0 && logs.some((m) => /biblioteca\.json/.test(m)));
    check('y se reescribe con el próximo cambio', t.carpeta({ accion: 'crear', nombre: 'Nueva' }).ok && Array.isArray(leerBiblio().carpetas));
    const carpetas = [{ id: 'c-00000001', nombre: 'Una' }, { id: 'c-00000001', nombre: 'Repetida por id' }, { id: 'c-00000002', nombre: 'una' }, { id: 'mal', nombre: 'Id malo' }, { id: 'c-00000003', nombre: 'x'.repeat(41) }, ...Array.from({ length: 55 }, (_, i) => ({ id: `c-1${String(i).padStart(7, '0')}`, nombre: `N${i}` }))];
    fs.writeFileSync(path.join(dirTaller, 'biblioteca.json'), `{"v":1,"carpetas":${JSON.stringify(carpetas)},"items":{"__proto__":{"usos":5},"plugin:nueva":{"carpeta":"c-99999999","usos":"7","usada":"ayer","ultima":{"alma":"alya"}},"plugin:variacion":{"usos":"mucho"},"otra:cosa":{"usos":1},"plugin:edicion":"no"}}`);
    const f = t.plantillas();
    const nueva = f.plantillas.find((x) => x.id === 'plugin:nueva');
    check('las carpetas: sin ids repetidos, nombres repetidos, ids malos ni nombres largos; hasta 50', f.biblioteca.carpetas.length === 50 && f.biblioteca.carpetas[0].id === 'c-00000001' && !f.biblioteca.carpetas.some((c) => c.nombre === 'una' || c.id === 'mal'));
    check('una carpeta que no existe pasa a «Sin carpeta», usos de texto se normalizan, usada y ultima que no valen quedan en null', nueva.carpeta === null && nueva.usos === 7 && nueva.usada === null && nueva.ultima === null);
    check('usos que no son número: 0', f.plantillas.find((x) => x.id === 'plugin:variacion').usos === 0);
    fs.writeFileSync(path.join(dirTaller, 'biblioteca.json'), '{"v":1,"carpetas":[],"items":{"plugin:nueva":{"usos":[7],"usada":"2026-11-28T10:00:00-03:00"},"plugin:variacion":{"usos":true}}}');
    const f2 = t.plantillas().plantillas;
    check('usos como array o booleano: 0; una fecha con su zona horaria vale', f2.find((x) => x.id === 'plugin:nueva').usos === 0 && f2.find((x) => x.id === 'plugin:nueva').usada === '2026-11-28T10:00:00-03:00' && f2.find((x) => x.id === 'plugin:variacion').usos === 0);
    check('una clave reservada no ensucia el prototipo', ({}).usos === undefined && !Object.hasOwn(Object.prototype, 'usos'));
    fs.writeFileSync(path.join(dirTaller, 'biblioteca.json'), '{"v":1,"carpetas":{"no":"lista"},"items":{}}');
    check('carpetas que no es lista: vacía', t.plantillas().biblioteca.carpetas.length === 0);
    // No se puede escribir: biblioteca.json es una carpeta.
    borrarBiblio();
    fs.mkdirSync(path.join(dirTaller, 'biblioteca.json'));
    const { comfy } = { comfy: null };
    void comfy;
    const a = await t.abrir({ alma: 'alya', ventana, plantilla: 'plugin:nueva' });
    check('si no se puede escribir, :abrir responde bien', a.ok);
    check('y las carpetas lo dicen (escribir es la operación)', t.carpeta({ accion: 'crear', nombre: 'X' }).motivo === 'escritura');
    borrarBiblio();
    t.parar();
  });

  await group('Un biblioteca.json que no se puede escribir: :quedar responde bien', async () => {
    cfg = config();
    borrarBiblio();
    const { t, comfy } = armar();
    const a = await t.abrir({ alma: 'alya', ventana, plantilla: 'plugin:nueva' });
    comfy.correr('p-11', { 9: { class_type: 'SaveImage', inputs: { filename_prefix: `lagrange-taller/${a.sesion}/img` } } }, [{ filename: 'z.png', subfolder: `lagrange-taller/${a.sesion}` }]);
    await t._vuelta();
    borrarBiblio();
    fs.mkdirSync(path.join(dirTaller, 'biblioteca.json'));
    const q = await t.quedar(a.sesion, t.estado(a.sesion).imagenes[0].id, { alma: 'alya' });
    check(':quedar ya guardó la imagen y responde bien', q.ok && /^t_taller/.test(q.tareaId));
    borrarBiblio();
    t.parar();
  });

  // ------------------------------------------------------------- renombrar y duplicar
  await group('Renombrar y duplicar una propia', async () => {
    cfg = config();
    borrarBiblio();
    const { t } = armar();
    const g = t.guardarPlantilla({ nombre: 'Original', grafo: NUEVA, workflow: WF, origen: { tipo: 'archivo', nombre: 'x.json' } });
    const r = t.renombrarPlantilla({ id: g.id, nombre: '  Renombrada  ' });
    check('renombrar: recortado', r.ok && r.nombre === 'Renombrada' && t.plantillas().plantillas.find((p) => p.id === g.id).nombre === 'Renombrada');
    check('renombrar a «   »: 400 nombre', t.renombrarPlantilla({ id: g.id, nombre: '   ' }).motivo === 'nombre');
    t.plantillas();
    t.renombrarPlantilla({ id: g.id, nombre: 'Renombrado' });
    check('renombrar a un nombre del mismo largo: la lista lo ve enseguida', t.plantillas().plantillas.find((p) => p.id === g.id).nombre === 'Renombrado');
    t.renombrarPlantilla({ id: g.id, nombre: 'Renombrada' });
    check('renombrar una que no está: 404; una del plugin: 400', t.renombrarPlantilla({ id: 'propia:0000000000000000', nombre: 'x' }).status === 404 && t.renombrarPlantilla({ id: 'plugin:nueva', nombre: 'x' }).status === 400);
    const c = t.carpeta({ accion: 'crear', nombre: 'Mía' });
    t.mover({ clave: g.id, carpeta: c.id });
    await t.abrir({ alma: 'alya', ventana, plantilla: g.id });
    const d = t.duplicarPlantilla({ id: g.id });
    const od = JSON.parse(fs.readFileSync(path.join(dirTaller, 'plantillas', `${d.id.slice(7)}.json`), 'utf8'));
    check('duplicar: «(copia)», con su grafo, workflow y origen', d.ok && od.nombre === 'Renombrada (copia)' && od.workflow && od.origen.nombre === 'x.json' && od.grafo);
    const fd = t.plantillas().plantillas.find((p) => p.id === d.id);
    check('en la carpeta de la original y sin usos', fd.carpeta === c.id && fd.usos === 0 && t.plantillas().plantillas.find((p) => p.id === g.id).usos === 1);
    const largo = t.guardarPlantilla({ nombre: 'x'.repeat(80), grafo: NUEVA });
    const dl = t.duplicarPlantilla({ id: largo.id });
    check('el nombre de la copia se recorta a 80', dl.ok && t.plantillas().plantillas.find((p) => p.id === dl.id).nombre.length === 80);
    const dir = path.join(dirTaller, 'plantillas');
    const faltan = 200 - fs.readdirSync(dir).filter((f) => /^[a-z0-9]{16}\.json$/.test(f)).length;
    for (let i = 0; i < faltan; i++) t.guardarPlantilla({ nombre: `R${i}`, grafo: NUEVA });
    check('con 200: duplicar da 409 tope', t.duplicarPlantilla({ id: g.id }).motivo === 'tope');
    for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { force: true });
    t.parar();
  });

  // ------------------------------------------------------------- exportar
  await group('Exportar a ComfyUI', async () => {
    cfg = config();
    const { t, comfy } = armar();
    const n = await t.abrir({ alma: 'alya', ventana, plantilla: 'plugin:nueva' });
    const wf = clonar(WF);
    wf.nodes.find((x) => x.type === 'SaveImage').widgets_values[0] = `lagrange-taller/${n.sesion}/img`;
    const e = await t.exportarSesion(n.sesion, { nombre: 'faro', workflow: wf });
    check('a un nombre libre: overwrite=false y queda en workflows/', e.ok && e.ruta === 'faro.json' && comfy.posts[0].overwrite === 'false' && comfy.workflows.has('faro.json'));
    check('sin el prefijo del taller', JSON.parse(comfy.workflows.get('faro.json')).nodes.find((x) => x.type === 'SaveImage').widgets_values[0] === 'ComfyUI');
    const posts = comfy.posts.length;
    const ya = await t.exportarSesion(n.sesion, { nombre: 'FARO.json', workflow: wf });
    check('a uno que existe (sin distinguir mayúsculas): 409 ya-existe antes de subir', ya.status === 409 && ya.motivo === 'ya-existe' && comfy.posts.length === posts);
    const fj = await t.exportarSesion(n.sesion, { nombre: 'faro2.json', workflow: wf });
    check('exportar «faro2.json» no queda .json.json', fj.ok && comfy.workflows.has('faro2.json') && !comfy.workflows.has('faro2.json.json'));
    comfy.cortarPost = true;
    const corte = await t.exportarSesion(n.sesion, { nombre: 'cortado', workflow: wf });
    const corteR = await t.exportarSesion(n.sesion, { nombre: 'cortado', workflow: wf, reemplazar: true });
    check('un corte al exportar con la lista que lo muestra: ya-existe (también con reemplazar)', corte.motivo === 'ya-existe' && corteR.motivo === 'ya-existe');
    comfy.cortarPost = false;
    const re = await t.exportarSesion(n.sesion, { nombre: 'faro', workflow: wf, reemplazar: true });
    check('reemplazar: overwrite=true', re.ok && comfy.posts.at(-1).overwrite === 'true');
    comfy.postStatus = 409;
    check('un 409 de ComfyUI (se creó en el medio): ya-existe', (await t.exportarSesion(n.sesion, { nombre: 'otro', workflow: wf })).motivo === 'ya-existe');
    comfy.postStatus = 400;
    const inv = await t.exportarSesion(n.sesion, { nombre: 'otro2', workflow: wf });
    check('un 400 de ComfyUI: 400 nombre', inv.status === 400 && inv.motivo === 'nombre');
    comfy.postStatus = null;
    for (const nombre of ['a #1', 'por ciento 50%', 'y & o', 'mas+mas', 'ñandú']) {
      const r = await t.exportarSesion(n.sesion, { nombre, workflow: wf });
      check(`exportar «${nombre}» viaja codificado`, r.ok && comfy.workflows.has(`${nombre}.json`));
    }
    const antes = comfy.posts.length;
    for (const nombre of ['CON', 'faro.', '..', '.json', 'a/../b', 'x'.repeat(81)]) check(`«${nombre.slice(0, 10)}»: 400 nombre y no llega a ComfyUI`, (await t.exportarSesion(n.sesion, { nombre, workflow: wf })).motivo === 'nombre');
    check('ninguno de esos subió nada', comfy.posts.length === antes);
    check('un workflow que no vale: 400 workflow', (await t.exportarSesion(n.sesion, { nombre: 'x', workflow: { nodes: [] } })).motivo === 'workflow');
    check('una sesión que no está: 404', (await t.exportarSesion('s-0000000000000000', { nombre: 'x', workflow: wf })).status === 404);
    comfy.caido = true;
    check('ComfyUI apagado: 503', (await t.exportarSesion(n.sesion, { nombre: 'x', workflow: wf })).status === 503);
    comfy.caido = false;
    comfy.sinCarpeta = true;
    const sc = await t.exportarSesion(n.sesion, { nombre: 'primero', workflow: wf });
    check('sin workflows/ (404 de la lista): exportar sigue', sc.ok);
    comfy.sinCarpeta = false;
    // Desde la biblioteca.
    const sin = t.guardarPlantilla({ nombre: 'Sin', grafo: NUEVA });
    check('una propia sin workflow: 409 sin-workflow', (await t.exportarPlantilla({ id: sin.id, nombre: 'x' })).motivo === 'sin-workflow');
    const con = t.guardarPlantilla({ nombre: 'Con', grafo: NUEVA, workflow: wf });
    const ep = await t.exportarPlantilla({ id: con.id, nombre: 'desde la biblioteca' });
    check('una propia con workflow, sin abrirla', ep.ok && comfy.workflows.has('desde la biblioteca.json'));
    t.parar();
  });

  await group('s.biblioteca se valida al cargar sesion.json', async () => {
    cfg = config();
    const { t } = armar();
    const a = await t.abrir({ alma: 'alya', ventana, plantilla: 'plugin:nueva' });
    const b = await t.abrir({ alma: 'alya', ventana, plantilla: 'plugin:variacion', base: poner() });
    t.parar();
    for (const [s, valor] of [[a.sesion, 'otra:cosa'], [b.sesion, 'comfyui:../x.json']]) {
      const archivo = path.join(dirTaller, 'sesiones', s, 'sesion.json');
      fs.writeFileSync(archivo, JSON.stringify({ ...JSON.parse(fs.readFileSync(archivo, 'utf8')), biblioteca: valor }));
    }
    const { t: t2 } = armar();
    check('una clave que no vale queda en null', t2._sesiones.get(a.sesion).biblioteca === null && t2._sesiones.get(b.sesion).biblioteca === null);
    t2.parar();
  });

  // ------------------------------------------------------------- capacidad
  await group('La capacidad tallerBiblioteca', async () => {
    const bot = await importar('telegram-bridge/bot.js');
    const caps = bot.capacidadesV2({ leerConfig: () => cfg });
    check('true, y válida en el contrato', caps.capacidades.tallerBiblioteca === true && esquema.validar(contrato, 'capacidades', caps).length === 0);
    bot.usarRedParaTests({ rol: 'nodo' });
    const nodo = bot.capacidadesV2({ leerConfig: () => cfg });
    check('en un nodo, false (como taller)', nodo.capacidades.tallerBiblioteca === false && nodo.capacidades.taller === false && esquema.validar(contrato, 'capacidades', nodo).length === 0);
    bot.usarRedParaTests({ rol: 'solo' });
    check('una capacidad que no es booleana se rechaza', esquema.validar(contrato, 'capacidades', { ...caps, capacidades: { ...caps.capacidades, tallerBiblioteca: 'si' } }).length > 0);
  });

  fs.rmSync(raiz, { recursive: true, force: true });
  process.exit(report() ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
