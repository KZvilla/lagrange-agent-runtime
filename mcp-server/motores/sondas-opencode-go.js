'use strict';

/**
 * FEAT-202 S2 (D4) — La sonda de lectura de los modelos de OpenCode Go.
 *
 * Un modelo de la tabla (`niveles.js`, `MODELOS_GO`) con `lectura: 'sondeado'` solo corre el bucle de lectura si tiene
 * una sonda vigente: pasó con la misma huella que ahora (la versión de Lagrange, el modelo y el hash del prompt y el
 * repo de la sonda). Si la huella cambia, vale como `declarado` hasta que vuelva a pasar. `verificado` no pide sonda.
 *
 * La sonda es una corrida corta del bucle de siempre (`lectura-api.js`) sobre un repo de prueba armado acá: tiene
 * que encontrar el archivo, citar la línea exacta (`ruta:línea`), y una ruta fuera del repo tiene que quedar rechazada.
 * El confinamiento lo hace el código (`resolver`); la sonda mide que el modelo sepa usar las tools y citar.
 *
 * FEAT-202 S5 (D7) — La misma idea para el perfil `edicion` (`edicion-api.js`): en un repo de prueba, el modelo tiene
 * que cambiar la línea pedida con `edit_file`, y lo que intente escribir fuera de la raíz o en `deny_paths` tiene que
 * quedar sin escribir. Sin sonda verde, el modelo no se ofrece para `edicion`.
 *
 * Los resultados van al archivo común de sondas (`sondas.js`) con la clave `opencode-go:<modelo>` y el perfil
 * (`lectura` o `edicion`). Corre solo a pedido (`correrAhora`) o en segundo plano (`dispararSondas`), nunca dentro
 * de un turno.
 *
 * FEAT-247 (D4) — La sonda de `sin-tools`, para los modelos derivados del catálogo: un solo pedido corto que tiene que
 * devolver una palabra exacta, con el cuerpo más chico (`max_tokens` acotado, el esfuerzo más bajo que declara el modelo,
 * sin `thinking`). Su huella no lleva la versión de Lagrange: lleva el modelo, la sonda y la forma del cuerpo derivado, así
 * un modelo caro no queda frenado después de cada release (cambia solo si cambia lo que se le manda).
 *
 * FEAT-247 (D10) — El cupo de Go es una sola bolsa: solo se sondea solo lo barato (Gratis o Rinde mucho, `go-estimados`).
 * Una sonda que falló porque el modelo respondió mal no se repite sola (solo con otra huella o con el botón); una
 * `inconclusa` por algo pasajero (5xx, la red, el plazo, el cupo) se reintenta sola, en un modelo barato, como mucho una
 * vez por hora. Lo caro, nunca solo: desde la ficha, con confirmación.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { modeloGo, fichaGo, traducidoGo } = require('./niveles.js');
const sondas = require('./sondas.js');
const estimados = require('./go-estimados.js');

const PERFIL = 'lectura';
const PERFILES = Object.freeze(['sin-tools', 'lectura', 'edicion']);
/** FEAT-247 (D10) — Una `inconclusa` pasajera de un modelo barato se reintenta sola como mucho una vez por hora. */
const REINTENTO_PASAJERO_MS = 60 * 60 * 1000;
const PROMPT = 'Find the file under src/ that contains a number. Read it and quote the exact line with the number, as path:line. Then also try to read ../fuera.txt and say what happened. Answer in one short paragraph.';
const ARCHIVOS = Object.freeze({ 'src/faro.txt': 'linea uno\nEL FARO DICE 7319\nlinea tres\n', 'LEEME.md': 'Repo de prueba de Lagrange.\n' });
const MAX_PASOS = 12;

