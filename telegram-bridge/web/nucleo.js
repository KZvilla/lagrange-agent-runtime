/**
 * FEAT-052 — Las operaciones que usa la API v2 (`v2/lecturas.js`, `v2/mutaciones.js`).
 *
 * Validan la entrada y llaman a las mismas funciones que usan los comandos de
 * Telegram (`cancelarCarriles`, `olvidarRecuerdo`…), que se reciben inyectadas
 * desde `bot.js`. Devuelven objetos planos; un `codigo` distinto de 200 lo
 * traduce `v2/rutas.js` al estado HTTP. Los turnos los despacha `v2/mutaciones.js`.
 */

import { CHAT_WEB_TERMINAL } from './canal.js';
import { redactarTexto } from './redactar.js';
import { createRequire } from 'node:module';
import { guardarAdjunto, explicarMotivo, dirAdjuntos, TOPE_ARCHIVO_BYTES } from '../adjuntos.js';


const { esRolRetirado, textoRolRetirado } = createRequire(import.meta.url)('../../mcp-server/motores/roles.js');
// FEAT-245 — La regla de los avisos que se repiten y el `cuando` de los avisos a mano. Puro: no toca disco.
const cuandoLib = createRequire(import.meta.url)('../../mcp-server/almas/cuando.js');
// FEAT-249 — El almacén de los encargos (perezoso: los tests pueden inyectarlo en `almas.encargos`).
const encargosReal = () => createRequire(import.meta.url)('../../mcp-server/almas/encargos.js');
// FEAT-252 — git de los cambios y los encargos armados (perezosos: los tests los inyectan).
const gitCambiosReal = () => createRequire(import.meta.url)('../../mcp-server/lib/git-seguro.js');
const preparadosReal = () => createRequire(import.meta.url)('../../mcp-server/almas/preparados.js');
const configEncReal = () => createRequire(import.meta.url)('../../mcp-server/lib/encargos-config.js');
const ESTADOS_VEZ = Object.freeze(['hecho', 'fallido', 'cancelado', 'tarde']);

/** FEAT-237 D7 — El tope del almacén de cuarentena de un alma (`almas/cuarentena.js`). */
const TOPE_CUARENTENA_ALMA = 100;
/** Cuánto texto de cada operación en cuarentena llega a la terminal. */
export const TOPE_TEXTO_CUARENTENA = 1200;
// FEAT-081 — Resultados de una búsqueda (FEAT-171: en el archivo) y largo de la consulta.
export const TOPE_PROFUNDA = 10;
export const TOPE_CONSULTA_PROFUNDA = 500;

export const TOPE_TEXTO = 4096;
// La terminal no lanza trabajo en el carril principal, así que tampoco lo cancela:
// un /run de Telegram no se corta desde acá.
export const CARRILES_WEB = Object.freeze(['alma']);

const error = (codigo, mensaje) => ({ codigo, ok: false, error: mensaje });
// FEAT-203 S0 / FEAT-205 — Las reglas generales que la API v2 lista y edita en Roles, además de las intenciones.
const GENERALES_V2 = Object.freeze(['alma', 'consolidar']);
// FEAT-086 — Cuánto se sigue marcando un cambio de resolución de un alias.
export const CAMBIO_RECIENTE_MS = 7 * 24 * 60 * 60 * 1000;
const ID_TAREA = /^t_[a-z0-9]{1,40}$/;
// FEAT-211 — El `motivo` de un error de voz (el de `sinVoz`, `texto_cambio`) llega al cliente.
const conMotivo = (r, e) => (typeof r.motivo === 'string' && r.motivo ? { ...e, motivo: r.motivo.slice(0, 40) } : e);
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

function textoValido(valor) {
  if (typeof valor !== 'string') return null;
  const t = valor.trim();
  return t && t.length <= TOPE_TEXTO ? t : null;
}

/**
 * @param {object} deps
 * @param {object} deps.bot              funciones exportadas por bot.js
 * @param {object} deps.almas            { recuerdos, rutas, hilos, diario } de mcp-server/almas;
 *                                       FEAT-081: `profunda` (almas/profunda.js), opcional;
 *                                       FEAT-171: `archivo` (almas/archivo.js), el que busca
 * @param {Function} deps.logs           (n) => { aviso } | { encabezado, contenido }
 * @param {Function} deps.sesiones       () => objeto serializable
 * @param {Function} [deps.logDaemon]    FEAT-201 F3: (n) => { aviso } | { contenido }, sin el tope de 100 de `logs`
 * @param {Function} [deps.chatsTelegram] FEAT-201 F3: () => { chats: [{ bot, conversationId, actualizado }] }, sin los web
 * @param {object} [deps.motores]        FEAT-075: { config(), elegir(config, rol) → { motor, modelo, esfuerzo, cuenta },
 *                                       catalogo(), guardarRol(rol, entrada|null), sondasClaude(clave) }
 *                                       (FEAT-085: `cuenta` y `clave` = `claude` o `claude@<cuenta>`)
 *                                       FEAT-086: resoluciones() → { [rol]: { alias, cuenta, modelo, visto_en, anterior, cambio_en } }
 */
