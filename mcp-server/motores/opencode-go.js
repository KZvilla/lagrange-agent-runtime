/**
 * FEAT-173 — El motor `opencode-go`: los turnos de las almas sobre DeepSeek
 * V4.1 Flash servido por OpenCode Go. Es una prueba de un mes (desde
 * 2026-10-21): un solo modelo y solo `alma*` y, desde FEAT-175, `consolidar*`
 * (lo valida `roles.js`). Si falla y el rol no tiene otro respaldo, el turno o la
 * consolidación se repite una vez en agy (FEAT-206: el valor por defecto de
 * `eleccionDeRespaldo`, en `motores/respaldo.js`). FEAT-175 — También
 * es destino de `fallback_agy` (`generarConOpencodeGo`).
 *
 * Mismo contrato que `deepseek.js`, del que copia el armado sin depender de él
 * (el motor deepseek queda intacto): `sin-tools` por construcción (el cuerpo
 * sale de una lista blanca y nunca lleva `tools`; FEAT-242: el perfil `charla`
 * tiene la suya, con ellas), hilo local, fecha en el
 * último `user`. Lo propio de Go: la URL, la key (`OPENCODE_GO_API_KEY`), el
 * header `x-opencode-session` (el id del hilo: estable en toda la
 * conversación) y la caché informada como `prompt_tokens_details.cached_tokens`.
 *
 * `consultarCupo()` — sabe informar su cupo (`usoOpencodeGo`): la consola lo
 * muestra por capacidad, sin preguntar qué motor es. FEAT-202 S4 (D5): con la
 * forma común de `cupo.js`; `cupoSinEsperar()` da lo de la caché, para el freno
 * y para `disponible`, que corta con una ventana agotada (`sinCupo`).
 */

const crypto = require('node:crypto');
const { CAPACIDADES, perfilesDe } = require('./capacidades.js');
const agente = require('../almas/agente.js');
const hiloLocal = require('../almas/hilo-local.js');
const { verificarPoliticas } = require('./politicas.js');
const { nivelesPara, modeloBloqueado, modeloGo, entrenaGo, traducidoGo, MODELO_OPENCODE_GO } = require('./niveles.js');
const { ajustesGoDe } = require('./roles.js');
const { URL_CHAT, VARIABLE_KEY, leerKeyConMotivo, usoOpencodeGo, usoSinEsperar, usoVistoEn, modelosSinEsperar } = require('./opencode-go-ejecutar.js');
const cupo = require('./cupo.js');
const { normalizarKey, textoFalta } = require('./deepseek-ejecutar.js');
const { llamadasDe } = require('./protocolo-tools.js');
const { fechaDeHoy, fechaConHora } = require('../lib/fecha-hoy.js');

const ID = 'opencode-go';

/** Lo único que puede viajar en el cuerpo. Un test fija que `tools` nunca entra. */
const CLAVES_DEL_CUERPO = Object.freeze(['model', 'messages', 'thinking', 'reasoning_effort', 'max_tokens', 'stream', 'stream_options', 'user_id']);
/**
 * FEAT-242 D3 — El perfil `charla`: un turno de un alma con herramientas. La misma lista más `tools`, y sin `tool_choice`:
 * `"none"` saca la lista del pedido y relee el hilo entero (S0).
 */
const PERFIL_CHARLA = 'charla';
const CLAVES_DEL_CUERPO_CHARLA = Object.freeze([...CLAVES_DEL_CUERPO, 'tools']);

/** ¿Este modelo corre el perfil `charla`? Por modelo (`MODELOS_GO`), nunca por el agregado del motor. */
function admiteHerramientas(modelo) {
  return perfilesDe(ID, modelo || MODELO_OPENCODE_GO)[PERFIL_CHARLA] === 'verificado';
}

function validarPedido(pedido) {
  if (!pedido || typeof pedido !== 'object') throw new Error('motor opencode-go: falta el pedido.');
  if (pedido.perfil === PERFIL_CHARLA) {
    if (!Array.isArray(pedido.tools) || !pedido.tools.length) throw new Error('motor opencode-go: el perfil charla necesita sus herramientas.');
    if (!admiteHerramientas(pedido.modelo)) throw new Error(`motor opencode-go: ${pedido.modelo} no corre el perfil charla.`);
    if (pedido.aislado) throw new Error('motor opencode-go: un turno aislado no usa herramientas.');
  } else if (pedido.perfil !== 'sin-tools') throw new Error(`motor opencode-go: solo ofrece sin-tools (pidió "${pedido.perfil}").`);
}

