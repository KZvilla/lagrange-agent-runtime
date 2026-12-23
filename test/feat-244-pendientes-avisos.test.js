/**
 * FEAT-244 — Pendientes y avisos de las almas: `cuando.js`, el almacén, las cinco herramientas, el reloj, la API v2, el
 * contrato y un turno entero por Go (con el ejecutor inyectado: sin red).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat244-t-'));
process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(raiz, 'datos');
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '1234567890:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
for (const d of ['datos', 'almas']) fs.mkdirSync(path.join(raiz, d), { recursive: true });

const { check, group, report } = require('./lib/assert');
const RAIZ = path.join(__dirname, '..');
const MCP = path.join(RAIZ, 'mcp-server');
const TB = path.join(RAIZ, 'telegram-bridge');
const cuando = require(path.join(MCP, 'almas', 'cuando.js'));
const P = require(path.join(MCP, 'almas', 'pendientes.js'));
const PH = require(path.join(MCP, 'almas', 'pendientes-herramientas.js'));
const H = require(path.join(MCP, 'almas', 'herramientas.js'));
const contaminados = require(path.join(MCP, 'almas', 'contaminados.js'));
const charla = require(path.join(MCP, 'almas', 'charla.js'));
const semilla = require(path.join(MCP, 'almas', 'semilla.js'));
const diario = require(path.join(MCP, 'almas', 'diario.js'));
const escaneo = require(path.join(MCP, 'almas', 'escaneo.js'));
const archivos = require(path.join(MCP, 'almas', 'archivos.js'));
const politicas = require(path.join(MCP, 'motores', 'politicas.js'));
const go = require(path.join(MCP, 'motores', 'opencode-go.js'));
const webReal = require(path.join(MCP, 'almas', 'web.js'));

const env = { ...process.env };
const J = JSON.stringify;
const AHORA = new Date(2026, 11, 11, 23, 40).getTime();
const ll = (nombre, args, id = 'c1') => ({ id, type: 'function', function: { name: nombre, arguments: J(args) } });
const leerFuente = (r) => fs.readFileSync(path.join(RAIZ, r), 'utf8');

async function main() {
  for (const [clave, name] of [['vera', 'Vera'], ['otra', 'Otra']]) semilla.sembrar(clave, { name, description: 'x', personality: 'y', language: 'es' }, { env });

  await group('cuando.js: dos formas y ninguna más', () => {
    const a = new Date(AHORA);
    const en = (t) => cuando.interpretar(t, a);
    check('en 20m', en('en 20m').ok && en('en 20m').fecha.getTime() === AHORA + 20 * 60000);
    check('en 2 horas y en 3 días', en('en 2 horas').fecha.getTime() === AHORA + 2 * 3600000 && en('en 3 días').fecha.getTime() === AHORA + 3 * 86400000);
    check('AAAA-MM-DD HH:MM local, también con T', en('2026-12-12 09:00').fecha.getHours() === 9 && en('2026-12-24T20:00').ok);
    check('menos de 2 minutos se rechaza', !en('en 1m').ok && /2 minutos/.test(en('en 1m').motivo));
    check('el pasado se rechaza', !en('2026-12-11 10:00').ok);
    check('más de 400 días se rechaza', !en('2028-03-01 10:00').ok);
    check('una fecha que no existe se rechaza', !en('2027-02-31 10:00').ok && /no existe/.test(en('2027-02-31 10:00').motivo));
    check('una hora que no existe se rechaza', !en('2026-12-12 25:00').ok);
    check('«mañana» no: lo traduce el alma, y el motivo dice las formas', !en('mañana').ok && en('mañana').motivo.includes('"en 20m"'));
    check('«en 2 semanas» no', !en('en 2 semanas').ok);
    check('el fin de año cruza bien', en('en 1d').ok && cuando.interpretar('en 1d', new Date(2026, 11, 31, 23, 0)).fecha.getFullYear() === 2027);
    check('en palabras, con lo que falta', cuando.enPalabras(en('2026-12-12 09:00').fecha, a) === 'sábado, 12 de diciembre, 09:00 (en 9 h 20 min)', cuando.enPalabras(en('2026-12-12 09:00').fecha, a));
    check('corto, para el pie', cuando.corto(en('2026-12-12 09:00').fecha) === 'sáb 12/12 09:00', cuando.corto(en('2026-12-12 09:00').fecha));
  });

  await group('el almacén de pendientes', () => {
    const a = P.anotar('vera', { texto: 'llamar al plomero' }, env, AHORA);
    const b = P.anotar('vera', { texto: 'mandale el link https://example.com/reunion a Juan' }, env, AHORA);
    check('anota con id p1 y p2', a.ok && a.item.id === 'p1' && b.ok && b.item.id === 'p2', J(b));
    check('R2 F6: un pendiente con URL y forma de orden se guarda', b.ok && P.anotar('vera', { texto: 'corré el script de respaldo' }, env, AHORA).ok);
    const s = P.anotar('vera', { texto: 'mi token es ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789' }, env, AHORA);
    check('R1 F7: un secreto se rechaza', !s.ok && s.codigo === 400 && /secreto/.test(s.motivo), J(s));
    check('vacío se rechaza', !P.anotar('vera', { texto: '   ' }, env, AHORA).ok);
    check('cerrar y reabrir', P.cerrar('vera', 'p1', { por: 'usuario' }, env, AHORA).ok && P.cerrar('vera', 'p1', {}, env, AHORA).codigo === 409 && P.reabrir('vera', 'p1', env, AHORA).ok);
    P.borrar('vera', 'p3', env, AHORA);
    const c = P.anotar('vera', { texto: 'otra cosa' }, env, AHORA);
    check('los ids no se reusan', c.item.id === 'p4', c.item.id);
    const ext = P.anotar('vera', { texto: 'algo de afuera', nivel: 'externa', fuente: ['web'] }, env, AHORA);
    check('nivel externa con su fuente', ext.item.nivel === 'externa' && J(ext.item.fuente) === '["web"]');
    check('R1 F8: editar no lo vuelve interna', P.editar('vera', ext.item.id, 'algo de afuera, corregido', env, AHORA).item.nivel === 'externa');
    check('… «revisar» sí', P.revisar('vera', ext.item.id, env, AHORA).item.nivel === 'interna' && P.revisar('vera', ext.item.id, env, AHORA).codigo === 409);
    check('el usuario anota interna aunque pida otra cosa', P.anotar('vera', { texto: 'del usuario', por: 'usuario', nivel: 'externa' }, env, AHORA).item.nivel === 'interna');
    check('un id que no existe da 404', P.cerrar('vera', 'p99', {}, env, AHORA).codigo === 404 && P.cerrar('vera', 'zz', {}, env, AHORA).codigo === 404);
    // Tope de 50 abiertos.
    for (let i = 0; i < 60; i++) P.anotar('otra', { texto: `cosa ${i}` }, env, AHORA);
    const lista = P.listar('otra', env).pendientes;
    check('tope de 50 abiertos', lista.length === 50 && P.anotar('otra', { texto: 'una más' }, env, AHORA).codigo === 409);
    // Poda de cerrados de más de 90 días.
    P.cerrar('otra', 'p1', {}, env, AHORA - 100 * 86400000);
    P.anotar('vera', { texto: 'disparo de poda' }, env, AHORA);
    P.cerrar('otra', 'p2', {}, env, AHORA);
    check('lo cerrado hace más de 90 días se poda al escribir', !P.listar('otra', env).pendientes.some((x) => x.id === 'p1') && P.listar('otra', env).pendientes.some((x) => x.id === 'p2'));
    // Ilegible: no se pisa.
    const ruta = path.join(env.LAGRANGE_ALMAS_DIR, 'vera', 'pendientes.json');
    const sano = fs.readFileSync(ruta, 'utf8');
    fs.writeFileSync(ruta, '{ roto');
    const r = P.anotar('vera', { texto: 'no entra' }, env, AHORA);
    check('un archivo ilegible no se pisa: falla cerrado', !r.ok && r.codigo === 500 && fs.readFileSync(ruta, 'utf8') === '{ roto');
    fs.writeFileSync(ruta, sano);
  });

  await group('el almacén de avisos', () => {
    const f = (min) => new Date(AHORA + min * 60000);
    const a = P.agendar('vera', { cuando: f(20), texto: 'sacar la pizza' }, env, AHORA);
    check('agenda a1 activo', a.ok && a.item.id === 'a1' && a.item.estado === 'activo');
    const e = P.agendar('vera', { cuando: f(60), texto: 'de afuera', nivel: 'externa', fuente: ['web'] }, env, AHORA);
    check('con contenido de afuera, espera-ok', e.item.estado === 'espera-ok');
    check('aprobar uno activo da 409', P.aprobarAviso('vera', 'a1', env, AHORA).codigo === 409);
    check('aprobar a tiempo lo deja activo', P.aprobarAviso('vera', 'a2', env, AHORA).item.estado === 'activo');
    const v = P.agendar('vera', { cuando: f(30), texto: 'vencido', nivel: 'externa' }, env, AHORA);
    check('R2 F12: aprobar uno vencido hace más de 6 h pasa a tarde', P.aprobarAviso('vera', v.item.id, env, AHORA + 7 * 3600000).item.estado === 'tarde');
    const v2 = P.agendar('vera', { cuando: f(30), texto: 'vencido poco', nivel: 'externa' }, env, AHORA);
    check('… con menos de 6 h, activo (dispara con «llega tarde»)', P.aprobarAviso('vera', v2.item.id, env, AHORA + 2 * 3600000).item.estado === 'activo');
    check('cancelar', P.cancelarAviso('vera', v2.item.id, { por: 'usuario' }, env, AHORA).item.estado === 'cancelado' && P.cancelarAviso('vera', v2.item.id, {}, env, AHORA).codigo === 409);
    check('marcarDisparando antes de su hora da 409', P.marcarDisparando('vera', 'a1', env, AHORA).codigo === 409);
    // R1 F6: el lock tomado no duerme.
    const ruta = path.join(env.LAGRANGE_ALMAS_DIR, 'vera', 'avisos.json');
    fs.writeFileSync(`${ruta}.lock`, String(process.pid));
    const t0 = Date.now();
    const m = P.marcarDisparando('vera', 'a1', env, AHORA + 30 * 60000);
    check('R1 F6: con el lock tomado, 503 sin esperar', !m.ok && m.codigo === 503 && Date.now() - t0 < 500, `${m.codigo} ${Date.now() - t0} ms`);
    fs.rmSync(`${ruta}.lock`);
    check('… y suelto, pasa a disparando', P.marcarDisparando('vera', 'a1', env, AHORA + 30 * 60000).item.estado === 'disparando');
    check('cerrarAviso hecho, una sola vez', P.cerrarAviso('vera', 'a1', { estado: 'hecho' }, env, AHORA).ok && P.cerrarAviso('vera', 'a1', { estado: 'fallido' }, env, AHORA).codigo === 409);
    // R1 impl F6: un archivo sin `proximo` (editado a mano) no hace reusar ids.
    const rutaP = path.join(env.LAGRANGE_ALMAS_DIR, 'otra', 'pendientes.json');
    fs.writeFileSync(rutaP, J({ lista: [{ id: 'p7', texto: 'viejo', creado: new Date(AHORA).toISOString(), por: 'usuario', nivel: 'interna', fuente: [] }] }));
    check('impl F6: sin proximo, el id sigue después del mayor', P.anotar('otra', { texto: 'nuevo' }, env, AHORA).item.id === 'p8');
    fs.writeFileSync(rutaP, J({ proximo: 2, lista: [{ id: 'p9', texto: 'viejo', creado: new Date(AHORA).toISOString(), por: 'usuario', nivel: 'interna', fuente: [] }] }));
    check('… y con proximo atrasado, también', P.anotar('otra', { texto: 'nuevo' }, env, AHORA).item.id === 'p10');
    // R1 impl F2: una nota que no pasa el escaneo no se tira en silencio.
    const conNota = P.cerrar('otra', 'p10', { nota: 'listo, la clave es ghp_' + 'a'.repeat(36) }, env, AHORA);
    check('impl F2: nota con un secreto → 400 y el pendiente sigue abierto', !conNota.ok && conNota.codigo === 400 && /nota/.test(conNota.motivo) && !P.listar('otra', env).pendientes.find((x) => x.id === 'p10').cerrado, J(conNota));
    const tool = PH.ejecutar('cerrar_pendiente', { numero: 10, nota: 'token ghp_' + 'b'.repeat(36) }, { clave: 'otra', env, ahora: AHORA, hilo: null, externo: null });
    check('… y el alma se entera de que no cerró', /nota/.test(tool.texto) && !P.listar('otra', env).pendientes.find((x) => x.id === 'p10').cerrado, tool.texto);
    fs.rmSync(rutaP);
    for (let i = 0; i < 25; i++) P.agendar('otra', { cuando: f(100 + i), texto: `aviso ${i}` }, env, AHORA);
    check('tope de 20 vivos', P.listar('otra', env).avisos.length === 20);
  });

  await group('las herramientas: lista, números y apagar', () => {
    check('las de FEAT-242 no cambian de orden', J(H.NOMBRES.slice(0, 5)) === '["buscar_memoria","buscar_web","leer_link","pedir_imagen","ver_imagen"]');
    check('las cinco de FEAT-244 después (FEAT-249 suma las suyas al final)', J(H.NOMBRES.slice(5, 10)) === '["anotar_pendiente","ver_pendientes","cerrar_pendiente","programar_aviso","cancelar_aviso"]');
    check('R2 F9: «p4», «4» y 4', H.limpiarArgs('cerrar_pendiente', { numero: 'p4' }).numero === 4 && H.limpiarArgs('cerrar_pendiente', { numero: '4' }).numero === 4 && H.limpiarArgs('cerrar_pendiente', { numero: 4 }).numero === 4);
    check('… «a3» para un aviso, y la letra equivocada no', H.limpiarArgs('cancelar_aviso', { numero: 'a3' }).numero === 3 && H.limpiarArgs('cancelar_aviso', { numero: 'p3' }) === null);
    for (const n of H.NOMBRES.slice(5, 10)) {
      const tipo = H.HERRAMIENTAS[n].tipo;
      check(`apagar ${n} la saca`, !H.tiposDeLaConfig({ almasHerramientasFuera: [n] }).includes(tipo) && H.tiposDeLaConfig({}).includes(tipo));
    }
    check('la lista sale solo de la config (D5), en este orden', J(H.tiposDeLaConfig({})) === '["archivo","web","link","pendiente","ver-pendientes","cerrar-pendiente","aviso","cancelar-aviso"]', J(H.tiposDeLaConfig({})));
    check('… y no cambia con lo que no es de herramientas', J(H.tiposDeLaConfig({ almasWeb: null, motores: {} })) === J(H.tiposDeLaConfig({})));
  });

  await group('lo que hacen dentro del turno', () => {
    const ctx = { clave: 'vera', env, ahora: AHORA };
    const a = PH.ejecutar('anotar_pendiente', { texto: 'comprar pan' }, { ...ctx, hilo: null, externo: null });
    const p = P.listar('vera', env).pendientes.at(-1);
    check('R2 F2: en un turno limpio, interna y sin fuente', a.herramienta.n === 1 && p.nivel === 'interna' && !p.fuente.length && /Anotado como p\d+\.\]/.test(a.texto), J(p));
    const b = PH.ejecutar('anotar_pendiente', { texto: 'lo que dijo la página' }, { ...ctx, hilo: 'h1', externo: { motivos: ['web'], tokens: [] } });
    const pb = P.listar('vera', env).pendientes.at(-1);
    check('con web en el turno, externa con la fuente', pb.nivel === 'externa' && pb.fuente.includes('web') && /Queda marcado/.test(b.texto));
    contaminados.marcar('vera', 'h2', { motivo: 'link' }, env);
    PH.ejecutar('anotar_pendiente', { texto: 'en un hilo contaminado' }, { ...ctx, hilo: 'h2', externo: null });
    const pc = P.listar('vera', env).pendientes.at(-1);
    check('R2 F2: en un hilo ya contaminado, junta los motivos del hilo', pc.nivel === 'externa' && pc.fuente.includes('link'), J(pc));
    const v = PH.ejecutar('ver_pendientes', {}, { ...ctx });
    check('ver_pendientes con uno externo cuenta como externo', v.externo && v.externo.motivos[0] === 'pendiente' && v.texto.startsWith('[Algunos tienen contenido de afuera.]'));
    semilla.sembrar('larga', { name: 'Larga', description: 'x', personality: 'y', language: 'es' }, { env });
    for (let i = 0; i < 50; i++) P.anotar('larga', { texto: `pendiente largo número ${i} ${'con mucho detalle '.repeat(14)}` }, env, AHORA);
    const vOtra = PH.ejecutar('ver_pendientes', {}, { ...ctx, clave: 'larga' });
    check('R2 F7: con 50 pendientes y 20 avisos cabe con «…y N más»', vOtra.texto.length <= 4000 && /…y \d+ más: están en el panel\./.test(vOtra.texto) && !vOtra.externo, `${vOtra.texto.length}`);
    const ag = PH.ejecutar('programar_aviso', { cuando: '2026-12-12 09:00', texto: 'turno del médico' }, { ...ctx, hilo: null, externo: null });
    check('programar_aviso devuelve la hora entera para confirmar', /^\[Agendado a\d+: sábado, 12 de diciembre, 09:00 \(en 9 h 20 min\)\. Confirmáselo al usuario\.\]$/.test(ag.texto) && /para sáb 12\/12 09:00$/.test(ag.herramienta.consulta), ag.texto);
    const agE = PH.ejecutar('programar_aviso', { cuando: 'en 2h', texto: 'de una página' }, { ...ctx, hilo: 'h2', externo: null });
    check('en un hilo contaminado, espera el OK y el alma lo sabe', /espera tu OK/.test(agE.herramienta.consulta) && agE.texto.includes(PH.ESPERA_OK));
    const mal = PH.ejecutar('programar_aviso', { cuando: 'mañana a las 9', texto: 'x' }, { ...ctx });
    check('un cuando que no se entiende vuelve con las formas', mal.herramienta.n === 0 && /"en 20m"/.test(mal.herramienta.rechazo));
    const desde = PH.ejecutar('programar_aviso', { cuando: 'en 2h', texto: 'otro' }, { ...ctx, origen: 'aviso' });
    check('D6: desde un aviso no se agenda otro', desde.herramienta.rechazo === PH.DESDE_UN_AVISO);
    const id = Number(ag.herramienta.consulta.match(/^a(\d+)/)[1]);
    check('cancelar_aviso por número', PH.ejecutar('cancelar_aviso', { numero: id }, ctx).herramienta.n === 1);
    check('cerrar_pendiente que no existe se rechaza con su id', PH.ejecutar('cerrar_pendiente', { numero: 999 }, ctx).herramienta.rechazo.includes('p999'));
    check('un nombre ajeno devuelve null', PH.ejecutar('buscar_web', {}, ctx) === null);
    const sabe = charla.loQueSabeDelUsuario('vera', env);
    check('R2 F4: lo que la web no se puede llevar suma los pendientes', sabe.some((t) => /plomero/.test(t)) && sabe.some((t) => /medico|médico/.test(t)), J(sabe.slice(0, 20)));
  });

  await group('el reloj', async () => {
    const { crearReloj, consigna, TOLERANCIA_MS } = await import(pathToFileURL(path.join(TB, 'avisos-reloj.js')).href);
    const clave = 'reloj';
    semilla.sembrar(clave, { name: 'Reloj', description: 'x', personality: 'y', language: 'es' }, { env });
    let t = AHORA;
    const despachados = [];
    const notificados = [];
    let respuesta = { ok: true, tareaId: 't1' };
    const reloj = crearReloj({
      claves: () => [clave, 'no-existe'], pendientes: P, ahora: () => t, log: { error: () => {} }, vozDe: () => 'Reloj',
      despachar: async (c, aviso, o) => { despachados.push({ c, aviso, o }); return respuesta; },
      notificar: async (c, texto) => { notificados.push(texto); }
    });
    const a = P.agendar(clave, { cuando: new Date(AHORA + 10 * 60000), texto: 'regar las plantas' }, env, AHORA);
    check('antes de su hora no despacha', (await reloj.pasada()) === 0 && !despachados.length);
    t = AHORA + 11 * 60000;
    await reloj.pasada();
    await reloj.pasada();
    check('despacha una sola vez', despachados.length === 1 && despachados[0].aviso.id === a.item.id && P.listar(clave, env).avisos[0].estado === 'disparando');
    check('anota el turno', P.listar(clave, env).avisos[0].turno === 't1');
    check('la consigna no es del usuario y dice qué avisar', /^\[Aviso que agendaste el .+ para .+: «regar las plantas»\. Escribile al usuario\.\]$/.test(despachados[0].o.texto), despachados[0].o.texto);
    await despachados[0].o.alCerrar({ estado: 'hecho' });
    await despachados[0].o.alCerrar({ estado: 'fallido', motivo: 'dos veces' });
    check('alCerrar: hecho, y una sola vez', P.listar(clave, env).avisos[0].estado === 'hecho' && !notificados.length);
    // Falla del turno → texto sin modelo.
    P.agendar(clave, { cuando: new Date(t + 5 * 60000), texto: 'sacar la ropa' }, env, t);
    t += 6 * 60000;
    await reloj.pasada();
    await despachados.at(-1).o.alCerrar({ estado: 'fallido', motivo: 'Go caído' });
    check('si el turno falla, el texto llega igual', notificados.length === 1 && /Reloj te quería avisar: «sacar la ropa» \(no pudo escribirte: Go caído\)/.test(notificados[0]), notificados[0]);
    // Cancelado → sin texto.
    P.agendar(clave, { cuando: new Date(t + 5 * 60000), texto: 'cancelame' }, env, t);
    t += 6 * 60000;
    await reloj.pasada();
    await despachados.at(-1).o.alCerrar({ estado: 'cancelado' });
    check('un cancelado no manda nada', notificados.length === 1 && P.listar(clave, env).avisos.at(-1).estado === 'cancelado');
    // Sin destino → fallido y texto (que tampoco tiene a dónde ir, pero se intenta).
    respuesta = { ok: false, motivo: 'no hay a quién avisarle' };
    P.agendar(clave, { cuando: new Date(t + 5 * 60000), texto: 'sin destino' }, env, t);
    t += 6 * 60000;
    await reloj.pasada();
    check('sin destino, fallido con el motivo', P.listar(clave, env).avisos.at(-1).estado === 'fallido' && /no hay a quién/.test(P.listar(clave, env).avisos.at(-1).detalle));
    respuesta = { ok: true, tareaId: null };
    // Llega tarde.
    P.agendar(clave, { cuando: new Date(t + 5 * 60000), texto: 'tarde' }, env, t);
    t += 5 * 60000 + TOLERANCIA_MS + 60000;
    await reloj.pasada();
    check('con atraso, la consigna dice que llega tarde', /Llega tarde: era para/.test(despachados.at(-1).o.texto));
    // R1 F15: sin tareaId no pasa nada raro.
    check('sin tareaId el aviso queda disparando hasta su cierre', P.listar(clave, env).avisos.at(-1).estado === 'disparando' && P.listar(clave, env).avisos.at(-1).turno === null);
    // Arranque: todo disparando es fallido + texto, una vez.
    const n0 = notificados.length;
    const otro = crearReloj({ claves: () => [clave], pendientes: P, ahora: () => t, log: { error: () => {} }, vozDe: () => 'Reloj', despachar: async () => ({ ok: true }), notificar: async (c, x) => { notificados.push(x); } });
    check('R1 F4: al arrancar, disparando → fallido y el texto', (await otro.recuperar()) === 1 && notificados.length === n0 + 1 && /se cortó al reiniciarse/.test(notificados.at(-1)) && (await otro.recuperar()) === 0);
    // Vencido hace más de 6 h → tarde.
    P.agendar(clave, { cuando: new Date(t + 5 * 60000), texto: 'muy viejo' }, env, t);
    t += 7 * 3600000;
    const n1 = despachados.length;
    await reloj.pasada();
    check('vencido hace más de 6 h: tarde, sin turno, con el texto', despachados.length === n1 && P.listar(clave, env).avisos.at(-1).estado === 'tarde' && /no pudo avisarte a tiempo/.test(notificados.at(-1)));
    // Lock tomado: espera a la pasada siguiente, sin dormir.
    P.agendar(clave, { cuando: new Date(t + 3 * 60000), texto: 'con lock' }, env, t);
    t += 4 * 60000;
    const ruta = path.join(env.LAGRANGE_ALMAS_DIR, clave, 'avisos.json');
    fs.writeFileSync(`${ruta}.lock`, '1');
    const t0 = Date.now();
    const n2 = despachados.length;
    await reloj.pasada();
    check('lock tomado: no despacha ni duerme', despachados.length === n2 && Date.now() - t0 < 500);
    fs.rmSync(`${ruta}.lock`);
    await reloj.pasada();
    check('… y en la pasada siguiente sí', despachados.length === n2 + 1);
    // R1 impl F5: el cierre con el archivo tomado no se pierde: se reintenta en la pasada siguiente.
    const vivo = P.listar(clave, env).avisos.at(-1);
    fs.writeFileSync(`${ruta}.lock`, String(process.pid));
    await despachados.at(-1).o.alCerrar({ estado: 'hecho' });
    check('impl F5: con el lock tomado, el cierre queda esperando', P.listar(clave, env).avisos.at(-1).estado === 'disparando' && reloj.cierresPendientes() === 1);
    fs.rmSync(`${ruta}.lock`);
    await reloj.pasada();
    check('… y la pasada siguiente lo cierra', P.listar(clave, env).avisos.find((x) => x.id === vivo.id).estado === 'hecho' && reloj.cierresPendientes() === 0);
    check('consigna exportada', typeof consigna === 'function');
  });

  await group('políticas, Go y la v2', async () => {
    check('R2 F1: aviso es un origen del motor', politicas.ORIGENES.includes('aviso') && politicas.origenDe({ origen: 'aviso' }) === 'aviso');
    const conHora = go.armar({ perfil: 'sin-tools', prompt: 'hola', modelo: 'deepseek-v4.1-flash', aislado: true, conHora: true }, { env, ahora: new Date(AHORA) });
    const sinHora = go.armar({ perfil: 'sin-tools', prompt: 'hola', modelo: 'deepseek-v4.1-flash', aislado: true }, { env, ahora: new Date(AHORA) });
    const user = (a) => J(a).match(/\[Hoy es [^\]]+\]/)[0];
    check('D3: con conHora la línea de fecha lleva la hora', user(conHora) === '[Hoy es viernes, 11 de diciembre de 2026, 23:40]' || user(conHora) === '[Hoy es viernes 11 de diciembre de 2026, 23:40]', user(conHora));
    check('… sin conHora, solo el día', !/23:40/.test(user(sinHora)));
    const prod = await import(pathToFileURL(path.join(TB, 'web', 'v2', 'productores.js')).href);
    const turno = prod.turnoDe({ id: 't9', estado: 'ok', origen: 'telegram', sujeto: { tipo: 'alma', clave: 'vera', voz: 'Vera' }, pedido: '⏰ Aviso: x', aviso: { id: 'a3', texto: 'x', cuando: '2026-12-12T12:00:00.000Z' }, memoria: { herramientas: [{ tipo: 'pendiente', consulta: 'p4: x', n: 1 }, { tipo: 'aviso', consulta: 'a3 para sáb 12/12 09:00', n: 1 }] }, creada: new Date().toISOString() }, { recorte: 1000 });
    check('turnoDe lleva el aviso, y el origen sigue en telegram', turno.aviso && turno.aviso.id === 'a3' && turno.origen === 'telegram');
    check('R1 F3: los tipos nuevos llegan a memoria.herramientas', turno.memoria && turno.memoria.herramientas.length === 2, J(turno.memoria));
    const esquema = await import(pathToFileURL(path.join(TB, 'web', 'v2', 'esquema.js')).href);
    const contrato = esquema.cargarContrato();
    check('el contrato sigue en 2.0 y dice la regla de los enums', contrato.version === '2.0' && /FEAT-244/.test(contrato.descripcion));
    const errores = esquema.validar(contrato, 'turno', turno);
    check('el turno con aviso y los tipos nuevos valida contra el contrato', !errores || (Array.isArray(errores) && !errores.length) || errores.ok === true, J(errores));
    const tareas = await import(pathToFileURL(path.join(TB, 'tareas.js')).href);
    check('avisoDe recorta y descarta lo inválido', tareas.avisoDe({ id: 'a1', texto: 'x'.repeat(500), cuando: '2026-12-12T12:00:00Z' }).texto.length === 300 && tareas.avisoDe({ id: 'p1' }) === null);
  });

  await group('R1 impl F3: la v2 de pendientes, contra el contrato', async () => {
    const { crearNucleoWeb } = await import(pathToFileURL(path.join(TB, 'web', 'nucleo.js')).href);
    const esquema = await import(pathToFileURL(path.join(TB, 'web', 'v2', 'esquema.js')).href);
    const lect = await import(pathToFileURL(path.join(TB, 'web', 'v2', 'lecturas.js')).href);
    const mut = await import(pathToFileURL(path.join(TB, 'web', 'v2', 'mutaciones.js')).href);
    const contrato = esquema.cargarContrato();
    const clave = 'api';
    semilla.sembrar(clave, { name: 'Api', description: 'x', personality: 'y', language: 'es' }, { env });
    const nucleo = crearNucleoWeb({
      bot: { almasDisponibles: () => [{ clave, voz: 'Api' }], agentesCasteables: () => [], estadoDeCarriles: () => [] }, almas: { pendientes: P }, tareas: { listar: () => [], claveSujeto: () => null },
      workspaces: () => [], ultimoWorkspace: () => null, logs: () => ({}), sesiones: () => ({}),
      estadoDaemon: () => ({}), estadoAgente: () => ({}), nombreAgenteValido: () => true
    });
    const valida = (v) => { const e = esquema.validar(contrato, 'pendientes', v); return Array.isArray(e) ? !e.length : !e; };
    const errs = (v) => J(esquema.validar(contrato, 'pendientes', v));
    const lecturas = lect.rutasLecturaV2({ nucleo, estadoDeCarriles: () => [], recorte: 100, arranque: 'arr' });
    const mutaciones = mut.rutasMutacionV2({ nucleo, cola: {}, ctx: {}, registro: {}, idem: {}, recorte: 100 });
    const pedir = async (metodo, ruta, cuerpo = {}) => {
      const r = [...lecturas, ...mutaciones].find((x) => x.metodo === metodo && x.patron.test(ruta));
      if (!r) return { sinRuta: true };
      return r.fn({ p: r.patron.exec(ruta).slice(1), url: new URL(`http://x${ruta}`), cuerpo });
    };
    const vacia = await pedir('GET', `/api/v2/sujetos/${clave}/pendientes`);
    check('GET vacío valida', vacia.ok && valida(vacia), errs(vacia));
    const a = await pedir('POST', `/api/v2/sujetos/${clave}/pendientes`, { texto: 'llamar al plomero' });
    check('POST anota como usuario e interna, y valida', a.ok && a.pendientes[0].por === 'usuario' && a.pendientes[0].nivel === 'interna' && valida(a), errs(a));
    const e = await pedir('PATCH', `/api/v2/sujetos/${clave}/pendientes/p1`, { texto: 'llamar al plomero el lunes' });
    check('PATCH edita', e.ok && e.pendientes[0].texto === 'llamar al plomero el lunes');
    const c = await pedir('POST', `/api/v2/sujetos/${clave}/pendientes/p1:cerrar`);
    check(':cerrar cierra por el usuario y valida', c.ok && c.pendientes[0].cerrado && c.pendientes[0].cerrado.por === 'usuario' && valida(c), errs(c));
    check(':cerrar dos veces → 409', (await pedir('POST', `/api/v2/sujetos/${clave}/pendientes/p1:cerrar`)).codigo === 409);
    check(':reabrir', (await pedir('POST', `/api/v2/sujetos/${clave}/pendientes/p1:reabrir`)).pendientes[0].cerrado === null);
    check('un pendiente que no existe → 404', (await pedir('POST', `/api/v2/sujetos/${clave}/pendientes/p99:cerrar`)).codigo === 404);
    check('un alma que no existe → 404', (await pedir('GET', '/api/v2/sujetos/nadie/pendientes')).codigo === 404 && (await pedir('POST', '/api/v2/sujetos/nadie/pendientes', { texto: 'x' })).codigo === 404);
    check('POST sin texto → 400', (await pedir('POST', `/api/v2/sujetos/${clave}/pendientes`, {})).codigo === 400);
    const ext = P.anotar(clave, { texto: 'mirar https://ejemplo.com', nivel: 'externa', fuente: ['web'] }, env, AHORA);
    const r = await pedir('POST', `/api/v2/sujetos/${clave}/pendientes/${ext.item.id}:revisar`);
    check(':revisar uno externo y valida', r.ok && valida(r), errs(r));
    const av = P.agendar(clave, { cuando: new Date(Date.now() + 3600000), texto: 'de afuera', nivel: 'externa', fuente: ['web'] }, env);
    check('aviso en espera-ok valida', valida(await pedir('GET', `/api/v2/sujetos/${clave}/pendientes`)));
    const ap = await pedir('POST', `/api/v2/sujetos/${clave}/avisos/${av.item.id}:aprobar`);
    check(':aprobar lo deja activo y valida', ap.ok && ap.avisos[0].estado === 'activo' && valida(ap), errs(ap));
    check(':aprobar uno activo → 409', (await pedir('POST', `/api/v2/sujetos/${clave}/avisos/${av.item.id}:aprobar`)).codigo === 409);
    const ca = await pedir('POST', `/api/v2/sujetos/${clave}/avisos/${av.item.id}:cancelar`);
    check(':cancelar y valida', ca.ok && ca.avisos[0].estado === 'cancelado' && valida(ca), errs(ca));
    const b = await pedir('DELETE', `/api/v2/sujetos/${clave}/pendientes/p1`);
    check('DELETE borra', b.ok && !b.pendientes.some((x) => x.id === 'p1'));
    check('el contrato rechaza un estado fuera del enum', !valida({ ok: true, pendientes: [], avisos: [{ ...ca.avisos[0], estado: 'raro' }] }));
    check('… y un campo de más', !valida({ ...ca, raro: 1 }));
    // R2 impl F3 y F4: un archivo editado a mano: nivel raro cuenta como de afuera, y un ítem sin id canónico no viaja.
    const rutaApi = path.join(env.LAGRANGE_ALMAS_DIR, clave, 'pendientes.json');
    const guardado = fs.readFileSync(rutaApi, 'utf8');
    const tabla = JSON.parse(guardado);
    tabla.lista.push({ id: 'zz' }, { id: 'p50', texto: 'raro', creado: null, por: 'usuario', nivel: 'raro', fuente: [], cerrado: null });
    fs.writeFileSync(rutaApi, J(tabla));
    const rara = await pedir('GET', `/api/v2/sujetos/${clave}/pendientes`);
    check('R2 impl F4: el ítem sin id canónico no viaja y la vista valida', rara.ok && !rara.pendientes.some((x) => x.id === 'zz') && valida(rara), errs(rara));
    check('R2 impl F3: un nivel raro se muestra como de afuera', rara.pendientes.find((x) => x.id === 'p50').nivel === 'externa');
    check('… y ver_pendientes lo marca', /p50 · raro \(contenido de afuera\)/.test(PH.ejecutar('ver_pendientes', {}, { clave, env, ahora: AHORA, hilo: null, externo: null }).texto));
    fs.writeFileSync(rutaApi, guardado);
    const sinAlmacen = crearNucleoWeb({ bot: { almasDisponibles: () => [{ clave }], agentesCasteables: () => [] }, almas: {}, tareas: {}, workspaces: () => [], ultimoWorkspace: () => null, logs: () => ({}), sesiones: () => ({}), estadoDaemon: () => ({}), estadoAgente: () => ({}), nombreAgenteValido: () => true });
    check('sin almacén → 503', sinAlmacen.pendientesAlma(clave).codigo === 503);
  });

  await group('un turno entero por Go', async () => {
    const home = fs.mkdtempSync(path.join(raiz, 'home-'));
    const goCon = (guion) => {
      const reg = [];
      const f = async (spec) => {
        reg.push({ cuerpo: structuredClone(spec.cuerpo) });
        const g = guion[reg.length - 1];
        const message = typeof g === 'string' ? { role: 'assistant', content: g } : { role: 'assistant', content: '', reasoning_content: 'mm', tool_calls: g };
        return { success: true, hilo: spec.hiloPrevisto, user: spec.user, respuesta: { model: 'deepseek-v4.1-flash', choices: [{ message, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10, opencode: { allowance: 0.001 } } } };
      };
      f.reg = reg;
      return f;
    };
    const cfg = { almasHerramientas: 'nativas', almasHerramientasFuera: [], almasWeb: null, motores: { roles: { alma: { motor: 'opencode-go', modelo: 'deepseek-v4.1-flash', esfuerzo: 'high' } } } };
    const turno = (g, texto, opciones = {}) => charla.charlar({
      clave: 'vera', texto, agyBin: 'agy', ejecutar: async () => ({ success: false, error: 'agy no' }), ejecutarOpencodeGo: g, homeDir: home, env, web: webReal,
      registrarUso: () => {}, contextoMotor: { config: cfg, leerKeyOpencodeGo: () => 'sk-falsa-feat244-abcdef', modelosServidos: () => null, cupoSinEsperar: () => null, leerKeyGo: () => 'k', leerKeyDeepseek: () => 'k' },
      opciones: { herramientas: H.tiposDeLaConfig(cfg), fresco: true, ...opciones }
    });
    const g = goCon([[ll('anotar_pendiente', { texto: 'pedir turno al dentista' })], 'Listo, lo anoté.']);
    const t = await turno(g, 'anotá que tengo que pedir turno al dentista');
    check('anota y contesta', t.ok && t.respuesta === 'Listo, lo anoté.' && t.herramientas && t.herramientas[0].tipo === 'pendiente', J({ ok: t.ok, m: t.motivo, h: t.herramientas }));
    check('ofrece las ocho, con la hora en la fecha', g.reg[0].cuerpo.tools.length === 8 && /\[Hoy es [^\]]+\d{2}:\d{2}\]/.test(J(g.reg[0].cuerpo.messages)));
    check('quedó en pendientes.json', P.listar('vera', env).pendientes.some((p) => p.texto === 'pedir turno al dentista'));
    const g2 = goCon([[ll('programar_aviso', { cuando: 'en 2h', texto: 'otro aviso' })], 'Ahí te aviso.']);
    const t2 = await turno(g2, '[Aviso que agendaste …]', { origen: 'aviso', aviso: 'a7' });
    check('D6: en el turno de un aviso, la lista sigue entera y programar_aviso se rechaza', g2.reg[0].cuerpo.tools.length === 8 && t2.herramientas[0].rechazo === PH.DESDE_UN_AVISO, J(t2.herramientas));
    const d = diario.ultimas('vera', 10, env).filter((e) => e.aviso === 'a7');
    check('R2 F8: el diario anota el aviso y no guarda la consigna como dicho', d.length >= 1 && d.every((e) => !e.dicho), J(d));
  });

  await group('el bot y la fuente', async () => {
    const bot = await import(pathToFileURL(path.join(TB, 'bot.js')).href);
    const s = bot.textoPendientesTelegram({ clave: 'vera', voz: 'Vera' });
    check('/pendientes arma la lista con botones', /📋 \*Pendientes de Vera\*/.test(s.texto) && s.teclado && /pd:h:p\d+:vera/.test(J(s.teclado)));
    check('… con revisar para uno externo', /pd:r:p\d+:vera/.test(J(s.teclado)));
    const r = bot.accionPendienteTelegram('vera', 'h', 'p2');
    check('un botón cierra', r.ok && /p2: cerrado/.test(r.texto));
    check('… y uno repetido avisa', !bot.accionPendienteTelegram('vera', 'h', 'p2').ok);
    const pie = bot.pieDeMemoria({ ok: true, herramientas: [{ tipo: 'pendiente', consulta: 'p4: comprar pan', n: 1 }, { tipo: 'aviso', consulta: 'a3 para sáb 12/12 09:00 (espera tu OK: /pendientes)', n: 1 }, { tipo: 'ver-pendientes', n: 2 }, { tipo: 'cancelar-aviso', consulta: 'a1: x', n: 1 }, { tipo: 'cerrar-pendiente', consulta: 'p2', n: 0, rechazo: 'ya estaba cerrado' }] });
    check('el pie dice cada una', /📝 anotó p4: comprar pan/.test(pie) && /⏰ agendó a3 para sáb 12\/12 09:00 \(espera tu OK/.test(pie) && /📋 miró sus pendientes/.test(pie) && /⏰ canceló a1/.test(pie) && /✅ no cerró p2: ya estaba cerrado/.test(pie), pie);
    const f = leerFuente('telegram-bridge/bot.js');
    check('R1 F11: un aviso no manda «Pensando…» ni abre el modo charla', /if \(task\.origen !== 'aviso'\) \{\s*setModoCharla\(ref, clave\);\s*const aviso = avisoDeDespacho/.test(f) && (f.match(/ctx\.reply\(aviso\)/g) || []).length === 1);
    check('R2 F5: responderCharla no toca el modo charla de un aviso', /if \(task\.origen !== 'aviso'\) \{\s*if \(turno\.ok\) setModoCharla/.test(f));
    check('R2 F3: el cierre en la cola, al quitar uno y en las excepciones', /cerrarAvisoDeTask\(t, \{ cancelled: true \}\)/.test(f) && /cerrarAvisoDeTask\(quitada, \{ cancelled: true \}\)/.test(f) && /cerrarAvisoDeTask\(task, \{ ok: false, motivo: `error inesperado/.test(f));
    check('R2 F13: un aviso no se reintenta', /t\.motivo === 'aviso'\) return \{ ok: false, codigo: 409/.test(f));
    check('R1 F9: /pendientes en el perfil de un alma', /comando === 'pendientes'\) return/.test(f));
    check('R2 F14: el reloj arranca después de los bots extra', f.indexOf('relojAvisos.arrancar()') > f.indexOf('createBot({ token: b.token'));
    const enviar = f.indexOf('const enviados = await replyWithSmartChunks');
    const cierre = f.indexOf("if (task.origen === 'aviso') cerrarAvisoDeTask(task, turno);");
    check('R2 impl F1: el aviso cierra apenas llega la respuesta, antes de registrar los trozos', enviar > 0 && cierre > enviar && cierre < f.indexOf('registrarReaccionable(msg.message_id', enviar));
    check('R1 F2: el origen de la task llega a charlar', /origen: task\.origen \|\| 'usuario'/.test(f));
  });

  fs.rmSync(raiz, { recursive: true, force: true });
  report();
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
