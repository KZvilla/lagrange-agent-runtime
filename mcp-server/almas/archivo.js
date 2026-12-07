/**
 * FEAT-171 — El archivo de un alma: lo que salió de la memoria caliente, legible.
 *
 * FEAT-237 D2 — Partido por mes, sin tope global:
 *
 *   <alma>/archivo/AAAA-MM.md        lo archivado de esa alma (`m…`, `tm…`)
 *   _archivo-usuario/AAAA-MM.md      lo archivado de `usuario.md`, compartido (`u…`, `tu…`)
 *
 * El compartido empieza con `_`: `rutas.listarClaves()` toma como alma toda
 * carpeta que cumpla `CLAVE_VALIDA`, y `archivo-usuario` la cumplía. Sin punto
 * inicial, para que se vea en Obsidian. Cada partición tiene su tope
 * (`TOPE_BYTES`); una llena sigue en `AAAA-MM-2.md`.
 *
 * Una entrada por línea, el mismo formato que la memoria más un tema opcional
 * (tag de Obsidian: el directorio de almas se puede abrir como vault):
 *
 *   - [m5] [2026-09-12] estuvo considerando comprar un juego de mesa #juegos
 *
 * No es `recuerdos.js` a propósito: acá los ids vienen de afuera (el de la
 * entrada archivada, o uno sintético `tm…`/`tu…` en base 36) y nunca se
 * renumeran. El parser de la memoria no acepta esos ids y le daría uno nuevo a
 * la línea. Una línea que no se entiende (edición a mano) se conserva tal cual y
 * no entra en las búsquedas.
 *
 * La migración: el archivo de antes (`<alma>/archivo.md`, `archivo-usuario.md`)
 * se lee como si ya estuviera partido, y la primera escritura lo reparte por la
 * fecha de cada entrada, escribe las particiones y recién después lo renombra a
 * `.migrado`. Si se corta a la mitad, el original sigue ahí y la próxima
 * escritura la rehace entera, pisando las particiones. Las líneas sin fecha o
 * editadas a mano van tal cual a la partición del mes de la migración.
 * Deshacerla es volver a poner el `.migrado` en su lugar.
 *
 * Un solo lock por directorio (`<dir>/.lock`) para escribir, fusionar, olvidar
 * y migrar.
 */

const fs = require('node:fs');
const path = require('node:path');
const { conLock, escribirAtomico, leerTexto } = require('./archivos.js');
const { escanear } = require('./escaneo.js');
const rutas = require('./rutas.js');
// FEAT-237 D9 — Una sola constante para lo que escribe el alma (bloque, memoria y archivo).
const { MAX_TEXTO } = require('./bloque.js');

