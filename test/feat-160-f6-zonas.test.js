/**
 * FEAT-160 F6 — El detalle reparte sus bloques en zonas según el caso. Los
 * bloques y sus condiciones son los de siempre: acá se verifica que cada uno
 * cae en exactamente una zona y que el CSS define las tres plantillas.
 */
const fs = require('fs');
const path = require('path');
const { check, group, report } = require('./lib/assert');

const PUBLICO = path.join(__dirname, '..', 'telegram-bridge', 'web', 'public');
const vista = fs.readFileSync(path.join(PUBLICO, 'ui', 'vista-tablero.js'), 'utf8').replace(/\r\n/g, '\n');
const css = fs.readFileSync(path.join(PUBLICO, 'app.css'), 'utf8').replace(/\r\n/g, '\n');
const corte = (desde, hasta) => vista.slice(vista.indexOf(desde), vista.indexOf(hasta, vista.indexOf(desde)));

(async () => {
  await group('DetalleTarea: cada bloque en una zona', () => {
    const det = corte('function DetalleTarea(', 'function DetalleFanout(');
    const reparto = det.slice(det.indexOf('<div class=${`detalle-cuerpo ${zonas}'), det.indexOf('<div class="detalle-pie">'));
    const enRama = (rama) => (b) => (rama.match(new RegExp(`\\$\\{${b}\\}`, 'g')) || []).length;
    const [hacer, resto] = reparto.split('\n        : ');
    // BE-144 — Más «Asignar a», arriba del lateral de Por hacer.
    const BLOQUES = ['bEdicion', 'bAsignar', 'bDatos', 'bPedido', 'bPartir', 'bFamilia', 'bActividad', 'bResultado', 'bNotas', 'bHistorial'];
    check('los diez bloques se arman una vez', BLOQUES.every((b) => (det.match(new RegExp(`const ${b} = `, 'g')) || []).length === 1));
    const enHacer = ['bEdicion', 'bAsignar', 'bPartir', 'bFamilia', 'bNotas', 'bHistorial'];
    check('Por hacer: edición, asignar, partir, familia, notas e historial, una vez cada uno', enHacer.every((b) => enRama(hacer)(b) === 1), hacer);
    const enResto = ['bDatos', 'bPedido', 'bActividad', 'bResultado', 'bFamilia', 'bNotas', 'bHistorial'];
    check('El resto: datos, pedido, actividad, resultado, familia, notas e historial, una vez cada uno', enResto.every((b) => enRama(resto)(b) === 1), resto);
    check('la edición ancha en Por hacer; el foco solo si hay actividad o resultado', det.includes("const zonas = porHacer || !foco ? 'zonas-2-lateral' : 'zonas-3';")
      && det.includes('const foco = Boolean(bActividad || bResultado);'));
    check('las condiciones de los bloques no cambiaron', det.includes('const bPartir = porHacer && !t.propuesta ?') && det.includes('const bFamilia = familia ?')
      && det.includes('const bActividad = conActividad ?') && det.includes('const bHistorial = eventos.length ?'));
    // Auditoría (MINOR) — Las condiciones de los otros cinco bloques y los `key` que conservan el estado de la edición.
    check('edición, datos, pedido, resultado y notas: condiciones de siempre', det.includes('const bEdicion = porHacer ? html`<${EdicionPorHacer}')
      && det.includes('const bDatos = porHacer ? null :') && det.includes('const bPedido = porHacer ? null :')
      && det.includes('const bResultado = resultado ?') && det.includes('const bNotas = html`'));
    // BE-185 — Sin FormularioLote (los lotes se retiraron en 3.0.0).
    check('los formularios conservan su key', ['<${EdicionPorHacer} key=${t.id}', '<${FormularioPartir} key=${`p-${t.id}`}', '<${CompositorNota} key=${`n-${t.id}`}'].every((k) => det.includes(k))
      && !det.includes('FormularioLote'));
    check('Zona se declara fuera del componente (si no, Preact desmontaría sus hijos en cada render)', /\nconst Zona = \(\{ children \}\) => /.test(vista) && vista.indexOf('const Zona =') < vista.indexOf('function DetalleTarea('));
    check('el tono del alma sigue en el cuerpo', reparto.includes("${t.sujeto?.tipo === 'alma' ? tono(t.sujeto.clave) : ''}"));
    check('las acciones siguen al pie', det.includes('<div class="detalle-pie"><${AccionesDeDetalle} t=${t} /></div>'));
  });

  await group('Fan-out (BE-185: sin el lote confinado)', () => {
    const fan = corte('function DetalleFanout(', 'function Detalle()');
    check('fan-out: datos a la izquierda, subtareas en la zona ancha', fan.includes('<div class="detalle-cuerpo zonas-2"><div class="zona">') && /<div class="zona"><div class="detalle-bloque"><\$\{Titulo\}>Subtareas/.test(fan));
    check('sin el detalle del lote confinado', !vista.includes('function DetalleLoteConfinado(') && !vista.includes('Ver en Pipelines'));
  });

  await group('CSS', () => {
    check('tres plantillas', css.includes('.detalle-cuerpo.zonas-3 { grid-template-columns: minmax(240px, 1fr) minmax(0, 2fr) minmax(240px, 1fr); }')
      && css.includes('.detalle-cuerpo.zonas-2 { grid-template-columns: minmax(240px, 1fr) minmax(0, 3fr); }')
      && css.includes('.detalle-cuerpo.zonas-2-lateral { grid-template-columns: minmax(0, 2fr) minmax(240px, 1fr); }'));
    check('un solo scroll: las zonas no scrollean solas', !/\.zona \{[^}]*overflow/.test(css) && css.includes('.detalle-cuerpo { flex: 1; min-height: 0; overflow-y: auto;'));
    check('mosaicos de 280 px que hacen wrap', css.includes('repeat(auto-fill, minmax(280px, 1fr))') && /\.zonas-2 \.subtarea \{ flex-wrap: wrap;/.test(css));
    // BE-185 — Los workers confinados se fueron con los lotes (3.0.0), y su CSS también.
    check('sin el CSS de los workers', !css.includes('.lote-workers'));
    const tel = css.slice(css.indexOf('@media (max-width: 800px), (max-height: 500px) and (orientation: landscape)'));
    check('en la hoja, una columna', tel.includes('.detalle-cuerpo.zonas-3, .detalle-cuerpo.zonas-2, .detalle-cuerpo.zonas-2-lateral { grid-template-columns: minmax(0, 1fr); }'));
    const medio = css.slice(css.indexOf('@media (max-width: 1100px) {\n  .detalle-cuerpo.zonas-3'));
    check('entre 801 y 1100, el lateral baja debajo del contexto', medio.startsWith('@media (max-width: 1100px) {\n  .detalle-cuerpo.zonas-3 { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }'));
  });

  await group('Las explicaciones van detrás de un ⓘ', () => {
    const ayuda = fs.readFileSync(path.join(PUBLICO, 'ui', 'ayuda.js'), 'utf8');
    check('el ⓘ es un botón con globo accesible, sin title', /aria-describedby=\$\{id\}/.test(ayuda) && /role="tooltip"/.test(ayuda) && !/title=/.test(ayuda.replace(/^\s*\*.*$/gm, '')));
    check('Esc cierra el globo fijado', ayuda.includes("ev.key === 'Escape' && fijo"));
    const sueltos = ['Un alma no usa proyecto.', 'propone de 2 a 6 tarjetas hijas', 'Crea ramas y worktrees.', 'nadie las lee como instrucción', 'Detener deja un pedido', 'evidencia consultiva'];
    check('ninguna explicación queda como texto suelto', sueltos.every((x) => vista.split(x).length - 1 === (vista.match(new RegExp(`texto=[^>]*${x.replace(/[.()]/g, '\$&')}`, 'g')) || []).length), 'algún texto sigue fuera de <Ayuda>');
    // FEAT-160 F3 — La octava: «Lo mueve el ejecutor». BE-185 — Quedan seis: «Preparar batch» y «Workers» se fueron con los lotes.
    check('las seis explicaciones tienen su ⓘ', (vista.match(/<\$\{Ayuda\} etiqueta=/g) || []).length === 6);
    check('el globo se abre con hover, foco o toque', css.includes('.ayuda:hover .ayuda-globo, .ayuda:focus-within .ayuda-globo, .ayuda.abierta .ayuda-globo { display: block; }'));
  });

  report();
})();
