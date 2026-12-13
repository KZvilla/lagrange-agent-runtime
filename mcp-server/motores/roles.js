/**
 * FEAT-072 — Validación de `motores` en `~/.claude/antigravity.json`:
 *
 *   "motores": {
 *     "roles": { "alma": { "motor": "claude", "modelo": "sonnet", "esfuerzo": "medium" }, … },
 *     "claude": { "bin": null, "freno_cuota_5h": null },
 *     "cuentas": { "trabajo": { "configDir": "~/.claude-work" } }
 *   }
 *
 * Sin más dependencia que `niveles.js` (una hoja), para que `lib/config.js` y
 * `saveConfig` validen igual sin cargar los motores. `test/motores-claude.test.js` fija que `MODELO_OBLIGATORIO`
 * coincide con lo que declara cada motor.
 *
 * FEAT-085 — Una cuenta de Claude es una carpeta (`CLAUDE_CONFIG_DIR`) donde el
 * usuario hizo el login con el binario oficial. Lagrange guarda solo la ruta:
 * nunca un token, y el esquema rechaza cualquier campo que no sea `configDir`.
 * La cuenta es del rol: nunca se cambia de cuenta porque otra se quedó sin
 * cuota (un rol frenado se frena). Eso roza los términos de uso.
 */

const os = require('node:os');
const path = require('node:path');
const { COMPLETO, SOLO_A_PEDIDO, nivelesPara, modeloBloqueado } = require('./niveles.js');
const { ROLES_INTENCION, ROLES_DE_LECTURA, faltaParaRol } = require('./capacidades.js');

// FEAT-202 S0 — Los roles por intención (`audit`, `run`, `texto`…) se suman a los de siempre. Todavía nadie los usa:
// se validan y se guardan, y las herramientas los leen desde S3.
const ROLES_BASE = Object.freeze(['alma', 'consolidar', ...Object.keys(ROLES_INTENCION)]);
const MODELO_OBLIGATORIO = Object.freeze({ antigravity: false, claude: true, deepseek: true, 'opencode-go': true });
const ESFUERZOS = COMPLETO;
/**
 * BE-192 — `cast` y `cast:<nombre>`: los agentes persistidos se retiraron en 4.0.0. En una config de antes siguen
 * escritos. Se apartan al validar (`retirados`), no rigen, y quien escribe los deja como estaban: así editar otro rol
 * no falla ni borra la elección del usuario.
 */
const RE_RETIRADO = /^cast(:|$)/;
const esRolRetirado = (rol) => typeof rol === 'string' && RE_RETIRADO.test(rol);
const textoRolRetirado = (rol) => `el rol "${String(rol).slice(0, 80)}" se retiró en 4.0.0, con los agentes persistidos`;

/** Separa una tabla por rol (`motores.roles`, `fallback_agy_roles`): `{ vigentes, retirados }`. */
function apartarRetirados(tabla) {
  const vigentes = {};
  const retirados = {};
  for (const [rol, v] of Object.entries(tabla && typeof tabla === 'object' && !Array.isArray(tabla) ? tabla : {})) {
    (esRolRetirado(rol) ? retirados : vigentes)[rol] = v;
  }
  return { vigentes, retirados };
}

/** El rol retirado de `pedida` que no estaba así en `guardada`, o `null`: releer y reescribir la tabla entera no es pedir uno. */
function retiradoPedido(pedida, guardada) {
  const antes = apartarRetirados(guardada).retirados;
  return Object.entries(apartarRetirados(pedida).retirados)
    .find(([rol, v]) => JSON.stringify(v) !== JSON.stringify(antes[rol]))?.[0] ?? null;
}

// FEAT-075 — La misma forma que `CLAVE_VALIDA` de `almas/rutas.js` (no se
// importa para que este módulo siga siendo hoja; un test fija que coinciden).
const RE_ALMA = /^alma:[a-z0-9][a-z0-9-]{0,63}$/;
// FEAT-079 — La consolidación de la charla de voz por alma, con la misma clave.
const RE_CONSOLIDAR = /^consolidar:[a-z0-9][a-z0-9-]{0,63}$/;
const RE_MODELO = /^[A-Za-z0-9][A-Za-z0-9._:\-[\]]{0,79}$/;
// FEAT-085
const RE_CUENTA = /^[a-z0-9][a-z0-9-]{0,31}$/;
const PARECE_CREDENCIAL = /sk-ant-|oauth|token/i;
/** Los motores que admiten `cuenta`: solo claude tiene login por carpeta. */
const CON_CUENTA = new Set(['claude']);

