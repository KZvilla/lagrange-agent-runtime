/**
 * FEAT-242 S1 — Las herramientas nativas de las almas, por partes: el bucle, los pasos en el hilo y el perfil `charla` de Go.
 * El turno de punta a punta, los ajustes y lo que se ve van en `feat-242-s1-turno.test.js`.
 *
 * Sin red: las peticiones y las herramientas son un guion.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat242-b-'));
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
fs.mkdirSync(process.env.LAGRANGE_ALMAS_DIR, { recursive: true });

const { check, group, report } = require('./lib/assert');
// FEAT-244 — Las de pendientes y avisos van al final de la lista y tienen su suite: acá se miran las de antes.
const DE_PENDIENTES = ['pendiente', 'ver-pendientes', 'cerrar-pendiente', 'aviso', 'cancelar-aviso'];
const NOMBRES_PENDIENTES = ['anotar_pendiente', 'ver_pendientes', 'cerrar_pendiente', 'programar_aviso', 'cancelar_aviso'];
const sinP = (lista) => lista.filter((t) => !DE_PENDIENTES.includes(t) && !NOMBRES_PENDIENTES.includes(t));
const MCP = path.join(__dirname, '..', 'mcp-server');
const bucle = require(path.join(MCP, 'almas', 'bucle.js'));
const H = require(path.join(MCP, 'almas', 'herramientas.js'));
const hiloLocal = require(path.join(MCP, 'almas', 'hilo-local.js'));
const semilla = require(path.join(MCP, 'almas', 'semilla.js'));
const go = require(path.join(MCP, 'motores', 'opencode-go.js'));
const deepseek = require(path.join(MCP, 'motores', 'deepseek.js'));
const protocolo = require(path.join(MCP, 'motores', 'protocolo-tools.js'));

const MODELO = 'deepseek-v4.1-flash';
const env = { ...process.env };
const J = JSON.stringify;
const ll = (nombre, args, id = 'c1') => ({ id, type: 'function', function: { name: nombre, arguments: typeof args === 'string' ? args : J(args) } });
const TODOS = ['archivo', 'web', 'link'];

/** Corre el bucle con un guion: cada respuesta es un texto, una lista de llamadas o un resultado entero. */
async function conGuion(guion, extra = {}) {
  const reg = { pedidos: [], ejecutadas: [], avisos: [], usos: 0, descartes: [] };
  const despachar = async (p) => {
    reg.pedidos.push({ ...p, enCurso: structuredClone(p.enCurso) });
    const g = guion[reg.pedidos.length - 1];
    if (extra.alDespachar) extra.alDespachar(reg);
    if (g === undefined) throw new Error('el guion se quedó corto');
    if (typeof g === 'string') return { ok: true, texto: g, hilo: p.hiloPrevisto || 'h-nuevo', llamadas: [], mensaje: { content: g } };
    if (Array.isArray(g)) return { ok: true, texto: '', hilo: p.hiloPrevisto || 'h-nuevo', llamadas: g, mensaje: { content: '', reasoning_content: 'pensé', tool_calls: g } };
    return { hilo: p.hiloPrevisto || 'h-nuevo', llamadas: [], mensaje: { content: g.texto || '', tool_calls: g.llamadas }, ...g };
  };
  const r = await bucle.correr({
    despachar, tipos: TODOS, visible: (t) => t.replace(/<alma>[\s\S]*/, '').trim(), pedidoEnTexto: () => null,
    ejecutar: async (nombre, args) => { reg.ejecutadas.push([nombre, args]); return { herramienta: { tipo: H.definida(nombre).tipo, n: 1 }, texto: `R${reg.ejecutadas.length}` }; },
    alPedir: (p) => reg.avisos.push(p), alResponder: () => { reg.usos += 1; }, alDescartar: (t) => reg.descartes.push(t), ...extra.deps
  });
  return { r, reg };
}
/** Toda llamada que viaja tiene su resultado justo después. */
const bienFormado = (ms) => ms.every((m, i) => !m.tool_calls || m.tool_calls.every((c, k) => ms[i + 1 + k] && ms[i + 1 + k].role === 'tool' && ms[i + 1 + k].tool_call_id === c.id));

