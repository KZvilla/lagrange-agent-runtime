/**
 * FEAT-201 F0 S4 — Las rutas de lectura del contrato v2 y los productores que
 * las acompañan (salud y sesiones de Claude remoto).
 *
 * Las que tienen agregado en el contrato (sujetos, turnos, carriles, sesiones
 * remotas, salud) se devuelven con esa forma. Las demás delegan en el núcleo.
 *
 * El id de un sujeto en v2 es la clave de su alma. BE-192 — Los agentes
 * persistidos se retiraron en 4.0.0: no hay sujetos de ese tipo.
 */
import { turnoDe, carrilesDe, nivelDe, TOPE_LINEA } from './productores.js';
import { RE_CLAVE_SESION_CLAUDE } from '../../claude-launcher.js';
import { motoresV2, cupoV2 } from './motores.js';
import { leerAjustesV2, perfilesVozV2 } from './ajustes.js';

const RE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
// FEAT-244 — `pendientes`: los pendientes y los avisos del alma.
const SECCIONES = Object.freeze(['memoria', 'hilo', 'diario', 'cuarentena', 'pendientes']);
const TOPE_TURNOS = 50;
const INTERVALO_CLAUDE_MS = 5000;
const PAUSA_SALUD_MS = 5 * 60 * 1000;
const INTERVALO_SALUD_MS = 5000;

const error = (codigo, texto) => ({ codigo, ok: false, error: texto });

export function sujetoV2(s) {
  return { tipo: 'alma', id: String(s.clave), nombre: String(s.voz || s.clave), voz: s.voz ? String(s.voz) : null, ultimaActividad: s.ultima || null, pensando: Boolean(s.enCurso) };
}

// FEAT-201 F2 — Una ruta no se recorta (cortada sería otra carpeta): la que pasa del tope sale null.
const TOPE_RUTA = 1024;
const RE_WS = /^[0-9a-f]{8}$/;
const LINEAS_LOG = [30, 100, 300];
const rutaV2 = (r) => (typeof r === 'string' && r && r.length <= TOPE_RUTA ? r : null);
const textos = (l, tope) => (Array.isArray(l) ? l.filter((x) => typeof x === 'string').map((x) => x.slice(0, tope)) : []);

export function sesionRemotaV2(s) {
  return {
    key: String(s.key), nombre: String(s.sessionName || s.key), cuenta: String(s.cuenta || ''), proyecto: String(s.proyecto || ''),
    modo: s.modo || null, desde: s.desde ? String(s.desde) : null, url: s.url || null,
    // F2 — Para poner la sesión bajo su proyecto en la terminal.
    ruta: rutaV2(s.ruta), wsId: RE_WS.test(String(s.wsId)) ? s.wsId : null
  };
}

/** F2 — Lo que necesita el diálogo «Nueva sesión» (`proyectoClaude` y las cuentas), sin las sesiones. */
export function proyectosClaudeV2(r) {
  return {
    ok: true,
    proyectos: (r.proyectos || []).map((p) => ({
      id: String(p.id), nombre: String(p.nombre ?? p.id).slice(0, 200), ruta: rutaV2(p.ruta),
      cuentas: textos(p.cuentas, 64), cuentaSugerida: p.cuentaSugerida ? String(p.cuentaSugerida).slice(0, 64) : null,
      modo: p.modo ? String(p.modo).slice(0, 32) : null
    })),
    cuentas: (r.cuentas || []).map((c) => ({ cuenta: String(c.cuenta).slice(0, 64), etiqueta: c.etiqueta ? String(c.etiqueta).slice(0, 200) : null })),
    cuentaPorDefecto: r.cuentaPorDefecto ? String(r.cuentaPorDefecto).slice(0, 64) : null,
    maxSesiones: Number.isInteger(r.maxSesiones) ? r.maxSesiones : 3
  };
}

