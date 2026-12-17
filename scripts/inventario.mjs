#!/usr/bin/env node
/**
 * FEAT-266 — El inventario de lo que Lagrange tiene instalado, sin el daemon (lo usa `lagrange setup`, §3.7).
 *
 *   node scripts/inventario.mjs           un resumen por grupo: lo que falta, lo desconocido y lo que ocupa sin uso
 *   node scripts/inventario.mjs --todo    también lo que está
 *   node scripts/inventario.mjs --json    el inventario entero (la forma de GET /api/v2/instalacion, sin `ok`)
 *
 * Lee archivos; no consulta servidores ni lee secretos. Los secretos en KeePassXC salen «desconocido» (este proceso
 * no los leyó); el daemon, que sí, los informa en el diálogo «Instalación» de la terminal.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { armar } = require('../mcp-server/inventario/index.js');

const args = new Set(process.argv.slice(2));
const inv = await armar();

if (args.has('--json')) {
  process.stdout.write(`${JSON.stringify(inv, null, 2)}\n`);
  process.exit(0);
}

const gb = (b) => (b == null ? '' : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);
const MARCA = { presente: 'ok ', falta: 'FALTA', 'no-configurado': '-  ', desconocido: '?  ' };
for (const g of inv.grupos) {
  const ver = args.has('--todo') ? g.elementos : g.elementos.filter((e) => e.estado === 'falta' || e.estado === 'desconocido');
  const faltan = g.elementos.filter((e) => e.estado === 'falta').length;
  console.log(`\n${g.nombre} — ${g.elementos.length} elementos${faltan ? `, ${faltan} faltan` : ''}`);
  for (const e of ver) {
    const pista = e.pista ? ` [pista ${e.pista}]` : '';
    const baja = e.descarga ? ` (se puede bajar: ${e.descarga.gb ?? '?'} GB de ${e.descarga.fuente})` : '';
    console.log(`  ${MARCA[e.estado]}  ${e.nombre}${pista}${baja}${e.detalle ? ` — ${e.detalle}` : ''}`);
  }
  if (g.sin_uso_total.cantidad) console.log(`  Lagrange no lo usa: ${g.sin_uso_total.cantidad} (${gb(g.sin_uso_total.bytes)})`);
  for (const a of g.avisos) console.log(`  aviso: ${a}`);
}
for (const a of inv.avisos) console.log(`aviso: ${a}`);
