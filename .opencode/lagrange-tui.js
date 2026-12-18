/**
 * FEAT-267 S1 — Parte TUI del plugin de Lagrange para opencode 2.x (API V2).
 *
 * El setup (`scripts/opencode-setup.mjs`) la copia a `<configDir>/plugins/lagrange-tui/tui.js`: un directorio de
 * plugins con solo `tui.js` es un plugin con solo parte TUI. Vive fuera de `.opencode/plugins/` por la misma razón que
 * `lagrange-plugin.js` (BE-167): en el clon no se tiene que cargar dos veces.
 *
 * Es el puente opencode → Lagrange Terminal, lo que en Claude Code hacen los hooks de `hooks/lterm.js`:
 *  - la sesión del pane (`lterm reportar sesion --opencode <id>`), para que la terminal la retome al reabrir el espacio;
 *  - un permiso o un formulario pendiente (`lterm reportar notification --tipo permission_prompt`) y contestado
 *    (`lterm reportar pre_tool_use`): el pane pasa a «espera input» y de vuelta a «trabajando»;
 *  - el fin del turno (`lterm reportar stop`).
 *
 * Corre en la TUI y no en el servidor porque la TUI es el proceso del pane: ve `LAGRANGE_*` con o sin `--standalone`
 * (sin él, el servidor es el servicio de fondo compartido). Medido en FEAT-267 S0 (anexo del plan en Desktop). Fuera de
 * un pane de la terminal no hace nada, y nunca falla ni bloquea a opencode: cualquier error termina en silencio.
 *
 * Sin dependencias ni imports relativos: solo `node:*` (la copia global vive sola).
 */

import { spawn } from 'node:child_process';

/** El id de una sesión de opencode (`ses_d787a39b6ffedSPKVERM11tYOv`). Va a una línea de comandos: nada más pasa. */
export const ID_SESION = /^ses_[A-Za-z0-9]{20,40}$/;

const TOPE_LTERM_MS = 2000;
const MAX_CWD = 1024;
const win = process.platform === 'win32';

/** ¿Estamos en un pane de Lagrange Terminal? Las tres variables que `lterm` necesita. */
export function enPane(env = process.env) {
  return Boolean(env.LAGRANGE_PANE_TOKEN && env.LAGRANGE_TERM_PIPE && env.LAGRANGE_PANE_ID);
}

/** La carpeta para `LAGRANGE_HOOK_CWD`: un texto razonable o nada (el host usa la del muestreo). */
export function cwdValido(c) {
  return typeof c === 'string' && c.length > 0 && c.length <= MAX_CWD && !/[\u0000-\u001f\u007f]/.test(c) ? c : null;
}

/**
 * La máquina del puente, sin opencode ni procesos: recibe cómo leer la ruta de la TUI y una sesión del caché, y a quién
 * pasarle cada reporte. Solo cuenta la sesión de la ruta y su familia, como la integración de herdr: los eventos de
 * otras sesiones del mismo servidor no tocan este pane. Si la ruta es una subsesión (la TUI mostrando un subagente),
 * el puente se ancla en su raíz a propósito (auditoría `652749` F2): lo que se retoma al reabrir es la conversación
 * principal, el turno del pane es el de la raíz, y el permiso de cualquier subagente de esa raíz deja al pane esperando.
 *
 * @param {{ ruta: () => any, sesion: (id: string) => any, reportar: (args: string[], cwd?: string|null) => void,
 *           directorio?: (id: string) => string|null }} deps
 */