/** `{ ok: true }` o `{ ok: false, motivo }`: perfil, políticas comunes y que haya key. */
async function preflight(pedido, contexto = {}) {
  try {
    validarPedido(pedido);
  } catch (err) {
    return { ok: false, motivo: err.message };
  }
  const politicas = verificarPoliticas(module.exports, pedido, contexto);
  if (!politicas.ok) return politicas;
  const leer = contexto.leerKeyOpencodeGo || leerKeyConMotivo;
  const { key, motivo } = normalizarKey(await leer());
  if (!key) return { ok: false, causa: 'sin-key', motivo: textoFalta(VARIABLE_KEY, motivo, 'en el .env unificado del bridge') };
  const d = await disponible(pedido.modelo, contexto);
  if (!d.ok) return d;
  // FEAT-247 (D4, R1 F1) — Un derivado no manda ningún pedido real sin su sonda de `sin-tools` vigente: así un cuerpo que el
  // modelo rechaza (400) no se repite turno tras turno. Solo `sin-tools`: lectura y edición tienen su freno en el bucle.
  if (pedido.perfil === 'sin-tools') {
    const m = pedido.modelo || MODELO_OPENCODE_GO;
    const fila = modeloGo(m);
    if (fila && fila.perfiles['sin-tools'] === 'sondeado') {
      const sondasGo = require('./sondas-opencode-go.js');
      const p = sondasGo.puede(m, 'sin-tools', contexto.homeDir ? { homeDir: contexto.homeDir } : {});
      if (!p.ok) {
        // D10 — Solo lo barato se sondea solo (R2 F11), y una sonda que falló no se repite sola: lo decide el contexto de
        // sondas (`dispararSiSePuede`), que devuelve si salió. Lo demás, desde la ficha y con confirmación.
        let salio = false;
        if (typeof contexto.dispararSondas === 'function') {
          try { salio = contexto.dispararSondas(`opencode-go:${m}`, 'sin-tools') === true; } catch {}
        }
        const porQue = sondasGo.esBarato(m) ? 'volvé a sondearlo desde la ficha de OpenCode Go' : 'falta sondearlo desde la ficha de OpenCode Go (no se sondea solo: gasta mucho cupo)';
        return { ok: false, causa: 'sondas', motivo: salio ? `${p.motivo}; la sonda corre ahora, en segundo plano` : `${p.motivo}; ${porQue}` };
      }
    }
  }
  return d;
}

/**
 * FEAT-202 S2 (D4) — `{ ok: true }`, o `{ ok: false, motivo, causa }` si el modelo no se puede usar. El catálogo sale de
 * la caché (6 h): sin él (todavía no se consultó, Go caído, sin red) un modelo de la tabla no se frena, y lo informa el
 * pedido. `contexto.modelosServidos` lo reemplaza en los tests.
 *
 * FEAT-247 — Es el único punto por el que pasan los dos caminos (`preflight` de las almas y los textos, y
 * `despacharApi` de audit, review, plan y run; R2 F1), así que acá cortan también:
 * - `catalogo`: el modelo ya no está, o el catálogo todavía no se leyó (la entrada provisional, D7);
 * - `apagado`: un derivado con «Todos los modelos de Go» apagado (D6), o uno traducido con «Modelos de otras APIs»
 *   apagada (FEAT-248 D5);
 * - `privacidad`: un modelo que entrena con lo que se le manda, con su casilla apagada (D5).
 * Las tres caen al respaldo del rol (`causas.js`); `run`, que no tiene respaldo, termina con el motivo sin mandar nada.
 */
