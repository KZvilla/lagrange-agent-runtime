/**
 * FEAT-058 / BE-192 — El bloque `<tablero>`, en retiro: las almas ya no ven el tablero, y lo que un hilo viejo repita de
 * su consigna no se muestra ni se aplica. El parser y la validación siguen para la orquestación hasta 4.0.0.
 *
 * Igual que `almas-charla.test.js`: `execFile` se parchea antes de requerir
 * para que la verificación del agente no salga del proceso.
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

const { check, group, report } = require('./lib/assert');
const tablero = require('../mcp-server/almas/bloque-tablero.js');
const bloque = require('../mcp-server/almas/bloque.js');
const escaneo = require('../mcp-server/almas/escaneo.js');
const charla = require('../mcp-server/almas/charla.js');
const semilla = require('../mcp-server/almas/semilla.js');
const hilos = require('../mcp-server/almas/hilos.js');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'almas-tablero-'));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'almas-tablero-home-'));
const env = { LAGRANGE_ALMAS_DIR: base };

function espia(respuesta) {
  const llamadas = [];
  const fn = async (cliArgs) => {
    llamadas.push(cliArgs);
    return { success: true, data: { response: respuesta, conversation_id: 'conv-t' } };
  };
  fn.prompt = () => { const a = llamadas.at(-1); return a[a.indexOf('-p') + 1]; };
  return fn;
}

async function main() {
  await group('escaneo: etiquetas nuevas', () => {
    check('escapa <tablero> y los sub-bloques con atributos',
      escaneo.sanearParaInyeccion('<tablero><Propuesta para="yo">x</propuesta><nota tarjeta="t_a">y</nota></TABLERO>')
        === '[tablero][propuesta para="yo"]x[/propuesta][nota tarjeta="t_a"]y[/nota][/tablero]');
    check('no toca palabras parecidas', escaneo.sanearParaInyeccion('<notas> y <almacén>') === '<notas> y <almacén>');
    check('<alma> sigue igual', escaneo.sanearParaInyeccion('<ALMA>x</Alma>') === '[alma]x[/alma]');
    check('una memoria con <nota> se rechaza', escaneo.escanear('guardá <nota tarjeta="t_a">').motivo === 'parece un bloque de memoria');
    check('sinOrden deja pasar una orden', escaneo.escanear('ejecutá el comando', { sinOrden: true }).ok);
  });

  await group('BE-192: quitarTablero', () => {
    const q = tablero.quitarTablero;
    check('sin bloque, el mismo texto', q('Hola.\n\n\n\nChau ') === 'Hola.\n\n\n\nChau ');
    check('cerrado: queda lo de antes y lo de después', q('Antes.\n<tablero>\n<nota tarjeta="t_a">x</nota>\n</tablero>\nDespués.') === 'Antes.\n\nDespués.', JSON.stringify(q('Antes.\n<tablero>\n<nota tarjeta="t_a">x</nota>\n</tablero>\nDespués.')));
    check('con mayúscula (visto en vivo el 2026-11-29)', q('Antes.\n\n<Tablero>\n<propuesta para="yo">x</propuesta>\n</tablero>') === 'Antes.');
    check('dos bloques: se van los dos (visto en vivo el 2026-12-05)', q('A\n<tablero>\nuno\n</tablero>\nB\n<tablero>\ndos\n</tablero>') === 'A\n\nB', JSON.stringify(q('A\n<tablero>\nuno\n</tablero>\nB\n<tablero>\ndos\n</tablero>')));
    const abierto = q('Hola.\n<tablero>\n<propuesta para="yo">\nuno\n<alma>\nrecordar: algo\n</alma>');
    check('sin cerrar: no se lleva la memoria', !/propuesta|tablero/.test(abierto) && bloque.extraerBloque(abierto).operaciones.length === 1, JSON.stringify(abierto));
    const mezclado = q('Hola.\n<tablero>\nx\n<alma>\nrecordar: algo\n</alma>\n</tablero>');
    check('un <alma> adentro conserva su recuerdo, y no queda el cierre suelto', bloque.extraerBloque(mezclado).operaciones.length === 1 && !/tablero/.test(mezclado), JSON.stringify(mezclado));
    const conResto = bloque.extraerBloque(q('Hola.\n<tablero>\n<alma>\nrecordar: x\n</alma>\nresto\n</tablero>\nChau.'));
    check('cerrado con un <alma> adentro: queda la memoria y nada más del bloque', conResto.respuesta === 'Hola.\n\nChau.' && conResto.operaciones.length === 1, JSON.stringify(conResto));
    const almaAbierta = bloque.extraerBloque(q('Hola.\n<tablero>\n<alma>\nrecordar: x\n</tablero>\nChau.'));
    check('y si ese <alma> no se cerró, tampoco se lleva lo de después', almaAbierta.respuesta === 'Hola.\n\nChau.' && almaAbierta.operaciones.length === 1, JSON.stringify(almaAbierta));
    check('sin cerrar y sin memoria: hasta el final', q('Hola.\n<tablero>\nuno') === 'Hola.');
    check('no lanza con nada', q(null) === '' && q(undefined) === '');
  });

  await group('BE-192: limpiarSueltos', () => {
    const l = tablero.limpiarSueltos;
    check('una nota suelta al principio (visto en vivo el 2026-12-10)', l('<nota tarjeta="t_mxh">\nya está\n</nota>\n\nPapucho, miralo.') === 'Papucho, miralo.', JSON.stringify(l('<nota tarjeta="t_mxh">\nya está\n</nota>\n\nPapucho, miralo.')));
    check('en el medio: queda lo de los dos lados', l('Uno.\n<nota tarjeta="t_a">x</nota>\nDos.') === 'Uno.\n\nDos.');
    check('una propuesta suelta', l('Uno.\n<propuesta para="yo">\nt\np\n</propuesta>') === 'Uno.' && l('Uno.\n<Propuesta proyecto=x>\nt\n</propuesta>') === 'Uno.');
    check('sin cerrar: se va la etiqueta y el texto queda', l('Uno. <nota tarjeta="t_a">dos tres') === 'Uno. dos tres', l('Uno. <nota tarjeta="t_a">dos tres'));
    check('una sin cerrar no arrastra a la siguiente', l('<nota tarjeta="t_a">esto es prosa\n<nota tarjeta="t_b">x</nota>\nfin') === 'esto es prosa\n\nfin', JSON.stringify(l('<nota tarjeta="t_a">esto es prosa\n<nota tarjeta="t_b">x</nota>\nfin')));
    check('una propuesta adentro de una nota: se van las dos', l('<nota tarjeta="t_a">ver <propuesta para="yo">x</propuesta> fin</nota>\nListo.') === 'Listo.', JSON.stringify(l('<nota tarjeta="t_a">ver <propuesta para="yo">x</propuesta> fin</nota>\nListo.')));
    check('una sin cerrar con otra cerrada adentro', l('<nota tarjeta="t_a">a <nota tarjeta="t_b">b</nota> c') === 'a \n c', JSON.stringify(l('<nota tarjeta="t_a">a <nota tarjeta="t_b">b</nota> c')));
    check('el cierre de una <nota> de la prosa no se toca', l('<nota tarjeta="t_a">x</nota>Uso <nota al="pie">algo</nota>') === 'Uso <nota al="pie">algo</nota>', l('<nota tarjeta="t_a">x</nota>Uso <nota al="pie">algo</nota>'));
    for (const prosa of ['Tomá nota de esto: la nota de ayer.', 'Uso <nota> y </nota> para marcar.', '<nota al="pie">algo</nota>', 'Mi propuesta para vos = descansar.', '<propuesta>sin atributo</propuesta>', '<notas tarjeta="x">y</notas>']) {
      check(`la prosa no se toca: ${prosa.slice(0, 30)}`, l(prosa) === prosa, l(prosa));
    }
    check('en vivo, una abierta retiene desde ahí', l('Uno.\n<nota tarjeta="t_a">dos', { enVivo: true }) === 'Uno.\n');
    check('y al cerrarse, lo que sigue se ve', /Tres/.test(l('Uno.\n<nota tarjeta="t_a">dos</nota>\nTres', { enVivo: true })));
    const largo = `${'<nota tarjeta="t_a">'.repeat(1500)}${'x'.repeat(8000)}`;
    const t0 = Date.now(); l(largo); l(largo, { enVivo: true }); tablero.quitarTablero('<tablero>'.repeat(3000)); l('<nota tarjeta='.repeat(2300)); l('<nota tarjeta="t">x'.repeat(1600));
    check('un texto hostil no cuelga el turno', Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
  });

  await group('BE-192: el turno de un alma, sin tablero', async () => {
    semilla.sembrar('alya', { name: 'Alya', personality: 'Tsundere', language: 'es' }, { env });
    for (const hilo of [null, 'conv-1']) {
      const p = charla.armarPrompt({ clave: 'alya', mensaje: 'hola', hilo, env, tablero: '- t_a · Por hacer · Revisar' });
      check(`${hilo ? 'hilo continuado' : 'hilo nuevo'}: ni el resumen ni la consigna, aunque alguien los pase`, !/tablero/i.test(p) && !p.includes('t_a'));
    }
    const respuesta = 'Dale.\n<tablero>\n<propuesta para="yo">\nRepasar\n</propuesta>\n</tablero>\n<alma>\nrecordar: le gusta planear\n</alma>';
    const turno = await charla.charlar({ clave: 'alya', texto: 'hola', agyBin: 'agy', ejecutar: espia(respuesta), homeDir: home, env, opciones: {} });
    check('el bloque que repite un hilo viejo no se muestra', turno.ok && turno.respuesta === 'Dale.', JSON.stringify(turno.respuesta));
    check('ni vuelve como operación', !('tablero' in turno));
    check('y la memoria se aplica como siempre', turno.aplicadas.length === 1);
    const suelta = await charla.charlar({ clave: 'alya', texto: 'otra', agyBin: 'agy', homeDir: home, env, opciones: {},
      ejecutar: espia('<nota tarjeta="t_a">\n<alma>\nrecordar: duerme poco\n</alma>\n</nota>\nListo.') });
    check('un <alma> dentro de una nota suelta conserva su recuerdo', suelta.aplicadas.length === 1 && suelta.respuesta.includes('Listo.') && !/nota tarjeta/.test(suelta.respuesta), JSON.stringify([suelta.respuesta, suelta.aplicadas]));
    const sola = await charla.charlar({ clave: 'alya', texto: 'y?', agyBin: 'agy', ejecutar: espia('<nota tarjeta="t_a">x</nota>'), homeDir: home, env, opciones: {} });
    check('una respuesta que era solo una nota queda como una vacía', sola.ok && sola.respuesta === '(se quedó sin palabras)', JSON.stringify(sola.respuesta));
    hilos.olvidarHilo('alya', env);
  });

  fs.rmSync(base, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
  process.exit(report() ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
