/**
 * FEAT-245 — Avisos que se repiten y avisos a mano: la regla en `cuando.js`, `cerrarVez` y la edición en el almacén, el
 * reloj, la herramienta con `repite` y su ajuste, la v2 contra el contrato, `/pendientes` y el hilo de lo que anota el
 * alma en un hilo nuevo (D7).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat245-t-'));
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
const charla = require(path.join(MCP, 'almas', 'charla.js'));
const semilla = require(path.join(MCP, 'almas', 'semilla.js'));
const webReal = require(path.join(MCP, 'almas', 'web.js'));
const ajustesGeneral = require(path.join(MCP, 'lib', 'ajustes-general.js'));

const env = { ...process.env };
const J = JSON.stringify;
const F = (y, m, d, h, mi) => new Date(y, m - 1, d, h, mi);
/** Viernes 11/12/2026 23:40, como en FEAT-244. */
const AHORA = F(2026, 12, 11, 23, 40).getTime();
const ll = (nombre, args, id = 'c1') => ({ id, type: 'function', function: { name: nombre, arguments: J(args) } });
const leerFuente = (r) => fs.readFileSync(path.join(RAIZ, r), 'utf8');
const local = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const sembrar = (clave) => semilla.sembrar(clave, { name: clave[0].toUpperCase() + clave.slice(1), description: 'x', personality: 'y', language: 'es' }, { env });
const avisoDe = (clave, id) => P.listar(clave, env).avisos.find((a) => a.id === id);