/**
 * F2 — La sección `sesiones` de Ajustes, sola, con la forma de `configClaude`. La usan el GET, la respuesta buena
 * del POST y el `estado` de un 409: siempre la misma proyección, sin `configDir` ni las otras secciones.
 */
export function configClaudeV2(estado) {
  const ses = estado?.sesiones || {};
  return {
    ok: true,
    version: String(estado?.versiones?.sesiones ?? ''),
    sesiones: {
      cuenta_por_defecto: typeof ses.cuenta_por_defecto === 'string' ? ses.cuenta_por_defecto : null,
      max_sesiones: Number.isInteger(ses.max_sesiones) ? ses.max_sesiones : null,
      directorios: ses.directorios && typeof ses.directorios === 'object' && !Array.isArray(ses.directorios) ? ses.directorios : {},
      ocultos: textos(ses.ocultos, TOPE_RUTA)
    },
    modos: textos(ses.modos, 32),
    tope: Number.isInteger(ses.tope) ? ses.tope : null,
    avisos: textos(estado?.avisos?.sesiones, 500),
    cuentas: (estado?.cuentas || []).map((c) => ({ cuenta: String(c.cuenta).slice(0, 64) }))
  };
}

/** F2 — El `n` del log de v2: 30, 100 o 300; sin `n` o con otro, 300 (v1 cae a 30 y no cambia). */
export function lineasLogV2(n) {
  const x = Number(n);
  return LINEAS_LOG.includes(x) ? x : 300;
}

/**
 * FEAT-201 F3 — daemon.log con forma. El contenido (que ya pasó por redactSecrets) se redacta **entero** antes de
 * partirlo en líneas y de cortar cada una: un valor resuelto no se escapa por quedar partido entre dos líneas ni en
 * el corte. El nivel sale de la línea redactada, con la misma función que `log.linea`.
 */
export function logDaemonV2(r, redactar = (t) => t) {
  const aviso = r && typeof r.aviso === 'string' && r.aviso ? r.aviso.slice(0, 500) : null;
  if (!r || typeof r.contenido !== 'string') return { ok: true, lineas: [], aviso };
  const lineas = String(redactar(r.contenido)).split(/\r?\n/).filter((l) => l.trim())
    .map((l) => ({ texto: l.slice(0, TOPE_LINEA), nivel: nivelDe(l) }));
  return { ok: true, lineas, aviso };
}

const TOPE_CHATS = 200;
// El instante en ms, o null: se ordena por número (un año extendido, «+010000-…», ordenado como texto quedaría mal).
const msDe = (v) => {
  if (!((typeof v === 'string' && v) || (typeof v === 'number' && Number.isFinite(v)))) return null;
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? null : t;
};

/**
 * FEAT-201 F3 — Los chats de Telegram con forma `chatTelegram`. `conversacion` es un prefijo para reconocerla en el
 * log, no un id: el completo no sale, ni el chatId. Del más reciente al más viejo, los sin fecha al final.
 */
export function chatsTelegramV2(r) {
  const filas = (Array.isArray(r?.chats) ? r.chats : []).map((c) => ({
    ms: msDe(c?.actualizado),
    bot: String(c?.bot ?? '').slice(0, 64),
    conversacion: typeof c?.conversationId === 'string' && c.conversationId ? c.conversationId.slice(0, 8) : null
  }));
  filas.sort((a, b) => (a.ms === b.ms ? 0 : a.ms === null ? 1 : b.ms === null ? -1 : b.ms - a.ms));
  const chats = filas.slice(0, TOPE_CHATS)
    .map(({ ms, bot, conversacion }) => ({ bot, conversacion, actualizado: ms === null ? null : new Date(ms).toISOString() }));
  return { ok: true, chats };
}

