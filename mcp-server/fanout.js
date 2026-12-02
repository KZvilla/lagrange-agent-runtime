/**
 * Orquestador de fan-out concurrente de subagentes de Antigravity (FEAT-005).
 *
 * Cubre solo la FASE DE LANZAMIENTO del ciclo descrito en
 * docs/future-implementations/FEAT/FEAT-003/subagentes-concurrentes-agy.md §4.4: validar el
 * reparto, preparar la rama base, crear un worktree por tarea y ejecutarlas en
 * lotes con tope de concurrencia y reintento ante cuota agotada.
 *
 * Lo que este módulo NO hace, a propósito: auditar, testear e integrar. Esa
 * frontera se queda en Claude (Arquitectura A del documento). Mover la auditoría
 * acá dentro sería justamente lo que la arquitectura alternativa hace mal: quien
 * escribe el código no debe firmar su propia revisión, y quien la encarga
 * necesita ver los diffs.
 *
 * `ejecutar` se inyecta para poder probar la orquestación —el reparto en lotes,
 * el backoff, el mapeo tarea→worktree— sin lanzar un solo proceso de agy.
 *
 * `taskId` viaja dentro de la petición que recibe `ejecutar` (además de en las
 * opciones de `ejecutarConReintento`) para que el ejecutor real pueda
 * atender un pedido de detención por tarea (FEAT-012) — ver
 * mcp-server/fanout-estado.js. Un resultado con `stopped: true` no cuenta
 * como error de cuota (esErrorDeCuota no lo reconoce) y no se reintenta.
 *
 * `deps.limpiarControlPrevio` (FEAT-012) se llama UNA VEZ por tarea, antes
 * del primer lote — nunca dentro de `ejecutar` — para no arriesgarse a
 * borrar un pedido de detención legítimo escrito mientras una tarea espera
 * turno en un lote siguiente o durante el backoff de un reintento por
 * cuota. Una auditoría adversarial (agy_audit, 2026-09-09) encontró esa
 * carrera en la primera versión, que limpiaba por intento dentro de
 * `ejecutar`.
 *
 * `skill` por tarea (FEAT-011): el cuerpo de la SKILL entra al prompt entre
 * las reglas y la tarea, subordinado a las reglas. Lo lee `prepararTareas`
 * con `deps.leerCuerpoSkill`, dentro de `lanzarFanout`, después del reparto y
 * antes de crear worktrees. El cuerpo no se persiste: al estado y a los
 * resultados solo va el nombre.
 */
const { validarReparto, explicarReparto } = require('./reparto.js');
const { prepararRamaBase, crearWorktrees } = require('./worktrees.js');
const { REGLAS_ES } = require('./lib/higiene-procesos.js');
const { RE_SIN_CREDITOS } = require('./lib/patrones-agy.js');
const { resultadoTransitorio, esperaEscalonada, REINTENTOS: REINTENTOS_CAIDA } = require('./lib/reintento.js');

// No-op por defecto: si el llamador no inyecta deps.registrarEstado (como
// hacen hoy todos los tests existentes), el orquestador se comporta
// exactamente igual que antes de FEAT-005 V1.
const ESTADO_NULO = { iniciar() {}, marcar() {}, terminar() {} };

const CONCURRENCIA_POR_DEFECTO = 3;
// Tope de lo que se persiste de un mensaje de error en el archivo de estado:
// alcanza para entender qué pasó sin engordar un JSON que se reescribe entero
// en cada `marcar`.
const MAX_LARGO_ERROR = 200;
const REINTENTOS_POR_CUOTA = 2;
const ESPERA_BASE_MS = 20000;
// FEAT-011. La SKILL instalada más grande pesa unos 31 KB.
const MAX_CUERPO_SKILL = 48 * 1024;
// En el contenedor de los lotes (FEAT-061; BE-185 lo retiró en 3.0.0) el prompt entraba como un solo argumento
// de Linux, con techo MAX_ARG_STRLEN de 128 KB. El modo `contenedor` de fanout queda sin usuarios (fanout está
// congelado); en el host no hace falta: prompt-offload.js vuelca a archivo los prompts grandes.
const TOPE_PROMPT_CONTENEDOR = 120 * 1024;

function esErrorDeCuota(texto) {
  const t = String(texto || '');
  return /\b429\b/.test(t) || /quota|rate.?limit/i.test(t) || RE_SIN_CREDITOS.test(t);
}

const dormir = ms => new Promise(r => setTimeout(r, ms));

