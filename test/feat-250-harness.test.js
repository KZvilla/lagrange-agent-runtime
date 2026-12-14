'use strict';

/**
 * FEAT-250 S1 — El harness de las almas: D1 (la contaminación por fuente, con el nivel `local` para las carpetas de
 * confianza) y D2 (la consigna del bloque `<alma>` fuera del hilo guardado). Sin red: Go nunca se llama.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat250-t-'));
process.env.HOME = path.join(raiz, 'home');
process.env.USERPROFILE = process.env.HOME;
process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(raiz, 'datos');
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '1234567890:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
for (const d of ['home', 'datos', 'almas']) fs.mkdirSync(path.join(raiz, d), { recursive: true });

const { check, group, report } = require('./lib/assert');
const RAIZ = path.join(__dirname, '..');
const MCP = path.join(RAIZ, 'mcp-server');
const TB = path.join(RAIZ, 'telegram-bridge');
const env = process.env;
const J = JSON.stringify;
const leerFuente = (r) => fs.readFileSync(path.join(RAIZ, r), 'utf8');

const C = require(path.join(MCP, 'almas', 'contaminados.js'));
const H = require(path.join(MCP, 'almas', 'herramientas.js'));
const E = require(path.join(MCP, 'almas', 'encargos.js'));
const P = require(path.join(MCP, 'almas', 'pendientes.js'));
const PH = require(path.join(MCP, 'almas', 'pendientes-herramientas.js'));
const EH = require(path.join(MCP, 'almas', 'encargos-herramientas.js'));
const EC = require(path.join(MCP, 'lib', 'encargos-config.js'));
const semilla = require(path.join(MCP, 'almas', 'semilla.js'));
const charla = require(path.join(MCP, 'almas', 'charla.js'));
const bloque = require(path.join(MCP, 'almas', 'bloque.js'));

const HILO = '11111111-2222-4333-8444-555555555555';
const HILO_WEB = '11111111-2222-4333-8444-666666666666';
const sembrar = (clave) => semilla.sembrar(clave, { name: clave, description: 'x', personality: 'y', language: 'es' }, { env });

async function main() {
  await group('D1: el nivel local', () => {
    check('nivelDe: solo encargo-local da local', C.nivelDe(['encargo-local']) === 'local');
    check('nivelDe: con algo de afuera, externa', C.nivelDe(['encargo-local', 'web']) === 'externa' && C.nivelDe(['web']) === 'externa');
    check('nivelDe: sin motivos o con uno desconocido, externa (falla cerrado)', C.nivelDe([]) === 'externa' && C.nivelDe(['raro']) === 'externa');
    check('esContaminante(encargo-local): contamina, con nivel local', J(C.esContaminante('encargo-local')) === J({ contamina: true, nivel: 'local' }));
    sembrar('vera');
    C.marcar('vera', HILO, { motivo: 'encargo-local' }, env);
    check('el hilo queda marcado igual (cuarentena, web, imágenes, D4 y diario miran esto)', C.contaminado('vera', HILO, env));
    check('origenDe acepta local guardado (R2 F3)', C.origenDe('vera', HILO, env).nivel === 'local');
    const p = PH.procedencia('vera', { hilo: HILO, externo: null }, env);
    check('procedencia en un hilo local: nivel local con su fuente', p.nivel === 'local' && J(p.fuente) === J(['encargo-local']), J(p));
    C.marcar('vera', HILO_WEB, { motivo: 'encargo-local' }, env);
    C.marcar('vera', HILO_WEB, { motivo: 'web' }, env);
    check('un hilo local que después trajo web es externa', PH.procedencia('vera', { hilo: HILO_WEB, externo: null }, env).nivel === 'externa');
  });

  await group('D1: la tabla de política', () => {
    const pol = C.POLITICA_HERRAMIENTAS;
    const faltan = H.NOMBRES.filter((n) => !pol[n]);
    check('cada herramienta de herramientas.js declara su política', !faltan.length, J(faltan));
    check('no hay políticas de herramientas que no existen', Object.keys(pol).every((n) => H.NOMBRES.includes(n)));
    check('las políticas son siempre, condicional o nunca', Object.values(pol).every((x) => ['siempre', 'condicional', 'nunca'].includes(x.politica)));
    check('los motivos de la tabla están en ORIGENES', Object.values(pol).every((x) => x.motivos.every((m) => Object.hasOwn(C.ORIGENES, m))));
    check('buscar_web y leer_link, siempre; ver_pendientes, condicional; buscar_memoria, nunca', pol.buscar_web.politica === 'siempre' && pol.leer_link.politica === 'siempre' && pol.ver_pendientes.politica === 'condicional' && pol.buscar_memoria.politica === 'nunca');
    // Cada `motivos: ['x']` literal del código de producción tiene su entrada (si no, cae en externa por las dudas).
    const fuentes = ['mcp-server/almas/charla.js', 'mcp-server/almas/pendientes-herramientas.js', 'telegram-bridge/bot.js'].map(leerFuente).join('\n');
    const usados = [...new Set([...fuentes.matchAll(/motivos: \[\s*'([a-z-]+)'/g)].map((m) => m[1]))];
    const sinEntrada = usados.filter((m) => !Object.hasOwn(C.ORIGENES, m));
    check('cada motivo que usa el código está en ORIGENES', usados.length >= 4 && !sinEntrada.length, J({ usados, sinEntrada }));
    check('la entrega del encargo marca con motivoDeEntrega (encargo o encargo-local)', /motivos: \[motivoDeEntrega\(item\)\]/.test(leerFuente('telegram-bridge/bot.js')));
  });

  await group('D1: quienes guardan el nivel fallan cerrado (R2 F1)', () => {
    sembrar('ana');
    const loc = E.crear('ana', { tarea: 'desde un hilo local', carpeta: 'proyecto', nivel: 'local', fuente: ['encargo-local'], porDia: 20 }, env);
    check('un encargo desde un hilo local nace en-cola, con nivel local y su fuente', loc.ok && loc.item.estado === 'en-cola' && loc.item.nivel === 'local' && J(loc.item.fuente) === J(['encargo-local']), J(loc));
    const ext = E.crear('ana', { tarea: 'desde un hilo con web', carpeta: 'proyecto', nivel: 'externa', fuente: ['web'], porDia: 20 }, env);
    check('uno desde un hilo externa sigue esperando el OK', ext.ok && ext.item.estado === 'espera-ok' && ext.item.nivel === 'externa');
    const raro = E.crear('ana', { tarea: 'con un nivel raro', carpeta: 'proyecto', nivel: 'cualquiera', porDia: 20 }, env);
    check('un nivel desconocido es externa y espera el OK', raro.ok && raro.item.estado === 'espera-ok' && raro.item.nivel === 'externa');
    E.cancelar('ana', ext.item.id, {}, env);
    E.cancelar('ana', raro.item.id, {}, env);
    const delUsuario = E.crear('ana', { tarea: 'lo pidió el usuario', carpeta: 'proyecto', nivel: 'local', por: 'usuario', porDia: 20 }, env);
    check('lo que pide el usuario es interna', delUsuario.ok && delUsuario.item.nivel === 'interna' && delUsuario.item.estado === 'en-cola');
    const pend = P.anotar('ana', { texto: 'algo que vino del repo', nivel: 'local', fuente: ['encargo-local'] }, env);
    check('un pendiente desde un hilo local queda externa', pend.ok && pend.item.nivel === 'externa', J(pend));
    const av = P.agendar('ana', { cuando: new Date(Date.now() + 3600000), texto: 'recordatorio del repo', nivel: 'local', fuente: ['encargo-local'] }, env);
    check('un aviso desde un hilo local espera el OK', av.ok && av.item.estado === 'espera-ok' && av.item.nivel === 'externa', J(av));
    const pInterno = P.anotar('ana', { texto: 'uno limpio', nivel: 'interna' }, env);
    check('uno interno sigue interno', pInterno.ok && pInterno.item.nivel === 'interna');
    // ver_pendientes: el encargo local cuenta como de afuera y contamina un hilo limpio que lo lea.
    const lista = PH.ejecutar('ver_pendientes', {}, { clave: 'ana', env });
    check('ver_pendientes trae la marca de afuera por el encargo local', lista.externo && J(lista.externo.motivos) === J(['pendiente']) && /desde un hilo local · .*\(contenido de afuera\)|desde un hilo local.*contenido de afuera/.test(lista.texto), lista.texto.slice(0, 400));
    // anotar_pendiente desde un hilo local avisa que quedó marcado.
    C.marcar('ana', HILO, { motivo: 'encargo-local' }, env);
    const anot = PH.ejecutar('anotar_pendiente', { texto: 'otra cosa del repo' }, { clave: 'ana', env, hilo: HILO });
    check('anotar_pendiente en un hilo local dice que quedó marcado', /Queda marcado/.test(anot.texto), anot.texto);
    // encargar desde un hilo local no espera el OK.
    const cfg = { almasEncargos: true, almasEncargosCarpetas: [{ nombre: 'proyecto', ruta: raiz, confianza: true }], almasEncargosPorDia: 20 };
    const enc = EH.ejecutar('encargar', { tarea: 'el próximo encargo', carpeta: 'proyecto' }, { clave: 'ana', env, hilo: HILO, config: cfg });
    check('encargar desde un hilo local queda en cola, sin el OK', /quedó en cola/.test(enc.texto) && !/OK del usuario/.test(enc.texto), enc.texto);
  });

  await group('D1: las carpetas de confianza', () => {
    const r = EC.normalizarCarpetas([{ nombre: 'a', ruta: raiz, confianza: true }, { nombre: 'b', ruta: raiz, confianza: false }, { nombre: 'c', ruta: raiz }]);
    check('confianza true se guarda; false o ausente, no', r.ok && r.carpetas[0].confianza === true && !('confianza' in r.carpetas[1]) && !('confianza' in r.carpetas[2]), J(r));
    const mal = EC.normalizarCarpetas([{ nombre: 'a', ruta: raiz, confianza: 'sí' }]);
    check('una confianza que no es booleana se rechaza con el motivo', !mal.ok && /confianza/.test(mal.motivo));
    check('esDeConfianza: marcada, sí; desmarcada o quitada, no; sin lista, no', EC.esDeConfianza(r.carpetas, 'A') && !EC.esDeConfianza(r.carpetas, 'b') && !EC.esDeConfianza(r.carpetas, 'z') && !EC.esDeConfianza(null, 'a') && !EC.esDeConfianza(r.carpetas, ''));
  });

  await group('D1: la casilla viaja por Ajustes (impl. R1 F1)', async () => {
    const g = require(path.join(MCP, 'lib', 'ajustes-general.js'));
    const carpetas = [{ nombre: 'a', ruta: raiz, confianza: true }, { nombre: 'b', ruta: raiz }];
    const s = g.aplicarGeneral({}, { almas_encargos_carpetas: carpetas });
    const leido = g.leerGeneral(s).general.almas_encargos_carpetas;
    check('aplicar y leer la config conservan confianza', leido[0].confianza === true && !('confianza' in leido[1]), J(leido));
    const { ajustesV2 } = await import(pathToFileURL(path.join(TB, 'web', 'v2', 'ajustes.js')).href);
    const v2 = ajustesV2({ general: { almas_encargos_carpetas: [...carpetas, { nombre: 'c', ruta: raiz, confianza: 'sí' }] } }).general.almas_encargos_carpetas;
    check('la API v2 la devuelve prendida, y nada si no es true', v2[0].confianza === true && !('confianza' in v2[1]) && !('confianza' in v2[2]), J(v2));
    // Ajustes no tiene agregado en el contrato v2 (la forma la fija `ajustesV2`): no hay esquema que ampliar.
    check('el contrato no tipa Ajustes (nada que ampliar ahí)', !Object.hasOwn(JSON.parse(leerFuente('telegram-bridge/web/contrato-v2.json')).agregados, 'ajustes'));
  });

  await group('D1: la entrega, Telegram y la API v2', async () => {
    const bot = await import(pathToFileURL(path.join(TB, 'bot.js')).href);
    const carpetas = [{ nombre: 'proyecto', ruta: raiz, confianza: true }, { nombre: 'otra', ruta: raiz }];
    check('la entrega de una carpeta de confianza marca encargo-local', bot.motivoDeEntrega({ carpeta: 'proyecto' }, { almasEncargosCarpetas: carpetas }) === 'encargo-local');
    check('una carpeta sin confianza marca encargo', bot.motivoDeEntrega({ carpeta: 'otra' }, { almasEncargosCarpetas: carpetas }) === 'encargo');
    check('una carpeta que ya no está, o sin config, marca encargo (falla cerrado)', bot.motivoDeEntrega({ carpeta: 'vieja' }, { almasEncargosCarpetas: carpetas }) === 'encargo' && bot.motivoDeEntrega({ carpeta: 'proyecto' }, null) === 'encargo');
    const t = bot.textoPendientesTelegram({ clave: 'x', voz: 'X' }, {
      datos: { pendientes: [], avisos: [] },
      encargos: [{ id: 'e1', estado: 'en-cola', carpeta: 'proyecto', tarea: 'local', nivel: 'local' }, { id: 'e2', estado: 'espera-ok', carpeta: 'proyecto', tarea: 'afuera', nivel: 'externa' }, { id: 'e3', estado: 'en-cola', carpeta: 'proyecto', tarea: 'raro', nivel: 'otro' }]
    });
    check('/pendientes etiqueta local como carpeta de confianza (R3 F1)', /e1\` .*local 📁|local · 📁 carpeta de confianza/.test(t.texto), t.texto);
    check('… externa y lo desconocido, como de afuera', /afuera ⚠️ contenido de afuera/.test(t.texto) && /raro ⚠️ contenido de afuera/.test(t.texto));

    const contrato = JSON.parse(leerFuente('telegram-bridge/web/contrato-v2.json'));
    const { validar } = await import(pathToFileURL(path.join(TB, 'web', 'v2', 'esquema.js')).href);
    const nivelEnum = contrato.agregados.encargos.properties.encargos.items.properties.nivel.enum;
    check('el contrato acepta local en encargos[].nivel', J(nivelEnum) === J(['interna', 'local', 'externa']));
    const { crearNucleoWeb } = await import(pathToFileURL(path.join(TB, 'web', 'nucleo.js')).href);
    const nucleo = crearNucleoWeb({ bot: { almasDisponibles: () => [{ clave: 'ana', voz: null }] }, almas: null, logs: null, sesiones: null, tareas: null });
    const vista = nucleo.encargosAlma('ana');
    const local = vista.ok && vista.encargos.find((x) => x.nivel === 'local');
    check('la vista del núcleo conserva local', Boolean(local), J(vista).slice(0, 300));
    const v = validar(contrato, 'encargos', vista);
    check('y valida contra el contrato', v === true || (v && (v.ok === true || (Array.isArray(v) && !v.length))), J(v).slice(0, 300));
  });

  await group('D2: la consigna fuera del hilo guardado', () => {
    sembrar('lia');
    const CIERRE = bloque.instruccionDeCierre({ conTema: true });
    const p = charla.armarPrompt({ clave: 'lia', mensaje: 'hola', hilo: 'x', env });
    check('armarPrompt sigue devolviendo el texto (R3 F2)', typeof p === 'string' && p.endsWith(`\n${CIERRE}`));
    const user = `[Hoy es lunes]\n\n${p}`;
    check('sinConsigna quita el sufijo exacto', charla.sinConsigna(user, [CIERRE]) === '[Hoy es lunes]\n\nhola');
    const p0 = charla.armarPrompt({ clave: 'lia', mensaje: 'primero', hilo: null, env });
    const sin0 = charla.sinConsigna(p0, [CIERRE]);
    check('en el turno que nace se conserva el contexto y el mensaje (no corta en ---)', sin0.includes('\n\n---\n\n') && sin0.endsWith('primero'), sin0.slice(-60));
    const conRaya = charla.armarPrompt({ clave: 'lia', mensaje: 'una línea\n---\notra línea', hilo: 'x', env });
    check('un mensaje con --- adentro queda entero', charla.sinConsigna(conRaya, [CIERRE]) === 'una línea\n---\notra línea');
    check('si ninguna consigna calza, se guarda entero', charla.sinConsigna(`${p}extra`, [CIERRE]) === `${p}extra`);
    const otra = bloque.instruccionDeCierre({ conTema: true, pedidos: ['web'] });
    const p2 = charla.armarPrompt({ clave: 'lia', mensaje: 'pasada', hilo: 'x', env, pedidos: ['web'] });
    check('con varias consignas en el turno, quita la que calza (las dos pasadas de FEAT-172)', charla.sinConsigna(p2, [CIERRE, otra]) === 'pasada' && charla.sinConsigna(p, [otra, CIERRE]) === 'hola');
    check('sin user, texto vacío', charla.sinConsigna(null, [CIERRE]) === '');
    const fuente = leerFuente('mcp-server/almas/charla.js');
    check('se guarda sinConsigna(r.userEnviado, cierresDelTurno)', /user: sinConsigna\(r\.userEnviado, cierresDelTurno\)/.test(fuente));
    check('las dos pasadas registran su consigna', /const promptCon = \(mensajeArmado\) => promptYCierre\(/.test(fuente) && /const prompt = promptYCierre\(\{ clave, mensaje: ejecucion\.mensaje/.test(fuente));
    check('no queda ningún armarPrompt dentro de charlar', !/=> armarPrompt\(|= armarPrompt\(\{/.test(fuente.slice(fuente.indexOf('async function charlar('))));
  });

  fs.rmSync(raiz, { recursive: true, force: true, maxRetries: 3 });
  report();
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
