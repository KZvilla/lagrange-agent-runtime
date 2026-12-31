/**
 * Configuración del plugin: variables de entorno más `.claude/antigravity.json`
 * global y del proyecto (el del proyecto gana).
 *
 * Vivía en `index.js`. Se extrajo (FEAT-055) para que el daemon de Telegram
 * resuelva la voz con la misma configuración que `say`: `index.js` no se
 * puede importar, porque arranca el servidor MCP al cargarse.
 */

const fs = require('node:fs');
const path = require('node:path');
const vb = require('../voicebox-server.js');
const { DENY_MATAR_POR_NOMBRE } = require('./higiene-procesos.js');
/** Los `deny_paths` de fábrica. FEAT-249 (E3): un encargo los usa siempre, además de los globales. */
const { DENY_PATHS_DE_FABRICA } = require('./encargos-config.js');
const rutaGlobal = require('./ruta-config-global.js');
const roles = require('../motores/roles.js');
const { SOLO_A_PEDIDO } = require('../motores/niveles.js');
const { formaDeFallback, validarMapaRespaldos, DESTINOS_VALIDOS_TEXTO } = require('./forma-fallback.js');

/**
 * BE-039 — `motores.<id>.freno_cuota_5h` (0-1): el freno opt-in de cuota que
 * aplica `motores/politicas.js`. Solo se acepta un número en rango; cualquier
 * otra cosa se ignora (sin freno), nunca frena por un valor mal escrito.
 */
function aplicarMotores(config, parsed, { global = true } = {}) {
  if (!parsed.motores || typeof parsed.motores !== 'object') return;
  for (const [id, valores] of Object.entries(parsed.motores)) {
    if (id === 'roles' || id === 'cuentas') continue;
    if (!/^[a-z][a-z0-9_-]{0,19}$/.test(id) || !valores || typeof valores !== 'object') continue;
    // FEAT-166 — Un motor sin nada que configurar no tiene sección: así no queda
    // un `freno_cuota_5h` que nunca podría frenar (deepseek no informa cuota).
    if (roles.SIN_SECCION.includes(id)) {
      config.avisos.push(`motores.${id} no existe como sección (el motor no tiene nada que configurar); se ignora`);
      continue;
    }
    // FEAT-202 S4 (D5) — `freno_cuota` en todo motor con cupo por ventanas; `freno_cuota_5h`, el alias de antes, solo
    // donde ya existía. Una clave que el motor no acepta se avisa y se ignora.
    const aceptadas = roles.CLAVES_DE_SECCION[id] || ['freno_cuota', 'freno_cuota_5h'];
    for (const claveFreno of ['freno_cuota', 'freno_cuota_5h']) {
      if (valores[claveFreno] === undefined) continue;
      if (!aceptadas.includes(claveFreno)) {
        config.avisos.push(`motores.${id}.${claveFreno} no existe (el motor acepta: ${aceptadas.join(', ')}); se ignora`);
        continue;
      }
      const freno = valores[claveFreno];
      const actual = config.motores[id] || {};
      if (freno === null) config.motores[id] = { ...actual, [claveFreno]: null };
      else if (Number.isFinite(freno) && freno >= 0 && freno <= 1) config.motores[id] = { ...actual, [claveFreno]: freno };
    }
    // FEAT-247 (D6, R3 F1) — Las casillas del catálogo de Go: booleanas y solo de la config global (un repo clonado no
    // prende los modelos que entrenan ni cambia qué se ofrece).
    if (id === 'opencode-go') {
      for (const casilla of roles.CASILLAS_GO) {
        if (valores[casilla] === undefined || valores[casilla] === null) continue;
        if (!global) { config.avisos.push(`motores.opencode-go.${casilla} solo se lee de la configuración global (~/.claude/antigravity.json); la del proyecto se ignora`); continue; }
        if (typeof valores[casilla] !== 'boolean') { config.avisos.push(`motores.opencode-go.${casilla} = ${JSON.stringify(valores[casilla]).slice(0, 40)} se ignora (va true o false)`); continue; }
        config.motores['opencode-go'] = { ...(config.motores['opencode-go'] || {}), [casilla]: valores[casilla] };
      }
    }
    // FEAT-072 — La ruta de claude.exe (§3.6). Mal escrita se ignora y se
    // resuelve por PATH.
    if (id === 'claude' && valores.bin !== undefined) {
      const bin = roles.validarBin(valores.bin);
      if (bin.ok) config.motores.claude = { ...(config.motores.claude || {}), bin: bin.bin };
      else config.avisos.push(bin.motivo);
    }
  }
  // FEAT-085 — Las cuentas de Claude (carpetas, nunca credenciales), solo de la
  // config global: un repo clonado no elige con qué login corre un rol. Todo o
  // nada, como los roles; un rol que nombre una cuenta ignorada lo frena el
  // `preflight` con el motivo.
  if (parsed.motores.cuentas !== undefined) {
    if (!global) {
      config.avisos.push('motores.cuentas solo se lee de la configuración global (~/.claude/antigravity.json); la del proyecto se ignora');
    } else {
      const c = roles.validarCuentas(parsed.motores.cuentas);
      if (c.ok) config.motores.cuentas = c.cuentas;
      else {
        delete config.motores.cuentas;
        config.avisos.push(`motores.cuentas se ignora entera: ${c.motivo}`);
      }
    }
  }
  // FEAT-072 — Qué motor corre cada rol. Todo o nada: una sección inválida se
  // reporta y se ignora entera, y todo queda en antigravity; nunca a medias.
  if (parsed.motores.roles !== undefined) {
    // FEAT-166 — Un rol en deepseek manda la memoria de las almas a un tercero con
    // la key del usuario: solo lo decide la config global, como `motores.cuentas`.
    // Del proyecto se descarta ese rol con un aviso; el resto de la tabla sigue.
    let tabla = parsed.motores.roles;
    if (!global && tabla && typeof tabla === 'object' && !Array.isArray(tabla)) {
      const deProyecto = Object.entries(tabla).filter(([, e]) => e && typeof e === 'object' && roles.SOLO_GLOBAL.includes(e.motor));
      if (deProyecto.length) {
        tabla = Object.fromEntries(Object.entries(tabla).filter(([rol]) => !deProyecto.some(([r]) => r === rol)));
        config.avisos.push(`${deProyecto.map(([rol]) => rol).join(', ')}: un rol en ${deProyecto[0][1].motor} solo se lee de la configuración global (~/.claude/antigravity.json); el del proyecto se ignora`);
      }
    }
    const r = roles.validarRoles(tabla);
    if (r.ok) {
      config.motores.roles = r.roles;
      config.avisos.push(...r.avisos);
    } else {
      delete config.motores.roles;
      config.avisos.push(`motores.roles se ignora entera: ${r.motivo}`);
    }
  }
}