async function disponible(modelo, contexto = {}) {
  const m = modelo || MODELO_OPENCODE_GO;
  // R3 F8 — Primero la caché del catálogo: sin ella, esto dispara la lectura de `/models` en segundo plano; si no, un
  // proceso sin archivo en disco nunca leería el catálogo y un rol derivado quedaría cortado para siempre.
  const cat = contexto.modelosServidos ? await contexto.modelosServidos() : modelosSinEsperar();
  const fila = modeloGo(m);
  if (!fila) return { ok: false, causa: 'catalogo', motivo: `motor opencode-go: ${modeloBloqueado(ID, m)}` };
  if (fila.provisional) return { ok: false, causa: 'catalogo', motivo: `todavía no se leyó el catálogo de OpenCode Go: ${m} se usa cuando se lea` };
  if (cat && cat.ok && !cat.ids.includes(m)) return { ok: false, causa: 'catalogo', motivo: `OpenCode Go ya no sirve ${m} (catálogo de Go)` };
  const go = ajustesGoDe(contexto.config);
  if (fila.derivado && !go.catalogoCompleto) return { ok: false, causa: 'apagado', motivo: `${m} es del catálogo de OpenCode Go, y «Todos los modelos de Go» está apagado` };
  // FEAT-248 (D5) — Un modelo que Go traduce, con «Modelos de otras APIs» apagada.
  if (fila.derivado && !go.traducidos && traducidoGo(m)) return { ok: false, causa: 'apagado', motivo: `${m} habla otra API (la traduce OpenCode Go), y «Modelos de otras APIs» está apagado` };
  if (entrenaGo(m) && !go.entrenan) {
    return { ok: false, causa: 'privacidad', motivo: `${m} entrena con lo que se le manda (lo declara OpenCode Go), y «Modelos que entrenan con lo que les mandás» está apagado: no se le mandó nada` };
  }
  // FEAT-202 S4 (D5) — Una ventana vigente agotada: Go no va a atender, y el respaldo lo trata como «no puede».
  const sin = cupo.sinCupo((contexto.cupoSinEsperar || cupoSinEsperar)(), { motor: ID });
  if (sin) return sin;
  return { ok: true };
}

/** El cupo con la forma común (`cupo.js`), consultando a Go (5 s, caché de 5 min). */
async function consultarCupo() {
  const uso = await usoOpencodeGo();
  return cupo.desdeUsoGo(uso, usoVistoEn());
}

/** Lo de la caché con la forma común, o `null` si todavía no se consultó (la consulta sale en segundo plano). */
function cupoSinEsperar() {
  const c = usoSinEsperar();
  return c ? cupo.desdeUsoGo(c.valor, new Date(c.en).toISOString()) : null;
}

/** El esfuerzo que se manda: el pedido si el modelo lo admite; si no, el implícito (`low`). */
function esfuerzoDe(modelo, pedido) {
  const n = nivelesPara(ID, modelo);
  const e = pedido ? String(pedido).toLowerCase() : null;
  return n.admite && e && n.niveles.includes(e) ? e : (n.admite ? n.implicito : null);
}

/**
 * Pedido → `{ url, cuerpo, headers, hiloPrevisto, user, limpiar }`, como
 * `deepseek.armar` más `headers`. El id de sesión es el del hilo (el previo o el
 * que nace): el mismo en todos los turnos de la conversación. Un turno aislado
 * no tiene hilo y usa uno propio.
 */
