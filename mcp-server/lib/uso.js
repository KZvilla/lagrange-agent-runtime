/**
 * FEAT-069 — Dónde vive el uso de agy que cuenta Lagrange, y un resumen para
 * mostrarlo.
 *
 * El archivo lo escribe el MCP (`recordUsage` en `index.js`, con su lock y su
 * escritura atómica). Acá no se escribe nada: `resumenUso` es una proyección de
 * solo lectura para la consola, con los campos que se muestran y nada más
 * —nunca la ruta del archivo, que diría el usuario y su carpeta—.
 * `loadUsage` sigue en `index.js` con el objeto completo: si esta proyección
 * se escribiera, se perderían los contadores que no lista.
 *
 * BE-039 — El uso sabe qué motor corrió cada llamada. `registrarLlamada({…})`
 * es la firma nueva; el `registrar(...)` posicional queda como envoltorio con
 * `motor: 'antigravity'`, así que sus llamadas no cambian. Campos nuevos, sin
 * romper el archivo existente: `motor`, `modelo_real`, `costo_usd` y `origen`
 * en `last_call`; `por_motor` en `session` y `today`; `cuota.claude` con la
 * última utilización vista de la suscripción. `quota_status` sigue siendo de agy.
 *
 * FEAT-202 S4 (D5) — Antes `uso-agy.js` (queda como reexport hasta S7): el uso
 * de todos los motores. El archivo de datos no se mueve. Tres campos nuevos, sin
 * tocar los de antes, así un archivo viejo se lee igual: `last_call_por_motor`
 * (la última llamada de cada clave de motor, `motor` o `motor@cuenta`;
 * `last_call` sigue siendo la última de todas), `por_tool` dentro de cada
 * `por_motor` (las llamadas por tool de ese motor) y la clave del hilo por
 * `(motor, hilo)` (`claveHilo`: la de agy es el id solo, como siempre).
 *
 * FEAT-074 — `cuota.antigravity` llega de `/usage` (`lib/cuota-agy.js`), por
 * grupo (`grupos.gemini`, `grupos.claude_gpt`), con la cuenta enmascarada y su
 * hash. La escribe `registrarCuota`: no es una llamada.
 */
const fs = require('node:fs');
const path = require('node:path');

const USAGE_LOCK_STALE_MS = 8000;
const USAGE_LOCK_WAIT_MS = 3500;

// BE-079 — Cuántos hilos se recuerdan (los más recientes por `ts`).
const TOPE_HILOS_USO = 300;
const CAMPOS_USO = ['inp', 'out', 'think', 'cache', 'total'];

/**
 * FEAT-202 S4 (D5) — La clave de un hilo en `uso_por_hilo`: `(motor, hilo)`. La de agy es el id solo (los archivos de
 * antes no cambian); la de otro motor lleva el prefijo, así dos motores con el mismo id no se descuentan entre sí.
 *
 * FEAT-202 S6 (D3) — Con la cuenta: `motor@cuenta:id` (`claude@trabajo:<uuid>`). La de agy sigue siendo el id solo, que
 * es como se lee una entrada sin prefijo: de antigravity (desvío de D3, que pedía `antigravity:id`; ver el plan).
 */
function claveHilo(motor, conversationId, cuenta = null) {
  if (!motor || (motor === 'antigravity' && !cuenta)) return conversationId;
  return `${motor}${cuenta ? `@${cuenta}` : ''}:${conversationId}`;
}

const RE_CLAVE_HILO = /^([a-z][a-z0-9-]{0,31})(?:@([a-z0-9][a-z0-9-]{0,31}))?:(.+)$/;

/**
 * FEAT-202 S6 (D3) — De quién es un hilo: `{ clave, motor, cuenta, entrada }`, o `null` si no está registrado (quien
 * llama lo trata como de agy, como antes). Sin `motor`, busca primero la clave sin prefijo (agy) y después cualquier
 * `motor@cuenta:id`.
 */
function buscarHilo(mapa, conversationId, { motor = null, cuenta = null } = {}) {
  if (!conversationId || !mapa || typeof mapa !== 'object' || Array.isArray(mapa)) return null;
  const valida = (e) => e && typeof e === 'object';
  if (motor) {
    const clave = claveHilo(motor, conversationId, cuenta);
    return valida(mapa[clave]) ? { clave, motor, cuenta: cuenta || null, entrada: mapa[clave] } : null;
  }
  if (valida(mapa[conversationId])) return { clave: conversationId, motor: 'antigravity', cuenta: null, entrada: mapa[conversationId] };
  for (const [clave, entrada] of Object.entries(mapa)) {
    const m = RE_CLAVE_HILO.exec(clave);
    if (m && m[3] === conversationId && valida(entrada)) return { clave, motor: m[1], cuenta: m[2] || null, entrada };
  }
  return null;
}

/**
 * BE-079 — Lo que sumó este turno de un hilo de agy, a partir del acumulado que
 * informa agy y el último guardado para ese hilo (`datos.uso_por_hilo`, que se
 * actualiza acá). Si el acumulado baja (un hilo que agy reinició, o un id
 * reusado), se toma como hilo nuevo: cuenta entero. Nunca negativo. La
 * duración solo se descuenta si también viene acumulada.
 */
