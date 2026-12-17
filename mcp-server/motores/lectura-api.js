'use strict';

/**
 * FEAT-167 — DeepSeek con tools de solo lectura, para `agy_audit`,
 * `agy_review` y `agy_plan` cuando agy no puede (o el usuario lo pide).
 *
 * QUÉ VE
 * ------
 * La misma instantánea que el contenedor de SEC-020 (`lib/instantanea.js`):
 * lo que lista `git ls-files -co --exclude-standard`, sin `.git`, sin lo
 * ignorado, sin `deny_paths`, sin enlaces, con `.lagrange-auditoria/` (estado,
 * log y diffs). Se copia a una carpeta temporal propia y se borra al terminar:
 * DeepSeek nunca lee el árbol vivo.
 *
 * QUÉ PUEDE HACER
 * ---------------
 * Tres tools hechas acá, en Node: `list_files`, `read_file` y `grep`. No hay
 * shell, ni escritura, ni red (lo único que sale es el POST a DeepSeek). El
 * confinamiento lo hace el código: una ruta que no está en la lista armada al
 * empezar no se lee, y antes de leer se vuelve a mirar que sea un archivo
 * regular que resuelve dentro de la raíz. Un rechazo es el resultado de la
 * tool (`ERROR: …`), no una excepción: el modelo sigue.
 *
 * `grep` corre en un `worker_thread`: la regex la escribe el modelo y un
 * backtracking catastrófico colgaría el event loop del MCP entero (todas las
 * tools). A los 10 s el worker se termina.
 *
 * No es un perfil del motor `deepseek` (ningún rol lo usa) y su cuerpo tiene su
 * propia lista blanca: la de `sin-tools` (`deepseek.CLAVES_DEL_CUERPO`) sigue
 * sin `tools`.
 *
 * Con tools y thinking, DeepSeek exige que el `reasoning_content` de cada
 * vuelta vuelva en la siguiente (D4 de FEAT-166).
 *
 * FEAT-176 — El mismo bucle corre sobre OpenCode Go (`motor: 'opencode-go'`,
 * deepseek-v4.1-flash). Go reparte los pedidos entre varios proveedores de
 * atrás: alguno responde sin `reasoning_content` y el de DeepSeek rechaza
 * después el historial (400). Por eso, con Go, todo mensaje del asistente
 * vuelve con el campo (el que vino o `''`); medido en la sonda del 2026-10-21.
 * Con Go viaja además `x-opencode-session`, uno por corrida.
 *
 * FEAT-202 S2 (D4) — Con Go, `modelo` elige uno de la tabla (`MODELOS_GO`), por defecto deepseek-v4.1-flash. El modelo
 * tiene que tener la lectura verificada, o sondeada con una sonda vigente (`sondas-opencode-go.js`); si no, la corrida
 * no empieza. `thinking` y `reasoning_effort` viajan según la tabla.
 *
 * FEAT-202 S5 (D7) — El bucle es el mismo para el perfil `edicion` (`edicion-api.js`): `revisarConLectura` acepta sus
 * tools, su prefijo, su lista de archivos y quién corre cada tool. Con `perfil: 'edicion'` la sonda que se exige es la
 * de edición del modelo. Sin esas opciones, la lectura corre exactamente como antes.
 */

