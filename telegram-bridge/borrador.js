/**
 * FEAT-269 S2 — La respuesta de un alma mientras se escribe, en Telegram.
 *
 * `sendMessageDraft` muestra una vista previa que dura 30 segundos y desaparece cuando el bot manda el mensaje de verdad.
 * Este módulo decide cuándo mandar cada versión; no sabe de bots ni de tareas: recibe `enviar(texto)`.
 *
 * Lo que garantiza:
 * - una llamada en vuelo a la vez y como mucho una cada `intervaloMs`; de lo que llegó en el medio, sale solo lo último;
 * - se renueva sola antes de vencer, también mientras el alma piensa y todavía no escribió nada;
 * - al primer fallo se apaga y avisa una vez (`alFallar`): el turno sigue con el mensaje de estado de siempre;
 * - `cerrar()` nunca rechaza ni deja relojes, y espera la llamada en vuelo hasta `topeCierreMs`, así un borrador no llega
 *   después de la respuesta. Si Telegram tarda más, uno viejo puede quedar a la vista hasta que vence.
 */

export const INTERVALO_BORRADOR_MS = 500;
export const RENOVAR_BORRADOR_MS = 20 * 1000;
export const TOPE_CIERRE_MS = 2000;
/** Por debajo de los 4096 de Telegram: el mismo margen que los trozos de `formatter.js`. */
export const TOPE_TEXTO = 3800;

// Un entero distinto de cero, y otro en cada turno: así un «frenar» de un borrador viejo no corta el de ahora.
let ultimoId = Math.floor(Date.now() / 1000) % 1_000_000_000;
export function nuevoIdDeBorrador() {
  ultimoId = (ultimoId % 2_000_000_000) + 1;
  return ultimoId;
}

/** El final de un texto largo: lo que se está escribiendo es lo último. */
export function colaDelTexto(texto, tope = TOPE_TEXTO) {
  const t = String(texto ?? '');
  if (t.length <= tope) return t;
  // Sin partir un emoji: si el corte cae en su segunda mitad, se la saltea.
  const desde = t.length - tope + 1;
  const c = t.charCodeAt(desde);
  return `…${t.slice(c >= 0xDC00 && c <= 0xDFFF ? desde + 1 : desde)}`;
}

export function crearBorrador({
  enviar,
  alFallar = () => {},
  intervaloMs = INTERVALO_BORRADOR_MS,
  renovarMs = RENOVAR_BORRADOR_MS,
  topeCierreMs = TOPE_CIERRE_MS,
  ahora = Date.now
}) {
  let texto = '';
  let mostrado = null;
  let ultimaVez = -Infinity;
  let reloj = null;
  let enVuelo = null;
  let control = null;
  let vivo = true;
  let cierre = null;

  const soltarReloj = () => { if (reloj) clearTimeout(reloj); reloj = null; };

  const programar = () => {
    soltarReloj();
    if (!vivo || enVuelo) return;
    const espera = ultimaVez + (texto === mostrado ? renovarMs : intervaloMs) - ahora();
    reloj = setTimeout(mandar, Math.max(0, espera));
    reloj.unref?.();
  };

  const mandar = () => {
    reloj = null;
    if (!vivo || enVuelo) return;
    const este = texto;
    ultimaVez = ahora();
    control = new AbortController();
    enVuelo = (async () => {
      try {
        await enviar(este, control.signal);
        mostrado = este;
      } catch (err) {
        // Cerrado mientras viajaba: el turno ya terminó y no hay nada que avisar.
        if (!vivo) return;
        vivo = false;
        try { await alFallar(err); } catch { /* el aviso no puede cortar el turno */ }
      }
    })().finally(() => { enVuelo = null; control = null; programar(); });
  };

  return {
    /** Muestra «Thinking…» en el acto. */
    abrir() { if (vivo && !enVuelo && mostrado === null) mandar(); },
    actualizar(nuevo) {
      if (!vivo || !String(nuevo ?? '').trim()) return;
      texto = String(nuevo);
      if (!enVuelo) programar();
    },
    cerrar() {
      if (cierre) return cierre;
      vivo = false;
      soltarReloj();
      const pendiente = enVuelo;
      if (!pendiente) { cierre = Promise.resolve(); return cierre; }
      cierre = new Promise((ok) => {
        const tope = setTimeout(() => { control?.abort(); ok(); }, topeCierreMs);
        pendiente.then(() => { clearTimeout(tope); ok(); });
      });
      return cierre;
    },
    get vivo() { return vivo; }
  };
}
