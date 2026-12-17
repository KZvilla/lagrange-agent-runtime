/**
 * FEAT-266 S3 — Las descargas del inventario: validación contra el inventario, 409 (por id y por destino), cola llena,
 * redirecciones (https y sin autorización al cambiar de origen), 401, tamaño y sha256, cancelar, espacio, el token que nunca sale, el rename que no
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
    inventario: async () => esc.inv, fuentes: () => esc.fuentes,
    publicar: (x) => { eventos.push(x); if (extra.alEvento) extra.alEvento(x, d); },
    resolverToken: extra.resolver || (async (ref, variable) => { tokens.push({ ref, variable }); return extra.token || { valor: TOKEN }; }),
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

  await group('auditoría: 409 por destino, cola llena, carpeta «models» doble', async () => {
    // Dos ids que en Windows son el mismo archivo (mayúsculas): el segundo es 409 por destino.
    const esc = escena('e-dup');
    const rutaX = path.join(esc.modelos, 'vae', 'X.safetensors');
    esc.inv.grupos[0].elementos.push({ id: 'imagenes:vae/X.safetensors', nombre: 'X.safetensors', estado: 'falta', ruta: rutaX, descarga: { fuente: 'huggingface.co', gb: 0, licencia: null, token: 'huggingface' } });
    const lento = fetchFalso({ 'https://huggingface.co/o/r/resolve/main/x.safetensors': { status: 200, cuerpo: CONTENIDO, lento: 30 } });
    const m = motor(esc, lento);
    check('el primero entra', (await m.d.pedir('imagenes:vae/x.safetensors')).ok);
    const otro = await m.d.pedir('imagenes:vae/X.safetensors');
    if (process.platform === 'win32') check('otro id al mismo destino: 409', otro.codigo === 409 && /destino/.test(otro.error) && m.d.lista().length === 1, JSON.stringify(otro));
    else check('en un disco que distingue mayúsculas son dos archivos', otro.ok === true);
    m.d.cerrar();
    await esperar(80);

    // Once pedidos: el undécimo, 409 por la cola llena.
    const comfy = path.join(raiz, 'e-cola', 'ComfyUI');
    const modelos = path.join(comfy, 'models');
    fs.mkdirSync(modelos, { recursive: true });
    const elementos = [];
    const fuentes = new Map();
    const rutas = {};
    for (let i = 0; i < 11; i++) {
      const n = `m${i}.safetensors`;
      const url = `https://huggingface.co/o/r/resolve/main/${n}`;
      elementos.push({ id: `imagenes:vae/${n}`, nombre: n, estado: 'falta', ruta: path.join(modelos, 'vae', n), descarga: { fuente: 'huggingface.co', gb: 0, licencia: null, token: null } });
      fuentes.set(`vae/${n}`, { destino: `vae/${n}`, url, sha256: SHA, token: null, bytes: CONTENIDO.length, mb: null });
      rutas[url] = { status: 200, cuerpo: CONTENIDO, lento: 30 };
    }
    const mc = motor({ inv: { grupos: [{ id: 'imagenes', carpetas: [{ ruta: comfy, existe: true }, { ruta: modelos, existe: true }], elementos }] }, fuentes }, fetchFalso(rutas));
    for (let i = 0; i < 10; i++) await mc.d.pedir(`imagenes:vae/m${i}.safetensors`);
    const lleno = await mc.d.pedir('imagenes:vae/m10.safetensors');
    check('el undécimo: 409, la cola está llena', lleno.codigo === 409 && /llena/.test(lleno.error) && mc.d.lista().length === 10, JSON.stringify(lleno));
    mc.d.cerrar();
    await esperar(80);
    check('cerrar vacía la cola', mc.d.lista().length === 0);

    // La raíz de ComfyUI se llama «models»: la carpeta de modelos es la de adentro.
    const raizModels = path.join(raiz, 'e-raiz', 'models');
    const adentro = path.join(raizModels, 'models');
    fs.mkdirSync(adentro, { recursive: true });
    const rutaR = path.join(adentro, 'vae', 'x.safetensors');
    const invR = { grupos: [{ id: 'imagenes', carpetas: [{ ruta: raizModels, existe: true }, { ruta: adentro, existe: true }], elementos: [
      { id: 'imagenes:vae/x.safetensors', nombre: 'x.safetensors', estado: 'falta', ruta: rutaR, descarga: { fuente: 'huggingface.co', gb: 0, licencia: null, token: null } }] }] };
    const planR = planDe(invR, 'imagenes:vae/x.safetensors', esc.fuentes);
    check('raíz llamada models: el plan usa la carpeta de adentro', planR.ok && planR.destino === rutaR && planR.modelos === adentro, JSON.stringify(planR));
  });

  await group('auditoría: cancelar tarde, el archivo que aparece, el tamaño anunciado, el puerto y KeePassXC lento', async () => {
    const url = 'https://huggingface.co/o/r/resolve/main/x.safetensors';
    // Cancelar cuando ya se leyó todo (verificando): no se instala.
    const e1 = escena('f-tarde');
    const m1 = motor(e1, fetchFalso({ [url]: { status: 200, cuerpo: CONTENIDO } }), { alEvento: (x, d) => { if (x.estado === 'verificando') d.cancelar(x.id); } });
    await m1.d.pedir('imagenes:vae/x.safetensors');
    const f1 = await hastaFin(m1.eventos, 'imagenes:vae/x.safetensors');
    check('cancelar al verificar: cancelada, sin archivo ni parcial', f1 && f1.estado === 'cancelada' && !fs.existsSync(e1.ruta) && !fs.existsSync(`${e1.ruta}.parcial`), JSON.stringify(f1));

    // Otro proceso crea el archivo mientras se verifica: el enlace duro falla y no se pisa.
    const e2 = escena('f-aparece');
    const m2 = motor(e2, fetchFalso({ [url]: { status: 200, cuerpo: CONTENIDO } }), { alEvento: (x) => { if (x.estado === 'verificando') fs.writeFileSync(e2.ruta, 'de otro'); } });
    await m2.d.pedir('imagenes:vae/x.safetensors');
    const f2 = await hastaFin(m2.eventos, 'imagenes:vae/x.safetensors');
    check('el archivo que aparece al final no se pisa', f2 && f2.estado === 'error' && /apareció/.test(f2.error) && fs.readFileSync(e2.ruta, 'utf8') === 'de otro' && !fs.existsSync(`${e2.ruta}.parcial`), JSON.stringify(f2));

    // Una fuente con estimación (Civitai, mb): manda el content-length.
    const e3 = escena('f-anunciado', { bytes: null });
    e3.fuentes.get('vae/x.safetensors').mb = 1;
    const m3 = motor(e3, fetchFalso({ [url]: { status: 200, headers: { 'content-length': String(CONTENIDO.length) }, cuerpo: CONTENIDO } }));
    await m3.d.pedir('imagenes:vae/x.safetensors');
    const f3 = await hastaFin(m3.eventos, 'imagenes:vae/x.safetensors');
    check('con estimación: el total pasa a ser lo anunciado y termina lista', f3 && f3.estado === 'lista' && f3.total === CONTENIDO.length, JSON.stringify(f3));
    const e4 = escena('f-corto', { bytes: null });
    const m4 = motor(e4, fetchFalso({ [url]: { status: 200, headers: { 'content-length': String(CONTENIDO.length + 10) }, cuerpo: CONTENIDO } }));
    await m4.d.pedir('imagenes:vae/x.safetensors');
    const f4 = await hastaFin(m4.eventos, 'imagenes:vae/x.safetensors');
    check('llegan menos bytes que los anunciados: error', f4 && f4.estado === 'error' && /Llegaron/.test(f4.error) && !fs.existsSync(e4.ruta), JSON.stringify(f4));
    const e5 = escena('f-espacio', { bytes: null });
    e5.fuentes.get('vae/x.safetensors').mb = 1;
    const m5 = motor(e5, fetchFalso({ [url]: { status: 200, headers: { 'content-length': String(4e9) }, cuerpo: CONTENIDO } }), { libre: () => 2e9 });
    await m5.d.pedir('imagenes:vae/x.safetensors');
    const f5 = await hastaFin(m5.eventos, 'imagenes:vae/x.safetensors');
    check('lo anunciado no entra en el disco: no baja', f5 && f5.estado === 'error' && /No hay espacio/.test(f5.error) && !fs.existsSync(`${e5.ruta}.parcial`), JSON.stringify(f5));

    // Una redirección al mismo host en otro puerto ya es otro origen: sin autorización.
    const e6 = escena('f-puerto');
    const f6 = fetchFalso({ [url]: { status: 302, headers: { location: 'https://huggingface.co:8443/x' } }, 'https://huggingface.co:8443/x': { status: 200, cuerpo: CONTENIDO } });
    const m6 = motor(e6, f6);
    await m6.d.pedir('imagenes:vae/x.safetensors');
    await hastaFin(m6.eventos, 'imagenes:vae/x.safetensors');
    check('otro puerto: sin Authorization', f6.llamadas.length === 2 && f6.llamadas[0].headers.authorization && !('authorization' in f6.llamadas[1].headers));

    // KeePassXC que no responde: cancelar no espera los 120 s.
    const e7 = escena('f-keepass');
    const m7 = motor(e7, fetchFalso({}), { resolver: () => new Promise(() => {}) });
    await m7.d.pedir('imagenes:vae/x.safetensors');
    while (!m7.eventos.some((x) => x.estado === 'bajando')) await esperar(5);
    m7.d.cancelar('imagenes:vae/x.safetensors');
    const f7 = await hastaFin(m7.eventos, 'imagenes:vae/x.safetensors', 1000);
    check('cancelar mientras se lee el token: cancelada enseguida', f7 && f7.estado === 'cancelada', JSON.stringify(f7));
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
