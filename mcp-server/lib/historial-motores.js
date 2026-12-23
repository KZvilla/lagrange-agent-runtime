'use strict';

/**
 * FEAT-259 — El historial de las corridas automáticas de `audit`, `review` y `plan` (plan en Desktop:
 * `docs/future-implementations/feat-259-todas-las-auditorias.md`).
 *
 * Una corrida que lanzó un motor (agy, OpenCode Go, DeepSeek, o el respaldo de uno de ellos) deja un archivo en el
 * proyecto, al lado de las colas de pedidos:
 *
 * ```
 * <raíz de la cola>/.lagrange/historial/
 *   .gitignore      "*"
 *   <id>.md         frontmatter de una línea por campo + el texto que recibió quien llamó
 * ```
 *
 * Lo lee la terminal de Lagrange Desktop (`term/src/host/pedidos.rs`) y, por id, las mismas tools (D4). Solo se
 * registra lo que corrió: `ejecutarSoloLectura` pone `contexto.corrida.lanzo` justo antes de lanzar (auditoría del
 * plan F3/F4); la recogida de un pedido, el modo manual y los errores antes de lanzar no dejan nada.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const pedidos = require('../motores/antigravity/pedidos.js');
const { escribirAtomico } = require('./fs-atomico.js');
const { parsearVeredicto } = require('./veredicto.js');
const { mismoEnDisco } = require('./mismo-en-disco.js');

const CARPETA = 'historial';
const DIAS = 30;
/** El mismo tope con que la terminal lee un informe (`MAX_INFORME` de `pedidos.rs`). */
const MAX_ARCHIVO = 1024 * 1024;
const MAX_OBJETIVO = 200;
const MAX_CAMPO = 120;
const RE_ID = /^[0-9a-f]{6}$/;
const GITIGNORE = '# FEAT-259 — historial de las corridas automáticas de audit, review y plan: datos locales, no se versionan.\n*\n';
const AVISO_CORTE = '\n\n[… FEAT-259: el texto pasaba de 1 MB y se cortó acá.]\n';

/** Tool interna → tipo del historial, y el argumento de donde sale el objetivo (F7). */
const TOOLS = Object.freeze({
  agy_audit: { tipo: 'audit', objetivo: 'target' },
  agy_review: { tipo: 'review', objetivo: 'review_target' },
  agy_plan: { tipo: 'plan', objetivo: 'task' }
});
const MODO_POR_DEFECTO = { audit: 'implementation', plan: 'plan' };

/** Un valor de una línea para el frontmatter: sin controles (ni saltos), recortado por caracteres. */
function campo(v, max = MAX_CAMPO) {
  if (v === null || v === undefined) return '';
  const limpio = [...String(v)].map((c) => (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(c) ? ' ' : c)).join('').trim();
  return [...limpio].slice(0, max).join('');
}

/** F7: la primera línea no vacía del argumento que dice qué se pidió. */
function objetivoDe(name, args) {
  const t = TOOLS[name];
  const texto = t && args ? String(args[t.objetivo] || '') : '';
  const linea = texto.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
  return campo(linea, MAX_OBJETIVO);
}

/** `listo` | `error` | `anulado` | `cancelado`, de lo que dejó la corrida y la respuesta. */
function estadoDe(corrida, resultado, contexto) {
  if (corrida.anulado) return 'anulado';
  if (corrida.cancelado || (contexto && contexto.cancelled)) return 'cancelado';
  return resultado && resultado.isError ? 'error' : 'listo';
}

/** Asíncrono: el registro no bloquea al servidor mientras corre git (un cierre de transporte tiene que poder seguir). */
function git(arbol, args) {
  return new Promise((ok) => {
    execFile('git', ['-C', arbol, ...args], { encoding: 'utf8', windowsHide: true, timeout: 5000 }, (err, stdout) => ok(err ? null : String(stdout || '').trim() || null));
  });
}

/**
 * `.lagrange` y `.lagrange/historial` como carpetas reales del proyecto, sin seguir enlaces (implementación R1 F2: un
 * repo con `.lagrange/historial` enlazado haría escribir y barrer fuera). Con `crear`, crea lo que falta, de a una.
 * Devuelve la carpeta del historial, o `null` si no existe (sin `crear`). Lanza si algo del camino es un enlace.
 */
