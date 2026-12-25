/**
 * FEAT-276 — El bot de Telegram de un alma, desde su Panel: ponerlo, cambiarlo y quitarlo sin reiniciar el daemon.
 *
 * Acá se valida, se guarda el token en KeePassXC y se escriben las líneas del `.env`. Arrancar y parar un bot es de
 * `bot.js`, que entra por `iniciar` y `parar`. Un cambio por vez en todo el daemon.
 *
 * El token no sale nunca: ni en el estado, ni en un evento, ni en el log. Los motivos salen de `MOTIVOS`, una lista
 * cerrada; el mensaje de un error de red llevaría la URL, y la URL lleva el token.
 *
 * Plan: lagrange-desktop, docs/future-implementations/feat-276-bot-de-un-alma-desde-el-panel.md.
 */
import fs from 'node:fs';
import { parseEnv } from 'node:util';
import { leerBots, prefijoDeBot, FORMA_NOMBRE } from './bots.js';
import { botIdDeToken } from './state.js';
import { escribirAtomico } from './fs-atomico.js';

const FORMA_TOKEN = /^\d{6,}:[A-Za-z0-9_-]{20,}$/;
const TOPE_NOMBRE = 20;
const TOPE_ENTRADAS = 9;
// Lo que se espera a KeePassXC antes de arrancar sin los bots que dependen de él.
const TOPE_ARRANQUE_MS = 3000;
// Cuánto se sigue contando por qué no salió el último intento.
const FALLO_VIGENTE_MS = 10 * 60 * 1000;

const ASOCIAR = 'Lagrange no está asociado con esta base de KeePassXC: corré `node scripts/secretos.mjs asociar` en la carpeta del plugin';

/** Todo lo que se puede decir de un bot que no anda. */
export const MOTIVOS = Object.freeze({
  // KeePassXC
  bloqueada: 'la base de KeePassXC está bloqueada: desbloqueala',
  'sin-keepassxc': 'KeePassXC no está abierto, o no tiene activada la integración con el navegador',
  'sin-asociacion': ASOCIAR,
  'sin-entrada': 'KeePassXC no tiene esa entrada, o le negaste el acceso',
  ambigua: 'KeePassXC tiene más de una entrada con ese nombre',
  rechazado: 'KeePassXC rechazó el pedido',
  'sin-respuesta': 'KeePassXC no contestó: ¿quedó un diálogo abierto?',
  timeout: 'KeePassXC no contestó: ¿quedó un diálogo abierto?',
  'entrada-invalida': 'el nombre de la entrada no es válido',
  keepassxc: 'KeePassXC contestó algo que no se pudo validar',
  'entradas-llenas': 'ya hay demasiadas entradas con ese nombre en KeePassXC',
  'entrada-sin-token': 'lo que hay en esa entrada no es un token de BotFather',
  // Telegram
  'token-rechazado': 'Telegram no reconoce ese token',
  'sin-red': 'no se pudo hablar con Telegram: revisá la conexión',
  telegram: 'Telegram contestó con un error: probá de nuevo en un rato',
  'otro-programa': 'otro programa está usando este bot',
  'no-conecta': 'no se pudo conectar con Telegram; se vuelve a probar solo',
  // La instalación
  repetido: 'ese bot ya lo usa otro de esta instalación',
  usuarios: 'sus usuarios no están entre los permitidos',
  'token-invalido': 'su token falta o no tiene la forma de los de BotFather',
  'mal-configurado': 'su configuración en el .env tiene un error: mirá el registro del daemon',
  'sin-env': 'el daemon no cargó ningún .env donde guardarlo',
  'env-ilegible': 'no se pudo leer el .env',
  'env-raro': 'el .env tiene algo que no se puede cambiar sin tocar lo demás: hacelo a mano',
  'env-escribir': 'no se pudo escribir el .env',
  'sin-nombre': 'no quedó un nombre libre para ese bot',
  error: 'algo falló y no se cambió nada'
});