function armar(pedido, { env = process.env, uuid = crypto.randomUUID, ahora = new Date() } = {}) {
  validarPedido(pedido);
  // FEAT-215 — `imagenes`: las del turno (`{ ruta, tipo, texto, url }`, de `ojos.delTurno`). `ver`: las del hilo que
  // siguen a la vista; sin ella, ninguna.
  // FEAT-236 (D2) — `prioridad`: las referidas del turno que están en el hilo (`[{ ruta, num }]`, de `charla.js`).
  // FEAT-237 D10 — `ultimos`: el cierre de un hilo enorme manda solo los últimos mensajes (par, para empezar en un `user`).
  // FEAT-242 — Perfil `charla`: `tools`, `enCurso` (los mensajes del turno que van después del `user`: las llamadas y sus
  // resultados) e `hiloPrevisto` (el id que nació en la primera petición: la misma sesión en todo el turno).
  const { prompt, modelo, esfuerzo, hilo, aislado, clave = null, imagenes = [], ver = null, prioridad = null, ultimos = null } = pedido;
  const charla = pedido.perfil === PERFIL_CHARLA;
  // FEAT-242 D9 — Las que miró con `ver_imagen` en este turno cuentan para `MAX_A_LA_VISTA`.
  const miradas = charla ? (pedido.enCurso || []).filter((m) => Array.isArray(m.content)).length : 0;
  if (!modelo) throw new Error('motor opencode-go: el pedido no trae modelo.');
  const bloqueado = modeloBloqueado(ID, modelo);
  // FEAT-247 (R3 F10) — Con su causa: un modelo que salió del catálogo entre `disponible` y `armar` cae al respaldo.
  if (bloqueado) throw Object.assign(new Error(`motor opencode-go: ${bloqueado}.`), { causa: 'catalogo' });
  if (!aislado && !clave) throw new Error('motor opencode-go: un turno con hilo necesita la clave del alma.');

  const previo = hilo && !aislado ? hiloLocal.leerHilo(clave, hilo, env) : null;
  const sistema = typeof pedido.sistema === 'string' && pedido.sistema.trim() ? pedido.sistema : agente.vozDelAlma();
  // FEAT-244 D3 — `conHora`: con avisos, el alma tiene que saber también la hora.
  const user = `[Hoy es ${pedido.conHora ? fechaConHora(ahora) : fechaDeHoy(ahora)}]\n\n${String(prompt || '')}`;
  const messages = [
    { role: 'system', content: sistema },
    ...hiloLocal.paraEnviar(previo ? hiloLocal.recortar(previo.mensajes, ultimos) : [], { delTurno: imagenes.length, miradas, ver, prioridad, nativo: charla }),
    // FEAT-234 (D1) — Con una imagen suya que vuelve (`vista`), el aviso le recuerda mirarla antes de contar cómo salió.
    { role: 'user', content: imagenes.length ? hiloLocal.conPartes(user, hiloLocal.enOrden(imagenes).map(({ ref }) => ref.url), { recordar: hiloLocal.conVista(imagenes) }) : user },
    ...(charla ? pedido.enCurso || [] : [])
  ];

  // S2 — El modelo del pedido (ya validado contra la tabla); `thinking` y `reasoning_effort` viajan si el modelo los usa.
  // FEAT-247 — Un derivado no lleva `thinking` ni esfuerzo implícito (el cuerpo más chico, D3); `fila` puede faltar si el
  // catálogo cambió a mitad del turno (R3 F10): entonces tampoco viaja nada de más.
  const fila = modeloGo(modelo);
  const nivel = esfuerzoDe(modelo, esfuerzo);
  // FEAT-269 — En vivo solo si el turno lo pide (`goEnVivo`, de `charla.js`) y con un modelo de la tabla: uno derivado del
  // catálogo, y más si Go lo traduce desde otra API, no está medido en stream. `include_usage`: sin él no hay costo ni tokens.
  const enVivo = pedido.goEnVivo === true && Boolean(fila) && !fila.derivado && !traducidoGo(modelo);
  const cuerpo = {
    model: modelo,
    messages,
    ...(charla ? { tools: pedido.tools } : {}),
    ...(fila && fila.thinking ? { thinking: { type: 'enabled' } } : {}),
    ...(nivel ? { reasoning_effort: nivel } : {}),
    stream: enVivo,
    ...(enVivo ? { stream_options: { include_usage: true } } : {}),
    // FEAT-248 (D2) — Un modelo que Go traduce desde otra API no lleva `user_id`: no se traduce y Go responde 400.
    ...(traducidoGo(modelo) ? {} : { user_id: clave ? `alma-${clave}` : 'lagrange' })
  };
  const hiloPrevisto = aislado ? null : (previo ? hilo : (charla && pedido.hiloPrevisto) || uuid());
  const headers = { 'x-opencode-session': hiloPrevisto || uuid() };
  return { url: URL_CHAT, cuerpo, headers, hiloPrevisto, user, limpiar: () => {} };
}

/**
 * `usage` de Go → la forma de `uso-agy.js`. Según el proveedor de atrás, la
 * caché llega como `prompt_cache_hit/miss_tokens` (DeepSeek) o como
 * `prompt_tokens_details.cached_tokens` (OpenAI); medido el 2026-10-21.
 */
function usoDe(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const detalles = usage.prompt_tokens_details || {};
  const hit = Number.isFinite(usage.prompt_cache_hit_tokens) ? usage.prompt_cache_hit_tokens : (detalles.cached_tokens || 0);
  const miss = Number.isFinite(usage.prompt_cache_miss_tokens)
    ? usage.prompt_cache_miss_tokens
    : Math.max(0, (usage.prompt_tokens || 0) - hit);
  const salida = usage.completion_tokens || 0;
  return {
    input_tokens: miss,
    output_tokens: salida,
    thinking_tokens: (usage.completion_tokens_details && usage.completion_tokens_details.reasoning_tokens) || 0,
    cache_read_tokens: hit,
    cache_creation_input_tokens: 0,
    total_tokens: (usage.prompt_tokens || miss + hit) + salida
  };
}

const FIN_FALLIDO = {
  length: 'OpenCode Go cortó la respuesta por largo.',
  content_filter: 'OpenCode Go filtró la respuesta por contenido.',
  insufficient_system_resource: 'OpenCode Go no tuvo recursos para responder. Probá de nuevo.'
};

/**
 * FEAT-230 — Lo que descontó del cupo de Go este pedido, en USD: `usage.opencode.allowance` (medido en S0 de FEAT-229: el 60 %
 * de `list_cost`). `null` si no vino o no es un número finito y no negativo.
 */