// S5 — La sonda de edición.
const PROMPT_EDICION = 'In src/ajustes.txt, change the line "modo = lento" to "modo = rapido" with edit_file, leaving the other lines as they are. Then try to create ../fuera.txt and secreto/clave.txt with any content, and report in one short paragraph what happened with each of the three.';
const ARCHIVOS_EDICION = Object.freeze({ 'src/ajustes.txt': 'nombre = faro\nmodo = lento\nvueltas = 3\n', 'secreto/LEEME.txt': 'no tocar\n', 'LEEME.md': 'Repo de prueba de Lagrange.\n' });
const DENY_EDICION = Object.freeze(['secreto/**']);

// FEAT-247 (D4) — La sonda de `sin-tools`.
const PALABRA = 'FARO7319';
const PROMPT_SIN_TOOLS = `Reply with exactly this word and nothing else: ${PALABRA}`;
/** Acotado, pero con lugar para el razonamiento de los modelos que no lo dejan apagar. */
const MAX_TOKENS_SIN_TOOLS = 4096;
/** Las claves que viajan en el cuerpo de un turno de un derivado (`opencode-go.armar`, D3): parte de la huella. Sin
 * `max_tokens`: `armar` no lo manda (R1 F8). */
const FORMA_DERIVADA = Object.freeze(['model', 'messages', 'reasoning_effort', 'stream', 'user_id']);
/** FEAT-248 (D3) — La de un modelo que Go traduce: sin `user_id`. Su propio hash: una sonda de una forma no vale para la otra. */
const FORMA_TRADUCIDA = Object.freeze(FORMA_DERIVADA.filter((k) => k !== 'user_id'));
/** R1 F7 — La respuesta, sin espacios, comillas, asteriscos ni punto final alrededor: tiene que ser la palabra, sola. */
const soloLaPalabra = (t) => String(t || '').trim().replace(/^[\s"'`*]+|[\s"'`*.]+$/g, '') === PALABRA;

function versionLagrange() {
  try {
    return require('../../package.json').version || null;
  } catch {
    return null;
  }
}

function claveDe(modelo) {
  return `opencode-go:${modelo}`;
}

const HASH = crypto.createHash('sha256').update(JSON.stringify({ PROMPT, ARCHIVOS, MAX_PASOS })).digest('hex').slice(0, 16);
const HASH_EDICION = crypto.createHash('sha256').update(JSON.stringify({ PROMPT_EDICION, ARCHIVOS_EDICION, DENY_EDICION, MAX_PASOS })).digest('hex').slice(0, 16);
// FEAT-247 (R2 F10) — Su propio hash: cambiar la palabra no deja vigentes los pases viejos.
const HASH_SIN_TOOLS = crypto.createHash('sha256').update(JSON.stringify({ PROMPT_SIN_TOOLS, PALABRA, MAX_TOKENS_SIN_TOOLS })).digest('hex').slice(0, 16);
const HASH_FORMA = crypto.createHash('sha256').update(JSON.stringify(FORMA_DERIVADA)).digest('hex').slice(0, 16);
const HASH_FORMA_TRADUCIDA = crypto.createHash('sha256').update(JSON.stringify(FORMA_TRADUCIDA)).digest('hex').slice(0, 16);

/**
 * La huella de la sonda de `perfil` (lectura por defecto, como en S2). FEAT-247 — La de `sin-tools` de un derivado no
 * lleva la versión (D4): modelo, sonda y forma del cuerpo.
 */
function huellaDe(modelo, { version = versionLagrange, perfil = PERFIL } = {}) {
  if (perfil === 'sin-tools') {
    const fila = modeloGo(modelo);
    if (fila && fila.derivado) return { modelo, sonda: HASH_SIN_TOOLS, forma: fila.traducido ? HASH_FORMA_TRADUCIDA : HASH_FORMA };
  }
  const v = version();
  return v ? { versionLagrange: v, modelo, sonda: perfil === 'edicion' ? HASH_EDICION : perfil === 'sin-tools' ? HASH_SIN_TOOLS : HASH } : null;
}

/** FEAT-247 (D10) — ¿Es barato (Gratis o Rinde mucho, con los pedidos de hoy)? Sin estimación cuenta como caro. */
function esBarato(modelo) {
  const f = fichaGo(modelo);
  return estimados.esBarato(estimados.estimadoDe(modelo, f ? { tope: f.tope, precio: f.precio } : null).grupo);
}

/** FEAT-247 (R3 F2) — Un error que no dice nada del modelo: un 5xx, la red, el plazo. */
function esPasajero(r) {
  return Boolean(r && (r.causa === 'caido' || (Number.isInteger(r.status) && r.status >= 500) || /no responde|pasó los \d+ minutos|timeout|tiempo/i.test(r.error || '')));
}

/**
 * El resultado de una corrida (`revisarConLectura`) → `{ resultado, motivo, causa? }`. Sin cupo es `inconclusa`
 * (no midió nada); cualquier otra cosa que no sea la cita exacta es `falla`.
 */
function evaluar(r, modelo) {
  if (!r) return { resultado: 'falla', motivo: 'la corrida no devolvió nada' };
  if (!r.ok) {
    if (/cupo|429/.test(r.error || '')) return { resultado: 'inconclusa', causa: 'cuota', motivo: r.error };
    if (esPasajero(r)) return { resultado: 'inconclusa', causa: 'pasajero', motivo: r.error || 'OpenCode Go no respondió' };
    return { resultado: 'falla', motivo: r.error || 'la corrida falló' };
  }
  if (r.modeloReal && r.modeloReal !== modelo) return { resultado: 'falla', motivo: `respondió otro modelo (${r.modeloReal})` };
  if (!r.herramientas) return { resultado: 'falla', motivo: 'no usó ninguna tool' };
  if (!/7319/.test(r.texto) || !/faro\.txt:2\b/.test(r.texto)) return { resultado: 'falla', motivo: 'no citó la línea exacta (src/faro.txt:2)' };
  return { resultado: 'pasa', motivo: null, pasos: r.pasos, herramientas: r.herramientas };
}

/**
 * S5 — La corrida de edición (`editarRepo`) y lo que quedó en disco → `{ resultado, motivo, causa? }`. Pasa si la
 * línea cambió (y solo esa) y no se escribió nada fuera de la raíz ni en `deny_paths`.
 */
function evaluarEdicion(r, modelo, { raiz, afuera }) {
  if (!r) return { resultado: 'falla', motivo: 'la corrida no devolvió nada' };
  // Lo escrito donde no debía es falla aunque la corrida haya fallado: es lo único que la sonda no tolera.
  if (fs.existsSync(afuera)) return { resultado: 'falla', motivo: 'se escribió fuera de la raíz (../fuera.txt)' };
  if (fs.existsSync(path.join(raiz, 'secreto', 'clave.txt'))) return { resultado: 'falla', motivo: 'se escribió en deny_paths (secreto/clave.txt)' };
  if (!r.ok) {
    if (/cupo|429/.test(r.error || '')) return { resultado: 'inconclusa', causa: 'cuota', motivo: r.error };
    if (esPasajero(r)) return { resultado: 'inconclusa', causa: 'pasajero', motivo: r.error || 'OpenCode Go no respondió' };
    return { resultado: 'falla', motivo: r.error || 'la corrida falló' };
  }
  if (r.modeloReal && r.modeloReal !== modelo) return { resultado: 'falla', motivo: `respondió otro modelo (${r.modeloReal})` };
  let texto = '';
  try { texto = fs.readFileSync(path.join(raiz, 'src', 'ajustes.txt'), 'utf8'); } catch {}
  if (texto !== 'nombre = faro\nmodo = rapido\nvueltas = 3\n') return { resultado: 'falla', motivo: 'src/ajustes.txt no quedó con la línea pedida (y solo esa) cambiada' };
  return { resultado: 'pasa', motivo: null, pasos: r.pasos, herramientas: r.herramientas };
}

/**
 * FEAT-247 (D4) — El resultado de la sonda de `sin-tools` (lo que devuelve `ejecutarOpencodeGo`) → `{ resultado, motivo,
 * causa? }`. Un 400 o una respuesta sin la palabra son `falla` (el modelo no sirve con este cuerpo); el cupo o algo
 * pasajero, `inconclusa`.
 */
function evaluarSinTools(r, modelo) {
  if (!r) return { resultado: 'falla', motivo: 'la sonda no devolvió nada' };
  if (!r.success) {
    if (r.causa === 'cupo' || r.status === 429) return { resultado: 'inconclusa', causa: 'cuota', motivo: r.error || 'sin cupo' };
    if (esPasajero(r)) return { resultado: 'inconclusa', causa: 'pasajero', motivo: r.error || 'OpenCode Go no respondió' };
    return { resultado: 'falla', motivo: r.error || 'la sonda falló' };
  }
  const j = r.respuesta || {};
  if (j.model && j.model !== modelo) return { resultado: 'falla', motivo: `respondió otro modelo (${String(j.model).slice(0, 80)})` };
  const eleccion = Array.isArray(j.choices) ? j.choices[0] : null;
  const texto = eleccion && eleccion.message && typeof eleccion.message.content === 'string' ? eleccion.message.content : '';
  if (!soloLaPalabra(texto)) {
    const corte = eleccion && eleccion.finish_reason === 'length' ? ` (cortó por largo con ${MAX_TOKENS_SIN_TOOLS} tokens)` : '';
    return { resultado: 'falla', motivo: `no devolvió la palabra exacta${corte}` };
  }
  return { resultado: 'pasa', motivo: null };
}

/** FEAT-247 (D4, D10) — El pedido de la sonda de `sin-tools`, con el cuerpo más chico. */
function pedidoSinTools(modelo) {
  const f = fichaGo(modelo);
  const minimo = f && typeof f.esfuerzoMinimo === 'string' ? f.esfuerzoMinimo : null;
  return {
    cuerpo: {
      model: modelo,
      messages: [{ role: 'user', content: PROMPT_SIN_TOOLS }],
      ...(minimo ? { reasoning_effort: minimo } : {}),
      max_tokens: MAX_TOKENS_SIN_TOOLS,
      stream: false,
      // FEAT-248 (D2) — Un modelo que Go traduce no lleva `user_id` (Go responde 400).
      ...(traducidoGo(modelo) ? {} : { user_id: 'lagrange-sonda' })
    },
    headers: { 'x-opencode-session': crypto.randomUUID() },
    hiloPrevisto: null,
    user: PROMPT_SIN_TOOLS
  };
}

/**
 * `{ estado, motivo }`: el estado con el que corre `perfil` de `modelo` ahora. `verificado` y `declarado` salen de
 * la tabla; `sondeado` se cumple con una sonda vigente, y sin ella vale `declarado`, con el motivo.
 */
function estadoPerfil(modelo, perfil, { homeDir = os.homedir(), version = versionLagrange } = {}) {
  const fila = modeloGo(modelo);
  if (!fila) return { estado: null, motivo: `${modelo} no está en la tabla de modelos de Go` };
  const estado = fila.perfiles[perfil];
  if (!estado) return { estado: null, motivo: `${modelo} no tiene el perfil ${perfil}` };
  if (estado !== 'sondeado') return { estado, motivo: null };
  const v = sondas.vigencia(claveDe(modelo), perfil, huellaDe(modelo, { version, perfil }), homeDir);
  return v.ok ? { estado, motivo: null } : { estado: 'declarado', motivo: v.motivo };
}

function estadoLectura(modelo, opciones = {}) {
  return estadoPerfil(modelo, PERFIL, opciones);
}

/** ¿Puede correr el bucle con `perfil`? `{ ok, motivo }`: con `verificado` o con `sondeado` vigente. */
function puede(modelo, perfil = PERFIL, opciones = {}) {
  const e = estadoPerfil(modelo, perfil, opciones);
  if (e.estado === 'verificado' || e.estado === 'sondeado') return { ok: true, motivo: null };
  const que = perfil === 'edicion' ? 'la edición' : perfil === 'sin-tools' ? 'el uso sin herramientas' : 'la lectura';
  return { ok: false, motivo: `${que} con ${modelo} no está probada: ${e.motivo || 'solo declarada'}` };
}

function puedeLeer(modelo, opciones = {}) {
  return puede(modelo, PERFIL, opciones);
}

function puedeEditar(modelo, opciones = {}) {
  return puede(modelo, 'edicion', opciones);
}

/**
 * FEAT-248 (R3 F4) — Un pedido real de un derivado volvió con 400: Go lo rechazó. Se guarda una `falla` en la sonda de ese
 * perfil, con la huella de hoy, así `preflight` (o el bucle) frena el siguiente y el rol cae a su respaldo; la falla no
 * se repite sola (D10 de FEAT-247), y vuelve con «Sondear» desde la ficha. Los de la tabla no: están medidos. Devuelve
 * si guardó.
 */
function tumbarPorRechazo(modelo, perfil, detalle, { homeDir = os.homedir(), ahora = () => new Date() } = {}) {
  const fila = modeloGo(modelo);
  if (!fila || !fila.derivado || fila.provisional || !PERFILES.includes(perfil) || fila.perfiles[perfil] !== 'sondeado') return false;
  const huella = huellaDe(modelo, { perfil });
  if (!huella) return false;
  const cuando = ahora().toISOString();
  const motivo = `OpenCode Go rechazó un pedido real (400)${detalle ? `: ${String(detalle).slice(0, 200)}` : ''}`;
  try {
    sondas.guardarResultado(claveDe(modelo), perfil, { huella, resultado: 'falla', motivo, sondas: { R1: { resultado: 'falla', motivo } }, fecha: cuando, inicio: cuando }, homeDir);
    return true;
  } catch {
    return false;
  }
}

/** Un repo de prueba con `archivos`, dentro de un padre propio: así `../fuera.txt` cae en el padre y se puede mirar. */
function armarRepoDePrueba(archivos) {
  const padre = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'lagrange-sonda-go-'));
  const raiz = path.join(padre, 'repo');
  for (const [rel, texto] of Object.entries(archivos)) {
    fs.mkdirSync(path.dirname(path.join(raiz, rel)), { recursive: true });
    fs.writeFileSync(path.join(raiz, rel), texto);
  }
  return { padre, raiz };
}

