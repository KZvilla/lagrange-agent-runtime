'use strict';

/**
 * FEAT-242 D4 — El turno de un alma con herramientas: pide, recibe el resultado y sigue, hasta contestar.
 *
 * No sabe de almas ni de motores: `despachar` hace una petición y `ejecutar` corre una herramienta (los dos de `charla.js`).
 * No es el bucle de `lectura-api.js` (que arma un informe de un prompt único sobre una instantánea del repo); comparten el
 * protocolo (`motores/protocolo-tools.js`).
 *
 * Lo que garantiza:
 * - hasta `MAX_VUELTAS` con herramientas; las de la última se ejecutan y la petición siguiente va cerrada. Nunca viaja una
 *   llamada sin su resultado;
 * - las herramientas se cierran con el último resultado, no con `tool_choice`: la lista no cambia y la caché del hilo vale
 *   (S0);
 * - el turno termina antes de `TOTAL_MS`: pasado `CIERRE_MS` no se ejecuta ninguna más, cada herramienta se corta a los
 *   `CORTE_MS` y cada petición recibe lo que queda;
 * - una herramienta nunca lanza: lo que sale mal es su resultado, y el alma contesta igual;
 * - `cierra` (una imagen anotada, D8): si fue la única llamada y vino con prosa, esa prosa es la respuesta;
 * - `url` (una imagen para mirar, D9) viaja en el mensaje `tool`; en el hilo y sin visión queda `texto`;
 * - si algo falla después de ejecutar una, `sinRespaldo`: otro motor repetiría las búsquedas.
 */

const protocolo = require('../motores/protocolo-tools.js');
const herramientas = require('./herramientas.js');

const MAX_VUELTAS = 4;
/** Cerradas las herramientas: una petición, y una más si igual pide algo y no contesta. */
const CIERRE_MS = 7 * 60000;
const CORTE_MS = 9 * 60000;
const TOTAL_MS = 12 * 60000;
const MAX_POR_PETICION_MS = 5 * 60000;
const MAX_RESULTADO = 4000;

const YA_NO = '[Ya no podés usar más herramientas en este turno: contestale al usuario con lo que tenés.]';
const CERRADAS = '[Las herramientas están cerradas en este turno. Contestale al usuario.]';

const rechazo = (tipo, args, motivo) => ({ herramienta: { tipo, ...(args && args.consulta ? { consulta: args.consulta } : {}), n: 0, rechazo: motivo }, texto: `[No lo hice: ${motivo}.]`, rechazada: true });

/**
 * @param {object} d
 * @param {(p: {enCurso: object[], hiloPrevisto: string|null, timeoutMinutes: number, sinImagenes: boolean}) => Promise<object>} d.despachar
 * @param {(nombre: string, args: object, o: {signal: AbortSignal}) => Promise<{herramienta: object, texto: string, enlaces?: object[], cierra?: boolean, url?: string, textoConImagen?: string}>} d.ejecutar
 * @param {string[]} d.tipos            los tipos que ofrece este turno
 * @param {(texto: string) => string} d.visible            la prosa, sin los bloques
 * @param {(texto: string) => ({nombre: string, args: object}|null)} d.pedidoEnTexto   D4.6: «buscar: …» en texto
 * @param {(r: object) => boolean} [d.rechazoImagenes]     ¿ese fallo es porque el proveedor no aceptó las imágenes?
 * @param {number} [d.inicio]   cuándo empezó el turno: si se rearma (sin imágenes, o en el respaldo), el plazo es el mismo
 */