export function crearPuente({ ruta, sesion, reportar, directorio = () => null }) {
  let reportada = null;
  let raizActual = null;
  const pendientes = new Set();

  /** La raíz de una sesión por sus `parentID`; una que no está en el caché cuenta como raíz. */
  function raiz(id) {
    const vistos = new Set();
    while (typeof id === 'string' && !vistos.has(id)) {
      vistos.add(id);
      let s;
      try { s = sesion(id); } catch { s = undefined; }
      if (!s || typeof s.parentID !== 'string' || !s.parentID) return id;
      id = s.parentID;
    }
    return undefined;
  }

  function actual() {
    let r;
    try { r = ruta(); } catch { return null; }
    return r && r.type === 'session' && typeof r.sessionID === 'string' ? raiz(r.sessionID) ?? null : null;
  }

  /** Mira la ruta: si cambió de sesión, los pendientes de la anterior se olvidan y la nueva se reporta una vez. */
  function revisar() {
    const id = actual();
    if (id !== raizActual) {
      raizActual = id;
      pendientes.clear();
    }
    if (id && id !== reportada && ID_SESION.test(id)) {
      reportada = id;
      let cwd = null;
      try { cwd = cwdValido(directorio(id)); } catch { cwd = null; }
      reportar(['reportar', 'sesion', '--opencode', id], cwd);
    }
  }

  /** Un evento de `api.data.listen` (`details`). */
  function al(ev) {
    if (!ev || typeof ev.type !== 'string') return;
    revisar();
    const d = ev.data || {};
    const id = ev.type === 'form.created' ? d.form?.sessionID : d.sessionID;
    if (!raizActual || typeof id !== 'string' || raiz(id) !== raizActual) return;
    const antes = pendientes.size;
    switch (ev.type) {
      case 'permission.asked':
        if (typeof d.id === 'string') pendientes.add(`permiso:${d.id}`);
        break;
      case 'permission.replied':
        pendientes.delete(`permiso:${d.requestID}`);
        break;
      case 'form.created':
        if (typeof d.form?.id === 'string') pendientes.add(`form:${d.form.id}`);
        break;
      case 'form.replied':
      case 'form.cancelled':
        pendientes.delete(`form:${d.id}`);
        break;
      case 'session.execution.succeeded':
      case 'session.execution.interrupted':
      case 'session.execution.failed':
        // El turno de una subsesión no es el del pane.
        if (id !== raizActual) return;
        pendientes.clear();
        reportar(['reportar', 'stop']);
        return;
      default:
        return;
    }
    if (antes === 0 && pendientes.size > 0) reportar(['reportar', 'notification', '--tipo', 'permission_prompt']);
    else if (antes > 0 && pendientes.size === 0) reportar(['reportar', 'pre_tool_use']);
  }

  return { al, revisar, estado: () => ({ reportada, raizActual, pendientes: pendientes.size }) };
}

/**
 * Corre `lterm` con argumentos fijos (en Windows `lterm.cmd`, lo resuelve el shell; los argumentos son de la lista de
 * arriba o un id que pasó `ID_SESION`). Al vencer el tope corta el árbol entero, como `hooks/lterm.js`.
 */
export function correrLterm(args, entorno = process.env, topeMs = TOPE_LTERM_MS) {
  return new Promise((ok) => {
    let p;
    try {
      p = spawn('lterm', args, { shell: win, stdio: 'ignore', windowsHide: true, env: entorno });
    } catch {
      return ok(false);
    }
    const tope = setTimeout(() => {
      try {
        // Sin esperar: dentro de la TUI un `spawnSync` congelaría opencode (auditoría `652749` F4).
        if (win && p.pid) spawn('taskkill', ['/pid', String(p.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
        else p.kill();
      } catch { /* nada */ }
      ok(false);
    }, topeMs);
    p.on('error', () => { clearTimeout(tope); ok(false); });
    p.on('close', (c) => { clearTimeout(tope); ok(c === 0); });
  });
}

function setup(api) {
  if (!enPane()) return undefined;
  let cerrado = false;
  // Los reportes van en orden (un `stop` nunca le gana a la `notification` que lo precede).
  let cadena = Promise.resolve();
  const reportar = (args, cwd = null) => {
    const entorno = { ...process.env };
    delete entorno.LAGRANGE_HOOK_CWD;
    if (cwd) entorno.LAGRANGE_HOOK_CWD = cwd;
    cadena = cadena.then(() => (cerrado ? false : correrLterm(args, entorno))).catch(() => false);
  };
  const sesion = (id) => api.data?.session?.get?.(id);
  const puente = crearPuente({
    ruta: () => api.ui.router.current(),
    sesion,
    reportar,
    directorio: (id) => {
      const s = sesion(id);
      return s?.location?.directory ?? s?.directory ?? api.location?.directory ?? null;
    },
  });
  let quitar = () => {};
  try {
    quitar = api.data.listen(({ details }) => {
      try { puente.al(details); } catch { /* nada */ }
    });
  } catch { /* sin eventos, al menos la sesión del arranque */ }
  try { puente.revisar(); } catch { /* nada */ }
  // La ruta puede llegar un instante después del `setup` (una sesión nueva): una segunda mirada, sin sondeo.
  const otra = setTimeout(() => { try { puente.revisar(); } catch { /* nada */ } }, 1000);
  otra.unref?.();
  return () => {
    cerrado = true;
    clearTimeout(otra);
    try { quitar(); } catch { /* nada */ }
  };
}

export default { id: 'lagrange-tui', setup };