/**
 * Guardarraíles que van al principio del prompt de cada subagente.
 *
 * Son instrucciones, no controles: `allow`/`deny` viajan como texto en el prompt
 * y no tienen enforcement (H4 del documento). Lo único que sí confina de verdad
 * es el worktree — y confina la ESCRITURA, no la lectura.
 */
function reglasDelSubagente(tarea, { contenedor = false } = {}) {
  // En contenedor cambian DOS reglas y solo dos (FEAT-061 §4.1): el agente no
  // está en un worktree sino en una copia plana sin `.git`, y no commitea —
  // commitea el host, después de sincronizar lo que la tarea tenía permitido
  // tocar. Pedirle un commit a alguien sin `.git` sería pedirle que falle, y
  // decirle "estás en un worktree" sería mentirle sobre lo que puede esperar.
  const dondeTrabaja = contenedor
    ? '- Tu directorio de trabajo es `/trabajo`: una copia de los archivos del repositorio, SIN git. Trabajá solo dentro de él.'
    : '- Tu directorio de trabajo es un git worktree propio y aislado. Trabajá solo dentro de él.';
  const alTerminar = contenedor
    ? '- NO uses git: acá no hay repositorio. Dejá los archivos editados y listo; del commit se encarga el orquestador.'
    : '- Al terminar, commiteá tu trabajo en la rama actual con un mensaje descriptivo.';

  return [
    '[REGLAS DE ESTE SUBAGENTE — FAN-OUT CONCURRENTE]',
    dondeTrabaja,
    `- Archivos que te corresponden: ${tarea.archivos.join(', ')}. No modifiques ningún otro.`,
    '- NO escribas ni ejecutes tests. De los tests se encarga el orquestador, no vos.',
    '- NO hagas merge, NO cambies de rama, NO toques otras ramas.',
    '- NO invoques subagentes.',
    // BE-032 — El worktree aísla el repo, no %LOCALAPPDATA% ni ~/.claude.
    `- ${REGLAS_ES}`,
    alTerminar,
    '',
    // FEAT-011 — Va entre las reglas y la tarea, y se declara subordinada: muchas
    // SKILLs ordenan correr tests o comandos, justo lo que las reglas prohíben.
    // Sin skill no se agrega nada y el prompt queda igual que antes.
    ...(tarea.skillCuerpo ? [
      `[ORIENTACIÓN: SKILL ${tarea.skill}]`,
      'Lo que sigue es una guía de estilo y de criterio para esta tarea. Si algo de esta guía contradice '
        + 'las REGLAS de arriba (correr tests, commitear o mergear de otra forma, tocar archivos fuera de '
        + 'los tuyos, invocar subagentes, instalar cosas), ganan las REGLAS. Ignorá esa parte de la guía.',
      tarea.skillCuerpo,
      '[FIN DE LA ORIENTACIÓN]',
      ''
    ] : []),
    '[TAREA]',
    tarea.prompt
  ].join('\n');
}

/**
 * FEAT-011 — Resuelve la `skill` de cada tarea antes de gastar cuota: que
 * exista, que no esté vacía, que no pese de más y, en contenedor, que el
 * prompt final entre en un argumento de Linux. La forma del nombre ya la
 * validó `validarReparto`.
 *
 * Pura: la lectura se inyecta. Devuelve tareas nuevas con `skillCuerpo`, sin
 * mutar las de entrada.
 *
 * @param {Array} tareas
 * @param {object} opciones
 * @param {Function} [opciones.leerCuerpoSkill]  nombre → cuerpo | null
 * @param {boolean}  [opciones.contenedor]
 * @param {Function} [opciones.validarCuerpo]    cuerpo → texto de error | null
 * @returns {{ ok: true, tareas: Array } | { ok: false, detalle: string }}
 */
