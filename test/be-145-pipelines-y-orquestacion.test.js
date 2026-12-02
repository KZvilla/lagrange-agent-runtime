/**
 * BE-145 — Pipelines y Orquestación (revisión de UI posterior a BE-141): Auditar en ámbar, el candado dice qué fija,
 * Terminados con tope, títulos de batch enteros, «Editar una copia…»; una orquestación terminada con barra verde, sin
 * scroll doble ni título repetido, de a una abierta.
 */
const fs = require('fs');
const path = require('path');
const { check, group, report } = require('./lib/assert');

const W = path.join(__dirname, '..', 'telegram-bridge', 'web');
const leer = (rel) => fs.readFileSync(path.join(W, rel), 'utf8').replace(/\r\n/g, '\n');
const css = leer('public/app.css');

// BE-185 — Sin el grupo de Pipelines: la vista se retiró con los lotes en 3.0.0. La isla del grafo se queda por
// Orquestación (su artefacto lo vigila feat-162-f2-grafo).
group('Lo que queda de BE-145 fuera de Pipelines', () => {
  check('un enlace-botón sin subrayado', css.includes('a.boton { text-decoration: none; }'));
  check('el título recortado sigue siendo una sola línea fuera de las listas', css.includes('.recorte { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }'));
});

group('Orquestación', () => {
  const vista = leer('public/ui/vista-orquestacion.js');
  check('barra verde y conversación entera en una terminada', css.includes('.orq-tarjeta.orq-terminada .barra-progreso > span { background: var(--ok); }')
    && css.includes('.orq-tarjeta.orq-terminada .orq-globos { max-height: none; overflow-y: visible; }'));
  check('sin repetir quién y título, solo dentro de la lista', css.includes('details.orq-terminada > .orq-tarjeta > .orq-cabecera > :is(.orq-quien, h2) { display: none; }'));
  check('«n/m pasos» junto a la barra', vista.includes('<span class="tenue orq-cuenta-pasos">${hechos}/${o.pasos.length} pasos</span>'));
  check('de a una abierta', vista.includes('<details class="orq-terminada" name="orq-terminadas">'));
  check('vista-orquestacion.js ≤ 210 líneas', vista.split('\n').length <= 210);
});

report();