export class ErrorDeBot extends Error {
  constructor(codigo) {
    super(MOTIVOS[codigo] || MOTIVOS.error);
    this.name = 'ErrorDeBot';
    this.codigo = MOTIVOS[codigo] ? codigo : 'error';
  }
}

const CERRADO = 'KeePassXC no está abierto: abrilo y desbloquealo.';
/** Lo que se arregla esperando. El mismo conjunto que `ESPERABLES` de `secretos.js`, y el del contrato v2. */
export const CODIGOS_DE_ESPERA = Object.freeze(['bloqueada', 'sin-keepassxc', 'timeout', 'sin-respuesta']);
const codigoDeEspera = (e) => (e && CODIGOS_DE_ESPERA.includes(e.codigo) ? e.codigo : null);

/** El aviso por Telegram de los bots que esperan, o `null` si no hay nada que el usuario pueda hacer. `nombres`: cómo se llaman. */
export function textoDeEsperas(esperando, nombreDe = (clave) => clave) {
  const l = esperando.filter((x) => x.codigo === 'bloqueada' || x.codigo === 'sin-keepassxc');
  if (!l.length) return null;
  // Cada espera se entera por su lado: con una que ya lo vio cerrado, está cerrado.
  const cerrado = l.some((x) => x.codigo === 'sin-keepassxc');
  const nombres = l.map((x) => nombreDe(x.nombre));
  const quienes = nombres.length > 1 ? `${nombres.slice(0, -1).join(', ')} y ${nombres.at(-1)} esperan` : `${nombres[0]} espera`;
  return `🔐 ${quienes} a KeePassXC, que ${cerrado ? 'no está abierto' : 'está bloqueado'}. Cuando lo ${cerrado ? 'abras y lo desbloquees' : 'desbloquees'}, `
    + `${nombres.length > 1 ? 'sus bots se conectan solos' : 'su bot se conecta solo'}. Lagrange nunca te pide la contraseña por acá.`;
}

