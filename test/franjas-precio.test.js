/**
 * 3.3.0 — Las franjas de precio del catálogo de Go (`franjas-precio.js`) y cómo llegan a la terminal:
 *
 *   - la forma de `cost.multipliers` (días y horas UTC, `any`/`all`) se normaliza; una clave desconocida descarta la regla;
 *   - `estado` da el factor de ahora, hasta cuándo dura y la próxima franja;
 *   - el catálogo de `modelosServidos` las guarda por modelo, `estadoDeMotores` las pone en cada modelo de la tabla
 *     como `franja`, y la proyección v2 solo deja pasar factor, fechas ISO y la próxima.
 */
const path = require('node:path');

const { check, group, report } = require('./lib/assert');
const MCP = path.join(__dirname, '..', 'mcp-server');
const M = (f) => require(path.join(MCP, 'motores', f));
const fr = M('franjas-precio.js');
const motores = M('index.js');
const proy = M('proyeccion.js');
const goEj = M('opencode-go-ejecutar.js');

// Tal cual lo trae `GET /openai/v1/models` para deepseek-v4.1-flash (leído el 2026-12-03).
const DEEPSEEK = [{
  when: {
    utc_days: { in: ['mon', 'tue', 'wed', 'thu', 'fri'] },
    any: [
      { all: [{ utc_hours: { gte: '01:00' } }, { utc_hours: { lt: '04:00' } }] },
      { all: [{ utc_hours: { gte: '06:00' } }, { utc_hours: { lt: '10:00' } }] }
    ]
  },
  factor: 2
}];