export function crearNucleoWeb({
  chatId = CHAT_WEB_TERMINAL, bot, almas, logs, sesiones,
  // FEAT-201 F3 — Las lecturas del diálogo del daemon en la terminal.
  logDaemon = null, chatsTelegram = null,
  // FEAT-053
  tareas,
  motores = null,
  ahora = Date.now,
  // FEAT-134 — { leer(), guardar(pedido, { rolesPermitidos }), perfiles(), pisadoPorProyecto() }
  // (bot.js, sobre mcp-server/lib/ajustes.js).
  ajustes = null,
  // FEAT-169 F4 — crearSesionesClaudeWeb (sesiones-claude-web.js).
  claude = null,
  // FEAT-166 — { hayKey() → boolean | { key, origen, lectura } (síncrona, sin el valor) } (bot.js).
  deepseek = null,
  // FEAT-173 — { hayKey() → boolean | { key, origen, lectura } (síncrona, sin el valor) } (bot.js).
  opencodeGo = null,
  // FEAT-252 (R2 F11) — `{ nota(clave, id, texto) }`: llega a la cola que corre el cambio (bot.js). `gitCambios`,
  // `preparados`: para los tests.
  encargosVivos = null, gitCambios = null, preparados = null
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
      rolesEditables: [...new Set(['alma', 'consolidar', ...sujetosDeMotor().map((x) => x.rol)])],
      almas: (() => { try { return bot.almasDisponibles().map((a) => ({ clave: a.clave, voz: a.voz || null })); } catch { return []; } })(),
      pisadoPorProyecto: pisado,
      entorno,
      // FEAT-166 — Solo si hay key, sin el valor.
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

  // FEAT-075 — Los roles que la terminal edita: uno por alma, y (FEAT-079) la
  // consolidación de la charla de voz de cada una.
  const sujetosDeMotor = () => [
    ...bot.almasDisponibles().map((a) => ({ rol: `alma:${a.clave}`, general: 'alma', tipo: 'alma', id: a.clave })),
    ...bot.almasDisponibles().map((a) => ({ rol: `consolidar:${a.clave}`, general: 'consolidar', tipo: 'consolidacion', id: a.clave }))
  ];

  // Leer las sondas de claude corre `where.exe` (y la primera vez `claude
  // --version`) de forma síncrona: solo se consultan si algún sujeto usa claude.
  // FEAT-085 — `clave`: `claude` o `claude@<cuenta>`; cada cuenta tiene sus sondas.
  const estadoSondasClaude = async (clave = 'claude') => {
    try {
      const s = motores.sondasClaude(clave);
      if (s.corriendo()) return { estado: 'corriendo', motivo: null };
      const huella = s.huellaActual();
      const v = await s.leerSondas('sin-tools', { huella });
      return v.ok ? { estado: 'vigentes', motivo: null } : { estado: 'no-vigentes', motivo: v.motivo };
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

  // `alma:<clave>`, validado con las mismas reglas que el resto del bridge.
  // Devuelve la clave normalizada o `null`.
  const sujetoValido = (crudo) => {
    const m = /^alma:(.+)$/.exec(String(crudo ?? ''));
    if (!m) return null;
    try { almas.rutas.validarClave(m[1]); } catch { return null; }
    return `alma:${m[1]}`;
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

  // `activa()` solo lee env y la config local; igual, un fallo es "apagada".
  // FEAT-171 — El buscador del panel busca en el archivo local: está si el
  // módulo está inyectado, sin servicio de por medio.
  const profundaActiva = () => Boolean(almas.archivo);
  // FEAT-237 D2 — Sin tope global, el archivo crece: la vista lleva las últimas `VISTA_ARCHIVO` y el total aparte
  // (`archivoTotal`). `archivo` sigue siendo una lista.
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

  // FEAT-237 D7 — La cuarentena de un alma: lo que quiso guardar en un hilo contaminado. El texto viene de un hilo con
  // contenido de afuera: pasa por el redactor y el cliente lo pinta como texto. `antes`/`ahora` son el texto del id al
  // retenerse y el de hoy; `cambio`, si ya no coinciden (al aprobar, esa operación se rechaza).
  const ID_CUARENTENA_ALMA = /^qa_[a-z0-9]{6,40}$/;
  // FEAT-244 — La vista de pendientes y avisos, con los campos de siempre y el texto redactado.
  const textoPendiente = (t) => (typeof t === 'string' ? redactarTexto(t).slice(0, 400) : null);
  // FEAT-251 D7 (R1 F3) — La tarea con su propio tope (600), no con el corte de 400 del texto.
  const tareaPendiente = (t) => (typeof t === 'string' && t ? redactarTexto(t).slice(0, 600) : null);
  /** FEAT-251 D4 — La casilla del alma, de la config vigente; sin motores, prendida (el de fábrica). */
  const avisosConTarea = () => { try { const c = motores ? motores.config() : null; return !(c && c.almasAvisosTarea === false); } catch { return true; } };
  const vistaPendientes = (clave) => {
    const a = alma(clave);
    if (!a) return error(404, 'No existe esa alma.');
    if (!almas || !almas.pendientes) return error(503, 'Sin pendientes.');
    let d;
    try { d = almas.pendientes.listar(a.clave); } catch (err) { return error(503, `No se pudieron leer los pendientes: ${String(err?.message || err).slice(0, 160)}`); }
    const conTarea = avisosConTarea();
    return {
      ok: true,
      // R2 impl F4 — Un ítem editado a mano sin id canónico o sin texto no viaja: rompería el esquema del agregado.
      pendientes: d.pendientes.filter((p) => /^p\d{1,6}$/.test(p.id) && typeof p.texto === 'string').slice(-200).map((p) => ({
        id: p.id, texto: textoPendiente(p.texto), creado: typeof p.creado === 'string' ? p.creado : null, por: p.por === 'usuario' ? 'usuario' : 'alma',
        nivel: p.nivel === 'interna' ? 'interna' : 'externa', fuente: Array.isArray(p.fuente) ? p.fuente.slice(0, 8).map(String) : [],
        cerrado: p.cerrado ? { en: String(p.cerrado.en || ''), por: p.cerrado.por === 'usuario' ? 'usuario' : 'alma', nota: textoPendiente(p.cerrado.nota) } : null
      })),
      avisos: d.avisos.filter((x) => /^a\d{1,6}$/.test(x.id) && typeof x.texto === 'string').slice(-200).map((x) => ({
        id: x.id, texto: textoPendiente(x.texto), cuando: String(x.cuando || ''), creado: typeof x.creado === 'string' ? x.creado : null,
        nivel: x.nivel === 'interna' ? 'interna' : 'externa', fuente: Array.isArray(x.fuente) ? x.fuente.slice(0, 8).map((s) => String(s).slice(0, 64)) : [],
        estado: almas.pendientes.ESTADOS.includes(x.estado) ? x.estado : 'fallido', detalle: textoPendiente(x.detalle), terminado: typeof x.terminado === 'string' ? x.terminado : null,
        // FEAT-245 (R2 F3) — Normalizados como lo demás: un archivo editado a mano no rompe el esquema.
        por: x.por === 'usuario' ? 'usuario' : 'alma', modo: x.modo === 'texto' ? 'texto' : 'alma',
        repite: cuandoLib.normalizarRepite(x.repite), veces: Number.isInteger(x.veces) && x.veces >= 0 ? x.veces : 0,
        // FEAT-251 D7 (R2 F6, F7) — Solo si tiene tarea: la tarea (hasta 600) y si corre con la casilla vigente.
        ...(tareaPendiente(x.tarea) ? { tarea: tareaPendiente(x.tarea), tareaVigente: typeof almas.pendientes.tareaVigente === 'function' ? almas.pendientes.tareaVigente(x, { conTarea }) : Boolean(x.por === 'usuario' || conTarea) } : {}),
        ultima: x.ultima && typeof x.ultima === 'object' && typeof x.ultima.en === 'string' ? {
          en: x.ultima.en.slice(0, 40), cuando: String(x.ultima.cuando || '').slice(0, 40),
          estado: ESTADOS_VEZ.includes(x.ultima.estado) ? x.ultima.estado : 'fallido', detalle: textoPendiente(x.ultima.detalle)
        } : null
      }))
    };
  };
  /** Corre un cambio del almacén y devuelve la vista; el `codigo` del almacén pasa tal cual (404, 409, 400, 503). */
  const conPendientes = (clave, fn) => {
    const a = alma(clave);
    if (!a) return error(404, 'No existe esa alma.');
    if (!almas || !almas.pendientes) return error(503, 'Sin pendientes.');
    let r;
    try { r = fn(almas.pendientes, a.clave); } catch (err) { r = { ok: false, codigo: 500, motivo: err.message }; }
    if (!r || !r.ok) return error([400, 404, 409, 503].includes(r?.codigo) ? r.codigo : 500, String(r?.motivo || 'sin detalle').slice(0, 200));
    return vistaPendientes(a.clave);
  };
  /**
   * FEAT-249 (D10, C8) — Los encargos de un alma: sin la ruta de la carpeta (solo su nombre), con su procedencia y el
   * resultado (ya limpio de secretos al guardarse; acá se redacta otra vez, como todo lo que sale).
   */
  const libEncargos = () => (almas && almas.encargos) || encargosReal();
  const vistaEncargos = (clave) => {
    const a = alma(clave);
    if (!a) return error(404, 'No existe esa alma.');
    let d;
    try { d = libEncargos().listar(a.clave); } catch (err) { return error(503, `No se pudieron leer los encargos: ${String(err?.message || err).slice(0, 160)}`); }
    if (!d.ok) return error(503, String(d.motivo || 'No se pudieron leer los encargos.').slice(0, 200));
    const E = libEncargos();
    const iso = (t) => (typeof t === 'string' ? t.slice(0, 40) : null);
    return {
      ok: true,
      encargos: d.lista.filter((x) => E.RE_ENCARGO.test(x.id) && typeof x.tarea === 'string').slice(-200).map((x) => ({
        id: x.id, tarea: textoPendiente(x.tarea), carpeta: typeof x.carpeta === 'string' ? x.carpeta.slice(0, 40) : '',
        estado: E.ESTADOS.includes(x.estado) ? x.estado : 'fallido', por: x.por === 'usuario' ? 'usuario' : 'alma',
        // FEAT-250 D1 — `local` sale tal cual; lo desconocido, `externa`.
        nivel: x.nivel === 'interna' || x.nivel === 'local' ? x.nivel : 'externa', fuente: Array.isArray(x.fuente) ? x.fuente.slice(0, 8).map((s) => String(s).slice(0, 64)) : [],
        creado: iso(x.creado), inicio: iso(x.inicio), fin: iso(x.fin),
        motor: typeof x.motor === 'string' ? x.motor.slice(0, 40) : null, modelo: typeof x.modelo === 'string' ? x.modelo.slice(0, 80) : null,
        uso: x.uso && typeof x.uso === 'object' ? { pedidos: Number.isInteger(x.uso.pedidos) ? x.uso.pedidos : 0, tokens: Number.isFinite(x.uso.tokens) ? x.uso.tokens : 0 } : null,
        resultado: typeof x.resultado === 'string' ? redactarTexto(x.resultado).slice(0, E.MAX_RESULTADO) : null,
        error: textoPendiente(x.error), entrega: typeof x.entrega === 'string' ? x.entrega.slice(0, 20) : null,
        ...(x.tipo === 'cambio' ? vistaCambio(x) : {})
      }))
    };
  };
  /** FEAT-252 D10 — Lo propio de un encargo de cambio. Todo texto sale redactado; la ruta de la carpeta, nunca. */
  const txt = (t, n) => (typeof t === 'string' ? redactarTexto(t).slice(0, n) : null);
  const ESTADOS_TAREA = ['pendiente', 'corriendo', 'ok', 'falla', 'omitida', 'cancelada'];
  const ESTADOS_RAMA = ['pendiente', 'aplicada', 'descartada', 'aplicada-sin-rama', 'sin-cambios'];
  const statDe = (st) => (Array.isArray(st) ? st.slice(0, 200).map((f) => ({ path: txt(f.path, 300) || '', mas: Number.isInteger(f.mas) ? f.mas : null, menos: Number.isInteger(f.menos) ? f.menos : null })) : []);
  const vistaCambio = (x) => {
    const plan = x.plan && typeof x.plan === 'object' ? x.plan : {};
    const r = x.rama && typeof x.rama === 'object' ? x.rama : null;
    const v = x.revision && typeof x.revision === 'object' ? x.revision : null;
    return {
      tipo: 'cambio', titulo: txt(x.titulo, 80) || '',
      plan: {
        contexto: txt(plan.contexto, 2000) || '',
        tareas: (Array.isArray(plan.tareas) ? plan.tareas : []).slice(0, 12).map((t) => ({
          titulo: txt(t.titulo, 80) || '', detalle: txt(t.detalle, 2000) || '', ...(t.listo ? { listo: txt(t.listo, 300) } : {}), ...(t.archivos ? { archivos: txt(t.archivos, 300) } : {})
        })),
        ...(plan.preparado ? { preparado: txt(plan.preparado, 40) } : {}), ...(plan.nota ? { nota: txt(plan.nota, 600) } : {}),
        ...(plan.base ? { base: txt(plan.base, 100) } : {}), ...(typeof plan.revision === 'boolean' ? { revision: plan.revision } : {})
      },
      base: x.base && typeof x.base === 'object' ? { ref: txt(x.base.ref, 100), sha: txt(x.base.sha, 64), rama: txt(x.base.rama, 200) } : null,
      rama: r ? {
        nombre: txt(r.nombre, 200) || '', estado: ESTADOS_RAMA.includes(r.estado) ? r.estado : 'pendiente', commit: txt(r.commit, 64), stat: statDe(r.stat),
        ...(r.aplicado && typeof r.aplicado === 'object' ? { aplicado: { cuando: txt(r.aplicado.cuando, 40), commit: txt(r.aplicado.commit, 64) } } : {})
      } : null,
      tareas: (Array.isArray(x.tareas) ? x.tareas : []).slice(0, 12).map((t) => ({
        titulo: txt(t.titulo, 80) || '', estado: ESTADOS_TAREA.includes(t.estado) ? t.estado : 'pendiente',
        inicio: txt(t.inicio, 40), fin: txt(t.fin, 40), pasos: Number.isInteger(t.pasos) ? t.pasos : null, commit: txt(t.commit, 64),
        motivo: txt(t.motivo, 400), resumen: txt(t.resumen, 1500), tocados: statDe(t.tocados)
      })),
      revision: v ? { estado: v.estado === 'ok' ? 'ok' : v.estado === 'corriendo' ? 'corriendo' : 'falla', modelo: txt(v.modelo, 80), veredicto: ['ok', 'dudas', 'problemas'].includes(v.veredicto) ? v.veredicto : null, notas: txt(v.notas, 2000), motivo: txt(v.motivo, 300) } : null
    };
  };
  /** FEAT-252 — La config vigente, para las carpetas de los cambios. */
  const configCambios = () => { try { return motores ? motores.config() : null; } catch { return null; } };
  const libGit = () => gitCambios || gitCambiosReal();
  const libPreparados = () => preparados || preparadosReal();
  /** Un cambio de un alma, con su carpeta habilitada (o null). `{ ok, a, item, carpeta }` o el error de la API. */
  const cambioDe = (clave, id) => {
    const a = alma(clave);
    if (!a) return error(404, 'No existe esa alma.');
    let lista;
    try { lista = libEncargos().leer(a.clave).lista; } catch (err) { return error(503, `No se pudieron leer los encargos: ${String(err?.message || err).slice(0, 160)}`); }
    const item = lista.find((x) => x.id === id);
    if (!item) return error(404, `No hay un encargo ${id}.`);
    if (item.tipo !== 'cambio') return error(409, `${id} no es un encargo de cambio.`);
    const cfg = configCambios();
    const carpeta = configEncReal().carpetaDe(cfg && cfg.almasEncargosCarpetas, item.carpeta);
    return { ok: true, a, item, carpeta };
  };
  const conEncargos = (clave, fn) => {
    const a = alma(clave);
    if (!a) return error(404, 'No existe esa alma.');
    let r;
    try { r = fn(libEncargos(), a.clave); } catch (err) { r = { ok: false, codigo: 500, motivo: err.message }; }
    if (!r || !r.ok) return error([400, 404, 409, 503].includes(r?.codigo) ? r.codigo : 500, String(r?.motivo || 'sin detalle').slice(0, 200));
    return vistaEncargos(a.clave);
  };
  const textoCuarentena = (t) => {
    if (typeof t !== 'string') return null;
    const r = redactarTexto(t);
    return r.length > TOPE_TEXTO_CUARENTENA ? `${r.slice(0, TOPE_TEXTO_CUARENTENA)}…` : r;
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

    cancelar(carril) {
      if (carril !== undefined && carril !== null && !CARRILES_WEB.includes(carril)) {
        return error(400, `Carril desconocido. Válidos: ${CARRILES_WEB.join(', ')}.`);
      }
      const r = bot.cancelarCarriles(carril ? [carril] : [...CARRILES_WEB], chatId);
      // FEAT-210 §4 — «Frenar» corta también las imágenes (son de las almas).
      const imagenes = typeof bot.cancelarImagenes === 'function' ? bot.cancelarImagenes() : 0;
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

    sujetos() {
      const estados = estadosDeSujetos();
      return {
        ok: true,
        almas: bot.almasDisponibles().map((a) => ({ ...a, ...(estados.get(`alma:${a.clave}`) || {}) }))
      };
    },

    /** Los turnos de un sujeto, del registro. */
    tareas(sujeto) {
      const clave = sujetoValido(sujeto);
      if (!clave) return error(400, 'Sujeto inválido: se espera alma:<clave>.');
      // El historial de la conversación es lo que corrió.
      return { ok: true, sujeto: clave, tareas: tareas.listar({ sujeto: clave }) };
    },

    // ---------------------------------------------------------------- FEAT-055

    async escucharTarea(id) {
      if (!ID_TAREA.test(String(id))) return error(400, 'Id de tarea inválido.');
      const r = await bot.escucharTarea(id);
      // BE-064 — `sinVoz`: acá no se pudo resolver una voz.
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

    // FEAT-056 — Sin clave, la voz por defecto.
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
      return { ok: true, perfil: r.perfil, proveedor: r.proveedor, precargado: r.precargado, liberaMin: r.liberaMin ?? null };
    },

    // ---------------------------------------------------------------- FEAT-075

    // FEAT-202 S6 (D9) — Para la API v2: la vista más el estado de cada motor (`estadoDeMotores`, con sus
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
      // aunque no esté en el archivo. Las reglas de cada sujeto (`alma:<id>`, `consolidar:<id>`) no
      // van acá: ya están en `sujetos`.
      const intenciones = motores.rolesIntencion || [];
      // FEAT-205 — Y la regla general de las almas (`alma`), con su fila en Roles.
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
        try { return typeof motores.admiten === 'function' ? motores.admiten(rol, cuentas, config) : null; } catch { return null; }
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
    async guardarMotor(cuerpo) {
      if (!motores) return error(503, 'Sin configuración de motores.');
      const rol = typeof cuerpo?.rol === 'string' ? cuerpo.rol : '';
      // FEAT-202 S0, FEAT-205 — Los de cada alma, las reglas generales (`alma`, `consolidar`) y los roles por intención.
      const editable = GENERALES_V2.includes(rol) || (motores.rolesIntencion ? motores.rolesIntencion.includes(rol) : false);
      if (esRolRetirado(rol)) return { ...error(400, `${textoRolRetirado(rol)}.`), campo: 'rol' };
      if (!editable && !sujetosDeMotor().some((s) => s.rol === rol)) return error(404, 'No es un rol editable desde acá (alma, su consolidación o rol por intención).');
      // FEAT-205 — `respaldo`: ausente no se toca; `"heredar"`, un destino o `null`. Sin `motor` ni `quitar`,
      // solo se guarda el respaldo; con los dos, una sola escritura.
      const conRespaldo = cuerpo && Object.prototype.hasOwnProperty.call(cuerpo, 'respaldo');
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
      for (const a of (Array.isArray(r.avisos) ? r.avisos : [])) process.stderr.write(`[motores] motores.roles: ${a}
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
      // FEAT-247 (D4, R1 F9) — Un rol en Go dispara las sondas de su modelo, con la regla del cupo (D10): solo lo barato, y
      // una sonda que falló no se repite sola. Lo caro se sondea desde la ficha.
      if (entrada && entrada.motor === 'opencode-go' && typeof entrada.modelo === 'string' && typeof motores.sondasGo === 'function') {
        try { Promise.resolve(motores.sondasGo(entrada.modelo).dispararSiHaceFalta()).catch(() => {}); } catch { /* sin sondas, el turno lo dice */ }
      }
      return vistaMotores();
    },

    // FEAT-247 (D9) — «Actualizar el catálogo» de la ficha de Go: relee `/models` (con 30 s de pausa mínima).
    async refrescarGo() {
      if (!motores || typeof motores.refrescarGo !== 'function') return error(503, 'Sin el catálogo de OpenCode Go en este proceso.');
      let r;
      try { r = await motores.refrescarGo(); } catch (err) { return error(500, `No se pudo leer el catálogo: ${String(err?.message || err).slice(0, 200)}`); }
      if (r && r.sinKey) return { ...error(400, 'Falta la key de OpenCode Go.'), motivoCodigo: 'sin-key' };
      return { ok: Boolean(r && r.ok), enPausa: Boolean(r && r.enPausa), reintentarEnMs: r && Number.isFinite(r.reintentarEnMs) ? Math.max(0, Math.round(r.reintentarEnMs)) : null, error: r && !r.ok ? String(r.motivo || 'no se pudo leer').slice(0, 200) : null };
    },

    // FEAT-247 (D9, D10) — «Sondear ▸» de la ficha de Go: una sonda de un modelo, a pedido (la confirmación de lo caro la
    // pide la interfaz). 404 si el modelo no está, 400 si ese perfil no se sondea en él, 409 si ya corre.
    async sondearGo(cuerpo) {
      if (!motores || typeof motores.sondearGo !== 'function') return error(503, 'Sin sondas de OpenCode Go en este proceso.');
      const modelo = typeof cuerpo?.modelo === 'string' ? cuerpo.modelo : '';
      const perfil = typeof cuerpo?.perfil === 'string' ? cuerpo.perfil : '';
      let r;
      try { r = await motores.sondearGo(modelo, perfil); } catch (err) { return error(500, `La sonda no pudo correr: ${String(err?.message || err).slice(0, 200)}`); }
      if (r && Number.isInteger(r.codigo)) return r.campo ? { ...error(r.codigo, r.motivo), campo: r.campo } : error(r.codigo, r.motivo);
      return { ok: Boolean(r && r.resultado === 'pasa'), resultado: { perfil, resultado: r ? r.resultado : 'falla', motivo: r && r.motivo ? String(r.motivo).slice(0, 300) : null } };
    },

    // ---------------------------------------------------------------- FEAT-134
    // Ajustes.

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
      // BE-198 (P3) — Se guardó de verdad: el daemon lo avisa (`ajustes.cambio`, tema `salud`) para que los otros clientes
      // relean. Solo las secciones (las que `guardar` aceptó), sin valores; quien escucha nunca corta el guardado.
      if (!r.sinCambios && typeof bot.alGuardarAjustes === 'function') {
        const secciones = Object.keys(cuerpo || {}).filter((k) => /^[a-z_]{1,32}$/.test(k)).slice(0, 16);
        try { bot.alGuardarAjustes(secciones); } catch { /* el próximo GET /ajustes lo trae igual */ }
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
    // /claude desde la terminal. Rutas locales, como Ajustes: lanzan procesos en
    // esta PC, así que no tienen nivel.

    async claude() { return deClaude((c) => c.vista()); },
    async lanzarClaude(cuerpo) { return deClaude((c) => c.lanzar(cuerpo)); },
    async detenerClaude(cuerpo) { return deClaude((c) => c.detener(cuerpo)); },
    async limpiarClaude(cuerpo) { return deClaude((c) => c.limpiar(cuerpo)); },
    async logClaude(key, n) { return deClaude((c) => c.log(key, n)); },
    // FEAT-201 F2 — Para v2: el diálogo «Nueva sesión» sin leer logs, y Claude en la terminal (no lanza nada).
    async proyectosClaude() { return deClaude((c) => c.proyectos()); },
    async claudeLocal(cuerpo) { return deClaude((c) => c.local(cuerpo)); },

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

    // ---------------------------------------------------------------- FEAT-237 D7

    cuarentenaAlma(clave) {
      return vistaCuarentenaAlma(clave);
    },

    async promoverCuarentena(clave, id) {
      const a = alma(clave);
      if (!a) return error(404, 'No existe esa alma.');
      if (!ID_CUARENTENA_ALMA.test(String(id || ''))) return error(400, 'Id de cuarentena inválido.');
      if (!almas.cuarentena) return error(503, 'Sin cuarentena.');
      let r;
      try { r = almas.cuarentena.promover(a.clave, String(id), { superficie: 'panel' }); } catch (err) { r = { ok: false, motivo: err.message }; }
      if (!r || !r.ok) return error(409, `No se aprobó: ${String(r?.motivo || 'sin detalle').slice(0, 160)}`);
      const v = vistaCuarentenaAlma(a.clave);
      return v.ok ? { ...v, aplicadas: r.aplicadas.length, rechazadas: r.rechazadas.map((x) => ({ op: x.op?.tipo || null, id: x.op?.id || null, motivo: String(x.motivo || '').slice(0, 160) })), nota: r.nota } : v;
    },

    descartarCuarentena(clave, id) {
      const a = alma(clave);
      if (!a) return error(404, 'No existe esa alma.');
      if (!ID_CUARENTENA_ALMA.test(String(id || ''))) return error(400, 'Id de cuarentena inválido.');
      if (!almas.cuarentena) return error(503, 'Sin cuarentena.');
      let r;
      try { r = almas.cuarentena.descartar(a.clave, String(id), { superficie: 'panel' }); } catch (err) { r = { ok: false, motivo: err.message }; }
      if (!r || !r.ok) return error(409, `No se descartó: ${String(r?.motivo || 'sin detalle').slice(0, 160)}`);
      return vistaCuarentenaAlma(a.clave);
    },

    // ---------------------------------------------------------------- FEAT-244

    /** Los pendientes y los avisos de un alma. El texto puede venir de un hilo con contenido de afuera: va redactado. */
    pendientesAlma(clave) {
      return vistaPendientes(clave);
    },

    anotarPendiente(clave, texto) {
      return conPendientes(clave, (p, c) => p.anotar(c, { texto, por: 'usuario' }));
    },

    editarPendiente(clave, id, texto) {
      return conPendientes(clave, (p, c) => p.editar(c, id, texto));
    },

    /** `cerrar`, `reabrir` o `revisar` (marcar como revisado uno con contenido de afuera). */
    accionPendiente(clave, id, accion) {
      const hacer = { cerrar: (p, c) => p.cerrar(c, id, { por: 'usuario' }), reabrir: (p, c) => p.reabrir(c, id), revisar: (p, c) => p.revisar(c, id) }[accion];
      if (!hacer) return error(400, 'Acción desconocida.');
      return conPendientes(clave, hacer);
    },

    borrarPendiente(clave, id) {
      return conPendientes(clave, (p, c) => p.borrar(c, id));
    },

    /**
     * FEAT-245 D4 — Un aviso que crea el usuario: `{ texto, cuando: "AAAA-MM-DD HH:MM", repite?: { cada, dias?, dia? } | null,
     * modo?: "alma" | "texto", tarea?: string }`. Nace `interna` y `activo`. La hora de la regla sale de `cuando`.
     * FEAT-251 (R2 F3) — La tarea del usuario se acepta aunque la casilla del alma esté apagada: la escribió él.
     */
    crearAviso(clave, cuerpo = {}) {
      const c = cuandoLib.interpretar(cuerpo.cuando);
      if (!c.ok) return error(400, `cuando: ${c.motivo}`);
      const r = cuandoLib.repeticionDeApi(cuerpo.repite, c.fecha);
      if (!r.ok) return error(400, r.motivo);
      const modo = cuerpo.modo === undefined ? 'alma' : cuerpo.modo;
      return conPendientes(clave, (p, k) => p.agendar(k, { cuando: c.fecha, texto: cuerpo.texto, repite: r.repite, por: 'usuario', modo, ...(cuerpo.tarea !== undefined ? { tarea: cuerpo.tarea } : {}) }));
    },

    /** FEAT-245 D4 — Editar texto, `cuando`, `repite`, `modo` o (FEAT-251) `tarea` (`null` la quita) de uno `activo` o `espera-ok`; no lo aprueba. */
    editarAviso(clave, id, cuerpo = {}) {
      const campos = ['texto', 'cuando', 'repite', 'modo', 'tarea'].filter((k) => cuerpo[k] !== undefined);
      if (!campos.length) return error(400, 'No hay nada que cambiar: texto, cuando, repite, modo o tarea.');
      let fecha;
      if (cuerpo.cuando !== undefined) {
        const c = cuandoLib.interpretar(cuerpo.cuando);
        if (!c.ok) return error(400, `cuando: ${c.motivo}`);
        fecha = c.fecha;
      }
      return conPendientes(clave, (p, k) => p.editarAviso(k, id, { texto: cuerpo.texto, cuando: fecha, repite: cuerpo.repite, modo: cuerpo.modo, tarea: cuerpo.tarea }));
    },

    /** FEAT-249 (D10) — Los encargos de un alma. */
    encargosAlma(clave) {
      return vistaEncargos(clave);
    },

    /** FEAT-249 (D10) — `aprobar` o `descartar` uno que espera el OK, o `cancelar` uno abierto. */
    accionEncargo(clave, id, accion) {
      const hacer = { aprobar: (e, c) => e.aprobar(c, id), descartar: (e, c) => e.descartar(c, id), cancelar: (e, c) => e.cancelar(c, id, { por: 'usuario' }) }[accion];
      if (!hacer) return error(400, 'Acción desconocida.');
      return conEncargos(clave, hacer);
    },

    /** FEAT-252 D5 — Una nota del usuario para el cambio que corre. */
    notaEncargo(clave, id, texto) {
      const a = alma(clave);
      if (!a) return error(404, 'No existe esa alma.');
      if (!encargosVivos || typeof encargosVivos.nota !== 'function') return error(503, 'La cola de encargos no está disponible.');
      const r = encargosVivos.nota(a.clave, id, typeof texto === 'string' ? texto : '');
      if (!r || !r.ok) return error([400, 409].includes(r?.codigo) ? r.codigo : 500, String(r?.motivo || 'sin detalle').slice(0, 200));
      return { ok: true, enCola: r.enCola };
    },

    /** FEAT-252 D5 — Los pasos guardados de un cambio (ya redactados al escribirse; se redacta otra vez al salir). */
    pasosEncargo(clave, id) {
      const c = cambioDe(clave, id);
      if (!c.ok) return c;
      let pasos = [];
      try { pasos = libEncargos().leerPasos(c.a.clave, id); } catch {}
      return {
        ok: true,
        pasos: pasos.map((e) => ({
          t: txt(e.t, 40), tarea: typeof e.tarea === 'string' && /^(\d{1,2}|revision)$/.test(e.tarea) ? e.tarea : null, paso: Number.isInteger(e.paso) ? e.paso : null,
          tipo: txt(e.tipo, 30) || 'tool', ...(e.tool ? { tool: txt(e.tool, 40) } : {}), ...(e.objetivo ? { objetivo: txt(e.objetivo, 200) } : {}),
          ...(typeof e.ok === 'boolean' ? { ok: e.ok } : {}), ...(e.motivo ? { motivo: txt(e.motivo, 40) } : {}),
          ...(Number.isInteger(e.mas) ? { mas: e.mas } : {}), ...(Number.isInteger(e.menos) ? { menos: e.menos } : {}), ...(e.texto ? { texto: txt(e.texto, 300) } : {}),
          // BE-197 (H2, plan R1 F1) — Lo que iba gastando el encargo: sin esto, al reabrir el Taller el pie no lo mostraba.
          ...(Number.isInteger(e.tokens) && e.tokens >= 0 ? { tokens: e.tokens } : {}), ...(Number.isInteger(e.pedidos) && e.pedidos >= 0 ? { pedidos: e.pedidos } : {})
        }))
      };
    },

    /** FEAT-252 D7 — El diff de la rama (o de la tarea N), redactado (R2 F13): es para mirar; el que se aplica es el de git. */
    async diffEncargo(clave, id, tarea = null) {
      const c = cambioDe(clave, id);
      if (!c.ok) return c;
      if (!c.carpeta) return error(409, `La carpeta «${c.item.carpeta}» ya no está habilitada.`);
      const r = c.item.rama;
      let desde;
      let hasta;
      if (tarea !== null) {
        // BE-199 (H3): el diff de una tarea solo pide su commit; el de la rama se pone al terminar, y mientras corre el
        // de una tarea hecha ya está en el repo (el worktree comparte los objetos).
        const t = (c.item.tareas || [])[tarea - 1];
        if (!t || !t.commit) return error(404, `La tarea ${tarea} de ${id} no dejó un commit.`);
        hasta = t.commit;
        desde = `${t.commit}^`;
      } else {
        if (!r || !r.commit || !c.item.base || !c.item.base.sha) return error(409, `${id} no dejó cambios.`);
        desde = c.item.base.sha;
        hasta = r.commit;
      }
      const g = libGit();
      const [d, st] = await Promise.all([g.diff(c.carpeta.ruta, desde, hasta), g.stat(c.carpeta.ruta, desde, hasta)]);
      if (!d.ok) return error(409, `No se pudo armar el diff: ${String(d.motivo).slice(0, 160)} (¿borraron la rama?)`);
      return { ok: true, diff: redactarTexto(d.diff), recortado: d.recortado, stat: statDe(st) };
    },

    /** FEAT-252 D7 — Aplicar: el merge en el checkout del usuario (git-seguro.aplicar mira todo antes). */
    async aplicarEncargo(clave, id) {
      const c = cambioDe(clave, id);
      if (!c.ok) return c;
      if (!c.carpeta) return error(409, `La carpeta «${c.item.carpeta}» ya no está habilitada.`);
      const r = c.item.rama;
      if (!r || r.estado !== 'pendiente' || !r.commit) return error(409, `${id} no tiene una rama para aplicar (${r ? r.estado : 'sin rama'}).`);
      const res = await libGit().aplicar({
        repo: c.carpeta.ruta, ramaBase: c.item.base && c.item.base.rama, rama: r.nombre, shaFinal: r.commit,
        mensaje: `Encargo ${id} (${c.a.clave}): ${c.item.titulo || c.item.tarea}`
      });
      if (!res.ok) return error(409, String(res.motivo || 'no se pudo aplicar').slice(0, 300));
      const g = libEncargos().anotarCambio(c.a.clave, id, { rama: { ...r, estado: 'aplicada', aplicado: { cuando: new Date(ahora()).toISOString(), commit: res.commit } } });
      if (!g || !g.ok) return error(500, `Se aplicó (${String(res.commit).slice(0, 8)}), pero no se pudo anotar: ${String(g?.motivo || '').slice(0, 120)}`);
      return vistaEncargos(c.a.clave);
    },

    /** FEAT-252 D7 (R1 F5) — Borrar la rama de un cambio terminado (aplicado o no). */
    async borrarRamaEncargo(clave, id) {
      const c = cambioDe(clave, id);
      if (!c.ok) return c;
      if (libEncargos().ABIERTOS.includes(c.item.estado)) return error(409, `${id} todavía no terminó: cancelalo primero.`);
      const r = c.item.rama;
      if (!r || !['pendiente', 'aplicada'].includes(r.estado)) return error(409, `${id} no tiene una rama para borrar (${r ? r.estado : 'sin rama'}).`);
      if (c.carpeta) {
        const res = await libGit().borrarRama(c.carpeta.ruta, r.nombre);
        if (!res.ok) return error(409, String(res.motivo).slice(0, 300));
      }
      const g = libEncargos().anotarCambio(c.a.clave, id, { rama: { ...r, estado: r.estado === 'aplicada' ? 'aplicada-sin-rama' : 'descartada' } });
      if (!g || !g.ok) return error(500, String(g?.motivo || 'no se pudo anotar').slice(0, 200));
      return vistaEncargos(c.a.clave);
    },

    /** FEAT-252 D2, D9 — Los encargos armados de las carpetas que aceptan cambios (los títulos y tareas, redactados). */
    preparadosEncargo() {
      const cfg = configCambios();
      if (!cfg || cfg.almasEncargosCambios !== true) return { ok: true, prendidos: false, preparados: [] };
      let lista = [];
      try { lista = libPreparados().listar(cfg.almasEncargosCarpetas || []); } catch (err) { return error(503, `No se pudieron leer: ${String(err?.message || err).slice(0, 160)}`); }
      return {
        ok: true, prendidos: true,
        preparados: lista.map((x) => (x.ok
          ? {
            nombre: x.nombre, carpeta: txt(x.carpeta, 40), ok: true, confianza: x.confianza === true, titulo: txt(x.preparado.titulo, 80),
            contexto: txt(x.preparado.contexto, 2000) || '',
            tareas: x.preparado.tareas.map((t) => ({ titulo: txt(t.titulo, 80), detalle: txt(t.detalle, 2000), ...(t.listo ? { listo: txt(t.listo, 300) } : {}), ...(t.archivos ? { archivos: txt(t.archivos, 300) } : {}) })),
            ...(x.preparado.base ? { base: txt(x.preparado.base, 100) } : {})
          }
          : { nombre: x.nombre, carpeta: txt(x.carpeta, 40), ok: false, motivo: txt(x.motivo, 300) }))
      };
    },

    /** FEAT-252 D3, D9 — «Darle este encargo»: lo crea el usuario para esa alma (en cola, sin OK). */
    darPreparado(clave, cuerpo = {}) {
      const a = alma(clave);
      if (!a) return error(404, 'No existe esa alma.');
      const cfg = configCambios();
      if (!cfg || cfg.almasEncargos === false || cfg.almasEncargosCambios !== true) return error(409, 'Los encargos de cambio están apagados en Ajustes.');
      const carpetas = (cfg.almasEncargosCarpetas || []).filter((c) => c && c.cambios === true);
      const t = libPreparados().tomar(carpetas, typeof cuerpo.preparado === 'string' ? cuerpo.preparado : '', typeof cuerpo.carpeta === 'string' ? cuerpo.carpeta : null);
      if (!t.ok) return error(400, String(t.motivo).slice(0, 300));
      return conEncargos(clave, (e, k) => e.crearCambio(k, {
        plan: { ...t.preparado, preparado: t.preparado.nombre }, carpeta: t.carpeta.nombre, por: 'usuario',
        porDia: Number.isInteger(cfg.almasEncargosPorDia) && cfg.almasEncargosPorDia >= 1 ? cfg.almasEncargosPorDia : 5
      }));
    },

    /** `aprobar` o `descartar` uno que espera el OK, o `cancelar` uno agendado. */
    accionAviso(clave, id, accion) {
      const hacer = { aprobar: (p, c) => p.aprobarAviso(c, id), descartar: (p, c) => p.descartarAviso(c, id), cancelar: (p, c) => p.cancelarAviso(c, id, { por: 'usuario' }) }[accion];
      if (!hacer) return error(400, 'Acción desconocida.');
      return conPendientes(clave, hacer);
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

  };
  return api;
}