const { causaPorEstado } = require('./causas.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Worker } = require('node:worker_threads');
const { ejecutarDeepseek, URL_BASE, VARIABLE_KEY, leerKeyConMotivo, normalizarKey, textoFalta } = require('./deepseek-ejecutar.js');
const deepseek = require('./deepseek.js');
const opencodeGo = require('./opencode-go.js');
const go = require('./opencode-go-ejecutar.js');
const { MODELO_DEEPSEEK, MODELO_OPENCODE_GO, modeloGo, traducidoGo } = require('./niveles.js');
const sondasGo = require('./sondas-opencode-go.js');
const protocolo = require('./protocolo-tools.js');

/** FEAT-176 — Lo que cambia entre los motores que corren el bucle; las tools y la instantánea son las mismas. */
const MOTORES = Object.freeze({
  deepseek: Object.freeze({
    nombre: 'DeepSeek', modelo: MODELO_DEEPSEEK, url: `${URL_BASE}/chat/completions`, ejecutar: ejecutarDeepseek, leer: leerKeyConMotivo,
    variable: VARIABLE_KEY, usoDe: deepseek.usoDe, finFallido: deepseek.FIN_FALLIDO, rellenarRazon: false, sesion: false
  }),
  'opencode-go': Object.freeze({
    nombre: 'OpenCode Go', modelo: MODELO_OPENCODE_GO, url: go.URL_CHAT, ejecutar: go.ejecutarOpencodeGo, leer: go.leerKeyConMotivo,
    variable: go.VARIABLE_KEY, usoDe: opencodeGo.usoDe, finFallido: opencodeGo.FIN_FALLIDO, rellenarRazon: true, sesion: true
  })
});

function motorDeLectura(id) {
  const m = MOTORES[id];
  if (!m) throw new Error(`deepseek-lectura: motor desconocido "${id}" (deepseek u opencode-go)`);
  return m;
}

const CLAVES_DEL_CUERPO = Object.freeze(['model', 'messages', 'tools', 'thinking', 'reasoning_effort', 'stream', 'user_id']);
const MAX_PASOS = 80;
const MAX_LISTA = 400;
const MAX_LINEAS = 400;
const MAX_COINCIDENCIAS = 200;
const MAX_LARGO_LINEA = 240;
const MAX_SALIDA = 60_000;
const MAX_PATRON = 300;
const MAX_ARCHIVOS = 20_000;
const GREP_MS = 10_000;
// Medido el 2026-10-17: ~146k tokens de entrada por llamada en promedio, sin
// errores. Pasado esto, se pide el informe antes de que la API diga basta.
const TOPE_CONTEXTO = 600_000;
const VIEJA_MS = 6 * 60 * 60 * 1000;
const RE_ENV = /^\.env(\..*)?$/i;

// Prueba en vivo (2026-10-18): con el aviso a un paso del final, DeepSeek siguió
// pidiendo tools hasta el tope (80 pasos, 96 tools) y no hubo informe. Ahora el
// aviso llega con margen y, después de él, las tools ya no corren: cada pedido
// recibe `TOOL_CERRADA` y lo único que puede hacer es escribir.
const MARGEN_FINAL = 5;
const AVISO_FINAL = 'FINAL STEPS: the tools are now closed. Write the complete final report now, in the requested format, with what you have already read. Do not call any more tools.';
/** BE-195 — Las tools que leen código: `list_files` solo lista nombres. Un `grep` sin coincidencias no vio código (R2 F2). */
const TOOLS_QUE_LEEN = Object.freeze(['read_file', 'grep']);
const SIN_COINCIDENCIAS = 'Sin coincidencias.';
/** Si la salida de una tool trajo código: no es un error (`ERROR:`, con los dos puntos: R2 F1) ni un grep vacío. */
const trajoCodigo = (nombre, salida) => TOOLS_QUE_LEEN.includes(nombre) && typeof salida === 'string' && !salida.startsWith('ERROR:') && salida !== SIN_COINCIDENCIAS;
const TOOL_CERRADA = 'ERROR: the tools are closed; write the final report now with what you have already read.';

/**
 * El bloque que va antes del prompt de la tool: qué hay y qué no, para que no
 * gaste pasos intentando correr la suite o leer rutas del host.
 */
const PREFIJO = `[ENTORNO DE SOLO LECTURA]
You can only read the project through three tools: list_files, read_file and grep. They work over a READ-ONLY snapshot of the project's working tree, including uncommitted changes and new files. There is no shell, no network and no way to write. There is no .git: the branch, status, recent log and diffs are in .lagrange-auditoria/ (estado.txt, log.txt, diff-sin-commitear.patch, diff-rama.patch). Do not try to run tests or commands: the caller already ran the tests. Use repository-relative paths; host paths such as C:\\... do not exist here, and plans and specs must come in this request. Files matching the deny_paths policy, gitignored files and .env files were left out on purpose. Files >1 MB are omitted by default in 'codigo' mode; they are listed in .lagrange-auditoria/estado.txt under "# omitidos por tamaño" and are not hidden secrets. Cite file:line for every finding.
[END ENTORNO DE SOLO LECTURA]

`;

/**
 * FEAT-249 (G2, H1, H2) — El prefijo de un encargo: lee la carpeta real, en el lugar, sin copia ni historia de git, y el
 * informe empieza con un resumen corto (la consigna del alma lleva hasta 12.000 caracteres).
 */
const PREFIJO_ENCARGO = `[ENTORNO DE SOLO LECTURA]
You can only read the folder through three tools: list_files, read_file and grep. They read the folder as it is right now (its git-tracked and new files); there is no git history, no shell, no network and no way to write. Files matching the deny_paths policy, gitignored files and .env files are not listed, on purpose: if something is missing from list_files, say it was not available instead of claiming it does not exist. Use folder-relative paths. Cite file:line for every finding.
Start the report with a short summary (at most 10 lines) of what matters most, then the details.
[END ENTORNO DE SOLO LECTURA]

`;

// ---------------------------------------------------------------- la lista y las rutas

/** Los archivos regulares de la raíz (rutas con `/`), sin enlaces y sin `.env*`. */
function listarPermitidos(raiz) {
  const permitidos = new Set();
  const recorrer = (dir, prefijo) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isSymbolicLink()) continue;
      const rel = prefijo ? `${prefijo}/${e.name}` : e.name;
      if (e.isDirectory()) recorrer(path.join(dir, e.name), rel);
      else if (e.isFile() && !RE_ENV.test(e.name)) {
        if (permitidos.size >= MAX_ARCHIVOS) throw new Error(`la instantánea supera ${MAX_ARCHIVOS} archivos`);
        permitidos.add(rel);
      }
    }
  };
  recorrer(raiz, '');
  return permitidos;
}