const deKeepass = (codigo) => (MOTIVOS[codigo] ? codigo : 'keepassxc');
const listaDe = (crudo) => String(crudo ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const esReferencia = (v) => /^\s*keepassxc:/i.test(String(v ?? ''));
const variablesDe = (nombre) => ['TOKEN', 'VINCULO', 'USUARIOS'].map((s) => `${prefijoDeBot(nombre)}${s}`);

/** El nombre del bot de un alma en `env`, o `null`. */
export function nombreDeAlma(env, clave) {
  return listaDe(env.TELEGRAM_BOTS)
    .find((n) => FORMA_NOMBRE.test(n) && String(env[`${prefijoDeBot(n)}VINCULO`] ?? '').trim() === `alma:${clave}`) ?? null;
}

/**
 * Un nombre libre para el bot de un alma: su clave, recortada; si choca, con un número. `general` es del bot general en
 * el vigía de servicios. Una variable suelta de un bot que ya no está en la lista también ocupa: puede ser un token que
 * el usuario dejó ahí.
 */
export function nombreLibre(envs, clave) {
  const ocupado = (n) => n === 'general' || envs.some((e) => listaDe(e.TELEGRAM_BOTS).includes(n)
    || variablesDe(n).some((v) => String(e[v] ?? '').trim() !== ''));
  for (let i = 1; i < 100; i++) {
    const sufijo = i === 1 ? '' : `-${i}`;
    const n = String(clave).slice(0, TOPE_NOMBRE - sufijo.length).replace(/-+$/, '') + sufijo;
    if (FORMA_NOMBRE.test(n) && !ocupado(n)) return n;
  }
  return null;
}

// ------------------------------------------------------------------------------
// El `.env`
// ------------------------------------------------------------------------------

const INICIO = '[ \\t]*(?:export[ \\t]+)?';
const reValor = (variable) => new RegExp(
  `^(${INICIO}${variable}[ \\t]*=[ \\t]*)("[^"\\r\\n]*"|'[^'\\r\\n]*'|\`[^\`\\r\\n]*\`|[^#\\r\\n]*?)([ \\t]*(?:#[^\\r\\n]*)?)$`, 'gm');
const reLinea = (variable) => new RegExp(`^${INICIO}${variable}[ \\t]*=[^\\r\\n]*(?:\\r\\n|\\n|$)`, 'gm');

/** Cambia el valor donde esté (con su comentario); si no está, agrega la línea al final. */
function fijar(texto, variable, valor, eol) {
  let estaba = false;
  const out = texto.replace(reValor(variable), (_, antes, _valor, despues) => { estaba = true; return `${antes}${valor}${despues}`; });
  if (estaba) return out;
  return `${out}${out && !out.endsWith('\n') ? eol : ''}${variable}=${valor}${eol}`;
}

/** Lo que dice `leerBots` de un `.env` sin resolver: cada referencia vale por un id propio, siempre el mismo. */
function botsDe(valores, entorno, propio = null) {
  const env = { ALLOWED_USER_IDS: entorno.ALLOWED_USER_IDS, TELEGRAM_BOT_TOKEN: entorno.TELEGRAM_BOT_TOKEN, ...valores };
  for (const [k, v] of Object.entries(env)) {
    if (!/^TELEGRAM_BOT(_[A-Z0-9_]+)?_TOKEN$/.test(k) || !esReferencia(v)) continue;
    env[k] = `9${[...Buffer.from(String(v).trim())].map((b) => String(b).padStart(3, '0')).join('')}:referencia`;
  }
  if (propio) env[propio.variable] = propio.token;
  return leerBots(env).bots.map((b) => ({ nombre: b.nombre, botId: b.botId, token: b.token, vinculo: b.vinculo, usuarios: [...b.usuarios] }));
}

/**
 * El texto del `.env` con el bot puesto (`valor`: la referencia; `token`: el de verdad, para comprobar) o quitado
 * (`valor: null`). Solo cambia las líneas de ese bot y `TELEGRAM_BOTS`. Antes de devolverlo comprueba que todo lo demás
 * se lea igual: si no, lanza y no se escribe nada.
 */
export function cambiarEnv(texto, { nombre, clave, valor = null, token = null, entorno = {} }) {
  const eol = texto.includes('\r\n') ? '\r\n' : '\n';
  const [vToken, vVinculo, vUsuarios] = variablesDe(nombre);
  let antes;
  try { antes = parseEnv(texto); } catch { throw new ErrorDeBot('env-ilegible'); }
  const nombres = listaDe(antes.TELEGRAM_BOTS);
  const quedan = valor === null ? nombres.filter((n) => n !== nombre) : nombres.includes(nombre) ? nombres : [...nombres, nombre];

  let nuevo = texto;
  if (quedan.join(',') !== nombres.join(',')) nuevo = fijar(nuevo, 'TELEGRAM_BOTS', quedan.join(','), eol);
  if (valor === null) {
    for (const v of [vToken, vVinculo, vUsuarios]) nuevo = nuevo.replace(reLinea(v), '');
  } else {
    nuevo = fijar(nuevo, vToken, valor, eol);
    if (String(antes[vVinculo] ?? '').trim() !== `alma:${clave}`) nuevo = fijar(nuevo, vVinculo, `alma:${clave}`, eol);
  }

  const despues = parseEnv(nuevo);
  const propias = new Set(['TELEGRAM_BOTS', vToken, vVinculo, ...(valor === null ? [vUsuarios] : [])]);
  const ajenas = (o) => JSON.stringify(Object.entries(o).filter(([k]) => !propias.has(k)).sort(([a], [b]) => (a < b ? -1 : 1)));
  const otros = (o, propio) => JSON.stringify(botsDe(o, entorno, propio).filter((b) => b.nombre !== nombre));
  const propio = valor === null ? null : { variable: vToken, token };
  const suyo = botsDe(despues, entorno, propio).find((b) => b.nombre === nombre);
  const bien = ajenas(antes) === ajenas(despues)
    && listaDe(despues.TELEGRAM_BOTS).join(',') === quedan.join(',')
    && otros(antes, null) === otros(despues, propio)
    && (valor === null
      ? !suyo && despues[vToken] === undefined && despues[vVinculo] === undefined
      : despues[vToken] === valor && suyo?.token === token && suyo.vinculo.ref === clave);
  if (!bien) throw new ErrorDeBot('env-raro');
  return nuevo;
}

// ------------------------------------------------------------------------------
// Telegram
// ------------------------------------------------------------------------------

/** `getMe` con ese token: `{ id, usuario }`. El error de `fetch` no se mira: su mensaje puede llevar la URL. */
export async function verificarToken(token, { fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  let estado = 0;
  let j = null;
  try {
    const r = await fetchImpl(`https://api.telegram.org/bot${token}/getMe`, { signal: AbortSignal.timeout(timeoutMs) });
    estado = r.status;
    j = await r.json();
  } catch {
    if (!estado) throw new ErrorDeBot('sin-red');
  }
  if (j?.ok === true && String(j.result?.id) === botIdDeToken(token)) return { id: String(j.result.id), usuario: j.result.username ? String(j.result.username) : null };
  throw new ErrorDeBot(estado === 401 || estado === 404 ? 'token-rechazado' : 'telegram');
}

const motivoDeCaida = (texto) => (/unauthorized|\b401\b/i.test(texto) ? MOTIVOS['token-rechazado']
  : /conflict|\b409\b/i.test(texto) ? MOTIVOS['otro-programa'] : MOTIVOS['no-conecta']);

function motivoDeDescarte(errores, nombre) {
  const e = errores.find((x) => x.startsWith(`Bot ${nombre} descartado:`)) || '';
  if (/usa el mismo bot/.test(e)) return MOTIVOS.repetido;
  if (/USUARIOS tiene IDs/.test(e)) return MOTIVOS.usuarios;
  if (/TOKEN falta/.test(e)) return MOTIVOS['token-invalido'];
  return MOTIVOS['mal-configurado'];
}

// ------------------------------------------------------------------------------
// El gestor
// ------------------------------------------------------------------------------

/**
 * - `archivoEnv()`: el `.env` que cargó el daemon, o `null`. `almas()`: las claves que hay.
 * - `secretos` y `keepassxc`: los módulos de `mcp-server/lib`.
 * - `iniciar(conf)` y `parar(clave, { conservar })`: los de `bot.js`; las dos devuelven una promesa.
 * - `vivo(botId)`: `{ caido, usuario }` del bot en este proceso, o `null`. `caidos()`: los del vigía.
 * - `tapar(valor)`: que ese valor no salga en el log ni en los eventos.
 * - `publicar(clave, estado)`: el evento `bot.cambio`. `olvidarSecretos()`: la caché del intermediario.
 */
export function crearGestorDeBots({
  env = process.env, archivoEnv, almas, secretos, keepassxc, iniciar, parar, vivo, caidos = () => [],
  tapar = () => {}, publicar = () => {}, olvidarSecretos = () => {}, verificar = verificarToken,
  escribir = escribirAtomico, log = (l) => console.warn(l), ahora = Date.now, topeArranqueMs = TOPE_ARRANQUE_MS
}) {
  let enCurso = null; // { clave, paso }
  const esperas = new Map(); // nombre → { control, codigo, desde }: su token está en KeePassXC y todavía no se pudo leer
  const fallas = new Map(); // nombre → código: su token no se va a poder leer esperando
  const referencias = new Map(); // nombre → entrada de KeePassXC
  const fallos = new Map(); // clave → { codigo, en }: por qué no salió el último intento
  let desbloqueando = false;
  let listo = false;

  const error = (codigo, texto, motivo) => ({ codigo, ok: false, error: texto, ...(motivo ? { motivo } : {}) });
  const claveDe = (nombre) => /^alma:(.+)$/.exec(String(env[`${prefijoDeBot(nombre)}VINCULO`] ?? '').trim())?.[1] ?? null;

  function delArchivo() {
    const ruta = archivoEnv();
    if (!ruta) throw new ErrorDeBot('sin-env');
    // Un `.env` que es un enlace se sigue: reemplazar el enlace dejaría dos archivos.
    try { const real = fs.realpathSync(ruta); return { ruta: real, texto: fs.readFileSync(real, 'utf8') }; } catch { throw new ErrorDeBot('env-ilegible'); }
  }

  function escribirEnv(cambio) {
    const { ruta, texto } = delArchivo();
    const nuevo = cambiarEnv(texto, { ...cambio, entorno: env });
    try { escribir(ruta, nuevo, { mode: 0o600 }); } catch { throw new ErrorDeBot('env-escribir'); }
  }

  /** Lo mismo que quedó en el archivo, en el entorno: `listaDeBots` lee de ahí. */
  function alEntorno({ nombre, clave, token = null }) {
    const nombres = listaDe(env.TELEGRAM_BOTS).filter((n) => n !== nombre);
    const [vToken, vVinculo, vUsuarios] = variablesDe(nombre);
    if (token === null) {
      env.TELEGRAM_BOTS = nombres.join(',');
      for (const v of [vToken, vVinculo, vUsuarios]) delete env[v];
      return;
    }
    env.TELEGRAM_BOTS = listaDe(env.TELEGRAM_BOTS).includes(nombre) ? env.TELEGRAM_BOTS : [...nombres, nombre].join(',');
    env[vToken] = token;
    env[vVinculo] = `alma:${clave}`;
  }

  // --- Los que esperan a KeePassXC (FEAT-277) ---

  /** `[{ nombre, codigo, motivo, desde }]`, para `salud` y los avisos. `nombre` es la clave del alma. Sin la entrada ni el token. */
  const esperando = () => [...esperas].filter(([, e]) => codigoDeEspera(e))
    .map(([nombre, e]) => ({ nombre: claveDe(nombre) ?? nombre, codigo: codigoDeEspera(e), motivo: MOTIVOS[codigoDeEspera(e)], desde: e.desde }));

  /** Muestra la ventana de KeePassXC, a pedido del usuario. Solo si un bot la espera: no sirve para mostrarla porque sí. */
  async function desbloquear() {
    if (desbloqueando) return error(409, 'Ya se lo estamos pidiendo a KeePassXC.', 'en-curso');
    const l = esperando();
    if (!l.some((x) => x.codigo === 'bloqueada')) {
      return l.some((x) => x.codigo === 'sin-keepassxc') ? error(409, CERRADO, 'sin-keepassxc') : error(409, 'Ningún bot espera a KeePassXC.', 'nada-espera');
    }
    desbloqueando = true;
    try {
      return { ok: true, desbloqueo: await keepassxc.mostrarDesbloqueo({ env }) };
    } catch (err) {
      const codigo = deKeepass(err?.codigo);
      return error(409, codigo === 'sin-keepassxc' ? CERRADO : `No se pudo: ${MOTIVOS[codigo]}.`, codigo);
    } finally { desbloqueando = false; }
  }

  // --- El estado ---

  function deBot(nombre) {
    const origen = referencias.has(nombre) ? 'keepassxc' : 'literal';
    const con = (estado, motivo = null, usuario = null) => ({ estado, usuario, origen, motivo });
    if (esperas.has(nombre)) return con('esperando-keepassxc', MOTIVOS[esperas.get(nombre).codigo] ?? null);
    if (fallas.has(nombre)) return con('mal-configurado', MOTIVOS[fallas.get(nombre)]);
    const { bots, errores } = leerBots(env);
    const conf = bots.find((b) => b.nombre === nombre);
    if (!conf) return con('mal-configurado', motivoDeDescarte(errores, nombre));
    const v = vivo(conf.botId);
    if (!v) return con('conectando');
    if (v.caido) return con('caido', motivoDeCaida(v.caido), v.usuario);
    const caido = caidos().find((c) => c.nombre === nombre);
    if (caido) return con('caido', motivoDeCaida(caido.motivo), v.usuario);
    return con(v.usuario ? 'conectado' : 'conectando', null, v.usuario);
  }

  /** Sin token. `fallo` es por qué no salió el último intento, aunque el bot de antes siga andando. */
  function estado(clave) {
    const nombre = nombreDeAlma(env, clave);
    const f = fallos.get(clave);
    const r = {
      ...(nombre ? deBot(nombre) : { estado: 'sin-bot', usuario: null, origen: null, motivo: null }),
      paso: null, fallo: f && ahora() - f.en < FALLO_VIGENTE_MS ? MOTIVOS[f.codigo] : null,
      codigo: (nombre && codigoDeEspera(esperas.get(nombre))) || null
    };
    return enCurso?.clave === clave ? { ...r, estado: 'configurando', motivo: null, codigo: null, paso: enCurso.paso } : r;
  }

  const avisar = (clave) => { if (clave) { try { publicar(clave, estado(clave)); } catch {} } };
  const paso = (cual) => { if (enCurso) { enCurso.paso = cual; avisar(enCurso.clave); } };

  // --- Poner ---

  /** Guarda el token en KeePassXC y devuelve la entrada. Nunca pisa una que tenga otra cosa. */
  async function guardar(nombre, token) {
    for (let i = 1; i <= TOPE_ENTRADAS; i++) {
      const entrada = `telegram-${nombre}${i === 1 ? '' : `-${i}`}`;
      paso('guardando');
      const alEsperar = () => paso('confirmando');
      try {
        if (await keepassxc.leerSecreto(entrada, { env, alEsperar }) === token) return entrada;
      } catch (err) {
        if (err?.codigo === 'ambigua') continue;
        if (err?.codigo !== 'sin-entrada') throw new ErrorDeBot(deKeepass(err?.codigo));
        try { await keepassxc.guardarSecreto(entrada, token, { env, alEsperar }); } catch (e) { throw new ErrorDeBot(deKeepass(e?.codigo)); }
        return entrada;
      }
    }
    throw new ErrorDeBot('entradas-llenas');
  }

  async function configurar(clave, { token, entrada }) {
    let valor = token;
    if (entrada) {
      paso('leyendo');
      const r = await secretos.resolver(`${secretos.PREFIJO}${entrada}`, { usarCache: false, env, cliente: keepassxc, alEsperar: () => paso('confirmando') });
      if (!r.valor) throw new ErrorDeBot(deKeepass(r.codigo));
      valor = r.valor.trim();
      if (!FORMA_TOKEN.test(valor)) throw new ErrorDeBot('entrada-sin-token');
    }
    tapar(valor);
    paso('verificando');
    const yo = await verificar(valor);
    // Los que todavía esperan su token no salen en `leerBots`: se leen acá. Si no se puede, el que espera sigue esperando.
    for (const otro of [...esperas.keys()].filter((n) => claveDe(n) !== clave)) {
      const r = await secretos.resolver(`${secretos.PREFIJO}${referencias.get(otro)}`, { usarCache: false, env, cliente: keepassxc, alEsperar: () => paso('confirmando') });
      if (r.valor) tapar(r.valor.trim());
      if (r.valor && botIdDeToken(r.valor.trim()) === yo.id) throw new ErrorDeBot('repetido');
    }
    if (leerBots(env).bots.some((b) => b.botId === yo.id && !(b.vinculo.tipo === 'alma' && b.vinculo.ref === clave))) throw new ErrorDeBot('repetido');

    const archivo = parseEnv(delArchivo().texto);
    const nombre = nombreDeAlma(env, clave) ?? nombreDeAlma(archivo, clave) ?? nombreLibre([env, archivo], clave);
    if (!nombre) throw new ErrorDeBot('sin-nombre');
    const suya = entrada || await guardar(nombre, valor);

    paso('escribiendo');
    escribirEnv({ nombre, clave, valor: `${secretos.PREFIJO}${suya}`, token: valor });
    // Desde acá el cambio está hecho: lo que sigue no lanza.
    dejarDeEsperar(nombre);
    alEntorno({ nombre, clave, token: valor });
    referencias.set(nombre, suya);
    try { olvidarSecretos(); } catch {}
    paso('arrancando');
    try {
      await parar(clave, { conservar: yo.id });
      const conf = leerBots(env).bots.find((b) => b.nombre === nombre);
      if (conf) await iniciar(conf);
    } catch {
      log(`[bots] El bot de ${clave} quedó guardado, pero no arrancó: entra al reiniciar el daemon.`);
    }
  }

  /** Contesta enseguida (202): un diálogo de KeePassXC puede tardar más que un pedido. El avance va por `bot.cambio`. */
  function poner(clave, cuerpo = {}) {
    if (!almas().includes(clave)) return error(404, 'Esa alma no existe.');
    const token = typeof cuerpo.token === 'string' ? cuerpo.token.trim() : '';
    const entrada = typeof cuerpo.entrada === 'string' ? cuerpo.entrada.trim() : '';
    if (Boolean(token) === Boolean(entrada)) return error(400, 'Va el token o la entrada de KeePassXC, uno de los dos.', 'pedido');
    if (token && !FORMA_TOKEN.test(token)) return error(400, 'Eso no tiene la forma de un token de BotFather (números, dos puntos y letras).', 'forma');
    if (entrada && !keepassxc.RE_ENTRADA.test(entrada)) return error(400, 'El nombre de la entrada no es válido: minúsculas, números, punto y guiones.', 'entrada-invalida');
    if (enCurso) return error(409, 'Ya hay un cambio de bot en curso.', 'en-curso');
    if (!archivoEnv()) return error(409, `No se puede: ${MOTIVOS['sin-env']}.`, 'sin-env');
    if (!keepassxc.leerAsociacion(env)) return error(409, `${ASOCIAR}.`, 'sin-asociacion');
    if (token) tapar(token);
    fallos.delete(clave);
    enCurso = { clave, paso: null };
    const hecho = configurar(clave, { token, entrada }).catch((err) => {
      const codigo = err instanceof ErrorDeBot ? err.codigo : 'error';
      fallos.set(clave, { codigo, en: ahora() });
      log(`[bots] No se pudo poner el bot de ${clave}: ${MOTIVOS[codigo]}.`);
    }).finally(() => { enCurso = null; avisar(clave); });
    return { codigo: 202, ok: true, bot: estado(clave), hecho };
  }

  // --- Quitar ---

  /** No borra la entrada de KeePassXC (`queda` la nombra) ni el bot de BotFather. */
  function quitar(clave) {
    if (enCurso) return error(409, 'Ya hay un cambio de bot en curso.', 'en-curso');
    try {
      const archivo = parseEnv(delArchivo().texto);
      const nombre = nombreDeAlma(env, clave) ?? nombreDeAlma(archivo, clave);
      if (!nombre) return error(404, 'Esa alma no tiene un bot.', 'sin-bot');
      const crudo = archivo[`${prefijoDeBot(nombre)}TOKEN`];
      escribirEnv({ nombre, clave });
      dejarDeEsperar(nombre);
      alEntorno({ nombre });
      referencias.delete(nombre);
      fallos.delete(clave);
      Promise.resolve(parar(clave, { conservar: null })).catch(() => {});
      avisar(clave);
      return { ok: true, bot: estado(clave), queda: esReferencia(crudo) ? secretos.entradaDe(crudo) : null };
    } catch (err) {
      const codigo = err instanceof ErrorDeBot ? err.codigo : 'error';
      log(`[bots] No se pudo quitar el bot de ${clave}: ${MOTIVOS[codigo]}.`);
      return error(codigo === 'env-escribir' || codigo === 'error' ? 500 : 409, `No se pudo quitar: ${MOTIVOS[codigo]}.`, codigo);
    }
  }

  // --- Al arrancar el daemon ---

  function dejarDeEsperar(nombre) {
    esperas.get(nombre)?.control.abort();
    esperas.delete(nombre);
    fallas.delete(nombre);
  }

  async function esperar(nombre, alPrimero) {
    const variable = `${prefijoDeBot(nombre)}TOKEN`;
    const clave = claveDe(nombre);
    const e = { control: new AbortController(), codigo: null, desde: ahora() };
    esperas.set(nombre, e);
    // Sobre una copia: si mientras tanto se cambia o se quita ese bot, el valor viejo no entra al entorno.
    const copia = { ...env };
    let r;
    try {
      r = await secretos.resolverArranqueEsperando(copia, {
        cliente: keepassxc, cuales: (v) => v === variable, signal: e.control.signal,
        alEsperar: ({ codigo }) => {
          if (e.codigo !== codigo && !e.control.signal.aborted) {
            e.codigo = codigo;
            log(`[bots] ${nombre} espera su token: ${MOTIVOS[deKeepass(codigo)]}. Lagrange no abre su ventana: después entra solo.`);
            avisar(clave);
          }
          alPrimero();
        }
      });
    } catch { r = { fallidas: [{ codigo: 'error' }] }; }
    try {
      if (e.control.signal.aborted || esperas.get(nombre) !== e) return;
      esperas.delete(nombre);
      const fallida = r.fallidas[0];
      if (fallida || !copia[variable] || esReferencia(copia[variable])) {
        const codigo = deKeepass(fallida?.codigo);
        fallas.set(nombre, codigo);
        log(`[bots] ${nombre} quedó afuera: ${MOTIVOS[codigo]}.`);
      } else {
        env[variable] = copia[variable];
        // Antes de `listo` lo arranca `main`, con los demás.
        if (listo) {
          const { bots, errores } = leerBots(env);
          const conf = bots.find((b) => b.nombre === nombre);
          if (conf) await iniciar(conf);
          else log(`[bots] ${nombre} quedó afuera: ${motivoDeDescarte(errores, nombre)}.`);
        }
      }
      avisar(clave);
    } catch {
      log(`[bots] ${nombre} no arrancó: entra al reiniciar el daemon.`);
    } finally { alPrimero(); }
  }

  /**
   * Los tokens de los bots de las almas que están en KeePassXC. Vuelve cuando cada uno se leyó o quedó esperando, y a
   * los 3 s como mucho: el daemon arranca igual, y el que falta entra solo cuando se puede leer.
   */
  async function leerAlArrancar() {
    const nombres = [...new Set(listaDe(env.TELEGRAM_BOTS))].filter((n) => FORMA_NOMBRE.test(n) && esReferencia(env[`${prefijoDeBot(n)}TOKEN`]));
    for (const n of nombres) referencias.set(n, secretos.entradaDe(env[`${prefijoDeBot(n)}TOKEN`]));
    if (nombres.length) {
      let reloj;
      const tope = new Promise((ok) => { reloj = setTimeout(ok, topeArranqueMs); });
      await Promise.race([Promise.all(nombres.map((n) => new Promise((ok) => { esperar(n, ok); }))), tope]);
      clearTimeout(reloj);
    }
    listo = true;
  }

  return {
    estado, poner, quitar, leerAlArrancar, avisar, esperando, desbloquear,
    existe: (clave) => almas().includes(clave),
    /** Los que no arrancan todavía: `[{ nombre, espera }]`, para el banner. */
    sinToken: () => [...[...esperas.keys()].map((nombre) => ({ nombre, espera: true })), ...[...fallas.keys()].map((nombre) => ({ nombre, espera: false }))]
  };
}