function deltaDelHilo(datos, conversationId, bruto, { duracionAcumulada = false, ahora = new Date(), meta = {} } = {}) {
  if (!datos.uso_por_hilo || typeof datos.uso_por_hilo !== 'object' || Array.isArray(datos.uso_por_hilo)) datos.uso_por_hilo = {};
  const previo = datos.uso_por_hilo[conversationId];
  const reinicio = !previo || bruto.total < (previo.total || 0);
  const delta = {};
  for (const c of CAMPOS_USO) delta[c] = reinicio ? bruto[c] : Math.max(0, bruto[c] - (previo[c] || 0));
  delta.dur = !duracionAcumulada || reinicio ? bruto.dur : Math.max(0, bruto.dur - (previo.dur || 0));
  datos.uso_por_hilo[conversationId] = {
    ...Object.fromEntries(CAMPOS_USO.map((c) => [c, bruto[c]])),
    dur: duracionAcumulada ? bruto.dur : (reinicio ? 0 : previo.dur || 0) + bruto.dur,
    ts: ahora.toISOString(),
    ...metaDelHilo(previo, meta, ahora)
  };
  podarHilos(datos);
  return delta;
}

/**
 * FEAT-180 — Con qué modelo, esfuerzo y tool nació (o se usó por última vez) un
 * hilo de agy. Un turno que no trae un campo conserva el del turno anterior:
 * al retomar no se pasa `--model`, así que el turno 2 no sabe el modelo por sí solo.
 */
function metaDelHilo(previo, { modelo = null, esfuerzo = null, herramienta = null, agente = null } = {}, ahora = new Date()) {
  const p = previo || {};
  return {
    modelo: modelo || p.modelo || null,
    esfuerzo: esfuerzo || p.esfuerzo || null,
    herramienta: herramienta || p.herramienta || null,
    // FEAT-183 — Agente con el que nació el hilo. Un turno sin agente
    // conserva el anterior, igual que modelo/esfuerzo.
    agente: agente || p.agente || null,
    visto_en: ahora.toISOString()
  };
}

function podarHilos(datos) {
  const claves = Object.keys(datos.uso_por_hilo);
  if (claves.length <= TOPE_HILOS_USO) return;
  const cuando = (k) => String(datos.uso_por_hilo[k].visto_en || datos.uso_por_hilo[k].ts || '');
  claves.sort((a, b) => cuando(a).localeCompare(cuando(b)));
  for (const k of claves.slice(0, claves.length - TOPE_HILOS_USO)) delete datos.uso_por_hilo[k];
}

function rutaUso(env = process.env) {
  // FEAT-179 — Los tests lo redirigen: sin esto, un MCP de test leería la cuota
  // real del mantenedor y escribiría el registro de hilos en su archivo.
  if (String(env.LAGRANGE_USAGE_FILE || '').trim()) return path.resolve(env.LAGRANGE_USAGE_FILE);
  const home = env.HOME || env.USERPROFILE || '';
  return path.join(home, '.claude', 'antigravity-usage.json');
}

/**
 * FEAT-084 — «Hoy» es el día local de la máquina, no el UTC: en UTC−3 el día
 * UTC cambia a las 21:00 y el contador de hoy quedaba en cero tres horas por
 * noche. El archivo lo escriben procesos de esta misma máquina, así que todos
 * usan el mismo huso.
 */
function diaLocal(fecha = new Date()) {
  const dos = (n) => String(n).padStart(2, '0');
  return `${fecha.getFullYear()}-${dos(fecha.getMonth() + 1)}-${dos(fecha.getDate())}`;
}

const dormirSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// BE-050 — Códigos con los que Windows informa un lock en delete pending.
const OCUPADO_TRANSITORIO = new Set(['EPERM', 'EACCES', 'EBUSY']);
// BE-169 — Cubre una escritura en el lugar de un archivo grande; solo se agota con un archivo dañado u ocupado.
const LECTURA_ESPERA_MS = 250;
// BE-169 — Un temporal de esa caída se escribió justo antes; uno más lejano es de otra y traería datos viejos.
const RESCATE_VENTANA_MS = 60 * 1000;
// BE-168 — Corto: mientras espera tiene el lock, y un escritor degradado que espera pisa lo escrito en ese rato.
const RENAME_ESPERA_MS = 40;

/**
 * BE-165 — En Windows, `rename` sobre un archivo que otro proceso tiene abierto para
 * leer falla con EPERM/EACCES/EBUSY. Los lectores no toman el lock (el
 * preflight de cuota de FEAT-179 lee en cada llamada), así que sin reintento la
 * escritura se perdía en silencio: medido con 2 lectores y 2 escritores, 451 de
 * 600 registros perdidos. Se reintenta con plazo; la lectura dura microsegundos.
 */
function renombrarConReintento(origen, destino, { esperaMs = RENAME_ESPERA_MS } = {}) {
  const limite = Date.now() + esperaMs;
  for (;;) {
    try { return fs.renameSync(origen, destino); } catch (err) {
      if (!OCUPADO_TRANSITORIO.has(err.code) || Date.now() >= limite) throw err;
      dormirSync(5);
    }
  }
}

