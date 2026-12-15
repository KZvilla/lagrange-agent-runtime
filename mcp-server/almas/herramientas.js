'use strict';

/**
 * FEAT-242 D2 — Las herramientas de las almas: nombres, tipos, topes, lo que ve el modelo y su forma en texto. En un solo
 * lugar y sin dependencias: lo cargan `web-config.js` (y por él la puerta de agy), el hilo local, el bucle y el bot.
 *
 * `nombre` es lo que ve el modelo; `tipo`, lo que viaja hacia afuera del bucle (el bot, el diario, la v2 y Desktop): los
 * tipos de FEAT-172. `porTurno` y `porVuelta` son topes: el modelo pide dos `buscar_web` casi iguales juntas, antes de ver
 * nada (S0), y cada una es un lanzamiento de agy.
 */

const fn = (name, description, properties, required) => Object.freeze({
  type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } }
});

const MAX_CONSULTA = 300;
const MAX_URL = 2000;

const texto = (v, max) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
const numero = (v) => {
  const n = typeof v === 'string' && /^\s*r?\d{1,4}\s*$/i.test(v) ? Number(v.replace(/\D/g, '')) : v;
  return Number.isInteger(n) && n > 0 && n < 10000 ? n : null;
};
/** FEAT-242 D8 — Hasta 900 caracteres, cortados en una palabra: el tope de la línea `imagen:` (`bloque.MAX_IMAGEN`). */
const MAX_IMAGEN = 900;
const deImagen = (v) => {
  const t = texto(v, MAX_IMAGEN + 1);
  if (t.length <= MAX_IMAGEN) return t;
  const corte = t.lastIndexOf(' ');
  return (corte > MAX_IMAGEN / 2 ? t.slice(0, corte) : t.slice(0, MAX_IMAGEN)).trimEnd();
};
/** De qué parte un cambio: `'foto'`, `'anterior'` o los números; `null` si no se entiende. */
const desdeDe = (v) => {
  if (typeof v === 'string' && /^\s*(foto|anterior)\s*$/i.test(v)) return v.trim().toLowerCase();
  const crudos = Array.isArray(v) ? v : typeof v === 'string' ? v.match(/\d{1,6}/g) || [] : [v];
  const nums = [...new Set(crudos.map((x) => Number(typeof x === 'string' ? x.replace(/^\s*#?\s*/, '') : x)))].filter((n) => Number.isInteger(n) && n > 0 && n < 1000000);
  return nums.length ? nums.slice(0, 8) : null;
};
/** Lo primero que dice el resultado de un `pedir_imagen` aceptado: por esto se sabe, al releer el hilo, cuál se hizo. */
const ANOTADA = '[Anotada: la imagen se hace después de tu respuesta.';

const conConsulta = (a) => { const consulta = texto(a.consulta, MAX_CONSULTA); return consulta ? { consulta } : null; };

/** FEAT-244 (R2 F9) — El número de un pendiente o un aviso: `4`, `"4"` o `"p4"` (`"a4"` para un aviso), con su letra. */
const numeroCon = (letra) => {
  const re = new RegExp(`^\\s*#?${letra}?\\s*\\d{1,6}\\s*$`, 'i');
  return (v) => {
    const n = typeof v === 'string' && re.test(v) ? Number(v.replace(/\D/g, '')) : v;
    return Number.isInteger(n) && n > 0 && n < 1000000 ? n : null;
  };
};
const numeroDePendiente = numeroCon('p');
const numeroDeAviso = numeroCon('a');
const numeroDeEncargo = numeroCon('e');
/** FEAT-249 D1 — Topes de los textos de un encargo. */
const MAX_TAREA = 600;
const MAX_NOMBRE_CARPETA = 40;
const DESC_ENCARGO = 'Encarga un trabajo largo de lectura a un agente que corre aparte: lee una carpeta habilitada por el usuario (código o documentos) y te devuelve un informe, que llega DESPUÉS, en otro mensaje (no en esta respuesta). Solo cuando el usuario lo pide o lo acuerdan, y para algo que necesita leer muchos archivos; nunca por costumbre. Solo lee: no cambia nada, así que no sirve para un pedido de cambio: no la uses en su lugar ni le digas al usuario que algo va a cambiar. Devuelve el número (e3) y si quedó en cola o esperando el OK del usuario: decíselo.';
/** FEAT-252 D1 — Los topes de un encargo de cambio escrito por el alma. */
const MAX_TITULO_CAMBIO = 80;
const MAX_TAREAS_CAMBIO = 6;
const MAX_LISTO = 300;
const MAX_NOMBRE_PREPARADO = 40;
const DESC_CAMBIO = 'Encarga un CAMBIO de código a un agente que corre aparte, sobre una carpeta que acepta cambios: trabaja en una rama nueva, tarea por tarea, y el usuario lo revisa y decide si lo aplica (nunca se aplica solo). El resultado llega DESPUÉS, en otro mensaje. Solo cuando el usuario lo pide o lo acuerdan. Dos formas, una u otra: (1) `titulo` y `tareas` (de 1 a 6, en orden; cada una un cambio chico que se puede revisar solo, con `detalle` claro y completo, porque el agente no lee esta charla, y `listo_cuando` si se puede verificar); (2) `preparado`: el nombre de un encargo ya armado por el usuario (mirá encargos_preparados), que va tal cual, con una `nota` opcional. Devuelve el número (e3) y si quedó en cola o esperando el OK del usuario: decíselo.';
/** FEAT-245 — El argumento `repite`. */
const ARG_REPITE = { type: 'string', description: 'Solo si pide que se repita: "diario", "lun-vie", "lun,mie,vie", "semanal" o "mensual".' };
/** FEAT-244 D1 — Topes de los textos. `cuando` lo interpreta `cuando.js`: acá solo se recorta. */
const MAX_PENDIENTE = 300;
const MAX_NOTA = 200;
const MAX_CUANDO = 40;
/** FEAT-245 D3 — `repite` lo interpreta `cuando.js` (`repeticion`): acá solo se recorta. */
const MAX_REPITE = 60;
const FRASE_REPITE = ' Si te pide que se repita, `repite`: "diario", "lun-vie", "lun,mie,vie", "semanal" o "mensual"; la hora es la de `cuando`.';
const DESC_AVISO = 'Agenda un aviso: a esa hora le escribís al usuario. Solo cuando te lo pide o lo acuerdan. `cuando`: "en 20m", "en 2h", "en 3d" o la fecha y hora, "2026-12-12 09:00".';
const FIN_AVISO = ' Devuelve el número (a3) y la hora exacta: confirmásela.';
/** FEAT-251 D1 — La tarea de un aviso: lo que el alma hace a esa hora (el mismo tope que la de un encargo). */
const ARG_TAREA = { type: 'string', description: 'Opcional: si a esa hora tenés que hacer algo (buscar, leer un link, encargar una lectura) y después contárselo, escribí acá qué, claro y completo: es una instrucción para vos. Si solo es recordarle algo, no la uses.' };
const ARGS_AVISO = {
  cuando: { type: 'string', description: '"en 20m", "en 2h", "en 3d" o "AAAA-MM-DD HH:MM".' },
  texto: { type: 'string', description: 'De qué le avisás, en pocas palabras.' }
};

const HERRAMIENTAS = Object.freeze({
  buscar_memoria: Object.freeze({
    tipo: 'archivo', porTurno: 3, porVuelta: 3, falta: 'falta la consulta',
    limpiar: conConsulta,
    linea: (a) => `buscar: ${a.consulta}`,
    definicion: fn('buscar_memoria', 'Busca en tu archivo de recuerdos: lo que guardaste de charlas anteriores y ya no tenés a la vista. Usala si el usuario habla de algo que pasó antes y no lo recordás.',
      { consulta: { type: 'string', description: 'Palabras de lo que buscás.' } }, ['consulta'])
  }),
  buscar_web: Object.freeze({
    tipo: 'web', porTurno: 2, porVuelta: 1, falta: 'falta la consulta',
    limpiar: conConsulta,
    linea: (a) => `buscar-web: ${a.consulta}`,
    definicion: fn('buscar_web', 'Busca en internet. Para lo actual o lo que no sabés con seguridad. Una sola búsqueda por vez: mirá lo que trae antes de pedir otra. La consulta se le muestra al usuario. Devuelve resultados numerados (r1, r2…).',
      { consulta: { type: 'string', description: 'Hasta 12 palabras.' } }, ['consulta'])
  }),
  leer_link: Object.freeze({
    tipo: 'link', porTurno: 2, porVuelta: 2, falta: 'falta el número del resultado o el link',
    // Con los dos, gana el número: la URL de un resultado el alma no la ve entera.
    limpiar: (a) => {
      const resultado = numero(a.resultado);
      if (resultado) return { resultado };
      const url = texto(a.url, MAX_URL);
      const comoNumero = numero(url);
      return comoNumero ? { resultado: comoNumero } : url ? { url } : null;
    },
    linea: (a) => `leer-link: ${a.resultado ? `r${a.resultado}` : a.url}`,
    definicion: fn('leer_link', 'Lee una página entera: un resultado de buscar_web por su número, o un link que escribió el usuario.', {
      resultado: { type: 'integer', description: 'El número del resultado (3 para r3).' },
      url: { type: 'string', description: 'Un link que escribió el usuario, tal cual.' }
    }, [])
  }),
  // D8 — Una por respuesta: lo cuenta quien ejecuta, porque un rechazo se puede corregir. Los topes de acá son el techo.
  pedir_imagen: Object.freeze({
    tipo: 'imagen', porTurno: 4, porVuelta: 4, falta: 'falta `escena`, o `cambio` con `desde`',
    limpiar: (a) => {
      const escena = deImagen(a.escena);
      const cambio = deImagen(a.cambio);
      const conDesde = a.desde !== undefined && a.desde !== null && a.desde !== '' && !(Array.isArray(a.desde) && !a.desde.length);
      const desde = conDesde ? desdeDe(a.desde) : null;
      if (conDesde && !desde) return null;
      // Con `desde`, es un cambio aunque lo haya escrito en `escena`; un `cambio` sin `desde` sale de la última.
      if (desde || (cambio && !escena)) return cambio || escena ? { cambio: cambio || escena, desde: desde || 'anterior' } : null;
      return escena ? { escena } : null;
    },
    linea: (a) => (a.escena ? `imagen: ${a.escena}` : Array.isArray(a.desde) ? `imagen-desde ${a.desde.map((n) => `#${n}`).join(' ')}: ${a.cambio}` : `imagen-desde-${a.desde}: ${a.cambio}`),
    definicion: fn('pedir_imagen', 'Hace UNA imagen, que llega después de tu respuesta. Cuando el usuario te la pide, o cuando suma de verdad; nunca por costumbre. Para una nueva, `escena`: quién o qué, dónde, cómo se ve, el estilo y lo que no tiene que aparecer (quien la dibuja no lee esta charla ni ve tus otras imágenes). Para cambiar una que ya existe, `cambio` (solo lo que cambia, sin repetir lo que se conserva) y `desde`.', {
      escena: { type: 'string', description: 'La escena entera de una imagen nueva, en tus palabras.' },
      cambio: { type: 'string', description: 'Qué cambiar de una que ya existe.' },
      desde: { description: '"anterior" (la última de esta charla), "foto" (la que mandó el usuario en este mensaje) o los números de las tuyas, p. ej. [7].', anyOf: [{ type: 'string', enum: ['anterior', 'foto'] }, { type: 'array', items: { type: 'integer' } }] }
    }, [])
  }),
  ver_imagen: Object.freeze({
    tipo: 'ver-imagen', porTurno: 2, porVuelta: 2, falta: 'falta el número de la imagen',
    limpiar: (a) => {
      const n = typeof a.numero === 'string' && /^\s*#?\d{1,6}\s*$/.test(a.numero) ? Number(a.numero.replace(/\D/g, '')) : a.numero;
      return Number.isInteger(n) && n > 0 && n < 1000000 ? { numero: n } : null;
    },
    linea: (a) => `ver-imagen: #${a.numero}`,
    definicion: fn('ver_imagen', 'Mirás de nuevo una imagen tuya, por su número. Para contar cómo salió o compararla, si ya no la tenés a la vista.',
      { numero: { type: 'integer', description: 'El número de la imagen (7 para la #7).' } }, ['numero'])
  }),
  // FEAT-244 D1 — Al final de la lista: las que ya estaban no cambian de orden (D5, la caché).
  anotar_pendiente: Object.freeze({
    tipo: 'pendiente', porTurno: 3, porVuelta: 3, falta: 'falta el texto',
    limpiar: (a) => { const t = texto(a.texto, MAX_PENDIENTE); return t ? { texto: t } : null; },
    linea: (a) => `pendiente: ${a.texto}`,
    definicion: fn('anotar_pendiente', 'Anota algo que queda por hacer, tuyo o del usuario, para no perderlo. Cuando el usuario te lo pide o cuando de la charla sale algo concreto para después; nunca por costumbre. Devuelve su número (p4).',
      { texto: { type: 'string', description: 'Lo que queda por hacer, en pocas palabras y como lo diría el usuario.' } }, ['texto'])
  }),
  ver_pendientes: Object.freeze({
    tipo: 'ver-pendientes', porTurno: 2, porVuelta: 1, falta: '',
    limpiar: () => ({}),
    linea: () => 'ver-pendientes',
    definicion: fn('ver_pendientes', 'Lista los pendientes abiertos y los avisos que agendaste. Usala si el usuario pregunta qué quedaba por hacer o retoma algo que anotaron.', {}, [])
  }),
  cerrar_pendiente: Object.freeze({
    tipo: 'cerrar-pendiente', porTurno: 5, porVuelta: 5, falta: 'falta el número del pendiente',
    limpiar: (a) => {
      const numero = numeroDePendiente(a.numero);
      if (!numero) return null;
      const nota = texto(a.nota, MAX_NOTA);
      return { numero, ...(nota ? { nota } : {}) };
    },
    linea: (a) => `cerrar-pendiente: p${a.numero}`,
    definicion: fn('cerrar_pendiente', 'Marca un pendiente como hecho o descartado, por su número.', {
      numero: { type: 'integer', description: 'El número del pendiente (3 para p3).' },
      nota: { type: 'string', description: 'Opcional: cómo terminó, en pocas palabras.' }
    }, ['numero'])
  }),
  programar_aviso: Object.freeze({
    tipo: 'aviso', porTurno: 2, porVuelta: 2, falta: 'falta `cuando` o el texto',
    limpiar: (a) => {
      const cuando = texto(a.cuando, MAX_CUANDO);
      const t = texto(a.texto, MAX_PENDIENTE);
      // FEAT-245 (R1 F1) — `repite` se conserva aunque esté apagado: el ejecutor lo ve y lo rechaza, no se pierde callado.
      const repite = texto(a.repite, MAX_REPITE);
      if (!cuando || !t) return null;
      // FEAT-251 D1 — Una tarea más larga que el tope no se corta (como H6): se rechaza con el motivo y el alma la acorta.
      const tarea = texto(a.tarea, MAX_TAREA * 20);
      if (tarea.length > MAX_TAREA) return { error: `la tarea tiene ${tarea.length} caracteres y el tope es ${MAX_TAREA}: escribila más corta y volvé a agendar` };
      return { cuando, texto: t, ...(repite ? { repite } : {}), ...(tarea ? { tarea } : {}) };
    },
    linea: (a) => `aviso: ${a.cuando} · ${a.texto}${a.repite ? ` · repite ${a.repite}` : ''}${a.tarea ? ' · 🔧' : ''}`,
    // FEAT-245 D3 — Con los avisos que se repiten prendidos (por defecto). Apagados, `DEFINICION_SIN_REPITE`.
    // FEAT-251 D4 — Con las dos casillas prendidas (por defecto): la de FEAT-245 más `tarea` al final.
    definicion: fn('programar_aviso', `${DESC_AVISO}${FRASE_REPITE}${FIN_AVISO}`, { ...ARGS_AVISO, repite: ARG_REPITE, tarea: ARG_TAREA }, ['cuando', 'texto'])
  }),
  cancelar_aviso: Object.freeze({
    tipo: 'cancelar-aviso', porTurno: 3, porVuelta: 3, falta: 'falta el número del aviso',
    limpiar: (a) => { const numero = numeroDeAviso(a.numero); return numero ? { numero } : null; },
    linea: (a) => `cancelar-aviso: a${a.numero}`,
    definicion: fn('cancelar_aviso', 'Cancela un aviso que agendaste, por su número.',
      { numero: { type: 'integer', description: 'El número del aviso (2 para a2).' } }, ['numero'])
  }),
  // FEAT-249 D1 — Al final de la lista: las de antes no cambian de orden (FEAT-242 D5, la caché).
  encargar: Object.freeze({
    tipo: 'encargo', porTurno: 1, porVuelta: 1, falta: 'falta la tarea',
    limpiar: (a) => {
      // H6 — Una tarea más larga que el tope no se corta en silencio (el agente recibía el pedido por la mitad): se
      // rechaza con el motivo y el alma la reescribe más corta.
      const cruda = texto(a.tarea, MAX_TAREA * 20);
      if (!cruda) return null;
      if (cruda.length > MAX_TAREA) return { error: `la tarea tiene ${cruda.length} caracteres y el tope es ${MAX_TAREA}: escribila más corta y volvé a encargar` };
      const tarea = cruda;
      const carpeta = texto(a.carpeta, MAX_NOMBRE_CARPETA);
      return { tarea, ...(carpeta ? { carpeta } : {}) };
    },
    linea: (a) => `encargo: ${a.carpeta ? `${a.carpeta} · ` : ''}${a.tarea}`,
    definicion: fn('encargar', DESC_ENCARGO, {
      tarea: { type: 'string', description: 'Qué tiene que leer y qué te tiene que contestar, claro y completo: el agente no lee esta charla.' },
      carpeta: { type: 'string', description: 'El nombre de la carpeta habilitada. Si hay una sola, se puede omitir.' }
    }, ['tarea'])
  }),
  cancelar_encargo: Object.freeze({
    tipo: 'cancelar-encargo', porTurno: 3, porVuelta: 3, falta: 'falta el número del encargo',
    limpiar: (a) => { const numero = numeroDeEncargo(a.numero); return numero ? { numero } : null; },
    linea: (a) => `cancelar-encargo: e${a.numero}`,
    definicion: fn('cancelar_encargo', 'Cancela un encargo que todavía no terminó, por su número.',
      { numero: { type: 'integer', description: 'El número del encargo (2 para e2).' } }, ['numero'])
  }),
  // FEAT-252 D1 — Al final: las de antes no cambian de orden (FEAT-242 D5). Solo con los cambios prendidos (D10).
  encargar_cambio: Object.freeze({
    tipo: 'encargo-cambio', porTurno: 1, porVuelta: 1, falta: 'faltan las tareas (o el nombre del preparado)',
    limpiar: (a) => limpiarCambio(a),
    linea: (a) => `encargo-cambio: ${a.carpeta ? `${a.carpeta} · ` : ''}${a.preparado ? `preparado ${a.preparado}` : `${a.titulo} (${(a.tareas || []).length} tareas)`}`,
    definicion: fn('encargar_cambio', DESC_CAMBIO, {
      carpeta: { type: 'string', description: 'El nombre de la carpeta que acepta cambios. Si hay una sola, se puede omitir.' },
      titulo: { type: 'string', description: `Forma 1: el título del cambio (hasta ${MAX_TITULO_CAMBIO}).` },
      tareas: {
        type: 'array', description: `Forma 1: de 1 a ${MAX_TAREAS_CAMBIO} tareas, en el orden en que se hacen.`,
        items: {
          type: 'object', additionalProperties: false, required: ['titulo', 'detalle'],
          properties: {
            titulo: { type: 'string', description: `Qué cambia, corto (hasta ${MAX_TITULO_CAMBIO}).` },
            detalle: { type: 'string', description: `Qué hacer, claro y completo (hasta ${MAX_TAREA}).` },
            listo_cuando: { type: 'string', description: `Opcional: cómo se sabe que quedó bien (hasta ${MAX_LISTO}).` }
          }
        }
      },
      preparado: { type: 'string', description: 'Forma 2: el nombre de un encargo armado (encargos_preparados).' },
      nota: { type: 'string', description: `Forma 2, opcional: contexto para el agente (hasta ${MAX_TAREA}). No cambia las tareas.` }
    }, [])
  }),
  encargos_preparados: Object.freeze({
    tipo: 'preparados', porTurno: 1, porVuelta: 1, falta: '',
    limpiar: () => ({}),
    linea: () => 'preparados',
    definicion: fn('encargos_preparados', 'Lista los encargos de cambio ya armados por el usuario (nombre, título, carpeta y cuántas tareas). Usala si el usuario te pide tomar uno, para encargarlo con encargar_cambio.', {}, [])
  })
});

/**
 * FEAT-252 D1 — Los argumentos de `encargar_cambio`. Lo que pasa de un tope se rechaza con el motivo, no se corta (H6).
 * `null` si no trae ninguna de las dos formas.
 */
function limpiarCambio(a) {
  const largo = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '');
  const carpeta = texto(a.carpeta, MAX_NOMBRE_CARPETA);
  const preparado = largo(a.preparado);
  const conTareas = a.tareas !== undefined && a.tareas !== null;
  if (preparado) {
    if (conTareas || largo(a.titulo)) return { error: 'o tareas o un preparado, no las dos cosas' };
    if (preparado.length > MAX_NOMBRE_PREPARADO) return { error: `«${preparado.slice(0, 40)}…» no es el nombre de un preparado` };
    const nota = largo(a.nota);
    if (nota.length > MAX_TAREA) return { error: `la nota tiene ${nota.length} caracteres y el tope es ${MAX_TAREA}: escribila más corta y volvé a encargar` };
    return { preparado, ...(carpeta ? { carpeta } : {}), ...(nota ? { nota } : {}) };
  }
  if (!conTareas) return null;
  if (largo(a.nota)) return { error: 'la nota es solo para un preparado' };
  const titulo = largo(a.titulo);
  if (!titulo) return { error: 'falta el título del encargo' };
  if (titulo.length > MAX_TITULO_CAMBIO) return { error: `el título tiene ${titulo.length} caracteres y el tope es ${MAX_TITULO_CAMBIO}` };
  if (!Array.isArray(a.tareas) || !a.tareas.length) return { error: 'tareas tiene que ser una lista de 1 a 6' };
  if (a.tareas.length > MAX_TAREAS_CAMBIO) return { error: `son ${a.tareas.length} tareas y el tope es ${MAX_TAREAS_CAMBIO}: juntá las más chicas o encargá en dos veces` };
  const tareas = [];
  for (let i = 0; i < a.tareas.length; i++) {
    const t = a.tareas[i];
    if (!t || typeof t !== 'object' || Array.isArray(t)) return { error: `la tarea ${i + 1} tiene que ser { titulo, detalle, listo_cuando? }` };
    const tt = largo(t.titulo);
    const detalle = largo(t.detalle);
    const listo = largo(t.listo_cuando);
    if (!tt || !detalle) return { error: `a la tarea ${i + 1} le falta ${tt ? 'el detalle' : 'el título'}` };
    if (tt.length > MAX_TITULO_CAMBIO) return { error: `el título de la tarea ${i + 1} tiene ${tt.length} caracteres y el tope es ${MAX_TITULO_CAMBIO}` };
    if (detalle.length > MAX_TAREA) return { error: `el detalle de la tarea ${i + 1} tiene ${detalle.length} caracteres y el tope es ${MAX_TAREA}` };
    if (listo.length > MAX_LISTO) return { error: `el «listo cuando» de la tarea ${i + 1} tiene ${listo.length} caracteres y el tope es ${MAX_LISTO}` };
    tareas.push({ titulo: tt, detalle, ...(listo ? { listo } : {}) });
  }
  return { titulo, tareas, ...(carpeta ? { carpeta } : {}) };
}

/** FEAT-244 — Los tipos de pendientes y avisos. */
const DE_PENDIENTES = Object.freeze(['pendiente', 'ver-pendientes', 'cerrar-pendiente', 'aviso', 'cancelar-aviso']);
/** FEAT-249 — Los tipos de los encargos: solo con la casilla prendida y al menos una carpeta habilitada (D3, D9). */
const DE_ENCARGOS = Object.freeze(['encargo', 'cancelar-encargo']);
const encargosDeLaConfig = (config) => Boolean(config && config.almasEncargos !== false && Array.isArray(config.almasEncargosCarpetas) && config.almasEncargosCarpetas.length);
/** FEAT-252 D1, D10 — Los de cambio: con la casilla global prendida (`true`) y alguna carpeta con `cambios: true`. */
const DE_CAMBIOS = Object.freeze(['encargo-cambio', 'preparados']);
const cambiosDeLaConfig = (config) => Boolean(encargosDeLaConfig(config) && config.almasEncargosCambios === true && config.almasEncargosCarpetas.some((c) => c && c.cambios === true));

/** FEAT-242 S2 (H2) — Con `leer_link` apagada y la web prendida, buscar no reemplaza a leer: el alma lo tiene que saber. */
const SIN_LEER = 'No podés abrir páginas: leer links está apagado en Ajustes. Si el usuario te pasa un link, decíselo; una búsqueda trae fragmentos, no la página.';

const NOMBRES = Object.freeze(Object.keys(HERRAMIENTAS));
/** Lo que se puede apagar en Ajustes. */
const APAGABLES = NOMBRES;
/** Las de imágenes: solo existen como herramienta nativa, y solo si las imágenes están prendidas para esa alma. */
const DE_IMAGEN = Object.freeze(['imagen', 'ver-imagen']);

const definida = (nombre) => (typeof nombre === 'string' && Object.hasOwn(HERRAMIENTAS, nombre) ? HERRAMIENTAS[nombre] : null);
const nombreDeTipo = (tipo) => NOMBRES.find((n) => HERRAMIENTAS[n].tipo === tipo) || null;

/** Los argumentos con sus tipos y topes, o `null` si falta lo necesario (o la herramienta no existe). */
function limpiarArgs(nombre, args) {
  const h = definida(nombre);
  return h && args && typeof args === 'object' && !Array.isArray(args) ? h.limpiar(args) : null;
}

/** Cómo se lee ese pedido en un hilo en texto: la línea de FEAT-172. */
function lineaDe(nombre, args) {
  const h = definida(nombre);
  return h ? h.linea(args || {}) : '';
}

/** `['pedir_imagen', …]` sin repetidos y en orden fijo, o `undefined` si algo no es un nombre de la lista. */
function normalizarFuera(v) {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v) || v.some((n) => !APAGABLES.includes(n))) return undefined;
  return APAGABLES.filter((n) => v.includes(n));
}

/**
 * D5 — Los tipos que ofrece la config, siempre en el mismo orden: depende solo de los ajustes, nunca del turno, para que la
 * lista no cambie en medio de un hilo y tire la caché. `imagenes`: si están prendidas para esa alma en la config.
 */
function tiposDeLaConfig(config, { imagenes = false } = {}) {
  const fuera = (config && config.almasHerramientasFuera) || [];
  const sinWeb = Boolean(config && config.almasWeb === 'apagada');
  const conEncargos = encargosDeLaConfig(config);
  const conCambios = cambiosDeLaConfig(config);
  return NOMBRES.filter((n) => !fuera.includes(n)).map((n) => HERRAMIENTAS[n].tipo).filter((t) => !(sinWeb && (t === 'web' || t === 'link')) && (imagenes || !DE_IMAGEN.includes(t)) && (conEncargos || !DE_ENCARGOS.includes(t)) && (conCambios || !DE_CAMBIOS.includes(t)));
}

/** FEAT-245 D3 — `programar_aviso` con `almas_avisos_repetidos: false`: la de FEAT-244, sin `repite` (ni `tarea`). */
const DEFINICION_SIN_REPITE = fn('programar_aviso', `${DESC_AVISO}${FIN_AVISO}`, ARGS_AVISO, ['cuando', 'texto']);
/**
 * FEAT-251 D4 (R1 F6) — Las cuatro formas de `programar_aviso`, según las dos casillas; cada una fija, así la lista no
 * cambia en medio de un hilo (FEAT-242 D5).
 */
const DEFINICIONES_AVISO = Object.freeze({
  'repite+tarea': HERRAMIENTAS.programar_aviso.definicion,
  repite: fn('programar_aviso', `${DESC_AVISO}${FRASE_REPITE}${FIN_AVISO}`, { ...ARGS_AVISO, repite: ARG_REPITE }, ['cuando', 'texto']),
  tarea: fn('programar_aviso', `${DESC_AVISO}${FIN_AVISO}`, { ...ARGS_AVISO, tarea: ARG_TAREA }, ['cuando', 'texto']),
  ninguna: DEFINICION_SIN_REPITE
});
const definicionAviso = (repetidos, tarea) => DEFINICIONES_AVISO[repetidos && tarea ? 'repite+tarea' : repetidos ? 'repite' : tarea ? 'tarea' : 'ninguna'];

/**
 * Las definiciones de esos tipos, como van en `tools`. FEAT-245 — `repetidos` sale de los ajustes (nunca del turno), así
 * la lista sigue estable (FEAT-242 D5).
 */
const definicionesDe = (tipos, { repetidos = true, tarea = true } = {}) => NOMBRES.filter((n) => tipos.includes(HERRAMIENTAS[n].tipo)).map((n) => {
  if (n === 'programar_aviso') return definicionAviso(repetidos, tarea);
  const d = HERRAMIENTAS[n].definicion;
  return n === 'buscar_web' && !tipos.includes('link') ? { ...d, function: { ...d.function, description: `${d.function.description} ${SIN_LEER}` } } : d;
});

/** D8 — Los argumentos de `pedir_imagen` en la forma de `bloque.parsearImagen`: de ahí en más corre el código de siempre. */
const imagenDeArgs = ({ escena, cambio, desde }) => ({
  texto: escena || cambio, desdeFoto: desde === 'foto', desdeAnterior: desde === 'anterior', ...(Array.isArray(desde) ? { nums: desde } : {})
});
/** La inversa, para un pedido que el alma escribió en texto (D4.6). */
const argsDeImagen = (l) => (l.nums || l.desdeFoto || l.desdeAnterior ? { cambio: l.texto, desde: l.nums || (l.desdeFoto ? 'foto' : 'anterior') } : { escena: l.texto });

/** FEAT-245 D3 — Si el alma puede agendar avisos que se repiten: `almas_avisos_repetidos`, prendido salvo `false`. */
const repetidosDeLaConfig = (config) => !(config && config.almasAvisosRepetidos === false);
/** FEAT-251 D4 — `almas_avisos_tarea`: prendida salvo `false`. */
const tareaDeLaConfig = (config) => !(config && config.almasAvisosTarea === false);
/** FEAT-251 D3 — `almas_avisos_encargan`: apagada salvo `true` (gasta cupo sin el usuario delante). */
const avisosEncarganDeLaConfig = (config) => Boolean(config && config.almasAvisosEncargan === true);

module.exports = { DE_ENCARGOS, encargosDeLaConfig, DE_CAMBIOS, cambiosDeLaConfig, limpiarCambio, MAX_TITULO_CAMBIO, MAX_TAREAS_CAMBIO, MAX_LISTO, MAX_TAREA, repetidosDeLaConfig, tareaDeLaConfig, avisosEncarganDeLaConfig, DEFINICION_SIN_REPITE, DEFINICIONES_AVISO, definicionAviso, HERRAMIENTAS, NOMBRES, APAGABLES, DE_IMAGEN, DE_PENDIENTES, MAX_CONSULTA, MAX_IMAGEN, ANOTADA, SIN_LEER, imagenDeArgs, argsDeImagen, definida, nombreDeTipo, limpiarArgs, lineaDe, normalizarFuera, tiposDeLaConfig, definicionesDe };