/**
 * FEAT-097 — `fallback_agy`: `"claude@<cuenta>"`, `"deepseek"` (FEAT-168),
 * `"opencode-go"` (FEAT-175) o `null`. Solo de la config global: con el
 * fallback, los textos (incluido el transcript de un resumen) y las charlas van
 * a otra cuenta o a la API de DeepSeek u OpenCode Go, y un repositorio clonado
 * no puede decidir eso.
 * La cuenta tiene que estar en `motores.cuentas` (que se aplica antes). El
 * `"codex"` de FEAT-093 se retiró: aviso y `null`. El aviso va a `avisos` y a
 * stderr, porque el MCP no muestra `avisos`.
 */
function aplicarFallback(config, parsed, { global = true, stderr = process.stderr } = {}) {
  if (!Object.prototype.hasOwnProperty.call(parsed, 'fallback_agy')) return;
  const avisar = (texto) => {
    config.avisos.push(texto);
    try { stderr.write(`[antigravity-mcp] ${texto}
`); } catch {}
  };
  if (!global) {
    avisar('fallback_agy solo se lee de la configuración global (~/.claude/antigravity.json); la del proyecto se ignora');
    return;
  }
  const v = parsed.fallback_agy;
  config.fallbackAgy = null;
  if (v === null) return;
  if (v === 'codex') {
    avisar(`fallback_agy: Codex se retiró como fallback (FEAT-097); usá ${DESTINOS_VALIDOS_TEXTO}. Queda sin fallback`);
    return;
  }
  // FEAT-168 — `"deepseek"` (y `"opencode-go"`, FEAT-175) no tiene cuenta: la key va en el `.env` unificado.
  const forma = formaDeFallback(v);
  // El valor no se repite en el aviso: podría ser cualquier cosa pegada por error.
  if (!forma) {
    avisar(`fallback_agy tiene que ser ${DESTINOS_VALIDOS_TEXTO}; se ignora un valor de tipo ${Array.isArray(v) ? 'array' : typeof v}`);
    return;
  }
  const cuentas = (config.motores && config.motores.cuentas) || {};
  if (forma.motor === 'claude' && !Object.prototype.hasOwnProperty.call(cuentas, forma.cuenta)) {
    avisar(`fallback_agy: la cuenta "${forma.cuenta}" no está en motores.cuentas; queda sin fallback`);
    return;
  }
  config.fallbackAgy = v;
}

/**
 * FEAT-205 — `fallback_agy_roles`: el respaldo de cada rol (`{ rol: destino | null }`), con el global
 * (`fallback_agy`) como valor por defecto. Solo global, por la misma razón que `fallback_agy`. La carga es tolerante:
 * una entrada que no vale se ignora con un aviso y el resto sigue (la escritura es estricta). Va después de
 * `aplicarMotores`, que trae las cuentas.
 */
function aplicarFallbackRoles(config, parsed, { global = true, stderr = process.stderr } = {}) {
  if (!Object.prototype.hasOwnProperty.call(parsed, 'fallback_agy_roles')) return;
  const avisar = (texto) => {
    config.avisos.push(texto);
    try { stderr.write(`[antigravity-mcp] ${texto}
`); } catch {}
  };
  if (!global) {
    avisar('fallback_agy_roles solo se lee de la configuración global (~/.claude/antigravity.json); la del proyecto se ignora');
    return;
  }
  config.fallbackAgyRoles = {};
  const cuentas = Object.keys((config.motores && config.motores.cuentas) || {});
  // FEAT-206 — Con los roles ya cargados: claude a claude se conserva con un aviso (no rige).
  const r = validarMapaRespaldos(parsed.fallback_agy_roles, cuentas, { roles: (config.motores && config.motores.roles) || {} });
  if (!r.ok) { avisar(`${r.motivo}; se ignora`); return; }
  for (const a of r.avisos) avisar(a);
  config.fallbackAgyRoles = r.mapa;
}