function carpetaReal(raiz, { crear = false } = {}) {
  let p = raiz;
  for (const parte of ['.lagrange', CARPETA]) {
    p = path.join(p, parte);
    let st = null;
    try { st = fs.lstatSync(p); } catch {}
    if (!st) {
      if (!crear) return null;
      fs.mkdirSync(p);
      st = fs.lstatSync(p);
    }
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`\`${path.relative(raiz, p).replace(/\\/g, '/')}\` no es una carpeta del proyecto: no se usa`);
  }
  return p;
}

/** Borra las corridas de más de `dias` días (por mtime). Solo archivos `<id>.md` regulares. Devuelve los ids. */
function barrer(raiz, { ahora = Date.now(), dias = DIAS } = {}) {
  let dir;
  try { dir = carpetaReal(raiz); } catch { return []; }
  if (!dir) return [];
  const borrados = [];
  let nombres = [];
  try { nombres = fs.readdirSync(dir); } catch { return borrados; }
  for (const nombre of nombres) {
    const m = /^([0-9a-f]{6})\.md$/.exec(nombre);
    if (!m) continue;
    const ruta = path.join(dir, nombre);
    let st;
    try { st = fs.lstatSync(ruta); } catch { continue; }
    if (!st.isFile() || ahora - st.mtimeMs < dias * 86400000) continue;
    try { fs.rmSync(ruta, { force: true }); borrados.push(m[1]); } catch {}
  }
  return borrados;
}

/** El texto entero del archivo: frontmatter y cuerpo, con el cuerpo cortado si el archivo pasaría de `MAX_ARCHIVO`. */
function armarArchivo(campos, cuerpo) {
  const cabeza = `---\n${Object.entries(campos).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n`;
  let texto = String(cuerpo || '');
  const disponible = MAX_ARCHIVO - Buffer.byteLength(cabeza) - Buffer.byteLength(AVISO_CORTE);
  if (Buffer.byteLength(texto) > MAX_ARCHIVO - Buffer.byteLength(cabeza)) {
    let corte = Buffer.from(texto).subarray(0, Math.max(0, disponible)).toString('utf8');
    if (corte.endsWith('\uFFFD')) corte = corte.slice(0, -1); // un carácter partido al cortar por bytes
    texto = corte + AVISO_CORTE;
  }
  return cabeza + texto;
}

/**
 * Escribe la corrida. Devuelve `{ id, rel }`. Lanza si no se pudo (quien llama lo manda a stderr).
 * `corrida`: `{ motor, via, modelo, esfuerzo, anulado, cancelado }` (lo llena `ejecutarSoloLectura`).
 */
async function escribir({ cwd, name, args, corrida, resultado, contexto = null, creado, terminado = new Date(), sesion = null }) {
  const t = TOOLS[name];
  if (!t) throw new Error(`FEAT-259: ${name} no se registra`);
  const raiz = pedidos.raizDe(cwd);
  const arbol = pedidos.arbolDe(cwd);
  const [rama, head] = await Promise.all([git(arbol, ['rev-parse', '--abbrev-ref', 'HEAD']), git(arbol, ['rev-parse', '--short', 'HEAD'])]);
  const base = carpetaReal(raiz, { crear: true });
  // `wx`: no sigue un enlace ni pisa nada que esté (tampoco un enlace roto, que `existsSync` no ve).
  try { fs.writeFileSync(path.join(base, '.gitignore'), GITIGNORE, { flag: 'wx' }); } catch (err) { if (err.code !== 'EEXIST') throw err; }
  barrer(raiz, { ahora: terminado.getTime() });
  const id = pedidos.nuevoId(raiz);
  const texto = resultado && Array.isArray(resultado.content) && resultado.content[0] ? String(resultado.content[0].text || '') : '';
  const estado = estadoDe(corrida, resultado, contexto);
  const veredicto = t.tipo === 'audit' && estado === 'listo' ? parsearVeredicto(texto) : null;
  const modo = t.tipo === 'review' ? null : (args && args[t.tipo === 'audit' ? 'audit_mode' : 'mode']) || MODO_POR_DEFECTO[t.tipo];
  const campos = {
    id,
    tipo: t.tipo,
    modo: campo(modo),
    motor: campo(corrida.motor),
    via: corrida.via === 'respaldo' ? 'respaldo' : 'directo',
    modelo: campo(corrida.modelo),
    esfuerzo: campo(corrida.esfuerzo),
    estado,
    veredicto: veredicto || '',
    creado: (creado || terminado).toISOString(),
    terminado: terminado.toISOString(),
    rama: campo(rama),
    head: campo(head),
    cwd: campo(pedidos.normal(arbol), 400),
    cola: campo(pedidos.normal(raiz), 400),
    sesion: campo(sesion),
    objetivo: objetivoDe(name, args)
  };
  const ruta = path.join(base, `${id}.md`);
  escribirAtomico(ruta, armarArchivo(campos, texto));
  return { id, rel: `.lagrange/${CARPETA}/${id}.md` };
}

