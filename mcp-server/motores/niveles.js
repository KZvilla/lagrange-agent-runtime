/**
 * BE-041 — Qué niveles de esfuerzo admite cada modelo, por motor. La fuente
 * única: la usan `lib/cli-compat.js` (agy), `motores/claude.js` y
 * `motores/roles.js`, y la consulta la API v2 (FEAT-075) para
 * ofrecer solo combinaciones válidas.
 *
 * Sin dependencias, para que `lib/config.js` la cargue (vía `roles.js`) sin
 * traer los motores.
 *
 *   nivelesPara(motor, modelo) → { admite, niveles, implicito, conocido }
 *
 * agy (medido con `agy models`, 1.3.4): un Gemini de nombre corto EXIGE
 * `--effort` (Flash: low/medium/high; Pro, ya retirado: low/high); un id
 * sufijado (`-high`), Claude y GPT-OSS lo rechazan; sin modelo, agy elige el
 * de su settings.json y el esfuerzo no se puede saber (BE-015).
 *
 * FEAT-190 (agy 1.5.7, 2026-11-12) — Gemini 4 Hydrogen, sucesor de 3.8 Flash
 * y modelo Gemini por defecto de Lagrange (`MODELO_GEMINI`): low, medium, high
 * y xhigh. Su nombre corto NO exige `--effort`: sin el flag corre en `high`
 * (default de Google), así que Lagrange siempre lo manda, con implícito
 * `medium`. xhigh nunca es un default (`lib/config.js` lo rechaza): solo a
 * pedido explícito. Un id sufijado (`-xhigh` incluido) choca con `--effort`.
 *
 * claude (doc de Claude Code, model-config): Haiku 4.5 no admite esfuerzo (el
 * CLI lo ignora); BE-120 — Haiku 5.5 sí, de low a max con default `medium`, y
 * es a lo que resuelve el alias `haiku` en la API de Anthropic (doc consultada
 * el 2026-10-07; pide Claude Code 2.1.293 o más). Un Haiku fijado anterior a
 * la 5.5 sigue sin esfuerzo; Opus/Sonnet 4.6 van de low a max sin xhigh; el resto, de low
 * a max. El implícito es `null`: sin pedido rige el default del modelo. Un
 * modelo desconocido se trata como el conjunto completo: el CLI baja solo al
 * nivel admitido más alto.
 *
 * BE-045 (doc consultada el 2026-09-25): Opus 5.5 tiene default `medium`, y
 * `opus` resuelve a Opus 5.5 en la API de Anthropic y en las suscripciones (en
 * Foundry, a 4.6; el motor claude no lo soporta). El implícito es informativo:
 * `claude.esfuerzo` no lo manda. Sonnet 4.5 y anteriores no admiten esfuerzo.
 * Fable (`fable`, `best`, `claude-fable-*`) queda fuera: factura créditos de
 * uso tras un consentimiento interactivo que en `claude -p` nadie responde, y
 * no hay sonda headless. Decisión del usuario; no es configurable.
 */

const COMPLETO = ['low', 'medium', 'high', 'xhigh', 'max'];

/** FEAT-190 — El Gemini por defecto de Lagrange (nombre corto: el esfuerzo va en `--effort`). */
const MODELO_GEMINI = 'gemini-4-hydrogen';
/** FEAT-190 — Niveles que un default (config, rol, entorno) no puede fijar: solo a pedido explícito. */
const SOLO_A_PEDIDO = Object.freeze(['xhigh', 'max']);
/** FEAT-190 — Un id de agy que ya trae el esfuerzo en el nombre. */
const RE_SUFIJO_ESFUERZO = /-(low|medium|high|xhigh)$/i;
const NO_ADMITE = Object.freeze({ admite: false, niveles: [], implicito: null, conocido: true });