// FEAT-135 / FEAT-194 — `background_toasts`: qué avisos de fondo muestra el mod. "all"
// (por defecto), "none" o una lista ("cuota,mensajes" o ["cuota", "mensajes"]).
// Sin `lotes` (BE-185, 3.0.0) ni `fanout` (BE-192, 4.0.0).
const TIPOS_AVISOS_FONDO = ['cuota', 'mensajes', 'informes'];
/** Los tipos que existieron y se retiraron: al leer se quitan sin invalidar la lista. */
const TIPOS_AVISOS_RETIRADOS = ['lotes', 'fanout'];
const RETIRO_DE_AVISO = { lotes: '3.0.0', fanout: '4.0.0' };

/** El primer aviso retirado de un pedido de escritura, con su motivo, o `null`. */
function avisoRetirado(v) {
  const t = (Array.isArray(v) ? v : String(v ?? '').split(',')).map((x) => String(x).trim()).find((x) => TIPOS_AVISOS_RETIRADOS.includes(x));
  return t ? `El aviso de fondo "${t}" se retiró en ${RETIRO_DE_AVISO[t]}: quedan ${TIPOS_AVISOS_FONDO.join(', ')}.` : null;
}

/**
 * Las claves que existieron: al leer se ignoran (un archivo viejo no rompe nada) y al escribir se rechazan con esto, en
 * `set_config` y en `POST /api/v2/ajustes`. BE-185 y BE-192.
 */
const CLAVES_RETIRADAS = Object.freeze({
  readonly_isolation: 'se retiró en 3.0.0: el contenedor de solo lectura ya no existe y agy corre siempre en el host.',
  orquestacion_modo: 'se retiró en 4.0.0: ya no se orquesta la consola desde una sesión.',
  fanout_statusline: 'se retiró en 4.0.0, con fanout.',
  fanout_control: 'se retiró en 4.0.0, con fanout.',
  fanout_stop_check_interval_ms: 'se retiró en 4.0.0, con fanout.',
  fanout_progress_log: 'se retiró en 4.0.0, con fanout.'
});

/**
 * La lista de tipos, o `null` si el valor no se entiende.
 *
 * BE-185 (ronda 1, F4; ronda 2, F2) — `{ filtrar: true }` es solo para LEER lo guardado: los tipos retirados (el
 * `lotes` de antes de 3.0.0) se quitan en lugar de descartar la lista entera, así el usuario no pierde los avisos que
 * había apagado; si no queda ninguno, vale como "none". Cualquier otro desconocido sigue invalidando la lista (rigen
 * todos), como antes: un valor roto no apaga nada. Al ESCRIBIR se llama sin la opción y todo desconocido, `lotes`
 * incluido, es un error: un "mensaje" mal escrito no apaga todos los avisos en silencio.
 */
function tiposAvisosFondo(valor, { filtrar = false } = {}) {
  if (valor === 'all') return [...TIPOS_AVISOS_FONDO];
  if (valor === 'none') return [];
  const lista = Array.isArray(valor) ? valor : typeof valor === 'string' ? valor.split(',') : null;
  if (!lista) return null;
  const crudos = lista.map((x) => String(x).trim()).filter(Boolean);
  if (!crudos.length) return null;
  const tipos = filtrar ? crudos.filter((x) => !TIPOS_AVISOS_RETIRADOS.includes(x)) : crudos;
  if (tipos.some((x) => !TIPOS_AVISOS_FONDO.includes(x))) return null;
  return [...new Set(tipos)];
}

// FEAT-159 — `timeout_minutes`: entero de 1 a 120. Antes valía cualquier cosa
// no falsa (un "15" de texto llegaba a la aritmética del timeout).
const TIMEOUT_MAX = 120;
const timeoutValido = (v) => Number.isInteger(v) && v >= 1 && v <= TIMEOUT_MAX;

function aplicarTimeout(config, parsed) {
  if (parsed.timeout_minutes === undefined || parsed.timeout_minutes === null) return;
  if (timeoutValido(parsed.timeout_minutes)) config.defaultTimeoutMinutes = parsed.timeout_minutes;
  else config.avisos.push(`timeout_minutes = ${JSON.stringify(parsed.timeout_minutes)} se ignora: tiene que ser un entero de 1 a ${TIMEOUT_MAX}`);
}

/**
 * FEAT-169 — `sesiones_claude`: qué carpetas ofrece `/claude` además de las de
 * confianza de cada cuenta, cuáles oculta, con qué cuenta y modo abre cada una
 * y cuántas sesiones remotas corren a la vez. Solo de la config global: un repo
 * clonado no agrega rutas a la lista ni elige el login. Se valida por entrada:
 * una carpeta mal escrita no tira abajo `ocultos`, que volvería a mostrar lo
 * que el usuario escondió. Corre después de `aplicarMotores` (usa sus cuentas).
 */
const MODOS_SPAWN_CLAUDE = Object.freeze(['same-dir', 'worktree']);
const MAX_SESIONES_CLAUDE_DEFECTO = 3;
const MAX_SESIONES_CLAUDE_TOPE = 10;
const CUENTA_PRINCIPAL = 'principal';

function sesionesClaudePorDefecto() {
  return { cuentaPorDefecto: null, maxSesiones: MAX_SESIONES_CLAUDE_DEFECTO, directorios: {}, ocultos: [] };
}

