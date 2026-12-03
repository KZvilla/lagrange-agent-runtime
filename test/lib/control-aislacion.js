'use strict';
/**
 * BE-187 D3 — El control estático: toda suite aísla el home antes de cargar producción.
 *
 * Para cada suite (`test/*.test.js`, `telegram-bridge/test/*.test.js`) y cada ayudante de `test/lib/`, recorre en orden
 * sus `require`, `import` estáticos, `import()` dinámicos y `require(path.join(__dirname, …))` con ruta relativa, los
 * resuelve contra la carpeta del archivo y los clasifica:
 * - aislación: `test/lib/assert.js`, `test/lib/cierre.js`, `test/lib/home-falso.js`, `telegram-bridge/test/harness.js`;
 * - producción: dentro del repo, fuera de `test/`, `telegram-bridge/test/` y `node_modules/`.
 *
 * Falla si la primera producción aparece antes que la aislación, o si hay producción sin aislación. En ESM los
 * `import` estáticos se evalúan antes que el cuerpo, en orden: la aislación tiene que ser un `import` estático previo
 * a cualquier producción, estática o dinámica (auditoría 7e7224, F1). Un ayudante sin producción no necesita aislar.
 *
 * Solo `node:fs` y `node:path`.
 */
const fs = require('node:fs');
const path = require('node:path');

const HOME_FALSO = 'test/lib/home-falso.js';
const AISLACION = new Set(['test/lib/assert.js', 'test/lib/cierre.js', HOME_FALSO, 'telegram-bridge/test/harness.js']);
const RE = /\brequire\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)|^\s*import\s+(?:[^'"]*?\sfrom\s+)?(['"])(\.{1,2}\/[^'"]+)\3|\bimport\(\s*(['"])(\.{1,2}\/[^'"]+)\5\s*\)|\brequire\(\s*path\.(?:join|resolve)\(\s*__dirname\s*,([^)]*)\)\s*\)/gm;

function crear(raiz) {
  const rel = (p) => path.relative(raiz, p).replace(/\\/g, '/');
  const esProduccion = (r) => !r.startsWith('..') && !path.isAbsolute(r) && !/^(test|telegram-bridge\/test)\//.test(r) && !r.includes('node_modules/');

  function resolver(desde, spec) {
    const base = path.resolve(path.dirname(desde), spec);
    for (const c of [base, `${base}.js`, `${base}.mjs`, `${base}.cjs`, path.join(base, 'index.js')]) {
      try { if (fs.statSync(c).isFile()) return rel(c); } catch {}
    }
    return rel(base);
  }

  function esESM(archivo) {
    if (archivo.endsWith('.mjs')) return true;
    if (archivo.endsWith('.cjs')) return false;
    let dir = path.dirname(archivo);
    while (dir.startsWith(raiz)) {
      try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).type === 'module'; } catch {}
      const arriba = path.dirname(dir);
      if (arriba === dir) break;
      dir = arriba;
    }
    return false;
  }

  // `path.join(__dirname, '..', 'mcp-server', 'x.js')` → `../mcp-server/x.js`; con un segmento no literal, se ignora.
  function especDePathJoin(args) {
    const partes = args.split(',').map((s) => s.trim()).filter(Boolean);
    if (!partes.every((s) => /^(['"])[^'"]*\1$/.test(s))) return null;
    const r = partes.map((s) => s.slice(1, -1)).join('/');
    return r.startsWith('.') ? r : `./${r}`;
  }

  function revisar(archivo) {
    // Los comentarios no cuentan, de bloque ni de línea (auditoría 6af772, F1); se conservan los saltos de línea para
    // los números de línea. El `//` de línea solo se reconoce tras inicio, espacio o puntuación de código: el de
    // `'http://…'` lleva `:` delante y queda.
    const texto = fs.readFileSync(archivo, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
      .replace(/(^|[\s;{}()])\/\/[^\n]*/gm, (m, antes) => antes + ' '.repeat(m.length - antes.length));
    const esm = esESM(archivo);
    const specs = [];
    for (const m of texto.matchAll(RE)) {
      const spec = m[2] || m[4] || m[6] || (m[7] !== undefined ? especDePathJoin(m[7]) : null);
      if (!spec) continue;
      const tipo = m[2] || m[7] !== undefined ? 'require' : m[4] ? 'import' : 'import()';
      // `home-falso.js` no aísla al cargarse (solo exporta): cuenta si en la misma expresión llama a `asegurarHomeFalso()`
      // (auditoría 6af772, F2).
      const asegura = /^\s*\.\s*asegurarHomeFalso\s*\(/.test(texto.slice(m.index + m[0].length));
      specs.push({ linea: texto.slice(0, m.index).split('\n').length, tipo, destino: resolver(archivo, spec), asegura });
    }
    const orden = esm ? [...specs.filter((s) => s.tipo === 'import'), ...specs.filter((s) => s.tipo !== 'import')] : specs;
    const aisla = (s) => AISLACION.has(s.destino) && (s.destino !== HOME_FALSO || s.asegura);
    const iA = orden.findIndex((s) => aisla(s) && (!esm || s.tipo === 'import'));
    const iP = orden.findIndex((s) => esProduccion(s.destino));
    const ayudanteLibre = rel(archivo).startsWith('test/lib/') && iP === -1;
    return {
      archivo: rel(archivo),
      esm,
      ok: ayudanteLibre || (iA !== -1 && (iP === -1 || iA < iP)),
      aislacion: iA === -1 ? null : orden[iA],
      primeraProduccion: iP === -1 ? null : orden[iP]
    };
  }

  function archivosDelRepo() {
    const salida = [];
    for (const d of ['test', path.join('telegram-bridge', 'test')]) {
      for (const f of fs.readdirSync(path.join(raiz, d)).sort()) {
        if (/\.test\.(c|m)?js$/.test(f)) salida.push(path.join(raiz, d, f));
      }
    }
    for (const f of fs.readdirSync(path.join(raiz, 'test', 'lib')).sort()) {
      const abs = path.join(raiz, 'test', 'lib', f);
      if (/\.(c|m)?js$/.test(f) && !AISLACION.has(rel(abs))) salida.push(abs);
    }
    return salida;
  }

  return { revisar, archivosDelRepo, fallas: () => archivosDelRepo().map(revisar).filter((r) => !r.ok) };
}

module.exports = { crear, AISLACION };
