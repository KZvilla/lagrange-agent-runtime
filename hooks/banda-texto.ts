/**
 * FEAT-109 — La banda de agy sobre el prompt, sin `$`: qué tools son de agy,
 * el veredicto de una auditoría y las filas que se dibujan.
 *
 * De las tools unitarias (`agy_run`, `agy_audit`…) solo se sabe que corren y
 * desde cuándo: no dejan nada en disco.
 */

export type LlamadaAgy = { tool: string; desde: number }

export type ResultadoAgy = 'PASS' | 'PASS WITH RESERVATIONS' | 'FAIL' | 'terminó' | 'error'

export type CierreAgy = { tool: string; resultado: ResultadoAgy; duracionMs: number; hasta: number }

export type Tono = 'normal' | 'ok' | 'error' | 'tenue'

export type FilaBanda = { texto: string; tono: Tono }

/** Cuánto queda la línea de cierre después de terminar una llamada. */
export const CIERRE_MS = 20_000


// El nombre del servidor MCP cambia según cómo se cargó el plugin (`plugin_lagrange_lagrange`, `lagrange`,
// `lagrange-dev`). FEAT-197 (r1 F10): sin el prefijo `agy_`, `run` o `plan` pueden ser de otro servidor, así que la
// regex nombra los de Lagrange.
const TOOL_AGY = /^mcp__(?:plugin_lagrange_lagrange|lagrange|lagrange-dev)__(run|audit|plan|review|research)$/

// La misma regex que `parsearVeredicto` en `mcp-server/lib/veredicto.js`, que el
// mod no puede importar (CommonJS con Node). `test/banda-texto.test.js` las compara.
const VEREDICTO = /^## Verdict:\s*(PASS WITH RESERVATIONS|PASS|FAIL)\s*$/mi

export function esToolDeAgy(nombre: unknown): boolean {
  return typeof nombre === 'string' && TOOL_AGY.test(nombre)
}

/** `mcp__plugin_lagrange_lagrange__audit` → `audit`. */
export function nombreCorto(tool: string): string {
  const i = tool.lastIndexOf('__')
  return i >= 0 ? tool.slice(i + 2) : tool
}

/** El veredicto del texto de una auditoría, o `null` si no lo trae. */
export function veredictoDe(texto: unknown): 'PASS' | 'PASS WITH RESERVATIONS' | 'FAIL' | null {
  const m = VEREDICTO.exec(String(texto ?? ''))
  return m ? (m[1].toUpperCase() as 'PASS' | 'PASS WITH RESERVATIONS' | 'FAIL') : null
}

/** El cierre de una llamada que terminó: veredicto, «terminó» o «error». */
export function cierreDe(tool: string, { texto, fallo }: { texto?: unknown; fallo: boolean }, desde: number, ahora: number): CierreAgy {
  const resultado: ResultadoAgy = fallo ? 'error' : veredictoDe(texto) ?? 'terminó'
  return { tool, resultado, duracionMs: Math.max(0, ahora - desde), hasta: ahora + CIERRE_MS }
}

/** `48s`, `3m12s`, `1h05m`. */
export function duracion(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`
}

function tonoDe(resultado: string): Tono {
  if (resultado === 'PASS' || resultado === 'PASS WITH RESERVATIONS' || resultado === 'ok') return 'ok'
  if (resultado === 'FAIL' || resultado === 'error') return 'error'
  return 'normal'
}

/** ¿Hay algo que dibujar? Sin esto la banda devuelve `next(e)`. */
export function hayAlgo({ llamadas, cierres, ahora }: { llamadas: LlamadaAgy[]; cierres: CierreAgy[]; ahora: number }): boolean {
  return llamadas.length > 0 || cierres.some((c) => ahora < c.hasta)
}

/** Las filas de la banda: llamadas en curso y cierres vigentes. */
export function filasDeBanda({ llamadas, cierres, ahora, maxFilas }: { llamadas: LlamadaAgy[]; cierres: CierreAgy[]; ahora: number; maxFilas?: number }): FilaBanda[] {
  const filas: FilaBanda[] = []
  for (const l of llamadas) filas.push({ texto: `${nombreCorto(l.tool)} · ${duracion(ahora - l.desde)}`, tono: 'normal' })
  for (const c of cierres) {
    if (ahora >= c.hasta) continue
    filas.push({ texto: `${nombreCorto(c.tool)} · ${c.resultado} · ${duracion(c.duracionMs)}`, tono: tonoDe(c.resultado) })
  }
  return maxFilas !== undefined && maxFilas >= 0 ? filas.slice(0, maxFilas) : filas
}