function aplicarSesionesClaude(config, parsed, { global = true, homeDir = '' } = {}) {
  if (!Object.prototype.hasOwnProperty.call(parsed, 'sesiones_claude')) return;
  if (!global) {
    config.avisos.push('sesiones_claude solo se lee de la configuración global (~/.claude/antigravity.json); la del proyecto se ignora');
    return;
  }
  const crudo = parsed.sesiones_claude;
  const salida = sesionesClaudePorDefecto();
  config.sesionesClaude = salida;
  if (!crudo || typeof crudo !== 'object' || Array.isArray(crudo)) {
    config.avisos.push('sesiones_claude tiene que ser un objeto; se ignora');
    return;
  }
  const cuentas = (config.motores && config.motores.cuentas) || {};
  if (Object.prototype.hasOwnProperty.call(cuentas, CUENTA_PRINCIPAL)) {
    config.avisos.push('motores.cuentas tiene una cuenta "principal": en sesiones_claude ese nombre es siempre ~/.claude');
  }
  const cuentaValida = (c) => c === CUENTA_PRINCIPAL || (typeof c === 'string' && roles.RE_CUENTA.test(c) && Object.prototype.hasOwnProperty.call(cuentas, c));
  const ruta = (r) => {
    if (typeof r !== 'string' || !r.trim() || /[\x00-\x1f]/.test(r)) return null;
    const t = r.trim();
    if (!path.isAbsolute(t) && t !== '~' && !/^~[\\/]/.test(t)) return null;
    return roles.expandirRuta(t, homeDir);
  };

  if (crudo.cuenta_por_defecto !== undefined && crudo.cuenta_por_defecto !== null) {
    if (cuentaValida(crudo.cuenta_por_defecto)) salida.cuentaPorDefecto = crudo.cuenta_por_defecto;
    else config.avisos.push(`sesiones_claude.cuenta_por_defecto "${crudo.cuenta_por_defecto}" no es principal ni una cuenta de motores.cuentas; se ignora`);
  }
  if (crudo.max_sesiones !== undefined) {
    const n = crudo.max_sesiones;
    if (Number.isInteger(n) && n >= 1 && n <= MAX_SESIONES_CLAUDE_TOPE) salida.maxSesiones = n;
    else config.avisos.push(`sesiones_claude.max_sesiones = ${JSON.stringify(n)} se ignora: tiene que ser un entero de 1 a ${MAX_SESIONES_CLAUDE_TOPE}`);
  }
  if (crudo.directorios !== undefined) {
    const dirs = crudo.directorios;
    if (!dirs || typeof dirs !== 'object' || Array.isArray(dirs)) {
      config.avisos.push('sesiones_claude.directorios tiene que ser un objeto { "<ruta>": { modo, cuenta } }; se ignora');
    } else {
      for (const [clave, meta] of Object.entries(dirs)) {
        const resuelta = ruta(clave);
        if (!resuelta) { config.avisos.push(`sesiones_claude.directorios: "${clave}" no es una ruta absoluta; se ignora`); continue; }
        const m = meta === null || meta === undefined ? {} : meta;
        if (typeof m !== 'object' || Array.isArray(m)) { config.avisos.push(`sesiones_claude.directorios["${clave}"] tiene que ser un objeto; se ignora`); continue; }
        if (m.modo !== undefined && !MODOS_SPAWN_CLAUDE.includes(m.modo)) {
          config.avisos.push(`sesiones_claude.directorios["${clave}"].modo "${m.modo}" no es ${MODOS_SPAWN_CLAUDE.join(' ni ')}; se ignora la entrada`);
          continue;
        }
        if (m.cuenta !== undefined && !cuentaValida(m.cuenta)) {
          config.avisos.push(`sesiones_claude.directorios["${clave}"].cuenta "${m.cuenta}" no es principal ni una cuenta de motores.cuentas; se ignora la entrada`);
          continue;
        }
        salida.directorios[resuelta] = { modo: m.modo || null, cuenta: m.cuenta || null };
      }
    }
  }
  if (crudo.ocultos !== undefined) {
    if (!Array.isArray(crudo.ocultos)) {
      config.avisos.push('sesiones_claude.ocultos tiene que ser una lista de rutas; se ignora');
    } else {
      for (const r of crudo.ocultos) {
        const resuelta = ruta(r);
        if (resuelta) salida.ocultos.push(resuelta);
        else config.avisos.push(`sesiones_claude.ocultos: ${JSON.stringify(r)} no es una ruta absoluta; se ignora`);
      }
    }
  }
}

/**
 * FEAT-210 — `imagenes`: solo de la config global. Un repo clonado no enciende un proveedor remoto ni apunta a un flujo
 * de ComfyUI. Lo inválido cae a su valor por defecto, con aviso.
 */
function aplicarImagenes(config, parsed, { global = true } = {}) {
  if (!Object.prototype.hasOwnProperty.call(parsed, 'imagenes')) return;
  if (!global) {
    config.avisos.push('imagenes solo se lee de la configuración global (~/.claude/antigravity.json); la del proyecto se ignora');
    return;
  }
  const r = require('./ajustes-imagenes.js').leerSeccion(parsed);
  config.imagenes = r.imagenes;
  config.avisos.push(...r.avisos);
}