/**
 * BE-168 — Con lectores seguidos, `rename` puede no entrar nunca: necesita un
 * instante sin ningún lector, y medido en Windows 11 tardó 8,7 s (hasta que los
 * lectores terminaron), durmiera o no entre intentos. Escribir en el lugar no
 * necesita ese instante: pierde la atomicidad, pero no el registro. Una lectura
 * a medias se reintenta en `leer`.
 */
function reemplazar(temporal, ruta, contenido, { esperaMs } = {}) {
  try {
    renombrarConReintento(temporal, ruta, { esperaMs });
  } catch (err) {
    if (!OCUPADO_TRANSITORIO.has(err.code)) throw err;
    fs.writeFileSync(ruta, contenido, 'utf8');
    fs.unlinkSync(temporal);
  }
}

// FEAT-086 — A qué modelo resolvió el alias de cada rol de claude.
const RE_ROL_RESOLUCION = /^(alma|consolidar):[a-z0-9][a-z0-9-]{0,63}$|^cast:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const RE_MOTOR_CLAUDE = /^claude(@([a-z0-9][a-z0-9-]{0,31}))?$/;
const TOPE_RESOLUCIONES = 200;

/**
 * FEAT-086 — La tabla de resoluciones con este turno sumado (pura). `rol` el del
 * sujeto (`alma:<clave>`, `cast:<nombre>`, `consolidar:<clave>`); `modelo` el
 * pedido (un alias o un ID); `modeloReal` el que informó Claude.
 *
 *   - Solo claude (`claude` o `claude@<cuenta>`): agy no informa qué modelo corrió.
 *   - `modeloReal === modelo` no suma nada: es el respaldo de "no informó", o un
 *     ID fijado que resolvió a sí mismo.
 *   - Mismo alias y cuenta, modelo distinto: guarda el `anterior` y marca
 *     `cambio_en` UNA vez; los turnos siguientes con el modelo nuevo no re-marcan.
 *   - Alias o cuenta distintos: el rol se reconfiguró; entrada nueva, sin marca.
 *
 * Tope de `TOPE_RESOLUCIONES` entradas: se descartan las vistas hace más tiempo.
 */
function actualizarResolucion(tabla, { rol, motor, modelo, modeloReal, ahora = new Date() } = {}) {
  const m = RE_MOTOR_CLAUDE.exec(String(motor || ''));
  if (!m || !rol || !RE_ROL_RESOLUCION.test(rol)) return null;
  if (typeof modelo !== 'string' || !modelo || typeof modeloReal !== 'string' || !modeloReal || modelo === modeloReal) return null;
  const salida = { ...(tabla && typeof tabla === 'object' && !Array.isArray(tabla) ? tabla : {}) };
  const cuenta = m[2] || null;
  const cuando = ahora.toISOString();
  const previa = salida[rol];
  const mismaConfig = previa && previa.alias === modelo && (previa.cuenta || null) === cuenta;
  if (mismaConfig && previa.modelo === modeloReal) {
    salida[rol] = { ...previa, visto_en: cuando };
  } else if (mismaConfig) {
    salida[rol] = {
      alias: modelo, cuenta, modelo: modeloReal, visto_en: cuando,
      anterior: { modelo: previa.modelo, hasta: previa.visto_en || null }, cambio_en: cuando
    };
  } else {
    salida[rol] = { alias: modelo, cuenta, modelo: modeloReal, visto_en: cuando, anterior: null, cambio_en: null };
  }
  const claves = Object.keys(salida);
  if (claves.length > TOPE_RESOLUCIONES) {
    claves.sort((a, b) => String(salida[a].visto_en || '').localeCompare(String(salida[b].visto_en || '')));
    for (const k of claves.slice(0, claves.length - TOPE_RESOLUCIONES)) delete salida[k];
  }
  return salida;
}

/**
 * BE-180 — Reconciliación de la ventana de error por grupo con una captura de
 * `/usage`. Es el invariante que faltaba: cuando una captura demuestra que un
 * grupo ya no está agotado, la ventana vieja de `fallback.cuotaPorGrupo` se
 * borra; si sigue agotado, se reemplaza por el reset real (no se conserva una
 * ventana más larga). Se ejecuta dentro de `registrarCuota`, en la misma
 * escritura y el mismo lock, así una captura manual (`agy_usage`) o el refresco
 * del preflight también limpian la ventana. No toca grupos ausentes de la
 * captura ni la ventana global `cuotaHasta`.
 */
function reconciliarFallbackConCuota(fallback, cuota, ahora = new Date()) {
  const base = fallback && typeof fallback === 'object' && !Array.isArray(fallback) ? fallback : {};
  const grupos = cuota && cuota.grupos && typeof cuota.grupos === 'object' && !Array.isArray(cuota.grupos) ? cuota.grupos : null;
  if (!grupos) return base;
  const t = ahora instanceof Date ? ahora.getTime() : (typeof ahora === 'number' ? ahora : Date.parse(ahora));
  const corte = Number.isFinite(t) ? t : Date.now();
  const visto = new Date(corte).toISOString();
  const previas = base.cuotaPorGrupo && typeof base.cuotaPorGrupo === 'object' && !Array.isArray(base.cuotaPorGrupo) ? base.cuotaPorGrupo : {};
  const siguiente = { ...previas };
  for (const [grupo, g] of Object.entries(grupos)) {
    if (!g || typeof g !== 'object') continue;
    const resets = [];
    for (const [uso, reinicio] of [[g.ventana_5h, g.resetea_5h], [g.ventana_7d, g.resetea_7d]]) {
      const r = Date.parse(reinicio || '');
      if (Number.isFinite(uso) && uso >= 1 && Number.isFinite(r) && r > corte) resets.push(r);
    }
    if (resets.length) {
      siguiente[grupo] = {
        hasta: new Date(Math.max(...resets)).toISOString(),
        visto_en: visto,
        fuente: cuota.fuente || 'usage-json'
      };
    } else {
      delete siguiente[grupo];
    }
  }
  const salida = { ...base };
  if (Object.keys(siguiente).length) salida.cuotaPorGrupo = siguiente;
  else delete salida.cuotaPorGrupo;
  return salida;
}