/**
 * FEAT-166 — Motores sin sección `motores.<id>` propia: no tienen nada que
 * configurar (URL, key, modelo y topes son constantes del motor).
 * `MODELO_OBLIGATORIO` hace de lista blanca de secciones en el lector y el
 * escritor, así que se excluyen a mano. FEAT-202 S4 (D5): opencode-go sale de la
 * lista, con una sola clave (`freno_cuota`, `CLAVES_DE_SECCION`); deepseek se
 * queda, porque informa saldo y no hay freno por plata.
 */
const SIN_SECCION = Object.freeze(['deepseek']);
/**
 * FEAT-202 S4 (D5) — Qué claves acepta `motores.<id>`. `freno_cuota` vale en todo motor con cupo por ventanas;
 * `freno_cuota_5h` es su alias de antes, que solo conservan los motores que ya lo tenían.
 */
const CLAVES_DE_SECCION = Object.freeze({
  antigravity: Object.freeze(['freno_cuota', 'freno_cuota_5h']),
  claude: Object.freeze(['bin', 'freno_cuota', 'freno_cuota_5h']),
  // FEAT-247 (D6) — Las dos casillas del catálogo de Go: solo de la config global (como los roles en Go).
  // FEAT-248 (D5, R3 F1) — Y la tercera, «Modelos de otras APIs».
  'opencode-go': Object.freeze(['freno_cuota', 'catalogo_completo', 'modelos_que_entrenan', 'modelos_traducidos'])
});
/** FEAT-247 (D6) — Las casillas de `motores.opencode-go`, booleanas y solo globales. */
const CASILLAS_GO = Object.freeze(['catalogo_completo', 'modelos_que_entrenan', 'modelos_traducidos']);

/**
 * FEAT-247 (D6) — Lo que rige de las dos casillas, de la config ya cargada: «Todos los modelos de Go» prendida salvo
 * `false`; «Modelos que entrenan con lo que les mandás» apagada salvo `true`. FEAT-248 (D5) — «Modelos de otras APIs»
 * prendida salvo `false`.
 */
function ajustesGoDe(config) {
  const s = config && config.motores && config.motores['opencode-go'] && typeof config.motores['opencode-go'] === 'object' ? config.motores['opencode-go'] : {};
  return { catalogoCompleto: s.catalogo_completo !== false, entrenan: s.modelos_que_entrenan === true, traducidos: s.modelos_traducidos !== false };
}
/**
 * Los motores que mandan contenido a un tercero con la key del usuario: solo los elige la config global (un repo
 * clonado no los activa). FEAT-202 — Antes era la misma lista que `SOLO_ALMAS`; ahora qué rol corre cada motor lo
 * deciden sus capacidades (`capacidades.js`), y esta regla queda por su efecto.
 */
const SOLO_GLOBAL = Object.freeze(['deepseek', 'opencode-go']);

function esRolDeAlma(rol) {
  return rol === 'alma' || rol === 'consolidar' || RE_ALMA.test(rol) || RE_CONSOLIDAR.test(rol);
}

function rolValido(rol) {
  return ROLES_BASE.includes(rol) || RE_ALMA.test(rol) || RE_CONSOLIDAR.test(rol);
}

/**
 * FEAT-085 — Índice de hilos, cuota, uso y sondas: el motor solo (`claude`), o
 * el motor y la cuenta (`claude@trabajo`). Sin cuenta, todo queda como antes.
 */
function claveDeCuenta(motor, cuenta = null) {
  return cuenta ? `${motor}@${cuenta}` : motor;
}

/** `~` inicial al home y a absoluta. */
function expandirRuta(ruta, homeDir) {
  const t = ruta.trim();
  const expandida = t === '~' || /^~[\\/]/.test(t) ? path.join(homeDir, t.slice(1)) : t;
  return path.resolve(expandida);
}

