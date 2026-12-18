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
 * FEAT-267 S3 — La interfaz, lo que en Claude hacen los mods (`hooks/mods.tsx`):
 *  - los mensajes del buzón (S2 los inyecta como `synthetic`, que no se ve) como toast, solo en un pane de la terminal;
 *  - los avisos de fondo (cuota, informes) con `hooks/panel.js avisos` y `hooks/avisos-fondo.ts`, cada minuto;
 *  - el freno de contexto (`hooks/handoff-texto.ts`) y `/lagrange-handoff`;
 *  - la oferta del último handoff del proyecto y `/lagrange-resume`;
 *  - una línea corta en el pie del prompt.
 * Todo lo que se ve (comandos, paleta, diálogo, toasts, pedidos al modelo) va en inglés, como las herramientas de
 * opencode (pedido del usuario en la prueba en vivo); el código y los comentarios siguen en español.
 * Los avisos, el freno y el handoff andan en cualquier terminal, como los mods. Necesitan la raíz del plugin: el setup la
 * deja en `lagrange.json` junto a esta copia; sin ella quedan apagados y el puente sigue igual.
 *
 * Sin dependencias ni imports relativos: solo `node:*` (la copia global vive sola). `solid-js`, `@opentui/solid` y los
 * `.ts` de `hooks/` se importan dentro de `setup`, así los tests con node no los necesitan.
 */

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

// ----------------------------------------------------------------- FEAT-267 S3: la interfaz

/** Lo que se ve del texto de un mensaje en el toast (como `TOPE_TEXTO` de `avisos-fondo.ts`). */
export const TOPE_TEXTO = 60;
const PRIMEROS_AVISOS_MS = 20_000;
const TICK_AVISOS_MS = 60_000;
const TOPE_NODE_MS = 15_000;
const TOAST_MS = 8_000;

// `mensajes::encabezado` de Desktop: `[mensaje del <quien> — no es el usuario; contestá con: lterm msg …] <texto>`.
// Auditoría del plan F4: también la forma corta, sin «contestá con».
const RE_ENCABEZADO = /^\[mensaje del (.+?) — no es el usuario[^\]]*\]\s?([\s\S]*)$/;

/**
 * Un mensaje del buzón en un evento: `session.inbox.enqueued` con un `synthetic` que empieza con el encabezado de la
 * terminal. `{ sesion, quien, texto }`, o `null`. `quien` sin el repo (`pane 1 (Claude Code)`): el pie es angosto.
 */
export function mensajeDelBuzon(ev) {
  if (!ev || ev.type !== 'session.inbox.enqueued') return null;
  const item = ev.data?.item;
  const texto = item?.type === 'synthetic' ? item.payload?.text : null;
  if (typeof texto !== 'string') return null;
  const m = RE_ENCABEZADO.exec(texto);
  if (!m) return null;
  return { sesion: ev.data.sessionID ?? null, quien: m[1].replace(/ \(([^,)]+),[^)]*\)/, ' ($1)'), texto: m[2].trim() };
}

/** El toast de un mensaje: `📨 pane 1 (Claude Code): <inicio>`. */
export function textoDeMensaje({ quien, texto }) {
  const t = String(texto ?? '').replace(/\s+/g, ' ').trim();
  return `📨 ${quien}: ${t.length > TOPE_TEXTO ? `${t.slice(0, TOPE_TEXTO - 1)}…` : t}`;
}

/**
 * Los tokens de contexto: los del último mensaje del asistente que los tenga (`input + cache.read + cache.write`, lo
 * mismo que muestra el pie de opencode). `null` sin datos.
 */
export function tokensDeContexto(mensajes) {
  if (!Array.isArray(mensajes)) return null;
  for (let i = mensajes.length - 1; i >= 0; i--) {
    const t = mensajes[i]?.type === 'assistant' ? mensajes[i].tokens : null;
    if (!t || typeof t.input !== 'number') continue;
    const total = t.input + (Number(t.cache?.read) || 0) + (Number(t.cache?.write) || 0);
    if (total > 0) return total;
  }
  return null;
}

/**
 * La ventana contra la que se mide el freno, del modelo `{ id, providerID }` en la lista de modelos, o `null`.
 * `handoff-texto.ts` pide medir contra la ventana en la que se compacta, no contra la del modelo (auditoría del plan
 * F1): opencode no la expone, así que se usa la que queda para la entrada, `limit.context - limit.output` (lo mismo
 * que deja libre para responder); sin `output` válido, `limit.context`. Es la más chica de las dos: avisa antes.
 */
