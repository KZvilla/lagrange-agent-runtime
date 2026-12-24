/**
 * FEAT-272 S2 y S3 — Las tareas de Telegram en el motor que diga la configuración.
 *
 * `/plan` y el texto suelto usan el rol `plan`, en solo lectura; `/run`, `/resume` y «Ejecutar cambios», el rol `run`, con
 * edición. Con el rol en agy (o sin configurar) no se pasa por acá: sigue `runAgyTask`. Con un motor de API corre lo mismo
 * que en el plugin (`despacharLectura` y `despacharEdicion`), que ya trae la sesión de Go, los topes y las políticas.
 *
 * Lo que ese contrato no pone solo y acá va siempre: `denyPaths` (sin él la lista queda vacía, y es la barrera que impide
 * leer y escribir en esas rutas), el registro de uso, y la marca con la que `conHistorial` guarda un plan.
 *
 * Estos motores corren de una vez, sin conversación. Seguir una tarea es mandar otra con el pedido y el resultado de la
 * anterior; su id (`api-…`) es solo nuestro y no le sirve a agy.
 */
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const requireCjs = createRequire(import.meta.url);
const motores = () => requireCjs('../mcp-server/motores/index.js');
const respaldo = () => requireCjs('../mcp-server/motores/respaldo.js');
const historial = () => requireCjs('../mcp-server/lib/historial-motores.js');
const { promptDePlan } = requireCjs('../mcp-server/lib/prompt-plan.js');

const NOMBRES = Object.freeze({ antigravity: 'Antigravity', 'opencode-go': 'OpenCode Go', deepseek: 'DeepSeek', claude: 'Claude' });
export const nombreDeMotor = (id) => NOMBRES[id] || id || 'Antigravity';

const nuevoId = () => `api-${crypto.randomUUID()}`;
/** ¿Es un id de los nuestros? No nombra ninguna conversación de agy. */
export const esIdPropio = (id) => typeof id === 'string' && id.startsWith('api-');

/**
 * Qué motor le toca a una tarea: `{ rol, perfil, motor, modelo, api, eleccion, error }`. Un rol mal configurado da `error`
 * con el motivo, sin caer a agy.
 */
export function motorDeTrabajo(mode, config) {
  const rol = mode === 'plan' ? 'plan' : 'run';
  const perfil = mode === 'plan' ? 'lectura' : 'edicion';
  const el = motores().elegirLlamada(config, rol, {}, { perfil });
  const { allow, deny } = config?.permissions || {};
  if (rol === 'run' && ((deny || []).includes('edit') || (allow && !allow.includes('edit'))) && !el.error && el.motor.id !== 'antigravity') {
    el.error = 'la configuración de este proyecto no permite editar (permissions)';
  }
  const motor = el.error ? motores().elegir(config, rol).motor.id : el.motor.id;
  return { rol, perfil, motor, modelo: el.modelo || null, api: motor !== 'antigravity', eleccion: el.error ? null : el, error: el.error || null };
}

/**
 * El pedido con lo que hace falta de la tarea anterior. `previo` es la entrada guardada (`state.getTrabajo`) o null.
 */
export function conContexto(prompt, previo, mode) {
  if (!previo) return prompt;
  if (previo.tipo === 'run') {
    return `${prompt}\n\nEsto sigue una tarea anterior. Lo que se había pedido:\n\n<pedido>\n${previo.pedido || '(sin registro)'}\n</pedido>\n\nLo que se contestó:\n\n<resultado>\n${previo.texto}\n</resultado>`;
  }
  if (mode === 'plan') {
    return `${previo.pedido ? `${previo.pedido}\n\n` : ''}Ya hay un plan para esto:\n\n<plan>\n${previo.texto}\n</plan>\n\nEl usuario pide este ajuste:\n\n${prompt}\n\nDevolvé el plan completo con el ajuste incorporado, no solo lo que cambia.`;
  }
  return `${prompt}\n\nEste es el plan, aprobado por el usuario:\n\n<plan>\n${previo.texto}\n</plan>`;
}

const ESTILO_PLAN = '\n\nWrite the plan in the language of the task. Use headings, and a table where it helps.';

/** «read_file → src/a.js», para el mensaje de progreso. */
function actividadDe(ev) {
  if (!ev || ev.tipo !== 'tool') return null;
  const sobre = ev.args && (ev.args.path || ev.args.pattern);
  return sobre ? `${ev.tool} → ${sobre}` : ev.tool;
}

/**
 * Corre una tarea en un motor de API. Devuelve lo mismo que `runAgyTask` (`success`, `responseText`, `conversationId`,
 * `cancelled`, `error`, `durationSeconds`), más `api`: qué corrió. Con `{ aAgy: true }`, el motor del plan no pudo y su
 * respaldo es agy: lo lanza quien llama.
 *
 * @param {object} o
 * @param {object} o.destino lo que dio `motorDeTrabajo`
 * @param {string} o.prompt el pedido, ya con su contexto
 * @param {string} o.pedido lo que escribió el usuario (el objetivo en el historial)
 * @param {string} o.cwd el proyecto
 * @param {object} o.config la configuración de ese proyecto
 * @param {string[]} o.denyPaths las rutas prohibidas de ese proyecto
 * @param {string|null} o.conversationId el id propio que se sigue, o null
 * @param {object} [o.contexto] más contexto para el despachador (los tests)
 */