async function main() {
  await group('normalizar', async () => {
    const r = fr.normalizar(DEEPSEEK);
    check('la regla de DeepSeek se entiende', r.length === 1 && r[0].factor === 2 && r[0].cuando.dias.length === 5 && r[0].cuando.any.length === 2);
    check('sin multipliers, ninguna', fr.normalizar(undefined).length === 0 && fr.normalizar([]).length === 0);
    check('una clave desconocida descarta la regla', fr.normalizar([{ when: { local_hours: { gte: '01:00' } }, factor: 2 }]).length === 0);
    check('un día desconocido, también', fr.normalizar([{ when: { utc_days: { in: ['lun'] } }, factor: 2 }]).length === 0);
    check('una hora mal escrita, también', fr.normalizar([{ when: { utc_hours: { gte: '1:00' } }, factor: 2 }]).length === 0);
    check('factor 1 o inválido, afuera', fr.normalizar([{ when: { utc_days: { in: ['mon'] } }, factor: 1 }, { when: { utc_days: { in: ['mon'] } }, factor: 'x' }]).length === 0);
    check('la que se entiende queda aunque otra no', fr.normalizar([{ when: { raro: 1 }, factor: 3 }, ...DEEPSEEK]).length === 1);
  });

  await group('estado', async () => {
    const r = fr.normalizar(DEEPSEEK);
    // Miércoles 2026-12-02.
    const caro = fr.estado(r, '2026-12-02T07:30:00Z');
    check('miércoles 07:30 UTC: doble, hasta las 10:00', caro.factor === 2 && caro.hasta === '2026-12-02T10:00:00.000Z', JSON.stringify(caro));
    check('la próxima: el jueves a la 01:00', caro.proxima && caro.proxima.desde === '2026-12-03T01:00:00.000Z' && caro.proxima.hasta === '2026-12-03T04:00:00.000Z' && caro.proxima.factor === 2, JSON.stringify(caro.proxima));
    const normal = fr.estado(r, '2026-12-02T22:00:00Z');
    check('miércoles 22:00: normal, hasta la 01:00 del jueves', normal.factor === 1 && normal.hasta === '2026-12-03T01:00:00.000Z' && normal.proxima.desde === normal.hasta);
    check('el borde: 04:00 ya es normal', fr.factorEn(r, new Date('2026-12-02T04:00:00Z')) === 1 && fr.factorEn(r, new Date('2026-12-02T03:59:00Z')) === 2);
    const viernes = fr.estado(r, '2026-12-04T11:00:00Z');
    check('viernes 11:00: la próxima es el lunes', viernes.factor === 1 && viernes.proxima.desde === '2026-12-07T01:00:00.000Z', JSON.stringify(viernes));
    check('el sábado no hay doble', fr.factorEn(r, new Date('2026-12-05T07:00:00Z')) === 1);
    check('sin reglas, null', fr.estado([], new Date()) === null);
    const siempre = fr.estado(fr.normalizar([{ when: { utc_days: { in: fr.DIAS } }, factor: 3 }]), '2026-12-02T00:00:00Z');
    check('una regla que no termina: hasta y próxima en null', siempre.factor === 3 && siempre.hasta === null && siempre.proxima === null);
  });

  await group('el catálogo guarda las franjas por modelo', async () => {
    goEj.olvidarModelos();
    const datos = [{ id: 'deepseek-v4.1-flash', cost: { multipliers: DEEPSEEK } }, { id: 'glm-5.3', cost: { text: {} } }, { id: 'raro', cost: { multipliers: [{ when: { x: 1 }, factor: 2 }] } }];
    const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: datos }) });
    const cat = await goEj.modelosServidos({ leer: async () => ({ key: 'k-de-prueba' }), fetchImpl, ahora: 1 });
    check('ids como siempre', cat.ok && cat.ids.join() === 'deepseek-v4.1-flash,glm-5.3,raro');
    check('franjas solo de los que declaran una que se entiende', Object.keys(cat.franjas).join() === 'deepseek-v4.1-flash' && cat.franjas['deepseek-v4.1-flash'][0].factor === 2);
    goEj.olvidarModelos();
  });

  await group('estadoDeMotores y la proyección v2', async () => {
    const reglas = fr.normalizar(DEEPSEEK);
    const estados = await motores.estadoDeMotores({
      config: null, modoManual: true,
      dependencias: { leerKey: async () => ({ key: null }), ahora: '2026-12-02T07:30:00Z', catalogoGo: () => ({ ok: true, ids: ['deepseek-v4.1-flash', 'glm-5.3'], franjas: { 'deepseek-v4.1-flash': reglas } }) }
    });
    const go = estados.find((e) => e.id === 'opencode-go');
    const ds = go.modelos.find((m) => m.modelo === 'deepseek-v4.1-flash');
    check('deepseek trae su franja: doble ahora', ds.franja && ds.franja.factor === 2 && ds.franja.hasta === '2026-12-02T10:00:00.000Z', JSON.stringify(ds.franja));
    check('glm no declara ninguna: null', go.modelos.find((m) => m.modelo === 'glm-5.3').franja === null);
    const sinCat = await motores.estadoDeMotores({ config: null, modoManual: true, dependencias: { leerKey: async () => ({ key: null }), catalogoGo: () => null } });
    check('sin catálogo: null', sinCat.find((e) => e.id === 'opencode-go').modelos.every((m) => m.franja === null));
    const v2 = proy.motorV2(go);
    const dsV2 = v2.modelos.find((m) => m.modelo === 'deepseek-v4.1-flash');
    check('v2: la franja pasa', dsV2.franja.factor === 2 && dsV2.franja.hasta === '2026-12-02T10:00:00.000Z' && dsV2.franja.proxima.factor === 2);
    const sucio = proy.modeloV2({ modelo: 'x', franja: { factor: '2', hasta: 'mañana' } });
    check('v2: un factor como texto no pasa', sucio.franja === null);
    const mitad = proy.modeloV2({ modelo: 'x', franja: { factor: 2, hasta: 'mañana', proxima: { desde: 'luego', factor: 2 }, ruta: 'C:\\secreto' } });
    check('v2: fechas que no son ISO, null; campos de más, afuera', mitad.franja.factor === 2 && mitad.franja.hasta === null && mitad.franja.proxima === null && !JSON.stringify(mitad).includes('secreto'));
  });

  process.exit(report() ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
