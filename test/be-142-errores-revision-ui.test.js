/**
 * BE-142 — Errores de la revisión de UI posterior a BE-141: el «⋮» y «Mover a…» arman sus ítems al abrirse (la
 * tarjeta no se redibuja cuando entra otra), el menú se abre hacia arriba si abajo no entra y sin desplazar la
 * página, Esc devuelve el foco al disparador, el selector de meta no queda en blanco con una meta borrada, el menú
 * contextual de Tuberías devuelve el foco y Reconstruir imagen no ofrece por defecto la versión que va a fallar.
 */
const fs = require('fs');
const path = require('path');
const { check, group, report } = require('./lib/assert');

const UI = path.join(__dirname, '..', 'telegram-bridge', 'web', 'public', 'ui');
const leer = (rel) => fs.readFileSync(path.join(UI, rel), 'utf8').replace(/\r\n/g, '\n');
const corte = (s, desde, hasta = '\n}\n') => { const i = s.indexOf(desde); return s.slice(i, s.indexOf(hasta, i) + hasta.length); };
const comp = leer('comp-base.js');
const vista = leer('vista-tablero.js');
const css = leer('../app.css');

group('MenuAcciones', () => {
  const menu = corte(comp, 'export function MenuAcciones(');
  check('acepta items como función y la resuelve al dibujar', menu.includes("const todos = typeof items === 'function' ? items() : items;")
    && menu.includes('if (!todos?.length) return null;') && menu.includes(': sinSeparadoresDeMas(todos).map(item);'));
  check('el foco al primer ítem no desplaza la página', menu.includes('?.focus({ preventScroll: true })'));
  // BE-143 — La lista flota (position: fixed) y MenuAcciones la ubica: arriba del disparador si abajo no entra.
  check('se abre hacia arriba si abajo no entra', menu.includes('if (top + r.height > window.innerHeight - MARGEN_MENU && d.top - r.height - 4 >= MARGEN_MENU) top = d.top - r.height - 4;'));
  check('Esc y elegir devuelven el foco al disparador; el clic afuera no', menu.includes('<button ref=${boton}')
    && menu.includes('if (devolver) boton.current?.focus();') && menu.includes("if (ev.key === 'Escape') { ev.stopPropagation(); cerrar(true); }")
    && menu.includes('if (!raiz.current?.contains(ev.target)) cerrar(); };'));
});

group('Ítems perezosos en el tablero', () => {
  const hacer = corte(vista, 'function TarjetaPorHacer(');
  check('el «⋮» de Por hacer pasa una función', hacer.includes('secundarias = () => [') && hacer.includes('movidasDeHacer(t)'));
  const mover = corte(vista, 'export function MenuMover(');
  check('«Mover a…» también', mover.includes('const items = () => [') && mover.includes('items=${items}'));
});

group('Meta borrada', () => {
  check('el selector muestra «Sin meta» si la meta ya no existe', leer('tablero-metas.js').includes('<select value=${metaPorId(t.metaId) ? t.metaId : \'\'}'));
});

// BE-185 — Sin el menú contextual de Tuberías ni Reconstruir imagen: se retiraron con los lotes en 3.0.0.
group('Tamaño de los módulos', () => {
  for (const f of ['tablero-metas.js', 'tablero-tarjeta.js']) {
    check(`${f} ≤ 210 líneas`, leer(f).split('\n').length <= 210);
  }
});

report();
