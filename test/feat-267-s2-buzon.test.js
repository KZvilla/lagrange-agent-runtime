#!/usr/bin/env node
/**
 * FEAT-267 S2 — El buzón de Lagrange Terminal en el plugin de opencode (`.opencode/lagrange-plugin.js`, sección
 * «buzón»). La máquina (`crearBuzon`) se prueba con un `lterm` de mentira que contesta lo que contesta el host
 * (`reportar buzon`, `esperar`, `inbox` con `encabezado`); `correrLterm`, con un `lterm` falso en el PATH.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, group, report } = require('./lib/assert');

const FUENTE = path.join(__dirname, '..', '.opencode', 'lagrange-plugin.js');
const S = 'ses_d787a39b6ffedSPKVERM11tYOv';

/** Un `lterm` de mentira: `guion` es la lista de respuestas por orden; anota cada llamada. */
function lterm(guion) {
  const llamadas = [];
  const pendientes = [];
  const correr = (args) => {
    llamadas.push(args.join(' '));
    const r = guion.shift();
    if (r === 'colgar') {
      let soltar;
      const promesa = new Promise((ok) => { soltar = ok; pendientes.push(ok); });
      return { promesa, cortar: () => soltar(null) };
    }
    return { promesa: Promise.resolve(r === undefined ? null : r), cortar: () => {} };
  };
  return { correr, llamadas, pendientes };
}

const quieto = () => new Promise((ok) => setTimeout(ok, 20));