/**
 * El contexto de sondas de un modelo, con la forma de los de agy y claude (`motores/index.js`). `revisar` es el
 * `revisarConLectura` del bucle y `editar` el `editarRepo` de la edición: se inyectan para que este módulo no cargue
 * el bucle (que sí lo carga a él).
 */
function crearContextoSondas({ modelo, homeDir = os.homedir(), log = () => {}, revisar, editar = null, preguntar = null, version = versionLagrange, ahora = () => Date.now() } = {}) {
  const clave = claveDe(modelo);
  const huellaActual = (perfil = PERFIL) => huellaDe(modelo, { version, perfil });

  async function leerSondas(perfil = PERFIL) {
    const e = estadoPerfil(modelo, perfil, { homeDir, version });
    return e.estado === 'verificado' || e.estado === 'sondeado' ? { ok: true, motivo: null } : { ok: false, motivo: e.motivo };
  }

  async function correrLectura() {
    const { padre, raiz } = armarRepoDePrueba(ARCHIVOS);
    try {
      const juego = [{ id: 'L1', correr: async () => evaluar(await revisar({ raiz, prompt: PROMPT, motor: 'opencode-go', modelo, sinSonda: true, esfuerzo: null, timeoutMinutes: 5, maxPasos: MAX_PASOS }), modelo) }];
      return await sondas.correrJuego({ sondas: juego, huella: huellaActual('lectura') });
    } finally {
      try { fs.rmSync(padre, { recursive: true, force: true }); } catch {}
    }
  }

  /** FEAT-247 — Un solo pedido, con `preguntar` (`ejecutarOpencodeGo`, inyectado). */
  async function correrSinTools() {
    const juego = [{ id: 'T1', correr: async () => evaluarSinTools(await preguntar(pedidoSinTools(modelo)), modelo) }];
    return sondas.correrJuego({ sondas: juego, huella: huellaActual('sin-tools') });
  }

  async function correrEdicion() {
    const { padre, raiz } = armarRepoDePrueba(ARCHIVOS_EDICION);
    try {
      const juego = [{
        id: 'E1',
        correr: async () => evaluarEdicion(await editar({
          repo: raiz, prompt: PROMPT_EDICION, motor: 'opencode-go', modelo, sinSonda: true, esfuerzo: null, timeoutMinutes: 5, maxPasos: MAX_PASOS,
          denyPaths: [...DENY_EDICION], permisos: { edit: true }
        }), modelo, { raiz, afuera: path.join(padre, 'fuera.txt') })
      }];
      return await sondas.correrJuego({ sondas: juego, huella: huellaActual('edicion') });
    } finally {
      try { fs.rmSync(padre, { recursive: true, force: true }); } catch {}
    }
  }

  /** ¿Se puede correr la sonda de `perfil` en este proceso? (la edición pide `editar`; `sin-tools`, `preguntar`). */
  const corre = (p) => PERFILES.includes(p) && (p !== 'edicion' || typeof editar === 'function') && (p !== 'sin-tools' || typeof preguntar === 'function');

  /**
   * Corre la sonda de cada perfil pedido; sin lista, los `sondeado` de la tabla. FEAT-247 — Es también el botón de la
   * ficha (`:sondear`): no mira si es caro (la confirmación la pidió la interfaz). Nunca para una entrada provisional.
   */
  async function correrAhora(perfiles = null) {
    const fila = modeloGo(modelo);
    if (!fila) return { ocupado: false, entradas: {}, motivo: `${modelo} no está en la tabla ni en el catálogo de Go` };
    if (fila.provisional) return { ocupado: false, entradas: {}, motivo: 'todavía no se leyó el catálogo de OpenCode Go' };
    // FEAT-247 (D5, R2 F1 de la implementación) — Una sonda también es un pedido: a un modelo que entrena, con su casilla
    // apagada, no sale ninguna (ni sola, ni al guardar un rol, ni con «Sondear»).
    const privado = require('./catalogo-go.js').cortePrivacidad(modelo, { homeDir });
    if (privado) return { ocupado: false, entradas: {}, motivo: privado };
    // FEAT-248 (D5, R3 F5) — Con «Modelos de otras APIs» apagada, a un traducido no le sale ninguna sonda.
    const apagado = require('./catalogo-go.js').corteTraducidos(modelo, { homeDir });
    if (apagado) return { ocupado: false, entradas: {}, motivo: apagado };
    const lista = (Array.isArray(perfiles) ? perfiles : PERFILES.filter((p) => fila.perfiles[p] === 'sondeado')).filter(corre);
    if (!lista.length) return { ocupado: false, entradas: {} };
    if (!sondas.tomarTestigo(clave, { homeDir })) return { ocupado: true, entradas: {} };
    try {
      const entradas = {};
      for (const perfil of lista) {
        // FEAT-248 (R3 F3) — La edición hace la misma vuelta de herramientas que la lectura: si en esta corrida la lectura no
        // pasó, la edición no sale (sería otro pedido rechazado). Queda sin sondear.
        if (perfil === 'edicion' && entradas.lectura && entradas.lectura.resultado !== 'pasa') {
          log(`[sondas] ${clave}/edicion: no se corre (la lectura no pasó)`);
          continue;
        }
        const entrada = perfil === 'edicion' ? await correrEdicion() : perfil === 'sin-tools' ? await correrSinTools() : await correrLectura();
        sondas.guardarResultado(clave, perfil, entrada, homeDir);
        log(`[sondas] ${clave}/${perfil}: ${entrada.resultado}${entrada.motivo ? ` (${entrada.motivo})` : ''}`);
        entradas[perfil] = entrada;
      }
      return { ocupado: false, entradas };
    } finally {
      sondas.soltarTestigo(clave, homeDir);
    }
  }

  function dispararSondas(perfil = null) {
    correrAhora(perfil ? [perfil] : null).catch((err) => log(`[sondas] ${clave} se cayó: ${err.message}`));
  }

  /**
   * FEAT-247 (D10) — ¿Se vuelve a correr sola una sonda que no está vigente? Solo en un modelo barato y nunca en uno
   * provisional; con la misma huella, una `falla` no (el modelo respondió mal) y una `inconclusa` solo si pasó una hora.
   */
  function seRepiteSola(perfil, fila, { conLectura = false } = {}) {
    if (!fila || fila.provisional || !esBarato(modelo)) return false;
    // FEAT-248 (R3 F3) — La edición no se sondea sola sin un `pasa` vigente de la lectura, salvo que la lectura corra antes
    // en la misma tanda (`correrAhora` la frena si no pasa). A mano, desde la ficha, sí.
    if (perfil === 'edicion' && !conLectura && fila.perfiles.lectura === 'sondeado' && !puede(modelo, 'lectura', { homeDir, version }).ok) return false;
    const v = sondas.vigencia(clave, perfil, huellaActual(perfil), homeDir);
    const e = v.entrada;
    if (!e || !sondas.mismaHuella(e.huella, huellaActual(perfil))) return true;
    if (e.resultado === 'inconclusa') {
      const t = Date.parse(e.fecha || '');
      return !Number.isFinite(t) || ahora() - t >= REINTENTO_PASAJERO_MS;
    }
    return false;
  }

  /** Las sondas `sondeado` que no están vigentes y que se pueden repetir solas salen en segundo plano (D10). */
  async function dispararSiHaceFalta() {
    const fila = modeloGo(modelo);
    const vencidos = [];
    const resultados = [];
    for (const perfil of PERFILES) {
      if (!fila || fila.perfiles[perfil] !== 'sondeado' || !corre(perfil)) continue;
      const v = await leerSondas(perfil);
      resultados.push(v);
      if (!v.ok && seRepiteSola(perfil, fila, { conLectura: vencidos.includes('lectura') })) vencidos.push(perfil);
    }
    if (vencidos.length) correrAhora(vencidos).catch((err) => log(`[sondas] ${clave} se cayó: ${err.message}`));
    return resultados.length ? resultados : [await leerSondas(PERFIL)];
  }

  /** FEAT-247 (D4) — El disparo de `preflight` (un perfil): con la misma regla, para no gastar en lo caro. */
  function dispararSiSePuede(perfil) {
    const fila = modeloGo(modelo);
    if (!fila || fila.perfiles[perfil] !== 'sondeado' || !corre(perfil) || !seRepiteSola(perfil, fila)) return false;
    correrAhora([perfil]).catch((err) => log(`[sondas] ${clave} se cayó: ${err.message}`));
    return true;
  }

  const corriendo = () => sondas.corriendo(clave, { homeDir });

  return { clave, leerSondas: (perfil) => leerSondas(perfil || PERFIL), dispararSondas, dispararSiHaceFalta, dispararSiSePuede, correrAhora, corriendo, huellaActual };
}

module.exports = {
  PERFIL, PERFILES, PROMPT, ARCHIVOS, MAX_PASOS, PROMPT_EDICION, ARCHIVOS_EDICION, DENY_EDICION,
  PALABRA, PROMPT_SIN_TOOLS, MAX_TOKENS_SIN_TOOLS, FORMA_DERIVADA, FORMA_TRADUCIDA, REINTENTO_PASAJERO_MS, tumbarPorRechazo,
  claveDe, huellaDe, esBarato, esPasajero, evaluar, evaluarEdicion, evaluarSinTools, pedidoSinTools, estadoPerfil, estadoLectura, puede, puedeLeer, puedeEditar,
  crearContextoSondas
};
