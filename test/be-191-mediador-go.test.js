/**
 * BE-191 — El mediador de las almas va por OpenCode Go (plan `be-191-mediador-por-go.md` en Desktop, §3): el ejecutor
 * por defecto es el de Go (su URL, `x-opencode-session`, sin `tools`); `pedidoDeAfuera` separa las keys (la búsqueda
 * con la de DeepSeek, el resumen con la de Go); el uso se anota como `opencode-go`; una foto de afuera con la sonda de
 * visión vigente se describe y contamina el hilo; sin la sonda (vence con cada versión) el turno la corre, la espera y
 * reintenta una vez, y si no pasa no se describe ni contamina. Cancelar el turno corta la espera de la sonda (sin
 * cancelarla); si otro turno ya la dejó vigente, se reintenta igual. Sin red: todo se inyecta.
 */
require('./lib/home-falso').asegurarHomeFalso();
const { check, group, report } = require('./lib/assert');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

cp.execFile = function (_bin, _args, _opts, cb) {
  const responder = typeof _opts === 'function' ? _opts : cb;
  setImmediate(() => responder(null, 'lagrange-alma\n', ''));
  return { on() {} };
};

const { temporalQueSeBorra } = require('./lib/temporales');
const base = temporalQueSeBorra('be-191-almas-');
const home = temporalQueSeBorra('be-191-home-');
const homeSinSonda = temporalQueSeBorra('be-191-home-sin-sonda-');
const homeSondaNueva = temporalQueSeBorra('be-191-home-sonda-nueva-');
const homeCancelado = temporalQueSeBorra('be-191-home-cancelado-');
process.env.LAGRANGE_ALMAS_DIR = base;
process.env.LAGRANGE_BUSCADOR = 'lexico';
delete process.env.LAGRANGE_MEMORY_URL;
const env = { ...process.env, LAGRANGE_ALMAS_DIR: base };

const mediador = require('../mcp-server/almas/mediador.js');
const charla = require('../mcp-server/almas/charla.js');
const semilla = require('../mcp-server/almas/semilla.js');
const contaminados = require('../mcp-server/almas/contaminados.js');
const sondaVision = require('../mcp-server/imagenes/sonda-vision.js');
const vision = require('../mcp-server/imagenes/vision.js');
const { URL_CHAT } = require('../mcp-server/motores/opencode-go-ejecutar.js');
const { MODELO_OPENCODE_GO } = require('../mcp-server/motores/niveles.js');

const PERFIL = { name: 'Alya', description: 'Estudiante', personality: 'Tsundere', language: 'es' };
const rutaFoto = path.join(home, 'foto.png');
fs.writeFileSync(rutaFoto, sondaVision.pngSolido(8, [200, 10, 10]));
const KEY_GO = 'sk-go-falsa-191-1234567890abcdef';
const KEY_DS = 'sk-ds-falsa-191-1234567890abcdef';

function guionAgy(pasos, { conversationId = 'conv-191' } = {}) {
  const llamadas = [];
  const fn = async (cliArgs, opciones) => {
    llamadas.push({ cliArgs, opciones });
    const paso = pasos[Math.min(llamadas.length - 1, pasos.length - 1)];
    return { success: true, cancelled: false, data: { response: paso, conversation_id: conversationId, usage: { total_tokens: 10 } }, error: null };
  };
  fn.llamadas = llamadas;
  fn.prompt = (i) => { const a = (llamadas[i] || {}).cliArgs || []; return a[a.indexOf('-p') + 1] || ''; };
  return fn;
}