export async function correrPorApi({
  destino, prompt, pedido, cwd, config, denyPaths, conversationId = null, onSpawn = null, onActividad = null,
  registrarUso = () => {}, redactar = (t) => t, contexto = {}
}) {
  if (!Array.isArray(denyPaths)) throw new Error('correrPorApi: faltan las rutas prohibidas del proyecto');
  const esPlan = destino.perfil === 'lectura';
  const corte = new AbortController();
  if (onSpawn) onSpawn(() => { corte.abort(); return true; });
  const desde = Date.now();

  const lanzar = (eleccion, deRespaldo) => motores()[esPlan ? 'despacharLectura' : 'despacharEdicion']({
    eleccion,
    pedido: {
      rol: destino.rol, perfil: destino.perfil, herramienta: esPlan ? 'agy_plan' : 'agy_run', origen: 'usuario', cwd, denyPaths,
      prompt: esPlan ? promptDePlan(prompt + ESTILO_PLAN) : prompt,
      timeoutMinutes: config?.defaultTimeoutMinutes || 15, ...(esPlan ? {} : { permisos: { edit: true } })
    },
    contexto: {
      ...contexto, config, signal: corte.signal,
      alPaso: (ev) => { const t = actividadDe(ev); if (t && onActividad) onActividad(t); },
      registrarUso: ({ resultado: r }) => registrarUso({
        tool: destino.rol, motor: r.motor, rol: deRespaldo ? 'fallback:lectura' : destino.perfil, modelo: r.modelo, modeloReal: r.modeloReal || null,
        esfuerzo: r.esfuerzo, duracion: r.duracion || 0, usage: r.uso, error: r.ok ? null : r.error
      })
    }
  });

  let nota = null;
  let aAgy = false;
  const correr = async () => {
    const r = await lanzar(destino.eleccion, false);
    const motivo = esPlan && !r.ok && !r.cancelado && !corte.signal.aborted ? respaldo().motivoMotor(destino.motor, r) : null;
    const otro = motivo ? respaldo().eleccionDeRespaldo(config, destino.eleccion, 'lectura', { rol: destino.rol }) : null;
    if (!otro || !otro.eleccion) return r;
    const id = otro.eleccion.motor.id;
    nota = `${nombreDeMotor(destino.motor)} no pudo y siguió ${nombreDeMotor(id)}`;
    if (id === 'antigravity') { aAgy = true; return r; }
    return lanzar({ ...motores().elegirLlamada(null, destino.rol, { engine: id }), seleccion: 'defecto', fijo: false }, true);
  };

  let r;
  if (esPlan) {
    const ctx = {};
    await historial().conHistorial({
      name: 'agy_plan', args: { cwd, task: pedido }, contexto: ctx, config,
      llamar: async () => {
        r = await correr();
        // El que marca que un motor corrió es quien llama: un rechazo antes de lanzar (`pasos: 0`) no se registra.
        if (!aAgy && (r.ok || (r.pasos || 0) > 0)) {
          Object.assign(ctx.corrida || {}, { lanzo: true, motor: r.motor, via: nota ? 'respaldo' : 'directo', modelo: r.modelo || null, esfuerzo: r.esfuerzo || null, anulado: false, cancelado: Boolean(r.cancelado) });
        }
        return { isError: !r.ok, content: [{ type: 'text', text: redactar(r.ok ? r.texto : String(r.error || 'Sin detalle.')) }] };
      }
    });
  } else r = await correr();

  if (aAgy) return { aAgy: true, nota };
  const cancelled = Boolean(r.cancelado) || (!r.ok && corte.signal.aborted);
  return {
    success: Boolean(r.ok) && !cancelled, cancelled, error: r.ok ? null : String(r.error || r.motivo || 'Sin detalle.'),
    responseText: r.texto || '', conversationId: r.ok ? (conversationId || nuevoId()) : null, sinRespuesta: r.ok && !String(r.texto || '').trim(),
    durationSeconds: (Date.now() - desde) / 1000,
    api: {
      motor: r.motor || destino.motor, modelo: r.modeloReal || r.modelo || destino.modelo, esfuerzo: r.esfuerzo || null, nota, aviso: r.aviso || null,
      lecturas: r.lecturas || 0, pasos: r.pasos || 0, uso: r.uso || null, tocados: Array.isArray(r.tocados) ? r.tocados : []
    }
  };
}

const VISIBLES = 30;

/** La lista de archivos que escribió una tarea, o '' si no escribió ninguno. El contenido no sale: para eso está `/diff`. */
export function listaDeTocados(api) {
  const t = api?.tocados || [];
  if (!t.length) return '';
  const resto = t.length > VISIBLES ? `\n• …y ${t.length - VISIBLES} más` : '';
  return `*Archivos escritos (${t.length}):*\n${t.slice(0, VISIBLES).map((x) => `• \`${x.path}\` (${x.accion})`).join('\n')}${resto}`;
}