function crearAlmacenUso({ ruta = rutaUso(), ahora = () => new Date(), stderr = process.stderr } = {}) {
  const rutaLock = `${ruta}.lock`;
  const base = () => {
    const fecha = ahora();
    const hoy = diaLocal(fecha);
    return {
      session_started_at: fecha.toISOString(),
      session: {
        total_calls: 0,
        // Claves abiertas: cualquier tool nueva se suma sola.
        calls_by_tool: {
          run: 0, plan: 0, review: 0, audit: 0, research: 0, summary: 0, narrate: 0, say: 0,
          charla: 0, cast: 0, consolidar: 0
        },
        input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0,
        total_tokens: 0, total_duration_seconds: 0,
        por_motor: {}
      },
      today: { date: hoy, total_calls: 0, total_tokens: 0, total_duration_seconds: 0, por_motor: {} },
      last_call: null,
      quota_status: 'HEALTHY'
    };
  };

  function adquirir() {
    const limite = Date.now() + USAGE_LOCK_WAIT_MS;
    for (;;) {
      try { return fs.openSync(rutaLock, 'wx'); } catch (err) {
        // En Windows un `open(..., "wx")` que choca con el unlink de otro
        // proceso informa EPERM/EACCES en vez de EEXIST: el lock está en
        // delete pending. BE-050: ahí `existsSync` da false (medido en el 100 %
        // de los EPERM), así que no sirve de criterio; se espera acá mismo, con
        // deadline, sin pasar por el stat de abajo, que vuelve sin dormir.
        if (OCUPADO_TRANSITORIO.has(err.code)) {
          if (Date.now() < limite) { dormirSync(10); continue; }
          stderr.write(`[antigravity] No se pudo tomar el lock de uso: ${err.message}. Se escribe sin exclusión.\n`);
          return null;
        }
        if (err.code !== 'EEXIST') {
          stderr.write(`[antigravity] No se pudo tomar el lock de uso: ${err.message}. Se escribe sin exclusión.\n`);
          return null;
        }
        try {
          if (Date.now() - fs.statSync(rutaLock).mtimeMs > USAGE_LOCK_STALE_MS) { fs.unlinkSync(rutaLock); continue; }
        } catch { continue; }
        if (Date.now() >= limite) { stderr.write('[antigravity] Lock de uso ocupado; Se escribe sin exclusión.\n'); return null; }
        dormirSync(10);
      }
    }
  }

  function liberar(fd) {
    if (fd === null) return;
    try { fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(rutaLock); } catch {}
  }

  // BE-168 — Una escritura en el lugar puede verse a medias; partir de cero por eso borraría el historial.
  function leerJson() {
    const limite = Date.now() + LECTURA_ESPERA_MS;
    for (;;) {
      try {
        return JSON.parse(fs.readFileSync(ruta, 'utf8'));
      } catch (err) {
        const pasajero = err instanceof SyntaxError || OCUPADO_TRANSITORIO.has(err.code);
        if (!pasajero || Date.now() >= limite) throw err;
        dormirSync(5);
      }
    }
  }

  // BE-169 — Una caída en `reemplazar` deja el temporal completo junto al archivo truncado.
  function ultimoTemporal() {
    const dir = path.dirname(ruta);
    const prefijo = `${path.basename(ruta)}.`;
    const dañado = fs.statSync(ruta).mtimeMs;
    const candidatos = [];
    for (const nombre of fs.readdirSync(dir)) {
      if (!nombre.startsWith(prefijo) || !nombre.endsWith('.tmp')) continue;
      try {
        const completo = path.join(dir, nombre);
        candidatos.push({ datos: JSON.parse(fs.readFileSync(completo, 'utf8')), mtimeMs: fs.statSync(completo).mtimeMs });
      } catch {}
    }
    return candidatos.filter((c) => typeof c.datos?.session === 'object' && c.datos.session !== null && Math.abs(dañado - c.mtimeMs) <= RESCATE_VENTANA_MS).sort((x, y) => y.mtimeMs - x.mtimeMs)[0]?.datos ?? null;
  }

  function normalizar(datos, defecto) {
    if (datos.today?.date !== defecto.today.date) datos.today = defecto.today;
    return { ...defecto, ...datos, usageFile: ruta };
  }

  function leer() {
    const defecto = base();
    try {
      return normalizar(leerJson(), defecto);
    } catch (err) {
      if (err.code === 'ENOENT') return { ...defecto, usageFile: ruta };
      try {
        // Ocupado no es dañado: el contenido sigue ahí, solo que ahora no se pudo leer.
        if (OCUPADO_TRANSITORIO.has(err.code)) throw err;
        fs.copyFileSync(ruta, `${ruta}.corrupto`);
        const rescatado = ultimoTemporal();
        stderr.write(`[antigravity] ${ruta} ilegible (${err.message}); copia en .corrupto, ${rescatado ? 'se recupera del temporal' : 'se parte de cero'}.\n`);
        return rescatado ? normalizar(rescatado, defecto) : { ...defecto, usageFile: ruta };
      } catch (motivo) {
        stderr.write(`[antigravity] ${ruta} ilegible (${motivo.message}); no se escribe encima.\n`);
        return { ...defecto, usageFile: ruta, ilegible: true };
      }
    }
  }

  function escribir(datos, { esperaMs } = {}) {
    fs.mkdirSync(path.dirname(ruta), { recursive: true });
    const { usageFile: _omitida, ilegible, ...persistible } = datos;
    // BE-169 — Se pierde este registro, no el historial que no se pudo leer.
    if (ilegible) throw new Error(`${ruta} no se pudo leer; no se escribe encima`);
    const temporal = `${ruta}.${process.pid}.tmp`;
    try {
      const contenido = JSON.stringify(persistible, null, 2);
      fs.writeFileSync(temporal, contenido, 'utf8');
      reemplazar(temporal, ruta, contenido, { esperaMs });
    } catch (err) {
      try { fs.unlinkSync(temporal); } catch {}
      throw err;
    }
  }

  /**
   * Una llamada, de cualquier motor. `error` (string o null) marca la falla.
   * `cuota` es la forma que guarda `cuota.<motor>` (ver `cuotaDesdeRateLimit`).
   * FEAT-086 — `rol` (opcional): con él, la resolución del alias se suma a
   * `resoluciones` (ver `actualizarResolucion`).
   */
  function registrarLlamada({
    tool, motor = 'antigravity', modelo = null, modeloReal = null, esfuerzo = null, conversationId = null,
    duracion = 0, usage = null, error = null, costoUsd = null, origen = null, cuota = null, esError = Boolean(error),
    rol = null, duracionAcumulada = false, herramienta = null, sinEstadoDeCuota = false
  } = {}) {
    let fd = null;
    try {
      fs.mkdirSync(path.dirname(ruta), { recursive: true });
      fd = adquirir();
      const datos = leer();
      const bruto = {
        inp: usage?.input_tokens || 0,
        out: usage?.output_tokens || 0,
        think: usage?.thinking_tokens || 0,
        cache: usage?.cache_read_tokens || 0,
        dur: Number.isFinite(duracion) ? duracion : 0
      };
      bruto.total = usage?.total_tokens || bruto.inp + bruto.out;
      // BE-079 — agy informa `usage` (y `duration_seconds`) acumulado de todo el
      // hilo: sumado tal cual, un hilo largo inflaba los contadores de forma
      // cuadrática. Se guarda el último acumulado de cada hilo y se suma el delta.
      const { inp, out, think, cache, total, dur } = motor === 'antigravity' && conversationId
        ? deltaDelHilo(datos, claveHilo(motor, conversationId), bruto, { duracionAcumulada, ahora: ahora(), meta: { modelo, esfuerzo, herramienta: herramienta || tool } })
        : bruto;
      const clave = tool || 'desconocida';
      datos.session.total_calls += 1;
      datos.session.calls_by_tool[clave] = (datos.session.calls_by_tool[clave] || 0) + 1;
      datos.session.input_tokens += inp;
      datos.session.output_tokens += out;
      datos.session.thinking_tokens += think;
      datos.session.cache_read_tokens += cache;
      datos.session.total_tokens += total;
      datos.session.total_duration_seconds += dur;
      datos.today.total_calls += 1;
      datos.today.total_tokens += total;
      datos.today.total_duration_seconds += dur;
      for (const tramo of [datos.session, datos.today]) {
        // Un archivo anterior a BE-039 no trae el mapa.
        if (!tramo.por_motor || typeof tramo.por_motor !== 'object') tramo.por_motor = {};
        const m = tramo.por_motor[motor] || { llamadas: 0, tokens: 0 };
        // FEAT-202 S4 — Las llamadas de este motor por tool (`calls_by_tool` sigue siendo el total).
        const porTool = m.por_tool && typeof m.por_tool === 'object' && !Array.isArray(m.por_tool) ? m.por_tool : {};
        tramo.por_motor[motor] = {
          llamadas: (m.llamadas || 0) + 1, tokens: (m.tokens || 0) + total,
          por_tool: { ...porTool, [clave]: (porTool[clave] || 0) + 1 }
        };
      }
      // FEAT-240 D4.6 — La búsqueda web de las almas no toca el estado de cuota: un éxito lo pondría en HEALTHY y taparía
      // un 429 real de otro uso de agy (R2 N4).
      if (motor === 'antigravity' && !sinEstadoDeCuota) {
        datos.quota_status = /429|quota|AI credits balance is too low/i.test(error || '') ? 'RATE_LIMITED / QUOTA EXCEEDED' : 'HEALTHY';
      }
      if (cuota && typeof cuota === 'object') {
        const previa = datos.cuota && typeof datos.cuota === 'object' ? datos.cuota : {};
        datos.cuota = { ...previa, [motor]: { ...cuota, visto_en: ahora().toISOString() } };
      }
      datos.last_call = {
        tool: clave, motor, model: modelo || '(cli default)', modelo_real: modeloReal || null, effort: esfuerzo || 'default',
        conversation_id: conversationId || null, duration_seconds: dur,
        timestamp: ahora().toISOString(), is_error: Boolean(esError), origen: origen || null,
        usage: { input_tokens: inp, output_tokens: out, thinking_tokens: think, cache_read_tokens: cache, total_tokens: total }
      };
      // Solo si el motor lo da. En Claude es precio de lista: informativo bajo suscripción.
      if (Number.isFinite(costoUsd)) datos.last_call.costo_usd = costoUsd;
      // FEAT-202 S4 — La última de cada motor: `last_call` es la última de todas, y con varios motores tapaba a los demás.
      const ultimas = datos.last_call_por_motor && typeof datos.last_call_por_motor === 'object' && !Array.isArray(datos.last_call_por_motor) ? datos.last_call_por_motor : {};
      datos.last_call_por_motor = { ...ultimas, [motor]: datos.last_call };
      const resoluciones = actualizarResolucion(datos.resoluciones, { rol, motor, modelo, modeloReal, ahora: ahora() });
      if (resoluciones) datos.resoluciones = resoluciones;
      escribir(datos, fd === null ? { esperaMs: 0 } : undefined);
    } catch (err) {
      stderr.write(`[antigravity] Failed to record usage: ${err.message}\n`);
    } finally { liberar(fd); }
  }

  /**
   * La firma de siempre (las llamadas de las tools `agy_*` y los lotes): agy.
   * BE-079 — Todas pasan el `duration_seconds` de agy, que también es
   * acumulado del hilo; las de `registrarLlamada` (cast, charla, consolidar)
   * miden con reloj de pared.
   */
  function registrar(tool, model, effort, conversationId, durationSeconds, usage, isError = false, errorMsg = '') {
    registrarLlamada({
      tool, motor: 'antigravity', modelo: model, esfuerzo: effort, conversationId,
      duracion: durationSeconds, usage, error: errorMsg || null, esError: isError, duracionAcumulada: true
    });
  }

  /**
   * FEAT-180 — Anota el modelo de un hilo de agy cuando la respuesta trae
   * `conversation_id` sin `usage` (ahí `registrar` no corre). Si la entrada no
   * existe la crea con contadores en 0; si existe, solo toca los metadatos.
   */
  function registrarHilo({ conversationId, modelo = null, esfuerzo = null, herramienta = null, agente = null, motor = 'antigravity', cuenta = null } = {}) {
    if (!conversationId) return false;
    // FEAT-202 S6 (D3) — La clave del hilo lleva su motor y su cuenta (la de agy, el id solo).
    const clave = claveHilo(motor, conversationId, cuenta);
    let fd = null;
    try {
      fs.mkdirSync(path.dirname(ruta), { recursive: true });
      fd = adquirir();
      const datos = leer();
      if (!datos.uso_por_hilo || typeof datos.uso_por_hilo !== 'object' || Array.isArray(datos.uso_por_hilo)) datos.uso_por_hilo = {};
      const previo = datos.uso_por_hilo[clave];
      const cuando = ahora();
      datos.uso_por_hilo[clave] = {
        ...(previo || { ...Object.fromEntries(CAMPOS_USO.map((c) => [c, 0])), dur: 0, ts: cuando.toISOString() }),
        ...metaDelHilo(previo, { modelo, esfuerzo, herramienta, agente }, cuando)
      };
      podarHilos(datos);
      escribir(datos, fd === null ? { esperaMs: 0 } : undefined);
      return true;
    } catch (err) {
      stderr.write(`[antigravity] No se pudo anotar el hilo: ${err.message}
`);
      return false;
    } finally { liberar(fd); }
  }

  /**
   * FEAT-180/FEAT-183 - Lo registrado de un hilo (`{ modelo, esfuerzo, herramienta, agente, visto_en, motor, cuenta }`),
   * o `null`. FEAT-202 S6 (D3): sin `motor`, el de cualquier motor (primero agy); con `motor`, solo el de ese motor.
   */
  function leerHilo(conversationId, { motor = null, cuenta = null } = {}) {
    const b = buscarHilo(leer().uso_por_hilo, conversationId, { motor, cuenta });
    if (!b) return null;
    const e = b.entrada;
    return {
      modelo: e.modelo || null,
      esfuerzo: e.esfuerzo || null,
      herramienta: e.herramienta || null,
      agente: e.agente || null,
      visto_en: e.visto_en || null,
      motor: b.motor,
      cuenta: b.cuenta
    };
  }

  /** FEAT-202 S6 (D3) — `{ motor, cuenta }` del hilo, o `null` si no está registrado (se trata como de agy). */
  function duenoDelHilo(conversationId) {
    const h = leerHilo(conversationId);
    return h ? { motor: h.motor, cuenta: h.cuenta } : null;
  }

  /**
   * FEAT-074 — Guarda la cuota de un motor tal cual, reemplazando la anterior
   * entera: cada captura trae todos los grupos, y así una cuenta nueva nunca
   * se mezcla con la vieja. Con el mismo lock que las llamadas.
   */
  function registrarCuota(motor, cuota) {
    let fd = null;
    try {
      fs.mkdirSync(path.dirname(ruta), { recursive: true });
      fd = adquirir();
      const datos = leer();
      const previa = datos.cuota && typeof datos.cuota === 'object' ? datos.cuota : {};
      const fecha = ahora();
      datos.cuota = { ...previa, [motor]: { ...cuota, visto_en: cuota.visto_en || fecha.toISOString() } };
      if (motor === 'antigravity') datos.fallback = reconciliarFallbackConCuota(datos.fallback, cuota, fecha);
      escribir(datos, fd === null ? { esperaMs: 0 } : undefined);
      return true;
    } catch (err) {
      stderr.write(`[antigravity] No se pudo guardar la cuota de ${motor}: ${err.message}
`);
      return false;
    } finally { liberar(fd); }
  }

  /** La última cuota vista de un motor, o `null`. La lee el freno del preflight. */
  function leerCuota(motor = 'claude') {
    const c = leer().cuota;
    return c && typeof c === 'object' && c[motor] && typeof c[motor] === 'object' ? c[motor] : null;
  }

  /** FEAT-093 — El estado del fallback con Codex: la ventana de cuota de agy y las compuertas. */
  function leerFallback() {
    const f = leer().fallback;
    return f && typeof f === 'object' && !Array.isArray(f) ? f : {};
  }

  function guardarFallback(valor) {
    let fd = null;
    try {
      fs.mkdirSync(path.dirname(ruta), { recursive: true });
      fd = adquirir();
      const datos = leer();
      datos.fallback = valor && typeof valor === 'object' ? valor : {};
      escribir(datos, fd === null ? { esperaMs: 0 } : undefined);
      return true;
    } catch (err) {
      stderr.write(`[antigravity] No se pudo guardar el estado del fallback: ${err.message}
`);
      return false;
    } finally { liberar(fd); }
  }

  /** FEAT-086 — `{ [rol]: { alias, cuenta, modelo, visto_en, anterior, cambio_en } }`. */
  function leerResoluciones() {
    const r = leer().resoluciones;
    return r && typeof r === 'object' && !Array.isArray(r) ? r : {};
  }

  // FEAT-086 — Reiniciar los contadores no borra las resoluciones: no son uso
  // de la sesión sino historia de a qué modelo resolvió cada alias.
  // FEAT-179/180 — Tampoco el modelo de cada hilo, las ventanas de cuota ni la
  // última cuota vista: solo se ponen en cero `session` y `today`.
  function reiniciar() {
    let fd = null;
    const datos = base();
    try {
      fs.mkdirSync(path.dirname(ruta), { recursive: true });
      fd = adquirir();
      const previo = leer();
      if (previo.ilegible) datos.ilegible = true;
      for (const clave of ['resoluciones', 'uso_por_hilo', 'fallback', 'cuota']) {
        const v = previo[clave];
        if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length) datos[clave] = v;
      }
      escribir(datos, fd === null ? { esperaMs: 0 } : undefined);
    } finally { liberar(fd); }
    return datos;
  }

  return { ruta, leer, registrar, registrarLlamada, registrarHilo, leerHilo, duenoDelHilo, registrarCuota, leerCuota, leerResoluciones, leerFallback, guardarFallback, reiniciar };
}