async function main() {
  semilla.sembrar('alya', { name: 'Alya', description: 'x', personality: 'y', language: 'es' }, { env });

  await group('el bucle: sin llamadas, una, encadenadas y varias por vuelta', async () => {
    const a = await conGuion(['Hola.']);
    check('sin llamadas: una petición y sin pasos', a.r.resultado.texto === 'Hola.' && a.reg.pedidos.length === 1 && !a.r.pasos.length && !a.r.herramientas.length);
    const b = await conGuion([[ll('buscar_web', { consulta: 'feria' })], [ll('leer_link', { resultado: 2 }, 'c2')], 'Listo.']);
    check('encadena y contesta', b.r.resultado.texto === 'Listo.' && J(b.reg.ejecutadas) === J([['buscar_web', { consulta: 'feria' }], ['leer_link', { resultado: 2 }]]));
    check('los pasos, con su vuelta', J(b.r.pasos) === J([{ vuelta: 1, nombre: 'buscar_web', args: { consulta: 'feria' }, resultado: 'R1' }, { vuelta: 2, nombre: 'leer_link', args: { resultado: 2 }, resultado: 'R2' }]), J(b.r.pasos));
    check('el razonamiento vuelve en la petición siguiente', b.reg.pedidos[1].enCurso[0].reasoning_content === 'pensé' && b.reg.pedidos.every((p) => bienFormado(p.enCurso)));
    check('la misma sesión en todo el turno', b.reg.pedidos[0].hiloPrevisto === null && b.reg.pedidos[1].hiloPrevisto === 'h-nuevo' && b.reg.pedidos[2].hiloPrevisto === 'h-nuevo');
    check('avisa el tipo de cada una y anota cada petición', J(b.reg.avisos.map((x) => x.tipo)) === J(['web', 'link']) && b.reg.usos === 3);
    const c = await conGuion([[ll('buscar_memoria', { consulta: 'bar' }, 'a'), ll('buscar_memoria', { consulta: 'agosto' }, 'b')], 'Era La Boya.']);
    check('varias en una vuelta, en orden', c.reg.ejecutadas.length === 2 && c.r.pasos.every((p) => p.vuelta === 1) && bienFormado(c.reg.pedidos[1].enCurso));
    const d = await conGuion([{ ok: true, texto: 'Dejame ver…', llamadas: [ll('buscar_memoria', { consulta: 'x' })] }, 'Listo.']);
    check('la prosa de esa vuelta se descarta', d.r.resultado.texto === 'Listo.' && J(d.reg.descartes) === J(['Dejame ver…']));
  });

  await group('el bucle: topes', async () => {
    const w = await conGuion([[ll('buscar_web', { consulta: 'a' }, 'a'), ll('buscar_web', { consulta: 'b' }, 'b')], 'Listo.']);
    check('una búsqueda web por vuelta (S0)', w.reg.ejecutadas.length === 1 && /una por vez/.test(w.reg.pedidos[1].enCurso[2].content) && w.r.herramientas.length === 1, J(w.reg.pedidos[1].enCurso));
    const t = await conGuion([[ll('buscar_web', { consulta: 'a' })], [ll('buscar_web', { consulta: 'b' })], [ll('buscar_web', { consulta: 'c' })], 'Listo.']);
    check('dos por turno; la tercera se rechaza y se ve', t.reg.ejecutadas.length === 2 && /ya la usaste 2 veces/.test(t.r.herramientas[2].rechazo));
    const rep = await conGuion([[ll('buscar_memoria', { consulta: 'Bar' })], [ll('buscar_memoria', { consulta: 'bar ' })], 'Listo.']);
    check('repetida: no se vuelve a ejecutar ni ensucia el pie', rep.reg.ejecutadas.length === 1 && rep.r.herramientas.length === 1);
    check('solo queda en el hilo lo que corrió (R1 F5, F9)', rep.r.pasos.length === 1 && w.r.pasos.length === 1 && t.r.pasos.length === 2);
    const g4 = [1, 2, 3].map((k) => [ll('buscar_memoria', { consulta: `c${k}` }, `c${k}`)]);
    g4.push([ll('buscar_web', { consulta: 'última' }, 'c4')]);
    const v = await conGuion([...g4, 'Listo.']);
    const fin = v.reg.pedidos[4].enCurso;
    check('cuatro vueltas: las de la última se ejecutan, y la quinta petición va cerrada', v.reg.pedidos.length === 5 && v.reg.ejecutadas.length === 4 && fin[fin.length - 1].content.endsWith(bucle.YA_NO) && bienFormado(fin));
    check('el aviso de cierre no queda en los pasos', v.r.pasos.every((p) => !p.resultado.includes(bucle.YA_NO)));
    const conProsa = await conGuion([...g4, { ok: true, texto: 'Te cuento.', llamadas: [ll('buscar_memoria', { consulta: 'z' }, 'z')] }]);
    check('cerrada, pide y contesta: vale la prosa', conProsa.r.resultado.ok && conProsa.r.resultado.texto === 'Te cuento.' && conProsa.reg.ejecutadas.length === 4);
    const sinProsa = await conGuion([...g4, [ll('buscar_memoria', { consulta: 'z' }, 'z')], 'Ahora sí.']);
    check('cerrada, pide sin prosa: una petición más, con todo respondido', sinProsa.r.resultado.texto === 'Ahora sí.' && sinProsa.reg.pedidos.length === 6 && sinProsa.reg.ejecutadas.length === 4 && bienFormado(sinProsa.reg.pedidos[5].enCurso));
    const terca = await conGuion([...g4, [ll('buscar_memoria', { consulta: 'z' }, 'z')], [ll('buscar_memoria', { consulta: 'y' }, 'y')]]);
    check('si insiste, falla como respuesta vacía: nunca una séptima', !terca.r.resultado.ok && /vacía/.test(terca.r.resultado.error) && terca.reg.pedidos.length === 6 && terca.r.resultado.sinRespaldo);
  });

  await group('el bucle: pedidos raros', async () => {
    const x = await conGuion([[ll('abrir_ventana', { a: 1 }, 'a'), ll('buscar_memoria', '{roto', 'b'), ll('buscar_memoria', {}, 'c'), ll('constructor', {}, 'd')], 'Listo.']);
    check('desconocida, JSON roto, sin consulta: cada una con su resultado, nada se ejecuta ni se guarda', x.r.resultado.ok && !x.reg.ejecutadas.length && !x.r.pasos.length && bienFormado(x.reg.pedidos[1].enCurso), J(x.r.pasos));
    const ap = await conGuion([[ll('buscar_web', { consulta: 'x' })], 'Listo.'], { deps: { tipos: ['archivo'] } });
    check('una apagada no se ejecuta ni queda en el hilo', !ap.reg.ejecutadas.length && ap.r.resultado.ok && !ap.r.pasos.length);
    const lanza = await conGuion([[ll('buscar_memoria', { consulta: 'x' })], 'Listo.'], { deps: { ejecutar: async () => { throw new Error('ruta secreta C:/x'); } } });
    check('un ejecutor que lanza no rompe el turno ni filtra el error', lanza.r.resultado.ok && !J(lanza.reg.pedidos[1]).includes('secreta'));
    const sincrono = await conGuion([[ll('buscar_memoria', { consulta: 'x' })], 'Listo.'], { deps: { ejecutar: () => { throw new Error('ya'); } } });
    check('… tampoco si lanza antes de devolver la promesa', sincrono.r.resultado.ok);
    const largo = await conGuion([[ll('buscar_memoria', { consulta: 'x' })], 'Listo.'], { deps: { ejecutar: async () => ({ herramienta: { tipo: 'archivo' }, texto: 'a'.repeat(9000) }) } });
    check('el resultado se corta', largo.r.pasos[0].resultado.length === bucle.MAX_RESULTADO);
    const conAviso = await conGuion([[ll('buscar_memoria', { consulta: 'x' })], 'Listo.'], { deps: { ejecutar: async () => ({ herramienta: { tipo: 'archivo' }, texto: 'a'.repeat(9000), aviso: '[ojo]' }) } });
    check('… sin perder el aviso (R1 F8)', conAviso.r.pasos[0].resultado.length === bucle.MAX_RESULTADO && conAviso.r.pasos[0].resultado.endsWith('[ojo]'));
    const enTexto = await conGuion(['buscar: el bar', 'Era La Boya.'], { deps: { pedidoEnTexto: (t) => (t.startsWith('buscar: ') ? { nombre: 'buscar_memoria', args: { consulta: t.slice(8) } } : null) } });
    check('un pedido en texto vale como una llamada: un paso y un solo camino', enTexto.r.resultado.texto === 'Era La Boya.' && enTexto.reg.ejecutadas.length === 1 && enTexto.r.pasos.length === 1 && bienFormado(enTexto.reg.pedidos[1].enCurso));
  });

  await group('el bucle: tiempo, cancelación y fallos', async () => {
    let t = 0;
    const reloj = await conGuion([[ll('buscar_memoria', { consulta: 'a' })], 'Listo.'], { alDespachar: () => { t += 7.5 * 60000; }, deps: { ahora: () => t } });
    check('una respuesta que llega pasados los 7 minutos: no ejecuta lo que pide (R2 F1)', reloj.reg.ejecutadas.length === 0 && reloj.reg.pedidos[1].enCurso[1].content === bucle.CERRADAS && reloj.r.resultado.texto === 'Listo.' && !reloj.r.pasos.length);
    let t3 = 0;
    const lenta = await conGuion([[ll('buscar_memoria', { consulta: 'a' })], 'Listo.'], { deps: { ahora: () => t3, ejecutar: async () => { t3 = bucle.CIERRE_MS; return { texto: 'x' }; } } });
    check('si se cumplen durante la herramienta, va cerrada con su resultado', lenta.reg.pedidos[1].enCurso[1].content.includes(bucle.YA_NO) && lenta.r.pasos.length === 1);
    const rearmado = await conGuion(['Listo.'], { deps: { ahora: () => 10 * 60000, inicio: 0 } });
    check('un turno rearmado sigue con el plazo del primero (R2 F4)', rearmado.reg.pedidos[0].timeoutMinutes === 2);
    let t4 = 0;
    const terco = await conGuion([[ll('buscar_web', { consulta: 'a' })], [ll('buscar_web', { consulta: 'b' })], [ll('buscar_web', { consulta: 'c' })], 'no llega'], { alDespachar: () => { t4 = bucle.CIERRE_MS; }, deps: { ahora: () => t4 } });
    check('cerrado por tiempo, si igual insiste: dos avisos y termina', !terco.r.resultado.ok && terco.reg.pedidos.length === 3 && terco.reg.ejecutadas.length === 0);
    check('el plazo: 5 minutos, o lo que quede de 12', reloj.reg.pedidos[0].timeoutMinutes === 5 && Math.abs(reloj.reg.pedidos[1].timeoutMinutes - 4.5) < 1e-9, J(reloj.reg.pedidos.map((p) => p.timeoutMinutes)));
    let t2 = 0;
    const tarde = await conGuion([[ll('buscar_memoria', { consulta: 'a' })], 'Listo.'], { deps: { ahora: () => t2, alPedir: () => { t2 = bucle.CORTE_MS; }, ejecutar: () => new Promise(() => {}) } });
    check('una herramienta colgada se corta a los 9 minutos y el alma contesta', tarde.r.resultado.texto === 'Listo.' && /no llegó a tiempo/.test(tarde.r.herramientas[0].rechazo));
    check('y a la última petición le quedan 3 minutos', tarde.reg.pedidos[1].timeoutMinutes === 3);

    const control = new AbortController();
    let cancelado = false;
    const cancel = await conGuion([[ll('buscar_memoria', { consulta: 'a' })], 'no llega'], { deps: { signal: control.signal, cancelado: () => cancelado, ejecutar: () => { setTimeout(() => { cancelado = true; control.abort(); }, 5); return new Promise(() => {}); } } });
    check('cancelar en medio de una herramienta: termina ahí, sin hilo', cancel.r.resultado.cancelado && cancel.r.resultado.hilo === null && cancel.reg.pedidos.length === 1);
    check('una cancelación no es un fallo: sin `sinRespaldo` (R1 F6)', !cancel.r.resultado.sinRespaldo);
    let tras400 = false;
    const entre400 = await conGuion([[ll('buscar_web', { consulta: 'a' })], { ok: false, status: 400, error: 'x' }, 'no llega'], { alDespachar: (r) => { if (r.pedidos.length === 2) tras400 = true; }, deps: { cancelado: () => tras400, rechazoImagenes: () => true } });
    check('cancelado con el 400 en la mano: no repite (R1 F2)', entre400.r.resultado.cancelado && entre400.reg.pedidos.length === 2);
    let n = 0;
    const entre = await conGuion([[ll('buscar_memoria', { consulta: 'a' }, 'a'), ll('buscar_memoria', { consulta: 'b' }, 'b')]], { deps: { cancelado: () => n > 0, ejecutar: async () => { n += 1; return { texto: 'x' }; } } });
    check('cancelar entre dos herramientas: la segunda no corre', entre.r.resultado.cancelado && n === 1);

    const f1 = await conGuion([{ ok: false, error: 'caído', causa: 'caido' }]);
    check('falla la primera: el respaldo decide, como siempre', !f1.r.resultado.ok && !f1.r.resultado.sinRespaldo && f1.r.resultado.causa === 'caido');
    const f2 = await conGuion([[ll('buscar_web', { consulta: 'a' })], { ok: false, error: 'caído', causa: 'caido' }]);
    check('falla después de una herramienta: sin respaldo', !f2.r.resultado.ok && f2.r.resultado.sinRespaldo === true);
    const soloRechazo = await conGuion([[ll('abrir_ventana', {})], { ok: false, error: 'caído', causa: 'caido' }]);
    check('si no se ejecutó ninguna, el respaldo sigue valiendo', !soloRechazo.r.resultado.sinRespaldo);

    const img = await conGuion([[ll('buscar_web', { consulta: 'a' })], { ok: false, status: 400, error: 'x' }, 'Listo.'], { deps: { rechazoImagenes: (r) => r.status === 400 } });
    check('rechazo de imágenes a mitad: la misma petición sin ellas, sin repetir la herramienta', img.r.resultado.ok && img.reg.ejecutadas.length === 1 && img.r.sinImagenes && img.reg.pedidos[2].sinImagenes && J(img.reg.pedidos[2].enCurso) === J(img.reg.pedidos[1].enCurso));
    const img2 = await conGuion([[ll('buscar_web', { consulta: 'a' })], { ok: false, status: 400, error: 'x' }, { ok: false, status: 400, error: 'x' }], { deps: { rechazoImagenes: (r) => r.status === 400 } });
    check('una sola vez', !img2.r.resultado.ok && img2.reg.pedidos.length === 3);
    const img0 = await conGuion([{ ok: false, status: 400, error: 'x' }], { deps: { rechazoImagenes: () => true } });
    check('en la primera vuelta lo resuelve quien llama', img0.reg.pedidos.length === 1 && !img0.r.resultado.sinRespaldo);
  });

  await group('las herramientas: argumentos, texto y lista', () => {
    check('leer_link: número, «r3», y el número gana', J(H.limpiarArgs('leer_link', { resultado: 3, url: 'http://x' })) === '{"resultado":3}' && J(H.limpiarArgs('leer_link', { resultado: 'r3' })) === '{"resultado":3}' && J(H.limpiarArgs('leer_link', { url: '2' })) === '{"resultado":2}');
    check('argumentos inválidos: null', H.limpiarArgs('buscar_web', { consulta: 3 }) === null && H.limpiarArgs('leer_link', { resultado: -1 }) === null && H.limpiarArgs('buscar_web', null) === null && H.limpiarArgs('toString', {}) === null);
    check('la línea de FEAT-172', H.lineaDe('buscar_web', { consulta: 'x' }) === 'buscar-web: x' && H.lineaDe('leer_link', { resultado: 3 }) === 'leer-link: r3' && H.lineaDe('buscar_memoria', { consulta: 'x' }) === 'buscar: x');
    check('la lista sale solo de la config', J(sinP(H.tiposDeLaConfig(null))) === J(TODOS) && J(sinP(H.tiposDeLaConfig({ almasWeb: 'apagada' }))) === '["archivo"]' && J(sinP(H.tiposDeLaConfig({ almasHerramientasFuera: ['leer_link'] }))) === '["archivo","web"]');
    check('las definiciones, en orden fijo', J(H.definicionesDe(['link', 'archivo']).map((d) => d.function.name)) === '["buscar_memoria","leer_link"]');
  });

  const id = (n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
  const PASOS = [
    { vuelta: 1, nombre: 'buscar_web', args: { consulta: 'feria' }, resultado: '[r1. x (a.com)]', enlaces: [{ n: 1, url: 'https://a.com/x', dominio: 'a.com' }] },
    { vuelta: 1, nombre: 'buscar_memoria', args: { consulta: 'feria' }, resultado: '[nada]' },
    { vuelta: 2, nombre: 'leer_link', args: { resultado: 1 }, resultado: '[la página]' }
  ];

  await group('el hilo: guardar, releer y expandir los pasos', () => {
    const h = id(1);
    go.agregarTurno({ clave: 'alya', hilo: h, user: 'u1', assistant: 'a1', promptTokens: 10 }, env);
    go.agregarTurno({ clave: 'alya', hilo: h, user: 'u2', assistant: 'a2', promptTokens: 20, pasos: PASOS, imagenes: [{ ruta: 'C:/f.png', tipo: 'propia', texto: 'un faro' }] }, env);
    const l = hiloLocal.leerHilo('alya', h, env);
    check('vuelve igual, con la cabecera v1', J(l.mensajes[3].pasos) === J(PASOS) && l.cabecera.v === 1, J(l.mensajes[3]));
    check('los enlaces del hilo', J(hiloLocal.enlacesDe(l)) === J(PASOS[0].enlaces));
    const n = hiloLocal.paraEnviar(l.mensajes, { nativo: true });
    check('nativo: llamadas → resultados → respuesta, por vuelta', J(n.map((m) => m.role)) === J(['user', 'assistant', 'user', 'assistant', 'tool', 'tool', 'assistant', 'tool', 'assistant']) && n[8].content === 'a2' && !n[8].tool_calls && bienFormado(n));
    check('ids estables, razonamiento vacío y sin los enlaces', J(n[3].tool_calls.map((c) => c.id)) === '["p3_1","p3_2"]' && n[6].tool_calls[0].id === 'p3_3' && n[3].reasoning_content === '' && !J(n).includes('https://a.com'));
    check('dos envíos seguidos son idénticos (caché)', J(n) === J(hiloLocal.paraEnviar(hiloLocal.leerHilo('alya', h, env).mensajes, { nativo: true })));
    const t = hiloLocal.paraEnviar(l.mensajes);
    check('en texto: la forma de FEAT-172, y alterna', t.every((m, i) => m.role === (i % 2 ? 'assistant' : 'user')) && t[3].content === 'buscar-web: feria' && t[4].content === '[r1. x (a.com)]' && t[9].content === 'a2' && !J(t).includes('no podés pedir nada más'), J(t));
    check('la imagen del user sigue en su lugar', /un faro/.test(n[2].content) && /un faro/.test(t[2].content));
    const v = hiloLocal.paraEnviar(l.mensajes, { nativo: true, ver: (refs) => refs.map(() => 'data:x') });
    check('… y a la vista, también', Array.isArray(v[2].content) && v[2].content[1].image_url.url === 'data:x');
    const r = hiloLocal.recortar(l.mensajes, 2);
    check('con recortar, los ids se regeneran', hiloLocal.paraEnviar(r, { nativo: true })[1].tool_calls[0].id === 'p1_1');
    check('ultimosQueEntran cuenta los pasos', hiloLocal.ultimosQueEntran({ cabecera: { prompt_tokens: 1000 }, mensajes: [{ role: 'user', content: 'x' }, { role: 'assistant', content: 'x' }, { role: 'user', content: 'x' }, { role: 'assistant', content: 'x', pasos: [{ ...PASOS[0], resultado: 'y'.repeat(4000) }] }] }, 500) === 2);

    const ruta = hiloLocal.rutaHilo('alya', h, env);
    const crudo = fs.readFileSync(ruta, 'utf8').split('\n');
    const malo = JSON.parse(crudo[4]);
    malo.pasos[1].nombre = 'abrir_ventana';
    fs.writeFileSync(ruta, [...crudo.slice(0, 4), J(malo), ''].join('\n'));
    const m = hiloLocal.leerHilo('alya', h, env);
    check('unos pasos mal formados se quitan; el hilo sigue', m && m.mensajes[3].content === 'a2' && !m.mensajes[3].pasos);
    hiloLocal.agregarTurno({ clave: 'alya', hilo: id(2), user: 'u', assistant: 'a', pasos: [] }, env);
    check('sin pasos, el campo no se escribe', !('pasos' in hiloLocal.leerHilo('alya', id(2), env).mensajes[1]));
  });

  await group('el motor: el perfil charla', () => {
    const tools = H.definicionesDe(TODOS);
    const base = { prompt: 'Hola', modelo: MODELO, clave: 'alya' };
    const s = go.armar({ ...base, perfil: 'sin-tools', tools, enCurso: [{ role: 'tool' }], hiloPrevisto: id(7) }, { env, uuid: () => id(8) });
    check('sin-tools: nunca lleva tools ni lo en curso', !('tools' in s.cuerpo) && s.cuerpo.messages.length === 2 && s.hiloPrevisto === id(8) && Object.keys(s.cuerpo).every((k) => go.CLAVES_DEL_CUERPO.includes(k)));
    const c = go.armar({ ...base, perfil: 'charla', tools, enCurso: [{ role: 'assistant', content: '', tool_calls: [ll('buscar_web', {})] }, { role: 'tool', tool_call_id: 'c1', content: 'x' }], hiloPrevisto: id(7) }, { env });
    check('charla: con tools y sin tool_choice', c.cuerpo.tools.length === 3 && !('tool_choice' in c.cuerpo) && Object.keys(c.cuerpo).every((k) => go.CLAVES_DEL_CUERPO_CHARLA.includes(k)));
    check('lo en curso va después del user, con la sesión del turno', c.cuerpo.messages.slice(-3).map((x) => x.role).join() === 'user,assistant,tool' && c.hiloPrevisto === id(7) && c.headers['x-opencode-session'] === id(7));
    const falla = (p) => { try { go.armar({ ...base, perfil: 'charla', tools, ...p }, { env }); return false; } catch { return true; } };
    check('rechaza sin herramientas, aislado y con un modelo sin el perfil', falla({ tools: [] }) && falla({ aislado: true }) && falla({ modelo: 'glm-5.3' }));
    check('por modelo, no por el agregado del motor', go.admiteHerramientas(MODELO) && !go.admiteHerramientas('glm-5.3') && go.capacidades.perfiles.charla === 'verificado');
    const crudo = { success: true, hilo: id(7), user: 'u', respuesta: { choices: [{ message: { content: '', tool_calls: [ll('buscar_web', { consulta: 'x' })] }, finish_reason: 'tool_calls' }], usage: {} } };
    check('interpretar: llamadas en charla; error en sin-tools', go.interpretar(crudo, { perfil: 'charla' }).llamadas.length === 1 && go.interpretar(crudo, { perfil: 'sin-tools' }).ok === false);
    const hp = id(3);
    go.agregarTurno({ clave: 'alya', hilo: hp, user: 'u', assistant: 'a', pasos: PASOS }, env);
    const enTexto = go.armar({ ...base, perfil: 'sin-tools', hilo: hp }, { env });
    const ds = deepseek.armar({ perfil: 'sin-tools', prompt: 'x', modelo: 'deepseek-flash', clave: 'alya', hilo: hp }, { env });
    check('el cierre y deepseek ven los pasos en texto', !J(enTexto.cuerpo).includes('tool_calls') && J(enTexto.cuerpo).includes('buscar-web: feria') && !J(ds.cuerpo).includes('tool_calls') && J(ds.cuerpo).includes('buscar-web: feria'));
    const { args, error } = protocolo.leerArgumentos(ll('x', '{roto'));
    check('protocolo: argumentos ilegibles con el texto de siempre', J(args) === '{}' && error === 'ERROR: argumentos ilegibles (tienen que ser JSON).');
    check('protocolo: razonamiento del proveedor, vacío o ausente', protocolo.mensajeAsistente({ content: 'a', reasoning_content: 'r' }).reasoning_content === 'r' && protocolo.mensajeAsistente({ content: 'a' }, { rellenarRazon: true }).reasoning_content === '' && !('reasoning_content' in protocolo.mensajeAsistente({ content: 'a' })));
  });

  fs.rmSync(raiz, { recursive: true, force: true });
  report();
}

main().catch((err) => { console.error(err); process.exit(1); });