async function main() {
  semilla.sembrar('alya', PERFIL, { env });

  await group('el ejecutor por defecto es el de Go', async () => {
    const pedidos = [];
    const fetchImpl = async (url, o) => {
      pedidos.push({ url, headers: o.headers, cuerpo: JSON.parse(o.body) });
      return { ok: true, status: 200, text: async () => JSON.stringify({ model: MODELO_OPENCODE_GO, choices: [{ message: { content: 'Riego moderado.' } }], usage: { prompt_tokens: 5, completion_tokens: 3 } }) };
    };
    const r = await mediador.sintetizar({ consulta: 'potus', fuentes: [{ titulo: 'x', texto: 'Riego moderado.' }] }, { leer: async () => KEY_GO, fetchImpl });
    const p = pedidos[0] || {};
    const h = p.headers || {};
    check('resume', r.ok && r.texto === 'Riego moderado.', JSON.stringify(r));
    check('va a la URL de Go', p.url === URL_CHAT, String(p.url));
    check('con x-opencode-session y la key de Go', Boolean(h['x-opencode-session']) && String(h.authorization || '').endsWith(KEY_GO), JSON.stringify(Object.keys(h)));
    check('con el modelo de Go, sin tools ni user_id', p.cuerpo && p.cuerpo.model === MODELO_OPENCODE_GO && !('tools' in p.cuerpo) && !('user_id' in p.cuerpo), JSON.stringify(p.cuerpo && Object.keys(p.cuerpo)));
  });

  await group('pedidoDeAfuera: la búsqueda con la key de DeepSeek, el resumen con la de Go', async () => {
    const autorizaciones = [];
    const fetchWeb = async (url, o) => {
      autorizaciones.push(o.headers.authorization);
      return { ok: true, status: 200, text: async () => JSON.stringify({ results: [{ title: 'Potus', url: 'https://plantas.example/potus', summary: 'Riego moderado y luz indirecta.', rerank_score: 2.4 }] }) };
    };
    const leidas = [];
    const mediadorDoble = {
      sintetizar: async (_a, o) => { leidas.push(await o.leer()); return { ok: true, texto: 'Riego moderado y luz indirecta.', orden: false, tokens: ['riego'], uso: { prompt_tokens: 7, completion_tokens: 2 }, modelo: MODELO_OPENCODE_GO }; }
    };
    const usos = [];
    const ejecutar = guionAgy(['<alma>\nbuscar-web: cuidados del potus\n</alma>', 'Poco riego.'], { conversationId: 'conv-191-web' });
    const t = await charla.charlar({
      clave: 'alya', texto: '¿cómo cuido el potus?', agyBin: 'agy', ejecutar, homeDir: home, env, mediador: mediadorDoble,
      registrarUso: (u) => usos.push(u),
      contextoMotor: { leerKeyDeepseek: async () => KEY_DS, leerKeyGo: async () => KEY_GO, fetchWeb },
      opciones: { fresco: true, herramientas: ['web'] }
    });
    check('el turno anduvo y buscó', t.ok && autorizaciones.length === 1, JSON.stringify({ ok: t.ok, motivo: t.motivo }));
    check('la búsqueda usó la key de DeepSeek', String(autorizaciones[0]).endsWith(KEY_DS));
    check('el mediador recibió la key de Go', leidas[0] === KEY_GO, JSON.stringify(leidas));
    const u = usos.find((x) => x.tool === 'mediador');
    check('el uso del mediador se anota como opencode-go', u && u.motor === 'opencode-go' && u.usage && u.usage.output_tokens === 2, JSON.stringify(u));
    check('el hilo queda contaminado por la web', contaminados.contaminado('alya', 'conv-191-web', env));
  });

  await group('una foto de afuera, con la sonda de visión vigente', async () => {
    // La sonda pasa como en el uso real: la visión nombra el color del testigo.
    vision.reiniciarParaTests();
    await vision.llamar({ partes: { texto: 'x', imagen: { ruta: rutaFoto } }, modo: 'mirar', homeDir: home, ejecutar: async () => ({ success: true, respuesta: { choices: [{ message: { content: 'rojo' } }] } }) });
    await new Promise((r) => setTimeout(r, 50));
    check('la sonda quedó vigente', sondaVision.vigente({ homeDir: home }).ok, JSON.stringify(sondaVision.vigente({ homeDir: home })));

    const specs = [];
    const ejecutarMediador = async (spec) => { specs.push(spec); return { success: true, respuesta: { model: MODELO_OPENCODE_GO, choices: [{ message: { content: 'Un cartel rojo en una pared.' } }], usage: { prompt_tokens: 9, completion_tokens: 4 } } }; };
    const usos = [];
    const ejecutar = guionAgy(['Qué cartel tan rojo.'], { conversationId: 'conv-191-foto' });
    const t = await charla.charlar({
      clave: 'alya', texto: 'mirá esto', agyBin: 'agy', ejecutar, homeDir: home, env, registrarUso: (u) => usos.push(u),
      contextoMotor: { ejecutarMediador, leerKeyGo: async () => KEY_GO }, opciones: { fresco: true, imagen: { ruta: rutaFoto } }
    });
    check('el mediador la describió por Go', specs.length === 1 && specs[0].cuerpo.model === MODELO_OPENCODE_GO && /data:image\/png;base64,/.test(JSON.stringify(specs[0].cuerpo)));
    check('el alma recibió la descripción', /cartel rojo/.test(ejecutar.prompt(0)));
    check('el hilo quedó contaminado por la foto', t.ok && contaminados.contaminado('alya', 'conv-191-foto', env) && (contaminados.origenDe('alya', 'conv-191-foto', env) || {}).fuente.includes('foto'), JSON.stringify(contaminados.origenDe('alya', 'conv-191-foto', env)));
    const u = usos.find((x) => x.tool === 'mediador');
    check('el uso se anota como opencode-go', u && u.motor === 'opencode-go', JSON.stringify(u));
  });

  await group('sin la sonda (versión nueva): el turno la corre, la espera y describe', async () => {
    vision.reiniciarParaTests();
    const specs = [];
    const ejecutarMediador = async (spec) => { specs.push(spec); return { success: true, respuesta: { model: MODELO_OPENCODE_GO, choices: [{ message: { content: 'Un cartel rojo.' } }] } }; };
    let sondas = 0;
    const ejecutarVision = async () => { sondas++; return { success: true, respuesta: { choices: [{ message: { content: 'rojo' } }] } }; };
    const ejecutar = guionAgy(['Qué rojo.'], { conversationId: 'conv-191-sonda-nueva' });
    const t = await charla.charlar({
      clave: 'alya', texto: 'mirá esto', agyBin: 'agy', ejecutar, homeDir: homeSondaNueva, env,
      contextoMotor: { ejecutarMediador, ejecutarVision, leerKeyGo: async () => KEY_GO }, opciones: { fresco: true, imagen: { ruta: rutaFoto } }
    });
    check('corrió la sonda una vez y quedó vigente', sondas === 1 && sondaVision.vigente({ homeDir: homeSondaNueva }).ok, String(sondas));
    check('después el mediador la describió', specs.length === 1 && /cartel rojo/.test(ejecutar.prompt(0)));
    check('y el hilo quedó contaminado', t.ok && contaminados.contaminado('alya', 'conv-191-sonda-nueva', env));
  });

  await group('sin la sonda y la sonda no pasa: no se describe ni contamina', async () => {
    vision.reiniciarParaTests();
    const specs = [];
    const ejecutarMediador = async (spec) => { specs.push(spec); return { success: true, respuesta: { choices: [{ message: { content: 'no debería' } }] } }; };
    let sondas = 0;
    const ejecutarVision = async () => { sondas++; return { success: true, respuesta: { choices: [{ message: { content: 'no sé' } }] } }; };
    const ejecutar = guionAgy(['No la veo.'], { conversationId: 'conv-191-ciega' });
    const t = await charla.charlar({
      clave: 'alya', texto: 'mirá esto', agyBin: 'agy', ejecutar, homeDir: homeSinSonda, env,
      contextoMotor: { ejecutarMediador, ejecutarVision, leerKeyGo: async () => KEY_GO }, opciones: { fresco: true, imagen: { ruta: rutaFoto } }
    });
    check('la sonda corrió y no pasó', sondas === 1 && !sondaVision.vigente({ homeDir: homeSinSonda }).ok, String(sondas));
    check('el mediador no llamó', specs.length === 0);
    check('el alma sabe que no se pudo ver', /no se pudo ver/.test(ejecutar.prompt(0)), ejecutar.prompt(0).slice(0, 400));
    check('el hilo no quedó contaminado', t.ok && !contaminados.contaminado('alya', 'conv-191-ciega', env));

    // Una sonda que no pasó no se re-dispara en la hora siguiente: otra foto vuelve a intentar (pide la descripción
    // dos veces) pero no gasta otra llamada a la sonda.
    let pedidas = 0;
    const mediadorCiego = { describirImagen: async () => { pedidas++; return { ok: false, sinVision: true, motivo: 'la visión no está verificada' }; } };
    const ejecutar2 = guionAgy(['Tampoco.'], { conversationId: 'conv-191-ciega-2' });
    const t2 = await charla.charlar({
      clave: 'alya', texto: 'y esta', agyBin: 'agy', ejecutar: ejecutar2, homeDir: homeSinSonda, env, mediador: mediadorCiego,
      contextoMotor: { ejecutarVision, leerKeyGo: async () => KEY_GO }, opciones: { fresco: true, imagen: { ruta: rutaFoto } }
    });
    check('la segunda foto reintenta sin re-disparar la sonda', t2.ok && pedidas === 2 && sondas === 1, JSON.stringify({ pedidas, sondas }));
    check('y tampoco se describe', /no se pudo ver/.test(ejecutar2.prompt(0)) && !contaminados.contaminado('alya', 'conv-191-ciega-2', env));
  });

  await group('cancelar el turno mientras corre la sonda corta la espera', async () => {
    vision.reiniciarParaTests();
    const specs = [];
    const ejecutarMediador = async (spec) => { specs.push(spec); return { success: true, respuesta: { choices: [{ message: { content: 'no debería' } }] } }; };
    let terminar;
    const sondaLarga = new Promise((r) => { terminar = r; });
    const ejecutarVision = async () => { await sondaLarga; return { success: true, respuesta: { choices: [{ message: { content: 'rojo' } }] } }; };
    const control = new AbortController();
    const ejecutar = guionAgy(['no debería'], { conversationId: 'conv-191-cancelado' });
    setTimeout(() => control.abort(), 50);
    const inicio = Date.now();
    const t = await charla.charlar({
      clave: 'alya', texto: 'mirá esto', agyBin: 'agy', ejecutar, homeDir: homeCancelado, env,
      contextoMotor: { ejecutarMediador, ejecutarVision, leerKeyGo: async () => KEY_GO },
      opciones: { fresco: true, imagen: { ruta: rutaFoto }, signal: control.signal, cancelado: () => control.signal.aborted }
    });
    const tardo = Date.now() - inicio;
    check('el turno vuelve cancelado sin esperar la sonda', !t.ok && t.cancelled === true && tardo < 2000, JSON.stringify({ ok: t.ok, motivo: t.motivo, tardo }));
    check('ni el mediador ni el alma corrieron', specs.length === 0 && ejecutar.llamadas.length === 0, String(ejecutar.llamadas.length));
    terminar();
    await new Promise((r) => setTimeout(r, 50));
    check('la sonda siguió y quedó vigente para el próximo turno', sondaVision.vigente({ homeDir: homeCancelado }).ok);
    check('y el hilo no quedó contaminado', !contaminados.contaminado('alya', 'conv-191-cancelado', env));
  });

  await group('otro turno ya dejó la sonda vigente: se reintenta igual', async () => {
    // `home` tiene la sonda vigente (grupo 3): `dispararSonda` devuelve null. El primer intento la vio vencida.
    vision.reiniciarParaTests();
    let pedidas = 0;
    const mediadorCarrera = {
      describirImagen: async () => (++pedidas === 1 ? { ok: false, sinVision: true, motivo: 'vencida' } : { ok: true, texto: 'Un cartel rojo.', orden: false, tokens: [], modelo: MODELO_OPENCODE_GO })
    };
    const ejecutar = guionAgy(['Rojo.'], { conversationId: 'conv-191-carrera' });
    const t = await charla.charlar({
      clave: 'alya', texto: 'mirá esto', agyBin: 'agy', ejecutar, homeDir: home, env, mediador: mediadorCarrera,
      contextoMotor: { leerKeyGo: async () => KEY_GO, ejecutarVision: async () => { throw new Error('no debería sondear'); } },
      opciones: { fresco: true, imagen: { ruta: rutaFoto } }
    });
    check('se describió en el segundo intento', pedidas === 2 && /cartel rojo/.test(ejecutar.prompt(0)), String(pedidas));
    check('y el hilo quedó contaminado', t.ok && contaminados.contaminado('alya', 'conv-191-carrera', env));
  });

  report();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
