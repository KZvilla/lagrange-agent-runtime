/**
 * FEAT-104 — La línea de Lagrange en la statusline: solo lo que hay que saber
 * ya, y nada si no hay nada que decir.
 *
 *   - agy sin cuota (y a qué cuenta va el fallback), o agy cerca del tope;
 *   - el daemon del bridge caído (lock huérfano: murió sin limpiar);
 *   - esta copia de Lagrange más vieja que otra cuenta;
 *   - memoria esperando en cuarentena.
 *
 * Sincrónica: el estado del daemon lo resuelve `main` antes (`ctx.daemon`),
 * porque `estadoDaemon` vive en un módulo ESM del bridge. Cada parte por su
 * lado: una que falla se pierde sola.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const SEP = ' │ ';
const CUOTA_AGY_FRESCA_MS = 6 * 60 * 60 * 1000;
const UMBRAL_AGY = 0.7;

// BE-102 — Cómo se muestra cada grupo de cuota de agy. Es el mismo mapa que `NOMBRE_GRUPO_AGY` en
// hooks/panel-texto.ts: el mod no puede importar este archivo (sin Node) ni este al mod (TypeScript).
const NOMBRE_GRUPO_AGY = { claude_gpt: 'claude/gpt', argon: 'argon' };

function hora(ms) {
  return new Date(ms).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function parteAgy({ cwd, ahora }) {
  const { crearAlmacenUso, resumenUso } = require('./uso.js');
  const fallback = require('../motores/respaldo.js');
  const estado = fallback.crearEstado(crearAlmacenUso());
  const destinoDe = () => {
    const { loadConfig } = require('./config.js');
    const destino = fallback.destinoDeFallback(loadConfig(cwd));
    // FEAT-206 — La ventana que se muestra es la de agy, y agy no cae a sí mismo: sin flecha.
    if (destino && destino.motor === 'antigravity') return null;
    // FEAT-175 — claude@<cuenta>; BE-155 — "DeepSeek" u "OpenCode Go" por su nombre.
    return destino && (destino.motor === 'claude' ? fallback.claveDeDestino(destino) : fallback.nombreDeVia(null, destino.motor));
  };
  const hasta = estado.cuotaHasta();
  if (hasta > ahora) {
    const quien = destinoDe();
    return quien ? `agy sin cuota → ${quien} hasta ${hora(hasta)}` : `agy sin cuota hasta ${hora(hasta)}`;
  }
  // FEAT-179 — Sin ventana global, la de grupo que vence antes. Una captura de
  // /usage más nueva que el error, que dice que el grupo no está agotado, la anula.
  const { estadoCuotaAgy } = require('./cuota-agy.js');
  const captura = estadoCuotaAgy({ ahora });
  const vista = Date.parse(captura.visto_en || '');
  let proxima = null;
  for (const [grupo, v] of Object.entries(estado.cuotaHastaPorGrupo())) {
    if (!(v.hasta > ahora)) continue;
    const g = captura.conocida && captura.grupos[grupo];
    if (g && !g.agotada && Number.isFinite(vista) && vista > v.visto_en) continue;
    if (!proxima || v.hasta < proxima.hasta) proxima = { grupo, hasta: v.hasta };
  }
  if (proxima) {
    const quien = destinoDe();
    const nombre = NOMBRE_GRUPO_AGY[proxima.grupo] || proxima.grupo;
    return quien ? `agy sin cuota (${nombre}) → ${quien} hasta ${hora(proxima.hasta)}` : `agy sin cuota (${nombre}) hasta ${hora(proxima.hasta)}`;
  }
  const c = (resumenUso() || {}).cuotaAntigravity;
  const visto = c ? Date.parse(c.vistoEn || '') : NaN;
  if (!c || !Number.isFinite(visto) || ahora - visto > CUOTA_AGY_FRESCA_MS) return null;
  let peor = null;
  for (const [grupo, v] of Object.entries(c.grupos || {})) {
    // BE-138 — Un grupo solo semanal (Argon) avisa por su semanal.
    const uso = v && (Number.isFinite(v.ventana5h) ? v.ventana5h : v.ventana7d);
    if (Number.isFinite(uso) && (!peor || uso > peor.uso)) peor = { grupo, uso };
  }
  return peor && peor.uso > UMBRAL_AGY ? `agy ${NOMBRE_GRUPO_AGY[peor.grupo] || peor.grupo} ${Math.round(peor.uso * 100)}%` : null;
}

/** Solo un lock huérfano: `sin-lock` es un apagado limpio (o nunca instalado), no una caída. */
function parteDaemon({ daemon }) {
  return daemon && (daemon.motivo === 'pid-muerto' || daemon.motivo === 'otro-arranque') ? 'bridge caído' : null;
}

function parteVersion({ cwd }) {
  const { versiones } = require('../../hooks/panel.js');
  const { compararVersiones } = require('./proveedores.js');
  const v = versiones(cwd);
  if (!v || !v.propia) return null;
  let max = null;
  for (const c of v.cuentas || []) {
    if (c.version && (!max || (compararVersiones(c.version, max) || 0) > 0)) max = c.version;
  }
  return max && (compararVersiones(v.propia, max) || 0) < 0 ? `⟳ lagrange ${v.propia} < ${max}` : null;
}

/**
 * BE-192 — Lo que las almas quisieron guardar en un hilo con contenido de afuera (FEAT-237 D7). Cuenta las entradas de cada
 * `cuarentena.json` sin resolver el texto de ahora de cada una: esto corre cada pocos segundos. Un alma ilegible cuenta cero.
 */
function parteCuarentena({ env = process.env } = {}) {
  const n = require('../almas/cuarentena.js').contarTodas(env);
  return n > 0 ? `🧪 ${n} en cuarentena` : null;
}

const PARTES = [parteAgy, parteDaemon, parteVersion, parteCuarentena];

function segmentoLagrange(ctx) {
  const datos = { cwd: (ctx && ctx.cwd) || process.cwd(), daemon: ctx ? ctx.daemon : null, ahora: (ctx && ctx.ahora) || Date.now() };
  const textos = PARTES.map((parte) => {
    try { return parte(datos); } catch { return null; }
  }).filter(Boolean);
  return textos.length ? textos.join(SEP) : null;
}

/**
 * El estado del daemon con la función canónica del bridge (`paths.js`, ESM),
 * o `null`. Va `pathToFileURL`: en Windows, `import()` no acepta `C:\...`.
 */
async function estadoDelDaemon() {
  try {
    const { pathToFileURL } = require('node:url');
    const ruta = path.join(__dirname, '..', '..', 'telegram-bridge', 'paths.js');
    if (!fs.existsSync(ruta)) return null;
    const rutas = await import(pathToFileURL(ruta).href);
    return rutas.estadoDaemon();
  } catch {
    return null;
  }
}

module.exports = { segmentoLagrange, estadoDelDaemon, parteAgy, parteDaemon, parteVersion, parteCuarentena };