const numero = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);

// FEAT-202 S0 — `cuotaDesdeRateLimit` vive en `cuota-rate-limit.js` (hoja); se reexporta acá.
const { cuotaDesdeRateLimit } = require('./cuota-rate-limit.js');

// FEAT-085 — Un motor, o un motor y su cuenta (`claude@trabajo`).
const RE_CLAVE_MOTOR = /^[a-z][a-z0-9_-]{0,19}(@[a-z0-9][a-z0-9-]{0,31})?$/;

function proyectarPorMotor(mapa) {
  const salida = {};
  for (const [k, v] of Object.entries(mapa && typeof mapa === 'object' ? mapa : {})) {
    if (RE_CLAVE_MOTOR.test(k) && v && typeof v === 'object') {
      salida[k] = { llamadas: numero(v.llamadas), tokens: numero(v.tokens) };
      // FEAT-202 S4 — Por tool, solo si el archivo lo trae.
      const porTool = v.por_tool && typeof v.por_tool === 'object' && !Array.isArray(v.por_tool)
        ? Object.fromEntries(Object.entries(v.por_tool).filter(([t, n]) => /^[a-z_]{1,20}$/.test(t) && numero(n) > 0).map(([t, n]) => [t, numero(n)]))
        : {};
      if (Object.keys(porTool).length) salida[k].porHerramienta = porTool;
    }
  }
  return salida;
}