// Lo mismo que `plegar` de `conocimiento/buscar.js` (FEAT-129): sin tildes y en
// minúsculas. Copiado y no requerido: `almas/` viaja sola (el bridge la carga
// desde su copia del plugin).
function plegar(texto) {
  return String(texto ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

const TOPE_BYTES = 64 * 1024;
const LIMITE = 3;
const DIR_COMPARTIDO = '_archivo-usuario';
const SUFIJO_MIGRADO = '.migrado';
// FEAT-237 D5 — Lo que se le antepone al texto viejo de un `reemplazar`. El archivo
// le hace lugar: una entrada de `MAX_TEXTO` no pierde su final.
const PREFIJO_SUPERADO_MAX = '[superado por m99999] '.length;
const MAX_TEXTO_ARCHIVO = MAX_TEXTO + PREFIJO_SUPERADO_MAX;

const LINEA = /^\s*[-*]\s*\[(t?[mu][0-9a-z]+)\]\s*\[(\d{4}-\d{2}-\d{2})\]\s*(.*)$/i;
const ID_VALIDO = /^t?[mu][0-9a-z]+$/;
const TEMA_FINAL = /\s+#([a-z0-9-]{1,30})\s*$/i;
const TEMA_VALIDO = /^[a-z0-9-]{1,30}$/;
const PARTICION = /^(\d{4}-\d{2})(?:-(\d+))?\.md$/;

// ---------------------------------------------------------------- rutas e ids

/** ¿El id es de algo que las almas saben del usuario (compartido)? */
function esCompartido(id) {
  return /^(?:u|tu)/.test(String(id || '').toLowerCase());
}

/** FEAT-237 D2 — El directorio de las particiones. */
function rutaDe(clave, compartido, env = process.env) {
  return compartido
    ? path.join(rutas.dirAlmas(env), DIR_COMPARTIDO)
    : path.join(rutas.rutasDe(clave, env).dir, 'archivo');
}

/** El archivo de antes de FEAT-237, de un solo `.md`. */
function rutaVieja(clave, compartido, env = process.env) {
  return compartido
    ? path.join(rutas.dirAlmas(env), 'archivo-usuario.md')
    : path.join(rutas.rutasDe(clave, env).dir, 'archivo.md');
}

/**
 * Id de un rechazo por tope o de un texto superado, que no tiene id de archivo
 * pero tiene que poder olvidarse. Lleva la letra del archivo de origen:
 * `olvidar` decide por ella en cuál de los dos archivos buscar.
 */
function idSintetico(prefijo, ahora = Date.now()) {
  return `t${prefijo === 'u' ? 'u' : 'm'}${ahora.toString(36)}`;
}

function temaValido(tema) {
  const t = String(tema || '').trim().replace(/^#/, '').toLowerCase();
  return TEMA_VALIDO.test(t) ? t : null;
}

// ---------------------------------------------------------------- formato

function parsear(texto) {
  const items = [];
  const vistos = new Set();
  for (const linea of String(texto || '').split(/\r?\n/)) {
    const m = LINEA.exec(linea);
    const id = m ? m[1].toLowerCase() : null;
    // Un id repetido a mano: la primera línea manda, la copia queda como texto.
    if (!m || vistos.has(id)) { items.push({ tipo: 'otra', linea }); continue; }
    vistos.add(id);
    let cuerpo = m[3].trim();
    let tema = null;
    const t = TEMA_FINAL.exec(cuerpo);
    if (t) { tema = t[1].toLowerCase(); cuerpo = cuerpo.slice(0, t.index).trim(); }
    items.push({ tipo: 'entrada', id, fecha: m[2], texto: cuerpo, tema });
  }
  while (items.length && items[items.length - 1].tipo === 'otra' && !items[items.length - 1].linea.trim()) items.pop();
  return { items };
}

function lineaDe(e) {
  return `- [${e.id}] [${e.fecha}] ${e.texto}${e.tema ? ` #${e.tema}` : ''}`;
}

function serializar(modelo) {
  return modelo.items.map(it => (it.tipo === 'otra' ? it.linea : lineaDe(it))).join('\n') + '\n';
}

function entradas(modelo) {
  return modelo.items.filter(it => it.tipo === 'entrada');
}

// ---------------------------------------------------------------- el almacén

function hoyIso() {
  return new Date().toISOString().slice(0, 10);
}

/** Los nombres de las particiones del directorio, en orden de mes y de número. */
function nombresDeParticiones(dir) {
  let nombres;
  try { nombres = fs.readdirSync(dir); } catch (err) { if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return []; throw err; }
  return nombres.filter(n => PARTICION.test(n)).sort(compararNombres);
}

function compararNombres(a, b) {
  const [, ma, na] = PARTICION.exec(a);
  const [, mb, nb] = PARTICION.exec(b);
  return ma.localeCompare(mb) || (Number(na || 1) - Number(nb || 1));
}

/** El archivo de antes, repartido en memoria por mes. Una línea `otra` va a la partición de `hoy`. */
function repartir(texto, hoy) {
  const particiones = new Map();
  const de = (mes) => {
    const nombre = `${mes}.md`;
    if (!particiones.has(nombre)) particiones.set(nombre, { items: [] });
    return particiones.get(nombre);
  };
  for (const it of parsear(texto).items) {
    if (it.tipo === 'otra') {
      if (it.linea.trim()) de(hoy.slice(0, 7)).items.push(it);
      continue;
    }
    de(it.fecha.slice(0, 7)).items.push(it);
  }
  // Una partición que se pasa del tope sigue en `-2`, `-3`…
  for (const [nombre, modelo] of [...particiones]) {
    if (Buffer.byteLength(serializar(modelo), 'utf8') <= TOPE_BYTES) continue;
    const mes = nombre.slice(0, 7);
    particiones.delete(nombre);
    let n = 1;
    let actual = { items: [] };
    for (const it of modelo.items) {
      const prueba = { items: [...actual.items, it] };
      if (actual.items.length && Buffer.byteLength(serializar(prueba), 'utf8') > TOPE_BYTES) {
        particiones.set(n === 1 ? `${mes}.md` : `${mes}-${n}.md`, actual);
        n++;
        actual = { items: [it] };
      } else {
        actual = prueba;
      }
    }
    particiones.set(n === 1 ? `${mes}.md` : `${mes}-${n}.md`, actual);
  }
  return particiones;
}

/**
 * Lo que hay en disco: `{dir, vieja, sinMigrar, particiones: Map<nombre, modelo>}`.
 * Sin migrar, las particiones salen del archivo de antes, en memoria.
 */
function cargar(clave, compartido, env, hoy = hoyIso()) {
  const dir = rutaDe(clave, compartido, env);
  const vieja = rutaVieja(clave, compartido, env);
  const textoViejo = fs.existsSync(vieja) ? leerTexto(vieja) : null;
  if (textoViejo !== null) return { dir, vieja, sinMigrar: true, particiones: repartir(textoViejo, hoy) };
  const particiones = new Map();
  for (const nombre of nombresDeParticiones(dir)) particiones.set(nombre, parsear(leerTexto(path.join(dir, nombre))));
  return { dir, vieja, sinMigrar: false, particiones };
}

/**
 * Escribe las particiones `cambiadas`. Sin migrar, escribe TODAS (pisando las que
 * hubiera de un intento cortado) y después renombra el archivo de antes.
 */
function guardar(almacen, cambiadas) {
  fs.mkdirSync(almacen.dir, { recursive: true });
  if (almacen.sinMigrar) {
    for (const nombre of nombresDeParticiones(almacen.dir)) {
      if (!almacen.particiones.has(nombre)) fs.unlinkSync(path.join(almacen.dir, nombre));
    }
    for (const [nombre, modelo] of almacen.particiones) escribirAtomico(path.join(almacen.dir, nombre), serializar(modelo));
    fs.renameSync(almacen.vieja, `${almacen.vieja}${SUFIJO_MIGRADO}`);
    almacen.sinMigrar = false;
    return;
  }
  for (const nombre of cambiadas) {
    const modelo = almacen.particiones.get(nombre);
    const ruta = path.join(almacen.dir, nombre);
    // Una partición que quedó vacía (olvidar la última entrada) se borra.
    if (!modelo.items.some(it => it.tipo === 'entrada' || it.linea.trim())) { try { fs.unlinkSync(ruta); } catch {} continue; }
    escribirAtomico(ruta, serializar(modelo));
  }
}

function conLockDelDirectorio(clave, compartido, env, fn) {
  const dir = rutaDe(clave, compartido, env);
  fs.mkdirSync(dir, { recursive: true });
  // `conLock` agrega `.lock` a la ruta: con el separador al final queda `<dir>/.lock`.
  return conLock(dir + path.sep, fn);
}

/** Todas las entradas del almacén, con su partición: `[{nombre, i, entrada}]`. */
function todas(almacen) {
  const salida = [];
  for (const [nombre, modelo] of almacen.particiones) {
    modelo.items.forEach((it, i) => { if (it.tipo === 'entrada') salida.push({ nombre, i, entrada: it }); });
  }
  return salida;
}

/** La partición en la que entra `e`: la última de su mes, o la siguiente si se pasaría del tope. */
function particionPara(almacen, e) {
  const mes = e.fecha.slice(0, 7);
  const delMes = [...almacen.particiones.keys()].filter(n => PARTICION.exec(n)[1] === mes).sort(compararNombres);
  if (!delMes.length) {
    almacen.particiones.set(`${mes}.md`, { items: [] });
    return `${mes}.md`;
  }
  const ultima = delMes[delMes.length - 1];
  const modelo = almacen.particiones.get(ultima);
  if (Buffer.byteLength(serializar({ items: [...modelo.items, e] }), 'utf8') <= TOPE_BYTES) return ultima;
  const n = Number(PARTICION.exec(ultima)[2] || 1) + 1;
  const nueva = `${mes}-${n}.md`;
  almacen.particiones.set(nueva, { items: [] });
  return nueva;
}

/** Lectura sin lock, para mostrar y buscar. Nunca para decidir una escritura. En orden de fecha. */
function leer(clave, { compartido = false, env = process.env } = {}) {
  return todas(cargar(clave, compartido, env)).map(x => x.entrada).sort((a, b) => a.fecha.localeCompare(b.fecha));
}

/**
 * FEAT-237 D2 — Migra el archivo de antes, si queda. `{migrado: bool, particiones: n}`.
 * Escribir ya migra solo; esto es para hacerlo a propósito (arranque, tests).
 */
function migrar(clave, { compartido = false, env = process.env, hoy = hoyIso() } = {}) {
  if (!fs.existsSync(rutaVieja(clave, compartido, env))) return { migrado: false, particiones: 0 };
  return conLockDelDirectorio(clave, compartido, env, () => {
    const almacen = cargar(clave, compartido, env, hoy);
    if (!almacen.sinMigrar) return { migrado: false, particiones: almacen.particiones.size };
    guardar(almacen, []);
    return { migrado: true, particiones: almacen.particiones.size };
  });
}

// ---------------------------------------------------------------- escritura

/** La entrada lista para escribir, o `{ motivo }`. */
function normalizarEntrada(e, hoy) {
  const id = String((e && e.id) || '').trim().toLowerCase();
  if (!ID_VALIDO.test(id)) return { motivo: 'id inválido' };
  const escaneo = escanear(e.texto);
  if (!escaneo.ok) return { motivo: escaneo.motivo };
  const texto = escaneo.texto.slice(0, MAX_TEXTO_ARCHIVO);
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(e.fecha || '') ? e.fecha : hoy;
  return { entrada: { tipo: 'entrada', id, fecha, texto, tema: temaValido(e.tema) } };
}

/**
 * Escribe entradas bajo el lock del directorio. Un id que ya está, en cualquier
 * partición, reemplaza su línea; con `dedupTexto` (importar, migrar, volcar),
 * una entrada con el mismo texto que otra ya archivada no entra. Sin tope
 * global: una partición llena sigue en la siguiente.
 *
 * `{ok: true, escritas: [ids], duplicadas: [ids], rechazadas: [{id, motivo}]}`.
 * Con `simular`, no toma el lock ni escribe nada (tampoco migra).
 * Lanza `ErrorLock` como `recuerdos.aplicar`.
 */
function escribir(clave, nuevas, { compartido = false, dedupTexto = false, simular = false, env = process.env, hoy = hoyIso() } = {}) {
  const hacer = () => {
    const almacen = cargar(clave, compartido, env, hoy);
    const escritas = [];
    const duplicadas = [];
    const rechazadas = [];
    const cambiadas = new Set();
    for (const cruda of nuevas || []) {
      const n = normalizarEntrada(cruda, hoy);
      if (n.motivo) { rechazadas.push({ id: (cruda && cruda.id) || null, motivo: n.motivo }); continue; }
      const e = n.entrada;
      if (esCompartido(e.id) !== Boolean(compartido)) { rechazadas.push({ id: e.id, motivo: 'id de otro archivo' }); continue; }
      const existente = todas(almacen).find(x => x.entrada.id === e.id);
      if (existente) {
        if (dedupTexto) { duplicadas.push(e.id); continue; }
        almacen.particiones.get(existente.nombre).items[existente.i] = e;
        cambiadas.add(existente.nombre);
        escritas.push(e.id);
        continue;
      }
      if (dedupTexto && todas(almacen).some(x => plegar(x.entrada.texto) === plegar(e.texto))) { duplicadas.push(e.id); continue; }
      const nombre = particionPara(almacen, e);
      almacen.particiones.get(nombre).items.push(e);
      cambiadas.add(nombre);
      escritas.push(e.id);
    }
    if (!escritas.length) {
      // Todo rechazado no es un éxito: quien archiva no puede soltar la entrada.
      // Solo duplicados (importar dos veces) sí lo es.
      if (rechazadas.length && !duplicadas.length) return { ok: false, motivo: rechazadas[0].motivo, escritas, duplicadas, rechazadas };
      return { ok: true, escritas, duplicadas, rechazadas };
    }
    if (!simular) guardar(almacen, cambiadas);
    return { ok: true, escritas, duplicadas, rechazadas };
  };
  return simular ? hacer() : conLockDelDirectorio(clave, compartido, env, hacer);
}

/** Lo mismo que `escribir`, para importar y migrar: nunca pisa, deduplica por id y por texto. */
function fusionar(clave, nuevas, opciones = {}) {
  return escribir(clave, nuevas, { ...opciones, dedupTexto: true });
}

/**
 * Borra una entrada por id, en la partición en la que esté. El archivo se elige
 * por el id (`u…`/`tu…` → el compartido). `{ok: true, borrado: bool, texto?}`.
 * Lanza `ErrorLock`.
 */
function olvidar(clave, id, { env = process.env } = {}) {
  const idNorm = String(id || '').trim().toLowerCase();
  if (!ID_VALIDO.test(idNorm)) return { ok: false, motivo: 'id inválido', borrado: false };
  const compartido = esCompartido(idNorm);
  const dir = rutaDe(clave, compartido, env);
  if (!fs.existsSync(dir) && !fs.existsSync(rutaVieja(clave, compartido, env))) return { ok: true, borrado: false };
  return conLockDelDirectorio(clave, compartido, env, () => {
    const almacen = cargar(clave, compartido, env);
    const x = todas(almacen).find(y => y.entrada.id === idNorm);
    if (!x) return { ok: true, borrado: false };
    const [quitada] = almacen.particiones.get(x.nombre).items.splice(x.i, 1);
    guardar(almacen, [x.nombre]);
    return { ok: true, borrado: true, texto: quitada.texto };
  });
}

// ---------------------------------------------------------------- búsqueda

// Lo que no dice de qué se habla: artículos, preposiciones, pronombres, saludos
// y muletillas, y los verbos de relleno con sus formas frecuentes. Plegado (sin
// tildes). Las palabras de menos de 3 letras ya no cuentan.
const VACIAS = new Set(`
  que los las del por con una uno unos unas sin sus mis tus para pero como cual cuales cuando donde quien quienes
  este esta esto estos estas ese esa eso esos esas aquel aquella aquello ello ella ellas ellos nos vos usted ustedes
  mio mia tuyo tuya suyo suya nuestro nuestra algo alguien nada nadie todo toda todos todas otro otra otros otras
  mas muy menos tan tanto tanta poco mucho mucha muchos muchas bien mal aca alla aqui ahi alli asi aun ahora hoy ayer
  manana luego despues antes siempre nunca tambien tampoco igual entonces porque pues sino solo ademas casi mientras
  hasta desde entre sobre bajo contra hacia segun tras durante mediante
  hola buenas buen buenos dias tardes noches gracias dale che bueno listo okay vale chau adios porfa favor perdon
  mira dime decime contame sabes sabias acordas acuerdas recordas recuerdas oye eh ah ja jaja jajaja
  ser soy eres sos es somos son era eras eramos eran fue fui fuiste fueron sido siendo sea sean seria
  estar estoy estas esta estamos estan estaba estabas estaban estuve estuvo estuviste estuvimos estuvieron estado estando este
  haber hay he has ha hemos han habia habias habian hubo habra habria haya
  tener tengo tenes tienes tiene tenemos tienen tenia tenias tenian tuve tuvo tuvimos tenido teniendo
  hacer hago haces hace hacemos hacen hacia hice hizo hicimos hecho haciendo haga
  ir voy vas va vamos van iba ibas iban ido yendo vaya
  poder puedo podes puedes puede podemos pueden podia pude pudo podria
  decir digo decis dices dice decimos dicen dije dijo dicho diciendo
  querer quiero queres quieres quiere queremos quieren queria quise quiso
  dar doy das da dan dio
  ver veo ves ve vemos ven vio visto
  saber se sabe sabemos saben supe supo
  pasar paso pasa pasan pasaba
`.split(/\s+/).filter(Boolean));

const MIN_TOKEN = 3;
const PREFIJO = 5;

function tokensSignificativos(texto) {
  const salida = new Set();
  for (const t of plegar(texto).split(/[^\p{L}\p{N}]+/u)) {
    if (t.length >= MIN_TOKEN && !VACIAS.has(t)) salida.add(t);
  }
  return [...salida];
}

function sinPlural(t) {
  if (t.length > 4 && t.endsWith('es')) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith('s')) return t.slice(0, -1);
  return t;
}

/** Iguales sin el plural, o con 5 letras o más y el mismo comienzo (`juego`/`juegos`, `configuración`/`configuró`). */
function coinciden(a, b) {
  if (a === b || sinPlural(a) === sinPlural(b)) return true;
  return a.length >= PREFIJO && b.length >= PREFIJO && a.slice(0, PREFIJO) === b.slice(0, PREFIJO);
}

/** Cuántos tokens del mensaje aparecen en la entrada (el tema cuenta como un token más). */
function puntaje(tokensMensaje, entrada) {
  const deEntrada = tokensSignificativos(`${entrada.texto} ${entrada.tema || ''}`);
  return tokensMensaje.filter(t => deEntrada.some(e => coinciden(t, e))).length;
}

/**
 * El umbral: dos coincidencias, o una si el mensaje dice una sola cosa de 5
 * letras o más. Sin `estricto` (el buscador de la consola, donde la consulta es
 * a propósito y no una charla), alcanza una coincidencia: `bot` encuentra `bot`.
 */
function califica(tokensMensaje, p, estricto = true) {
  if (!estricto) return p >= 1;
  if (p >= 2) return true;
  return p >= 1 && tokensMensaje.length === 1 && tokensMensaje[0].length >= PREFIJO;
}

/**
 * Hasta `limite` entradas del archivo del alma y del compartido que vienen al
 * caso para `mensaje`. Cada candidata vuelve a pasar `escanear()`: el archivo
 * se puede editar a mano o venir de un import. `omitidas` son las que no
 * pasaron (para el diario). Nunca lanza.
 *
 * `{ resultados: [{id, fecha, texto, tema, puntaje}], omitidas: [ids] }`.
 */
function buscar(clave, mensaje, { env = process.env, limite = LIMITE, estricto = true } = {}) {
  const tokensMensaje = tokensSignificativos(mensaje);
  if (!tokensMensaje.length) return { resultados: [], omitidas: [] };
  let todas;
  try {
    todas = [...leer(clave, { env }), ...leer(clave, { compartido: true, env })];
  } catch {
    return { resultados: [], omitidas: [] };
  }
  const candidatas = todas
    .map(e => ({ ...e, puntaje: puntaje(tokensMensaje, e) }))
    .filter(e => califica(tokensMensaje, e.puntaje, estricto))
    .sort((a, b) => (b.puntaje - a.puntaje) || String(b.fecha).localeCompare(String(a.fecha)));
  const resultados = [];
  const omitidas = [];
  for (const e of candidatas) {
    if (resultados.length >= limite) break;
    const r = escanear(e.texto);
    if (!r.ok) { omitidas.push(e.id); continue; }
    resultados.push({ id: e.id, fecha: e.fecha, texto: r.texto, tema: e.tema, puntaje: e.puntaje });
  }
  return { resultados, omitidas };
}

module.exports = {
  TOPE_BYTES,
  LIMITE,
  MAX_TEXTO_ARCHIVO,
  DIR_COMPARTIDO,
  ID_VALIDO,
  VACIAS,
  esCompartido,
  rutaDe,
  rutaVieja,
  idSintetico,
  temaValido,
  parsear,
  serializar,
  leer,
  migrar,
  escribir,
  fusionar,
  olvidar,
  tokensSignificativos,
  coinciden,
  buscar
};