function prepararTareas(tareas, { leerCuerpoSkill, contenedor = false, validarCuerpo } = {}) {
  const errores = [];
  const salida = (tareas || []).map((tarea) => {
    let t = tarea;
    if (tarea.skill !== undefined) {
      const etiqueta = `tarea "${tarea.id}", skill "${tarea.skill}"`;
      if (typeof leerCuerpoSkill !== 'function') {
        errores.push(`${etiqueta}: no hay cómo leer SKILLs en este camino (falta leerCuerpoSkill).`);
        return tarea;
      }
      const cuerpo = leerCuerpoSkill(tarea.skill);
      if (!cuerpo) {
        errores.push(`${etiqueta}: no está instalada o está vacía. Las disponibles se listan con \`cast_agent action:"skills"\`.`);
        return tarea;
      }
      const bytes = Buffer.byteLength(cuerpo, 'utf8');
      if (bytes > MAX_CUERPO_SKILL) {
        errores.push(`${etiqueta}: pesa ${Math.ceil(bytes / 1024)} KB; el tope es ${MAX_CUERPO_SKILL / 1024} KB.`);
        return tarea;
      }
      const problema = typeof validarCuerpo === 'function' ? validarCuerpo(cuerpo) : null;
      if (problema) {
        errores.push(`${etiqueta}: ${problema}.`);
        return tarea;
      }
      t = { ...tarea, skillCuerpo: cuerpo };
    }
    if (contenedor) {
      const bytes = Buffer.byteLength(reglasDelSubagente(t, { contenedor: true }), 'utf8');
      if (bytes > TOPE_PROMPT_CONTENEDOR) {
        errores.push(`tarea "${tarea.id}": el prompt final pesa ${Math.ceil(bytes / 1024)} KB y en el contenedor `
          + `entra como un solo argumento de Linux; el tope es ${TOPE_PROMPT_CONTENEDOR / 1024} KB.`);
      }
    }
    return t;
  });
  if (errores.length) return { ok: false, detalle: `El lote no se lanzó:\n${errores.map(e => `- ${e}`).join('\n')}` };
  return { ok: true, tareas: salida };
}

/**
 * Ejecuta una tarea, reintentando si el fallo es por cuota o por una caída
 * transitoria de agy (BE-123). Un error de código no se reintenta: repetirlo
 * cuesta lo mismo y da lo mismo.
 */
async function ejecutarConReintento(ejecutar, peticion, { reintentos, esperaBaseMs, alDormir, taskId, registrarEstado, azar = Math.random }) {
  let ultimo = null;
  // Los intentos REALIZADOS, no los presupuestados: un error de código sale del
  // bucle a la primera, y reportar el máximo haría creer que se reintentó.
  let realizados = 0;
  // BE-123 — La caída transitoria (503/UNAVAILABLE) lleva su propio contador y
  // su propia escala: segundos, no los minutos que necesita la cuota.
  let porCuota = 0;
  let porCaida = 0;

  for (;;) {
    realizados++;
    const resultado = await ejecutar(peticion);
    if (resultado && resultado.success) return { ...resultado, intentos: realizados };

    ultimo = resultado;
    const mensaje = (resultado && resultado.error) || '';
    let esperaMs;
    if (resultadoTransitorio(resultado)) {
      if (porCaida >= REINTENTOS_CAIDA) break;
      esperaMs = esperaEscalonada(porCaida, { azar });
      porCaida++;
    } else {
      // BE-094 — Sin créditos no se reintenta: no vuelven en minutos.
      if (!esErrorDeCuota(mensaje) || RE_SIN_CREDITOS.test(mensaje) || porCuota >= reintentos) break;
      // Backoff exponencial: la cuota se recupera con el tiempo, no con insistencia.
      esperaMs = esperaBaseMs * Math.pow(2, porCuota);
      porCuota++;
    }

    registrarEstado.marcar(taskId, { estado: 'reintentando', intentos: realizados });
    await alDormir(esperaMs);
  }

  return { ...(ultimo || { success: false, error: 'sin respuesta del ejecutor' }), intentos: realizados };
}

/**
 * @param {object} opciones
 * @param {string} opciones.repoPath        Raíz del repositorio.
 * @param {string} opciones.slug            Nombre corto del lote (da nombre a ramas y worktrees).
 * @param {Array}  opciones.tareas          Tareas atómicas; ver reparto.js.
 * @param {number} [opciones.concurrencia]  Tamaño del lote paralelo.
 * @param {string} [opciones.modelo]        Modelo por defecto del lote.
 * @param {string} [opciones.effort]        Effort por defecto del lote.
 * @param {number} [opciones.timeoutMinutes]
 * @param {object} deps
 * @param {Function} deps.ejecutar          Recibe la petición y devuelve { success, ... }.
 */