function proyectarCuota(c) {
  if (!c || typeof c !== 'object') return null;
  const frac = (v) => (Number.isFinite(v) && v >= 0 && v <= 1 ? v : null);
  const fecha = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null);
  return {
    ventana5h: frac(c.ventana_5h),
    ventana7d: frac(c.ventana_7d),
    resetea5h: fecha(c.resetea_5h),
    resetea7d: fecha(c.resetea_7d),
    vistoEn: fecha(c.visto_en)
  };
}

/** FEAT-074 — La cuota de agy por grupo, sin el hash de la cuenta. `null` sin dato. */
function proyectarCuotaAgy(c) {
  if (!c || typeof c !== 'object' || !c.grupos || typeof c.grupos !== 'object') return null;
  const grupos = {};
  for (const [k, g] of Object.entries(c.grupos)) {
    if (!/^[a-z_]{1,20}$/.test(k) || !g || typeof g !== 'object') continue;
    const p = proyectarCuota({ ...g, visto_en: c.visto_en });
    grupos[k] = { ventana5h: p.ventana5h, ventana7d: p.ventana7d, resetea5h: p.resetea5h, resetea7d: p.resetea7d };
  }
  if (!Object.keys(grupos).length) return null;
  const texto = (v, n) => (typeof v === 'string' ? v.slice(0, n) : null);
  const vistoEn = typeof c.visto_en === 'string' && !Number.isNaN(Date.parse(c.visto_en)) ? c.visto_en : null;
  return { grupos, cuenta: texto(c.cuenta, 80), fuente: texto(c.fuente, 20), vistoEn };
}