export function ventanaDelModelo(modelos, modelo) {
  if (!Array.isArray(modelos) || !modelo) return null;
  const id = modelo.id ?? modelo.modelID;
  const m = modelos.find((x) => (x?.modelID === id || x?.id === id) && (!modelo.providerID || x?.providerID === modelo.providerID));
  const v = m?.limit?.context;
  if (typeof v !== 'number' || v <= 0) return null;
  const salida = m.limit.output;
  return typeof salida === 'number' && salida > 0 && salida < v ? v - salida : v;
}

/** ¿Hay que avisar de este tipo? Hasta saber los tipos (`background_toasts`), solo los mensajes: son de este pane. */
export function quiereAviso(tipos, tipo) {
  return tipos ? tipos.has(tipo) : tipo === 'mensajes';
}

/**
 * El freno de contexto, sobre `handoff-texto.ts` (`ht`): mide, avisa una vez por umbral y da la fila del pie. No genera
 * ni compacta nada.
 */
export function crearFreno(ht, { avisar }) {
  let h = ht.nuevoHandoff();
  const cuanto = () => (h.modo === 'tokens' && typeof h.tokens === 'number' ? `${Math.round(h.tokens / 1000)}k tokens` : `${h.pct}%`);
  return {
    medir(tokens, ventana) {
      const antes = h.aviso;
      h = ht.medirContexto(h, tokens, ventana);
      if (h.aviso !== null && h.aviso !== antes) {
        avisar(`Context at ${cuanto()}: /lagrange-handoff saves a handoff; /compact compacts.`);
      }
    },
    // Corta: en un pane angosto la fila larga partía el pie en dos líneas (prueba en vivo).
    fila: () => (h.aviso !== null ? `⚠ ctx ${cuanto().replace(' tokens', '')}` : null),
    descartar() { h = ht.descartar(h); },
    reiniciar() { h = ht.nuevoHandoff(); },
    estado: () => h,
  };
}

/**
 * Los avisos de fondo, como `mirarAvisos` de los mods: `leer` es `panel.js avisos` ya parseado; `af`, `avisos-fondo.ts`.
 * Sin estado anterior la primera lectura es la línea de base y no avisa. `propia` va en `null`: opencode no tiene cuenta
 * de Claude que cruce el 90 %.
 */
export function crearAvisosFondo(af, { leer, avisar, ahora = Date.now }) {
  let tipos = null;
  let cuota;
  let informes;
  const salir = (avisos) => { for (const a of avisos) if (tipos?.has(a.tipo)) avisar(a.texto, a.timeoutMs); };
  return {
    async mirar() {
      const d = await leer();
      if (!d || typeof d !== 'object') return;
      tipos = af.tiposDe(d.tipos);
      if (d.cuota && typeof d.cuota === 'object') {
        const x = af.avisosCuota(cuota, d.cuota, ahora(), null, 'en');
        cuota = x.estado;
        salir(x.avisos);
      }
      if (Array.isArray(d.informes)) {
        const x = af.avisosInformes(informes, d.informes, 'en');
        informes = x.estado;
        salir(x.avisos);
      }
    },
    tipos: () => tipos,
  };
}

/**
 * La oferta del último handoff (FEAT-182 en los mods). `buscar` es `handoff-archivo.js` ya parseado; `vistos`, el
 * almacén de la TUI. Avisa una vez por handoff (lo marca visto al avisar: un toast no queda a la vista como la fila de
 * Claude); `/lagrange-resume` toma la oferta o vuelve a buscar.
 */
export function crearOferta(ht, { buscar, vistos, avisar }) {
  let oferta = null;
  const valida = (o) => (o && typeof o.ruta === 'string' && o.ruta ? o : null);
  return {
    async mirar() {
      const o = valida(await buscar());
      if (!o || ht.estaVisto(vistos.leer(), o.ruta, o.mtimeMs)) return;
      oferta = o;
      vistos.guardar(ht.marcarVisto(vistos.leer(), o.ruta, o.mtimeMs));
      const fecha = o.fecha ?? ht.fechaDeRuta(o.ruta);
      avisar(`Handoff available${fecha ? ` from ${String(fecha).slice(0, 10)}` : ''}${o.titulo ? ` ("${o.titulo}")` : ''}: /lagrange-resume picks it up.`);
    },
    async tomar() {
      const o = oferta ?? valida(await buscar());
      oferta = null;
      return o;
    },
  };
}

