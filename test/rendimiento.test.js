#!/usr/bin/env node
/** FEAT-096 — El recolector de salud: cálculos deterministas, sin daemon ni datos reales. */
const assert = require('node:assert/strict');
const { terminar } = require('./lib/cierre');
let grupos = 0;
async function grupo(nombre, fn) { await fn(); grupos++; console.log(`PASS ${nombre}`); }

async function main() {
  const { crearRecolectorRendimiento } = await import('../telegram-bridge/rendimiento.js');

  function fake(extra = {}) {
    const s = { mono: 0n, utc: '2026-09-30T00:00:00.000Z', cpu: { user: 0, system: 0 },
      elu: { active: 0, idle: 0 }, memoria: { rss: 100, heapUsed: 20, heapTotal: 30, external: 10, arrayBuffers: 5 },
      fail: {}, calls: {}, callback: null, timers: 0, cancelados: 0, unrefs: 0, enables: 0, disables: 0, resets: 0 };
    const leer = (k, fn) => { s.calls[k] = (s.calls[k] || 0) + 1; if (s.fail[k]) throw Error('secret-private-path'); return fn(); };
    s.h = { count: 0, max: 80e6, percentile: (p) => { assert.equal(p, 95); return leer('percentile', () => 25e6); },
      enable: () => { s.enables++; leer('enable', () => {}); },
      disable: () => { s.disables++; }, reset: () => { s.resets++; leer('reset', () => { s.h.count = 0; }); } };
    s.opciones = { enabled: true, instanciaId: 'instancia-sintetica', desde: '2026-09-30T00:00:00.000Z', version: 'test',
      ahoraMonotono: () => leer('clock', () => s.mono), ahoraUtc: () => leer('utc', () => s.utc),
      uptime: () => leer('uptime', () => Number(s.mono) / 1e9), leerCpu: () => leer('cpu', () => s.cpu),
      leerElu: () => leer('elu', () => s.elu), leerMemoria: () => leer('memoria', () => s.memoria),
      crearHistograma: () => leer('histograma', () => s.h),
      programar: (fn, ms) => { assert.equal(ms, 5000); s.timers++; leer('timer', () => {}); s.callback = fn; return { unref() { s.unrefs++; } }; },
      cancelar: () => { s.cancelados++; }, ...extra };
    s.c = crearRecolectorRendimiento(s.opciones);
    s.paso = (ms = 5000) => {
      s.mono += BigInt(ms) * 1000000n;
      s.cpu.user += ms * 1500;
      s.elu.active += ms / 4; s.elu.idle += ms * 3 / 4;
      s.h.count = 4;
      s.callback();
    };
    s.ultimo = () => s.c.instantanea().muestras.at(-1);
    return s;
  }

  await grupo('apagado y creación: cero mediciones, histograma o timers', () => {
    const s = fake({ enabled: false });
    s.c.iniciar(); s.c.iniciar();
    const i = s.c.instantanea();
    assert.equal(i.enabled, false); assert.equal(i.motivo, 'deshabilitado'); assert.deepEqual(i.muestras, []);
    assert.deepEqual(s.calls, {}); assert.equal(s.timers, 0); assert.equal(s.enables, 0);
    assert.equal(i.pid, process.pid); assert.equal(i.instanciaId, 'instancia-sintetica');
    s.c.cerrar(); s.c.cerrar();
    const activo = fake(); assert.deepEqual(activo.calls, {}); activo.c.cerrar(); activo.c.iniciar(); assert.equal(activo.timers, 0);
  });

  await grupo('primera delta null; CPU 150%, ELU 0.25, memoria bytes y delay ns/ms', () => {
    const s = fake();
    try {
      s.c.iniciar(); s.c.iniciar();
      assert.equal(s.timers, 1); assert.equal(s.unrefs, 1); assert.equal(s.enables, 1);
      const primera = s.ultimo();
      assert.equal(primera.cpu.porcentaje, null); assert.equal(primera.cpu.motivo, 'primera-muestra');
      assert.equal(primera.eventLoop.utilizacion, null); assert.equal(primera.elapsedMs, null);
      assert.equal(primera.eventLoop.count, 0); assert.equal(primera.eventLoop.p95Ms, null); assert.equal(primera.eventLoop.motivoDelay, 'sin-muestras');
      s.paso();
      const m = s.ultimo();
      assert.equal(m.cpu.porcentaje, 150); assert.equal(m.cpu.motivo, null);
      assert.equal(m.eventLoop.utilizacion, 0.25); assert.equal(m.eventLoop.motivo, null);
      assert.equal(m.elapsedMs, 5000); assert.equal(m.uptimeSegundos, 5);
      assert.deepEqual(m.memoria, { ...s.memoria, motivo: null });
      assert.equal(m.eventLoop.p95Ms, 25); assert.equal(m.eventLoop.maxMs, 80); assert.equal(m.eventLoop.count, 4);
      assert.equal(s.h.count, 0); assert.equal(s.resets, 2);
      s.paso(); assert.equal(s.ultimo().cpu.porcentaje, 150, 'baseline acumulado se copia, no se comparte con el proveedor');
    } finally { s.c.cerrar(); }
  });

  await grupo('huecos y reloj civil alterado no cambian denominador monotónico', () => {
    const s = fake();
    try {
      s.c.iniciar(); s.utc = '2025-01-01T00:00:00.000Z'; s.paso(15000);
      assert.equal(s.ultimo().elapsedMs, 15000); assert.equal(s.ultimo().cpu.porcentaje, 150); assert.equal(s.ultimo().secuencia, 2);
      assert.equal(s.ultimo().timestamp, s.utc); assert.equal(s.c.instantanea().muestras.length, 2);
      s.callback(); assert.equal(s.ultimo().elapsedMs, null); assert.equal(s.ultimo().motivoElapsed, 'intervalo-invalido');
      assert.equal(s.ultimo().cpu.porcentaje, null); s.paso(); assert.equal(s.ultimo().cpu.porcentaje, 150);
      s.mono -= 10000000000n; s.callback(); assert.equal(s.ultimo().motivoElapsed, 'intervalo-invalido');
    } finally { s.c.cerrar(); }
  });

  await grupo('anillo 720 cronológico, copia defensiva, cierre idempotente y callback tardío', () => {
    const s = fake(); s.c.iniciar();
    for (let i = 0; i < 725; i++) s.paso();
    const copia = s.c.instantanea();
    assert.equal(copia.muestras.length, 720); assert.equal(copia.muestras[0].secuencia, 7); assert.equal(copia.muestras.at(-1).secuencia, 726);
    assert(copia.muestras.every((m, i) => m.secuencia === i + 7));
    copia.muestras[0].cpu.porcentaje = 999; copia.muestras[0].memoria.rss = 999; copia.muestras[0].eventLoop.count = 999;
    copia.daemon.desde = 'changed'; copia.versiones.node = 'changed'; copia.muestras.pop();
    const otra = s.c.instantanea(); assert.equal(otra.muestras.length, 720); assert.equal(otra.muestras[0].cpu.porcentaje, 150);
    assert.equal(otra.muestras[0].memoria.rss, 100); assert.equal(otra.muestras[0].eventLoop.count, 4);
    assert.equal(otra.daemon.desde, s.opciones.desde); assert.equal(otra.versiones.node, process.versions.node);
    s.c.cerrar(); s.c.cerrar(); s.c.iniciar(); s.callback();
    assert.equal(s.cancelados, 1); assert.equal(s.disables, 1); assert.equal(s.timers, 1);
    assert.deepEqual(s.c.instantanea().muestras, []); assert.equal(s.c.instantanea().enabled, false);
  });

  await grupo('errores aislados y recuperación de baselines CPU/ELU/reloj', () => {
    const s = fake();
    try {
      s.c.iniciar();
      for (const campo of ['cpu', 'elu', 'clock']) {
        s.fail[campo] = true; assert.doesNotThrow(() => s.paso());
        const m = s.ultimo();
        if (campo === 'cpu' || campo === 'clock') assert.equal(m.cpu.porcentaje, null);
        if (campo === 'elu' || campo === 'clock') assert.equal(m.eventLoop.utilizacion, null);
        if (campo === 'cpu') assert.equal(m.eventLoop.utilizacion, 0.25, 'CPU fallida no invalida ELU');
        if (campo === 'elu') assert.equal(m.cpu.porcentaje, 150, 'ELU fallida no invalida CPU');
        delete s.fail[campo]; s.paso();
        if (campo === 'cpu' || campo === 'clock') assert.equal(s.ultimo().cpu.porcentaje, null);
        if (campo === 'elu' || campo === 'clock') assert.equal(s.ultimo().eventLoop.utilizacion, null);
        s.paso(); assert.equal(s.ultimo().cpu.porcentaje, 150); assert.equal(s.ultimo().eventLoop.utilizacion, 0.25);
      }
      s.fail.memoria = true; s.paso(); assert.equal(s.ultimo().memoria.rss, null); assert.equal(s.ultimo().memoria.motivo, 'medicion-fallida');
      delete s.fail.memoria; s.memoria.heapUsed = Infinity; s.paso(); assert.equal(s.ultimo().memoria.motivo, 'valor-invalido');
      s.utc = 'no-date'; s.paso(); assert.equal(s.ultimo().timestamp, null); assert.equal(s.ultimo().motivoTimestamp, 'valor-invalido');
      assert(!JSON.stringify(s.c.instantanea()).includes('secret-private-path'));
    } finally { s.c.cerrar(); }
  });

  await grupo('fallos de iniciar, histograma/reset, timer y valores inválidos no lanzan', () => {
    for (const campo of ['histograma', 'enable', 'clock', 'cpu', 'elu', 'memoria', 'utc', 'uptime', 'timer']) {
      const s = fake(); s.fail[campo] = true;
      assert.doesNotThrow(() => s.c.iniciar());
      if (campo === 'timer') { assert.equal(s.c.instantanea().motivo, 'temporizador-no-disponible'); assert.equal(s.disables, 1); }
      if (campo === 'histograma' || campo === 'enable') assert.equal(s.ultimo().eventLoop.motivoDelay, 'histograma-no-disponible');
      s.c.cerrar();
    }
    const s = fake();
    try {
      s.c.iniciar(); s.fail.percentile = true; s.paso(); assert.equal(s.ultimo().eventLoop.motivoDelay, 'medicion-fallida');
      delete s.fail.percentile; s.fail.reset = true; s.paso(); assert.equal(s.ultimo().eventLoop.motivoDelay, 'reset-fallido');
      assert.equal(s.disables, 1); delete s.fail.reset; s.paso(); assert.equal(s.ultimo().eventLoop.p95Ms, null);
      s.cpu.user = -1; s.elu.active = NaN; s.paso();
      assert.equal(s.ultimo().cpu.porcentaje, null); assert.equal(s.ultimo().eventLoop.utilizacion, null);
      const texto = JSON.stringify(s.c.instantanea()); assert(!texto.includes('NaN') && !texto.includes('Infinity'));
    } finally { s.c.cerrar(); }
  });

  await grupo('proveedor malformado contenido por la barrera exterior y recuperación; unref fallido cancela', () => {
    let malformado = true;
    const memoria = { rss: 100, heapUsed: 20, heapTotal: 30, external: 10, arrayBuffers: 5 };
    const s = fake({ leerMemoria: () => {
      if (!malformado) return memoria;
      let leido = false;
      return { ...memoria, get rss() { if (leido) throw Error('secret-private-path'); leido = true; return 100; } };
    } });
    try {
      assert.doesNotThrow(() => s.c.iniciar());
      assert.equal(s.c.instantanea().motivo, 'medicion-fallida');
      assert.deepEqual(s.c.instantanea().muestras, [], 'no publica un registro parcialmente construido');
      malformado = false; s.paso();
      assert.equal(s.c.instantanea().motivo, null, 'estado recuperado tras tick válido');
      assert.equal(s.ultimo().memoria.rss, 100); assert.equal(s.ultimo().cpu.porcentaje, null);
      s.paso(); assert.equal(s.ultimo().cpu.porcentaje, 150);
      malformado = true; assert.doesNotThrow(() => s.paso()); assert.equal(s.c.instantanea().motivo, 'medicion-fallida');
      malformado = false; s.paso(); assert.equal(s.c.instantanea().motivo, null);
    } finally { s.c.cerrar(); }
    const timer = { unref() { throw Error('secret-private-path'); } };
    const u = fake({ programar: () => timer });
    assert.doesNotThrow(() => u.c.iniciar());
    assert.equal(u.cancelados, 1); assert.equal(u.disables, 1);
    assert.equal(u.c.instantanea().motivo, 'temporizador-no-disponible');
    u.c.cerrar(); assert.equal(u.cancelados, 1);
  });

  await grupo('muestreo real 5 s, Node mínimo compatible y salida natural', async () => {
    let handle; let cancelados = 0;
    const c = crearRecolectorRendimiento({ enabled: true,
      programar: (fn, ms) => (handle = setInterval(fn, ms)), cancelar: (h) => { clearInterval(h); cancelados++; } });
    c.iniciar();
    try {
      assert.equal(handle.hasRef(), false);
      await new Promise((resolve) => setTimeout(resolve, 5200));
      const m = c.instantanea().muestras;
      assert(m.length >= 2); assert.equal(m[0].cpu.porcentaje, null);
      const ultima = m.at(-1); assert(ultima.elapsedMs >= 4900); assert.equal(ultima.cpu.motivo, null);
      assert(ultima.cpu.porcentaje >= 0); assert(ultima.memoria.rss > 0); assert(ultima.eventLoop.count > 0);
      assert(ultima.eventLoop.p95Ms > 0); assert(ultima.eventLoop.maxMs >= ultima.eventLoop.p95Ms);
      assert(ultima.eventLoop.utilizacion >= 0 && ultima.eventLoop.utilizacion <= 1);
      console.log(`  REAL Node ${process.versions.node}: ${m.length} muestras, count=${ultima.eventLoop.count}, p95Ms=${ultima.eventLoop.p95Ms}, elapsedMs=${ultima.elapsedMs}`);
    } finally { c.cerrar(); }
    assert.equal(cancelados, 1);
  });
  console.log(`${grupos}/${grupos} grupos passed; sin process.exit, cierre natural`);
}
terminar(main());
