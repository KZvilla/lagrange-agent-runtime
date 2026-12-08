/**
 * FEAT-052 — Operaciones de la consola web.
 *
 * Validan la entrada y llaman a las mismas funciones que usan los comandos de
 * Telegram (`dispatchCharla`, `dispatchCast`, `cancelarCarriles`…), que se
 * reciben inyectadas desde `bot.js`. Devuelven objetos planos; un `codigo`
 * distinto de 200 lo traduce `servidor.js` al estado HTTP.
 *
 * Nada de acá lanza el modelo principal: la charla y el cast van por agy.
 */

import { crearCtxWeb, CHAT_WEB_LOCAL } from './canal.js';


import { redactarReglas } from './reglas.js';
import { guardarAdjunto, explicarMotivo, dirAdjuntos, TOPE_ARCHIVO_BYTES } from '../adjuntos.js';
import { createRequire } from 'node:module';

// BE-078 — El texto legible de un aprendizaje (son objetos, no strings).
const { textoDeAprendizaje } = createRequire(import.meta.url)('../../mcp-server/agents/aprendizaje.js');

// FEAT-079 — Criterio guardado de un agente: cuántas entradas y cuánto texto
// de cada una llegan a la consola.
export const TOPE_CRITERIO = 50;
/** FEAT-237 D7 — El tope del almacén de cuarentena de un alma (`almas/cuarentena.js`). */
const TOPE_CUARENTENA_ALMA = 100;
export const TOPE_TEXTO_CRITERIO = 1200;
const TIPO_CRITERIO = { decision: 'decision', 'user-correction': 'correccion' };
// FEAT-084 — mcp-memory guarda las correcciones con otro `observation_type`
// (llegan como `otro`), pero siempre con este prefijo: el texto es lo estable.
const PREFIJO_CORRECCION = /^\s*User corrected:/i;
const tipoCriterio = (e) => TIPO_CRITERIO[e.tipo]
  || (PREFIJO_CORRECCION.test(String(e.contenido ?? '')) ? 'correccion' : 'otro');
// FEAT-081 — Resultados de una búsqueda (FEAT-171: en el archivo) y largo de la consulta.
export const TOPE_PROFUNDA = 10;
export const TOPE_CONSULTA_PROFUNDA = 500;

export const TOPE_TEXTO = 4096;
// La web no lanza trabajo en el carril principal, así que tampoco lo cancela:
// un /run de Telegram no se corta desde el navegador.
export const CARRILES_WEB = Object.freeze(['cast', 'alma']);

const error = (codigo, mensaje) => ({ codigo, ok: false, error: mensaje });
// FEAT-203 S0 / FEAT-205 — Las reglas generales que la API v2 lista y edita en Roles, además de las intenciones.
const GENERALES_V2 = Object.freeze(['alma', 'consolidar', 'cast']);
export const LIMITE_LECTURA_FANOUT_MS = 500;
export const TTL_WORKSPACES_FANOUT_MS = 60 * 1000;
// FEAT-086 — Cuánto se sigue marcando un cambio de resolución de un alias.
export const CAMBIO_RECIENTE_MS = 7 * 24 * 60 * 60 * 1000;
const ID_TAREA = /^t_[a-z0-9]{1,40}$/;
// FEAT-211 — El `motivo` de un error de voz (el de `sinVoz`, `texto_cambio`) llega al cliente.
const conMotivo = (r, e) => (typeof r.motivo === 'string' && r.motivo ? { ...e, motivo: r.motivo.slice(0, 40) } : e);
const ID_PROGRAMACION = /^p_[a-z0-9]{1,40}$/;
/** FEAT-230 — Los motores sin estado: su hilo es un `.jsonl` nuestro, con tamaño y costo en la cabecera. */
const MOTORES_HILO_LOCAL = Object.freeze(['opencode-go', 'deepseek']);
const numeroONull = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * FEAT-230 — Tamaño y costo de un hilo local, de su cabecera: `tokens` (el prompt del último turno) contra `tope`, lo que
 * descontó (`costoUsd`, `turnosConCosto`) y el último turno (`costoUsd`, `cache` = fracción del prompt que salió de la caché).
 * Sin el módulo o con la cabecera rota, en `null`.
 */
function tamanoYCosto(almas, clave, id) {
  const hl = almas && almas.hiloLocal;
  const vacio = { tokens: null, tope: hl ? numeroONull(hl.TOPE_HILO_TOKENS) : null, costoUsd: null, turnosConCosto: null, ultimo: null };
  if (!hl || typeof hl.leerHilo !== 'function') return vacio;
  let h = null;
  try { h = hl.leerHilo(clave, id); } catch { h = null; }
  if (!h || !h.cabecera) return vacio;
  const c = h.cabecera;
  const u = c.ultimo && typeof c.ultimo === 'object' ? c.ultimo : null;
  const prompt = u ? numeroONull(u.prompt_tokens) : null;
  const cache = u ? numeroONull(u.cache_tokens) : null;
  return {
    ...vacio,
    tokens: numeroONull(c.prompt_tokens),
    costoUsd: numeroONull(c.costo_usd),
    turnosConCosto: Number.isInteger(c.turnos_con_costo) && c.turnos_con_costo >= 0 ? c.turnos_con_costo : null,
    ultimo: u ? { costoUsd: numeroONull(u.costo_usd), cache: prompt && cache !== null ? Math.min(1, cache / prompt) : null } : null
  };
}

/** FEAT-230 — La última consolidación del diario que informó costo: `{ costoUsd, cuando }`, o `null`. */
function ultimaConsolidacion(almas, clave) {
  let lista = [];
  try { lista = almas.diario.ultimas(clave, 200) || []; } catch { return null; }
  for (let i = lista.length - 1; i >= 0; i--) {
    const e = lista[i];
    if (e && e.tipo === 'consolidacion' && numeroONull(e.costo_usd) !== null) return { costoUsd: e.costo_usd, cuando: e.ts || null };
  }
  return null;
}
// FEAT-068 — Holgado sobre las 200 cerradas que guarda el registro.
export const TOPE_ARCHIVAR = 300;
// FEAT-066 — Corridas que se muestran por programación.
export const TOPE_CORRIDAS = 20;

function textoValido(valor) {
  if (typeof valor !== 'string') return null;
  const t = valor.trim();
  return t && t.length <= TOPE_TEXTO ? t : null;
}

/**
 * @param {object} deps
 * @param {object} deps.canal            canal web (web/canal.js)
 * @param {object} deps.bot              funciones exportadas por bot.js
 * @param {object} deps.almas            { recuerdos, rutas, hilos, diario } de mcp-server/almas;
 *                                       FEAT-081: `profunda` (almas/profunda.js), opcional;
 *                                       FEAT-171: `archivo` (almas/archivo.js), el que busca
 * @param {Function} deps.workspaces     getKnownWorkspaces
 * @param {Function} deps.ultimoWorkspace getUltimoWorkspaceCast
 * @param {Function} deps.logs           (n) => { aviso } | { encabezado, contenido }
 * @param {Function} deps.sesiones       () => objeto serializable
 * @param {Function} [deps.logDaemon]    FEAT-201 F3: (n) => { aviso } | { contenido }, sin el tope de 100 de `logs`
 * @param {Function} [deps.chatsTelegram] FEAT-201 F3: () => { chats: [{ bot, conversationId, actualizado }] }, sin los web
 * @param {object} [deps.fanout]         FEAT-055: { leerLotes(ruta, opciones) → Promise, limiteMs, ttlWorkspacesMs, ahora };
 *                                       FEAT-057: detener(ruta, lote, tarea)
 * @param {object} [deps.programaciones] FEAT-066: el registro (telegram-bridge/programaciones.js)
 * @param {Function} [deps.modeloEfectivo] FEAT-066: () => { model, effortPorDefecto }, el que se congela
 * @param {object} [deps.motores]        FEAT-075: { config(), elegir(config, rol) → { motor, modelo, esfuerzo, cuenta },
 *                                       catalogo(), guardarRol(rol, entrada|null), sondasClaude(clave) }
 *                                       (FEAT-085: `cuenta` y `clave` = `claude` o `claude@<cuenta>`)
 *                                       FEAT-086: resoluciones() → { [rol]: { alias, cuenta, modelo, visto_en, anterior, cambio_en } }
 * @param {Function} [deps.criterio]     FEAT-079: (nombre) → Promise<{ ok, entradas, truncado } | { ok: false }>
 *                                       (mcp-server/agents/memoria.js criterioDeAgente)
 * @param {object} [deps.cuarentena]     SEC-021: { listar(nombre) → { ok, entradas }, promover(id, nombre) → Promise<{ ok, motivo }>,
 *                                       descartar(id, nombre) → { ok, motivo } } (mcp-server/agents/cuarentena.js)
 */
