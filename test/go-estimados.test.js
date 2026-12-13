/**
 * Lo que rinde cada modelo de OpenCode Go (`go-estimados.js`) y cómo llega a la terminal:
 *
 *   - cada modelo de la tabla trae `pedidos5h` y `gratis`; los demás del catálogo van en `otrosModelos`, en orden;
 *   - sin el catálogo vivo, la lista sale de las estimaciones; un id sin estimación sale igual, sin número;
 *   - la proyección v2 deja pasar solo esos campos, y nunca una fuente que no sea de opencode.ai.
 */
const path = require('node:path');

const { check, group, report } = require('./lib/assert');
const MCP = path.join(__dirname, '..', 'mcp-server');
const M = (f) => require(path.join(MCP, 'motores', f));
const est = M('go-estimados.js');
const niveles = M('niveles.js');
const motores = M('index.js');
const proy = M('proyeccion.js');

async function main() {
  await group('la tabla de estimaciones', async () => {
    check('los modelos de MODELOS_GO tienen estimación', Object.keys(niveles.MODELOS_GO).every((id) => est.estimadoDe(id).nombre));
    check('DeepSeek V4.1 Flash: 43 300 cada 5 h', est.estimadoDe('deepseek-v4.1-flash').pedidos5h === 43300);
    check('beam-contributor: gratis, sin número, grupo Gratis', est.estimadoDe('beam-contributor').gratis && est.estimadoDe('beam-contributor').pedidos5h === null && est.estimadoDe('beam-contributor').grupo === 'gratis');
    check('un id desconocido: sin nombre ni número, Sin estimación',
      JSON.stringify(est.estimadoDe('nuevo-1')) === JSON.stringify({ id: 'nuevo-1', nombre: null, pedidos5h: null, gratis: false, grupo: 'sin-estimacion', notas: [] }));
    // FEAT-247 (D8) — Los pedidos de hoy, reescalados por el tope en vivo (el caso real de GLM-5.3: 6600 × 200/500 = 2640).
    check('GLM-5.3: 2640 con el tope de la Console (200 US$)', est.estimadoDe('glm-5.3').pedidos5h === 2640 && est.estimadoDe('glm-5.3').grupo === 'medio');
    const promo = est.estimadoDe('glm-5.3', { tope: 500, precio: { entrada: 1.4, salida: 4.4 } });
    check('una promoción que sube el tope reescala y lo dice', promo.pedidos5h === 6600 && promo.grupo === 'rinde-mucho' && /200 → 500 US\$/.test(promo.notas.join()), JSON.stringify(promo));
    const caro = est.estimadoDe('glm-5.3', { tope: 200, precio: { entrada: 2, salida: 6 } });
    check('otro precio: no reescala, avisa', caro.pedidos5h === 2640 && /precio cambió/.test(caro.notas.join()), JSON.stringify(caro));
    check('los grupos, en orden: Gratis primero (aunque no tenga pedidos)', [est.grupoDe({ gratis: true, pedidos5h: null }), est.grupoDe({ pedidos5h: 3000 }), est.grupoDe({ pedidos5h: 2999 }), est.grupoDe({ pedidos5h: 500 }), est.grupoDe({ pedidos5h: 499 }), est.grupoDe({ pedidos5h: null })].join() === 'gratis,rinde-mucho,medio,medio,caro,sin-estimacion');
    check('barato es Gratis o Rinde mucho', est.esBarato('gratis') && est.esBarato('rinde-mucho') && !est.esBarato('medio') && !est.esBarato('caro') && !est.esBarato('sin-estimacion'));
    check('un precio 0/0 en vivo es gratis aunque no esté en la tabla', est.estimadoDe('nuevo-2', { tope: null, precio: { entrada: 0, salida: 0 } }).grupo === 'gratis');
    check('la fecha tiene forma de día', /^\d{4}-\d{2}-\d{2}$/.test(est.FECHA));
  });

  await group('otrosModelos', async () => {
    const enTabla = Object.keys(niveles.MODELOS_GO);
    const otros = est.otrosModelos(['kimi-k3', 'glm-5.3', 'beam-contributor', 'mimo-v2.6-flash', 'nuevo-1', 'kimi-k3'], enTabla);
    check('saca los de la tabla y repite una sola vez', otros.map((m) => m.id).join() === 'beam-contributor,mimo-v2.6-flash,kimi-k3,nuevo-1', otros.map((m) => m.id).join());
    // FEAT-247 (D2, R3 F7) — Con fichas: solo los de chat, con su motivo.
    const conFichas = est.otrosModelos([{ id: 'grok-4.7', tipo: 'chat' }, { id: 'jev-1.14', tipo: 'decision' }, { id: 'text-embedding-3-small', tipo: 'embedding' }], enTabla, { motivos: { 'grok-4.7': 'habla la API Responses: todavía no' } });
    check('decision y embedding, a ningún lado; el de chat con su motivo', conFichas.length === 1 && conFichas[0].id === 'grok-4.7' && /Responses/.test(conFichas[0].motivo));
    const sinCatalogo = est.otrosModelos(null, enTabla);
    check('sin catálogo: los de las estimaciones, sin los de la tabla',
      sinCatalogo.length === Object.keys(est.ESTIMADOS).length - enTabla.length && !sinCatalogo.some((m) => enTabla.includes(m.id)));
  });

  await group('estadoDeMotores', async () => {
    const estados = await motores.estadoDeMotores({
      config: null, modoManual: true,
      dependencias: { leerKey: async () => ({ key: null }), catalogoGo: () => ({ ok: true, ids: ['deepseek-v4.1-flash', 'glm-5.3', 'kimi-k3', 'deepseek-v4-pro'] }) }
    });
    const go = estados.find((e) => e.id === 'opencode-go');
    check('los de la tabla traen pedidos5h (los de hoy)', go.modelos.find((m) => m.modelo === 'glm-5.3').pedidos5h === 2640);
    check('otrosModelos del catálogo, de más a menos', go.otrosModelos.map((m) => m.id).join() === 'deepseek-v4-pro,kimi-k3', JSON.stringify(go.otrosModelos));
    check('estimados con fecha y fuente', go.estimados.fecha === est.FECHA && go.estimados.fuente === est.FUENTE);
    check('los otros motores no los traen', estados.filter((e) => e.id !== 'opencode-go').every((e) => e.otrosModelos === undefined));
    const v2 = proy.motorV2(go);
    check('v2: modelos con pedidos5h y gratis', v2.modelos.every((m) => 'pedidos5h' in m && typeof m.gratis === 'boolean'));
    check('v2: otrosModelos con sus campos (FEAT-247 suma grupo, notas y motivo)', v2.otrosModelos.every((m) => Object.keys(m).join() === 'id,nombre,pedidos5h,gratis,grupo,notas,motivo'));
    check('v2: otro motor sale con lista vacía y sin estimados', (() => { const a = proy.motorV2(estados.find((e) => e.id === 'deepseek')); return a.otrosModelos.length === 0 && a.estimados === null; })());
  });

  await group('la proyección filtra', async () => {
    const v2 = proy.motorV2({
      id: 'opencode-go', disponible: true,
      otrosModelos: [{ id: 'x', nombre: 'X', pedidos5h: '12', gratis: 1, ruta: 'C:\\secreto' }, { nombre: 'sin id' }],
      estimados: { fecha: 'ayer', fuente: 'https://otro.example/go' }
    });
    check('un número como texto no pasa', v2.otrosModelos[0].pedidos5h === null && v2.otrosModelos[0].gratis === true);
    check('sin id, afuera', v2.otrosModelos.length === 1);
    check('campos de más, afuera', !JSON.stringify(v2).includes('secreto'));
    check('fecha y fuente inválidas, null', v2.estimados.fecha === null && v2.estimados.fuente === null);
  });

  process.exit(report() ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