/**
 * `null` si no hay archivo o no se entiende. «Hoy» usa el mismo día **local**
 * que el almacén (`diaLocal`): el MCP recién lo pone en cero cuando vuelve a
 * escribir, así que un día viejo en el archivo se lee como cero, no como hoy.
 */
function resumenUso({ ruta = rutaUso(), leer = (r) => fs.readFileSync(r, 'utf8'), ahora = new Date() } = {}) {
  let datos;
  try {
    datos = JSON.parse(leer(ruta));
  } catch {
    return null;
  }
  if (!datos || typeof datos !== 'object' || !datos.session || typeof datos.session !== 'object') return null;
  const s = datos.session;
  const hoyLocal = diaLocal(ahora);
  const hoy = datos.today && typeof datos.today === 'object' && datos.today.date === hoyLocal ? datos.today : {};
  const porHerramienta = {};
  for (const [k, v] of Object.entries(s.calls_by_tool || {})) {
    if (/^[a-z_]{1,20}$/.test(k) && numero(v) > 0) porHerramienta[k] = numero(v);
  }
  const fecha = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null);
  // BE-039 — Los campos por motor y de cuota aparecen solo si hay dato: un
  // archivo anterior se resume exactamente como antes.
  const porMotor = proyectarPorMotor(s.por_motor);
  const cuotaClaude = proyectarCuota(datos.cuota && datos.cuota.claude);
  const cuotaAntigravity = proyectarCuotaAgy(datos.cuota && datos.cuota.antigravity);
  // FEAT-202 S4 — Cuándo corrió por última vez cada motor, y si falló: nada del prompt ni del hilo.
  const ultimaPorMotor = {};
  for (const [k, v] of Object.entries(datos.last_call_por_motor && typeof datos.last_call_por_motor === 'object' ? datos.last_call_por_motor : {})) {
    if (!RE_CLAVE_MOTOR.test(k) || !v || typeof v !== 'object' || !fecha(v.timestamp)) continue;
    ultimaPorMotor[k] = { herramienta: typeof v.tool === 'string' ? v.tool.slice(0, 20) : null, cuando: fecha(v.timestamp), error: Boolean(v.is_error) };
  }
  // FEAT-085 — La cuota de cada cuenta de Claude, por nombre de cuenta.
  const cuotaClaudePorCuenta = {};
  for (const [k, v] of Object.entries(datos.cuota && typeof datos.cuota === 'object' ? datos.cuota : {})) {
    const m = /^claude@([a-z0-9][a-z0-9-]{0,31})$/.exec(k);
    const c = m ? proyectarCuota(v) : null;
    if (c) cuotaClaudePorCuenta[m[1]] = c;
  }
  return {
    desde: fecha(datos.session_started_at),
    llamadas: numero(s.total_calls),
    tokens: numero(s.total_tokens),
    hoy: {
      llamadas: numero(hoy.total_calls),
      tokens: numero(hoy.total_tokens)
    },
    porHerramienta,
    cuota: typeof datos.quota_status === 'string' ? datos.quota_status.slice(0, 40) : null,
    ...(Object.keys(porMotor).length ? { porMotor } : {}),
    ...(cuotaClaude ? { cuotaClaude } : {}),
    ...(Object.keys(cuotaClaudePorCuenta).length ? { cuotaClaudePorCuenta } : {}),
    ...(cuotaAntigravity ? { cuotaAntigravity } : {}),
    ...(Object.keys(ultimaPorMotor).length ? { ultimaPorMotor } : {})
  };
}

/**
 * FEAT-230 — La línea del costo de la última llamada en `usage`: en Go es lo que descontó del cupo (`usage.opencode.allowance`), no un
 * precio de lista. Vacía sin costo.
 */
function lineaCostoUltima(last) {
  if (!last || !Number.isFinite(last.costo_usd)) return '';
  return last.motor === 'opencode-go'
    ? `- Descontado del cupo de Go: $${last.costo_usd.toFixed(4)}\n`
    : `- List price: $${last.costo_usd.toFixed(4)} (informative under a subscription)\n`;
}

module.exports = { lineaCostoUltima, rutaUso, resumenUso, crearAlmacenUso, reconciliarFallbackConCuota, cuotaDesdeRateLimit, diaLocal, actualizarResolucion, claveHilo, buscarHilo, TOPE_RESOLUCIONES };
