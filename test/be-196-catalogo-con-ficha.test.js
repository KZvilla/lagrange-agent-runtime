/**
 * BE-196 — El `catalogo` de `GET motores` (v2) toma lo que sabe de cada modelo de la ficha de su motor
 * (`motores[].modelos`): una sola fuente de verdad. Antes, un modelo de Go salía con `gratis: false`, `traducido: false` y
 * sin nombre, aunque la ficha dijera lo contrario. El catálogo sigue decidiendo qué modelos se pueden elegir.
 */
const { check, group, report } = require('./lib/assert.js');
const { motoresV2 } = require('../mcp-server/motores/proyeccion.js');

const fichaEmber = {
  modelo: 'muse-ember-1.1-free', admite: true, niveles: ['low', 'high'], implicito: null,
  perfiles: { 'sin-tools': 'sondeado' }, sonda: { 'sin-tools': 'vigente' },
  pedidos5h: null, gratis: true, nombre: 'Muse Ember 1.1 Free', grupo: 'gratis', notas: [],
  declara: { vision: true, herramientas: true }, contexto: 1048576, precio: { entrada: 0, salida: 0 },
  entrena: false, zdr: false, derivado: true, traducido: true, apiReal: 'responses'
};
const fichaContrib = { modelo: 'beam-contributor', admite: true, niveles: [], entrena: true, derivado: true, nombre: 'Beam' };

const vista = {
  ok: true,
  motores: [
    { id: 'opencode-go', disponible: true, modelos: [fichaEmber, fichaContrib] },
    { id: 'deepseek', disponible: true, modelos: [{ modelo: 'deepseek-flash', admite: true, niveles: ['low'] }] }
  ],
  catalogo: [
    { motor: 'opencode-go', cupo: true, modelos: [
      { modelo: 'muse-ember-1.1-free', admite: true, niveles: ['low', 'high'], implicito: null },
      { modelo: 'escrito-a-mano', admite: false, niveles: [], implicito: null }
    ] },
    { motor: 'deepseek', cupo: false, modelos: [{ modelo: 'deepseek-flash', admite: true, niveles: ['low'], implicito: null }] },
    { motor: 'claude', cupo: true, modelos: [{ modelo: 'sonnet', admite: true, niveles: ['low'], implicito: null }] }
  ]
};

group('el catálogo toma la ficha del motor', () => {
  const r = motoresV2(vista);
  const go = r.catalogo.find((c) => c.motor === 'opencode-go');
  const ember = go.modelos.find((m) => m.modelo === 'muse-ember-1.1-free');
  const deFicha = r.motores.find((m) => m.id === 'opencode-go').modelos.find((m) => m.modelo === 'muse-ember-1.1-free');
  check('Ember: gratis, traducido, vía Responses y con nombre', ember.gratis === true && ember.traducido === true && ember.apiReal === 'responses' && ember.nombre === 'Muse Ember 1.1 Free' && ember.grupo === 'gratis');
  check('Ember: derivado, con su contexto y su sonda', ember.derivado === true && ember.contexto === 1048576 && ember.sonda['sin-tools'] === 'vigente');
  check('igual que en la ficha, campo por campo', JSON.stringify(ember) === JSON.stringify(deFicha));
  check('qué se elige lo decide el catálogo: el que filtra una casilla no aparece', !go.modelos.some((m) => m.modelo === 'beam-contributor'));
  check('el orden y la cantidad del catálogo no cambian', go.modelos.map((m) => m.modelo).join() === 'muse-ember-1.1-free,escrito-a-mano');
  const mano = go.modelos.find((m) => m.modelo === 'escrito-a-mano');
  check('sin ficha, queda como estaba (sin inventar datos)', mano.gratis === false && mano.nombre === null && mano.traducido === false && mano.admite === false);
  const ds = r.catalogo.find((c) => c.motor === 'deepseek').modelos[0];
  check('otro motor: mismos niveles que antes', ds.admite === true && ds.niveles.join() === 'low' && ds.cupo === undefined);
  const cl = r.catalogo.find((c) => c.motor === 'claude').modelos[0];
  check('motor sin estado: queda como estaba', cl.modelo === 'sonnet' && cl.admite === true && cl.gratis === false);
  check('el cupo de cada fila sigue', go.cupo === true && r.catalogo.find((c) => c.motor === 'deepseek').cupo === false);
});

group('lo del catálogo manda sobre la ficha en lo que trae (niveles del selector)', () => {
  const v2 = JSON.parse(JSON.stringify(vista));
  v2.catalogo[0].modelos[0].niveles = ['low'];
  const ember = motoresV2(v2).catalogo[0].modelos[0];
  check('niveles del catálogo', ember.niveles.join() === 'low');
  check('y el resto, de la ficha', ember.gratis === true && ember.traducido === true);
});

group('entradas raras no rompen', () => {
  check('sin motores', motoresV2({ catalogo: vista.catalogo }).catalogo[0].modelos[0].gratis === false);
  check('motores no es lista', motoresV2({ motores: 'x', catalogo: vista.catalogo }).catalogo.length === 3);
  check('un modelo nulo en el catálogo', motoresV2({ motores: vista.motores, catalogo: [{ motor: 'opencode-go', modelos: [null] }] }).catalogo[0].modelos[0].modelo === null);
  check('una ficha sin modelos', motoresV2({ motores: [{ id: 'opencode-go' }], catalogo: vista.catalogo }).catalogo[0].modelos[0].gratis === false);
});

report();
