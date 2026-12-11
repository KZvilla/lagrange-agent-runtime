/**
 * FEAT-170 — El código de un uso con el que entra el teléfono a la consola web.
 * BE-192 — Lo demás de la red de nodos se retiró en 4.0.0; esto se va con la consola.
 */

import crypto from 'node:crypto';

// Base32 sin ambiguos (sin 0, 1, I, O): 12 caracteres ≈ 60 bits.
const ALFABETO = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function nuevoCodigo() {
  const bytes = crypto.randomBytes(12);
  let s = '';
  for (const b of bytes) s += ALFABETO[b & 31];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

/** El código se tipea: guiones, espacios y minúsculas no cuentan. */
export function normalizarCodigo(codigo) {
  return String(codigo ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
}