const RE_FABLE = /^(fable|best)(\[[^\]]*\])?$|^claude-fable-/i;
const MOTIVO_FABLE = 'Fable requiere créditos de uso y pide consentimiento interactivo; no tiene sonda headless (BE-045)';
const RE_OPUS_MEDIUM = /^opus(\[[^\]]*\])?$|^claude-opus-5-5(-|\[|$)/;
// BE-120 — Haiku 5.5 (y el alias, que resuelve a ella): completo, default `medium`.
const RE_HAIKU_5_5 = /^haiku(\[[^\]]*\])?$|^claude-haiku-5-5(-|\[|$)/;
const RE_SIN_ESFUERZO = /^claude-sonnet-4-5(-|\[|$)|^claude-sonnet-4(-\d{8})?$|^claude-3/;

/** FEAT-166 — DeepSeek actualiza el mismo modelo con versiones internas y hoy reenruta Pro a Flash: solo Flash. */
const MODELO_DEEPSEEK = 'deepseek-flash';
/** FEAT-173 — El modelo de OpenCode Go por defecto (el de siempre): el id de Go tal cual. */
const MODELO_OPENCODE_GO = 'deepseek-v4.1-flash';

/**
 * FEAT-202 S2 (D4) — Los modelos de OpenCode Go medidos por Lagrange. La leen `modeloBloqueado`, `nivelesPara`,
 * `catalogo`, `capacidades.js` (y por él `validarRoles`), `opencode-go.armar` y el bucle de lectura.
 *
 * FEAT-247 (D3) — La tabla pasa a ser una corrección: los demás modelos de chat que Go sirve por `chat-completions` se
 * derivan del catálogo (`GET /models`), que llega desde afuera (`fijarCatalogoGo`: lo llaman `opencode-go-ejecutar.js`
 * al leer y `catalogo-go.js` desde el disco). Este módulo sigue siendo una hoja sin `require`. Esto reemplaza la regla de
 * FEAT-202 D4 de que el catálogo «nunca agrega uno».
 *
 *   perfiles   el estado de cada perfil, como en `capacidades.js`. `sondeado` pide una sonda vigente
 *              (`sondas-opencode-go.js`) para correr: sin ella, el modelo vale como `declarado`.
 *   niveles    los `reasoning_effort` que se mandan; `[]`, ninguno (el campo no viaja).
 *   thinking   si viaja `thinking: { type: 'enabled' }`.
 *   razon      dónde devuelve el razonamiento: `reasoning_content` (DeepSeek, GLM) o `reasoning`. Informativo: nadie lo
 *              lee (el protocolo de tools usa `reasoning_content`), y los derivados no lo traen.
 *   entrena    si el proveedor entrena con lo que se le manda (`go.training`). Antes de leer el catálogo vale lo de la
 *              tabla (medido en S0 de FEAT-247); el catálogo lo pisa (`entrenaGo`).
 *   evidencia  de dónde salen los estados.
 */
const MODELOS_GO = Object.freeze({
  'deepseek-v4.1-flash': Object.freeze({
    // `edicion` sondeada: corre con la sonda de edición vigente (`sondas-opencode-go.js`).
    // FEAT-242 — `charla`: las almas con herramientas (S0 del 2026-12-09: 193 pedidos, 0 errores).
    perfiles: Object.freeze({ 'sin-tools': 'verificado', lectura: 'verificado', edicion: 'sondeado', charla: 'verificado' }),
    niveles: Object.freeze(['low', 'high', 'max']), implicito: 'low', thinking: true, razon: 'reasoning_content',
    // FEAT-215 — Ve imágenes en la charla, con la sonda de visión vigente (`imagenes/sonda-vision.js`, que prueba este modelo).
    vision: true, entrena: false,
    evidencia: 'FEAT-173/175: almas y consolidación desde 2026-10-21; FEAT-176: audit, review y plan con lectura en producción; sonda de edición del 2026-11-21: pasa (3 pasos)'
  }),
  'glm-5.3': Object.freeze({
    // `edicion` sondeada: corre con la sonda de edición vigente (`sondas-opencode-go.js`).
    perfiles: Object.freeze({ 'sin-tools': 'verificado', lectura: 'verificado', edicion: 'sondeado' }),
    niveles: Object.freeze([]), implicito: null, thinking: true, razon: 'reasoning_content', entrena: false,
    evidencia: 'probado por el usuario antes de FEAT-202 (2026-11-19); sonda de edición del 2026-11-21: pasa (3 pasos); los niveles de esfuerzo están sin medir'
  })
  // `hy4-flash-free` salió el 2026-12-03: Go dejó de servirlo al terminar la promoción gratis (~2026-12-01; ya no
  // figura en `GET /models`).
});

// ---------------------------------------------------------------- FEAT-247: el catálogo de Go

/** El id de un modelo de Go con forma válida: hasta 80, como `RE_MODELO` de `roles.js` y la proyección v2 (R1 F5). */
const RE_ID_GO = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const propio = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const vacio = () => Object.freeze(Object.create(null));

/**
 * El catálogo de Go que llegó de afuera. `conocido: false` hasta la primera lectura (de `/models` o del disco).
 * `fichas`: todas las del catálogo, por id; `derivados`: las entradas de los que se ofrecen sin estar en la tabla.
 * `fijarCatalogoGo` reemplaza el objeto entero de una vez (R3 F10): nadie ve uno a medio llenar.
 */
let registroGo = Object.freeze({ conocido: false, fichas: vacio(), derivados: vacio() });

/**
 * D2 — Se ofrece un modelo de chat que habla `chat-completions`, la API que el motor sabe usar. FEAT-248 (D1) — También
 * los que hablan Responses, Messages o la de Google: el chat-completions de Go los traduce (S0). Esos son «traducidos».
 */
const APIS_GO = Object.freeze(['chat-completions', 'responses', 'messages', 'generate-content', 'interactions']);
function ofrecibleGo(f) {
  return Boolean(f && f.tipo === 'chat' && Array.isArray(f.apis) && f.apis.some((a) => APIS_GO.includes(a)));
}

/**
 * FEAT-248 (D1, §3bis) — La API que habla de verdad un modelo que Go traduce: la primera de las aceptadas que declara.
 * `null` si habla `chat-completions` (no se traduce) o si no se ofrece. Se calcula de `apis`: el catálogo en disco no
 * cambia de formato.
 */
function apiRealDe(f) {
  if (!ofrecibleGo(f) || f.apis.includes('chat-completions')) return null;
  return f.apis.find((a) => APIS_GO.includes(a)) || null;
}

/**
 * D3 — La entrada derivada de una ficha del catálogo: `sin-tools` sondeado (frena hasta su sonda, D4), `lectura` y
 * `edicion` sondeados si declara herramientas, nunca `charla`; los esfuerzos declarados que acepta `validarRoles`, sin
 * implícito ni `thinking`; sin visión (la visión sigue con su modelo, §7).
 */
function derivadaDe(f) {
  const perfiles = { 'sin-tools': 'sondeado' };
  if (f.herramientas === true) Object.assign(perfiles, { lectura: 'sondeado', edicion: 'sondeado' });
  const declarados = Array.isArray(f.esfuerzos) ? f.esfuerzos : [];
  return Object.freeze({
    perfiles: Object.freeze(perfiles),
    niveles: Object.freeze(COMPLETO.filter((n) => declarados.includes(n))),
    implicito: null, thinking: false, vision: false, entrena: f.entrena === true, derivado: true,
    // FEAT-248 (§3bis, R1 F5) — `modeloGo` no trae `apis`: la entrada lleva si Go lo traduce y desde qué API.
    traducido: apiRealDe(f) !== null, apiReal: apiRealDe(f),
    evidencia: 'derivado del catálogo de Go (FEAT-247): sin medir; corre con sus sondas'
  });
}

/**
 * D7 — Sin catálogo conocido, un id de Go con forma válida vale con esta entrada: así un rol guardado no se descarta por
 * no saber. `opencode-go.disponible` lo corta en la corrida (`causa: 'catalogo'`) hasta que se lea, y las sondas no
 * corren para él.
 */
const PROVISIONAL = Object.freeze({
  perfiles: Object.freeze({ 'sin-tools': 'sondeado', lectura: 'sondeado', edicion: 'sondeado' }),
  niveles: Object.freeze([]), implicito: null, thinking: false, vision: false, entrena: false, derivado: true, provisional: true,
  evidencia: 'todavía no se leyó el catálogo de Go'
});

/** Las fichas del catálogo (`catalogo-go.js`, ya normalizadas) reemplazan el registro. */
function fijarCatalogoGo(fichas) {
  const todas = Object.create(null);
  const derivados = Object.create(null);
  for (const f of Array.isArray(fichas) ? fichas : []) {
    if (!f || typeof f.id !== 'string' || !RE_ID_GO.test(f.id) || propio(todas, f.id)) continue;
    todas[f.id] = Object.freeze({ ...f });
    if (!propio(MODELOS_GO, f.id) && ofrecibleGo(f)) derivados[f.id] = derivadaDe(f);
  }
  registroGo = Object.freeze({ conocido: true, fichas: Object.freeze(todas), derivados: Object.freeze(derivados) });
}

/** Para los tests: vuelve a «sin catálogo». */
function olvidarCatalogoGo() {
  registroGo = Object.freeze({ conocido: false, fichas: vacio(), derivados: vacio() });
}

function catalogoGoConocido() {
  return registroGo.conocido;
}

/** La ficha del catálogo de un id (`{ id, nombre, tipo, apis, entrena, zdr, tope, precio… }`), o `null`. */
function fichaGo(id) {
  return typeof id === 'string' && propio(registroGo.fichas, id) ? registroGo.fichas[id] : null;
}

/**
 * FEAT-248 (D2) — ¿Lo traduce Go desde otra API? El único punto que decide si el cuerpo lleva `user_id` (que no se
 * traduce: 400). Lo dice la ficha del catálogo; sin catálogo, `false`: un provisional no corre (`disponible` lo corta).
 */
function traducidoGo(id) {
  return apiRealDe(fichaGo(id)) !== null;
}

/** FEAT-248 (D6) — La API real de un traducido (`responses`, `messages`…), o `null`. */
function apiRealGo(id) {
  return apiRealDe(fichaGo(id));
}

/** Todas las fichas del catálogo conocido (vacío sin catálogo). */
function fichasGo() {
  return Object.values(registroGo.fichas);
}

/** R2 F12 — ¿Entrena con lo que se le manda? El catálogo manda; sin él, lo de la tabla (o la derivada). */
function entrenaGo(id) {
  const f = fichaGo(id);
  if (f) return f.entrena === true;
  const m = modeloGo(id);
  return Boolean(m && m.entrena === true);
}

/** La entrada de un modelo: la de la tabla, la derivada del catálogo o, sin catálogo, la provisional. Si no, `null`. */
function modeloGo(modelo) {
  if (typeof modelo !== 'string') return null;
  if (propio(MODELOS_GO, modelo)) return MODELOS_GO[modelo];
  if (propio(registroGo.derivados, modelo)) return registroGo.derivados[modelo];
  if (!registroGo.conocido && RE_ID_GO.test(modelo)) return PROVISIONAL;
  return null;
}

/** Los ids que se ofrecen: la tabla (el de siempre primero) y los derivados del catálogo, por id. */
function idsGo() {
  return [...Object.keys(MODELOS_GO), ...Object.keys(registroGo.derivados).sort()];
}

/**
 * `null`, o por qué este modelo no se puede usar en este motor. FEAT-247 (D7) — `provisional: true` (solo la carga no
 * estricta de `validarRoles`): sin catálogo, un id de Go con forma válida no se bloquea, para no perder un rol guardado. Una
 * llamada con un modelo explícito, la escritura y `armar` no lo aceptan: sin catálogo no se sabe si existe.
 */
function modeloBloqueado(motor, modelo, { provisional = false } = {}) {
  if (!modelo || typeof modelo !== 'string') return null;
  if (motor === 'deepseek') return modelo === MODELO_DEEPSEEK ? null : `el motor deepseek solo usa ${MODELO_DEEPSEEK}`;
  if (motor === 'opencode-go') {
    const f = modeloGo(modelo);
    if (!f) return `OpenCode Go no ofrece ${modelo}: solo los modelos de su tabla y los de chat de su catálogo que hablan chat-completions, Responses, Messages o la API de Google`;
    return f.provisional && !provisional ? `todavía no se leyó el catálogo de OpenCode Go: no se sabe si ofrece ${modelo}` : null;
  }
  if (motor !== 'claude') return null;
  return RE_FABLE.test(modelo) ? MOTIVO_FABLE : null;
}

function admite(niveles, implicito, conocido = true) {
  return { admite: true, niveles, implicito, conocido };
}

function nivelesAgy(modelo) {
  if (!modelo || typeof modelo !== 'string') return NO_ADMITE;
  const m = modelo.toLowerCase();
  if (RE_SUFIJO_ESFUERZO.test(m)) return NO_ADMITE;
  // BE-138 — agy solo publica Argon con el esfuerzo en el id: el nombre corto no se completa con uno.
  if (!m.startsWith('gemini') || m.includes('argon')) return NO_ADMITE;
  if (m.includes('hydrogen')) return admite(['low', 'medium', 'high', 'xhigh'], 'medium');
  if (/pro/.test(m)) return admite(['low', 'high'], 'low');
  return admite(['low', 'medium', 'high'], 'medium');
}

function nivelesClaude(modelo) {
  if (!modelo || typeof modelo !== 'string') return NO_ADMITE;
  const m = modelo.toLowerCase();
  if (modeloBloqueado('claude', m)) return NO_ADMITE;
  if (RE_HAIKU_5_5.test(m)) return admite(COMPLETO, 'medium');
  if (/haiku/.test(m) || RE_SIN_ESFUERZO.test(m)) return NO_ADMITE;
  if (/(opus|sonnet)-4-6/.test(m)) return admite(['low', 'medium', 'high', 'max'], null);
  if (RE_OPUS_MEDIUM.test(m)) return admite(COMPLETO, 'medium');
  const conocido = /^(sonnet|opus)(\[[^\]]*\])?$/.test(m) || /^claude-(opus|sonnet)-/.test(m);
  return admite(COMPLETO, null, conocido);
}

/**
 * FEAT-166 — `reasoning_effort` de DeepSeek: low, high y max. La API acepta
 * medium y lo trata como high; acá no se ofrece para no prometer un nivel que
 * no existe. Implícito low: el más rápido que emite el bloque del alma.
 */
function nivelesDeepseek(modelo) {
  return modelo === MODELO_DEEPSEEK ? admite(['low', 'high', 'max'], 'low') : NO_ADMITE;
}

/** FEAT-173/176 — Los de la tabla (D4). Un modelo sin niveles no manda `reasoning_effort`. */
function nivelesOpencodeGo(modelo) {
  const m = modeloGo(modelo);
  return m && m.niveles.length ? admite([...m.niveles], m.implicito) : NO_ADMITE;
}

function nivelesPara(motor, modelo) {
  if (motor === 'claude') return nivelesClaude(modelo);
  if (motor === 'antigravity') return nivelesAgy(modelo);
  if (motor === 'deepseek') return nivelesDeepseek(modelo);
  if (motor === 'opencode-go') return nivelesOpencodeGo(modelo);
  return NO_ADMITE;
}

/** ¿`esfuerzo` es un nivel que este modelo admite? Sin distinguir mayúsculas. */
function admiteNivel(motor, modelo, esfuerzo) {
  const n = nivelesPara(motor, modelo);
  return Boolean(n.admite && esfuerzo && n.niveles.includes(String(esfuerzo).toLowerCase()));
}

/**
 * FEAT-075 — Los modelos que Desktop ofrece por motor, en orden de
 * recomendación. `null` en agy es "el de agy": sin `--model`, hereda el
 * `/model` global (BE-015). En claude va Sonnet primero: medido en vivo, Haiku
 * rinde claramente por debajo de Gemini para un alma.
 *
 * FEAT-086 — Después de los alias, IDs completos para fijar la versión: un alias
 * sigue al modelo nuevo cuando sale; un ID, no. Todos aceptados por `--model`
 * según code.claude.com/docs/en/model-config (2026-09-25); `claude-opus-5-5`
 * pide Claude Code 2.1.280 o más. Fable no se ofrece (BE-045).
 */
const MODELOS = Object.freeze(Object.defineProperty({
  // BE-127 — Sin Gemini Pro desde 2026-10-12; un Pro ya guardado se sigue viendo por `extras`.
  // FEAT-158 — Los Claude y GPT-OSS de agy (agy 1.3.4), sufijados: el esfuerzo va en el id.
  // BE-138 — Gemini 4 Argon (agy 1.3.6), sufijado y con cuota semanal propia y escasa: se elige a mano.
  // FEAT-190 — Hydrogen reemplaza a 3.8 Flash; un 3.8 ya guardado se sigue viendo por `extras`.
  antigravity: Object.freeze([null, MODELO_GEMINI,
    'gemini-4-argon-medium', 'gemini-4-argon-low', 'gemini-4-argon-high',
    'claude-sonnet-5-5-medium', 'claude-sonnet-5-5-low', 'claude-sonnet-5-5-high',
    'claude-opus-5-5-medium', 'claude-opus-5-5-low', 'claude-opus-5-5-high', 'gpt-oss-120b-medium']),
  claude: Object.freeze([
    'sonnet', 'opus', 'haiku',
    'claude-sonnet-5', 'claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-haiku-5-5', 'claude-haiku-4-5'
  ]),
  // FEAT-166 — Solo para `alma*` y `consolidar*` (lo valida `roles.js`).
  deepseek: Object.freeze([MODELO_DEEPSEEK])
}, 'opencode-go', {
  // FEAT-202 S2 — Los de la tabla, el de siempre primero. FEAT-247 (R1 F11) — Más los derivados del catálogo: un getter,
  // así quien guardó la referencia a `MODELOS` (`admiten.js`) ve lo nuevo sin recargar el módulo.
  get: () => Object.freeze(idsGo()),
  enumerable: true
}));

/**
 * `[{ motor, modelos: [{ modelo, admite, niveles, implicito, conocido }] }]`.
 * `extras` (`[{ motor, modelo }]`, p. ej. los que ya están guardados) se suman
 * al final de su motor si no están: un modelo escrito a mano se sigue viendo.
 * FEAT-247 — `incluir(motor, modelo)`: un filtro de los sugeridos (las casillas de Go, D6); los extras no se filtran.
 */
function catalogo(extras = [], { incluir = null } = {}) {
  return Object.entries(MODELOS).map(([motor, todos]) => {
    const sugeridos = typeof incluir === 'function' ? todos.filter((m) => incluir(motor, m)) : todos;
    const modelos = [...sugeridos];
    for (const e of extras) {
      if (e && e.motor === motor && e.modelo && !modelos.includes(e.modelo)) modelos.push(e.modelo);
    }
    return { motor, modelos: modelos.map((modelo) => ({ modelo, ...nivelesPara(motor, modelo) })) };
  });
}

module.exports = {
  COMPLETO, MODELO_GEMINI, SOLO_A_PEDIDO, RE_SUFIJO_ESFUERZO, MODELOS, MODELO_DEEPSEEK, MODELO_OPENCODE_GO, MODELOS_GO, modeloGo, nivelesPara, admiteNivel,
  catalogo, modeloBloqueado,
  // FEAT-247
  RE_ID_GO, ofrecibleGo, fijarCatalogoGo,
  // FEAT-248
  APIS_GO, traducidoGo, apiRealGo, olvidarCatalogoGo, catalogoGoConocido, fichaGo, fichasGo, entrenaGo, idsGo
};
