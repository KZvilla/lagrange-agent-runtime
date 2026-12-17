/**
 * FEAT-266 S3 — Las descargas del inventario: validación contra el inventario, 409, cola, redirecciones (https y sin
 * autorización al cambiar de host), 401, tamaño y sha256, cancelar, espacio, el token que nunca sale, el rename que no
 * pisa, y las rutas v2. Con un fetch falso: nada sale a la red.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

const { check, group, report } = require('./lib/assert');
const { crearDescargas, planDe } = require('../mcp-server/inventario/descargas.js');

const borrar = (d) => { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); } catch {} };
const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat266d-'));
const TOKEN = 'hf_TOKEN-que-nunca-sale-1234567890';
const CONTENIDO = Buffer.from('contenido del modelo '.repeat(500));
const SHA = crypto.createHash('sha256').update(CONTENIDO).digest('hex');
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

/** Una instalación con la carpeta de modelos y un inventario con un elemento que falta. */
function escena(nombre, { token = 'huggingface', bytes = CONTENIDO.length, sha = SHA, estado = 'falta' } = {}) {
  const comfy = path.join(raiz, nombre, 'ComfyUI');
  const modelos = path.join(comfy, 'models');
  fs.mkdirSync(modelos, { recursive: true });
  const ruta = path.join(modelos, 'vae', 'x.safetensors');
  const inv = { grupos: [{ id: 'imagenes', carpetas: [{ ruta: comfy, existe: true }, { ruta: modelos, existe: true }], elementos: [
    { id: 'imagenes:vae/x.safetensors', nombre: 'x.safetensors', estado, ruta, descarga: { fuente: 'huggingface.co', gb: 0, licencia: null, token } },
    { id: 'imagenes:vae/sinfuente.safetensors', nombre: 's', estado: 'falta', ruta: path.join(modelos, 'vae', 'sinfuente.safetensors'), descarga: null }
  ] }] };
  const fuentes = new Map([['vae/x.safetensors', { destino: 'vae/x.safetensors', url: 'https://huggingface.co/o/r/resolve/main/x.safetensors', sha256: sha, token, bytes, mb: null }]]);
  return { modelos, ruta, inv, fuentes };
}

/** Un fetch falso: `rutas[url]` → `{ status, headers, cuerpo, lento }`. Guarda cada llamada con sus cabeceras. */
function fetchFalso(rutas) {
  const llamadas = [];
  const fn = async (url, opts) => {
    llamadas.push({ url, headers: { ...opts.headers }, redirect: opts.redirect });
    const r = rutas[url];
    if (!r) return new Response(null, { status: 404 });
    const cuerpo = r.cuerpo || null;
    let stream = null;
    if (cuerpo) {
      stream = new ReadableStream({
        async pull(ctrl) {
          if (!this.i) this.i = 0;
          if (opts.signal && opts.signal.aborted) { ctrl.error(Object.assign(new Error('abortado'), { name: 'AbortError' })); return; }
          if (this.i >= cuerpo.length) { ctrl.close(); return; }
          if (r.lento) await esperar(r.lento);
          if (opts.signal && opts.signal.aborted) { ctrl.error(Object.assign(new Error('abortado'), { name: 'AbortError' })); return; }
          ctrl.enqueue(new Uint8Array(cuerpo.subarray(this.i, this.i + 1000)));
          this.i += 1000;
        }
      });
    }
    return new Response(stream, { status: r.status || 200, headers: r.headers || {} });
  };
  return { fn, llamadas };
}

/** Espera a que una descarga termine (lista, error o cancelada) mirando los eventos. */
async function hastaFin(eventos, id, ms = 5000) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    const e = eventos.filter((x) => x.id === id).pop();
    if (e && ['lista', 'error', 'cancelada'].includes(e.estado)) return e;
    await esperar(10);
  }
  return null;
}

function motor(esc, f, extra = {}) {
  const eventos = [];
  const tokens = [];
  const d = crearDescargas({
    inventario: async () => esc.inv, fuentes: () => esc.fuentes, publicar: (x) => eventos.push(x),
    resolverToken: async (ref, variable) => { tokens.push({ ref, variable }); return extra.token || { valor: TOKEN }; },
    env: extra.env || {}, fetchImpl: f.fn, libre: extra.libre || (() => 1e15), ahora: () => Date.now()
  });
  return { d, eventos, tokens };
}