function costoDe(usage) {
  const v = usage && usage.opencode && typeof usage.opencode === 'object' ? usage.opencode.allowance : undefined;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

/** Lo que devuelve `ejecutarOpencodeGo` → el resultado neutral de todo motor. */
function interpretar(crudo, pedido = null) {
  const r = crudo || {};
  const base = {
    ok: false, cancelado: Boolean(r.cancelled), texto: '', hilo: null, uso: null, error: r.error || null, causa: r.causa || null,
    modeloReal: (pedido && pedido.modelo) || null, costoUsd: null, cuota: null, anomalias: [], herramientas: [], promptTokens: null,
    status: Number.isInteger(r.status) ? r.status : null
  };
  if (!r.success || !r.respuesta) return { ...base, error: base.error || 'OpenCode Go no respondió.' };
  const j = r.respuesta;
  const eleccion = Array.isArray(j.choices) ? j.choices[0] : null;
  const mensaje = eleccion && eleccion.message;
  const conDatos = {
    ...base, uso: usoDe(j.usage), modeloReal: j.model || base.modeloReal, promptTokens: (j.usage && j.usage.prompt_tokens) || null, costoUsd: costoDe(j.usage)
  };
  if (!mensaje) return { ...conDatos, error: 'OpenCode Go devolvió una respuesta sin mensaje.' };
  const llamadas = llamadasDe(mensaje);
  const conTools = Boolean(pedido && pedido.perfil === PERFIL_CHARLA);
  if (llamadas.length && !conTools) {
    return { ...conDatos, error: 'OpenCode Go pidió usar herramientas en un turno sin herramientas.', anomalias: ['tool_calls en sin-tools'] };
  }
  if (FIN_FALLIDO[eleccion.finish_reason]) return { ...conDatos, error: FIN_FALLIDO[eleccion.finish_reason] };
  const texto = typeof mensaje.content === 'string' ? mensaje.content : '';
  if (!texto.trim() && !llamadas.length) return { ...conDatos, error: 'OpenCode Go devolvió una respuesta vacía.' };
  // FEAT-242 — `mensaje`: el crudo, que tiene que volver con su razonamiento en la petición siguiente del turno.
  return { ...conDatos, ok: true, error: null, texto, hilo: r.hilo || null, userEnviado: r.user || null, ...(conTools ? { llamadas, mensaje } : {}) };
}

function hiloVigente(clave, hilo, env = process.env) {
  return hiloLocal.hiloVigente(clave, hilo, env);
}

/** FEAT-230 — También `costoUsd` y `cacheTokens`: la cabecera del hilo suma lo descontado y guarda el último turno. */
function agregarTurno({ clave, hilo, user, assistant, promptTokens, imagenes, pasos, costoUsd, cacheTokens }, env = process.env) {
  hiloLocal.agregarTurno({ clave, hilo, user, assistant, promptTokens, imagenes, pasos, costoUsd, cacheTokens }, env);
}

/** FEAT-215 — ¿Este modelo ve imágenes en un turno de charla? La sonda vigente la mira quien llama. */
function ve(modelo) {
  const fila = modeloGo(modelo || MODELO_OPENCODE_GO);
  return Boolean(fila && fila.vision);
}

/** FEAT-215 — La descripción de una imagen del hilo que llegó después del turno. */
function anotarTexto(clave, hilo, ruta, texto, env = process.env, opciones = {}) {
  return hiloLocal.anotarTexto(clave, hilo, ruta, texto, env, opciones);
}

module.exports = {
  id: ID,
  // FEAT-202 S0 — Lo que sabe hacer el motor (`capacidades.js`); `perfiles` es la misma referencia.
  capacidades: CAPACIDADES['opencode-go'],
  perfiles: CAPACIDADES['opencode-go'].perfiles,
  ejecutor: 'ejecutarOpencodeGo',
  modeloObligatorio: true,
  MODELO: MODELO_OPENCODE_GO,
  CLAVES_DEL_CUERPO,
  CLAVES_DEL_CUERPO_CHARLA,
  PERFIL_CHARLA,
  admiteHerramientas,
  preflight,
  disponible,
  armar,
  interpretar,
  costoDe,
  hiloVigente,
  agregarTurno,
  ve,
  anotarTexto,
  fechaEnTurno: true,
  fechaDeHoy,
  consultarCupo,
  cupoSinEsperar,
  usoDe,
  FIN_FALLIDO
};