function loadConfig(cwd = process.cwd()) {
  const config = {
    defaultModel: process.env.AGY_MODEL || null,
    defaultEffort: process.env.AGY_EFFORT || null,
    defaultTimeoutMinutes: parseInt(process.env.AGY_TIMEOUT_MINUTES, 10) || 15,
    voiceboxUrl: process.env.VOICEBOX_URL || null,
    voiceboxPort: parseInt(process.env.VOICEBOX_PORT, 10) || null,
    ...vb.CONFIG_POR_DEFECTO,
    fanoutStatuslineDelegate: null,
    // FEAT-135 — Los avisos de fondo del mod (toasts).
    backgroundToasts: [...TIPOS_AVISOS_FONDO],
    permissions: {
      allow: ['read', 'edit', 'commands', 'network'],
      deny: [],
      deny_paths: [...DENY_PATHS_DE_FABRICA],
      // BE-032 — Complemento de las reglas: matar procesos por nombre se lleva lo ajeno.
      deny_commands: ['git push*', 'git reset --hard*', 'npm publish*', 'rm -rf /*', ...DENY_MATAR_POR_NOMBRE],
      sandbox: false
    },
    motores: {},
    // FEAT-097 — `"claude@<cuenta>"` activa el fallback cuando agy no puede. Solo global.
    fallbackAgy: null,
    // FEAT-205 — El respaldo de cada rol; sin la clave, todos heredan el global. Solo global.
    fallbackAgyRoles: {},
    // FEAT-133 — `identidad_sesion` cruda, solo de la config global. La valida
    // quien la usa (`identidad-sesion.js`), igual que el statusline.
    identidadSesion: null,
    // FEAT-194 — Despertar automático para recoger informes del modo manual. Solo global.
    agyAutoRecoger: false,
    // FEAT-268 S4 — Dentro de agy, plan, review y audit por OpenCode Go. Apagado; solo global.
    agyMotoresEnAgy: false,
    // FEAT-228 — Al cerrar un hilo, el alma deja una nota para el siguiente. Prendido por defecto; solo global.
    almasTraspaso: true,
    // FEAT-269 — La respuesta de un alma mientras se escribe: en vivo por Go y como borrador en Telegram. Prendido; solo global.
    almasEnVivo: true,
    // FEAT-269 S4 — Títulos y tablas en las respuestas de los trabajos por Telegram. Prendido; solo global.
    telegramEnriquecido: true,
    // FEAT-277 — El aviso por Telegram de los bots que esperan a KeePassXC. Solo `false` lo apaga.
    telegramAvisoKeepassxc: true,
    // FEAT-275 — Cuántas veces seguidas un alma le contesta a otra en la mesa, sin que hable el usuario. 0: nunca; solo global.
    telegramMesaVueltas: 3,
    // FEAT-259 — Las corridas automáticas de audit, review y plan van al historial del proyecto. Prendido; solo global.
    historialMotores: true,
    // FEAT-261 — Dentro de un pane de Lagrange Terminal, le avisa lo que corre más de 3 s. Prendido; solo global.
    avisoTerminal: true,
    // FEAT-240 — A dónde sale la web de las almas: null (DeepSeek), 'agy' o 'apagada'; el tope diario de agy. Solo global.
    almasWeb: null,
    almasWebTope: 20,
    almasWebApagadaPor: null,
    // FEAT-242 — Las herramientas de las almas: null (en texto) o 'nativas', y las que no se ofrecen. Solo global.
    almasHerramientas: null,
    almasHerramientasFuera: [],
    // FEAT-245 D3 — Que el alma agende avisos que se repiten. Prendido por defecto (solo `false` lo apaga); solo global.
    almasAvisosRepetidos: true,
    // FEAT-251 — Avisos con tarea: la del alma (prendida; solo `false` la apaga) y si el turno de uno con tarea puede
    // encargar (apagada; solo `true` la prende: gasta cupo sin el usuario delante). Solo global.
    almasAvisosTarea: true,
    almasAvisosEncargan: false,
    // FEAT-252 D10 — Los encargos que proponen cambios (apagados; solo `true` los prende) y su revisión por otro modelo
    // (prendida; solo `false` la apaga). Solo global.
    almasEncargosCambios: false,
    almasEncargosRevision: true,
    // FEAT-249 — Los encargos de las almas: la casilla, las carpetas habilitadas (`[{ nombre, ruta }]`), el tope por día,
    // si el alma cuenta el resultado y el respaldo (`deepseek`, `opencode-go` o null). Solo global.
    almasEncargos: true,
    almasEncargosCarpetas: [],
    almasEncargosPorDia: 5,
    almasEncargosEntrega: true,
    almasEncargosRespaldo: null,
    // FEAT-249 (E3) — Los `deny_paths` de la config global más los de fábrica: los de un encargo. Un repo no los afloja.
    denyPathsGlobales: [...DENY_PATHS_DE_FABRICA],
    // FEAT-169 — Las sesiones remotas de `/claude`. Solo global.
    sesionesClaude: sesionesClaudePorDefecto(),
    // FEAT-210 — Las imágenes de las almas, normalizadas. Solo global.
    imagenes: require('./ajustes-imagenes.js').defectos(),
    // FEAT-072 — Lo que se ignoró de la configuración, para mostrarlo.
    avisos: [],
    configFile: null
  };

  const homeDir = process.env.HOME || process.env.USERPROFILE || '';
  const globalPath = rutaGlobal.rutaConfigGlobal(homeDir);
  // FEAT-247 (D3, D7) — El catálogo de Go del disco, antes de validar los roles: así un rol con un modelo del catálogo se
  // sigue validando al reiniciar sin red. Una vez por proceso (con uno ya conocido no lee nada).
  // R1 F2 — Uno roto vale como ausente, pero queda en stderr (no en `avisos`: un archivo roto se lee y se loguea una vez, hasta que cambie).
  try { require('../motores/catalogo-go.js').cargarSiHaceFalta({ homeDir, log: (l) => process.stderr.write(`${l}\n`) }); } catch {}
  const projectPath = path.join(cwd, '.claude', 'antigravity.json');

  if (fs.existsSync(globalPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(globalPath, 'utf8'));
      if (parsed.model) config.defaultModel = parsed.model;
      if (parsed.effort) config.defaultEffort = parsed.effort;
      aplicarTimeout(config, parsed);
      if (parsed.voicebox_url) config.voiceboxUrl = parsed.voicebox_url;
      if (parsed.voicebox_port) config.voiceboxPort = parsed.voicebox_port;
      if (parsed.fanout_statusline_delegate !== undefined) config.fanoutStatuslineDelegate = parsed.fanout_statusline_delegate;
      // BE-185 — `readonly_isolation` ya no se lee (el contenedor se retiró en 3.0.0); un valor guardado se ignora.
      if (tiposAvisosFondo(parsed.background_toasts, { filtrar: true })) config.backgroundToasts = tiposAvisosFondo(parsed.background_toasts, { filtrar: true });
      if (parsed.permissions) {
        config.permissions = { ...config.permissions, ...parsed.permissions };
      }
      vb.aplicarClavesVoicebox(config, parsed);
      aplicarMotores(config, parsed);
      aplicarFallback(config, parsed);
      aplicarFallbackRoles(config, parsed);
      aplicarIdentidad(config, parsed);
      aplicarSesionesClaude(config, parsed, { homeDir });
      aplicarAutoRecoger(config, parsed);
      aplicarMotoresEnAgy(config, parsed);
      aplicarTraspaso(config, parsed);
      aplicarBooleanoDeAlmas(config, parsed, 'almas_en_vivo', 'almasEnVivo'); // FEAT-269
      aplicarBooleanoDeAlmas(config, parsed, 'telegram_enriquecido', 'telegramEnriquecido'); // FEAT-269 S4: mismo patrón
      aplicarBooleanoDeAlmas(config, parsed, 'telegram_aviso_keepassxc', 'telegramAvisoKeepassxc'); // FEAT-277
      aplicarVueltasDeMesa(config, parsed); // FEAT-275
      aplicarBooleanoDeAlmas(config, parsed, 'almas_avisos_repetidos', 'almasAvisosRepetidos');
      aplicarBooleanoDeAlmas(config, parsed, 'almas_avisos_tarea', 'almasAvisosTarea');
      aplicarBooleanoDeAlmas(config, parsed, 'almas_avisos_encargan', 'almasAvisosEncargan');
      aplicarBooleanoDeAlmas(config, parsed, 'almas_encargos_cambios', 'almasEncargosCambios');
      aplicarBooleanoDeAlmas(config, parsed, 'almas_encargos_revision', 'almasEncargosRevision');
      aplicarBooleanoDeAlmas(config, parsed, 'historial_motores', 'historialMotores'); // FEAT-259: mismo patrón
      aplicarBooleanoDeAlmas(config, parsed, 'aviso_terminal', 'avisoTerminal'); // FEAT-261
      aplicarEncargos(config, parsed);
      aplicarAlmasWeb(config, parsed);
      aplicarImagenes(config, parsed);
      config.configFile = globalPath;
    } catch {}
  }

  if (fs.existsSync(projectPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(projectPath, 'utf8'));
      if (parsed.model) config.defaultModel = parsed.model;
      if (parsed.effort) config.defaultEffort = parsed.effort;
      aplicarTimeout(config, parsed);
      if (parsed.voicebox_url) config.voiceboxUrl = parsed.voicebox_url;
      if (parsed.voicebox_port) config.voiceboxPort = parsed.voicebox_port;
      if (parsed.fanout_statusline_delegate !== undefined) config.fanoutStatuslineDelegate = parsed.fanout_statusline_delegate;
      // BE-185 — `readonly_isolation` ya no se lee (el contenedor se retiró en 3.0.0); un valor guardado se ignora.
      if (tiposAvisosFondo(parsed.background_toasts, { filtrar: true })) config.backgroundToasts = tiposAvisosFondo(parsed.background_toasts, { filtrar: true });
      if (parsed.permissions) {
        config.permissions = { ...config.permissions, ...parsed.permissions };
      }
      vb.aplicarClavesVoicebox(config, parsed);
      aplicarMotores(config, parsed, { global: false });
      aplicarFallback(config, parsed, { global: false });
      aplicarFallbackRoles(config, parsed, { global: false });
      aplicarIdentidad(config, parsed, { global: false });
      aplicarSesionesClaude(config, parsed, { global: false });
      aplicarAutoRecoger(config, parsed, { global: false });
      aplicarMotoresEnAgy(config, parsed, { global: false });
      aplicarTraspaso(config, parsed, { global: false });
      aplicarBooleanoDeAlmas(config, parsed, 'almas_en_vivo', 'almasEnVivo', { global: false }); // FEAT-269
      aplicarBooleanoDeAlmas(config, parsed, 'telegram_enriquecido', 'telegramEnriquecido', { global: false });
      aplicarBooleanoDeAlmas(config, parsed, 'telegram_aviso_keepassxc', 'telegramAvisoKeepassxc', { global: false });
      aplicarVueltasDeMesa(config, parsed, { global: false });
      aplicarBooleanoDeAlmas(config, parsed, 'almas_avisos_repetidos', 'almasAvisosRepetidos', { global: false });
      aplicarBooleanoDeAlmas(config, parsed, 'almas_avisos_tarea', 'almasAvisosTarea', { global: false });
      aplicarBooleanoDeAlmas(config, parsed, 'almas_avisos_encargan', 'almasAvisosEncargan', { global: false });
      aplicarBooleanoDeAlmas(config, parsed, 'almas_encargos_cambios', 'almasEncargosCambios', { global: false });
      aplicarBooleanoDeAlmas(config, parsed, 'almas_encargos_revision', 'almasEncargosRevision', { global: false });
      aplicarBooleanoDeAlmas(config, parsed, 'historial_motores', 'historialMotores', { global: false });
      aplicarBooleanoDeAlmas(config, parsed, 'aviso_terminal', 'avisoTerminal', { global: false });
      aplicarEncargos(config, parsed, { global: false });
      aplicarAlmasWeb(config, parsed, { global: false });
      aplicarImagenes(config, parsed, { global: false });
      config.configFile = projectPath;
    } catch {}
  }

  bajarEsfuerzoSoloAPedido(config);
  return config;
}