(async () => {
  await group('lo que no se puede pedir', async () => {
    const esc = escena('a');
    const { d } = motor(esc, fetchFalso({}));
    check('sin id: 400', (await d.pedir('')).codigo === 400);
    check('un id que no está: 404', (await d.pedir('imagenes:vae/otro.safetensors')).codigo === 404);
    check('sin fuente: 409', (await d.pedir('imagenes:vae/sinfuente.safetensors')).codigo === 409);
    const p = escena('a2', { estado: 'presente' });
    check('lo que no falta: 409', motor(p, fetchFalso({})).d && (await motor(p, fetchFalso({})).d.pedir('imagenes:vae/x.safetensors')).codigo === 409);
    const plan = planDe(esc.inv, 'imagenes:vae/x.safetensors', esc.fuentes);
    check('el plan: destino dentro de models y la fuente', plan.ok && plan.destino === esc.ruta);
    const otro = JSON.parse(JSON.stringify(esc.inv));
    otro.grupos[0].elementos[0].ruta = path.join(raiz, 'fuera.safetensors');
    check('un destino que no coincide con el de la carpeta de modelos: 409', planDe(otro, 'imagenes:vae/x.safetensors', esc.fuentes).codigo === 409);
  });

  await group('una descarga buena: redirección a otro host, sin autorización allá, hash y rename', async () => {
    const esc = escena('b');
    const f = fetchFalso({
      'https://huggingface.co/o/r/resolve/main/x.safetensors': { status: 302, headers: { location: 'https://cdn-lfs.huggingface.co/blob?firma=abc' } },
      'https://cdn-lfs.huggingface.co/blob?firma=abc': { status: 200, headers: { 'content-length': String(CONTENIDO.length) }, cuerpo: CONTENIDO }
    });
    const { d, eventos, tokens } = motor(esc, f, { env: { HF_TOKEN: 'keepassxc:mi-hf' } });
    const r = await d.pedir('imagenes:vae/x.safetensors');
    check('el pedido entra en la cola', r.ok && r.descarga.estado === 'en-cola');
    const dup = await d.pedir('imagenes:vae/x.safetensors');
    check('el mismo id otra vez: 409, sin encolar dos veces', dup.codigo === 409 && d.lista().length === 1);
    const fin = await hastaFin(eventos, 'imagenes:vae/x.safetensors');
    check('termina lista', fin && fin.estado === 'lista', JSON.stringify(fin));
    check('el archivo quedó con el contenido exacto y sin parcial', fs.readFileSync(esc.ruta).equals(CONTENIDO) && !fs.existsSync(`${esc.ruta}.parcial`));
    check('el token se pidió con la referencia del .env (HF_TOKEN)', tokens.length === 1 && tokens[0].ref === 'keepassxc:mi-hf' && tokens[0].variable === 'HF_TOKEN');
    check('la autorización fue al host de la fuente', f.llamadas[0].headers.authorization === `Bearer ${TOKEN}` && f.llamadas[0].redirect === 'manual');
    check('y NO al CDN (otro host)', f.llamadas[1] && !('authorization' in f.llamadas[1].headers));
    const json = JSON.stringify(eventos);
    check('ningún evento lleva el token ni las URL', !json.includes(TOKEN) && !json.includes('firma=abc') && !json.includes('huggingface.co/o/r'));
    check('los eventos: en-cola, bajando, verificando, lista', ['en-cola', 'bajando', 'verificando', 'lista'].every((e) => eventos.some((x) => x.estado === e)));
    check('la cola queda vacía', d.lista().length === 0);
  });

  await group('lo que falla y no deja nada', async () => {
    const casos = [
      ['redirección a http', { 'https://huggingface.co/o/r/resolve/main/x.safetensors': { status: 302, headers: { location: 'http://malo.example/x' } } }, /no es https/],
      ['401', { 'https://huggingface.co/o/r/resolve/main/x.safetensors': { status: 401 } }, /rechazó el token \(401\)/],
      ['tamaño anunciado distinto', { 'https://huggingface.co/o/r/resolve/main/x.safetensors': { status: 200, headers: { 'content-length': '5' }, cuerpo: Buffer.from('12345') } }, /tamaño no coincide/],
      ['llegan bytes de más', { 'https://huggingface.co/o/r/resolve/main/x.safetensors': { status: 200, cuerpo: Buffer.concat([CONTENIDO, Buffer.from('extra'.repeat(300))]) } }, /más de lo esperado/],
      ['500', { 'https://huggingface.co/o/r/resolve/main/x.safetensors': { status: 500 } }, /respondió 500/]
    ];
    for (const [nombre, rutas, re] of casos) {
      const esc = escena(`c-${nombre.replace(/\W+/g, '')}`);
      const { d, eventos } = motor(esc, fetchFalso(rutas));
      await d.pedir('imagenes:vae/x.safetensors');
      const fin = await hastaFin(eventos, 'imagenes:vae/x.safetensors');
      check(`${nombre}: error claro, sin archivo ni parcial`, fin && fin.estado === 'error' && re.test(fin.error) && !fs.existsSync(esc.ruta) && !fs.existsSync(`${esc.ruta}.parcial`), fin && fin.error);
    }
    const esc = escena('c-sha', { sha: 'b'.repeat(64) });
    const { d, eventos } = motor(esc, fetchFalso({ 'https://huggingface.co/o/r/resolve/main/x.safetensors': { status: 200, cuerpo: CONTENIDO } }));
    await d.pedir('imagenes:vae/x.safetensors');
    const fin = await hastaFin(eventos, 'imagenes:vae/x.safetensors');
    check('sha256 distinto: se descarta', fin.estado === 'error' && /sha256/.test(fin.error) && !fs.existsSync(esc.ruta) && !fs.existsSync(`${esc.ruta}.parcial`));
    const e2 = escena('c-token');
    const m2 = motor(e2, fetchFalso({}), { token: { valor: null, codigo: 'sin-entrada' } });
    await m2.d.pedir('imagenes:vae/x.safetensors');
    const f2 = await hastaFin(m2.eventos, 'imagenes:vae/x.safetensors');
    check('sin token: dice cuál falta y dónde', f2.estado === 'error' && /Falta el token de Hugging Face/.test(f2.error) && /lagrange:\/\/huggingface/.test(f2.error));
    const e3 = escena('c-espacio');
    const m3 = motor(e3, fetchFalso({}), { libre: () => 10 });
    await m3.d.pedir('imagenes:vae/x.safetensors');
    const f3 = await hastaFin(m3.eventos, 'imagenes:vae/x.safetensors');
    check('sin espacio: no empieza', f3.estado === 'error' && /No hay espacio/.test(f3.error) && m3.tokens.length === 0);
    const e4 = escena('c-existe');
    fs.mkdirSync(path.dirname(e4.ruta), { recursive: true });
    fs.writeFileSync(e4.ruta, 'del usuario');
    const m4 = motor(e4, fetchFalso({ 'https://huggingface.co/o/r/resolve/main/x.safetensors': { status: 200, cuerpo: CONTENIDO } }));
    await m4.d.pedir('imagenes:vae/x.safetensors');
    const f4 = await hastaFin(m4.eventos, 'imagenes:vae/x.safetensors');
    check('si el archivo apareció, no se pisa', f4.estado === 'error' && fs.readFileSync(e4.ruta, 'utf8') === 'del usuario');
  });

  await group('cancelar y la cola', async () => {
    const esc = escena('d');
    const f = fetchFalso({ 'https://huggingface.co/o/r/resolve/main/x.safetensors': { status: 200, cuerpo: CONTENIDO, lento: 30 } });
    const { d, eventos } = motor(esc, f);
    await d.pedir('imagenes:vae/x.safetensors');
    while (!eventos.some((x) => x.estado === 'bajando')) await esperar(5);
    await esperar(60);
    const c = d.cancelar('imagenes:vae/x.safetensors');
    check('cancelar la activa responde cancelando', c.ok && c.descarga.estado === 'cancelando');
    const fin = await hastaFin(eventos, 'imagenes:vae/x.safetensors');
    check('termina cancelada y borra el parcial', fin.estado === 'cancelada' && !fs.existsSync(`${esc.ruta}.parcial`) && !fs.existsSync(esc.ruta));
    check('cancelar lo que no está: 404', d.cancelar('nada').codigo === 404);
  });

  await group('las rutas v2 y el tema', async () => {
    const { rutasInstalacionV2 } = await import(pathToFileURL(path.join(__dirname, '..', 'telegram-bridge', 'web', 'v2', 'instalacion.js')).href);
    check('sin motor no hay rutas', rutasInstalacionV2({}).length === 0);
    const llamadas = [];
    const rutas = rutasInstalacionV2({ descargas: { lista: () => [], pedir: async (id) => { llamadas.push(['pedir', id]); return { ok: true }; }, cancelar: (id) => { llamadas.push(['cancelar', id]); return { ok: true }; } } });
    const de = (m, u) => rutas.find((r) => r.metodo === m && r.patron.test(u));
    await de('POST', '/api/v2/instalacion/descargas').fn({ cuerpo: { id: 'imagenes:vae/x.safetensors' } });
    const del = de('DELETE', '/api/v2/instalacion/descargas/imagenes%3Avae%2Fx.safetensors');
    del.fn({ p: [decodeURIComponent(del.patron.exec('/api/v2/instalacion/descargas/imagenes%3Avae%2Fx.safetensors')[1])] });
    check('POST pide con el id del cuerpo y DELETE cancela con el de la ruta', llamadas[0][1] === 'imagenes:vae/x.safetensors' && llamadas[1][1] === 'imagenes:vae/x.safetensors');
    check('GET lista', de('GET', '/api/v2/instalacion/descargas').fn().ok === true);
    const { RE_TEMA, crearAlmacen } = await import(pathToFileURL(path.join(__dirname, '..', 'telegram-bridge', 'web', 'v2', 'almacen-eventos.js')).href);
    check('el tema instalacion es válido', RE_TEMA.test('instalacion'));
    const { cargarContrato, validar } = await import(pathToFileURL(path.join(__dirname, '..', 'telegram-bridge', 'web', 'v2', 'esquema.js')).href);
    const ok = validar(cargarContrato(), 'evento:instalacion.descarga', { id: 'imagenes:vae/x.safetensors', nombre: 'x', estado: 'bajando', bytes: 10, total: 100, error: null });
    check('el evento valida contra el contrato', ok.length === 0, ok.join(' | '));
    check('un estado inventado no', validar(cargarContrato(), 'evento:instalacion.descarga', { id: 'a', nombre: 'x', estado: 'robando', bytes: 0, total: null, error: null }).length > 0);
    void crearAlmacen;
  });

  borrar(raiz);
  report();
})();