/** La salud del proceso, con la última muestra del recolector v2 si está muestreando. */
export function saludV2({ recolector, arranque, version, secretos = null, servicios = null, proceso = process }) {
  const m = proceso.memoryUsage();
  const inst = recolector ? recolector.instantanea() : null;
  const ultima = inst && inst.enabled ? inst.muestras.at(-1) : null;
  const elu = ultima?.eventLoop?.utilizacion;
  return {
    pid: proceso.pid, arranque, version: version || null, arribaSegundos: proceso.uptime(),
    memoria: { rss: m.rss, heapUsed: m.heapUsed },
    eventLoop: Number.isFinite(elu) ? { utilizacion: Math.min(1, Math.max(0, elu)), muestras: inst.muestras.length } : null,
    // S6 — El intermediario de secretos, si está encendido: entradas, contadores y lecturas, nunca el valor.
    ...(secretos ? { secretos: secretos.estado() } : {}),
    // FEAT-263 — Los servicios caídos (bots de Telegram, cuarentena, versiones): solo lo que falla. Un fallo de la lista
    // no tumba la salud.
    ...(typeof servicios === 'function' ? { servicios: listaDeServicios(servicios) } : {})
  };
}

function listaDeServicios(servicios) {
  try { const l = servicios(); return Array.isArray(l) ? l : []; } catch { return []; }
}

