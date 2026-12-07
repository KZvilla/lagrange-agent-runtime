/**
 * BE-190 — El clasificador decide por el cambio que trae el pedido del asistente, aunque el mensaje del usuario hable de la
 * charla («repite», «no llegó»). La #159: «falto bloquee, repite» con la cinta azul en el pedido fue a variación medio.
 * El plan: lagrange-desktop `docs/future-implementations/be-190-clasificador-pedido-con-cambio.md`.
 *
 * Sin red: la visión se inyecta.
 */
const { check, group, report } = require('./lib/assert');
const K = require('../mcp-server/imagenes/clasificador.js');

const LINEA = 'Si el pedido del asistente trae un cambio, decide ese cambio, aunque el mensaje diga «otra vez», «repetí», «no salió» o «no llegó»: eso habla de un pedido que no se hizo, no rechaza una imagen.';
const REGLA_OTRA = '«otra», «otra vez» o «repetila» sin ningún cambio pedido son variacion leve';

async function main() {
  await group('La línea, en las dos consignas', () => {
    for (const [nombre, c] of [['CONSIGNA', K.CONSIGNA], ['CONSIGNA_QWEN', K.CONSIGNA_QWEN]]) {
      const l = c.split('\n');
      const i = l.findIndex((x) => x.startsWith(REGLA_OTRA));
      check(`${nombre}: justo después de la regla de «otra vez»`, i >= 0 && l[i + 1] === LINEA, String(i));
      check(`${nombre}: una sola vez`, l.filter((x) => x === LINEA).length === 1);
      check(`${nombre}: la regla de «otra vez» no cambió`, l[i].includes('salvo que el usuario rechace la imagen («no me convence», «no me gusta», «probá de nuevo»): ahí es variacion medio'));
    }
  });

  await group('Lo que recibe el modelo en el caso de la #159', async () => {
    for (const retoque of ['otro', 'qwen']) {
      const vistos = [];
      const vision = { llamar: async (o) => { vistos.push(o); return { ok: true, texto: '{"caso": "retoque", "cambio": "", "motivo": "la cinta"}' }; } };
      const r = await K.clasificar({
        mensaje: 'falto bloquee, repite', pedido: 'cambiar la cinta del pelo, de roja a azul', foto: { ruta: 'x.png', descripcion: null }, base: 'fija', retoque, vision
      });
      const o = vistos[0] || {};
      check(`${retoque}: la línea va en sistema`, typeof o.sistema === 'string' && o.sistema.includes(LINEA));
      check(`${retoque}: el mensaje y el pedido van como datos, y la foto sin descripción`, o.partes && o.partes.texto === 'Mensaje del usuario: falto bloquee, repite\nPedido del asistente: cambiar la cinta del pelo, de roja a azul\nFoto de partida (el asistente parte de ella): (sin descripción)', o.partes && o.partes.texto);
      check(`${retoque}: devuelve lo que eligió`, r && r.caso === 'retoque', JSON.stringify(r));
    }
  });

  report();
}

main().catch((err) => { console.error(err); process.exit(1); });
