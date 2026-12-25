/**
 * FEAT-263 — Los servicios caídos en el tema `salud`: el vigía de los getUpdates, la cuarentena por alma, las versiones
 * atrasadas y la lista de `saludV2`. Sin consultas nuevas: el transformer llama a `prev` una sola vez y nada arma relojes.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { check, group, report } = require('./lib/assert');

const RAIZ = path.join(__dirname, '..');
const importar = (rel) => import(pathToFileURL(path.join(RAIZ, rel)).href);
const MIN = 60 * 1000;
const TOKEN = '123456789:AAHfakefakefakefakefakefakefake12345';

async function main() {
  const v = await importar('telegram-bridge/vigia-servicios.js');
  const lect = await importar('telegram-bridge/web/v2/lecturas.js');
  const esq = await importar('telegram-bridge/web/v2/esquema.js');
  const contrato = esq.cargarContrato();

  await group('FEAT-263 · el transformer de getUpdates', async () => {
    let t = 1_000_000;
    const vigia = v.crearVigia({ ahora: () => t });
    const obs = vigia.observarPolling('general');
    let llamadas = 0;
    const prevOk = async () => { llamadas++; return { ok: true, result: [] }; };
    const red = new Error('Network request for \'getUpdates\' failed!');
    const prevFalla = async () => { llamadas++; throw red; };

    const r = await obs(prevOk, 'getUpdates', {}, undefined);
    check('devuelve lo de prev', r && r.ok === true && llamadas === 1);
    check('sin fallos: nada caído', vigia.caidos(t).length === 0);

    let relanzado = null;
    try { await obs(prevFalla, 'getUpdates', {}, undefined); } catch (e) { relanzado = e; }
    check('relanza el mismo error', relanzado === red && llamadas === 2);
    const desde = t;
    t += 30 * 1000;
    try { await obs(prevFalla, 'getUpdates', {}, undefined); } catch {}
    check('un segundo fallo no pisa el comienzo de la racha', vigia._bots.get('general').falloDesde === desde);
    t = desde + 2 * MIN - 1;
    check('con menos de 2 min no está caído', vigia.caidos(t).length === 0);
    t = desde + 2 * MIN;
    const c = vigia.caidos(t);
    check('con 2 min está caído, con el motivo y desde', c.length === 1 && c[0].nombre === 'general' && c[0].desde === desde && /failed/.test(c[0].motivo), JSON.stringify(c));
    await obs(prevOk, 'getUpdates', {}, undefined);
    check('un getUpdates bueno limpia el fallo', vigia.caidos(t).length === 0);

    // ok:false también es un fallo.
    await obs(async () => ({ ok: false, description: 'Bad Gateway' }), 'getUpdates', {}, undefined);
    t += 3 * MIN;
    check('ok:false cuenta como fallo', vigia.caidos(t).some((x) => x.motivo === 'Bad Gateway'));
    await obs(prevOk, 'getUpdates', {}, undefined);

    // El stop del bot (AbortError) no cuenta.
    const aborto = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    try { await obs(async () => { throw aborto; }, 'getUpdates', {}, undefined); } catch {}
    t += 3 * MIN;
    check('un AbortError no cuenta', vigia.caidos(t).length === 0);
    // El que grammy envuelve en HttpError.error tampoco; un socket cortado con «aborted» en el mensaje sí (auditoría F1).
    try { await obs(async () => { throw Object.assign(new Error('Network request for \'getUpdates\' failed!'), { error: aborto }); }, 'getUpdates', {}, undefined); } catch {}
    t += 3 * MIN;
    check('un aborto envuelto por grammy no cuenta', vigia.caidos(t).length === 0);
    const cortado = t;
    try { await obs(async () => { throw new Error('request to https://api.telegram.org failed, reason: aborted'); }, 'getUpdates', {}, undefined); } catch {}
    t += 2 * MIN;
    check('un socket cortado («aborted» en el mensaje) sí cuenta', vigia.caidos(t).some((x) => x.desde === cortado));
    await obs(prevOk, 'getUpdates', {}, undefined);

    // En vuelo hace 2 min o más: colgado.
    let soltar;
    const colgado = obs(() => new Promise((res) => { soltar = res; }), 'getUpdates', {}, undefined);
    const inicio = t;
    t += 2 * MIN - 1;
    check('en vuelo con menos de 2 min: no', vigia.caidos(t).length === 0);
    t = inicio + 2 * MIN;
    check('en vuelo con 2 min: caído («no contesta»)', vigia.caidos(t).some((x) => x.motivo === 'Telegram no contesta' && x.desde === inicio));
    soltar({ ok: true, result: [] });
    await colgado;
    check('al contestar deja de estar en vuelo', vigia.caidos(t).length === 0);

    // Otro método pasa sin tocarse y sin anotar nada.
    const antes = vigia._bots.size;
    let visto = null;
    const r2 = await v.crearVigia().observarPolling('x')(async (m, p) => { visto = [m, p]; return { ok: true, result: 7 }; }, 'sendMessage', { a: 1 });
    check('otro método pasa intacto', r2.result === 7 && visto[0] === 'sendMessage' && visto[1].a === 1 && vigia._bots.size === antes);

    // El motivo sale redactado.
    try { await obs(async () => { throw new Error(`fallo con bot${TOKEN}`); }, 'getUpdates', {}, undefined); } catch {}
    t += 3 * MIN;
    const m = vigia.caidos(t)[0].motivo;
    check('el motivo sale redactado', !m.includes('AAHfake') && m.includes('[REDACTED]'), m);
    check('el motivo se corta a 200', v.motivoDe(new Error('x'.repeat(500))).length === 200);

    // El arranque de un bot extra.
    vigia.arranqueFallido('alya', 'Unauthorized');
    const t0 = t;
    t += 2 * MIN;
    check('un arranque fallido cae a los 2 min', vigia.caidos(t).some((x) => x.nombre === 'alya' && x.desde === t0 && x.motivo === 'Unauthorized'));
    vigia.arranqueBueno('alya');
    check('el arranque bueno lo levanta', !vigia.caidos(t).some((x) => x.nombre === 'alya'));
  });

  await group('FEAT-263 · el vigía nunca corta el polling (auditoría F4)', async () => {
    const roto = v.crearVigia({ ahora: () => { throw new Error('reloj roto'); } });
    const obs = roto.observarPolling('general');
    const r = await obs(async () => ({ ok: true, result: [1] }), 'getUpdates', {});
    check('con su contabilidad rota devuelve lo de prev', r.result[0] === 1);
    const e = new Error('red');
    let relanzado = null;
    try { await obs(async () => { throw e; }, 'getUpdates', {}); } catch (x) { relanzado = x; }
    check('y relanza el mismo error', relanzado === e);
  });

  await group('FEAT-263 · sin llamadas propias', async () => {
    const vigia = v.crearVigia();
    const obs = vigia.observarPolling('general');
    let n = 0;
    await obs(async () => { n++; return { ok: true, result: [] }; }, 'getUpdates', {});
    try { await obs(async () => { n++; throw new Error('x'); }, 'getUpdates', {}); } catch {}
    check('el transformer llama a prev una sola vez por llamada', n === 2);
    const fuente = fs.readFileSync(path.join(RAIZ, 'telegram-bridge', 'vigia-servicios.js'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    check('el vigía no arma relojes ni habla con la red', !/setInterval|setTimeout|fetch\(|require\(['"]node:https?['"]\)|from ['"]node:https?['"]/.test(fuente));
    const lecturas = fs.readFileSync(path.join(RAIZ, 'telegram-bridge', 'web', 'v2', 'lecturas.js'), 'utf8');
    check('lecturas.js sigue con sus tres relojes', (lecturas.match(/setInterval\(/g) || []).length === 2 && (lecturas.match(/setTimeout\(/g) || []).length === 1);
    const bot = fs.readFileSync(path.join(RAIZ, 'telegram-bridge', 'bot.js'), 'utf8');
    const iAuto = bot.indexOf('const reintentar = autoRetry(');
    const iVigia = bot.indexOf('bot.api.config.use(vigiaServicios.observarPolling(nombre))');
    check('el vigía va después de autoRetry (lo envuelve)', iAuto > 0 && iVigia > iAuto);
    check('las cuentas salen de la config del workspace (auditoría F1)', /crearServicios\(\{ vigia: vigiaServicios, esperas: \(\) => botsDeAlmas\(\)\.esperando\(\), version: VERSION_LAGRANGE, cwd: resolveWorkspace\(\) \}\)/.test(bot));
    check('servicios llega a las rutas y a los productores', /crearProductoresLectura\(\{ servicios: serviciosV2,/.test(bot) && /servicios: serviciosV2, redactar: redactarV2/.test(bot));
  });

  await group('FEAT-263 · cuarentena por alma', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f263-almas-'));
    try {
      const env = { ...process.env, LAGRANGE_ALMAS_DIR: dir };
      for (const [clave, n] of [['alya', 3], ['bananero', 0]]) {
        fs.mkdirSync(path.join(dir, clave), { recursive: true });
        fs.writeFileSync(path.join(dir, clave, 'cuarentena.json'), JSON.stringify({ entradas: Array.from({ length: n }, (_, i) => ({ id: `qa_${i}aaaaaa` })) }));
      }
      fs.mkdirSync(path.join(dir, 'rota'));
      fs.writeFileSync(path.join(dir, 'rota', 'cuarentena.json'), '{no es json');
      const cuar = require(path.join(RAIZ, 'mcp-server', 'almas', 'cuarentena.js'));
      const porAlma = cuar.contarPorAlma(env);
      check('contarPorAlma: una fila por alma, la ilegible en cero', JSON.stringify(porAlma) === JSON.stringify([{ nombre: 'alya', cantidad: 3 }, { nombre: 'bananero', cantidad: 0 }, { nombre: 'rota', cantidad: 0 }]), JSON.stringify(porAlma));
      check('contarTodas sigue igual', cuar.contarTodas(env) === 3);
      check('cuarentenaPorAlma deja solo las que tienen', JSON.stringify(v.cuarentenaPorAlma(env)) === JSON.stringify([{ nombre: 'alya', cantidad: 3 }]));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  await group('FEAT-263 · versiones atrasadas', async () => {
    const inst = (pares) => pares.map(([cuenta, version, estado = 'instalado']) => ({ cuenta, version, estado }));
    const a = v.versionesAtrasadas({ version: '4.15.0', instaladas: inst([['principal', '4.12.0'], ['trabajo', '4.12.0']]) });
    check('las cuentas detrás del daemon', JSON.stringify(a) === JSON.stringify([{ nombre: 'principal', version: '4.12.0', esperada: '4.15.0' }, { nombre: 'trabajo', version: '4.12.0', esperada: '4.15.0' }]), JSON.stringify(a));
    const b = v.versionesAtrasadas({ version: '4.14.0', instaladas: inst([['principal', '4.15.0'], ['trabajo', '4.15.0']]) });
    check('el daemon detrás de las cuentas', JSON.stringify(b) === JSON.stringify([{ nombre: 'daemon', version: '4.14.0', esperada: '4.15.0' }]));
    check('todas iguales: nada', v.versionesAtrasadas({ version: '4.15.0', instaladas: inst([['principal', '4.15.0']]) }).length === 0);
    const c = v.versionesAtrasadas({ version: '4.15.0-rama', instaladas: inst([['principal', '4.12.0'], ['trabajo', '4.13.0'], ['otra', null, 'ausente']]) });
    check('solo cuentan las canónicas e instaladas', JSON.stringify(c) === JSON.stringify([{ nombre: 'principal', version: '4.12.0', esperada: '4.13.0' }]), JSON.stringify(c));
  });

  await group('FEAT-263 · la lista de servicios y su caché', async () => {
    let t = 0;
    let leidasC = 0; let leidasV = 0;
    const vigia = v.crearVigia({ ahora: () => t });
    const servicios = v.crearServicios({
      vigia, ahora: () => t,
      cuarentena: () => { leidasC++; return [{ nombre: 'alya', cantidad: 3 }]; },
      versiones: () => { leidasV++; return [{ nombre: 'trabajo', version: '4.12.0', esperada: '4.15.0' }]; }
    });
    check('sin bots caídos: cuarentena y versión', JSON.stringify(servicios()) === JSON.stringify([
      { tipo: 'version', nombre: 'trabajo', version: '4.12.0', esperada: '4.15.0' },
      { tipo: 'cuarentena', nombre: 'alya', cantidad: 3 }
    ]));
    servicios(); servicios();
    check('la caché: tres pedidos, una lectura de cada parte', leidasC === 1 && leidasV === 1);
    t += v.CACHE_CUARENTENA_MS;
    servicios();
    check('a los 30 s se vuelve a leer la cuarentena, no las versiones', leidasC === 2 && leidasV === 1);
    t += v.CACHE_VERSIONES_MS;
    servicios();
    check('a los 60 s, las versiones', leidasV === 2);
    vigia.arranqueFallido('alya', 'Unauthorized');
    t += 2 * MIN;
    const l = servicios();
    check('un bot caído va primero, con desde entero', l[0].tipo === 'telegram' && l[0].nombre === 'alya' && Number.isInteger(l[0].desde));

    const rota = v.crearServicios({ vigia: { caidos: () => { throw new Error('x'); } }, cuarentena: () => { throw new Error('y'); }, versiones: () => [{ nombre: 'daemon', version: '1.0.0', esperada: '1.0.1' }] });
    check('una parte que lanza no tumba a las demás', JSON.stringify(rota()) === JSON.stringify([{ tipo: 'version', nombre: 'daemon', version: '1.0.0', esperada: '1.0.1' }]));
    // Auditoría F4: los topes de la salida real, contra el contrato.
    const largo = 'x'.repeat(300);
    const vg = v.crearVigia({ ahora: () => 0 });
    vg.arranqueFallido(largo, largo);
    const topes = v.crearServicios({ vigia: { caidos: () => vg.caidos(5 * MIN) }, cuarentena: () => [{ nombre: largo, cantidad: 2.7 }], versiones: () => [{ nombre: largo, version: largo, esperada: largo }] })();
    const esq = await importar('telegram-bridge/web/v2/esquema.js');
    const s = lect.saludV2({ arranque: 'arr', version: '4.15.0', servicios: () => topes });
    check('nombres, motivos y versiones largos se cortan y validan', topes.length === 3 && esq.validar(esq.cargarContrato(), 'salud', s).length === 0, esq.validar(esq.cargarContrato(), 'salud', s).join('; '));
    const muchos = v.crearServicios({ cuarentena: () => Array.from({ length: 30 }, (_, i) => ({ nombre: `a${i}`, cantidad: 1 })), versiones: () => [] });
    check('tope de 20 avisos', muchos().length === v.TOPE_AVISOS);
  });

  await group('FEAT-263 · saludV2 y el contrato', async () => {
    const lista = () => [
      { tipo: 'telegram', nombre: 'alya', motivo: 'Unauthorized', desde: 1765950000000 },
      { tipo: 'version', nombre: 'trabajo', version: '4.12.0', esperada: '4.15.0' },
      { tipo: 'cuarentena', nombre: 'alya', cantidad: 3 }
    ];
    const s = lect.saludV2({ arranque: 'arr', version: '4.15.0', servicios: lista });
    check('saludV2 con servicios valida contra el contrato', esq.validar(contrato, 'salud', s).length === 0, esq.validar(contrato, 'salud', s).join('; '));
    check('y los trae', s.servicios.length === 3);
    const vacia = lect.saludV2({ arranque: 'arr', version: '4.15.0', servicios: () => [] });
    check('lista vacía: válida', Array.isArray(vacia.servicios) && vacia.servicios.length === 0 && esq.validar(contrato, 'salud', vacia).length === 0);
    const rota = lect.saludV2({ arranque: 'arr', version: '4.15.0', servicios: () => { throw new Error('x'); } });
    check('servicios que lanza: lista vacía, la salud sigue', Array.isArray(rota.servicios) && rota.servicios.length === 0 && rota.pid > 0);
    const sin = lect.saludV2({ arranque: 'arr', version: '4.15.0' });
    check('sin servicios: no aparece (daemon viejo)', !('servicios' in sin) && esq.validar(contrato, 'salud', sin).length === 0);
    const mala = { ...s, servicios: [{ tipo: 'otro', nombre: 'x' }] };
    check('el contrato rechaza un tipo desconocido', esq.validar(contrato, 'salud', mala).length > 0);
    const extra = { ...s, servicios: [{ tipo: 'telegram', nombre: 'x', token: 'y' }] };
    check('el contrato rechaza un campo de más', esq.validar(contrato, 'salud', extra).length > 0);

    // GET /salud y el evento llevan la misma lista.
    const rutas = lect.rutasLecturaV2({ nucleo: {}, estadoDeCarriles: () => [], recorte: 100, arranque: 'arr', version: '4.15.0', servicios: lista });
    const get = rutas.find((r) => r.patron.test('/api/v2/salud'));
    const r = await get.fn({ p: [], url: new URL('http://x/api/v2/salud') });
    check('GET /salud trae servicios', r.ok === true && r.servicios.length === 3);

    // Auditoría F5: el evento que publica el productor también valida.
    const { crearAlmacenEventos } = await importar('telegram-bridge/web/v2/almacen-eventos.js');
    const almacen = crearAlmacenEventos({ arranque: 'arr' });
    const vistos = [];
    const p = lect.crearProductoresLectura({ almacen, nucleo: {}, arranque: 'arr', version: '4.15.0', servicios: lista, intervaloSaludMs: 10, pausaMs: 50, intervaloClaudeMs: 60_000 });
    const baja = almacen.suscribir(['salud'], (e) => vistos.push(e));
    await new Promise((res) => setTimeout(res, 40));
    const ev = vistos.find((e) => e.tipo === 'salud');
    check('el evento salud trae servicios y valida', !!ev && ev.datos.servicios.length === 3 && esq.validar(contrato, 'evento:salud', ev.datos).length === 0, ev ? esq.validar(contrato, 'evento:salud', ev.datos).join('; ') : 'sin evento');
    baja(); p.cerrar();
  });

  process.exit(report() ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
