/**
 * FEAT-227 S1 — Ediciones cortas. P1b: la consigna del alma según la línea (`imagen:` trae la escena entera;
 * `imagen-desde-…` solo el cambio, porque el otro modelo recibe la imagen). P1c: con una imagen de la que partir, un verbo
 * de cambio («sacale las alas») también agrega el recordatorio de la línea; `pideEnEste` no cambia.
 *
 * Sin red, sin agy y sin ComfyUI: todo se inyecta.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

cp.execFile = function (_bin, _args, _opts, cb) {
  const responder = typeof _opts === 'function' ? _opts : cb;
  setImmediate(() => responder(null, 'lagrange-alma\n', ''));
  return { on() {} };
};

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'feat227-'));
process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(raiz, 'datos');
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '1234567890:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
for (const d of ['datos/adjuntos', 'almas']) fs.mkdirSync(path.join(raiz, d), { recursive: true });

const { check, group, report } = require('./lib/assert');
const bloque = require('../mcp-server/almas/bloque.js');
const hilos = require('../mcp-server/almas/hilos.js');
const semilla = require('../mcp-server/almas/semilla.js');
const charla = require('../mcp-server/almas/charla.js');
const { pideImagen } = require('../mcp-server/almas/pide-imagen.js');
const sondaVision = require('../mcp-server/imagenes/sonda-vision.js');

const RECORDATORIO = 'El usuario te pide una imagen en este mensaje.';
const PARA_IMAGEN = 'Con `imagen:` ese modelo no lee esta charla ni ve tus imágenes anteriores';
const PARA_DESDE = 'Con `imagen-desde-…` ese modelo recibe la imagen: en la línea escribí solo el cambio';
const LA_LINEA = 'Contar el cambio en tu respuesta no hace la imagen: la hace la línea.';
const RESPETA = 'Respetá lo que el usuario pidió que no aparezca.';

async function main() {
  await group('P1b: la consigna según la línea', () => {
    const t = bloque.instruccionDeCierre({ puedePedirImagen: true });
    check('imagen: sigue pidiendo la escena entera', t.includes('imagen: <la escena entera: quién o qué, dónde, cómo se ve, el estilo y lo que no tiene que aparecer, en tus palabras>'));
    const plano = t.replace(/\n/g, ' ');
    check('la frase de FEAT-226 queda ligada a imagen:', plano.includes(PARA_IMAGEN) && plano.includes('repetí lo que se conserva.'));
    check('ya no es común a todas las líneas', !/\nEse modelo no lee esta charla/.test(t));
    check('imagen-desde-…: solo el cambio, y la línea hace la imagen', plano.includes(PARA_DESDE) && plano.includes(LA_LINEA));
    check('lo negado vale para todas', t.includes(RESPETA));
    check('el orden: la de imagen:, la de imagen-desde-…, la de lo negado', plano.indexOf(PARA_IMAGEN) < plano.indexOf(PARA_DESDE) && plano.indexOf(PARA_DESDE) < plano.indexOf(RESPETA));
    check('van después de «El prompt técnico…» (su antecedente)', plano.indexOf('El prompt técnico lo escribe otro modelo') < plano.indexOf(PARA_IMAGEN));
    const ant = bloque.instruccionDeCierre({ puedePedirImagen: true, puedePedirAnterior: true }).replace(/\n/g, ' ');
    check('con la anterior ofrecida, igual', ant.includes('imagen-desde-anterior:') && ant.includes(PARA_DESDE) && ant.includes(PARA_IMAGEN));
    const ext = bloque.instruccionDeCierre({ puedePedirImagen: true, hiloExterno: true }).replace(/\n/g, ' ');
    check('hilo con contenido de afuera: nada de esto', !ext.includes(PARA_DESDE) && !ext.includes(PARA_IMAGEN) && ext.includes('En este hilo no podés hacer imágenes'));
    const sin = bloque.instruccionDeCierre({}).replace(/\n/g, ' ');
    check('sin imágenes (y la consolidación de voz): nada de esto', !sin.includes(PARA_DESDE) && !sin.includes(PARA_IMAGEN) && !sin.includes(RESPETA));
  });

  await group('P1c: el detector que se usa', () => {
    for (const t of ['ponele un vestidito azul', 'mejor cambiale el fondo por una playa al atardecer', 'hacé que sonría un poco', 'cambiale las alas a blanco', 'sacale las alas']) {
      check(`«${t}»: sin respondeImagen no la pide, con respondeImagen sí`, pideImagen(t, { usarUltima: true }) === false && pideImagen(t, { respondeImagen: true }) === true);
    }
    check('«me pone contento verte»: no', pideImagen('me pone contento verte', { respondeImagen: true }) === false);
  });

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'feat227-home-'));
  semilla.sembrar('alya', { name: 'Alya', description: 'x', personality: 'y', language: 'es' }, {});
  const foto = path.join(raiz, 'datos', 'adjuntos', 'foto.png');
  fs.writeFileSync(foto, sondaVision.pngSolido(8, [200, 10, 10]));
  const guion = (texto, conv) => { const llamadas = []; const fn = async (args) => { llamadas.push(args[args.indexOf('-p') + 1]); return { success: true, cancelled: false, data: { response: texto, conversation_id: conv, usage: { total_tokens: 1 } }, error: null }; }; fn.llamadas = llamadas; return fn; };
  const turno = (ejecutar, opciones = {}, texto = 'hola') => charla.charlar({ clave: 'alya', texto, agyBin: 'agy', ejecutar, homeDir: home, opciones: { fresco: false, puedePedirImagen: true, fotoCuenta: true, ...opciones }, contextoMotor: { leerKeyDeepseek: () => null, leerKeyGo: () => null } });
  const OK = 'ok';
  const ultima = (u) => (clv, hs) => (hs.length ? u : null);
  const DENTRO = { tareaId: 't_x', n: 1, ruta: foto, externo: false, segura: true };
  const FUERA = { ...DENTRO, externo: true, segura: false };

  await group('P1c: charlar agrega el recordatorio solo con una base', async () => {
    hilos.registrarTurno('alya', { conversationId: 'conv-a' });
    const g1 = guion(OK, 'conv-a');
    await turno(g1, { ultimaImagen: ultima(DENTRO) }, 'sacale las alas');
    check('con la última del hilo, «sacale las alas» lo agrega', g1.llamadas[0].includes(RECORDATORIO) && g1.llamadas[0].includes('imagen-desde-anterior:'));
    const g2 = guion(OK, 'conv-a');
    await turno(g2, { ultimaImagen: () => null }, 'sacale las alas');
    check('sin imagen de la que partir, no', !g2.llamadas[0].includes(RECORDATORIO));
    const g3 = guion(OK, 'conv-a');
    await turno(g3, { ultimaImagen: ultima(DENTRO) }, 'qué linda te quedó');
    check('con la base pero sin verbo de cambio, no', !g3.llamadas[0].includes(RECORDATORIO));
    const g4 = guion(OK, 'conv-a');
    await turno(g4, { ultimaImagen: () => null, imagen: { ruta: foto, segura: true, origen: 'marcada' } }, 'ponele un sombrero');
    check('con una foto en el turno, «ponele un sombrero» lo agrega', g4.llamadas[0].includes(RECORDATORIO));
    const g5 = guion(OK, 'conv-a');
    await turno(g5, { ultimaImagen: ultima(DENTRO) }, 'otra parecida');
    check('lo de antes sigue: «otra parecida» con usar_ultima', g5.llamadas[0].includes(RECORDATORIO));
    // La última del hilo es de afuera: `pideEnEste` no cambia, así que «cambiale…» ni la ofrece ni la recuerda.
    hilos.registrarTurno('alya', { conversationId: 'conv-b' });
    const g6 = guion(OK, 'conv-b');
    const ex = await turno(g6, { ultimaImagen: ultima(FUERA) }, 'cambiale el faro');
    check('una base de afuera: ni se ofrece ni se recuerda', !g6.llamadas[0].includes('imagen-desde-anterior:') && !g6.llamadas[0].includes(RECORDATORIO), JSON.stringify({ rechazo: ex.imagenRechazo, ofrece: g6.llamadas[0].includes('imagen-desde-anterior:'), recuerda: g6.llamadas[0].includes(RECORDATORIO), afuera: g6.llamadas[0].includes('En este hilo no podés hacer imágenes') }));
  });

  // Las carpetas temporales no quedan en TEMP.
  for (const d of [raiz, home]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
  report();
}

main().catch((err) => { try { fs.rmSync(raiz, { recursive: true, force: true }); } catch {} console.error(err); process.exit(1); });