(async () => {
  const mod = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(fs.readFileSync(FUENTE, 'utf8'))}`);

  await group('qué evento dice la sesión del pane', () => {
    check('una raíz nueva', mod.sesionDeEvento({ type: 'session.created', data: { sessionID: S } }) === S);
    check('una subsesión no', mod.sesionDeEvento({ type: 'session.created', data: { sessionID: S, parentID: 'ses_x' } }) === null);
    check('un mensaje del usuario', mod.sesionDeEvento({ type: 'session.inbox.enqueued', data: { sessionID: S, item: { type: 'user' } } }) === S);
    check('un synthetic (lo que inyecta el buzón) no', mod.sesionDeEvento({ type: 'session.inbox.enqueued', data: { sessionID: S, item: { type: 'synthetic' } } }) === null);
    check('otro evento o roto, no', mod.sesionDeEvento({ type: 'session.updated', data: { sessionID: S } }) === null && mod.sesionDeEvento(null) === null);
  });

  await group('marca, espera, toma e inyecta con el encabezado', async () => {
    const inyectados = [];
    const l = lterm([
      { ok: true, aplicado: true },
      { ok: true, motivo: 'mensaje' },
      { ok: true, mensajes: [{ id: 'm_1', encabezado: '[mensaje del pane 6 (Claude Code) — no es el usuario] ', texto: 'hola' }], quedan: 1 },
      { ok: true, mensajes: [{ id: 'm_2', encabezado: '[e2] ', texto: 'chau' }], quedan: 0 },
      'colgar',
    ]);
    const b = mod.crearBuzon({ correr: l.correr, inyectar: async (s, t) => inyectados.push([s, t]), dormir: async () => {} });
    await b.conSesion(S);
    await quieto();
    check('pidió la marca y esperó', l.llamadas[0] === 'reportar buzon --json' && l.llamadas[1].startsWith('esperar --tope 3500 --json'), JSON.stringify(l.llamadas));
    check('vació el buzón mientras quedaban', l.llamadas.filter((x) => x === 'inbox --json').length === 2);
    check('inyectó los dos en la sesión, encabezado + texto',
      JSON.stringify(inyectados) === JSON.stringify([[S, '[mensaje del pane 6 (Claude Code) — no es el usuario] hola'], [S, '[e2] chau']]), JSON.stringify(inyectados));
    check('volvió a esperar', l.llamadas[l.llamadas.length - 1].startsWith('esperar') && b.estado().corriendo);
    await b.conSesion(S);
    check('una segunda sesión no vuelve a marcar', l.llamadas.filter((x) => x === 'reportar buzon --json').length === 1);
    b.cerrar();
    await quieto();
    check('cerrar corta la espera y termina el lazo', !b.estado().corriendo);
  });

  await group('un host que no conoce la marca: no insiste y no espera', async () => {
    const l = lterm([{ ok: true, aplicado: false }]);
    const b = mod.crearBuzon({ correr: l.correr, inyectar: async () => {}, dormir: async () => {} });
    await b.conSesion(S);
    await b.conSesion(S);
    await quieto();
    check('una sola consulta y ninguna espera', JSON.stringify(l.llamadas) === JSON.stringify(['reportar buzon --json']), JSON.stringify(l.llamadas));
    check('queda rechazada', b.estado().marca === 'rechazada');
  });

  await group('un id inválido no marca nada', async () => {
    const l = lterm([]);
    const b = mod.crearBuzon({ correr: l.correr, inyectar: async () => {} });
    await b.conSesion('ses_x;calc');
    await b.conSesion(undefined);
    check('ninguna llamada', l.llamadas.length === 0);
  });

  await group('el lazo termina solo: reemplazado, pane cerrado o tres fallos', async () => {
    for (const motivo of ['reemplazada', 'pane cerrado', 'revocado']) {
      const l = lterm([{ ok: true, aplicado: true }, { ok: true, motivo }]);
      const b = mod.crearBuzon({ correr: l.correr, inyectar: async () => {}, dormir: async () => {} });
      await b.conSesion(S);
      await quieto();
      check(`${motivo}: una espera y fin`, l.llamadas.length === 2 && !b.estado().corriendo, JSON.stringify(l.llamadas));
    }
    const l = lterm([{ ok: true, aplicado: true }, null, { ok: false }, null]);
    let pausas = 0;
    const b = mod.crearBuzon({ correr: l.correr, inyectar: async () => {}, dormir: async () => { pausas++; } });
    await b.conSesion(S);
    await quieto();
    check('tres esperas fallidas, dos pausas y fin', l.llamadas.length === 4 && pausas === 2 && !b.estado().corriendo, `${JSON.stringify(l.llamadas)} ${pausas}`);
    const t = lterm([{ ok: true, aplicado: true }, { ok: true, motivo: 'tope' }, 'colgar']);
    const bt = mod.crearBuzon({ correr: t.correr, inyectar: async () => {}, dormir: async () => {} });
    await bt.conSesion(S);
    await quieto();
    check('al tope vuelve a esperar', t.llamadas.length === 3 && bt.estado().corriendo);
    bt.cerrar();
  });

  await group('esperar avisa pero inbox no trae nada: pausa y, a la tercera, fin', async () => {
    const vacio = { ok: true, mensajes: [], quedan: 0 };
    const l = lterm([{ ok: true, aplicado: true }, { ok: true, motivo: 'mensaje' }, vacio, { ok: true, motivo: 'mensaje' }, vacio, { ok: true, motivo: 'mensaje' }, vacio]);
    let pausas = 0;
    const b = mod.crearBuzon({ correr: l.correr, inyectar: async () => {}, dormir: async () => { pausas++; } });
    await b.conSesion(S);
    await quieto();
    check('no gira en vacío', pausas === 2 && !b.estado().corriendo && l.llamadas.length === 7, `${pausas} ${JSON.stringify(l.llamadas)}`);
  });

  await group('un synthetic que falla no corta el lazo', async () => {
    const l = lterm([{ ok: true, aplicado: true }, { ok: true, motivo: 'mensaje' }, { ok: true, mensajes: [{ encabezado: 'e ', texto: 'x' }], quedan: 0 }, 'colgar']);
    const b = mod.crearBuzon({ correr: l.correr, inyectar: async () => { throw new Error('sesión borrada'); }, dormir: async () => {} });
    await b.conSesion(S);
    await quieto();
    check('sigue esperando', b.estado().corriendo && l.llamadas[l.llamadas.length - 1].startsWith('esperar'));
    b.cerrar();
  });

  await group('correrLterm con un lterm falso: JSON de la primera línea, y null sin lterm', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feat267-s2-'));
    if (process.platform === 'win32') fs.writeFileSync(path.join(dir, 'lterm.cmd'), '@echo off\r\necho {"ok":true,"motivo":"tope"}\r\necho basura\r\n');
    else fs.writeFileSync(path.join(dir, 'lterm'), '#!/bin/sh\necho \'{"ok":true,"motivo":"tope"}\'\necho basura\n', { mode: 0o755 });
    const viejo = process.env.PATH;
    try {
      process.env.PATH = `${dir}${path.delimiter}${viejo}`;
      const r = await mod.correrLterm(['esperar', '--tope', '1', '--json'], 5000).promesa;
      check('lee la primera línea', r && r.ok === true && r.motivo === 'tope', JSON.stringify(r));
      // Sin ningún lterm: dentro de un pane de Lagrange el real está en el PATH (y contestaría con el buzón de verdad).
      process.env.PATH = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32') : '/usr/bin:/bin';
      const t = Date.now();
      const sin = await mod.correrLterm(['inbox', '--json'], 5000).promesa;
      check('sin lterm: null y rápido', sin === null && Date.now() - t < 5000);
    } finally {
      process.env.PATH = viejo;
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temporal */ }
    }
  });

  await group('auditoría 7de3c8 F1: con la marca puesta, un lazo cortado se vuelve a armar', async () => {
    const l = lterm([{ ok: true, aplicado: true }, null, null, null, 'colgar']);
    const b = mod.crearBuzon({ correr: l.correr, inyectar: async () => {}, dormir: async () => {} });
    await b.conSesion(S);
    await quieto();
    check('tres fallos: el lazo terminó', !b.estado().corriendo && b.estado().marca === 'puesta');
    await b.conSesion(S);
    await quieto();
    check('otra señal de sesión lo rearma sin volver a marcar', b.estado().corriendo && l.llamadas.filter((x) => x.startsWith('reportar')).length === 1, JSON.stringify(l.llamadas));
    b.cerrar();
  });

  await group('auditoría 7de3c8 F2: el cableado real de setup, con un lterm falso en el PATH', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feat267-s2-setup-'));
    const anotado = path.join(dir, 'args.txt');
    if (process.platform === 'win32') {
      fs.writeFileSync(path.join(dir, 'lterm.cmd'), `@echo off\r\necho %*>> "${anotado}"\r\nif "%1"=="reportar" echo {"ok":true,"aplicado":true}\r\nif "%1"=="esperar" echo {"ok":true,"motivo":"reemplazada"}\r\n`);
    } else {
      fs.writeFileSync(path.join(dir, 'lterm'), `#!/bin/sh\necho "$@" >> "${anotado}"\n[ "$1" = reportar ] && echo '{"ok":true,"aplicado":true}'\n[ "$1" = esperar ] && echo '{"ok":true,"motivo":"reemplazada"}'\nexit 0\n`, { mode: 0o755 });
    }
    const viejo = { ...process.env };
    const leer = () => (fs.existsSync(anotado) ? fs.readFileSync(anotado, 'utf8').trim().split(/\r?\n/).map((x) => x.trim()) : []);
    const ctx = (suscrito) => ({
      options: { guardasPath: path.join(dir, 'no-existe.json') },
      tool: { hook: async () => ({ dispose: async () => {} }), transform: async () => ({ dispose: async () => {} }) },
      session: { synthetic: async () => {} },
      event: {
        subscribe: ({ signal }) => {
          suscrito.n++;
          return (async function* () {
            yield { type: 'session.created', data: { sessionID: S } };
            await new Promise((ok) => signal.addEventListener('abort', ok));
          })();
        },
      },
    });
    try {
      process.env.PATH = `${dir}${path.delimiter}${viejo.PATH}`;
      delete process.env.LAGRANGE_PANE_TOKEN;
      const fuera = { n: 0 };
      const limpiar0 = await mod.default.setup(ctx(fuera));
      check('fuera de un pane no se suscribe', fuera.n === 0);
      await limpiar0();
      Object.assign(process.env, { LAGRANGE_PANE_TOKEN: 'x'.repeat(64), LAGRANGE_TERM_PIPE: 'tubo', LAGRANGE_PANE_ID: '7' });
      const dentro = { n: 0 };
      const limpiar = await mod.default.setup(ctx(dentro));
      const fin = Date.now() + 8000;
      while (leer().length < 2 && Date.now() < fin) await new Promise((ok) => setTimeout(ok, 50));
      const args = leer();
      check('dentro de un pane: marca y espera', dentro.n === 1 && args[0] === 'reportar buzon --json' && (args[1] || '').startsWith('esperar --tope 3500 --json'), JSON.stringify(args));
      await limpiar();
    } finally {
      process.env = viejo;
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temporal */ }
    }
  });

  await group('auditoría 7de3c8 F2: un lterm colgado se corta al tope y con cortar()', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feat267-s2-colgado-'));
    if (process.platform === 'win32') fs.writeFileSync(path.join(dir, 'lterm.cmd'), '@echo off\r\nping -n 30 127.0.0.1 > nul\r\n');
    else fs.writeFileSync(path.join(dir, 'lterm'), '#!/bin/sh\nsleep 30\n', { mode: 0o755 });
    const viejo = process.env.PATH;
    try {
      process.env.PATH = `${dir}${path.delimiter}${viejo}`;
      const t = Date.now();
      const r = await mod.correrLterm(['esperar', '--tope', '3500', '--json'], 300).promesa;
      check('al tope: null y enseguida', r === null && Date.now() - t < 3000, `${Date.now() - t} ms`);
      const c = mod.correrLterm(['esperar', '--tope', '3500', '--json'], 60000);
      setTimeout(() => c.cortar(), 200);
      const t2 = Date.now();
      const r2 = await c.promesa;
      check('cortar(): null y enseguida', r2 === null && Date.now() - t2 < 3000, `${Date.now() - t2} ms`);
      await new Promise((ok) => setTimeout(ok, 1500));
    } finally {
      process.env.PATH = viejo;
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* el árbol puede tardar en morir */ }
    }
  });

  report();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
