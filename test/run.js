#!/usr/bin/env node
/**
 * Runs every *.test.js in this directory (or in the one given as the first
 * argument), sequentially.
 *
 * BE-115 -- It names the suites that failed, with their exit code or signal:
 * an intermittent failure under `npm run gates` used to leave only "1/137
 * suites FAILED", and by the next run nobody knew which one it was.
 *
 * BE-184 -- A suite that never ends is killed (with its whole tree) after
 * LAGRANGE_TEST_LIMITE_S seconds and named like any other failure.
 */
const fs = require('fs');
const path = require('path');
const { entornoDeTests } = require('../scripts/entorno-de-tests.js');
const { limiteDeSuite, correrSuite, masLentas } = require('../scripts/correr-suite.js');

const dir = process.argv[2] ? path.resolve(process.argv[2]) : __dirname;
const files = fs.readdirSync(dir).filter(f => f.endsWith('.test.js')).sort();

async function main() {
  const limiteMs = limiteDeSuite(process.env);
  const fallidas = [];
  const tiempos = [];
  // BE-066 -- Without the Claude Code session and with temp data: no test touches the real daemon.
  const aislado = entornoDeTests(process.env);
  try {
    for (const f of files) {
      console.log(`\n${'='.repeat(60)}\n${f}\n${'='.repeat(60)}`);
      const r = await correrSuite(path.join(dir, f), { env: aislado.env, limiteMs });
      tiempos.push([f, r.segundos]);
      if (r.codigo !== 0) fallidas.push(`${f} (${r.motivo})`);
    }
  } finally {
    aislado.limpiar();
  }
  console.log(`\n${'='.repeat(60)}`);
  console.log(fallidas.length ? `${fallidas.length}/${files.length} suites FAILED` : `all ${files.length} suites passed`);
  for (const f of fallidas) console.log(`FAILED: ${f}`);
  if (tiempos.length) console.log(`Más lentas: ${masLentas(tiempos)}`);
  process.exit(fallidas.length ? 1 : 0);
}

main().catch((err) => { console.error(err.message || err); process.exit(1); });