/** `\` → `/`, sin `./` ni `/trabajo/` adelante (el modelo a veces copia la convención del contenedor). */
function normalizar(p) {
  let n = String(p).replace(/\\/g, '/');
  if (n.startsWith('/trabajo/')) n = n.slice('/trabajo/'.length);
  while (n.startsWith('./')) n = n.slice(2);
  return n.replace(/\/+$/, '');
}

/** `{ rel, abs }` de una ruta que se puede leer, o `{ error }`. */
function resolver(raiz, permitidos, p) {
  if (typeof p !== 'string' || !p.trim()) return { error: 'falta `path`.' };
  if (p.includes('\0')) return { error: 'ruta inválida.' };
  const n = normalizar(p.trim());
  if (n.startsWith('/') || /^[a-zA-Z]:/.test(n) || path.isAbsolute(n)) return { error: `"${n}" es una ruta absoluta: usá rutas relativas al repo.` };
  if (n.split('/').includes('..')) return { error: `"${n}" sale del repo.` };
  if (!permitidos.has(n)) return { error: `"${n}" no existe o no se puede leer (usá list_files).` };
  const abs = path.join(raiz, ...n.split('/'));
  if (!dentroDeLaRaiz(raiz, abs)) return { error: `"${n}" no se puede leer.` };
  return { rel: n, abs };
}