/** `lagrange.json` junto a esta copia: `{ raiz }` con `hooks/panel.js`, o `null`. Nunca falla. */
export function leerRaiz(url = import.meta.url, { leer = readFileSync, existe = existsSync } = {}) {
  try {
    if (!String(url).startsWith('file:')) return null;
    const d = JSON.parse(leer(fileURLToPath(new URL('./lagrange.json', url)), 'utf8'));
    const raiz = typeof d?.raiz === 'string' ? d.raiz : null;
    return raiz && isAbsolute(raiz) && existe(join(raiz, 'hooks', 'panel.js')) ? raiz : null;
  } catch {
    return null;
  }
}

/** Corre `node <script> …args` (nunca el binario de opencode) y devuelve el JSON de su salida, o `null`. Con tope. */
export function correrNode(script, args = [], { stdin = null, topeMs = TOPE_NODE_MS, spawnImpl = spawn } = {}) {
  return new Promise((ok) => {
    let p;
    try {
      p = spawnImpl('node', [script, ...args], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    } catch {
      return ok(null);
    }
    let salida = '';
    const tope = setTimeout(() => {
      try {
        if (win && p.pid) spawnImpl('taskkill', ['/pid', String(p.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true }).on?.('error', () => {});
        else p.kill();
      } catch { /* nada */ }
      ok(null);
    }, topeMs);
    p.stdout?.on('data', (b) => { salida += b; });
    p.on('error', () => { clearTimeout(tope); ok(null); });
    p.on('close', () => {
      clearTimeout(tope);
      try { ok(JSON.parse(salida)); } catch { ok(null); }
    });
    try { p.stdin?.end(stdin ?? ''); } catch { /* nada */ }
  });
}

/** El pedido de `/lagrange-handoff`: visible en la conversación, para que se vea qué se le pidió al modelo. */
export const PEDIDO_HANDOFF = 'Write a handoff of this session with the Lagrange `session_summary` tool (`focus: "handoff"`). '
  + 'When it finishes, tell me in one line where it was saved.';

/**
 * ¿`id` es de la familia de `ruta` (misma raíz por `parentID`)? Una sesión que no está en el caché cuenta como raíz.
 * Auditoría `538c53` F1: con el servidor compartido la TUI ve los eventos de las sesiones de otros panes.
 */
export function mismaFamilia(id, ruta, sesion) {
  const raiz = (x) => {
    const vistos = new Set();
    while (typeof x === 'string' && !vistos.has(x)) {
      vistos.add(x);
      let s;
      try { s = sesion(x); } catch { s = undefined; }
      if (!s || typeof s.parentID !== 'string' || !s.parentID) return x;
      x = s.parentID;
    }
    return null;
  };
  if (typeof id !== 'string' || typeof ruta !== 'string') return false;
  const r = raiz(id);
  return r !== null && r === raiz(ruta);
}

/** Los eventos tras los que se vuelve a medir el contexto: cada paso del modelo (como el pie de opencode), el fin del
 * turno, la compactación y el cambio de sesión. */
export const RE_MEDIR = /^session\.(step\.ended|execution\.(succeeded|failed|interrupted)|compaction\.ended|viewed)$/;

/** La línea del pie: el pane (en la terminal) y la fila del freno. Corta: el pie de un pane es angosto. */
export function lineaDelPie({ pane, freno }) {
  // FEAT-267 S4: espacio duro en `⧉ N` (y en la fila del freno): en un pane angosto el pie los partía en dos renglones.
  return [pane ? `⧉\u00a0${pane}` : null, freno ? freno.replace(/ /g, '\u00a0') : null].filter(Boolean).join(' · ');
}

/** Arma la interfaz de S3. Devuelve su limpieza. Cualquier falta (raíz, módulos, API) apaga solo lo que la necesita. */
async function armarInterfaz(api, { raiz, pane }) {
  const limpiar = [];
  const toast = (message, duration = TOAST_MS, variant = 'info') => {
    try { api.ui.toast.show({ title: 'Lagrange', message, variant, duration }); } catch { /* nada */ }
  };
  const importar = async (archivo) => {
    if (!raiz) return null;
    try { return await import(pathToFileURL(join(raiz, 'hooks', archivo)).href); } catch { return null; }
  };
  const ht = await importar('handoff-texto.ts');
  const af = await importar('avisos-fondo.ts');
  const rutaActual = () => { try { return api.ui.router.current(); } catch { return null; } };
  const sesionDeRuta = () => { const r = rutaActual(); return r?.type === 'session' && typeof r.sessionID === 'string' ? r.sessionID : null; };
  const carpeta = () => {
    const id = sesionDeRuta();
    const s = id ? api.data?.session?.get?.(id) : null;
    return s?.location?.directory ?? s?.directory ?? process.cwd();
  };

  // El pie: una señal de solid-js; sin solid (o sin slot) no hay pie y el resto sigue.
  let ponerPie = () => {};
  const freno = ht ? crearFreno(ht, { avisar: (t) => toast(t, TOAST_MS, 'warning') }) : null;
  const refrescarPie = () => { try { ponerPie(lineaDelPie({ pane, freno: freno?.fila() ?? null })); } catch { /* nada */ } };
  try {
    const { createSignal } = await import('solid-js');
    const { jsx } = await import('@opentui/solid/jsx-runtime');
    const [pie, setPie] = createSignal('');
    ponerPie = setPie;
    const quitarSlot = api.ui.slot({ append: 'prompt.footer.status', render: () => jsx('text', { get children() { return pie(); } }) });
    if (typeof quitarSlot === 'function') limpiar.push(quitarSlot);
    refrescarPie();
  } catch { /* sin pie */ }

  // Los avisos de fondo.
  const avisos = af ? crearAvisosFondo(af, { leer: () => correrNode(join(raiz, 'hooks', 'panel.js'), ['avisos', carpeta()]), avisar: (t, ms) => toast(t, ms) }) : null;
  if (avisos) {
    const mirar = () => { void avisos.mirar().catch(() => {}); };
    const primero = setTimeout(mirar, PRIMEROS_AVISOS_MS);
    const tick = setInterval(mirar, TICK_AVISOS_MS);
    primero.unref?.();
    tick.unref?.();
    limpiar.push(() => { clearTimeout(primero); clearInterval(tick); });
  }

  // El freno: se mide tras cada evento de `RE_MEDIR` de la sesión de la ruta (prueba en vivo: solo al fin del turno, la
  // fila quedaba atrás del pie de opencode durante todo el turno y al pasar a otra sesión).
  let sesionMedida = null;
  const medir = () => {
    const id = sesionDeRuta();
    if (!freno || !id) return;
    if (id !== sesionMedida) { sesionMedida = id; freno.reiniciar(); }
    const s = api.data?.session?.get?.(id);
    const modelo = s?.model ?? (() => { try { const m = api.ui.model.current(); return m ? { id: m.modelID, providerID: m.providerID } : null; } catch { return null; } })();
    let modelos = null;
    try { modelos = api.data.location.model.list(); } catch { /* nada */ }
    freno.medir(tokensDeContexto(api.data?.session?.message?.list?.(id)), ventanaDelModelo(modelos, modelo));
    refrescarPie();
  };

  // La oferta: al abrir, si la ruta es el inicio o una sesión sin respuestas (no una retomada con `-s`).
  let vistosStore = null;
  try {
    const [st, set] = api.storage.store('lagrange-handoff-visto', { initial: { vistos: {} } });
    vistosStore = { leer: () => ({ ...(st.vistos ?? {}) }), guardar: (v) => { void set((d) => { d.vistos = v; }); } };
  } catch { /* sin almacén no se ofrece */ }
  const buscar = () => correrNode(join(raiz, 'hooks', 'handoff-archivo.js'), [], { stdin: JSON.stringify({ cwd: carpeta() }) });
  const oferta = ht && raiz && vistosStore ? crearOferta(ht, { buscar, vistos: vistosStore, avisar: (t) => toast(t, TOAST_MS * 2) }) : null;
  if (oferta) {
    // Auditoría del plan F2: solo en el inicio o en una sesión sin respuestas, como `mods.tsx` (0 turnos). Con `-s` los
    // mensajes pueden no estar en el caché todavía: se sincronizan, y los tokens de la sesión también cuentan.
    void (async () => {
      const id = sesionDeRuta();
      if (id) {
        try { await api.data.session.message.sync(id); } catch { /* se mira lo que haya */ }
        const s = api.data?.session?.get?.(id);
        const usados = (Number(s?.tokens?.input) || 0) + (Number(s?.tokens?.output) || 0);
        if (usados > 0 || tokensDeContexto(api.data?.session?.message?.list?.(id))) return;
      }
      await oferta.mirar();
    })().catch(() => {});
  }

  // Los eventos: el buzón (solo en la terminal) y las mediciones.
  try {
    const quitar = api.data.listen(({ details: ev }) => {
      try {
        if (pane) {
          const m = mensajeDelBuzon(ev);
          const deEste = m && mismaFamilia(m.sesion, sesionDeRuta(), (x) => api.data?.session?.get?.(x));
          if (deEste && quiereAviso(avisos?.tipos() ?? null, 'mensajes')) toast(textoDeMensaje(m));
        }
        // Diferido: que el caché de la TUI y la ruta ya tengan lo que trae el evento.
        if (RE_MEDIR.test(ev?.type ?? '')) { const t = setTimeout(() => { try { medir(); } catch { /* nada */ } }, 50); t.unref?.(); }
      } catch { /* nada */ }
    });
    if (typeof quitar === 'function') limpiar.push(quitar);
  } catch { /* sin eventos */ }
  medir();

  // Los dos comandos.
  const enviar = async (texto) => {
    let id = sesionDeRuta();
    if (!id) {
      const s = await api.client.session.create({ location: { directory: carpeta() } });
      id = s?.id;
      if (!id) throw new Error('no session');
      try { api.ui.router.navigate({ type: 'session', sessionID: id }); } catch { /* nada */ }
    }
    await api.client.session.prompt({ sessionID: id, text: texto });
  };
  // Prueba en vivo: sin `mode: 'global'` ni `palette` la capa se registra sin error pero los comandos no aparecen ni
  // como slash ni en la paleta.
  try {
    api.keymap.layer(() => ({
      mode: 'global',
      commands: [
        ...(ht ? [{
          id: 'lagrange.handoff', title: 'Lagrange: save a handoff', group: 'Lagrange', palette: true, slash: { name: 'lagrange-handoff' },
          run: async () => {
            if (!sesionDeRuta()) { toast('Open a session first: the handoff is of the current session.'); return; }
            const si = await api.ui.dialog.confirm({
              title: 'Save a handoff',
              message: 'Asks the model to call session_summary with the handoff focus (it uses the Lagrange text engine).',
              label: { confirm: 'Save', cancel: 'Not now' },
            });
            if (!si) return;
            freno?.descartar();
            refrescarPie();
            try { await enviar(PEDIDO_HANDOFF); } catch { toast('Could not request the handoff.', TOAST_MS, 'error'); }
          },
        }] : []),
        ...(oferta ? [{
          id: 'lagrange.resume', title: 'Lagrange: resume the last handoff', group: 'Lagrange', palette: true, slash: { name: 'lagrange-resume' },
          run: async () => {
            const o = await oferta.tomar();
            if (!o) { toast('No handoff of this project in the last 7 days.'); return; }
            try { await enviar(ht.promptDeRetomar(o.ruta, 'en')); } catch { toast('Could not resume the handoff.', TOAST_MS, 'error'); }
          },
        }] : []),
      ],
    }));
  } catch { /* sin comandos */ }

  return () => { for (const f of limpiar) { try { f(); } catch { /* nada */ } } };
}

// ----------------------------------------------------------------- setup

/** El puente de S1, solo en un pane. Devuelve su limpieza. */
function armarPuente(api) {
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

function setup(api) {
  const pane = enPane() ? process.env.LAGRANGE_PANE_ID : null;
  const raiz = leerRaiz();
  if (!pane && !raiz) return undefined;
  const limpiar = [];
  let cerrado = false;
  if (pane) limpiar.push(armarPuente(api));
  // La interfaz se arma en segundo plano (importa módulos); si se cierra antes, se limpia apenas termine.
  void armarInterfaz(api, { raiz, pane }).then((f) => { if (cerrado) f(); else limpiar.push(f); }, () => {});
  return () => {
    cerrado = true;
    for (const f of limpiar.splice(0)) { try { f(); } catch { /* nada */ } }
  };
}

export default { id: 'lagrange-tui', setup };