async function main() {
  for (const c of ['vera', 'serie', 'reloj', 'api', 'tope']) sembrar(c);

  await group('cuando.js: la regla y la siguiente vez', () => {
    const dia = { cada: 'dia', hora: '09:00' };
    check('dia: mañana a la misma hora', local(cuando.siguiente(dia, F(2026, 12, 11, 9, 0))) === '2026-12-12 09:00');
    check('dia: hoy si todavía no pasó', local(cuando.siguiente(dia, F(2026, 12, 11, 8, 59))) === '2026-12-11 09:00');
    check('dia: cruza el fin de año', local(cuando.siguiente(dia, F(2026, 12, 31, 14, 0))) === '2027-01-01 09:00');
    const lunes = { cada: 'semana', dias: [1], hora: '09:00' };
    check('semana: el lunes que viene', local(cuando.siguiente(lunes, F(2026, 12, 11, 23, 40))) === '2026-12-14 09:00');
    check('semana: estrictamente después (el mismo lunes a las 9 → el otro)', local(cuando.siguiente(lunes, F(2026, 12, 14, 9, 0))) === '2026-12-21 09:00');
    const mv = { cada: 'semana', dias: [3, 5], hora: '18:30' };
    check('semana: varios días, el más cercano', local(cuando.siguiente(mv, F(2026, 12, 16, 18, 29))) === '2026-12-16 18:30' && local(cuando.siguiente(mv, F(2026, 12, 16, 18, 30))) === '2026-12-18 18:30');
    const m31 = { cada: 'mes', dia: 31, hora: '09:00' };
    check('mes: el 31 en abril cae el 30', local(cuando.siguiente(m31, F(2027, 4, 1, 0, 0))) === '2027-04-30 09:00');
    check('mes: … y en mayo vuelve al 31 (el día no se corre)', local(cuando.siguiente(m31, F(2027, 4, 30, 9, 0))) === '2027-05-31 09:00');
    const m29 = { cada: 'mes', dia: 29, hora: '09:00' };
    check('mes: el 29 en febrero no bisiesto cae el 28', local(cuando.siguiente(m29, F(2027, 2, 1, 0, 0))) === '2027-02-28 09:00');
    check('mes: … y en bisiesto, el 29', local(cuando.siguiente(m29, F(2028, 2, 1, 0, 0))) === '2028-02-29 09:00');
    check('mes: cruza el fin de año', local(cuando.siguiente({ cada: 'mes', dia: 1, hora: '10:00' }, F(2026, 12, 11, 23, 40))) === '2027-01-01 10:00');
    check('R2 F4: una regla inválida da null', cuando.siguiente({ cada: 'semana', dias: [], hora: '09:00' }, new Date(AHORA)) === null
      && cuando.siguiente({ cada: 'raro', hora: '09:00' }, new Date(AHORA)) === null && cuando.siguiente({ cada: 'dia', hora: '25:00' }, new Date(AHORA)) === null
      && cuando.siguiente({ cada: 'mes', dia: 0, hora: '09:00' }, new Date(AHORA)) === null);
    check('primeraVez: la fecha misma si la cumple', local(cuando.primeraVez(lunes, F(2026, 12, 14, 9, 0))) === '2026-12-14 09:00');
    check('primeraVez: si no, el primer día de la lista que viene', local(cuando.primeraVez(lunes, F(2026, 12, 12, 9, 0))) === '2026-12-14 09:00');
    // R1 F10 — Un salto de horario, en otro proceso con la zona fijada (Nueva York adelanta el 14/3/2027 a las 2:00).
    const salto = execFileSync(process.execPath, ['-e', `
      const c = require(${J(path.join(MCP, 'almas', 'cuando.js'))});
      const r = { cada: 'dia', hora: '02:30' };
      const a = c.siguiente(r, new Date(2027, 2, 13, 3, 0));
      const b = c.siguiente(r, a);
      process.stdout.write([a.getDate(), a.getHours(), a.getMinutes(), b.getDate(), b.getHours(), b.getMinutes()].join(','));
    `], { env: { ...process.env, TZ: 'America/New_York' } }).toString();
    check('R1 F10: una hora que no existe cae una después y la vez siguiente vuelve a la suya', salto === '14,3,30,15,2,30', salto);
  });

  await group('cuando.js: repite en texto, en la API y en palabras', () => {
    const lun = F(2026, 12, 14, 9, 0);
    const r = (t, f = lun) => cuando.repeticion(t, f);
    check('diario', J(r('diario').repite) === J({ cada: 'dia', hora: '09:00' }) && r('todos los días').ok && r('Todos los dias').ok);
    check('lun-vie y días de semana', J(r('lun-vie').repite.dias) === '[1,2,3,4,5]' && J(r('días de semana').repite.dias) === '[1,2,3,4,5]');
    check('lun,mie,vie, con o sin tilde', J(r('lun,mie,vie').repite.dias) === '[1,3,5]' && J(r('lun, mié, vie').repite.dias) === '[1,3,5]');
    check('R2 F1: «todos los lunes» y «los martes y jueves»', J(r('todos los lunes').repite.dias) === '[1]' && J(r('los martes y jueves').repite.dias) === '[2,4]' && J(r('lunes, miércoles y viernes').repite.dias) === '[1,3,5]' && J(r('sábados').repite.dias) === '[6]');
    check('semanal: el día de cuando', J(r('semanal', F(2026, 12, 16, 10, 0)).repite) === J({ cada: 'semana', dias: [3], hora: '10:00' }));
    check('mensual: el día del mes de cuando', J(r('mensual', F(2027, 1, 15, 8, 5)).repite) === J({ cada: 'mes', dia: 15, hora: '08:05' }));
    check('lo demás se rechaza con un motivo que dice las formas', !r('cada 2 horas').ok && r('cada 2 horas').motivo.includes('"lun-vie"') && !r('toString').ok && !r('').ok);
    const api = (o, f = lun) => cuando.repeticionDeApi(o, f);
    check('API: null es de una vez', api(null).ok && api(null).repite === null);
    check('API: semana sin dias toma el de cuando; mes sin dia, el del mes', J(api({ cada: 'semana' }).repite.dias) === '[1]' && api({ cada: 'mes' }).repite.dia === 14);
    check('API: con hora → 400 (la hora sale de cuando)', !api({ cada: 'dia', hora: '10:00' }).ok && /la hora sale de cuando/.test(api({ cada: 'dia', hora: '10:00' }).motivo));
    check('API: dias fuera de rango, vacíos o con cada que no va → rechazo', !api({ cada: 'semana', dias: [7] }).ok && !api({ cada: 'semana', dias: [] }).ok && !api({ cada: 'dia', dias: [1] }).ok && !api({ cada: 'mes', dia: 32 }).ok && !api({ cada: 'año' }).ok && !api('diario').ok);
    check('describir', cuando.describir({ cada: 'semana', dias: [1], hora: '09:00' }) === 'todos los lunes, 09:00'
      && cuando.describir({ cada: 'semana', dias: [1, 2, 3, 4, 5], hora: '07:00' }, { conHora: false }) === 'de lunes a viernes'
      && cuando.describir({ cada: 'semana', dias: [0, 6], hora: '10:00' }, { conHora: false }) === 'los sábados y domingos'
      && cuando.describir({ cada: 'mes', dia: 1, hora: '10:00' }) === 'todos los meses el 1, 10:00'
      && cuando.describir({ cada: 'dia', hora: '08:00' }, { conHora: false }) === 'todos los días');
  });

  await group('el almacén: agendar, cerrar cada vez, aprobar y editar', () => {
    const c = 'serie';
    const lunes = cuando.repeticion('todos los lunes', F(2026, 12, 12, 9, 0)).repite;
    const a = P.agendar(c, { cuando: F(2026, 12, 12, 9, 0), texto: 'sacar la basura', repite: lunes }, env, AHORA);
    check('la primera vez es el lunes (el sábado no está en la regla)', a.ok && local(a.item.cuando) === '2026-12-14 09:00' && a.item.veces === 0 && a.item.ultima === null && a.item.por === 'alma' && a.item.modo === 'alma', J(a));
    P.marcarDisparando(c, a.item.id, env, F(2026, 12, 14, 9, 0).getTime());
    const h = P.cerrarVez(c, a.item.id, { estado: 'hecho' }, env, F(2026, 12, 14, 9, 1).getTime());
    const x = avisoDe(c, a.item.id);
    check('cerrarVez hecho → activo el lunes que viene, con veces y ultima', h.ok && x.estado === 'activo' && local(x.cuando) === '2026-12-21 09:00' && x.veces === 1 && x.ultima.estado === 'hecho' && local(x.ultima.cuando) === '2026-12-14 09:00', J(x));
    P.marcarDisparando(c, a.item.id, env, F(2026, 12, 21, 9, 0).getTime());
    P.cerrarVez(c, a.item.id, { estado: 'fallido', detalle: 'Go caído' }, env, F(2026, 12, 21, 14, 0).getTime());
    check('R1 F4: un cierre tardío (14:00) no corre la hora', local(avisoDe(c, a.item.id).cuando) === '2026-12-28 09:00' && avisoDe(c, a.item.id).ultima.detalle === 'Go caído');
    P.marcarDisparando(c, a.item.id, env, F(2026, 12, 28, 9, 0).getTime());
    P.cerrarVez(c, a.item.id, { estado: 'cancelado' }, env, F(2026, 12, 28, 9, 1).getTime());
    check('R1 F9: cancelar el turno corta esa vez y la serie sigue', avisoDe(c, a.item.id).estado === 'activo' && avisoDe(c, a.item.id).ultima.estado === 'cancelado' && avisoDe(c, a.item.id).veces === 3);
    const una = P.agendar(c, { cuando: new Date(AHORA + 3600000), texto: 'una vez' }, env, AHORA);
    P.marcarDisparando(c, una.item.id, env, AHORA + 3600000);
    P.cerrarVez(c, una.item.id, { estado: 'hecho' }, env, AHORA + 3600001);
    check('sin repite, cerrarVez termina como siempre', avisoDe(c, una.item.id).estado === 'hecho' && !avisoDe(c, una.item.id).ultima);
    check('cancelar corta la serie entera', P.cancelarAviso(c, a.item.id, { por: 'usuario' }, env, AHORA).ok && avisoDe(c, a.item.id).estado === 'cancelado');
    // R2 F4 — Un archivo editado a mano con una regla inválida.
    const rota = P.agendar(c, { cuando: new Date(AHORA + 3600000), texto: 'rota', repite: { cada: 'dia', hora: '00:40' } }, env, AHORA);
    const ruta = path.join(env.LAGRANGE_ALMAS_DIR, c, 'avisos.json');
    const t = JSON.parse(fs.readFileSync(ruta, 'utf8'));
    t.lista.find((y) => y.id === rota.item.id).repite = { cada: 'semana', dias: [], hora: '09:00' };
    fs.writeFileSync(ruta, J(t));
    P.marcarDisparando(c, rota.item.id, env, AHORA + 3600000);
    P.cerrarVez(c, rota.item.id, { estado: 'hecho' }, env, AHORA + 3600001);
    check('R2 F4: con dias: [] termina fallido, nunca un cuando vacío', avisoDe(c, rota.item.id).estado === 'fallido' && /no es válida/.test(avisoDe(c, rota.item.id).detalle) && Boolean(avisoDe(c, rota.item.id).cuando));
    // Del usuario.
    const u = P.agendar(c, { cuando: new Date(AHORA + 3600000), texto: 'regar', por: 'usuario', modo: 'texto', nivel: 'externa', fuente: ['web'] }, env, AHORA);
    check('uno del usuario nace interna y activo, con modo texto', u.ok && u.item.por === 'usuario' && u.item.modo === 'texto' && u.item.nivel === 'interna' && u.item.estado === 'activo' && !u.item.fuente.length);
    check('uno del alma es siempre modo alma', P.agendar(c, { cuando: new Date(AHORA + 3600000), texto: 'x', modo: 'texto' }, env, AHORA).item.modo === 'alma');
    check('un modo raro del usuario → 400', P.agendar(c, { cuando: new Date(AHORA + 3600000), texto: 'x', por: 'usuario', modo: 'grito' }, env, AHORA).codigo === 400);
    check('los de antes se leen como del alma', P.porDe({}) === 'alma' && P.modoDe({}) === 'alma');
  });

  await group('aprobar y editar', () => {
    const c = 'serie';
    const diario = { cada: 'dia', hora: '00:40' };
    const e1 = P.agendar(c, { cuando: new Date(AHORA + 3600000), texto: 'de afuera, diario', repite: diario, nivel: 'externa', fuente: ['web'] }, env, AHORA);
    check('con contenido de afuera, espera-ok', e1.item.estado === 'espera-ok');
    const venc1 = Date.parse(e1.item.cuando) + 60000;
    P.aprobarAviso(c, e1.item.id, env, venc1);
    check('R1 F3: aprobado con 1 minuto de atraso, activo y con su hora (dispara tarde)', avisoDe(c, e1.item.id).estado === 'activo' && avisoDe(c, e1.item.id).cuando === e1.item.cuando);
    const e2 = P.agendar(c, { cuando: new Date(AHORA + 3600000), texto: 'otro de afuera', repite: diario, nivel: 'externa', fuente: ['web'] }, env, AHORA);
    const venc7 = Date.parse(e2.item.cuando) + 7 * 3600000;
    P.aprobarAviso(c, e2.item.id, env, venc7);
    const x2 = avisoDe(c, e2.item.id);
    check('R1 F3: con 7 horas, reagendado para la próxima vez futura, no tarde', x2.estado === 'activo' && Date.parse(x2.cuando) > venc7 && local(x2.cuando).endsWith('00:40'), J(x2));
    // Editar.
    const e3 = P.agendar(c, { cuando: new Date(AHORA + 3600000), texto: 'a editar', nivel: 'externa', fuente: ['web'] }, env, AHORA);
    const ed = P.editarAviso(c, e3.item.id, { texto: 'editado', cuando: F(2026, 12, 13, 10, 15), repite: { cada: 'semana' } }, env, AHORA);
    const x3 = avisoDe(c, e3.item.id);
    check('editar no aprueba: sigue espera-ok', ed.ok && x3.estado === 'espera-ok' && x3.texto === 'editado', J(ed));
    check('editar: la regla toma la hora y el día de cuando', J(x3.repite) === J({ cada: 'semana', dias: [0], hora: '10:15' }) && local(x3.cuando) === '2026-12-13 10:15');
    P.editarAviso(c, e3.item.id, { cuando: F(2026, 12, 20, 11, 0) }, env, AHORA);
    check('R1 F4: cambiar solo cuando recalcula la hora de la regla', avisoDe(c, e3.item.id).repite.hora === '11:00');
    P.editarAviso(c, e3.item.id, { repite: null, modo: 'texto' }, env, AHORA);
    check('repite: null lo saca; modo cambia', avisoDe(c, e3.item.id).repite === null && avisoDe(c, e3.item.id).modo === 'texto');
    check('repite con hora → 400', P.editarAviso(c, e3.item.id, { repite: { cada: 'dia', hora: '10:00' } }, env, AHORA).codigo === 400);
    const e4 = P.agendar(c, { cuando: new Date(AHORA + 3600000), texto: 'escribiendo' }, env, AHORA);
    P.marcarDisparando(c, e4.item.id, env, AHORA + 3600000);
    const ocupado = P.editarAviso(c, e4.item.id, { texto: 'y' }, env, AHORA + 3600001);
    check('disparando: editar y cancelar dan 409 «está escribiendo ahora»', ocupado.codigo === 409 && /escribiendo ahora/.test(ocupado.motivo) && /escribiendo ahora/.test(P.cancelarAviso(c, e4.item.id, {}, env, AHORA).motivo));
    P.cerrarVez(c, e4.item.id, { estado: 'hecho' }, env, AHORA + 3600002);
    check('terminado: editar da 409', P.editarAviso(c, e4.item.id, { texto: 'y' }, env, AHORA).codigo === 409);
  });

  await group('R1 F6: la poda y el tope', () => {
    const c = 'tope';
    const ruta = path.join(env.LAGRANGE_ALMAS_DIR, c, 'avisos.json');
    const hace = (dias) => new Date(AHORA - dias * 86400000).toISOString();
    fs.writeFileSync(ruta, J({ version: 1, proximo: 3, lista: [
      { id: 'a1', texto: 'vivo', cuando: new Date(AHORA + 3600000).toISOString(), creado: hace(200), estado: 'activo', repite: { cada: 'dia', hora: '00:40' }, veces: 100, ultima: { en: hace(100), cuando: hace(100), estado: 'hecho', detalle: null }, terminado: null },
      { id: 'a2', texto: 'viejo', cuando: hace(101), creado: hace(110), estado: 'hecho', repite: null, terminado: hace(100) }
    ] }));
    P.agendar(c, { cuando: new Date(AHORA + 3600000), texto: 'dispara la poda' }, env, AHORA);
    const ids = P.listar(c, env).avisos.map((a) => a.id);
    check('uno que se repite y sigue vivo no se poda; uno terminado hace 100 días sí', ids.includes('a1') && !ids.includes('a2'), J(ids));
    for (let i = 0; i < 18; i += 1) P.agendar(c, { cuando: new Date(AHORA + 3600000), texto: `serie ${i}`, repite: { cada: 'dia', hora: '00:40' } }, env, AHORA);
    const vivos = P.listar(c, env).avisos.filter((a) => a.estado === 'activo').length;
    const r = P.agendar(c, { cuando: new Date(AHORA + 3600000), texto: 'el 21', repite: { cada: 'dia', hora: '00:40' } }, env, AHORA);
    check('con 20 vivos (que se repiten cuentan uno), el 21 da 409', vivos === 20 && r.codigo === 409, `${vivos} ${J(r)}`);
  });

  await group('la herramienta: repite, el ajuste y la lista', () => {
    const c = 'vera';
    const ctx = { clave: c, env, ahora: AHORA, hilo: 'h1', externo: null };
    const r = PH.ejecutar('programar_aviso', { cuando: '2026-12-14 09:00', texto: 'sacar la basura', repite: 'todos los lunes' }, ctx);
    check('agenda con la regla y lo dice', r.herramienta.tipo === 'aviso' && /Agendado a\d+: lunes, 14 de diciembre, 09:00 \(en 2 días\), y después todos los lunes a las 09:00\. Confirmáselo/.test(r.texto), r.texto);
    check('el pie lleva la regla', /^a\d+ para lun 14\/12 09:00 · 🔁 todos los lunes$/.test(r.herramienta.consulta), r.herramienta.consulta);
    const mal = PH.ejecutar('programar_aviso', { cuando: '2026-12-14 09:00', texto: 'x', repite: 'cada 2 horas' }, ctx);
    check('un repite que no se entiende se rechaza con las formas', /No lo hice: no entiendo repite/.test(mal.texto));
    const apag = PH.ejecutar('programar_aviso', { cuando: '2026-12-14 09:00', texto: 'x', repite: 'diario' }, { ...ctx, repetidos: false });
    check('con el ajuste apagado, un repite se rechaza (no se agenda de una vez)', apag.herramienta.rechazo === PH.REPETIDOS_APAGADOS && /los avisos que se repiten están apagados/.test(apag.texto));
    check('… y sin repite agenda igual', PH.ejecutar('programar_aviso', { cuando: 'en 2h', texto: 'una vez' }, { ...ctx, repetidos: false }).herramienta.n === 1);
    const lista = PH.ejecutar('ver_pendientes', {}, ctx).texto;
    check('ver_pendientes muestra la regla', /a\d+ · lun 14\/12 09:00 · 🔁 todos los lunes · sacar la basura/.test(lista), lista);
    check('R1 F1: limpiar conserva repite', J(H.limpiarArgs('programar_aviso', { cuando: 'en 2h', texto: 'x', repite: ' diario ' })) === J({ cuando: 'en 2h', texto: 'x', repite: 'diario' }));
    const tipos = H.tiposDeLaConfig({});
    const con = H.definicionesDe(tipos);
    const sin = H.definicionesDe(tipos, { repetidos: false });
    const prog = (d) => d.find((x) => x.function.name === 'programar_aviso').function;
    check('la definición lleva repite; apagado, no (ni la frase)', prog(con).parameters.properties.repite && !prog(sin).parameters.properties.repite && /Si te pide que se repita/.test(prog(con).description) && !/repita/.test(prog(sin).description));
    check('la lista no cambia de largo ni de orden', J(con.map((d) => d.function.name)) === J(sin.map((d) => d.function.name)));
    check('el ajuste se lee de la config', H.repetidosDeLaConfig({}) && H.repetidosDeLaConfig(null) && !H.repetidosDeLaConfig({ almasAvisosRepetidos: false }));
  });

  await group('el reloj', async () => {
    const { crearReloj, consigna } = await import(pathToFileURL(path.join(TB, 'avisos-reloj.js')).href);
    const c = 'reloj';
    let t = AHORA;
    const despachados = [];
    const notificados = [];
    let notificar = async (k, texto) => { notificados.push(texto); return true; };
    const nuevo = (extra = {}) => crearReloj({
      claves: () => [c], pendientes: P, ahora: () => t, log: { error: () => {} }, vozDe: () => 'Reloj', corteEnvioMs: 50,
      despachar: async (k, aviso, o) => { despachados.push({ aviso, o }); return { ok: true, tareaId: null }; },
      notificar: (k, texto) => notificar(k, texto), ...extra
    });
    const reloj = nuevo();
    const diario = { cada: 'dia', hora: '00:40' };
    const a = P.agendar(c, { cuando: new Date(AHORA + 3600000), texto: 'tomar la pastilla', repite: diario }, env, AHORA);
    t = Date.parse(a.item.cuando) + 1000;
    await reloj.pasada();
    check('dispara una vez', despachados.length === 1 && avisoDe(c, a.item.id).estado === 'disparando');
    check('la consigna dice la regla', /^\[Aviso que se repite \(todos los días, 00:40\), agendado el .+: «tomar la pastilla»\. Escribile al usuario\.\]$/.test(despachados[0].o.texto), despachados[0].o.texto);
    await despachados[0].o.alCerrar({ estado: 'hecho' });
    const x = avisoDe(c, a.item.id);
    check('al cerrar, activo para mañana a la misma hora', x.estado === 'activo' && Date.parse(x.cuando) === Date.parse(a.item.cuando) + 86400000 && x.veces === 1);
    // Tres días perdidos.
    t = Date.parse(x.cuando) + 3 * 86400000 + 1000;
    const n0 = notificados.length;
    await reloj.pasada();
    const y = avisoDe(c, a.item.id);
    check('tres días perdidos: un solo texto y la próxima vez futura', notificados.length === n0 + 1 && /no pudo avisarte a tiempo/.test(notificados.at(-1)) && y.estado === 'activo' && Date.parse(y.cuando) > t && y.ultima.estado === 'tarde' && despachados.length === 1, J(y));
    // Un turno que el reinicio cortó.
    t = Date.parse(y.cuando) + 1000;
    await reloj.pasada();
    const otro = nuevo();
    check('recuperar: esa vez fallida, el texto y reagendado', (await otro.recuperar()) === 1 && /se cortó al reiniciarse/.test(notificados.at(-1)) && avisoDe(c, a.item.id).estado === 'activo' && avisoDe(c, a.item.id).ultima.estado === 'fallido');
    // /cancel del turno de una vez: con un reloj nuevo (el anterior todavía lo tiene en vuelo), y el turno en curso de verdad.
    t = Date.parse(avisoDe(c, a.item.id).cuando) + 1000;
    const tercero = nuevo();
    const d1 = despachados.length;
    await tercero.pasada();
    check('impl R2 F1: esa vez se despacha y queda escribiendo', despachados.length === d1 + 1 && avisoDe(c, a.item.id).estado === 'disparando');
    const n1 = notificados.length;
    await despachados.at(-1).o.alCerrar({ estado: 'cancelado' });
    check('R1 F9: cortar el turno corta esa vez, sin texto, y la serie sigue', notificados.length === n1 && avisoDe(c, a.item.id).estado === 'activo' && avisoDe(c, a.item.id).ultima.estado === 'cancelado');
    P.cancelarAviso(c, a.item.id, { por: 'usuario' }, env, t);
    // Modo texto.
    const d0 = despachados.length;
    const m = P.agendar(c, { cuando: new Date(t + 3600000), texto: 'regar las plantas', por: 'usuario', modo: 'texto', repite: { cada: 'dia', hora: local(new Date(t + 3600000)).slice(11) } }, env, t);
    t = Date.parse(m.item.cuando) + 1000;
    await reloj.pasada();
    check('modo texto: manda el texto tal cual, sin turno, y queda para mañana', despachados.length === d0 && notificados.at(-1) === '⏰ regar las plantas' && avisoDe(c, m.item.id).estado === 'activo' && avisoDe(c, m.item.id).ultima.estado === 'hecho');
    notificar = async () => null;
    t = Date.parse(avisoDe(c, m.item.id).cuando) + 1000;
    await reloj.pasada();
    check('modo texto sin destino: esa vez fallida y la serie sigue', avisoDe(c, m.item.id).ultima.estado === 'fallido' && /no hay a quién/.test(avisoDe(c, m.item.id).ultima.detalle) && avisoDe(c, m.item.id).estado === 'activo');
    notificar = async () => { throw new Error('Telegram caído'); };
    t = Date.parse(avisoDe(c, m.item.id).cuando) + 1000;
    await reloj.pasada();
    check('R1 F7: un notificar que lanza cuenta como no mandado', avisoDe(c, m.item.id).ultima.estado === 'fallido' && avisoDe(c, m.item.id).veces === 3);
    notificar = () => new Promise(() => {});
    t = Date.parse(avisoDe(c, m.item.id).cuando) + 1000;
    const antes = Date.now();
    // El corte usa un timer con unref (en el daemon el loop siempre está vivo): acá algo tiene que sostenerlo.
    const vivo = setInterval(() => {}, 1000);
    try { await reloj.pasada(); } finally { clearInterval(vivo); }
    check('R2 F9: un notificar que no resuelve no bloquea la pasada', Date.now() - antes < 5000 && avisoDe(c, m.item.id).ultima.estado === 'fallido' && avisoDe(c, m.item.id).veces === 4);
    // Un cierre que falla: no se manda dos veces y se reintenta.
    notificar = async (k, texto) => { notificados.push(texto); return true; };
    let falla = 1;
    const Pfalla = { ...P, cerrarVez: (...args) => (falla-- > 0 ? { ok: false, codigo: 500, motivo: 'no pude leer los avisos' } : P.cerrarVez(...args)) };
    const conFalla = nuevo({ pendientes: Pfalla });
    t = Date.parse(avisoDe(c, m.item.id).cuando) + 1000;
    const n2 = notificados.length;
    await conFalla.pasada();
    check('R1 F7: con el cierre en 500, queda disparando y esperando el reintento', notificados.length === n2 + 1 && avisoDe(c, m.item.id).estado === 'disparando' && conFalla.cierresPendientes() === 1);
    await conFalla.pasada();
    check('R2 F9: la pasada siguiente lo cierra, sin mandarlo de nuevo', notificados.length === n2 + 1 && avisoDe(c, m.item.id).estado === 'activo' && conFalla.cierresPendientes() === 0);
    // La consigna de uno del usuario.
    const del = { id: 'a9', texto: 'llamar a mamá', por: 'usuario', creado: new Date(AHORA).toISOString(), cuando: new Date(AHORA + 3600000).toISOString(), repite: null };
    check('R1 F5: la consigna de uno del usuario dice que lo pidió él', /^\[Aviso que te pidió el usuario para .+: «llamar a mamá»\. Escribile al usuario\.\]$/.test(consigna(del, AHORA + 3600000)));
    check('… y si se repite, también', /^\[Aviso que se repite \(todos los lunes, 09:00\), que te pidió el usuario: «llamar a mamá»/.test(consigna({ ...del, repite: { cada: 'semana', dias: [1], hora: '09:00' } }, AHORA + 3600000)));
    check('R2 F11: aprobado con 1 minuto de atraso, la consigna no dice «llega tarde»', !/Llega tarde/.test(consigna(del, Date.parse(del.cuando) + 60000)));
  });

  await group('el ajuste: config, Ajustes y la v2', async () => {
    const a = ajustesGeneral.aplicarGeneral({}, { almas_avisos_repetidos: false });
    check('se guarda false; true o null lo sacan del archivo', a.almas_avisos_repetidos === false && !('almas_avisos_repetidos' in ajustesGeneral.aplicarGeneral(a, { almas_avisos_repetidos: true })) && !('almas_avisos_repetidos' in ajustesGeneral.aplicarGeneral(a, { almas_avisos_repetidos: null })));
    let tiro = null;
    try { ajustesGeneral.aplicarGeneral({}, { almas_avisos_repetidos: 'no' }); } catch (e) { tiro = e; }
    check('un valor que no es booleano → error de ajuste', tiro && tiro.campo === 'general.almas_avisos_repetidos' || (tiro && /booleano/.test(tiro.message)));
    const l = ajustesGeneral.leerGeneral({ almas_avisos_repetidos: false });
    check('leerGeneral lo devuelve', l.general.almas_avisos_repetidos === false && ajustesGeneral.leerGeneral({}).general.almas_avisos_repetidos === null);
    const v2 = await import(pathToFileURL(path.join(TB, 'web', 'v2', 'ajustes.js')).href);
    check('la v2 lo acepta al guardar', v2.validarPedidoV2({ general: { versionSeccion: 'v', almas_avisos_repetidos: false } }) === null);
    const vista = v2.ajustesV2({ general: { almas_avisos_repetidos: false } });
    check('… y lo muestra', vista.general && vista.general.almas_avisos_repetidos === false && v2.ajustesV2({ general: {} }).general.almas_avisos_repetidos === null, J(vista.general));
    // R2 F2 — loadConfig con solo la clave nueva.
    const casa = path.join(raiz, 'casa');
    const proyecto = path.join(raiz, 'proyecto');
    fs.mkdirSync(path.join(casa, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(proyecto, '.claude'), { recursive: true });
    const previo = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    process.env.HOME = casa; process.env.USERPROFILE = casa;
    try {
      delete require.cache[require.resolve(path.join(MCP, 'lib', 'config.js'))];
      const { loadConfig } = require(path.join(MCP, 'lib', 'config.js'));
      check('config: prendido por defecto', loadConfig(proyecto).almasAvisosRepetidos === true);
      fs.writeFileSync(path.join(casa, '.claude', 'antigravity.json'), J({ almas_avisos_repetidos: false }));
      check('R2 F2: la global con solo esta clave se lee', loadConfig(proyecto).almasAvisosRepetidos === false);
      fs.writeFileSync(path.join(proyecto, '.claude', 'antigravity.json'), J({ almas_avisos_repetidos: true }));
      const c2 = loadConfig(proyecto);
      check('la del proyecto se ignora y avisa', c2.almasAvisosRepetidos === false && c2.avisos.some((x) => x.includes('almas_avisos_repetidos solo se lee de la configuración global')));
      fs.writeFileSync(path.join(casa, '.claude', 'antigravity.json'), J({ almas_avisos_repetidos: 'no' }));
      fs.rmSync(path.join(proyecto, '.claude', 'antigravity.json'));
      const c3 = loadConfig(proyecto);
      check('un valor inválido se ignora (rige prendido) y avisa', c3.almasAvisosRepetidos === true && c3.avisos.some((x) => /almas_avisos_repetidos = "no" se ignora/.test(x)));
    } finally {
      for (const [k, v] of Object.entries(previo)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });

  await group('la v2: crear y editar avisos, contra el contrato', async () => {
    const { crearNucleoWeb } = await import(pathToFileURL(path.join(TB, 'web', 'nucleo.js')).href);
    const esquema = await import(pathToFileURL(path.join(TB, 'web', 'v2', 'esquema.js')).href);
    const lect = await import(pathToFileURL(path.join(TB, 'web', 'v2', 'lecturas.js')).href);
    const mut = await import(pathToFileURL(path.join(TB, 'web', 'v2', 'mutaciones.js')).href);
    const contrato = esquema.cargarContrato();
    const clave = 'api';
    const nucleo = crearNucleoWeb({
      bot: { almasDisponibles: () => [{ clave, voz: 'Api' }], agentesCasteables: () => [], estadoDeCarriles: () => [] }, almas: { pendientes: P }, tareas: { listar: () => [], claveSujeto: () => null },
      workspaces: () => [], ultimoWorkspace: () => null, logs: () => ({}), sesiones: () => ({}),
      estadoDaemon: () => ({}), estadoAgente: () => ({}), nombreAgenteValido: () => true
    });
    const valida = (v) => { const e = esquema.validar(contrato, 'pendientes', v); return Array.isArray(e) ? !e.length : !e; };
    const errs = (v) => J(esquema.validar(contrato, 'pendientes', v));
    const rutas = [...lect.rutasLecturaV2({ nucleo, estadoDeCarriles: () => [], recorte: 100, arranque: 'arr' }), ...mut.rutasMutacionV2({ nucleo, cola: {}, ctx: {}, registro: {}, idem: {}, recorte: 100 })];
    const pedir = async (metodo, ruta, cuerpo = {}) => {
      const r = rutas.find((x) => x.metodo === metodo && x.patron.test(ruta));
      if (!r) return { sinRuta: true };
      return r.fn({ p: r.patron.exec(ruta).slice(1), url: new URL(`http://x${ruta}`), cuerpo });
    };
    const manana = local(new Date(Date.now() + 86400000));
    const a = await pedir('POST', `/api/v2/sujetos/${clave}/avisos`, { texto: 'sacar la basura', cuando: manana, repite: { cada: 'semana', dias: [1, 4] }, modo: 'texto' });
    const it = a.avisos && a.avisos.at(-1);
    check('POST crea uno del usuario que se repite, en modo texto, y valida', a.ok && it.por === 'usuario' && it.modo === 'texto' && it.repite.cada === 'semana' && J(it.repite.dias) === '[1,4]' && it.repite.hora === manana.slice(11) && it.veces === 0 && it.ultima === null && valida(a), errs(a));
    check('POST sin repite ni modo: de una vez y modo alma', (await pedir('POST', `/api/v2/sujetos/${clave}/avisos`, { texto: 'una vez', cuando: manana })).avisos.at(-1).repite === null);
    check('POST: cuando pasado, repite con hora o mal formado, modo raro, sin texto → 400', (await pedir('POST', `/api/v2/sujetos/${clave}/avisos`, { texto: 'x', cuando: '2020-01-01 10:00' })).codigo === 400
      && (await pedir('POST', `/api/v2/sujetos/${clave}/avisos`, { texto: 'x', cuando: manana, repite: { cada: 'dia', hora: '10:00' } })).codigo === 400
      && (await pedir('POST', `/api/v2/sujetos/${clave}/avisos`, { texto: 'x', cuando: manana, repite: { cada: 'semana', dias: [9] } })).codigo === 400
      && (await pedir('POST', `/api/v2/sujetos/${clave}/avisos`, { texto: 'x', cuando: manana, modo: 'grito' })).codigo === 400
      && (await pedir('POST', `/api/v2/sujetos/${clave}/avisos`, { cuando: manana })).codigo === 400);
    check('POST a un alma que no existe → 404', (await pedir('POST', '/api/v2/sujetos/nadie/avisos', { texto: 'x', cuando: manana })).codigo === 404);
    const e = await pedir('PATCH', `/api/v2/sujetos/${clave}/avisos/${it.id}`, { texto: 'sacar la basura y el reciclable', repite: { cada: 'dia' }, modo: 'alma' });
    const ie = e.avisos.find((x) => x.id === it.id);
    check('PATCH edita y valida', e.ok && ie.texto === 'sacar la basura y el reciclable' && ie.repite.cada === 'dia' && ie.modo === 'alma' && valida(e), errs(e));
    check('PATCH vacío → 400; uno que no existe → 404', (await pedir('PATCH', `/api/v2/sujetos/${clave}/avisos/${it.id}`, {})).codigo === 400 && (await pedir('PATCH', `/api/v2/sujetos/${clave}/avisos/a999`, { texto: 'x' })).codigo === 404);
    await pedir('POST', `/api/v2/sujetos/${clave}/avisos/${it.id}:cancelar`);
    check('PATCH de uno cancelado → 409', (await pedir('PATCH', `/api/v2/sujetos/${clave}/avisos/${it.id}`, { texto: 'x' })).codigo === 409);
    // R2 F2 y F3 — El GET de uno que ya corrió, y un archivo editado a mano.
    const corrio = P.agendar(clave, { cuando: new Date(Date.now() + 3600000), texto: 'corrió', repite: { cada: 'dia', hora: local(new Date(Date.now() + 3600000)).slice(11) } }, env);
    P.marcarDisparando(clave, corrio.item.id, env, Date.now() + 3600000);
    P.cerrarVez(clave, corrio.item.id, { estado: 'hecho' }, env, Date.now() + 3600001);
    const g = await pedir('GET', `/api/v2/sujetos/${clave}/pendientes`);
    const ig = g.avisos.find((x) => x.id === corrio.item.id);
    check('R2 F2: el GET trae veces y ultima, y valida', ig.veces === 1 && ig.ultima && ig.ultima.estado === 'hecho' && valida(g), errs(g));
    const ruta = path.join(env.LAGRANGE_ALMAS_DIR, clave, 'avisos.json');
    const guardado = fs.readFileSync(ruta, 'utf8');
    const tabla = JSON.parse(guardado);
    Object.assign(tabla.lista.find((x) => x.id === corrio.item.id), { repite: { cada: 'raro', hora: 'x' }, ultima: { en: 'x', estado: 'raro', detalle: 5 }, veces: -3, por: 'otro', modo: 'grito' });
    fs.writeFileSync(ruta, J(tabla));
    const rara = await pedir('GET', `/api/v2/sujetos/${clave}/pendientes`);
    const ir = rara.avisos.find((x) => x.id === corrio.item.id);
    check('R2 F3: con valores raros a mano, la vista normaliza y valida', ir.repite === null && ir.ultima.estado === 'fallido' && ir.veces === 0 && ir.por === 'alma' && ir.modo === 'alma' && valida(rara), errs(rara));
    fs.writeFileSync(ruta, guardado);
    check('el contrato rechaza una regla fuera del enum', !valida({ ok: true, pendientes: [], avisos: [{ ...ig, repite: { cada: 'año', hora: '09:00' } }] }));
    const caps = contrato.agregados ? contrato.agregados.capacidades.properties.capacidades.properties : null;
    const fuenteBot = leerFuente('telegram-bridge/bot.js');
    check('R1 F13: avisosAMano en el contrato (capacidadesV2 se prueba en «impl R1»)', caps && caps.avisosAMano && fuenteBot.includes('avisosAMano: true'));
  });

  await group('D7: el hilo de lo que anota el alma en un hilo nuevo', async () => {
    const home = fs.mkdtempSync(path.join(raiz, 'home-'));
    const goCon = (guion) => {
      const reg = [];
      const f = async (spec) => {
        reg.push({ cuerpo: structuredClone(spec.cuerpo), hiloPrevisto: spec.hiloPrevisto });
        const g = guion[reg.length - 1];
        const message = typeof g === 'string' ? { role: 'assistant', content: g } : { role: 'assistant', content: '', reasoning_content: 'mm', tool_calls: g };
        return { success: true, hilo: spec.hiloPrevisto, user: spec.user, respuesta: { model: 'deepseek-v4.1-flash', choices: [{ message, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10, opencode: { allowance: 0.001 } } } };
      };
      f.reg = reg;
      return f;
    };
    const cfg = (extra = {}) => ({ almasHerramientas: 'nativas', almasHerramientasFuera: [], almasWeb: null, motores: { roles: { alma: { motor: 'opencode-go', modelo: 'deepseek-v4.1-flash', esfuerzo: 'high' } } }, ...extra });
    const turno = (g, texto, config = cfg()) => charla.charlar({
      clave: 'vera', texto, agyBin: 'agy', ejecutar: async () => ({ success: false, error: 'agy no' }), ejecutarOpencodeGo: g, homeDir: home, env, web: webReal,
      registrarUso: () => {}, contextoMotor: { config, leerKeyOpencodeGo: () => 'sk-falsa-feat245-abcdef', modelosServidos: () => null, cupoSinEsperar: () => null, leerKeyGo: () => 'k', leerKeyDeepseek: () => 'k' },
      opciones: { herramientas: H.tiposDeLaConfig(config), fresco: true }
    });
    const g = goCon([[ll('anotar_pendiente', { texto: 'comprar yerba' }), ll('programar_aviso', { cuando: 'en 2h', texto: 'pasar por el súper', repite: 'diario' }, 'c2')], 'Listo.']);
    const t = await turno(g, 'anotá que tengo que comprar yerba y avisame todos los días en 2 horas');
    const p = P.listar('vera', env).pendientes.find((x) => x.texto === 'comprar yerba');
    const av = P.listar('vera', env).avisos.find((x) => x.texto === 'pasar por el súper');
    check('el turno anda', t.ok, J({ ok: t.ok, m: t.motivo }));
    check('D7: el pendiente y el aviso guardan el id del hilo nuevo', p && typeof p.hilo === 'string' && p.hilo.length > 0 && av && av.hilo === p.hilo && t.hilo && p.hilo === t.hilo, J({ p: p && p.hilo, a: av && av.hilo, t: t.hilo }));
    check('el aviso del turno se repite', av && av.repite && av.repite.cada === 'dia');
    const prog = (gg) => gg.reg[0].cuerpo.tools.find((x) => x.function.name === 'programar_aviso').function;
    check('la definición que viaja lleva repite', Boolean(prog(g).parameters.properties.repite));
    const g2 = goCon([[ll('programar_aviso', { cuando: 'en 2h', texto: 'otro', repite: 'diario' })], 'No pude.']);
    const t2 = await turno(g2, 'avisame todos los días', cfg({ almasAvisosRepetidos: false }));
    check('con el ajuste apagado: la definición sin repite y la llamada rechazada', !prog(g2).parameters.properties.repite && t2.herramientas[0].rechazo === PH.REPETIDOS_APAGADOS, J(t2.herramientas));
    const f = leerFuente('mcp-server/almas/charla.js');
    check('R2 F8: el hilo del motor manda', /hilo: hiloDelBucle \|\| hilo/.test(f));
  });

  await group('impl R1: lo que encontró la primera auditoría', async () => {
    const { crearReloj } = await import(pathToFileURL(path.join(TB, 'avisos-reloj.js')).href);
    const { replyWithSmartChunks } = await import(pathToFileURL(path.join(TB, 'formatter.js')).href);
    const bot = await import(pathToFileURL(path.join(TB, 'bot.js')).href);
    // F1 — Un rechazo de Telegram (`notifyChat` devuelve null, no lanza) no cuenta como mandado.
    const ctxQue = (r) => ({ reply: async () => r });
    check('F1: con Telegram rechazando, el envío no salió', !bot.salioElEnvio(await replyWithSmartChunks(ctxQue(null), 'hola')));
    check('… y con el mensaje mandado, sí', bot.salioElEnvio(await replyWithSmartChunks(ctxQue({ message_id: 1 }), 'hola')));
    check('… un trozo perdido de varios tampoco', !bot.salioElEnvio([{ message_id: 1 }, null]) && !bot.salioElEnvio([]) && !bot.salioElEnvio(null));
    // F2 — «en 2h» con segundos: la primera vez es esa, no la del día siguiente.
    const conSeg = AHORA + 30500;
    const r = PH.ejecutar('programar_aviso', { cuando: 'en 2h', texto: 'la pastilla', repite: 'diario' }, { clave: 'vera', env, ahora: conSeg, hilo: null, externo: null });
    const a = P.listar('vera', env).avisos.find((x) => x.texto === 'la pastilla');
    check('F2: «en 2h» con segundos y diario: la primera es en 2 h', a && local(a.cuando) === '2026-12-12 01:40' && /en 1 h 59 min/.test(r.texto), `${a && local(a.cuando)} · ${r.texto}`);
    check('F2: lo mismo para un aviso a mano', local(P.agendar('vera', { cuando: new Date(conSeg + 7200000), texto: 'a mano', por: 'usuario', repite: { cada: 'semana', dias: [new Date(conSeg + 7200000).getDay()], hora: '01:40' } }, env, conSeg).item.cuando) === '2026-12-12 01:40');
    // F3 — Un cierre con 404 no queda reintentándose para siempre.
    const c = 'reloj';
    const P404 = { ...P, cerrarVez: () => ({ ok: false, codigo: 404, motivo: 'no hay un aviso a99' }) };
    let t = AHORA;
    const reloj = crearReloj({ claves: () => [c], pendientes: P404, ahora: () => t, log: { error: () => {} }, vozDe: () => 'Reloj', notificar: async () => true, despachar: async () => ({ ok: true, tareaId: null }) });
    const m = P.agendar(c, { cuando: new Date(AHORA + 3600000), texto: 'un 404', por: 'usuario', modo: 'texto' }, env, AHORA);
    t = Date.parse(m.item.cuando) + 1000;
    await reloj.pasada();
    check('F3: un 404 al cerrar no se encola', reloj.cierresPendientes() === 0);
    P.cerrarVez(c, m.item.id, { estado: 'hecho' }, env, t);
    // F4 — La capacidad, llamando a capacidadesV2.
    const caps = bot.capacidadesV2();
    const esquema = await import(pathToFileURL(path.join(TB, 'web', 'v2', 'esquema.js')).href);
    const e = esquema.validar(esquema.cargarContrato(), 'capacidades', caps);
    check('F4: capacidadesV2 trae avisosAMano y valida contra el contrato', caps.capacidades.avisosAMano === true && (Array.isArray(e) ? !e.length : !e), J(e));
    // F5 — El que está escribiendo cuenta para el tope.
    const ct = 'tope5';
    sembrar(ct);
    const ids = [];
    for (let i = 0; i < 20; i += 1) ids.push(P.agendar(ct, { cuando: new Date(AHORA + 3600000), texto: `t${i}` }, env, AHORA).item.id);
    P.cancelarAviso(ct, ids[0], {}, env, AHORA);
    P.agendar(ct, { cuando: new Date(AHORA + 600000), texto: 'escribe' }, env, AHORA);
    const esc = P.listar(ct, env).avisos.find((x) => x.texto === 'escribe');
    P.marcarDisparando(ct, esc.id, env, AHORA + 600000);
    check('F5: 19 activos y uno escribiendo: el 21 da 409', P.agendar(ct, { cuando: new Date(AHORA + 3600000), texto: 'el 21' }, env, AHORA).codigo === 409);
    // F6 — Un modo texto cortado por un reinicio no se manda dos veces.
    const notif = [];
    const t6 = P.agendar(c, { cuando: new Date(AHORA + 3600000), texto: 'una vez sola', por: 'usuario', modo: 'texto', repite: { cada: 'dia', hora: local(new Date(AHORA + 3600000)).slice(11) } }, env, AHORA);
    P.marcarDisparando(c, t6.item.id, env, Date.parse(t6.item.cuando));
    const nuevoReloj = crearReloj({ claves: () => [c], pendientes: P, ahora: () => Date.parse(t6.item.cuando) + 5000, log: { error: () => {} }, vozDe: () => 'Reloj', notificar: async (k, x) => { notif.push(x); return true; }, despachar: async () => ({ ok: true }) });
    const n = await nuevoReloj.recuperar();
    const x6 = P.listar(c, env).avisos.find((y) => y.id === t6.item.id);
    check('F6: recuperar cierra esa vez sin mandar el texto otra vez, y la serie sigue', n === 1 && !notif.length && x6.estado === 'activo' && x6.ultima.estado === 'fallido' && /puede que no haya llegado/.test(x6.ultima.detalle), J(x6));
  });

  await group('/pendientes y el wiki', async () => {
    const bot = await import(pathToFileURL(path.join(TB, 'bot.js')).href);
    const datos = { pendientes: [], avisos: [
      { id: 'a1', texto: 'sacar la basura', cuando: F(2026, 12, 14, 9, 0).toISOString(), estado: 'activo', nivel: 'interna', repite: { cada: 'semana', dias: [1], hora: '09:00' }, veces: 2, ultima: { en: 'x', cuando: F(2026, 12, 7, 9, 0).toISOString(), estado: 'hecho' } },
      { id: 'a2', texto: 'regar', cuando: F(2026, 12, 12, 8, 0).toISOString(), estado: 'activo', nivel: 'interna', modo: 'texto', repite: null }
    ] };
    const s = bot.textoPendientesTelegram({ clave: 'vera', voz: 'Vera' }, { datos });
    check('/pendientes: la regla y la última vez', /`a1` lun 14\/12 09:00 · 🔁 todos los lunes · sacar la basura \(última: lun 7\/12 09:00, hecha\)/.test(s.texto), s.texto);
    check('… y «solo el texto»', /`a2` sáb 12\/12 08:00 · regar · solo el texto/.test(s.texto), s.texto);
    const souls = leerFuente('wiki/Souls.md');
    check('R1 F12: el wiki ya no dice «One-time only» y nombra repite', !/One-time only/.test(souls) && /repite/.test(souls));
    check('… y Configuration.md nombra el ajuste', /almas_avisos_repetidos/.test(leerFuente('wiki/Configuration.md')));
  });

  fs.rmSync(raiz, { recursive: true, force: true });
  report();
}

main().catch((err) => { console.error(err); process.exitCode = 1; report(); });