async function lanzarFanout(opciones, deps) {
  const {
    repoPath,
    slug,
    tareas,
    concurrencia = CONCURRENCIA_POR_DEFECTO,
    modelo,
    effort,
    timeoutMinutes,
    contenedor = false,
    reintentosPorCuota = REINTENTOS_POR_CUOTA,
    esperaBaseMs = ESPERA_BASE_MS
  } = opciones || {};

  const ejecutar = deps && deps.ejecutar;
  if (typeof ejecutar !== 'function') throw new Error('lanzarFanout requiere deps.ejecutar');
  const alDormir = (deps && deps.alDormir) || dormir;
  const registrarEstado = (deps && deps.registrarEstado) || ESTADO_NULO;
  // No-op por defecto, igual que registrarEstado: si no se inyecta, el
  // comportamiento es el de antes de FEAT-012.
  const limpiarControlPrevio = (deps && deps.limpiarControlPrevio) || (() => {});
  // Ídem para FEAT-009: sin inyectar, el log NDJSON simplemente no se limpia
  // (porque tampoco se escribe si el caller no lo activó).
  const limpiarProgresoPrevio = (deps && deps.limpiarProgresoPrevio) || (() => {});

  if (!Number.isInteger(concurrencia) || concurrencia < 1) {
    throw new Error(`concurrencia debe ser un entero >= 1, recibido: ${concurrencia}`);
  }

  // 1. Validar el reparto ANTES de crear worktrees o gastar cuota.
  const veredicto = validarReparto(tareas);
  if (!veredicto.valido) {
    return {
      lanzado: false,
      motivo: 'reparto inválido',
      detalle: explicarReparto(veredicto),
      veredicto
    };
  }

  // 1b. FEAT-011: resolver las skills, también antes de gastar nada. Va
  //     después del reparto para que un reparto roto se informe primero.
  const preparadas = prepararTareas(tareas, {
    leerCuerpoSkill: deps.leerCuerpoSkill,
    validarCuerpo: deps.validarCuerpo,
    contenedor
  });
  if (!preparadas.ok) {
    return { lanzado: false, motivo: 'skill inválida', detalle: preparadas.detalle };
  }
  const listas = preparadas.tareas;

  // 1c. FEAT-107: con la cuota guardada del grupo de algún modelo agotada, no
  //     se crean worktrees para tareas que van a fallar por cuota.
  if (deps && typeof deps.revisarCuota === 'function') {
    const { primerModeloSinCuota, textoSinCuota } = require('./lib/cuota-agy.js');
    const sin = primerModeloSinCuota(listas.map((t) => t.modelo || modelo), deps.revisarCuota);
    if (sin) return { lanzado: false, motivo: 'agy sin cuota', detalle: textoSinCuota(sin) };
  }

  // 2. Rama base según la convención: nunca main/master.
  const base = await prepararRamaBase(repoPath, slug);

  // 3. Un worktree por tarea, cada uno con su propia rama derivada de la base.
  const worktrees = await crearWorktrees(repoPath, {
    slug,
    cantidad: listas.length,
    ramaBase: base.rama
  });

  const asignacion = listas.map((t, i) => ({ tarea: t, worktree: worktrees[i] }));

  // Metadatos por tarea para quien mire la corrida (FEAT-015). Acá está todo
  // junto y sin plomería: `asignacion` ya tiene la tarea y su worktree.
  // `ruta` del worktree se omite a propósito: es una ruta absoluta larga que
  // en una tarjeta angosta es puro ruido, y nadie navega al worktree mientras
  // mira correr el fan-out.
  //
  // `modelo` puede quedar sin valor: acá se conoce `tarea.modelo || modelo`,
  // pero el último fallback (`config.defaultModel`) recién se aplica en
  // index.js. Se persiste lo que se sabe y quien lo muestre decide cómo
  // representar "el que venga por defecto" — mentir con un nombre concreto
  // sería peor que no decir nada.
  registrarEstado.iniciar({
    ramaBase: base.rama,
    concurrencia,
    meta: Object.fromEntries(asignacion.map(({ tarea, worktree }) => [tarea.id, {
      archivos: tarea.archivos,
      rama: worktree.rama,
      modelo: tarea.modelo || modelo || null,
      skill: tarea.skill || null
    }]))
  });

  // Barrido de centinelas viejos de una corrida ANTERIOR con el mismo
  // slug/taskId (FEAT-012) — una sola vez acá, antes de que arranque el
  // primer lote. A propósito NO se limpia dentro de `ejecutar` (por
  // intento): eso borraría un pedido de detención legítimo escrito mientras
  // una tarea espera su turno en un lote siguiente, o durante el backoff de
  // un reintento por cuota — justo los dos casos que la feature existe para
  // cubrir. Después de este punto, cualquier centinela que aparezca es de
  // esta corrida y nadie más lo toca hasta que `stopCheck` lo consuma.
  //
  // Mismo barrido, mismo motivo, para el log NDJSON de FEAT-009: si quedara
  // el de una corrida anterior con el mismo slug/taskId, un `tail`/lector
  // externo vería eventos viejos mezclados con los de esta corrida.
  for (const { tarea } of asignacion) {
    limpiarControlPrevio(tarea.id);
    limpiarProgresoPrevio(tarea.id);
  }

  // 4. Ejecución en lotes. El tope existe por cuota, no por CPU: lanzar las N de
  //    golpe es la forma más rápida de comerse un 429 y perder el lote entero.
  const resultados = [];
  for (let inicio = 0; inicio < asignacion.length; inicio += concurrencia) {
    const lote = asignacion.slice(inicio, inicio + concurrencia);

    const delLote = await Promise.all(lote.map(async ({ tarea, worktree }) => {
      const inicioMs = Date.now();
      registrarEstado.marcar(tarea.id, { estado: 'corriendo', intentos: 0, inicio: new Date(inicioMs).toISOString() });

      const respuesta = await ejecutarConReintento(ejecutar, {
        prompt: reglasDelSubagente(tarea, { contenedor }),
        cwd: worktree.ruta,
        // El ejecutor en contenedor necesita saber qué archivos declaró la
        // tarea, para descartar al sincronizar todo lo que quede fuera. Hasta
        // FEAT-061 esto existía solo como una frase en el prompt.
        archivos: tarea.archivos,
        model: tarea.modelo || modelo,
        effort: tarea.effort || effort,
        mode: tarea.soloLectura ? 'plan' : 'accept-edits',
        timeout_minutes: timeoutMinutes,
        taskId: tarea.id
      }, { reintentos: reintentosPorCuota, esperaBaseMs, alDormir, taskId: tarea.id, registrarEstado });

      const exito = !!respuesta.success;
      const porCuota = !exito && esErrorDeCuota(respuesta.error);
      // Un stop pedido a mano (FEAT-012) no es error de cuota ni de código: se
      // distingue aparte para que auditar la corrida no lo confunda con un bug.
      const detenido = !exito && respuesta.stopped === true;
      registrarEstado.marcar(tarea.id, {
        estado: exito ? 'ok' : 'error',
        intentos: respuesta.intentos,
        porCuota,
        detenido,
        // Sin esto, un timeout del watchdog, un fallo de spawn o un exit != 0
        // se persistían como `{estado:'error', porCuota:false, detenido:false}`
        // — o sea, sin una sola pista de qué pasó. El texto estaba acá al lado
        // (se devuelve en el resultado) pero nunca llegaba al archivo de
        // estado, así que ningún visor podía explicar el fallo (FEAT-015).
        error: exito ? null : String(respuesta.error || 'error desconocido').slice(0, MAX_LARGO_ERROR),
        // El motivo que escribió quien pidió la detención (FEAT-012).
        motivo: detenido && respuesta.motivo ? String(respuesta.motivo).slice(0, MAX_LARGO_ERROR) : null,
        fin: new Date().toISOString()
      });

      return {
        id: tarea.id,
        skill: tarea.skill || null,
        rama: worktree.rama,
        ruta: worktree.ruta,
        archivos: tarea.archivos,
        exito,
        error: exito ? null : (respuesta.error || 'error desconocido'),
        porCuota,
        detenido,
        intentos: respuesta.intentos,
        conversation_id: respuesta.conversation_id || (respuesta.data && respuesta.data.conversation_id) || null,
        // Los produce el ejecutor en contenedor (FEAT-061): el commit lo hace
        // el host y las anomalías son lo que la sincronización descartó.
        // `agy_fanout` no los da, y quedan en null/[] sin cambiarle nada.
        commit: respuesta.commit || null,
        sinCambios: !!respuesta.sinCambios,
        anomalias: Array.isArray(respuesta.anomalias) ? respuesta.anomalias : [],
        duracionMs: Date.now() - inicioMs
      };
    }));

    resultados.push(...delLote);
  }

  const fallidas = resultados.filter(r => !r.exito);

  registrarEstado.terminar();

  return {
    lanzado: true,
    ramaBase: base.rama,
    ramaBaseCreada: base.creada,
    concurrencia,
    lotes: Math.ceil(asignacion.length / concurrencia),
    resultados,
    resumen: {
      total: resultados.length,
      exitosas: resultados.length - fallidas.length,
      fallidas: fallidas.length,
      fallidasPorCuota: fallidas.filter(r => r.porCuota).length,
      fallidasDetenidas: fallidas.filter(r => r.detenido).length
    },
    // El siguiente paso es de Claude, no de este módulo.
    siguientePaso: 'Auditar los diffs de cada rama, correr los tests y mergear en orden. '
      + 'Los subagentes no testean ni mergean.'
  };
}

module.exports = {
  CONCURRENCIA_POR_DEFECTO,
  REINTENTOS_POR_CUOTA,
  MAX_CUERPO_SKILL,
  TOPE_PROMPT_CONTENEDOR,
  esErrorDeCuota,
  ejecutarConReintento,
  reglasDelSubagente,
  prepararTareas,
  lanzarFanout
};