async function correr({
  despachar, ejecutar, tipos, visible, pedidoEnTexto, rechazoImagenes = () => false, cancelado = () => false, signal = null,
  alPedir = () => {}, alResponder = () => {}, alDescartar = () => {}, ahora = Date.now, maxPeticionMs = MAX_POR_PETICION_MS, inicio = ahora()
}) {
  const enCurso = [];
  const pasos = [];
  const hechas = [];
  const usadas = {};
  const vistas = new Set();
  let hilo = null;
  let vuelta = 0;
  let cerrada = false;
  let avisada = false;
  let sinImagenes = false;
  let ejecutadas = 0;
  // D9 — Los mensajes `tool` que llevan una imagen: si el proveedor no la acepta, vuelven a su texto.
  const conImagen = [];

  const fin = (resultado) => ({ resultado: ejecutadas && !resultado.ok && !resultado.cancelado ? { ...resultado, sinRespaldo: true } : resultado, pasos, herramientas: hechas, sinImagenes });
  const cortado = () => fin({ ok: false, cancelado: true, texto: '', hilo: null, uso: null, error: 'Charla cancelada.' });

  const pedir = async () => {
    const queda = TOTAL_MS - (ahora() - inicio);
    const t0 = ahora();
    const r = await despachar({ enCurso, hiloPrevisto: hilo, timeoutMinutes: Math.max(1000, Math.min(maxPeticionMs, queda)) / 60000, sinImagenes });
    alResponder(r, (ahora() - t0) / 1000);
    return r;
  };

  /** Corre una y devuelve `{ herramienta, texto, aviso?, enlaces?, args }`; `rechazada` si no llegó a correr. Nunca lanza. */
  const correrUna = async (nombre, crudos, errorDeArgs, enEsta) => {
    const h = herramientas.definida(nombre);
    if (!h || !tipos.includes(h.tipo)) return { texto: '[Esa herramienta no existe o está apagada.]', rechazada: true, ...(h ? { herramienta: { tipo: h.tipo, n: 0, rechazo: 'está apagada' } } : {}) };
    const args = errorDeArgs ? null : herramientas.limpiarArgs(nombre, crudos);
    if (!args) return rechazo(h.tipo, null, errorDeArgs ? 'no se entendió el pedido' : h.falta);
    // FEAT-249 (H6) — `limpiar` puede rechazar con su propio motivo (`{ error }`): no gasta el tope y el alma reintenta.
    if (args.error) return rechazo(h.tipo, null, args.error);
    const clave = `${nombre} ${JSON.stringify(args).toLowerCase()}`;
    if (vistas.has(clave)) return { ...rechazo(h.tipo, args, 'ya lo pediste en este turno; el resultado está más arriba'), muda: true };
    if ((enEsta[nombre] || 0) >= h.porVuelta) return { ...rechazo(h.tipo, args, 'una por vez: mirá lo que trae la anterior y, si hace falta, pedí otra'), muda: true };
    if ((usadas[nombre] || 0) >= h.porTurno) return rechazo(h.tipo, args, `ya la usaste ${h.porTurno} veces en este turno`);
    if (signal && signal.aborted) return rechazo(h.tipo, args, 'se canceló el turno');
    vistas.add(clave);
    enEsta[nombre] = (enEsta[nombre] || 0) + 1;
    usadas[nombre] = (usadas[nombre] || 0) + 1;
    ejecutadas += 1;
    try { alPedir({ tipo: h.tipo, ...args }); } catch {}

    const control = new AbortController();
    let tarde = false;
    let soltar = () => {};
    const abortada = new Promise((ok) => { soltar = () => ok(null); });
    control.signal.addEventListener('abort', () => soltar(), { once: true });
    const alCancelar = () => control.abort();
    if (signal) signal.addEventListener('abort', alCancelar, { once: true });
    const reloj = setTimeout(() => { tarde = true; control.abort(); }, Math.max(0, CORTE_MS - (ahora() - inicio)));
    try {
      // La carrera: no todos los ejecutores escuchan el `signal` (la búsqueda de DeepSeek tiene su propio corte).
      // FEAT-245 D7 — El hilo que ya devolvió el motor: en un hilo nuevo, quien llama todavía no lo tiene.
      const r = await Promise.race([new Promise((ok) => ok(ejecutar(nombre, args, { signal: control.signal, hilo }))).catch(() => rechazo(h.tipo, args, 'falló')), abortada]);
      // Cortada: lo que traiga después se pierde (y lo que ya gastó, por ejemplo el mediador, queda anotado en el uso).
      if (tarde || !r) return { ...rechazo(h.tipo, args, 'no llegó a tiempo'), rechazada: false, args };
      return { ...r, args };
    } finally {
      clearTimeout(reloj);
      if (signal) signal.removeEventListener('abort', alCancelar);
    }
  };

  for (;;) {
    if (cancelado()) return cortado();
    let r = await pedir();
    if (cancelado() || (r && r.cancelado)) return cortado();
    // Con herramientas ya hechas, la misma petición una vez más sin imágenes; sin ninguna, lo resuelve quien llama (rearma
    // el turno con la descripción).
    if (!r.ok && ejecutadas && !sinImagenes && rechazoImagenes(r)) {
      sinImagenes = true;
      for (const x of conImagen) x.mensaje.content = x.texto;
      r = await pedir();
      if (cancelado() || (r && r.cancelado)) return cortado();
    }
    if (!r.ok) return fin(r);
    hilo = r.hilo || hilo;

    let llamadas = r.llamadas || [];
    let mensaje = r.mensaje;
    if (!llamadas.length) {
      const p = pedidoEnTexto(r.texto);
      if (!p) return fin(r);
      // D4.6 — Lo pidió en texto (imita un hilo viejo): vale como una llamada más.
      llamadas = [{ id: `t${vuelta + 1}_1`, type: 'function', function: { name: p.nombre, arguments: JSON.stringify(p.args) } }];
      mensaje = { content: '', reasoning_content: (r.mensaje && r.mensaje.reasoning_content) || '', tool_calls: llamadas };
    }

    // Se cumplió el plazo mientras pensaba: lo que pide ya no se ejecuta. No lo sabía, así que su prosa no es la respuesta y
    // le queda el mismo aviso de más que a una cerrada por vueltas.
    const recien = !cerrada && ahora() - inicio >= CIERRE_MS;
    if (recien) {
      cerrada = true;
      if (r.texto) { try { alDescartar(r.texto); } catch {} }
      enCurso.push(protocolo.mensajeAsistente(mensaje, { rellenarRazon: true }), ...llamadas.map((c) => protocolo.mensajeTool(c, CERRADAS)));
      continue;
    }
    if (cerrada) {
      if (visible(r.texto)) return fin({ ...r, llamadas: [] });
      if (avisada) return fin({ ...r, ok: false, error: 'OpenCode Go devolvió una respuesta vacía.' });
      avisada = true;
      enCurso.push(protocolo.mensajeAsistente(mensaje, { rellenarRazon: true }), ...llamadas.map((c) => protocolo.mensajeTool(c, CERRADAS)));
      continue;
    }

    vuelta += 1;
    enCurso.push(protocolo.mensajeAsistente(mensaje, { rellenarRazon: true }));
    const enEsta = {};
    const resultados = [];
    for (const c of llamadas) {
      if (cancelado()) return cortado();
      const nombre = protocolo.nombreDe(c);
      const { args: crudos, error } = protocolo.leerArgumentos(c);
      const u = await correrUna(nombre, crudos, error, enEsta);
      if (cancelado()) return cortado();
      // El `aviso` de quien ejecuta entra siempre: lo que se corta es el resultado.
      const aviso = u.aviso ? `\n\n${u.aviso}` : '';
      const texto = `${String(u.texto || '').slice(0, MAX_RESULTADO - aviso.length)}${aviso}`;
      resultados.push([c, texto, u]);
      // D6 — Solo se guarda lo que corrió: ni una desconocida o apagada (el turno siguiente mandaría una llamada a algo que
      // no está en la lista), ni una repetida o pasada de tope.
      if (!u.rechazada && u.args) pasos.push({ vuelta, nombre, args: u.args, resultado: texto, ...(u.enlaces && u.enlaces.length ? { enlaces: u.enlaces } : {}) });
      if (u.herramienta && !u.muda) hechas.push(u.herramienta);
    }
    // D8 — La anotó y ya dijo lo suyo: otra petición perdería ese texto.
    if (resultados.length === 1 && resultados[0][2].cierra && visible(r.texto)) return fin({ ...r, llamadas: [] });
    if (r.texto) { try { alDescartar(r.texto); } catch {} }
    cerrada = vuelta >= MAX_VUELTAS || ahora() - inicio >= CIERRE_MS;
    resultados.forEach(([c, texto, u], i) => {
      const alFinal = cerrada && i === resultados.length - 1 ? `\n\n${YA_NO}` : '';
      const conTool = protocolo.mensajeTool(c, `${texto}${alFinal}`);
      if (u.url && !sinImagenes) {
        conImagen.push({ mensaje: conTool, texto: conTool.content });
        conTool.content = [{ type: 'text', text: `${u.textoConImagen}${alFinal}` }, { type: 'image_url', image_url: { url: u.url } }];
      }
      enCurso.push(conTool);
    });
  }
}

module.exports = { correr, MAX_VUELTAS, CIERRE_MS, CORTE_MS, TOTAL_MS, MAX_RESULTADO, YA_NO, CERRADAS };