/**
 * FEAT-190 — `xhigh` (y `max`) nunca es el esfuerzo por defecto: solo a pedido
 * explícito en la llamada. Set_config y Ajustes ya no lo dejan guardar; esto
 * cubre la edición a mano y `AGY_EFFORT`. Se descarta con aviso y rige el
 * implícito del modelo (`medium` en Hydrogen).
 */
function bajarEsfuerzoSoloAPedido(config) {
  const e = config.defaultEffort ? String(config.defaultEffort).toLowerCase() : null;
  if (!e || !SOLO_A_PEDIDO.includes(e)) return;
  config.avisos.push(`effort "${config.defaultEffort}" no puede ser el esfuerzo por defecto (solo a pedido explícito en la llamada); se ignora y rige el del modelo`);
  config.defaultEffort = null;
}

/**
 * FEAT-133 — `identidad_sesion`: quién es cada cuenta y con qué voz habla. Solo
 * de la config global, como `motores.cuentas`: un repositorio clonado no decide
 * con qué voz habla una cuenta.
 */
function aplicarIdentidad(config, parsed, { global = true } = {}) {
  if (!Object.prototype.hasOwnProperty.call(parsed, 'identidad_sesion')) return;
  if (!global) {
    config.avisos.push('identidad_sesion solo se lee de la configuración global (~/.claude/antigravity.json); la del proyecto se ignora');
    return;
  }
  const v = parsed.identidad_sesion;
  config.identidadSesion = v && typeof v === 'object' && !Array.isArray(v) ? v : null;
}