export function rutasLecturaV2({ nucleo, estadoDeCarriles, recorte, extras = null, recolector = null, arranque, version = null, secretos = null, servicios = null, redactar = (t) => t, idem = null, inventario = null }) {
  async function resolverSujeto(id) {
    if (!RE_ID.test(String(id))) return null;
    const s = await nucleo.sujetos();
    const alma = (s.almas || []).find((a) => a.clave === id);
    if (alma) return { tipo: 'alma', id, clave: `alma:${id}`, datos: alma };
    return null;
  }

  const seccion = {
    memoria: (id) => nucleo.memoria(id),
    hilo: (id) => nucleo.hiloAlma(id),
    diario: (id) => nucleo.diarioAlma(id),
    // FEAT-237 D7
    cuarentena: (id) => nucleo.cuarentenaAlma(id),
    // FEAT-244
    pendientes: (id) => nucleo.pendientesAlma(id)
  };

  return [
    // FEAT-244 — Los pendientes y los avisos de un alma (lo mismo que la sección `pendientes` del panel).
    { metodo: 'GET', patron: /^\/api\/v2\/sujetos\/([^/]+)\/pendientes\/?$/, fn: async ({ p }) => {
      const s = await resolverSujeto(p[0]);
      if (!s) return error(404, 'No existe ese sujeto.');
      return nucleo.pendientesAlma(s.id);
    } },
    // FEAT-249 (D10) — Los encargos de un alma (sin la ruta de la carpeta).
    { metodo: 'GET', patron: /^\/api\/v2\/sujetos\/([^/]+)\/encargos\/?$/, fn: async ({ p }) => {
      const s = await resolverSujeto(p[0]);
      if (!s) return error(404, 'No existe ese sujeto.');
      return nucleo.encargosAlma(s.id);
    } },
    // FEAT-252 D5, D7, D9 — Los pasos y el diff de un cambio, y los encargos armados.
    { metodo: 'GET', patron: /^\/api\/v2\/sujetos\/([^/]+)\/encargos\/(e\d{1,6})\/pasos\/?$/, fn: async ({ p }) => {
      const s = await resolverSujeto(p[0]);
      if (!s) return error(404, 'No existe ese sujeto.');
      return nucleo.pasosEncargo(s.id, p[1]);
    } },
    { metodo: 'GET', patron: /^\/api\/v2\/sujetos\/([^/]+)\/encargos\/(e\d{1,6})\/diff\/?$/, fn: async ({ p, url }) => {
      const s = await resolverSujeto(p[0]);
      if (!s) return error(404, 'No existe ese sujeto.');
      const t = url.searchParams.get('tarea');
      if (t !== null && !/^\d{1,2}$/.test(t)) return error(400, 'tarea es un número de 1 a 12.');
      return nucleo.diffEncargo(s.id, p[1], t === null ? null : Number(t));
    } },
    { metodo: 'GET', patron: /^\/api\/v2\/encargos\/preparados\/?$/, fn: () => nucleo.preparadosEncargo() },
    // FEAT-211 — Los fragmentos de la voz de un turno (`tid` o `tareaId`, como `:escuchar`).
    { metodo: 'GET', patron: /^\/api\/v2\/turnos\/([^/:]+)\/voz\/?$/, fn: ({ p }) => {
      const e = idem ? idem.porId(p[0]) : null;
      return nucleo.vozFragmentos(e ? e.tareaId : p[0]);
    } },
    { metodo: 'GET', patron: /^\/api\/v2\/sujetos\/?$/, fn: async () => {
      const s = await nucleo.sujetos();
      return { ok: true, sujetos: (s.almas || []).map(sujetoV2) };
    } },
    { metodo: 'GET', patron: /^\/api\/v2\/sujetos\/([^/]+)\/turnos\/?$/, fn: async ({ p, url }) => {
      const s = await resolverSujeto(p[0]);
      if (!s) return error(404, 'No existe ese sujeto.');
      const r = await nucleo.tareas(s.clave);
      if (r.ok === false) return r;
      let lista = [...r.tareas].sort((a, b) => String(a.creada).localeCompare(String(b.creada)));
      const antes = url.searchParams.get('antes');
      if (antes) {
        const i = lista.findIndex((t) => t.id === antes);
        lista = i >= 0 ? lista.slice(0, i) : [];
      }
      const n = Math.min(TOPE_TURNOS, Math.max(1, Number(url.searchParams.get('n')) || TOPE_TURNOS));
      const pagina = lista.slice(-n);
      return { ok: true, sujeto: { tipo: s.tipo, id: s.id }, turnos: pagina.map((t) => turnoDe(t, { recorte, extras })), hayMas: lista.length > pagina.length };
    } },
    { metodo: 'GET', patron: /^\/api\/v2\/sujetos\/([^/]+)\/panel\/?$/, fn: async ({ p, url }) => {
      const s = await resolverSujeto(p[0]);
      if (!s) return error(404, 'No existe ese sujeto.');
      const pedidas = (url.searchParams.get('secciones') || SECCIONES.join(',')).split(',').map((x) => x.trim()).filter(Boolean);
      const desconocidas = pedidas.filter((x) => !SECCIONES.includes(x));
      if (desconocidas.length) return error(400, `Secciones de ${s.tipo}: ${SECCIONES.join(', ')}.`);
      // Un fallo de sección no tumba las demás.
      const secciones = {};
      await Promise.all(pedidas.map(async (x) => {
        try { secciones[x] = await seccion[x](s.id); } catch (err) { secciones[x] = { ok: false, error: String(err?.message || err).slice(0, 300) }; }
      }));
      return { ok: true, sujeto: { tipo: s.tipo, id: s.id }, secciones };
    } },
    { metodo: 'GET', patron: /^\/api\/v2\/sujetos\/([^/]+)\/archivo\/?$/, fn: async ({ p, url }) => {
      const s = await resolverSujeto(p[0]);
      if (!s) return error(404, 'No existe esa alma.');
      return nucleo.buscarProfunda(s.id, url.searchParams.get('q'));
    } },
    // FEAT-202 S6 (D9) — Por la proyección con lista blanca: ya no es la forma v1.
    { metodo: 'GET', patron: /^\/api\/v2\/motores\/?$/, fn: async () => motoresV2(await nucleo.motoresV2()) },
    { metodo: 'GET', patron: /^\/api\/v2\/motores\/cupo\/?$/, fn: async ({ url }) => cupoV2(await nucleo.cupoMotor(url.searchParams.get('motor'))) },
    // FEAT-203 S0 — Ajustes (motores y general), por la proyección con lista blanca de `ajustes.js`. Local, sin nivel.
    { metodo: 'GET', patron: /^\/api\/v2\/ajustes\/?$/, fn: () => leerAjustesV2(nucleo) },
    // FEAT-204 — Las voces de Voicebox para la pestaña Voz, con su carácter y `base`. Nunca arranca Voicebox.
    // FEAT-204 S3 — `?forzar=1` (Releer) salta la caché de perfiles del núcleo.
    { metodo: 'GET', patron: /^\/api\/v2\/voz\/perfiles\/?$/, fn: ({ url }) => perfilesVozV2(nucleo, { forzar: url?.searchParams?.get('forzar') === '1' }) },
    { metodo: 'GET', patron: /^\/api\/v2\/carriles\/?$/, fn: () => ({ ok: true, carriles: carrilesDe(estadoDeCarriles()) }) },
    { metodo: 'GET', patron: /^\/api\/v2\/claude\/sesiones\/?$/, fn: async () => {
      const v = await nucleo.claude();
      if (!v || v.ok === false || v.error) return v?.codigo ? v : error(503, String(v?.error || 'Claude remoto no disponible.'));
      return { ok: true, sesiones: (v.sesiones || []).map(sesionRemotaV2), maxSesiones: v.maxSesiones ?? null };
    } },
    // F2 — El diálogo «Nueva sesión», el log de una sesión y la configuración de Claude remoto.
    { metodo: 'GET', patron: /^\/api\/v2\/claude\/proyectos\/?$/, fn: async () => {
      const r = await nucleo.proyectosClaude();
      return r && r.ok !== false ? proyectosClaudeV2(r) : r;
    } },
    { metodo: 'GET', patron: /^\/api\/v2\/claude\/sesiones\/([^/]+)\/log\/?$/, fn: async ({ p, url }) => {
      if (!RE_CLAVE_SESION_CLAUDE.test(p[0])) return error(400, 'Sesión inválida.');
      const r = await nucleo.logClaude(p[0], lineasLogV2(url.searchParams.get('n')));
      if (!r || r.ok === false) return r;
      // Además de redactSecrets (v1), los valores que este proceso resolvió.
      return r.contenido === null
        ? { ok: true, contenido: null, aviso: String(r.aviso || 'Esa sesión no tiene log.') }
        : { ok: true, contenido: redactar(String(r.contenido)) };
    } },
    { metodo: 'GET', patron: /^\/api\/v2\/claude\/config\/?$/, fn: async () => {
      const r = await nucleo.ajustes();
      return r && r.ok !== false ? configClaudeV2(r) : r;
    } },
    { metodo: 'GET', patron: /^\/api\/v2\/telegram\/hilos\/?$/, fn: async () => {
      const r = await nucleo.sesiones();
      return { ok: true, hilos: Array.isArray(r.chats) ? r.chats : [] };
    } },
    { metodo: 'GET', patron: /^\/api\/v2\/telegram\/chats\/?$/, fn: async () => {
      const r = await nucleo.chatsTelegram();
      return r && r.ok === false ? r : chatsTelegramV2(r);
    } },
    { metodo: 'GET', patron: /^\/api\/v2\/logs\/?$/, fn: ({ url }) => nucleo.logs(url.searchParams.get('n')) },
    // FEAT-201 F3 — daemon.log con forma (`logDaemon`); `/logs` queda como está.
    { metodo: 'GET', patron: /^\/api\/v2\/daemon\/log\/?$/, fn: async ({ url }) => {
      const r = await nucleo.logDaemon(lineasLogV2(url.searchParams.get('n')));
      return r && r.ok === false ? r : logDaemonV2(r, redactar);
    } },
    { metodo: 'GET', patron: /^\/api\/v2\/salud\/?$/, fn: () => ({ ok: true, ...saludV2({ recolector, arranque, version, secretos, servicios }) }) },
    // FEAT-266 — El inventario de lo instalado, armado al pedirlo (el diálogo «Instalación» al abrirse y con «Releer»).
    ...(inventario ? [{ metodo: 'GET', patron: /^\/api\/v2\/instalacion\/?$/, fn: async () => ({ ok: true, ...(await inventario()) }) }] : [])
  ];
}