function mismaRuta(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * FEAT-085 — `motores.cuentas`. `{ ok: true, cuentas, crudas }` o
 * `{ ok: false, motivo }`, todo o nada. `cuentas` trae `configDir` resuelta
 * (lo que usa el motor); `crudas`, como se escribió (lo que se guarda).
 */
function validarCuentas(cuentas, { homeDir = os.homedir() } = {}) {
  if (cuentas === undefined || cuentas === null) return { ok: true, cuentas: {}, crudas: {} };
  if (typeof cuentas !== 'object' || Array.isArray(cuentas)) return { ok: false, motivo: '`motores.cuentas` tiene que ser un objeto' };
  const salida = {};
  const crudas = {};
  const porDefecto = path.join(homeDir, '.claude');
  for (const [nombre, entrada] of Object.entries(cuentas)) {
    if (!RE_CUENTA.test(nombre)) return { ok: false, motivo: `nombre de cuenta inválido "${nombre}" (minúsculas, dígitos y guiones, hasta 32)` };
    if (!entrada || typeof entrada !== 'object' || Array.isArray(entrada)) return { ok: false, motivo: `la cuenta "${nombre}" no es un objeto` };
    const extra = Object.keys(entrada).filter(k => k !== 'configDir');
    if (extra.length) {
      return { ok: false, motivo: `la cuenta "${nombre}" solo admite \`configDir\` (sobra: ${extra.join(', ')}); Lagrange nunca guarda credenciales` };
    }
    const { configDir } = entrada;
    if (typeof configDir !== 'string' || !configDir.trim()) return { ok: false, motivo: `la cuenta "${nombre}" necesita \`configDir\`` };
    if (PARECE_CREDENCIAL.test(configDir)) return { ok: false, motivo: `el \`configDir\` de "${nombre}" parece una credencial; va la carpeta, nunca el token` };
    const resuelta = expandirRuta(configDir, homeDir);
    if (mismaRuta(resuelta, porDefecto)) return { ok: false, motivo: `la cuenta "${nombre}" apunta a ~/.claude, que es la cuenta por defecto` };
    salida[nombre] = { configDir: resuelta };
    crudas[nombre] = { configDir: configDir.trim() };
  }
  return { ok: true, cuentas: salida, crudas };
}

/**
 * `{ ok: true, roles, avisos, retirados }` o `{ ok: false, motivo }`. Todo o nada para
 * rol, motor y modelo: una sola entrada inválida invalida la sección, y todo
 * queda en `antigravity`.
 *
 * BE-041 — El esfuerzo se contrasta con `nivelesPara(motor, modelo)`. Uno que
 * el modelo no admite (Haiku con esfuerzo, Pro con `medium`):
 *   - `estricto: false` (la carga): se normaliza (sin esfuerzo, o el implícito
 *     de la familia) con un aviso. Un parámetro que el CLI ignora no puede
 *     tirar abajo toda la configuración.
 *   - `estricto: true` (la escritura: `set_config`, la web): se rechaza
 *     con el motivo, sin guardar.
 * Un rol de agy sin modelo no se puede contrastar (agy elige): pasa.
 *
 * FEAT-085 — `cuenta` (opcional, solo claude) se valida en forma en los dos
 * modos. Que exista se comprueba contra `cuentas` (los nombres) cuando llega:
 * lo pasa la escritura. En la carga no se pasa: una cuenta que falta la frena
 * el `preflight` con el motivo, nunca un cambio silencioso de cuenta o motor.
 *
 * BE-192 — `retirados`: las entradas de `cast`, como estaban escritas, en los dos modos. No cuentan para nada más.
 */
function validarRoles(roles, { estricto = false, cuentas = null } = {}) {
  if (roles === undefined || roles === null) return { ok: true, roles: {}, avisos: [], retirados: {} };
  if (typeof roles !== 'object' || Array.isArray(roles)) return { ok: false, motivo: '`motores.roles` tiene que ser un objeto' };
  const { vigentes, retirados } = apartarRetirados(roles);
  const salida = {};
  const avisos = [];
  // FEAT-206 — Un rol de lectura en claude se rechaza desde 2.15.0. En la carga (no estricta) se saca solo esa entrada,
  // con un aviso, para que una config vieja no pierda la tabla entera (todo o nada); la escritura lo rechaza.
  // FEAT-247 (D7, R2 F3) — Lo mismo con un rol de Go cuyo modelo ya no está en la tabla ni en el catálogo conocido: se saca
  // solo ese rol, con aviso, y los demás quedan (antes se perdía la tabla entera). Sin catálogo, `modeloBloqueado` no lo
  // bloquea (entrada provisional) y el rol se conserva. Lo usa también la escritura para lo ya guardado (R3 F3).
  const tabla = estricto ? vigentes : Object.fromEntries(Object.entries(vigentes).filter(([rol, entrada]) => {
    const sacar = ROLES_DE_LECTURA.includes(rol) && entrada && typeof entrada === 'object' && entrada.motor === 'claude';
    if (sacar) avisos.push(`el rol "${rol}": el motor claude no corre la lectura; se ignora esa entrada y ${rol} corre en antigravity`);
    const idoDeGo = !sacar && entrada && typeof entrada === 'object' && entrada.motor === 'opencode-go' && typeof entrada.modelo === 'string'
      && RE_MODELO.test(entrada.modelo) && modeloBloqueado('opencode-go', entrada.modelo, { provisional: true });
    if (idoDeGo) avisos.push(`el rol "${rol}": ${idoDeGo}; se ignora esa entrada`);
    return !sacar && !idoDeGo;
  }));
  for (const [rol, entrada] of Object.entries(tabla)) {
    if (!rolValido(rol)) return { ok: false, motivo: `rol desconocido "${rol}" (válidos: ${ROLES_BASE.join(', ')}, alma:<clave>, consolidar:<clave>)` };
    if (!entrada || typeof entrada !== 'object') return { ok: false, motivo: `el rol "${rol}" no es un objeto` };
    const { motor, modelo = null, esfuerzo = null, cuenta = null } = entrada;
    if (!Object.prototype.hasOwnProperty.call(MODELO_OBLIGATORIO, motor)) {
      return { ok: false, motivo: `el rol "${rol}" pide un motor desconocido "${motor}" (válidos: ${Object.keys(MODELO_OBLIGATORIO).join(', ')})` };
    }
    if (modelo !== null && (typeof modelo !== 'string' || !RE_MODELO.test(modelo))) {
      return { ok: false, motivo: `el rol "${rol}" trae un modelo inválido` };
    }
    // BE-045 — En los dos modos, como un modelo inválido: todo o nada.
    // FEAT-247 (D7) — Al cargar, un modelo de Go sin catálogo conocido no se bloquea (lo corta `disponible` en la corrida).
    const bloqueado = modeloBloqueado(motor, modelo, { provisional: !estricto });
    if (bloqueado) return { ok: false, motivo: `el rol "${rol}": ${bloqueado}` };
    // FEAT-202 S0 — Un motor corre un rol si tiene el perfil (y las capacidades) que el rol pide. Reemplaza a
    // `SOLO_ALMAS`. S2 — En opencode-go, con los perfiles del modelo.
    const falta = faltaParaRol(motor, rol, modelo);
    if (falta) return { ok: false, motivo: `el rol "${rol}": ${falta}` };
    if (MODELO_OBLIGATORIO[motor] && !modelo) {
      return { ok: false, motivo: `el rol "${rol}" usa ${motor}, que exige \`modelo\`` };
    }
    if (cuenta !== null) {
      if (typeof cuenta !== 'string' || !RE_CUENTA.test(cuenta)) return { ok: false, motivo: `el rol "${rol}" trae una cuenta inválida` };
      if (!CON_CUENTA.has(motor)) return { ok: false, motivo: `el rol "${rol}": \`cuenta\` solo aplica al motor claude` };
      if (cuentas && !cuentas.includes(cuenta)) {
        return { ok: false, motivo: `el rol "${rol}" usa la cuenta "${cuenta}", que no está en \`motores.cuentas\`` };
      }
    }
    if (esfuerzo !== null && !ESFUERZOS.includes(String(esfuerzo).toLowerCase())) {
      return { ok: false, motivo: `el rol "${rol}" trae un esfuerzo inválido "${esfuerzo}" (válidos: ${ESFUERZOS.join(', ')})` };
    }
    let nivel = esfuerzo === null ? null : String(esfuerzo).toLowerCase();
    if (nivel !== null && modelo) {
      const n = nivelesPara(motor, modelo);
      if (!n.admite || !n.niveles.includes(nivel)) {
        const motivo = n.admite
          ? `el rol "${rol}": ${modelo} no admite el esfuerzo "${nivel}" (admite: ${n.niveles.join(', ')})`
          : `el rol "${rol}": ${modelo} no admite esfuerzo`;
        if (estricto) return { ok: false, motivo };
        nivel = n.admite ? n.implicito : null;
        avisos.push(`${motivo}; se usa ${nivel ? `"${nivel}"` : 'sin esfuerzo'}`);
      }
    }
    // FEAT-190 — En agy, xhigh/max solo a pedido explícito: un rol es un default. También sin
    // `modelo` ("el de agy").
    if (nivel !== null && motor === 'antigravity' && SOLO_A_PEDIDO.includes(nivel)) {
      const motivo = `el rol "${rol}": el esfuerzo "${nivel}" solo se usa a pedido explícito, no como default`;
      if (estricto) return { ok: false, motivo };
      const n = modelo ? nivelesPara(motor, modelo) : null;
      nivel = n && n.admite ? n.implicito : null;
      avisos.push(`${motivo}; se usa ${nivel ? `"${nivel}"` : 'el de agy'}`);
    }
    salida[rol] = { motor, modelo, esfuerzo: nivel };
    if (cuenta !== null) salida[rol].cuenta = cuenta;
  }
  return { ok: true, roles: salida, avisos, retirados };
}

// ---------------------------------------------------------------- FEAT-205: el respaldo por rol

/**
 * FEAT-205 — Qué camino de `respaldo.js` (`CAMINOS`) atiende a un rol si agy no puede, o `null` si el rol no tiene
 * respaldo (`research`, `run`, `imagen`, `voz`, o un rol desconocido). Es el único mapeo: lo usan la carga, la
 * escritura, `respaldo.js` y la vista.
 */
function caminoDeRespaldo(rol) {
  if (typeof rol !== 'string') return null;
  if (rol === 'texto') return 'textos';
  if (rol === 'audit' || rol === 'review' || rol === 'plan') return 'lectura';
  if (rol === 'alma' || RE_ALMA.test(rol)) return 'alma';
  if (rol === 'consolidar' || RE_CONSOLIDAR.test(rol)) return 'consolidar';
  return null;
}

/**
 * FEAT-206 — Suma `antigravity` (agy con su modelo por defecto) en los cuatro caminos. El destino que es el motor del
 * rol no rige (`respaldo.js`, `eleccionDeRespaldo`).
 *
 * FEAT-205 — Los motores destino que de verdad caen en cada camino. No sale de `PERFILES_DE` (que solo da modelo y
 * esfuerzo): la lectura descarta claude (`respaldo.js`, `conFallbackLectura`). Un test la fija
 * contra el runtime.
 */
const DESTINOS_POR_CAMINO = Object.freeze({
  textos: Object.freeze(['claude', 'deepseek', 'opencode-go', 'antigravity']),
  alma: Object.freeze(['claude', 'deepseek', 'opencode-go', 'antigravity']),
  consolidar: Object.freeze(['claude', 'deepseek', 'opencode-go', 'antigravity']),
  lectura: Object.freeze(['deepseek', 'opencode-go', 'antigravity'])
});

/** FEAT-205 — Los motores destino que acepta el respaldo de un rol (`[]` sin respaldo). */
function motoresDeRespaldo(rol) {
  const c = caminoDeRespaldo(rol);
  return c ? DESTINOS_POR_CAMINO[c] : Object.freeze([]);
}

/** FEAT-205 — La regla general de la que hereda un rol (`alma:alya` → `alma`), o `null`. La cadena de `elegir`. */
function generalDeRol(rol) {
  if (typeof rol !== 'string') return null;
  if (RE_ALMA.test(rol)) return 'alma';
  if (RE_CONSOLIDAR.test(rol)) return 'consolidar';
  return null;
}

/** `motores.claude.bin`: una ruta (string no vacío) o `null`. */
function validarBin(bin) {
  if (bin === undefined || bin === null) return { ok: true, bin: null };
  if (typeof bin !== 'string' || !bin.trim()) return { ok: false, motivo: '`motores.claude.bin` tiene que ser una ruta o null' };
  return { ok: true, bin: bin.trim() };
}

module.exports = {
  ROLES_BASE, MODELO_OBLIGATORIO, SIN_SECCION, CLAVES_DE_SECCION, CASILLAS_GO, ajustesGoDe, SOLO_GLOBAL, ESFUERZOS, RE_ALMA, RE_CONSOLIDAR, RE_CUENTA, esRolDeAlma,
  rolValido, validarRoles, validarBin, validarCuentas, claveDeCuenta, mismaRuta, expandirRuta,
  caminoDeRespaldo, DESTINOS_POR_CAMINO, motoresDeRespaldo, generalDeRol,
  esRolRetirado, textoRolRetirado, apartarRetirados, retiradoPedido
};