/** FEAT-194 — `agy_auto_recoger`: booleano opt-in solo global (fail-closed a false). */
function aplicarAutoRecoger(config, parsed, { global = true } = {}) {
  if (!Object.prototype.hasOwnProperty.call(parsed, 'agy_auto_recoger')) return;
  if (!global) {
    config.avisos.push('agy_auto_recoger solo se lee de la configuración global (~/.claude/antigravity.json); la del proyecto se ignora');
    return;
  }
  if (typeof parsed.agy_auto_recoger === 'boolean') config.agyAutoRecoger = parsed.agy_auto_recoger;
  else config.avisos.push(`agy_auto_recoger = ${JSON.stringify(parsed.agy_auto_recoger)} se ignora: tiene que ser booleano`);
}

/** FEAT-268 S4 — `agy_motores_en_agy`: booleano solo global, apagado por defecto (solo `true` lo prende). */
function aplicarMotoresEnAgy(config, parsed, { global = true } = {}) {
  if (!Object.prototype.hasOwnProperty.call(parsed, 'agy_motores_en_agy')) return;
  if (!global) {
    config.avisos.push('agy_motores_en_agy solo se lee de la configuración global (~/.claude/antigravity.json); la del proyecto se ignora');
    return;
  }
  if (typeof parsed.agy_motores_en_agy === 'boolean') config.agyMotoresEnAgy = parsed.agy_motores_en_agy;
  else config.avisos.push(`agy_motores_en_agy = ${JSON.stringify(parsed.agy_motores_en_agy)} se ignora: tiene que ser booleano`);
}

/** FEAT-228 — `almas_traspaso`: booleano solo global, prendido por defecto (solo `false` lo apaga). */
function aplicarTraspaso(config, parsed, { global = true } = {}) {
  if (!Object.prototype.hasOwnProperty.call(parsed, 'almas_traspaso')) return;
  if (!global) {
    config.avisos.push('almas_traspaso solo se lee de la configuración global (~/.claude/antigravity.json); la del proyecto se ignora');
    return;
  }
  if (typeof parsed.almas_traspaso === 'boolean') config.almasTraspaso = parsed.almas_traspaso;
  else config.avisos.push(`almas_traspaso = ${JSON.stringify(parsed.almas_traspaso)} se ignora: tiene que ser booleano`);
}