/** Archivo regular (no enlace) que, resuelto, sigue dentro de la raíz. */
function dentroDeLaRaiz(raiz, abs) {
  try {
    if (!fs.lstatSync(abs).isFile()) return false;
    const rel = path.relative(fs.realpathSync(raiz), fs.realpathSync(abs));
    return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

/** `**`, `*` y `?` de un glob → regex anclada (la misma traducción que la sonda de FEAT-166). */
function globARegex(glob) {
  const re = String(glob).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/?/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0000/g, '(?:.*/)?');
  return new RegExp(`^${re}$`);
}

/** Los permitidos filtrados por `prefix` (carpeta) y `glob`, o `{ error }`. */
function filtrar(permitidos, { prefix = '', glob = '' } = {}) {
  const p = prefix ? normalizar(prefix) : '';
  if (p.split('/').includes('..')) return { error: `"${p}" sale del repo.` };
  let g = null;
  if (glob) {
    if (String(glob).length > MAX_PATRON) return { error: 'el glob es demasiado largo.' };
    g = globARegex(normalizar(glob));
  }
  return { lista: [...permitidos].filter((f) => (!p || f === p || f.startsWith(`${p}/`)) && (!g || g.test(f))).sort() };
}

// ---------------------------------------------------------------- las tools

/**
 * El grep, en un worker: lee los archivos ya filtrados (vuelve a mirar cada
 * uno) y prueba la regex línea por línea. Lo que tarde de más lo corta el padre.
 */
const CODIGO_GREP = `
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
(function () {
  const { raiz, archivos, pattern, ignoreCase, max, largo } = workerData;
  let re;
  try { re = new RegExp(pattern, ignoreCase ? 'i' : ''); } catch (e) { parentPort.postMessage({ error: 'regex inválida (' + e.message + ')' }); return; }
  let raizReal;
  try { raizReal = fs.realpathSync(raiz); } catch { parentPort.postMessage({ error: 'la instantánea ya no existe' }); return; }
  const salida = [];
  for (const rel of archivos) {
    const abs = path.join(raiz, ...rel.split('/'));
    let texto;
    try {
      if (!fs.lstatSync(abs).isFile()) continue;
      const r = path.relative(raizReal, fs.realpathSync(abs));
      if (!r || r.startsWith('..') || path.isAbsolute(r)) continue;
      texto = fs.readFileSync(abs, 'utf8');
    } catch { continue; }
    if (texto.includes('\\u0000')) continue;
    const lineas = texto.split(/\\r?\\n/);
    for (let i = 0; i < lineas.length && salida.length < max; i++) {
      if (re.test(lineas[i])) salida.push(rel + ':' + (i + 1) + ': ' + lineas[i].slice(0, largo));
    }
    if (salida.length >= max) break;
  }
  parentPort.postMessage({ salida });
})();
`;

function grepEnWorker({ raiz, archivos, pattern, ignoreCase, ms = GREP_MS }) {
  return new Promise((resolve) => {
    let listo = false;
    const terminar = (v) => { if (!listo) { listo = true; clearTimeout(reloj); resolve(v); } };
    const w = new Worker(CODIGO_GREP, { eval: true, workerData: { raiz, archivos, pattern, ignoreCase, max: MAX_COINCIDENCIAS, largo: MAX_LARGO_LINEA } });
    const reloj = setTimeout(() => { terminar({ error: `grep tardó más de ${ms / 1000} s (¿una regex con backtracking?); probá un patrón más simple.` }); w.terminate(); }, ms);
    w.once('message', (m) => { terminar(m); w.terminate(); });
    w.once('error', (err) => terminar({ error: `grep falló (${err.message})` }));
    w.once('exit', () => terminar({ error: 'grep terminó sin respuesta' }));
  });
}

const TOOLS = Object.freeze([
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: `Lista archivos del repo. \`prefix\` (carpeta, opcional) y/o \`glob\` (p. ej. "**/*.js", opcional). Máximo ${MAX_LISTA}.`,
      parameters: { type: 'object', properties: { prefix: { type: 'string' }, glob: { type: 'string' } }, required: [] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: `Lee un archivo del repo con números de línea. \`path\` relativo a la raíz; \`start_line\`/\`end_line\` opcionales (máx. ${MAX_LINEAS} líneas por llamada).`,
      parameters: { type: 'object', properties: { path: { type: 'string' }, start_line: { type: 'integer' }, end_line: { type: 'integer' } }, required: ['path'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'grep',
      description: `Busca una regex (JavaScript) en el repo. \`pattern\` obligatorio; \`prefix\` (carpeta) y \`glob\` opcionales; \`ignore_case\`. Máximo ${MAX_COINCIDENCIAS} coincidencias.`,
      parameters: { type: 'object', properties: { pattern: { type: 'string' }, prefix: { type: 'string' }, glob: { type: 'string' }, ignore_case: { type: 'boolean' } }, required: ['pattern'] }
    }
  }
]);

/** Corre una tool pedida por el modelo. Siempre devuelve texto; nunca lanza. */
async function correrTool(raiz, permitidos, nombre, args, { grep = grepEnWorker } = {}) {
  try {
    if (nombre === 'list_files') {
      const f = filtrar(permitidos, args);
      if (f.error) return `ERROR: ${f.error}`;
      return `${f.lista.length} archivos${f.lista.length > MAX_LISTA ? ` (se muestran ${MAX_LISTA})` : ''}\n${f.lista.slice(0, MAX_LISTA).join('\n')}`;
    }
    if (nombre === 'read_file') {
      const r = resolver(raiz, permitidos, args.path);
      if (r.error) return `ERROR: ${r.error}`;
      const lineas = fs.readFileSync(r.abs, 'utf8').split(/\r?\n/);
      const a = Math.max(1, Number.parseInt(args.start_line, 10) || 1);
      if (a > lineas.length) return `ERROR: "${r.rel}" tiene ${lineas.length} líneas; start_line ${a} queda afuera.`;
      const pedidoHasta = Number.parseInt(args.end_line, 10);
      const b = Math.min(lineas.length, a + MAX_LINEAS - 1, Number.isFinite(pedidoHasta) && pedidoHasta >= a ? pedidoHasta : Infinity);
      return `${r.rel} (${lineas.length} líneas; ${a}-${b})\n${lineas.slice(a - 1, b).map((l, i) => `${a + i}\t${l}`).join('\n')}`;
    }
    if (nombre === 'grep') {
      if (typeof args.pattern !== 'string' || !args.pattern) return 'ERROR: falta `pattern`.';
      if (args.pattern.length > MAX_PATRON) return `ERROR: el patrón pasa de ${MAX_PATRON} caracteres.`;
      const f = filtrar(permitidos, args);
      if (f.error) return `ERROR: ${f.error}`;
      const r = await grep({ raiz, archivos: f.lista, pattern: args.pattern, ignoreCase: Boolean(args.ignore_case) });
      if (r.error) return `ERROR: ${r.error}`;
      return r.salida.length ? r.salida.join('\n') : SIN_COINCIDENCIAS;
    }
    return `ERROR: tool desconocida "${nombre}" (hay list_files, read_file y grep).`;
  } catch (err) {
    return `ERROR: ${err.code || err.message}`;
  }
}

// ---------------------------------------------------------------- el bucle

/**
 * El cuerpo de un paso, solo con las claves de la lista blanca. S2 — `thinking: false` y `esfuerzo: null` no viajan
 * (un modelo de Go que no los usa). FEAT-248 (R2 F1) — Sin `userId` (un modelo que Go traduce), la clave no viaja.
 */
function armarCuerpo({ messages, esfuerzo, modelo = MODELO_DEEPSEEK, thinking = true, tools = TOOLS, userId = 'lagrange-lectura' }) {
  const cuerpo = {
    model: modelo,
    messages,
    tools,
    ...(thinking ? { thinking: { type: 'enabled' } } : {}),
    ...(esfuerzo ? { reasoning_effort: esfuerzo } : {}),
    stream: false,
    ...(userId ? { user_id: userId } : {})
  };
  for (const k of Object.keys(cuerpo)) if (!CLAVES_DEL_CUERPO.includes(k)) throw new Error(`deepseek-lectura: clave no permitida en el cuerpo (${k})`);
  return cuerpo;
}

/**
 * FEAT-176 — Suma el uso de un paso ya normalizado por el motor (la forma de
 * `uso-agy.js`). Con Go la caché llega en dos formatos según el proveedor de
 * atrás: sumar los campos crudos daba números falsos. Para DeepSeek, normalizar
 * es lineal y da lo mismo que antes.
 */
const CAMPOS_USO = ['input_tokens', 'output_tokens', 'thinking_tokens', 'cache_read_tokens', 'cache_creation_input_tokens', 'total_tokens'];
function sumarUso(total, normalizado) {
  if (!normalizado) return;
  for (const k of CAMPOS_USO) total[k] += normalizado[k] || 0;
}

/**
 * S2 — El modelo, el `thinking` y el esfuerzo de una corrida. Con Go, el modelo sale de la tabla y el esfuerzo pedido
 * baja al implícito si el modelo no lo admite (o a ninguno). `{ error }` si el modelo no puede leer.
 */
function ajustesDeCorrida(motor, modelo, esfuerzo, { sinSonda = false, homeDir, perfil = 'lectura' } = {}) {
  const m0 = motorDeLectura(motor);
  if (motor !== 'opencode-go') return { modelo: m0.modelo, thinking: true, esfuerzo };
  const id = modelo || MODELO_OPENCODE_GO;
  const fila = modeloGo(id);
  if (!fila) return { error: `${id} no está en la tabla de modelos de OpenCode Go.` };
  // FEAT-249 (H4) — Sin catálogo conocido, un modelo del catálogo es provisional: no se sabe qué API habla ni si lleva
  // `user_id`, y Go rechazaría el pedido (400). No se manda nada, aunque el llamador se haya salteado `disponible`.
  if (fila.provisional) return { error: `OpenCode Go: ${id} no está en el catálogo conocido todavía; no se manda nada.`, causa: 'catalogo' };
  if (!sinSonda) {
    const p = sondasGo.puede(id, perfil, homeDir ? { homeDir } : {});
    if (!p.ok) return { error: `OpenCode Go: ${p.motivo}.`, causa: 'sondas' };
  }
  const e = esfuerzo ? String(esfuerzo).toLowerCase() : null;
  const nivel = fila.niveles.includes(e) ? e : (fila.niveles.length ? fila.implicito : null);
  return { modelo: id, thinking: fila.thinking, esfuerzo: nivel };
}

/**
 * El bucle de tool calls sobre `raiz` (una instantánea ya armada). Devuelve
 * `{ ok, texto, error, cancelado, uso, pasos, herramientas, lecturas, archivos,
 * modeloReal, duracion, motor }`. BE-195 — `lecturas`: los `read_file` y `grep` que corrieron y no devolvieron `ERROR:`
 * (`herramientas` cuenta también las llamadas inválidas o rechazadas, y `list_files`, que no lee código). `ejecutar`, `leer`, `fetchImpl` y `grep` se
 * inyectan en los tests. FEAT-176 — `motor`: `deepseek` (default) u `opencode-go`.
 * FEAT-202 S2 — `modelo` (solo Go): uno de la tabla. `sinSonda` lo usa la sonda misma, que todavía no tiene resultado.
 */
async function revisarConLectura({
  raiz, prompt, esfuerzo = 'max', timeoutMinutes = 25, signal = null, maxPasos = MAX_PASOS, motor = 'deepseek', modelo = null, sinSonda = false,
  homeDir, ejecutar, leer, fetchImpl, grep, ahora = Date.now, uuid = crypto.randomUUID,
  // S5 — El perfil `edicion` trae lo suyo; sin estas opciones, la lectura de siempre.
  perfil = 'lectura', tools = TOOLS, prefijo = PREFIJO, permitidos: permitidosDados = null, correrUna = null, userId = 'lagrange-lectura', toolCerrada = TOOL_CERRADA,
  // FEAT-252 D5 — Opcionales: sin ellos, el bucle de siempre (audit, review, plan). `alPaso(ev)` se entera de cada tool y
  // del texto entre tools; `notasPendientes()` devuelve las notas del usuario que entran antes del próximo pedido.
  alPaso = null, notasPendientes = null
}) {
  const m0 = motorDeLectura(motor);
  const ajustes = ajustesDeCorrida(motor, modelo, esfuerzo, { sinSonda, homeDir, perfil });
  if (ajustes.error) {
    return { ok: false, texto: '', error: ajustes.error, causa: ajustes.causa || null, cancelado: false, uso: null, pasos: 0, herramientas: 0, archivos: 0, modeloReal: modelo, motor, duracion: 0 };
  }
  const correr = ejecutar || m0.ejecutar;
  const nombre = m0.nombre;
  // FEAT-248 (D2, R2 F2) — Un modelo que Go traduce no lleva `user_id`, pise lo que pise: también el de `editarRepo`.
  const idUsuario = motor === 'opencode-go' && traducidoGo(ajustes.modelo) ? null : userId;
  const headers = m0.sesion ? { 'x-opencode-session': uuid() } : null;
  const inicio = ahora();
  const plazo = inicio + timeoutMinutes * 60 * 1000;
  const permitidos = permitidosDados || listarPermitidos(raiz);
  const messages = [{ role: 'user', content: `${prefijo}${prompt}` }];
  const total = Object.fromEntries(CAMPOS_USO.map((k) => [k, 0]));
  let pasos = 0;
  let herramientas = 0;
  let lecturas = 0;
  let avisado = false;
  let motivoAviso = null;
  let ultimoPrompt = 0;
  let modeloReal = ajustes.modelo;
  // BE-198 (R2 F1) — Las notas que entraron al hilo y todavía no tuvieron respuesta del modelo: si el bucle termina sin
  // ella (falla, plazo, cancelación), no llegaron, y quien las mandó tiene que enterarse (`notasNoEntregadas`).
  let sinRespuesta = [];
  const fin = (extra) => ({
    ok: false, texto: '', error: null, cancelado: false, uso: { ...total }, pasos, herramientas, lecturas, archivos: permitidos.size,
    modeloReal, motor, duracion: (ahora() - inicio) / 1000, avisado, motivoAviso,
    ...(sinRespuesta.length ? { notasNoEntregadas: [...sinRespuesta] } : {}), ...extra
  });
  // FEAT-252 D5 — Quien escucha nunca corta el bucle.
  // BE-197 (H2) — Cada evento lleva los tokens que van de esta llamada, para que el pie del Taller los muestre en vivo.
  const avisar = (ev) => { if (typeof alPaso === 'function') { try { alPaso({ ...ev, tokens: total.total_tokens }); } catch {} } };
  // BE-198 (P2, R1 F4) — Una respuesta final que siguió por una nota tardía: si la vuelta de la nota falla (no por
  // cancelación), vale esa respuesta en vez del error.
  let finalPrevio = null;
  const fallo = (extra) => (finalPrevio ? fin({ ok: true, texto: finalPrevio }) : fin(extra));

  // R3 F5 — Si algo lanza (el ejecutor, una tool), la excepción sigue su camino, pero lleva las notas que no tuvieron
  // respuesta: `editarRepo` las devuelve en `notasNoEntregadas` y la cola las avisa.
  try {
    for (let paso = 1; paso <= maxPasos; paso++) {
      if (signal && signal.aborted) return fin({ cancelado: true, error: 'Cancelado.' });
      // FEAT-252 D5 (R1 N6) — Las notas entran acá: arriba del pedido, después de todos los mensajes `tool` del paso
      // anterior. Nunca entre un `assistant(tool_calls)` y sus respuestas.
      if (typeof notasPendientes === 'function') {
        let notas = [];
        try { notas = notasPendientes() || []; } catch {}
        for (const t of notas) if (typeof t === 'string' && t) { messages.push({ role: 'user', content: t }); sinRespuesta.push(t); avisar({ paso, tipo: 'nota', texto: t.slice(0, 300) }); }
      }
      const restante = plazo - ahora();
      if (restante <= 0) return fallo({ error: `${nombre} pasó los ${timeoutMinutes} minutos sin terminar el informe (paso ${paso}).` });
      if (!avisado && (paso >= maxPasos - MARGEN_FINAL || ultimoPrompt > TOPE_CONTEXTO)) {
        // FEAT-252 (impl R1 F5) — Por qué se cerraron las tools: el tope de pasos o el de contexto.
        motivoAviso = ultimoPrompt > TOPE_CONTEXTO ? 'contexto' : 'pasos';
        messages.push({ role: 'user', content: AVISO_FINAL });
        avisado = true;
      }
      pasos = paso;
      const crudo = await correr(
        { url: m0.url, cuerpo: armarCuerpo({ messages, esfuerzo: ajustes.esfuerzo, modelo: ajustes.modelo, thinking: ajustes.thinking, tools, userId: idUsuario }), hiloPrevisto: null, user: null, ...(headers ? { headers } : {}) },
        { timeoutMinutes: restante / 60000, minutosTotales: timeoutMinutes, signal, ...(leer ? { leer } : {}), ...(fetchImpl ? { fetchImpl } : {}) }
      );
      if (crudo.cancelled) return fin({ cancelado: true, error: 'Cancelado.' });
      if (!crudo.success) {
        const error = crudo.status === 400
          ? `${nombre} rechazó el pedido en el paso ${paso} (contexto excedido o pedido inválido).`
          : `${crudo.error || `${nombre} no respondió.`} (paso ${paso})`;
        // FEAT-248 (R3 F4) — Un 400 de Go en una corrida real de un derivado deja su sonda de este perfil en `falla`: la
        // siguiente no repite el pedido. La sonda misma (`sinSonda`) guarda su propio resultado.
        if (crudo.status === 400 && motor === 'opencode-go' && !sinSonda) {
          sondasGo.tumbarPorRechazo(ajustes.modelo, perfil, crudo.error, homeDir ? { homeDir } : {});
        }
        // FEAT-206 — La causa del ejecutor primero (solo él distingue el 429 upstream de Go); si no la trae, por status.
        return fallo({ error, causa: crudo.causa !== undefined ? crudo.causa : causaPorEstado(crudo.status) });
      }
      const j = crudo.respuesta || {};
      sumarUso(total, m0.usoDe(j.usage));
      ultimoPrompt = (j.usage && j.usage.prompt_tokens) || 0;
      if (j.model) modeloReal = j.model;
      const eleccion = Array.isArray(j.choices) ? j.choices[0] : null;
      const m = eleccion && eleccion.message;
      if (!m) return fallo({ error: `${nombre} devolvió una respuesta sin mensaje (paso ${paso}).` });
      if (m0.finFallido[eleccion.finish_reason]) return fallo({ error: `${m0.finFallido[eleccion.finish_reason]} (paso ${paso})` });
      const llamadas = protocolo.llamadasDe(m);
      messages.push(protocolo.mensajeAsistente(m, { rellenarRazon: m0.rellenarRazon }));
      if (!llamadas.length) {
        const texto = typeof m.content === 'string' ? m.content.trim() : '';
        if (!texto) return fallo({ error: `${nombre} devolvió un informe vacío (paso ${paso}).` });
        // R3 F1 — Las notas tuvieron respuesta recién con un texto: una respuesta vacía no cuenta.
        sinRespuesta = [];
        // BE-198 (P2) — Una nota que llegó mientras escribía la respuesta final: un pedido más, si hay lugar (los pasos, el
        // aviso de cierre y el tope de contexto, el mismo predicado del aviso; R1 F4). Si no hay lugar, la nota queda en la
        // cola y quien la mandó la ve como no entregada. R2 F7: una vuelta por cada respuesta final que encuentra notas, mientras
        // haya lugar; las notas que llegan juntas van en la misma vuelta.
        if (typeof notasPendientes === 'function' && paso < maxPasos && !avisado && ultimoPrompt <= TOPE_CONTEXTO) {
          let tardias = [];
          try { tardias = (notasPendientes() || []).filter((t) => typeof t === 'string' && t); } catch {}
          if (tardias.length) {
            finalPrevio = texto;
            for (const t of tardias) { messages.push({ role: 'user', content: t }); sinRespuesta.push(t); avisar({ paso: paso + 1, tipo: 'nota', texto: t.slice(0, 300) }); }
            continue;
          }
        }
        return fin({ ok: true, texto });
      }
      sinRespuesta = [];
      if (paso === maxPasos) break;
      const entre = typeof m.content === 'string' ? m.content.trim() : '';
      if (entre) avisar({ paso, tipo: 'texto', texto: entre.slice(0, 300) });
      for (const tc of llamadas) {
        const { args, error } = protocolo.leerArgumentos(tc);
        let salida = error;
        // Pasado el aviso, nada corre: solo cuentan las tools que se ejecutaron.
        if (avisado) salida = toolCerrada;
        else herramientas += 1;
        if (salida === undefined) {
          const nombreTool = protocolo.nombreDe(tc);
          salida = correrUna
            ? await correrUna(nombreTool, args)
            : await correrTool(raiz, permitidos, nombreTool, args, grep ? { grep } : {});
          if (trajoCodigo(nombreTool, salida)) lecturas += 1;
          avisar({ paso, tipo: 'tool', tool: nombreTool, args: args || {}, salida });
        } else {
          avisar({ paso, tipo: 'tool', tool: protocolo.nombreDe(tc), args: args || {}, salida, cerrada: avisado });
        }
        messages.push(protocolo.mensajeTool(tc, salida.slice(0, MAX_SALIDA)));
      }
    }
  } catch (err) {
    if (sinRespuesta.length && err && typeof err === 'object') err.notasNoEntregadas = [...sinRespuesta];
    throw err;
  }
  return fallo({ error: `${nombre} no escribió el informe tras ${maxPasos} pasos.` });
}

// ---------------------------------------------------------------- la instantánea

/** `<realpath(tmp)>/lagrange-deepseek-lectura`: `prepararDestino` rechaza un destino que pasa por un enlace (macOS: /var). */
function raizTemporal(tmp = os.tmpdir()) {
  return path.join(fs.realpathSync(tmp), 'lagrange-deepseek-lectura');
}

/** Borra las instantáneas de más de 6 h: un proceso que murió, o un borrado que Windows bloqueó. */
function barrerViejas(raiz, ahora = Date.now()) {
  let entradas = [];
  try { entradas = fs.readdirSync(raiz, { withFileTypes: true }); } catch { return; }
  for (const e of entradas) {
    if (!e.isDirectory()) continue;
    const dir = path.join(raiz, e.name);
    try { if (ahora - fs.statSync(dir).mtimeMs > VIEJA_MS) fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

/**
 * Arma la instantánea de `repo`, corre `revisarConLectura` sobre ella y la
 * borra. `{ ...resultado, instantanea: { archivos, excluidos } }`, o
 * `{ ok: false, error }` si no se pudo armar (p. ej. no es un repo git).
 */
async function revisarRepo({ repo, denyPaths = [], tmp, modoSnapshot = null, maxArchivoBytes = undefined, instantanea = require('../lib/instantanea.js'), enLugar = false, ...opciones }) {
  // Sin key no se copia el repo para nada (el ejecutor la vuelve a leer en cada paso).
  const m0 = motorDeLectura(opciones.motor || 'deepseek');
  // S2 — Un modelo de Go que no puede leer tampoco copia el repo.
  const ajustes = ajustesDeCorrida(opciones.motor || 'deepseek', opciones.modelo, opciones.esfuerzo, { sinSonda: opciones.sinSonda, homeDir: opciones.homeDir });
  // FEAT-206 — Con la causa (sin sondas vigentes, sin key): con ella el rol de lectura cae a su respaldo.
  if (ajustes.error) return { ok: false, texto: '', error: ajustes.error, causa: ajustes.causa || null, cancelado: false, uso: null, pasos: 0, herramientas: 0, motor: opciones.motor || 'deepseek' };
  const sinKey = opciones.ejecutar ? null : normalizarKey(await (opciones.leer || m0.leer)());
  if (sinKey && !sinKey.key) {
    return { ok: false, texto: '', error: textoFalta(m0.variable, sinKey.motivo, 'en el .env unificado del bridge'), causa: 'sin-key', cancelado: false, uso: null, pasos: 0, herramientas: 0, motor: opciones.motor || 'deepseek' };
  }
  // FEAT-249 (H1) — Un encargo lee la carpeta en el lugar: sin instantánea, con la lista de permitidos que armó quien
  // llama (`git ls-files` menos `deny_paths`). El confinamiento es el de siempre (`resolver`, `dentroDeLaRaiz`).
  if (enLugar) {
    if (!(opciones.permitidos instanceof Set)) return { ok: false, texto: '', error: 'falta la lista de archivos de la carpeta', cancelado: false, uso: null, pasos: 0, herramientas: 0 };
    return revisarConLectura({ ...opciones, raiz: fs.realpathSync(repo) });
  }
  const base = raizTemporal(tmp);
  fs.mkdirSync(base, { recursive: true });
  barrerViejas(base);
  const destino = path.join(base, crypto.randomUUID());
  try {
    let inst;
    try {
      const modo = modoSnapshot || instantanea.modoSnapshotConfigurado();
      inst = instantanea.instantaneaDeTrabajo({ repo, destino, raizPermitida: base, denyPaths, modoSnapshot: modo, maxArchivoBytes });
    } catch (err) {
      return { ok: false, texto: '', error: `no se pudo armar la instantánea del repo: ${err.message}`, cancelado: false, uso: null, pasos: 0, herramientas: 0 };
    }
    const r = await revisarConLectura({ ...opciones, raiz: inst.destino });
    return { ...r, instantanea: { archivos: inst.archivos, excluidos: inst.excluidos, omitidos: inst.omitidos.length, omitidosPorTamano: inst.omitidosPorTamano.length, bytesOmitidos: inst.bytesOmitidos, modoSnapshot: inst.modoSnapshot, aviso: inst.aviso || null } };
  } finally {
    try { fs.rmSync(destino, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  }
}

module.exports = {
  MODELO: MODELO_DEEPSEEK, MOTORES, motorDeLectura, CLAVES_DEL_CUERPO, MAX_PASOS, MARGEN_FINAL, TOPE_CONTEXTO, AVISO_FINAL, TOOL_CERRADA, PREFIJO, PREFIJO_ENCARGO, TOOLS, GREP_MS, RE_ENV,
  listarPermitidos, normalizar, resolver, correrTool, grepEnWorker, armarCuerpo, ajustesDeCorrida,
  revisarConLectura, raizTemporal, barrerViejas, revisarRepo, trajoCodigo
};
