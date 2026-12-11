/**
 * BE-192 (regla 7) — Ningún archivo se borra mientras otro lo importe.
 *
 * Recorre los módulos del plugin y sus tests y falla si un `import`, `require`, `requireCjs` o `import()` con una ruta
 * relativa escrita a mano apunta a un archivo que no existe. Mira el texto: también ve los perezosos, los que están
 * dentro de un `try` y los de ramas que ningún test recorre.
 *
 * No ve una ruta armada en tiempo de ejecución (`path.join(dir, 'web', 'acceso.js')`), ni si el módulo exporta lo que se
 * le pide. `docs/` queda afuera: guarda fixtures de planes viejos.
 */
const fs = require('node:fs');
const path = require('node:path');
const { check, group, report } = require('./lib/assert');

const RAIZ = path.join(__dirname, '..');
const SALTEAR = new Set(['node_modules', '.git', 'vendor', 'docs', 'dist', '.worktrees', '.claude', '.lagrange']);
const IMPORTA = /(?:\brequire(?:Cjs)?\(|\bfrom\s|\bimport\s|\bimport\(|createRequire\(import\.meta\.url\)\()\s*(["'])(\.\.?\/[^"'\n`$]+)\1/g;
const FINALES = ['', '.js', '.mjs', '.ts', '.tsx', '.json', '/index.js', '/index.ts', '/index.d.ts'];

function modulos(dir, lista = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isSymbolicLink() || SALTEAR.has(e.name)) continue;
    const ruta = path.join(dir, e.name);
    if (e.isDirectory()) modulos(ruta, lista);
    else if (/\.(?:js|mjs|cjs|ts|tsx)$/.test(e.name)) lista.push(ruta);
  }
  return lista;
}

const existe = (ruta) => FINALES.some((f) => { try { return fs.statSync(ruta + f).isFile(); } catch { return false; } });

// En un test, un import citado adentro de un string (un fixture, una regla sobre el texto de otro archivo) no es un import.
const ES_TEST = /(?:^|[\\/])test[\\/]/;
const citado = (texto, i) => /["'`/]/.test(texto.slice(texto.lastIndexOf('\n', i) + 1, i));

function colgados(archivo, texto, { esTest = ES_TEST.test(path.relative(RAIZ, archivo)) } = {}) {
  const faltan = [];
  for (const m of texto.matchAll(IMPORTA)) {
    if (esTest && citado(texto, m.index)) continue;
    if (!existe(path.resolve(path.dirname(archivo), m[2]))) faltan.push(m[2]);
  }
  return faltan;
}

group('cada import relativo tiene su archivo', () => {
  const lista = modulos(RAIZ);
  check('recorre el plugin entero', lista.length > 300, String(lista.length));
  const faltan = [];
  for (const archivo of lista) {
    if (archivo === __filename) continue;
    for (const ruta of colgados(archivo, fs.readFileSync(archivo, 'utf8'))) faltan.push(`${path.relative(RAIZ, archivo)} → ${ruta}`);
  }
  check('ninguno apunta a un archivo que no existe', faltan.length === 0, faltan.join('\n'));
});

group('el control ve cada forma de importar', () => {
  const aca = path.join(RAIZ, 'test', 'x.js');
  for (const linea of ["import a from './no-esta.js';", "import './no-esta.js';", "const a = require('./no-esta');", "const b = requireCjs('./no-esta.js');",
    "const c = await import('./no-esta.mjs');", 'export { x } from "./no-esta.js";', "createRequire(import.meta.url)('./no-esta.js')"]) {
    check(linea, colgados(aca, linea).length === 1);
  }
  check('en el código, también uno detrás de otro en la misma línea', colgados(path.join(RAIZ, 'x.js'), "requireCjs('./LICENSE').a(requireCjs('./no-esta.js'))").length === 1);
  check('en un test, uno citado en un string no cuenta', colgados(aca, "check('x', t.includes(\"from './no-esta.js'\"))").length === 0);
  check('uno que existe no cuenta', colgados(aca, "require('./lib/assert')").length === 0);
});

report();