/** FEAT-245 D3 — Un booleano de las almas, solo global y prendido por defecto (solo `false` lo apaga), como `almas_traspaso`. */
function aplicarBooleanoDeAlmas(config, parsed, clave, campo, { global = true } = {}) {
  if (!Object.prototype.hasOwnProperty.call(parsed, clave)) return;
  if (!global) {
    config.avisos.push(`${clave} solo se lee de la configuración global (~/.claude/antigravity.json); la del proyecto se ignora`);
    return;
  }
  if (typeof parsed[clave] === 'boolean') config[campo] = parsed[clave];
  else config.avisos.push(`${clave} = ${JSON.stringify(parsed[clave])} se ignora: tiene que ser booleano`);
}

/** FEAT-275 — `telegram_mesa_vueltas`: un entero de 0 a 6, solo de la configuración global. */
function aplicarVueltasDeMesa(config, parsed, { global = true } = {}) {
  const clave = 'telegram_mesa_vueltas';
  if (!Object.prototype.hasOwnProperty.call(parsed, clave)) return;
  const v = parsed[clave];
  if (!global) config.avisos.push(`${clave} solo se lee de la configuración global (~/.claude/antigravity.json); la del proyecto se ignora`);
  else if (Number.isInteger(v) && v >= 0 && v <= 6) config.telegramMesaVueltas = v;
  else config.avisos.push(`${clave} = ${JSON.stringify(v)} se ignora: tiene que ser un entero de 0 a 6`);
}

/**
 * FEAT-249 — Las claves de los encargos (solo globales) y los `deny_paths` de un encargo: los globales unidos a los de
 * fábrica (E3). Que la ruta exista y sea un repo se mira al guardar y al correr, no acá.
 */
function aplicarEncargos(config, parsed, { global = true } = {}) {
  const claves = ['almas_encargos', 'almas_encargos_carpetas', 'almas_encargos_por_dia', 'almas_encargos_entrega', 'almas_encargos_respaldo'].filter((k) => Object.prototype.hasOwnProperty.call(parsed, k));
  if (!global) {
    for (const k of claves) config.avisos.push(`${k} solo se lee de la configuración global (~/.claude/antigravity.json); la del proyecto se ignora`);
    return;
  }
  const dp = parsed.permissions && Array.isArray(parsed.permissions.deny_paths) ? parsed.permissions.deny_paths.filter((p) => typeof p === 'string' && p.trim()) : [];
  config.denyPathsGlobales = [...new Set([...DENY_PATHS_DE_FABRICA, ...dp])];
  aplicarBooleanoDeAlmas(config, parsed, 'almas_encargos', 'almasEncargos');
  aplicarBooleanoDeAlmas(config, parsed, 'almas_encargos_entrega', 'almasEncargosEntrega');
  const enc = require('./encargos-config.js');
  if (Object.prototype.hasOwnProperty.call(parsed, 'almas_encargos_carpetas')) {
    const r = enc.normalizarCarpetas(parsed.almas_encargos_carpetas);
    if (r.ok) config.almasEncargosCarpetas = r.carpetas;
    else config.avisos.push(`almas_encargos_carpetas se ignora: ${r.motivo}`);
  }
  if (Object.prototype.hasOwnProperty.call(parsed, 'almas_encargos_por_dia')) {
    if (enc.porDiaValido(parsed.almas_encargos_por_dia)) config.almasEncargosPorDia = parsed.almas_encargos_por_dia;
    else config.avisos.push(`almas_encargos_por_dia = ${JSON.stringify(parsed.almas_encargos_por_dia)} se ignora (de 1 a 20)`);
  }
  if (Object.prototype.hasOwnProperty.call(parsed, 'almas_encargos_respaldo')) {
    if (enc.RESPALDOS.includes(parsed.almas_encargos_respaldo) || parsed.almas_encargos_respaldo === null) config.almasEncargosRespaldo = parsed.almas_encargos_respaldo;
    else config.avisos.push(`almas_encargos_respaldo = ${JSON.stringify(parsed.almas_encargos_respaldo)} se ignora (deepseek, opencode-go o null)`);
  }
}

/** FEAT-240 D1, FEAT-242 D1 — `almas_web`, su tope y su nota, y `almas_herramientas` con las apagadas: solo globales, normalizadas por `web-config.js`. */
function aplicarAlmasWeb(config, parsed, { global = true } = {}) {
  const claves = ['almas_web', 'almas_web_tope', 'almas_web_apagada_por', 'almas_herramientas', 'almas_herramientas_fuera'].filter((k) => Object.prototype.hasOwnProperty.call(parsed, k));
  if (!claves.length) return;
  if (!global) {
    config.avisos.push(`${claves.join(', ')} solo se lee de la configuración global (~/.claude/antigravity.json); la del proyecto se ignora`);
    return;
  }
  const r = require('../almas/web-config.js').desdeDatos(parsed);
  config.almasWeb = r.almasWeb;
  config.almasWebTope = r.tope;
  config.almasWebApagadaPor = r.apagadaPor;
  config.almasHerramientas = r.herramientas;
  config.almasHerramientasFuera = r.fuera;
  config.avisos.push(...r.avisos);
}

module.exports = {
  MODOS_SPAWN_CLAUDE, MAX_SESIONES_CLAUDE_TOPE, CUENTA_PRINCIPAL, aplicarSesionesClaude,
  CLAVES_RETIRADAS, loadConfig, aplicarFallback, aplicarFallbackRoles, aplicarIdentidad, tiposAvisosFondo, TIPOS_AVISOS_FONDO, TIPOS_AVISOS_RETIRADOS, avisoRetirado, timeoutValido, TIMEOUT_MAX };