/**
 * Corre la tool y, si lanzó un motor, la registra y suma la línea `History:` a su texto (F8). Nunca rompe la
 * respuesta: un fallo al escribir va a stderr. `sesion()` da la identidad de quien llama (o null).
 */
async function conHistorial({ name, args, config, contexto, llamar, sesion = () => null, stderr = (t) => process.stderr.write(t) }) {
  if (!TOOLS[name] || !contexto || (config && config.historialMotores === false)) return llamar();
  contexto.corrida = { lanzo: false };
  const creado = new Date();
  const resultado = await llamar();
  const corrida = contexto.corrida;
  if (!corrida || corrida.lanzo !== true) return resultado;
  try {
    let quien = null;
    try { quien = sesion(); } catch {}
    const { id, rel } = await escribir({ cwd: (args && args.cwd) || process.cwd(), name, args, corrida, resultado, contexto, creado, sesion: quien });
    if (resultado && Array.isArray(resultado.content) && resultado.content[0] && typeof resultado.content[0].text === 'string') {
      const content = [{ ...resultado.content[0], text: `${resultado.content[0].text}\nHistory: \`${id}\` (${rel})` }, ...resultado.content.slice(1)];
      return { ...resultado, content };
    }
  } catch (err) {
    stderr(`[antigravity-mcp] FEAT-259 — no se pudo registrar la corrida de ${name}: ${err.message}\n`);
  }
  return resultado;
}

/**
 * D4 — Una corrida del historial por id, para devolverla con `pedido`. `null` si no existe ahí. Lanza con un mensaje
 * claro si existe pero no se puede leer como corrida (un enlace, de más de 1 MB, sin frontmatter con su id).
 */
function leer(raiz, id) {
  if (!RE_ID.test(String(id || ''))) return null;
  const dir = carpetaReal(raiz);
  if (!dir) return null;
  const ruta = path.join(dir, `${id}.md`);
  let st;
  try { st = fs.lstatSync(ruta, { bigint: true }); } catch { return null; }
  if (st.isSymbolicLink() || !st.isFile()) throw new Error(`la corrida ${id} no es un archivo regular: no se lee`);
  const tope = MAX_ARCHIVO + 4096;
  if (st.size > tope) throw new Error(`la corrida ${id} pasa de 1 MB: no se lee`);
  // R1 F4: se lee del descriptor, y tiene que ser el mismo archivo que se miró (nada lo cambió por un enlace en el medio).
  const fd = fs.openSync(ruta, 'r');
  let texto;
  try {
    const fst = fs.fstatSync(fd, { bigint: true });
    if (!fst.isFile() || !mismoEnDisco(fst, st)) throw new Error(`la corrida ${id} cambió mientras se leía: no se lee`);
    const buf = Buffer.alloc(Math.min(Number(fst.size), tope));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    texto = buf.subarray(0, n).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
  const { campos, cuerpo } = pedidos.frontmatter(texto);
  if (campos.id !== id || !Object.values(TOOLS).some((t) => t.tipo === campos.tipo)) throw new Error(`la corrida ${id} no tiene el formato del historial`);
  return { id, campos, cuerpo, rel: `.lagrange/${CARPETA}/${id}.md` };
}

/** D4 — La respuesta de una corrida releída por id. */
function respuestaDeLectura(c) {
  const f = c.campos;
  const datos = [`History: \`${c.id}\``, `Engine: ${f.motor || '?'}`, f.modelo ? `Model: \`${f.modelo}\`` : null, `Ran: ${f.creado || '?'}`,
    f.estado && f.estado !== 'listo' ? `State: ${f.estado}` : null, f.veredicto ? `Verdict: ${f.veredicto}` : null].filter(Boolean).join(' | ');
  return { content: [{ type: 'text', text: `### 📜 History ${c.id} — ${f.tipo}\n\n${c.cuerpo.trim()}\n\n---\n${datos} (${c.rel})` }] };
}

module.exports = { CARPETA, DIAS, MAX_ARCHIVO, TOOLS, campo, objetivoDe, estadoDe, carpetaReal, barrer, armarArchivo, escribir, conHistorial, leer, respuestaDeLectura };