/**
 * Salud y Claude remoto: productores que solo trabajan mientras alguien escucha
 * su tema. El recolector se reanuda con el primer suscriptor a `salud` y se
 * pausa a los 5 minutos sin suscriptores. Claude remoto se compara cada 5 s.
 */
export function crearProductoresLectura({
  almacen, recolector = null, nucleo, arranque, version = null, secretos = null, comfy = null, servicios = null,
  pausaMs = PAUSA_SALUD_MS, intervaloSaludMs = INTERVALO_SALUD_MS, intervaloClaudeMs = INTERVALO_CLAUDE_MS
}) {
  let relojSalud = null;
  let relojPausa = null;
  let relojClaude = null;
  let previas = null;

  // FEAT-213 — El estado de ComfyUI viaja en el tema `salud`: en el ciclo si cambió, y en el acto al levantar o apagar.
  let comfyPrevio = null;
  let comfyEnVuelo = false;
  const publicarComfy = async () => {
    if (!comfy || comfyEnVuelo || !almacen.hayInteres('salud')) return;
    comfyEnVuelo = true;
    try {
      const e = await comfy.estado();
      const firma = JSON.stringify(e);
      if (firma !== comfyPrevio) { comfyPrevio = firma; almacen.publicar('salud', 'comfyui.estado', e); }
    } catch {} finally { comfyEnVuelo = false; }
  };
  const publicarSalud = () => {
    almacen.publicar('salud', 'salud', saludV2({ recolector, arranque, version, secretos, servicios }));
    publicarComfy();
  };
  const compararClaude = async () => {
    let v;
    try { v = await nucleo.claude(); } catch { return; }
    if (!v || !Array.isArray(v.sesiones)) return;
    const ahora = new Map(v.sesiones.map((s) => [String(s.key), sesionRemotaV2(s)]));
    if (previas) {
      for (const [key, s] of ahora) {
        const antes = previas.get(key);
        if (!antes) almacen.publicar('claude', 'claude.sesion.alta', s);
        else if (!antes.url && s.url) almacen.publicar('claude', 'claude.sesion.enlace', s);
      }
      for (const key of previas.keys()) if (!ahora.has(key)) almacen.publicar('claude', 'claude.sesion.baja', { key });
    }
    previas = ahora;
  };

  const ajustar = () => {
    if (almacen.hayInteres('salud')) {
      if (relojPausa) { clearTimeout(relojPausa); relojPausa = null; }
      if (recolector) recolector.reanudar();
      if (!relojSalud) { relojSalud = setInterval(publicarSalud, intervaloSaludMs); relojSalud.unref?.(); }
    } else if (relojSalud) {
      clearInterval(relojSalud);
      relojSalud = null;
      comfyPrevio = null;
      if (recolector && !relojPausa) {
        relojPausa = setTimeout(() => { relojPausa = null; recolector.pausar(); }, pausaMs);
        relojPausa.unref?.();
      }
    }
    if (almacen.hayInteres('claude')) {
      if (!relojClaude) { previas = null; compararClaude(); relojClaude = setInterval(compararClaude, intervaloClaudeMs); relojClaude.unref?.(); }
    } else if (relojClaude) {
      clearInterval(relojClaude);
      relojClaude = null;
    }
  };
  const baja = almacen.alCambiarSuscriptores(ajustar);

  return {
    compararClaude,
    publicarComfy,
    cerrar() {
      baja();
      for (const r of [relojSalud, relojClaude]) if (r) clearInterval(r);
      if (relojPausa) clearTimeout(relojPausa);
      relojSalud = relojClaude = relojPausa = null;
    }
  };
}