export function crearNucleoWeb({
  canal, chatId = CHAT_WEB_LOCAL, bot, almas, workspaces, ultimoWorkspace, logs, sesiones,
  // FEAT-201 F3 — Las lecturas del diálogo del daemon en la terminal.
  logDaemon = null, chatsTelegram = null,
  // FEAT-053
  tareas, estadoDaemon, estadoAgente, nombreAgenteValido,
  // FEAT-055
  fanout: {
    leerLotes = async () => ({ lotes: [] }),
    // FEAT-057 — (ruta, lote, tarea): escribe el centinela de detención.
    detener = () => { throw new Error('Sin detener de fan-out.'); },
    limiteMs = LIMITE_LECTURA_FANOUT_MS,
    ttlWorkspacesMs = TTL_WORKSPACES_FANOUT_MS,
    ahora = Date.now
  } = {},
  // FEAT-066
  programaciones = null,
  modeloEfectivo = () => ({ model: null, effortPorDefecto: null }),
  // FEAT-069 — { lista() → Promise<[...]> } (mcp-server/lib/proveedores.js)
  proveedores = null,
  motores = null,
  // FEAT-134 — { leer(), guardar(pedido, { rolesPermitidos }), perfiles(), pisadoPorProyecto() }
  // (bot.js, sobre mcp-server/lib/ajustes.js). Solo la usan rutas LOCALES.
  ajustes = null,
  // FEAT-169 F4 — crearSesionesClaudeWeb (sesiones-claude-web.js). Solo la usan rutas LOCALES.
  claude = null,
  // FEAT-076 — { raizDe(nombre) → ruta|null, descubrir(raiz), leer(raiz, id) } (web/reglas.js)
  reglas = null,
  criterio = null,
  cuarentena = null,
  // FEAT-162 — El registro de orquestaciones (telegram-bridge/orquestaciones.js).
  orquestaciones = null,
  // FEAT-162 F3 — (sesion, { texto, orquestacion, titulo, nota }) → { ok }: la nota al buzón de la sesión (bot.js).
  entregarNota = null,
  // FEAT-128 — Las metas en el tablero (web/metas-web.js).
  metas = null,
  // FEAT-166 — { hayKey() → boolean | { key, origen, lectura } (síncrona, sin el valor), saldo() → Promise } (bot.js). Solo rutas locales.
  deepseek = null,
  // FEAT-173 — { hayKey() → boolean | { key, origen, lectura } (síncrona, sin el valor) } (bot.js).
  opencodeGo = null
}) {
  // FEAT-169 F4 — La dep ya devuelve `{ ok: false, codigo, error }`; acá, solo la falta y lo que tire.
  const deClaude = async (fn) => {
    if (!claude) return error(503, 'Sin sesiones de Claude en este proceso.');
    try { return await fn(claude); } catch (err) { return error(500, String(err?.message || err).slice(0, 200)); }
  };
  // FEAT-198 D9 — `hayKey()` puede devolver `{ key, origen, lectura }` (literal, en KeePassXC o falta) o un
  // booleano (los de antes). Se pasa sin el valor; `key` sigue siendo «hay algo configurado».
  const estadoDeKey = (fuente) => {
    try {
      const e = fuente && fuente.hayKey();
      if (e && typeof e === 'object') return { key: Boolean(e.key), origen: e.origen || null, lectura: e.lectura || null };
      return { key: Boolean(e) };
    } catch { return { key: false }; }
  };
  const estadoDeepseek = () => estadoDeKey(deepseek);
  const estadoOpencodeGo = () => estadoDeKey(opencodeGo);
  const ctx = crearCtxWeb(canal, chatId);

  // FEAT-134 — Ajustes: lo leído más lo que solo sabe el núcleo (los roles
  // editables, las almas) y lo que pisa la configuración de proyecto.
  const ESPACIO_PRUEBAS_MS = 5000;
  const CACHE_PERFILES_MS = 10000;
  let ultimaPrueba = 0;
  let cachePerfiles = null;
  // FEAT-204 S3 — Sube con cada invalidación: una lectura que empezó antes de un guardado no escribe la caché.
  let epocaPerfiles = 0;
  const conExtrasDeAjustes = (estado) => {
    let pisado = [];
    try { pisado = ajustes.pisadoPorProyecto ? ajustes.pisadoPorProyecto() : []; } catch { pisado = []; }
    let entorno = {};
    try { entorno = ajustes.entorno ? ajustes.entorno() : {}; } catch { entorno = {}; }
    return {
      ...estado,
      rolesEditables: [...new Set(['alma', 'consolidar', 'cast', ...sujetosDeMotor().map((x) => x.rol)])],
      almas: (() => { try { return bot.almasDisponibles().map((a) => ({ clave: a.clave, voz: a.voz || null })); } catch { return []; } })(),
      pisadoPorProyecto: pisado,
      entorno,
      // FEAT-166 — Solo si hay key; el saldo se pide aparte, después de pintar.
      deepseek: estadoDeepseek(),
      opencodeGo: estadoOpencodeGo()
    };
  };
  const vistaAjustes = () => {
    const estado = ajustes.leer();
    if (!estado.ok) return error(estado.codigo || 422, estado.error);
    return conExtrasDeAjustes(estado);
  };

  // FEAT-085 — La clave de cuenta de una elección (`claude@trabajo`): indexa
  // sondas e hilos. Sin cuenta, el id del motor, como antes.
  const claveDeSondas = (e) => (e && e.cuenta ? `${e.motor}@${e.cuenta}` : e ? e.motor : 'antigravity');

  // FEAT-075 — Los roles que la consola edita: uno por alma y uno por agente
  // castable. Los generales (`alma`, `cast`, `consolidar`) quedan para
  // `set_config`. Los agentes con escritura no son castables: no llegan acá.
  // FEAT-079 — Y la consolidación de la charla de voz de cada alma.
  const sujetosDeMotor = () => [
    ...bot.almasDisponibles().map((a) => ({ rol: `alma:${a.clave}`, general: 'alma', tipo: 'alma', id: a.clave })),
    ...bot.almasDisponibles().map((a) => ({ rol: `consolidar:${a.clave}`, general: 'consolidar', tipo: 'consolidacion', id: a.clave })),
    ...bot.agentesCasteables().map((a) => ({ rol: `cast:${a.nombre}`, general: 'cast', tipo: 'agente', id: a.nombre }))
  ];

  // Leer las sondas de claude corre `where.exe` (y la primera vez `claude
  // --version`) de forma síncrona: solo se consultan si algún sujeto usa claude.
  // FEAT-085 — `clave`: `claude` o `claude@<cuenta>`; cada cuenta tiene sus sondas.
  const estadoSondasClaude = async (clave = 'claude') => {
    try {
      const s = motores.sondasClaude(clave);
      if (s.corriendo()) return { estado: 'corriendo', motivo: null };
      const huella = s.huellaActual();
      const vs = await Promise.all([s.leerSondas('sin-tools', { huella }), s.leerSondas('lectura', { huella })]);
      const falla = vs.find((v) => !v.ok);
      return falla ? { estado: 'no-vigentes', motivo: falla.motivo } : { estado: 'vigentes', motivo: null };
    } catch (err) {
      return { estado: 'no-vigentes', motivo: `no se pudo leer: ${String(err?.message || err).slice(0, 200)}` };
    }
  };

  // FEAT-086 — La última resolución del alias del rol, solo si corresponde a lo
  // configurado hoy (mismo alias y misma cuenta): una de otra configuración
  // diría un modelo que este rol ya no pide. `cambioReciente`: marcado hace
  // menos de `CAMBIO_RECIENTE_MS`.
  const resolucionDe = (resoluciones, rol, efectivo) => {
    const r = resoluciones && resoluciones[rol];
    if (!r || efectivo.motor !== 'claude' || r.alias !== efectivo.modelo || (r.cuenta || null) !== (efectivo.cuenta || null)) return null;
    const cambio = Date.parse(r.cambio_en || '');
    return {
      modelo: r.modelo, vistoEn: r.visto_en || null,
      anterior: r.anterior ? r.anterior.modelo : null, cambioEn: r.cambio_en || null,
      cambioReciente: Number.isFinite(cambio) && ahora() - cambio < CAMBIO_RECIENTE_MS
    };
  };

  // FEAT-097 — `{ cuenta, hasta }` mientras la ventana de cuota de agy manda el
  // rol a `claude@<cuenta>`; sin el dato (o si falla), `null`.
  const fallbackDe = (config, rol) => {
    try { return typeof motores.fallbackVigente === 'function' ? motores.fallbackVigente(config, rol) || null : null; } catch { return null; }
  };

  const vistaMotores = async () => {
    const config = motores.config();
    const tabla = (config && config.motores && config.motores.roles) || {};
    let resoluciones = {};
    try { resoluciones = typeof motores.resoluciones === 'function' ? motores.resoluciones() || {} : {}; } catch { /* sin historia, sin resolución */ }
    const sujetos = sujetosDeMotor().map((s) => {
      const efectivo = motores.elegir(config, s.rol);
      return {
        ...s,
        propio: tabla[s.rol] || null,
        origen: tabla[s.rol] ? s.rol : (tabla[s.general] ? s.general : null),
        efectivo,
        fallback: fallbackDe(config, s.rol),
        resolucion: resolucionDe(resoluciones, s.rol, efectivo)
      };
    });
    const claves = [...new Set(sujetos.filter((s) => s.efectivo.motor === 'claude').map((s) => claveDeSondas(s.efectivo)))];
    const sondas = claves.length
      ? Object.fromEntries(await Promise.all(claves.map(async (c) => [c, await estadoSondasClaude(c)])))
      : null;
    const extras = sujetos.map((s) => s.efectivo);
    // FEAT-153 — Las cuentas de claude (solo las claves, sin secretos), con `principal` primera. BE-185: ya no salen como
    // `cuentasLote` (los lotes se retiraron en 3.0.0); solo arman los apodos, que Desktop sí usa.
    const declaradas = Object.keys((config && config.motores && config.motores.cuentas) || {}).filter((c) => /^[a-z0-9_-]{1,40}$/i.test(c));
    const cuentasClaude = ['principal', ...declaradas.filter((c) => c !== 'principal')];
    // FEAT-153 — El apodo de cada cuenta (Spica, Epikouros…), solo el nombre de `identidad_sesion`: el valor sigue siendo `claude@<cuenta>`.
    const identidades = (config && (config.identidadSesion || config.identidad_sesion)) || {};
    const apodos = Object.fromEntries(cuentasClaude.map((c) => [c, identidades[c] && typeof identidades[c].nombre === 'string' ? identidades[c].nombre.slice(0, 40) : null]).filter(([, n]) => n));
    return { ok: true, catalogo: motores.catalogo(extras), sujetos, sondas, apodos, avisos: (config && config.avisos) || [], deepseek: estadoDeepseek(), opencodeGo: estadoOpencodeGo() };
  };

  // FEAT-055 — El tablero sondea el fan-out. La lista de workspaces se renueva
  // una vez por minuto (`getKnownWorkspaces` lee el disco de forma síncrona) y
  // cada workspace tiene como mucho una lectura en vuelo: una lectura colgada
  // ocupa un hilo del pool de libuv hasta que el disco responda, y relanzarla
  // en cada sondeo terminaría agotando el pool de todo el daemon.
  let workspacesFanout = null;
  const lecturasEnVuelo = new Map();
  const VENCIDA = Symbol('vencida');

  const workspacesDeFanout = () => {
    const t = ahora();
    if (!workspacesFanout || t >= workspacesFanout.vence) {
      workspacesFanout = { vence: t + ttlWorkspacesMs, lista: workspaces() };
    }
    return workspacesFanout.lista;
  };

  // Los lotes de un workspace, `null` si la lectura falló o `VENCIDA` si no
  // respondió a tiempo (o si todavía hay una lectura anterior en vuelo).
  const leerConLimite = async (w, opciones) => {
    const id = String(w.id);
    if (lecturasEnVuelo.has(id)) return VENCIDA;
    const lectura = (async () => {
      try {
        return await leerLotes(w.path, opciones);
      } catch {
        return null;
      } finally {
        lecturasEnVuelo.delete(id);
      }
    })();
    lecturasEnVuelo.set(id, lectura);
    let temporizador = null;
    const vencer = new Promise((resolve) => { temporizador = setTimeout(() => resolve(VENCIDA), limiteMs); });
    const r = await Promise.race([lectura, vencer]);
    clearTimeout(temporizador);
    return r;
  };

  // `alma:<clave>` o `agente:<nombre>`, validado con las mismas reglas que el
  // resto del bridge. Devuelve la clave normalizada o `null`.
  const sujetoValido = (crudo) => {
    const m = /^(alma|agente):(.+)$/.exec(String(crudo ?? ''));
    if (!m) return null;
    if (m[1] === 'alma') {
      try { almas.rutas.validarClave(m[2]); } catch { return null; }
    } else if (!nombreAgenteValido(m[2])) {
      return null;
    }
    return `${m[1]}:${m[2]}`;
  };

  // Estado de cada sujeto a partir del registro y de la cola: en curso, en
  // cola (con posición) o la última actividad.
  const estadosDeSujetos = () => {
    const posiciones = new Map();
    for (const c of bot.estadoDeCarriles()) {
      const ocupado = c.enCurso ? 1 : 0;
      c.pendientes.forEach((t, i) => { if (t.tareaId) posiciones.set(t.tareaId, i + 1 + ocupado); });
    }
    const porSujeto = new Map();
    for (const t of tareas.listar()) {
      // Una tarjeta sin lanzar no es actividad del sujeto.
      if (t.estado === tareas.POR_HACER) continue;
      const clave = tareas.claveSujeto(t.sujeto);
      const previo = porSujeto.get(clave) || {};
      if (t.estado === 'en_curso') previo.enCurso = { desde: t.iniciada, actividad: t.actividad?.at(-1)?.texto || null };
      else if (t.estado === 'en_cola') previo.enCola = previo.enCola || { posicion: posiciones.get(t.id) || null };
      else previo.ultima = t.terminada || t.creada;
      porSujeto.set(clave, previo);
    }
    return porSujeto;
  };

  // Clave exacta de un alma que existe. `listarClaves` solo devuelve claves
  // válidas, así que esto también descarta `..` y compañía.
  const alma = (clave) => bot.almasDisponibles().find((a) => a.clave === clave) || null;

  /**
   * FEAT-057 — El sujeto y el proyecto de una tarjeta, validados como en
   * `castear`: el alma existe, el agente es castable y el proyecto se guarda
   * por id. Resolver acá no recuerda el favorito: eso pasa al lanzar.
   * Devuelve `{ datos }` o `{ error }`.
   */
  const asignacion = ({ sujeto, workspaceId } = {}) => {
    if (sujeto === null || sujeto === undefined || sujeto === '') return { datos: { sujeto: null, proyecto: null, workspaceId: null } };
    const clave = sujetoValido(sujeto);
    if (!clave) return { error: error(400, 'Una tarjeta se asigna a alma:<clave> o agente:<nombre>.') };
    const nombre = clave.slice(clave.indexOf(':') + 1);
    if (clave.startsWith('alma:')) {
      const a = alma(nombre);
      if (!a) return { error: error(400, 'No existe esa alma.') };
      return { datos: { sujeto: { tipo: 'alma', clave: a.clave, voz: a.voz }, proyecto: null, workspaceId: null } };
    }
    const validacion = bot.validarCastDesdeChat(nombre);
    if (!validacion.ok) return { error: error(400, validacion.mensaje) };
    let ws = null;
    if (workspaceId !== undefined && workspaceId !== null && workspaceId !== '') {
      ws = workspaces().find((w) => String(w.id) === String(workspaceId));
      if (!ws) return { error: error(400, 'Proyecto no encontrado o ya no existe en disco.') };
    }
    return {
      datos: {
        sujeto: { tipo: 'agente', nombre },
        proyecto: ws ? ws.displayName || ws.name : null,
        workspaceId: ws ? String(ws.id) : null
      }
    };
  };

  const idValido = (id) => ID_TAREA.test(String(id));

  const sinRegistro = () => error(503, 'El registro de programaciones no está disponible.');
  const conCodigo = (r) => (r.ok ? r : error(r.codigo, r.error));

  // `activa()` solo lee env y la config local; igual, un fallo es "apagada".
  // FEAT-171 — El buscador del panel busca en el archivo local: está si el
  // módulo está inyectado, sin servicio de por medio.
  const profundaActiva = () => Boolean(almas.archivo);
  // FEAT-237 D2 — Sin tope global, el archivo crece: la vista lleva las últimas `VISTA_ARCHIVO` y el total aparte
  // (`archivoTotal`). `archivo` sigue siendo una lista, para la consola y la v2.
  const VISTA_ARCHIVO = 200;
  const archivoEntero = (clave) => {
    if (!almas.archivo) return [];
    try {
      // Los dos archivos intercalados por fecha (el panel lo invierte: lo nuevo arriba).
      return [...almas.archivo.leer(clave), ...almas.archivo.leer(clave, { compartido: true })]
        .map((e) => ({ id: e.id, fecha: e.fecha, texto: e.texto, tema: e.tema || null }))
        .sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)));
    } catch {
      return [];
    }
  };
  const vistaArchivo = (clave) => {
    const todas = archivoEntero(clave);
    return { entradas: todas.slice(-VISTA_ARCHIVO), total: todas.length };
  };
  const vistaRecuerdos = (modelo, tope) => ({
    usado: almas.recuerdos.usado(modelo),
    tope,
    entradas: almas.recuerdos.entradas(modelo).map((e) => ({ id: e.id || null, texto: e.texto }))
  });

  // SEC-021 — La vista de la cuarentena de un agente (la usan las tres operaciones).
  const vistaCuarentena = (nombre) => {
    if (!nombreAgenteValido(nombre)) return error(400, 'Nombre de agente inválido.');
    if (!bot.agentesCasteables().some((a) => a.nombre === nombre)) return error(404, 'No es un agente castable.');
    if (!cuarentena) return error(503, 'Sin cuarentena.');
    let r;
    try { r = cuarentena.listar(nombre); } catch { r = null; }
    if (!r || !r.ok) return error(503, 'No se pudo leer la cuarentena.');
    const recortar = (t) => (t.length > TOPE_TEXTO_CRITERIO ? `${t.slice(0, TOPE_TEXTO_CRITERIO)}…` : t);
    const p = (e) => e.procedencia || {};
    // BE-164 — `total` cuenta las promovibles; las dañadas (antes de BE-078) van aparte y solo se descartan.
    const promovible = (e) => e.promovible !== false;
    const danadas = r.entradas.filter((e) => !promovible(e)).length;
    return {
      ok: true,
      total: r.entradas.length - danadas,
      danadas,
      entradas: r.entradas.slice(0, TOPE_CRITERIO).map((e) => ({
        id: e.id,
        creada: typeof e.creada === 'string' ? e.creada : null,
        promoviendo: Boolean(e.promoviendo),
        promovible: promovible(e),
        textos: [...(e.decisions || []), ...(e.userCorrections || [])]
          .map((t) => recortar(redactarReglas(textoDeAprendizaje(t) || '(aprendizaje dañado: descartalo)'))),
        procedencia: {
          motor: p(e).motor || null,
          modeloReal: p(e).modeloReal || null,
          red: p(e).red || null,
          herramientasRed: Array.isArray(p(e).herramientasRed) ? p(e).herramientasRed.slice(0, 8) : [],
          origen: p(e).origen || null
        }
      }))
    };
  };

  // FEAT-237 D7 — La cuarentena de un alma: lo que quiso guardar en un hilo contaminado. El texto viene de un hilo con
  // contenido de afuera: pasa por el redactor y el cliente lo pinta como texto. `antes`/`ahora` son el texto del id al
  // retenerse y el de hoy; `cambio`, si ya no coinciden (al aprobar, esa operación se rechaza).
  const ID_CUARENTENA_ALMA = /^qa_[a-z0-9]{6,40}$/;
  const textoCuarentena = (t) => {
    if (typeof t !== 'string') return null;
    const r = redactarReglas(t);
    return r.length > TOPE_TEXTO_CRITERIO ? `${r.slice(0, TOPE_TEXTO_CRITERIO)}…` : r;
  };
  const vistaCuarentenaAlma = (clave) => {
    const a = alma(clave);
    if (!a) return error(404, 'No existe esa alma.');
    if (!almas || !almas.cuarentena) return error(503, 'Sin cuarentena.');
    let r;
    try { r = almas.cuarentena.listar(a.clave); } catch { r = null; }
    if (!r || !r.ok) return error(503, 'No se pudo leer la cuarentena.');
    return {
      ok: true,
      total: r.entradas.length,
      // Todas: el almacén de un alma tiene su propio tope (100); recortar en 50 dejaría entradas sin forma de verlas.
      entradas: r.entradas.slice(0, TOPE_CUARENTENA_ALMA).map((e) => ({
        id: e.id,
        creada: typeof e.creada === 'string' ? e.creada : null,
        origen: e.origen === 'cierre' ? 'cierre' : 'turno',
        fuente: Array.isArray(e.fuente) ? e.fuente.slice(0, 8).map(String) : [],
        nivel: e.nivel === 'interna' ? 'interna' : 'externa',
        promoviendo: Boolean(e.promoviendo),
        operaciones: (e.operaciones || []).slice(0, 20).map((op) => ({
          tipo: String(op.tipo || ''),
          id: op.id ? String(op.id) : null,
          sobre: op.prefijo === 'u' || /^tu/.test(String(op.id || '')) ? 'usuario' : 'alma',
          texto: textoCuarentena(op.texto),
          tema: op.tema ? String(op.tema) : null,
          antes: textoCuarentena(op.antes),
          ...(op.id ? { ahora: textoCuarentena(op.ahora), cambio: Boolean(op.cambio) } : {})
        })),
        nota: e.nota ? { texto: textoCuarentena(e.nota.texto), estado: String(e.nota.estado || 'vigente') } : null,
        procedencia: { motor: e.procedencia?.motor || null, modeloReal: e.procedencia?.modelo_real || null }
      }))
    };
  };

  const api = {
    canal,
    chatId,

    almas() {
      return { ok: true, almas: bot.almasDisponibles() };
    },

    memoria(clave) {
      const a = alma(clave);
      if (!a) return error(404, 'No existe esa alma.');
      const memoria = almas.recuerdos.leer(almas.rutas.rutasDe(a.clave).memoria, 'm');
      const usuario = almas.recuerdos.leer(almas.rutas.rutaUsuario(), 'u');
      return {
        ok: true,
        ...a,
        memoria: vistaRecuerdos(memoria, almas.recuerdos.TOPE_MEMORIA),
        usuario: vistaRecuerdos(usuario, almas.recuerdos.TOPE_USUARIO),
        // FEAT-081 — Si el panel muestra el buscador (FEAT-171: del archivo).
        profunda: profundaActiva(),
        // FEAT-171 — Lo archivado, de solo lectura.
        ...(() => { const v = vistaArchivo(a.clave); return { archivo: v.entradas, archivoTotal: v.total }; })()
      };
    },

    // FEAT-081 — Buscar en la memoria profunda del alma. El motivo de un fallo
    // del servicio no llega al navegador: el texto es fijo, como en el criterio.
    async buscarProfunda(clave, q) {
      const a = alma(clave);
      if (!a) return error(404, 'No existe esa alma.');
      const consulta = typeof q === 'string' ? q : '';
      if (consulta.length > TOPE_CONSULTA_PROFUNDA) return error(400, 'La búsqueda es demasiado larga.');
      // FEAT-171 — En el archivo local, con la misma búsqueda que elige los
      // recuerdos de un hilo nuevo. La ruta conserva su nombre: la red y los
      // permisos de lectura la conocen así.
      if (!almas.archivo) return error(503, 'El archivo no está disponible.');
      if (!almas.archivo.tokensSignificativos(consulta).length) return error(422, 'Escribí de qué querés buscar.');
      let r = null;
      try {
        // Una búsqueda a propósito: sin el umbral de la charla.
        r = almas.archivo.buscar(a.clave, consulta, { limite: TOPE_PROFUNDA, estricto: false });
      } catch {
        r = null;
      }
      if (!r || !Array.isArray(r.resultados)) return error(503, 'No se pudo leer el archivo.');
      const idsArchivo = new Set([
        ...almas.recuerdos.entradas(almas.recuerdos.leer(almas.rutas.rutasDe(a.clave).memoria, 'm')),
        ...almas.recuerdos.entradas(almas.recuerdos.leer(almas.rutas.rutaUsuario(), 'u'))
      ].map((e) => String(e.id || '').toLowerCase()).filter(Boolean));
      return {
        ok: true,
        resultados: r.resultados.slice(0, TOPE_PROFUNDA).map((e) => {
          const id = typeof e.id === 'string' && almas.archivo.ID_VALIDO.test(e.id.toLowerCase()) ? e.id.toLowerCase() : null;
          // `enArchivo` (nombre de FEAT-081) quiere decir «también en la memoria
          // caliente»: un archivar que quedó en los dos lados.
          return {
            id,
            texto: String(e.texto ?? ''),
            creado: typeof e.fecha === 'string' ? e.fecha : null,
            enArchivo: Boolean(id && idsArchivo.has(id))
          };
        })
      };
    },

    // FEAT-046 — async: también borra de la memoria profunda (servidor.js ya espera a `fn`).
    async olvidar(clave, id) {
      const a = alma(clave);
      if (!a) return error(404, 'No existe esa alma.');
      const r = await bot.olvidarRecuerdo(a.clave, id, 'web');
      if (!r.ok) {
        const codigo = { id: 400, inexistente: 404, servicio: 503 }[r.motivo] || 500;
        return error(codigo, r.mensaje);
      }
      return { ok: true, olvidado: r.olvidado, enArchivo: r.enArchivo, aviso: r.aviso };
    },

    // FEAT-055 — El usuario agrega un recuerdo del alma o sobre sí mismo.
    recordar(clave, { texto, sobre } = {}) {
      const a = alma(clave);
      if (!a) return error(404, 'No existe esa alma.');
      const r = bot.agregarRecuerdo(a.clave, sobre, texto);
      if (!r.ok) {
        const codigo = { sobre: 400, texto: 400, escaneo: 400, lleno: 409, duplicado: 409 }[r.motivo] || 500;
        return error(codigo, r.mensaje);
      }
      return { ok: true, id: r.id, texto: r.texto };
    },

    async mensaje(clave, texto) {
      const a = alma(clave);
      if (!a) return error(404, 'No existe esa alma.');
      const t = textoValido(texto);
      if (!t) return error(400, `El mensaje tiene que tener entre 1 y ${TOPE_TEXTO} caracteres.`);
      await bot.dispatchCharla(ctx, { clave: a.clave, voz: a.voz, texto: t });
      return { ok: true, encolado: true };
    },

    /**
     * FEAT-172 — Una foto para un alma desde la consola: `{ base64, nombre, texto }`.
     * Se guarda como un adjunto de Telegram (mismo tope y directorio, FEAT-065) y
     * viaja la ruta; la mira el mediador al correr el turno.
     */
    async fotoAlma(clave, cuerpo = {}) {
      const v = api.validarFoto(clave, cuerpo);
      if (v.ok === false) return v;
      const g = api.guardarFoto(v);
      if (g.ok === false) return g;
      await bot.dispatchCharla(ctx, { clave: v.alma.clave, voz: v.alma.voz, texto: v.pie, imagen: { ruta: g.ruta, segura: v.segura } });
      return { ok: true, encolado: true };
    },

    /**
     * FEAT-201 F0 S5 — Los pasos de `fotoAlma`, compartidos con la API v2, que mete la entrada de idempotencia entre
     * validar y guardar: así un reenvío no guarda un segundo adjunto. Validar no escribe nada.
     */
    validarFoto(clave, { base64, nombre, texto, segura } = {}) {
      const p = api.validarPieDeFoto(clave, { texto, segura });
      if (p.ok === false) return p;
      const crudo = String(base64 || '').replace(/^data:[^,]*,/, '');
      if (!crudo || !/^[A-Za-z0-9+/=\s]+$/.test(crudo)) return error(400, 'Falta la imagen.');
      const contenido = Buffer.from(crudo, 'base64');
      if (!contenido.length) return error(400, 'Falta la imagen.');
      if (contenido.length > TOPE_ARCHIVO_BYTES) return error(413, 'La imagen pesa más de 10 MB.');
      return { ...p, contenido, nombre: String(nombre || 'foto.jpg').slice(0, 120) };
    },

    /** FEAT-213 — El alma, el pie y la marca de una foto: lo comparten la subida y la referencia a una imagen. */
    validarPieDeFoto(clave, { texto, segura } = {}) {
      const a = alma(clave);
      if (!a) return error(404, 'No existe esa alma.');
      const bruto = typeof texto === 'string' ? texto.trim() : '';
      const pie = bruto ? textoValido(bruto) : '';
      if (pie === null) return error(400, `El texto puede tener hasta ${TOPE_TEXTO} caracteres.`);
      // FEAT-210 §2.2 — `segura`, opcional y booleana.
      if (segura !== undefined && typeof segura !== 'boolean') return error(400, 'segura tiene que ser true o false.');
      return { ok: true, alma: a, pie, segura: segura === true };
    },

    guardarFoto({ contenido, nombre }) {
      const guardado = guardarAdjunto({ nombreOriginal: nombre, contenido });
      if (!guardado.ok) return error(400, explicarMotivo(guardado.motivo, nombre || 'foto', dirAdjuntos()));
      return { ok: true, ruta: guardado.ruta };
    },

    hiloNuevo(clave) {
      const a = alma(clave);
      if (!a) return error(404, 'No existe esa alma.');
      almas.hilos.olvidarHilo(a.clave);
      return { ok: true };
    },

    agentes() {
      return { ok: true, agentes: bot.agentesCasteables() };
    },

    // FEAT-128 — Metas del tablero. Sin `metas` (tests, nodo sin conocimiento), no hay.
    async metas() {
      return metas ? metas.listar() : { ok: true, proyectos: [], metas: [] };
    },
    async crearMeta(cuerpo = {}) {
      if (!metas) return error(503, 'Las metas no están disponibles.');
      return conCodigo(await metas.crear(cuerpo));
    },
    async editarMeta(id, cuerpo = {}) {
      if (!metas) return error(503, 'Las metas no están disponibles.');
      return conCodigo(await metas.editar(String(id), cuerpo));
    },
    async borrarMeta(id) {
      if (!metas) return error(503, 'Las metas no están disponibles.');
      return conCodigo(await metas.borrar(String(id)));
    },
    async asignarMetaTarea(id, cuerpo = {}) {
      if (!idValido(id)) return error(400, 'Id de tarea inválido.');
      if (!metas) return error(503, 'Las metas no están disponibles.');
      return conCodigo(await metas.asignar(id, { metaId: cuerpo.metaId ?? null, familia: cuerpo.familia === true }));
    },

    /** FEAT-201 F1 S0 — `chat`: el chat cuyo favorito se marca (la API v2 pasa el de la terminal). */
    workspaces({ chat = chatId } = {}) {
      if (typeof chat !== 'string' || !chat) return error(400, 'Falta el chat.');
      const favorito = ultimoWorkspace(chat);
      return {
        ok: true,
        workspaces: workspaces().map((w) => ({
          id: String(w.id),
          nombre: w.displayName || w.name,
          favorito: String(w.id) === String(favorito)
        }))
      };
    },

    async castear(cuerpo = {}) {
      const c = api.prepararCast(cuerpo);
      if (c.ok === false) return c;
      await bot.dispatchCast(ctx, c.cast);
      return { ok: true, encolado: true };
    },

    /**
     * FEAT-201 F0 S5 — Las validaciones de un cast, compartidas con la API v2 (`dispatchCast` no valida nada). `chat`:
     * el chat que recuerda el proyecto favorito (la terminal pasa el suyo).
     */
    prepararCast({ agente, workspaceId, pedido } = {}, { chat = chatId } = {}) {
      if (typeof agente !== 'string') return error(400, 'Falta el agente.');
      const validacion = bot.validarCastDesdeChat(agente);
      if (!validacion.ok) return error(400, validacion.mensaje);
      const t = textoValido(pedido);
      if (!t) return error(400, `El pedido tiene que tener entre 1 y ${TOPE_TEXTO} caracteres.`);
      if (typeof workspaceId !== 'string' || !workspaceId) return error(400, 'Falta el proyecto.');
      // Al final: resolver el workspace lo recuerda como favorito, y eso solo
      // tiene que pasar con un cast que de verdad se lanza.
      const ws = bot.resolverWorkspaceDeCast(chat, workspaceId);
      if (!ws) return error(400, 'Proyecto no encontrado o ya no existe en disco.');
      return { ok: true, cast: { agent: agente, prompt: t, cwd: ws.path, workspaceName: ws.displayName || ws.name, workspaceId: ws.id } };
    },

    cola() {
      return { ok: true, carriles: bot.estadoDeCarriles() };
    },

    cancelar(carril) {
      if (carril !== undefined && carril !== null && !CARRILES_WEB.includes(carril)) {
        return error(400, `Carril desconocido. Válidos: ${CARRILES_WEB.join(', ')}.`);
      }
      const r = bot.cancelarCarriles(carril ? [carril] : [...CARRILES_WEB], chatId);
      // FEAT-210 §4 — «Frenar» corta también las imágenes (son de las almas): todo o las charlas; frenar los casts, no.
      const imagenes = (!carril || carril === 'alma') && typeof bot.cancelarImagenes === 'function' ? bot.cancelarImagenes() : 0;
      return { ok: true, ...r, ...(imagenes ? { imagenes } : {}) };
    },

    sesiones() {
      return { ok: true, ...sesiones() };
    },

    logs(n) {
      return { ok: true, ...logs(n) };
    },

    // FEAT-201 F3
    logDaemon(n) {
      if (!logDaemon) return error(503, 'Sin daemon.log en este proceso.');
      return { ok: true, ...logDaemon(n) };
    },

    chatsTelegram() {
      if (!chatsTelegram) return error(503, 'Sin chats de Telegram en este proceso.');
      return { ok: true, ...chatsTelegram() };
    },

    // ---------------------------------------------------------------- FEAT-053

    estado() {
      const carriles = bot.estadoDeCarriles().map((c) => ({
        carril: c.carril,
        enCurso: c.enCurso ? { kind: c.enCurso.kind, desde: c.enCurso.desde } : null,
        enCola: c.pendientes.length
      }));
      return { ok: true, ...estadoDaemon(), carriles };
    },

    sujetos() {
      const estados = estadosDeSujetos();
      return {
        ok: true,
        almas: bot.almasDisponibles().map((a) => ({ ...a, ...(estados.get(`alma:${a.clave}`) || {}) })),
        agentes: bot.agentesCasteables().map((a) => ({ ...a, ...(estados.get(`agente:${a.nombre}`) || {}) }))
      };
    },

    tareas(sujeto, q = null, programado = null) {
      // FEAT-066 — Las corridas de una programación, las más recientes primero.
      if (programado !== null && programado !== undefined) {
        if (!ID_PROGRAMACION.test(String(programado))) return error(400, 'Id de programación inválido.');
        const corridas = tareas.listar({ programado: String(programado) }).slice(-TOPE_CORRIDAS).reverse();
        return { ok: true, programado: String(programado), tareas: corridas.map((t) => tareas.resumen(t)) };
      }
      // FEAT-054 — Sin sujeto: todas, en resumen (el tablero). FEAT-057: `q`
      // busca en el título, el pedido completo y las notas.
      if (sujeto === null || sujeto === undefined) {
        if (q !== null && q !== undefined) {
          if (String(q).length > tareas.TOPE_BUSQUEDA) return error(400, `La búsqueda admite hasta ${tareas.TOPE_BUSQUEDA} caracteres.`);
          return { ok: true, q: String(q), tareas: tareas.buscar(q).map((t) => tareas.resumen(t)) };
        }
        return { ok: true, tareas: tareas.listar().map((t) => tareas.resumen(t)) };
      }
      const clave = sujetoValido(sujeto);
      if (!clave) return error(400, 'Sujeto inválido: se espera alma:<clave> o agente:<nombre>.');
      // El historial de la conversación es lo que corrió.
      return { ok: true, sujeto: clave, tareas: tareas.listar({ sujeto: clave }).filter((t) => t.estado !== tareas.POR_HACER) };
    },

    // ---------------------------------------------------------------- FEAT-057

    tarea(id) {
      if (!idValido(id)) return error(400, 'Id de tarea inválido.');
      const t = tareas.obtener(id);
      return t ? { ok: true, tarea: t } : error(404, 'No existe esa tarea.');
    },

    // `lanzar`: "Guardar y lanzar". Si lanzar falla, la tarjeta queda en Por hacer.
    async crearTarjeta({ titulo, pedido, sujeto, workspaceId, lanzar = false, metaId = null } = {}, { autorSesion = null } = {}) {
      const a = asignacion({ sujeto, workspaceId });
      if (a.error) return a.error;
      // FEAT-162 — La pone la credencial del orquestador (servidor.js): la tarjeta lleva la firma de la sesión.
      // FEAT-128 — La sesión no vincula metas (fase 1): su `metaId` se ignora.
      const meta = autorSesion ? null : metaId;
      const r = tareas.crearTarjeta({ titulo, pedido, ...a.datos, ...(autorSesion ? { creadaPor: `sesion:${autorSesion}` } : {}), metaId: meta });
      if (!r.ok) return conCodigo(r);
      if (lanzar !== true) return { ok: true, tarea: tareas.resumen(r.tarea) };
      const l = await bot.lanzarTarjetaWeb(r.tarea.id, ctx);
      const tarea = tareas.resumen(tareas.obtener(r.tarea.id));
      return l.ok ? { ok: true, tarea, lanzada: true } : { ...error(l.codigo, l.error), tarea };
    },

    editarTarjeta(id, cuerpo = {}) {
      if (!idValido(id)) return error(400, 'Id de tarea inválido.');
      const cambios = {};
      if ('titulo' in cuerpo) cambios.titulo = cuerpo.titulo;
      if ('pedido' in cuerpo) cambios.pedido = cuerpo.pedido;
      if ('sujeto' in cuerpo || 'workspaceId' in cuerpo) {
        const actual = tareas.obtener(id);
        if (!actual) return error(404, 'No existe esa tarea.');
        const a = asignacion({
          sujeto: 'sujeto' in cuerpo ? cuerpo.sujeto : tareas.claveSujeto(actual.sujeto),
          workspaceId: 'workspaceId' in cuerpo ? cuerpo.workspaceId : actual.workspaceId
        });
        if (a.error) return a.error;
        Object.assign(cambios, a.datos);
      }
      const r = tareas.editarTarjeta(id, cambios);
      return r.ok ? { ok: true, tarea: tareas.resumen(r.tarea) } : conCodigo(r);
    },

    // FEAT-138 — Reordenar Por hacer: `antes` y `despues` son las vecinas donde se soltó (o null).
    moverTarjeta(id, cuerpo = {}) {
      if (!idValido(id)) return error(400, 'Id de tarea inválido.');
      const vecina = (v) => v === null || v === undefined || idValido(v);
      if (!vecina(cuerpo.antes) || !vecina(cuerpo.despues)) return error(400, 'Vecina inválida.');
      const r = tareas.moverTarjeta(id, { antes: cuerpo.antes ?? null, despues: cuerpo.despues ?? null });
      return r.ok ? { ok: true, tarea: tareas.resumen(r.tarea), movidas: r.movidas } : conCodigo(r);
    },

    async lanzarTarjeta(id) {
      if (!idValido(id)) return error(400, 'Id de tarea inválido.');
      const r = await bot.lanzarTarjetaWeb(id, ctx);
      return r.ok ? { ok: true, encolado: true } : error(r.codigo, r.error);
    },

    borrarTarjeta(id) {
      if (!idValido(id)) return error(400, 'Id de tarea inválido.');
      const antes = tareas.obtener(id);
      const r = tareas.borrarTarjeta(id);
      // FEAT-058 — Descartar una propuesta queda en el diario de quien la hizo.
      if (r.ok && antes?.propuesta && /^alma:/.test(antes.creadaPor || '') && almas.diario) {
        try {
          almas.diario.anotar(antes.creadaPor.slice('alma:'.length), { superficie: 'web', tipo: 'tablero:descartada', id, resumen: antes.titulo || '' });
        } catch { /* el diario es un registro: no frena el borrado */ }
      }
      return conCodigo(r);
    },

    // FEAT-059 — "Partir en tarjetas" con un agente orquestador.
    async partirTarjeta(id, { agente, workspaceId } = {}) {
      if (!idValido(id)) return error(400, 'Id de tarea inválido.');
      if (agente !== undefined && typeof agente !== 'string') return error(400, 'Agente inválido.');
      if (workspaceId !== undefined && workspaceId !== null && typeof workspaceId !== 'string') return error(400, 'Proyecto inválido.');
      const r = await bot.partirTarjetaWeb(id, { agente, workspaceId: workspaceId || null }, ctx);
      return r.ok ? { ok: true, encolado: true } : error(r.codigo, r.error);
    },

    // FEAT-058 — El usuario acepta la propuesta de un alma.
    aceptarPropuesta(id) {
      if (!idValido(id)) return error(400, 'Id de tarea inválido.');
      const r = tareas.aceptarPropuesta(id);
      return r.ok ? { ok: true, tarea: tareas.resumen(r.tarea) } : conCodigo(r);
    },

    agregarNota(id, texto) {
      if (!idValido(id)) return error(400, 'Id de tarea inválido.');
      const r = tareas.agregarNota(id, texto, 'usuario');
      return r.ok ? { ok: true, nota: r.nota } : conCodigo(r);
    },

    devolver(id) {
      if (!idValido(id)) return error(400, 'Id de tarea inválido.');
      const r = tareas.devolver(id);
      return r.ok ? { ok: true, tarea: tareas.resumen(r.tarea) } : conCodigo(r);
    },

    // FEAT-068 — Archivar saca una tarea cerrada del tablero, sin borrarla.
    archivarTarea(id) {
      if (!idValido(id)) return error(400, 'Id de tarea inválido.');
      const r = tareas.archivarTarea(id);
      return r.ok ? { ok: true, tarea: tareas.resumen(r.tarea) } : conCodigo(r);
    },

    desarchivarTarea(id) {
      if (!idValido(id)) return error(400, 'Id de tarea inválido.');
      const r = tareas.desarchivarTarea(id);
      return r.ok ? { ok: true, tarea: tareas.resumen(r.tarea) } : conCodigo(r);
    },

    // Los ids son los que el usuario ve con sus filtros: el servidor no
    // decide por columna, porque archivaría lo que el filtro escondía.
    archivarTareas(ids) {
      if (!Array.isArray(ids) || !ids.length) return error(400, 'Se espera una lista de ids.');
      if (ids.length > TOPE_ARCHIVAR) return error(400, `Se archivan hasta ${TOPE_ARCHIVAR} tareas por vez.`);
      if (!ids.every(idValido)) return error(400, 'Id de tarea inválido.');
      return conCodigo(tareas.archivarTareas(ids));
    },

    cancelarTarea(id) {
      if (!ID_TAREA.test(String(id))) return error(400, 'Id de tarea inválido.');
      const r = bot.cancelarTarea(id);
      return r.ok ? { ok: true, accion: r.accion } : error(r.codigo, r.error);
    },

    async reintentarTarea(id) {
      if (!ID_TAREA.test(String(id))) return error(400, 'Id de tarea inválido.');
      const r = await bot.reintentarTarea(id, ctx);
      return r.ok ? { ok: true, encolado: true } : error(r.codigo, r.error);
    },

    // ---------------------------------------------------------------- FEAT-055

    async fanout() {
      const lentos = [];
      const lotes = [];
      await Promise.all(workspacesDeFanout().map(async (w) => {
        const workspace = { id: String(w.id), nombre: w.displayName || w.name };
        const r = await leerConLimite(w);
        if (r === VENCIDA) { lentos.push(workspace.nombre); return; }
        // La ruta nunca sale: el workspace va por id y nombre.
        for (const lote of r?.lotes || []) lotes.push({ ...lote, workspace });
      }));
      lotes.sort((a, b) => String(b.actualizado || '').localeCompare(String(a.actualizado || '')));
      return { ok: true, lotes, lentos };
    },

    /**
     * FEAT-057 — Pide detener una subtarea en curso. El centinela es una
     * escritura en el repo del lote: solo se escribe sobre una subtarea que la
     * lectura de ahora confirma que existe y está corriendo.
     */
    async detenerFanout({ workspaceId, lote, tarea } = {}) {
      // `detalleLotes` recorta slug e id a 80: uno de 80 podría ser el recorte de otro.
      const campo = (v) => typeof v === 'string' && v.length > 0 && v.length < 80;
      if (!campo(workspaceId) || !campo(lote) || !campo(tarea)) return error(400, 'Faltan el proyecto, el lote o la subtarea.');
      const w = workspacesDeFanout().find((x) => String(x.id) === workspaceId);
      if (!w) return error(404, 'Proyecto desconocido.');
      const r = await leerConLimite(w, { maximo: Infinity });
      if (r === VENCIDA || !r) return error(503, 'El proyecto no responde: probá de nuevo en un momento.');
      const sub = r.lotes?.find((l) => l.slug === lote)?.tareas?.find((t) => t.id === tarea);
      if (!sub) return error(404, 'No existe ese lote o esa subtarea.');
      if (sub.estado !== 'corriendo' && sub.estado !== 'reintentando') return error(400, 'La subtarea no está en curso.');
      try {
        detener(w.path, lote, tarea);
      } catch {
        return error(500, 'No se pudo pedir la detención.');
      }
      return { ok: true, lote, tarea };
    },

    async escucharTarea(id) {
      if (!ID_TAREA.test(String(id))) return error(400, 'Id de tarea inválido.');
      const r = await bot.escucharTarea(id);
      // BE-064 — `sinVoz` viaja al servidor de la red, que la lee con la suya.
      if (!r.ok) return conMotivo(r, r.sinVoz ? { ...error(r.codigo, r.error), sinVoz: true } : error(r.codigo, r.error));
      // El servidor lo manda tal cual, con las mismas cabeceras base.
      return { binario: r.audio, tipo: 'audio/wav' };
    },

    // FEAT-211 — La voz por fragmentos: la lista de un turno y el audio de uno.
    vozFragmentos(id) {
      if (!ID_TAREA.test(String(id))) return error(400, 'Id de tarea inválido.');
      if (typeof bot.vozFragmentos !== 'function') return error(404, 'Este daemon no tiene la voz por fragmentos.');
      return bot.vozFragmentos(id);
    },

    async escucharFragmento(id, { fragmento, huella, version } = {}) {
      if (!ID_TAREA.test(String(id))) return error(400, 'Id de tarea inválido.');
      if (typeof bot.escucharFragmento !== 'function') return error(404, 'Este daemon no tiene la voz por fragmentos.');
      const r = await bot.escucharFragmento(id, { n: fragmento, huella, version });
      if (!r.ok) return conMotivo(r, r.sinVoz ? { ...error(r.codigo, r.error), sinVoz: true } : error(r.codigo, r.error));
      return { binario: r.audio, tipo: 'audio/wav' };
    },

    // FEAT-056 — Sin clave, la voz por defecto (la de un cast).
    async prepararVoz({ clave } = {}) {
      let voz = null;
      if (clave !== undefined && clave !== null && clave !== '') {
        try { almas.rutas.validarClave(String(clave)); } catch { return error(400, 'Clave de alma inválida.'); }
        const a = alma(String(clave));
        if (!a) return error(404, 'No existe esa alma.');
        // FEAT-204 — El perfil con el que suena (`voz_por_alma` o el de su nombre), no el nombre que se muestra.
        voz = bot.perfilDeVozDeAlma ? bot.perfilDeVozDeAlma(a.clave, { nombre: a.voz }) : a.voz;
      }
      const r = await bot.prepararVoz({ voz });
      if (!r.ok) return error(r.codigo, r.error);
      return { ok: true, perfil: r.perfil, proveedor: r.proveedor, precargado: r.precargado };
    },

    // ---------------------------------------------------------------- FEAT-075

    async motores() {
      if (!motores) return error(503, 'Sin configuración de motores.');
      return vistaMotores();
    },

    // FEAT-202 S6 (D9) — Para la API v2: la vista de la consola más el estado de cada motor (`estadoDeMotores`, con sus
    // capacidades, su cupo y sus modelos) y la tabla de roles resuelta. La proyección con lista blanca la aplica
    // `web/v2/motores.js`; esto nunca sale crudo.
    async motoresV2() {
      if (!motores) return error(503, 'Sin configuración de motores.');
      const vista = await vistaMotores();
      const config = motores.config();
      let estados = [];
      try { estados = typeof motores.estados === 'function' ? await motores.estados(config) : []; } catch { estados = []; }
      let roles = [];
      try { roles = typeof motores.rolesResueltos === 'function' ? motores.rolesResueltos(config) : []; } catch { roles = []; }
      // FEAT-203 S0 — La tabla de Roles: las intenciones más `consolidar` (la regla general de las consolidaciones),
      // aunque no esté en el archivo. Las reglas de cada sujeto (`alma:<id>`, `consolidar:<id>`, `cast:<nombre>`) no
      // van acá: ya están en `sujetos`.
      const intenciones = motores.rolesIntencion || [];
      // FEAT-205 — Y las reglas generales de las almas (`alma`) y de los casts (`cast`), con su fila en Roles.
      roles = roles.filter((r) => r && (intenciones.includes(r.rol) || GENERALES_V2.includes(r.rol)));
      for (const general of GENERALES_V2) {
        if (roles.some((r) => r.rol === general)) continue;
        try {
          const tabla = (config && config.motores && config.motores.roles) || {};
          roles.push({ rol: general, ...motores.elegir(config, general), origen: tabla[general] ? 'config' : 'defecto' });
        } catch { /* sin la regla general, la tabla sigue con las intenciones */ }
      }
      // FEAT-203 S0 — Qué motor, modelo y esfuerzo acepta cada rol al guardar (`motores/admiten.js`), para los dos
      // grupos de la tabla.
      const cuentas = Object.keys((config && config.motores && config.motores.cuentas) || {});
      const admiten = (rol) => {
        try { return typeof motores.admiten === 'function' ? motores.admiten(rol, cuentas) : null; } catch { return null; }
      };
      // FEAT-205 — El respaldo de cada rol y cada sujeto: el que rige, de dónde sale, si aplica y qué acepta.
      const respaldoDe = (rol) => {
        try { return typeof motores.respaldoDeRol === 'function' ? motores.respaldoDeRol(config, rol) : null; } catch { return null; }
      };
      roles = roles.map((r) => ({ ...r, admiten: admiten(r.rol), respaldo: respaldoDe(r.rol) }));
      const sujetos = (vista.sujetos || []).map((s) => ({ ...s, admiten: admiten(s.rol), respaldo: respaldoDe(s.rol) }));
      // FEAT-203 S0 — El destino si agy no puede: el valor que rige (`fallbackAgy`, ya validado por el cargador), sin
      // `claude@principal` y con la cuenta en `motores.cuentas`.
      const f = config ? config.fallbackAgy : null;
      const m = typeof f === 'string' ? /^claude@([a-z0-9][a-z0-9-]{0,31})$/.exec(f) : null;
      // FEAT-206 — `antigravity` también es un destino global.
      const destino = f === 'deepseek' || f === 'opencode-go' || f === 'antigravity' ? f : (m && m[1] !== 'principal' && cuentas.includes(m[1]) ? f : null);
      return { ...vista, sujetos, motores: estados, roles, respaldo: { destino } };
    },

    // `{ rol, motor, modelo, esfuerzo }` o `{ rol, quitar: true }` (vuelve a
    // heredar). Valida estricto con `roles.js`; si no valida, nada se guarda.
    async guardarMotor(cuerpo, { deV2 = false } = {}) {
      if (!motores) return error(503, 'Sin configuración de motores.');
      const rol = typeof cuerpo?.rol === 'string' ? cuerpo.rol : '';
      // FEAT-202 S0 — También los roles por intención (`audit`, `run`, `texto`…), para la terminal (API v2). La consola
      // vieja no los lista: siguen fuera de `sujetosDeMotor()`.
      // FEAT-203 S0 — Y, desde la API v2, la regla general de las consolidaciones (`consolidar`), que la terminal muestra
      // en Roles. La consola vieja sigue sin editarla (queda para `set_config`).
      // FEAT-205 — Y, desde la API v2, las de las almas (`alma`) y los casts (`cast`).
      const deIntencion = (deV2 && GENERALES_V2.includes(rol)) || (motores.rolesIntencion ? motores.rolesIntencion.includes(rol) : false);
      if (!deIntencion && !sujetosDeMotor().some((s) => s.rol === rol)) return error(404, 'No es un rol editable desde la consola (alma, su consolidación, agente castable o rol por intención).');
      // FEAT-205 — `respaldo` (solo API v2): ausente no se toca; `"heredar"`, un destino o `null`. Sin `motor` ni `quitar`,
      // solo se guarda el respaldo; con los dos, una sola escritura.
      const conRespaldo = deV2 && cuerpo && Object.prototype.hasOwnProperty.call(cuerpo, 'respaldo');
      const tocaRol = cuerpo.quitar === true || cuerpo.motor !== undefined;
      if (!tocaRol && !conRespaldo) return { ...error(400, 'Falta el motor (o quitar, o respaldo).'), campo: 'motor' };
      const entrada = !tocaRol
        ? undefined
        : cuerpo.quitar === true
          ? null
          : { motor: cuerpo.motor, modelo: cuerpo.modelo ?? null, esfuerzo: cuerpo.esfuerzo ?? null };
      let r;
      try {
        r = conRespaldo ? motores.guardarRol(rol, entrada, { respaldo: cuerpo.respaldo }) : motores.guardarRol(rol, entrada);
      } catch (err) {
        return error(500, `No se pudo guardar: ${String(err?.message || err).slice(0, 200)}`);
      }
      if (!r.ok) return r.campo ? { ...error(400, r.motivo), campo: r.campo } : error(400, r.motivo);
      // FEAT-206 — Lo que la escritura dejó fuera de lo guardado (un rol de lectura en claude) queda en el log.
      for (const a of (Array.isArray(r.avisos) ? r.avisos : [])) process.stderr.write(`[consola] motores.roles: ${a}
`);
      // Un rol en claude exige sondas vigentes: se disparan ya, en segundo
      // plano, si hacen falta (si están vigentes no se vuelven a pagar).
      if (entrada && entrada.motor === 'claude') {
        try {
          // FEAT-085 — Las de la cuenta que quedó guardada (la web no la edita, la conserva).
          const guardado = (r.roles && r.roles[rol]) || entrada;
          Promise.resolve(motores.sondasClaude(claveDeSondas(guardado)).dispararSiHaceFalta()).catch(() => {});
        } catch { /* el próximo turno las dispara igual */ }
      }
      return vistaMotores();
    },

    // ---------------------------------------------------------------- FEAT-134
    // Ajustes. Estos métodos NO están en NIVEL_DE_MUTACION ni en rutasApi: sin
    // nivel, un nodo remoto nunca los ejecuta por RPC (cliente-nodo.js).

    async ajustes() {
      if (!ajustes) return error(503, 'Sin Ajustes en este proceso.');
      return vistaAjustes();
    },

    async guardarAjustes(cuerpo) {
      if (!ajustes) return error(503, 'Sin Ajustes en este proceso.');
      const rolesPermitidos = new Set(sujetosDeMotor().map((x) => x.rol));
      let r;
      try {
        r = ajustes.guardar(cuerpo, { rolesPermitidos });
      } catch (err) {
        return error(500, `No se pudo guardar: ${String(err?.message || err).slice(0, 200)}`);
      }
      if (!r.ok) {
        const extra = {};
        if (r.campo) extra.campo = r.campo;
        if (r.conflictos) { extra.conflictos = r.conflictos; extra.estado = r.estado && r.estado.ok ? conExtrasDeAjustes(r.estado) : null; }
        return { ...error(r.codigo || 400, r.error), ...extra };
      }
      // FEAT-210 §6 — Imágenes apagadas (todas o de un alma): lo que estaba en la cola sale con `apagadas`. Un solo
      // lugar para v1 y v2; `lib/ajustes.js` no conoce la cola.
      if (cuerpo && cuerpo.imagenes !== undefined && typeof bot.alGuardarImagenes === 'function') {
        try { bot.alGuardarImagenes(); } catch { /* el trabajo de la cola relee la config igual */ }
      }
      // Un rol que quedó en claude exige sondas vigentes: una vez por cuenta.
      if (motores) {
        const claves = new Set((r.cambiadosClaude || []).map((x) => claveDeSondas(x)));
        for (const clave of claves) {
          try { Promise.resolve(motores.sondasClaude(clave).dispararSiHaceFalta()).catch(() => {}); } catch { /* el próximo turno las dispara */ }
        }
      }
      return { ...vistaAjustes(), guardado: !r.sinCambios };
    },

    // ---------------------------------------------------------------- FEAT-169 F4
    // /claude desde la consola. Rutas locales, como Ajustes: lanzan procesos en
    // esta PC, así que no tienen nivel y ningún nodo las corre por RPC.

    async claude() { return deClaude((c) => c.vista()); },
    async lanzarClaude(cuerpo) { return deClaude((c) => c.lanzar(cuerpo)); },
    async detenerClaude(cuerpo) { return deClaude((c) => c.detener(cuerpo)); },
    async limpiarClaude(cuerpo) { return deClaude((c) => c.limpiar(cuerpo)); },
    async logClaude(key, n) { return deClaude((c) => c.log(key, n)); },
    // FEAT-201 F2 — Para v2: el diálogo «Nueva sesión» sin leer logs, y Claude en la terminal (no lanza nada).
    async proyectosClaude() { return deClaude((c) => c.proyectos()); },
    async claudeLocal(cuerpo) { return deClaude((c) => c.local(cuerpo)); },

    // FEAT-166 — El saldo de DeepSeek, aparte de Ajustes y del Panel: la UI lo
    // pide después de pintar. El motor ya acota la espera (5 s) y cachea (5 min).
    async saldoDeepseek() {
      if (!deepseek) return error(503, 'Sin DeepSeek en este proceso.');
      if (!estadoDeepseek().key) return { ok: false, motivo: 'falta DEEPSEEK_API_KEY' };
      try { return await deepseek.saldo(); } catch { return { ok: false, motivo: 'DeepSeek no responde' }; }
    },

    // FEAT-173 — El cupo de un motor que sabe informarlo (`consultarCupo`), aparte:
    // la UI lo pide después de pintar. El motor acota la espera (5 s) y cachea (5 min).
    async cupoMotor(id) {
      if (!motores || typeof motores.cupo !== 'function') return error(503, 'Sin motores en este proceso.');
      if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(id)) return error(400, 'Motor inválido.');
      try {
        const r = await motores.cupo(id);
        return r || error(404, `El motor ${id} no informa su cupo.`);
      } catch { return { ok: false, motivo: 'sin respuesta' }; }
    },

    // FEAT-204 — Tras escribir el carácter en Voicebox: la próxima lectura de perfiles (v1 y v2) va a Voicebox.
    invalidarPerfiles() {
      cachePerfiles = null; epocaPerfiles += 1;
    },

    // FEAT-204 — El carácter de una voz (`caracter-voz.js`). Invalida la caché de perfiles antes de responder, salga
    // como salga: un 502 también puede haber escrito.
    async guardarCaracter(cuerpo) {
      if (!ajustes || typeof ajustes.caracter !== 'function') return error(503, 'Sin Ajustes en este proceso.');
      try {
        return await ajustes.caracter(cuerpo);
      } catch (err) {
        return error(500, `No se pudo guardar el carácter: ${String(err?.message || err).slice(0, 200)}`);
      } finally {
        cachePerfiles = null; epocaPerfiles += 1;
      }
    },

    // FEAT-204 S3 — Los efectos de una voz (`efectos-voz.js`). Como el carácter: invalida la caché de perfiles salga
    // como salga.
    async guardarEfectos(cuerpo) {
      if (!ajustes || typeof ajustes.efectos !== 'function') return error(503, 'Sin Ajustes en este proceso.');
      try {
        return await ajustes.efectos(cuerpo);
      } catch (err) {
        return error(500, `No se pudieron guardar los efectos: ${String(err?.message || err).slice(0, 200)}`);
      } finally {
        cachePerfiles = null; epocaPerfiles += 1;
      }
    },

    // FEAT-204 S3 — `forzar` (Releer en la terminal) salta la caché de 10 s.
    async perfilesAjustes({ forzar = false } = {}) {
      if (!ajustes) return error(503, 'Sin Ajustes en este proceso.');
      const ahora = Date.now();
      if (!forzar && cachePerfiles && ahora - cachePerfiles.en < CACHE_PERFILES_MS) return cachePerfiles.valor;
      const epoca = epocaPerfiles;
      try {
        const valor = await ajustes.perfiles();
        if (epoca === epocaPerfiles) cachePerfiles = { en: ahora, valor };
        return valor;
      } catch (err) {
        return error(503, `No se pudieron leer los perfiles: ${String(err?.message || err).slice(0, 200)}`);
      }
    },

    // Suena en el navegador: devuelve el WAV, y qué sonó en cabeceras.
    async probarVoz(cuerpo) {
      if (!bot.probarVoz) return error(503, 'Sin voz en este proceso.');
      const voz = typeof cuerpo?.voz === 'string' ? cuerpo.voz.trim() : '';
      if (!voz || voz.length > 128 || /[\u0000-\u001f\u007f-\u009f]/.test(voz)) return error(400, 'Elegí una voz.');
      // FEAT-204 S2 — El idioma del perfil tal cual (un código de dos letras); sin él, español. `bot.probarVoz` dice si
      // tiene frase para ese idioma.
      const idioma = typeof cuerpo?.idioma === 'string' && /^[a-z]{2}$/.test(cuerpo.idioma) ? cuerpo.idioma : 'es';
      const proveedor = cuerpo?.proveedor === 'omnivoice' || cuerpo?.proveedor === 'voicebox' ? cuerpo.proveedor : null;
      let vozPorPerfil = null;
      if (cuerpo?.vozPorPerfil !== undefined && cuerpo.vozPorPerfil !== null) {
        const v = ajustes && ajustes.validarVozPorPerfil ? ajustes.validarVozPorPerfil(cuerpo.vozPorPerfil) : { ok: false, motivo: 'Sin Ajustes en este proceso.' };
        if (!v.ok) return error(400, v.motivo);
        vozPorPerfil = v.valor;
      }
      const ahora = Date.now();
      if (ahora - ultimaPrueba < ESPACIO_PRUEBAS_MS) return error(429, 'Esperá unos segundos entre pruebas.');
      ultimaPrueba = ahora;
      const r = await bot.probarVoz({ voz, idioma, proveedor, vozPorPerfil });
      if (!r.ok) return error(r.codigo, r.error);
      const pref = r.preferencia ? `${r.preferencia.proveedor}:${r.preferencia.cumplida ? 'cumplida' : 'no'}${r.preferencia.motivo ? `:${r.preferencia.motivo}` : ''}` : '';
      return {
        binario: r.audio,
        tipo: 'audio/wav',
        cabeceras: {
          'x-lagrange-perfil': encodeURIComponent(r.perfil || voz),
          'x-lagrange-proveedor': encodeURIComponent(r.proveedor || ''),
          ...(pref ? { 'x-lagrange-preferencia': encodeURIComponent(pref) } : {})
        }
      };
    },

    // ---------------------------------------------------------------- FEAT-066

    // FEAT-069 — Solo lectura: la consola avisa, nunca actualiza (D4).
    async proveedores() {
      if (!proveedores) return error(503, 'Sin datos de proveedores.');
      try {
        return { ok: true, proveedores: await proveedores.lista() };
      } catch (err) {
        return error(503, `No se pudo consultar: ${String(err?.message || err).slice(0, 200)}`);
      }
    },

    programaciones() {
      if (!programaciones) return sinRegistro();
      return { ok: true, programaciones: programaciones.listar(), topeFallos: programaciones.TOPE_FALLOS };
    },

    /**
     * Lo mismo que `/cron nueva`, con una diferencia: el proyecto de un agente
     * es explícito. Telegram toma el último usado porque no tiene dónde
     * elegirlo; acá hay selector, y adivinar sobre qué repo corre un trabajo
     * nocturno no es aceptable.
     */
    crearProgramacion({ titulo, pedido, sujeto, workspaceId, horario, silencioso = false, avisarTelegram = false } = {}) {
      if (!programaciones) return sinRegistro();
      if (sujeto === null || sujeto === undefined || sujeto === '') return error(400, 'Una programación se asigna a un alma o a un agente.');
      const a = asignacion({ sujeto, workspaceId });
      if (a.error) return a.error;
      if (a.datos.sujeto.tipo === 'agente' && !a.datos.workspaceId) return error(400, 'Un agente programado necesita un proyecto.');
      // El modelo EFECTIVO de ahora queda congelado, igual que en Telegram.
      const { model, effortPorDefecto } = modeloEfectivo() || {};
      const r = programaciones.crear({
        titulo: titulo === '' ? undefined : titulo,
        pedido, horario, ...a.datos,
        modelo: model || null, esfuerzo: effortPorDefecto || null,
        silencioso: silencioso === true,
        avisarTelegram: avisarTelegram === true,
        origen: 'web'
      });
      return r.ok ? { ok: true, programacion: r.programacion } : conCodigo(r);
    },

    pausarProgramacion(id) {
      if (!programaciones) return sinRegistro();
      if (!ID_PROGRAMACION.test(String(id))) return error(400, 'Id de programación inválido.');
      return conCodigo(programaciones.activar(id, false));
    },

    seguirProgramacion(id) {
      if (!programaciones) return sinRegistro();
      if (!ID_PROGRAMACION.test(String(id))) return error(400, 'Id de programación inválido.');
      return conCodigo(programaciones.activar(id, true));
    },

    borrarProgramacion(id) {
      if (!programaciones) return sinRegistro();
      if (!ID_PROGRAMACION.test(String(id))) return error(400, 'Id de programación inválido.');
      return conCodigo(programaciones.borrar(id));
    },

    contextoAgente(nombre) {
      if (!nombreAgenteValido(nombre)) return error(400, 'Nombre de agente inválido.');
      if (!bot.agentesCasteables().some((a) => a.nombre === nombre)) return error(404, 'No es un agente castable.');
      const ultimoCast = tareas.listar({ sujeto: `agente:${nombre}` }).filter((t) => t.estado === 'ok').at(-1) || null;
      return {
        ok: true,
        nombre,
        ...estadoAgente(nombre),
        memoria: ultimoCast ? ultimoCast.memoria : null
      };
    },

    // FEAT-079 — El criterio que el agente acumuló en mcp-memory (decisiones y
    // correcciones), de solo lectura. El texto pasa por el mismo redactor que
    // el visor de reglas; ni el hash ni la sesión salen de acá, y un fallo del
    // servicio no reenvía su motivo (puede traer detalles del servicio).
    async criterioAgente(nombre) {
      if (!nombreAgenteValido(nombre)) return error(400, 'Nombre de agente inválido.');
      if (!bot.agentesCasteables().some((a) => a.nombre === nombre)) return error(404, 'No es un agente castable.');
      if (!criterio) return error(503, 'Sin servicio de memoria.');
      let r = null;
      try { r = await criterio(nombre); } catch { r = null; }
      if (!r || !r.ok || !Array.isArray(r.entradas)) return error(503, 'El servicio de memoria no respondió.');
      const recortar = (t) => (t.length > TOPE_TEXTO_CRITERIO ? `${t.slice(0, TOPE_TEXTO_CRITERIO)}…` : t);
      return {
        ok: true,
        total: r.entradas.length,
        truncado: Boolean(r.truncado),
        entradas: r.entradas.slice(0, TOPE_CRITERIO).map((e) => ({
          tipo: tipoCriterio(e),
          texto: recortar(redactarReglas(String(e.contenido ?? ''))),
          usos: Number.isFinite(e.usos) ? e.usos : 0,
          creado: typeof e.creado === 'string' ? e.creado : null
        }))
      };
    },

    // ---------------------------------------------------------------- SEC-021

    // Lo que el agente aprendió en turnos con red (o sin datos de red), retenido
    // hasta que el usuario lo promueva. El texto es no confiable: pasa por el
    // redactor y el cliente lo pinta como texto, nunca como HTML.
    cuarentenaAgente(nombre) {
      return vistaCuarentena(nombre);
    },

    // FEAT-237 D7 — La de un alma. Aprobar y descartar comparten las rutas de los agentes: decide el id (`qa_…`).
    cuarentenaAlma(clave) {
      return vistaCuarentenaAlma(clave);
    },

    async promoverCuarentena(nombre, id) {
      if (ID_CUARENTENA_ALMA.test(String(id || ''))) {
        const a = alma(nombre);
        if (!a) return error(404, 'No existe esa alma.');
        if (!almas || !almas.cuarentena) return error(503, 'Sin cuarentena.');
        let r;
        try { r = almas.cuarentena.promover(a.clave, String(id), { superficie: 'panel' }); } catch (err) { r = { ok: false, motivo: err.message }; }
        if (!r || !r.ok) return error(409, `No se aprobó: ${String(r?.motivo || 'sin detalle').slice(0, 160)}`);
        const v = vistaCuarentenaAlma(a.clave);
        return v.ok ? { ...v, aplicadas: r.aplicadas.length, rechazadas: r.rechazadas.map((x) => ({ op: x.op?.tipo || null, id: x.op?.id || null, motivo: String(x.motivo || '').slice(0, 160) })), nota: r.nota } : v;
      }
      if (!nombreAgenteValido(nombre)) return error(400, 'Nombre de agente inválido.');
      if (!bot.agentesCasteables().some((a) => a.nombre === nombre)) return error(404, 'No es un agente castable.');
      if (!cuarentena) return error(503, 'Sin cuarentena.');
      let r;
      try { r = await cuarentena.promover(String(id || ''), nombre); } catch (err) { r = { ok: false, motivo: err.message }; }
      // El motivo es nuestro (id, carrera, memoria caída): no trae contenido del servicio.
      if (!r || !r.ok) return error(409, `No se promovió: ${String(r?.motivo || 'sin detalle').slice(0, 160)}`);
      return vistaCuarentena(nombre);
    },

    descartarCuarentena(nombre, id) {
      if (ID_CUARENTENA_ALMA.test(String(id || ''))) {
        const a = alma(nombre);
        if (!a) return error(404, 'No existe esa alma.');
        if (!almas || !almas.cuarentena) return error(503, 'Sin cuarentena.');
        let r;
        try { r = almas.cuarentena.descartar(a.clave, String(id), { superficie: 'panel' }); } catch (err) { r = { ok: false, motivo: err.message }; }
        if (!r || !r.ok) return error(409, `No se descartó: ${String(r?.motivo || 'sin detalle').slice(0, 160)}`);
        return vistaCuarentenaAlma(a.clave);
      }
      if (!nombreAgenteValido(nombre)) return error(400, 'Nombre de agente inválido.');
      if (!bot.agentesCasteables().some((a) => a.nombre === nombre)) return error(404, 'No es un agente castable.');
      if (!cuarentena) return error(503, 'Sin cuarentena.');
      let r;
      try { r = cuarentena.descartar(String(id || ''), nombre); } catch (err) { r = { ok: false, motivo: err.message }; }
      if (!r || !r.ok) return error(409, `No se descartó: ${String(r?.motivo || 'sin detalle').slice(0, 160)}`);
      return vistaCuarentena(nombre);
    },

    // ---------------------------------------------------------------- FEAT-076

    // El hilo de cada motor y cuánto le queda de la ventana. El id del hilo va
    // recortado: identifica sin servir para retomarlo desde afuera.
    hiloAlma(clave, ahora = Date.now()) {
      const a = alma(clave);
      if (!a) return error(404, 'No existe esa alma.');
      const entrada = almas.hilos.leerEstado().almas?.[a.clave] || null;
      const ventana = almas.hilos.VENTANA_MS;
      const hilos = almas.hilos.hilosDe(entrada).map(([motor, h]) => {
        const ultimo = Date.parse(h.ultimo_turno || '');
        const resta = Number.isFinite(ultimo) ? ventana - (ahora - ultimo) : null;
        return {
          motor,
          hilo: String(h.conversation_id).slice(0, 8),
          ultimoTurno: h.ultimo_turno || null,
          venceEnMs: resta !== null && resta > 0 ? resta : null,
          ...(MOTORES_HILO_LOCAL.includes(motor) ? tamanoYCosto(almas, a.clave, h.conversation_id) : {})
        };
      });
      // FEAT-085 — La clave de cuenta: los hilos de un alma con cuenta se guardan bajo `claude@<cuenta>`.
      // FEAT-097 — Con la ventana de cuota abierta, el próximo turno va a `claude@<cuenta>` (o a deepseek u opencode-go, FEAT-168/175).
      const cfg = motores ? motores.config() : null;
      const fb = motores ? fallbackDe(cfg, `alma:${a.clave}`) : null;
      const deFallback = fb && (fb.motor === 'claude' ? `claude@${fb.cuenta}` : fb.motor);
      const efectivo = deFallback || (motores ? claveDeSondas(motores.elegir(cfg, `alma:${a.clave}`)) : 'antigravity');
      return { ok: true, clave: a.clave, turnos: entrada?.turnos || 0, ventanaMs: ventana, efectivo, hilos, consolidacion: ultimaConsolidacion(almas, a.clave) };
    },

    // Solo lo que el alma hizo en segundo plano: las líneas sin `tipo` son
    // turnos de charla y ya están en Actividad reciente.
    diarioAlma(clave) {
      const a = alma(clave);
      if (!a) return error(404, 'No existe esa alma.');
      const deFondo = (e) => e && typeof e.tipo === 'string'
        && (['consolidacion', 'saneado', 'rechazo', 'olvidar'].includes(e.tipo) || e.tipo.startsWith('memoria:'));
      const eventos = almas.diario.ultimas(a.clave, 50).filter(deFondo).slice(-10).reverse()
        .map((e) => ({ ts: e.ts || null, tipo: e.tipo, id: e.id || null, motivo: e.motivo || null, resumen: e.resumen || null }));
      return { ok: true, clave: a.clave, eventos };
    },

    // Archivos de reglas del proyecto del hilo actual del agente. La ruta del
    // proyecto la resuelve `reglas.raizDe` en el servidor y nunca sale de acá.
    async reglasAgente(nombre) {
      if (!reglas) return error(503, 'Sin visor de reglas.');
      if (!nombreAgenteValido(nombre)) return error(400, 'Nombre de agente inválido.');
      if (!bot.agentesCasteables().some((a) => a.nombre === nombre)) return error(404, 'No es un agente castable.');
      const raiz = reglas.raizDe(nombre);
      if (!raiz) return error(404, 'El hilo del agente no está en un proyecto conocido.');
      const lista = await reglas.descubrir(raiz);
      if (!lista) return error(404, 'El proyecto ya no existe.');
      return { ok: true, ...lista };
    },

    async reglaAgente(nombre, id) {
      if (!reglas) return error(503, 'Sin visor de reglas.');
      if (!nombreAgenteValido(nombre)) return error(400, 'Nombre de agente inválido.');
      if (!/^[0-9a-f]{12}$/.test(String(id))) return error(400, 'Id de archivo inválido.');
      if (!bot.agentesCasteables().some((a) => a.nombre === nombre)) return error(404, 'No es un agente castable.');
      const raiz = reglas.raizDe(nombre);
      if (!raiz) return error(404, 'El hilo del agente no está en un proyecto conocido.');
      const r = await reglas.leer(raiz, id);
      if (!r.ok) return error(r.codigo || 500, r.error);
      return r;
    },

    // ---------------------------------------------------------------- FEAT-162
    // La vista Orquestación. Abrir, pasos y terminar los hace la herramienta `consola` con su credencial
    // (servidor.js, rutasOrquestador); acá, lo del usuario: ver, frenar y decidir las aprobaciones.

    orquestaciones() {
      if (!orquestaciones) return error(503, 'Sin registro de orquestaciones.');
      return { ok: true, orquestaciones: orquestaciones.listar() };
    },

    frenarOrquestacion(id) {
      if (!orquestaciones) return error(503, 'Sin registro de orquestaciones.');
      const r = orquestaciones.frenar(String(id));
      if (!r.ok) return conCodigo(r);
      // BE-133 — La sesión se entera por su buzón y puede dejar un último mensaje (la conversación sigue abierta).
      const { sesion, nota, ...publico } = r;
      if (sesion && typeof entregarNota === 'function') {
        try {
          entregarNota(sesion, { texto: 'El usuario frenó esta orquestación. No podés hacer nada más en su nombre; dejale un último mensaje con consola responder: dónde quedaste y qué falta.',
            orquestacion: r.orquestacion.id, titulo: r.orquestacion.titulo, nota: nota.id });
        } catch { /* la entrega es un aviso: el freno ya está hecho */ }
      }
      return publico;
    },

    cerrarOrquestacion(id) {
      if (!orquestaciones) return error(503, 'Sin registro de orquestaciones.');
      return conCodigo(orquestaciones.terminar(String(id)));
    },

    /**
     * F3 — Una nota del usuario para la sesión que orquesta: queda en la conversación y, si la sesión recibe
     * mensajes, le llega a su buzón (al terminar su turno, o despertándola si está ociosa).
     */
    notaOrquestacion(id, cuerpo = {}) {
      if (!orquestaciones) return error(503, 'Sin registro de orquestaciones.');
      const r = orquestaciones.anotarConversacion(String(id), { de: 'usuario', texto: cuerpo.texto, respuestaA: cuerpo.respuestaA ?? null });
      if (!r.ok) return conCodigo(r);
      const o = r.orquestacion;
      let entregada = false;
      if (o.sesion && typeof entregarNota === 'function') {
        try { entregada = entregarNota(o.sesion, { texto: r.nota.texto, orquestacion: o.id, titulo: o.titulo, nota: r.nota.id })?.ok === true; } catch { entregada = false; }
      }
      return { ok: true, nota: r.nota, entregada };
    },

    rechazarOrquestacion(id, aprobacion) {
      if (!orquestaciones) return error(503, 'Sin registro de orquestaciones.');
      return conCodigo(orquestaciones.resolverAprobacion(String(id), String(aprobacion), false));
    },

    /** Ejecuta lo que pidió la sesión, con el nivel completo del usuario que aprueba. */
    async aprobarOrquestacion(id, aprobacion) {
      if (!orquestaciones) return error(503, 'Sin registro de orquestaciones.');
      const r = orquestaciones.resolverAprobacion(String(id), String(aprobacion), true);
      if (!r.ok) return conCodigo(r);
      // F3 — La de una herramienta del MCP: no hay nada que correr acá; la sesión la usa al volver a pedirla.
      if (r.local) return { ok: true, local: true };
      // Solo métodos de la consola: el registro lo guardó la credencial, que no llega a los vedados.
      if (typeof api[r.metodo] !== 'function' || ['aprobarOrquestacion', 'rechazarOrquestacion', 'frenarOrquestacion', 'cerrarOrquestacion'].includes(r.metodo)) {
        orquestaciones.resultadoAprobacion(String(id), String(aprobacion), { resultado: 'error' });
        return error(400, 'La aprobación pide algo que la consola no hace.');
      }
      let res;
      try {
        res = await api[r.metodo](...(Array.isArray(r.args) ? r.args : []));
      } catch (err) {
        orquestaciones.resultadoAprobacion(String(id), String(aprobacion), { resultado: 'error' });
        return error(500, `Falló al ejecutarla: ${String(err?.message || err).slice(0, 200)}`);
      }
      const bien = !(res?.ok === false || (Number.isInteger(res?.codigo) && res.codigo >= 400));
      const enlace = !bien ? null : r.metodo === 'crearTarjeta' && typeof res?.tarea?.id === 'string' ? { tipo: 'tarjeta', id: res.tarea.id } : null;
      orquestaciones.resultadoAprobacion(String(id), String(aprobacion), { resultado: bien ? 'ok' : 'error', enlace });
      return { ok: bien, ejecutada: r.metodo, resultado: res, ...(bien ? {} : { codigo: res?.codigo || 400, error: res?.error || 'Falló.' }) };
    }
  };
  return api;
}
