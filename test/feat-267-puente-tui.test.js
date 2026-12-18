#!/usr/bin/env node
/**
 * FEAT-267 S1 — La parte TUI del plugin de opencode (`.opencode/lagrange-tui.js`): el puente con Lagrange Terminal.
 *
 * La máquina (`crearPuente`) se prueba sin opencode ni procesos: una ruta y un caché de sesiones de mentira, y los
 * reportes que pide. Los eventos son los medidos en vivo en S0 (opencode 2.3.2; anexo del plan en Desktop). `setup`
 * se prueba con un `api` mockeado y un `lterm` falso en el PATH: fuera de un pane no hace nada, y dentro reporta por `lterm`.
 */
const fs = require('node:fs');
const path = require('node:path');
const { check, group, report } = require('./lib/assert');

const FUENTE = path.join(__dirname, '..', '.opencode', 'lagrange-tui.js');
const S = 'ses_d787a39b6ffedSPKVERM11tYOv';
const HIJA = 'ses_hijaAAAAAAAAAAAAAAAAAAAAAA';
const OTRA = 'ses_otraBBBBBBBBBBBBBBBBBBBBBB';

function armar(mod, { ruta = { type: 'session', sessionID: S }, sesiones = {} } = {}) {
  const reportes = [];
  const estado = { ruta };
  const puente = mod.crearPuente({
    ruta: () => estado.ruta,
    sesion: (id) => sesiones[id],
    reportar: (args, cwd) => reportes.push(cwd ? [...args, `cwd=${cwd}`] : args),
    directorio: (id) => sesiones[id]?.location?.directory ?? null,
  });
  return { puente, reportes, estado };
}

const ev = (type, data) => ({ type, data });

(async () => {
  const mod = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(fs.readFileSync(FUENTE, 'utf8'))}`);

  group('solo dentro de un pane de la terminal', () => {
    check('con las tres variables', mod.enPane({ LAGRANGE_PANE_TOKEN: 't', LAGRANGE_TERM_PIPE: 'p', LAGRANGE_PANE_ID: '3' }));
    check('sin el token, no', !mod.enPane({ LAGRANGE_TERM_PIPE: 'p', LAGRANGE_PANE_ID: '3' }));
    check('vacío, no', !mod.enPane({}));
  });

  group('el id de sesión que puede ir a la línea de comandos', () => {
    check('el medido en S0', mod.ID_SESION.test(S));
    check('sin el prefijo, no', !mod.ID_SESION.test('d787a39b6ffedSPKVERM11tYOv'));
    check('con un separador de shell, no', !mod.ID_SESION.test('ses_d787a39b6ffedSPKV&calc'));
    check('una carpeta con control, afuera', mod.cwdValido('C:\\x\ny') === null && mod.cwdValido('C:\\vs work') === 'C:\\vs work');
  });

  group('la sesión del pane se reporta una vez, con su carpeta', () => {
    const { puente, reportes, estado } = armar(mod, { sesiones: { [S]: { id: S, location: { directory: 'C:\\p' } } } });
    puente.revisar();
    puente.revisar();
    check('un solo reporte', reportes.length === 1, JSON.stringify(reportes));
    check('con --opencode y el cwd', JSON.stringify(reportes[0]) === JSON.stringify(['reportar', 'sesion', '--opencode', S, 'cwd=C:\\p']));
    estado.ruta = { type: 'home' };
    puente.revisar();
    check('en el inicio no reporta nada', reportes.length === 1);
    estado.ruta = { type: 'session', sessionID: OTRA };
    puente.revisar();
    check('otra sesión: se reporta la nueva', reportes.length === 2 && reportes[1][3] === OTRA);
  });

  group('una subsesión cuenta como su raíz', () => {
    const { puente, reportes } = armar(mod, { ruta: { type: 'session', sessionID: HIJA }, sesiones: { [HIJA]: { id: HIJA, parentID: S } } });
    puente.revisar();
    check('se reporta la raíz', reportes.length === 1 && reportes[0][3] === S, JSON.stringify(reportes));
  });

  group('permiso pendiente y contestado (anexo S0 §6)', () => {
    const { puente, reportes } = armar(mod);
    puente.revisar();
    reportes.length = 0;
    puente.al(ev('session.execution.started', { sessionID: S }));
    puente.al(ev('permission.asked', { id: 'per_1', sessionID: S, action: 'shell', resources: ['git status'] }));
    check('pide: notification permission_prompt', JSON.stringify(reportes) === JSON.stringify([['reportar', 'notification', '--tipo', 'permission_prompt']]), JSON.stringify(reportes));
    puente.al(ev('permission.asked', { id: 'per_2', sessionID: S }));
    check('un segundo pedido no repite', reportes.length === 1);
    puente.al(ev('permission.replied', { sessionID: S, requestID: 'per_1', reply: 'once' }));
    check('queda uno: nada todavía', reportes.length === 1);
    puente.al(ev('permission.replied', { sessionID: S, requestID: 'per_2', reply: 'once' }));
    check('sin pendientes: pre_tool_use', JSON.stringify(reportes[1]) === JSON.stringify(['reportar', 'pre_tool_use']));
    puente.al(ev('session.execution.succeeded', { sessionID: S }));
    check('fin del turno: stop', JSON.stringify(reportes[2]) === JSON.stringify(['reportar', 'stop']));
  });

  group('formularios, subsesiones y otras sesiones', () => {
    const { puente, reportes } = armar(mod, { sesiones: { [HIJA]: { id: HIJA, parentID: S } } });
    puente.revisar();
    reportes.length = 0;
    puente.al(ev('form.created', { form: { id: 'frm_1', sessionID: S } }));
    check('un formulario también pide', reportes.length === 1 && reportes[0][1] === 'notification');
    puente.al(ev('form.cancelled', { id: 'frm_1', sessionID: S }));
    check('cancelado: pre_tool_use', reportes.length === 2 && reportes[1][1] === 'pre_tool_use');
    puente.al(ev('permission.asked', { id: 'per_h', sessionID: HIJA }));
    check('el permiso de una subsesión cuenta para el pane', reportes.length === 3 && reportes[2][1] === 'notification');
    puente.al(ev('session.execution.succeeded', { sessionID: HIJA }));
    check('el fin de la subsesión no es el del pane', reportes.length === 3);
    puente.al(ev('permission.asked', { id: 'per_o', sessionID: OTRA }));
    puente.al(ev('session.execution.failed', { sessionID: OTRA }));
    check('otra sesión del servidor no toca este pane', reportes.length === 3);
    puente.al(ev('session.execution.interrupted', { sessionID: S }));
    check('interrumpido: stop y los pendientes se olvidan', reportes.length === 4 && reportes[3][1] === 'stop' && puente.estado().pendientes === 0);
  });

  group('un evento roto o raro no rompe nada', () => {
    const { puente, reportes } = armar(mod);
    puente.al(null);
    puente.al({});
    puente.al(ev('permission.asked', { sessionID: S }));
    puente.al(ev('message.part.updated', { sessionID: S }));
    check('solo el reporte de la sesión', reportes.length === 1 && reportes[0][1] === 'sesion', JSON.stringify(reportes));
    const roto = mod.crearPuente({ ruta: () => { throw new Error('x'); }, sesion: () => { throw new Error('y'); }, reportar: () => reportes.push(['x']) });
    roto.revisar();
    roto.al(ev('permission.asked', { id: 'p', sessionID: S }));
    check('una ruta que tira no reporta', reportes.length === 1);
  });

  group('setup: fuera de un pane no hace nada', () => {
    const viejo = { ...process.env };
    delete process.env.LAGRANGE_PANE_TOKEN;
    let escucho = false;
    const r = mod.default.setup({ data: { listen: () => { escucho = true; return () => {}; } }, ui: { router: { current: () => ({ type: 'home' }) } } });
    check('sin limpieza ni escucha', r === undefined && !escucho);
    process.env = viejo;
    check('el id del plugin es otro que el del global', mod.default.id === 'lagrange-tui');
  });

  // Auditoría `652749` F1: el cableado real, con un `lterm` falso en el PATH que anota argumentos y entorno.
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feat267-tui-'));
  const anotado = path.join(dir, 'args.txt');
  const anotadoEnv = path.join(dir, 'env.txt');
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(dir, 'lterm.cmd'), `@echo off\r\necho %*>> "${anotado}"\r\necho [%LAGRANGE_HOOK_CWD%]>> "${anotadoEnv}"\r\n`);
  } else {
    fs.writeFileSync(path.join(dir, 'lterm'), `#!/bin/sh\necho "$@" >> "${anotado}"\necho "[${'$'}{LAGRANGE_HOOK_CWD}]" >> "${anotadoEnv}"\n`, { mode: 0o755 });
  }
  const leer = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split(/\r?\n/).map((l) => l.trim()) : []);
  const esperar = async (f, n, ms = 8000) => {
    const fin = Date.now() + ms;
    while (leer(f).length < n && Date.now() < fin) await new Promise((r) => setTimeout(r, 50));
    return leer(f);
  };
  const entornoViejo = { ...process.env };
  try {
    process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
    Object.assign(process.env, { LAGRANGE_PANE_TOKEN: 'x'.repeat(64), LAGRANGE_TERM_PIPE: 'tubo', LAGRANGE_PANE_ID: '7' });
    delete process.env.LAGRANGE_HOOK_CWD;

    await group('setup dentro de un pane: sesión, permiso, fin de turno y limpieza', async () => {
      let oyente = null;
      let quitado = false;
      const api = {
        data: {
          listen: (fn) => { oyente = fn; return () => { quitado = true; }; },
          session: { get: (id) => (id === S ? { id: S, location: { directory: 'C:\\vs work\\x' } } : undefined) },
        },
        ui: { router: { current: () => ({ type: 'session', sessionID: S }) } },
      };
      const limpiar = mod.default.setup(api);
      check('registró el oyente', typeof oyente === 'function' && typeof limpiar === 'function');
      oyente({ details: ev('permission.asked', { id: 'per_1', sessionID: S }) });
      oyente({ details: ev('permission.replied', { sessionID: S, requestID: 'per_1', reply: 'once' }) });
      oyente({ details: ev('session.execution.succeeded', { sessionID: S }) });
      const args = await esperar(anotado, 4);
      check('los cuatro reportes, en orden', JSON.stringify(args) === JSON.stringify([
        `reportar sesion --opencode ${S}`, 'reportar notification --tipo permission_prompt', 'reportar pre_tool_use', 'reportar stop',
      ]), JSON.stringify(args));
      const envs = leer(anotadoEnv);
      check('la carpeta solo en el reporte de la sesión', envs[0] === '[C:\\vs work\\x]' && envs.slice(1).every((e) => e === '[]' || e === '[%LAGRANGE_HOOK_CWD%]'), JSON.stringify(envs));
      limpiar();
      check('la limpieza quita el oyente', quitado);
    });

    await group('correrLterm: sin lterm o colgado, nunca traba', async () => {
      const sinLterm = { ...process.env, PATH: entornoViejo.PATH };
      const t0 = Date.now();
      const r = await mod.correrLterm(['reportar', 'stop'], sinLterm);
      check('sin lterm: false y rápido', r === false && Date.now() - t0 < 5000, `${r} ${Date.now() - t0} ms`);
      const colgado = fs.mkdtempSync(path.join(os.tmpdir(), 'feat267-colgado-'));
      if (process.platform === 'win32') fs.writeFileSync(path.join(colgado, 'lterm.cmd'), '@echo off\r\nping -n 30 127.0.0.1 > nul\r\n');
      else fs.writeFileSync(path.join(colgado, 'lterm'), '#!/bin/sh\nsleep 30\n', { mode: 0o755 });
      const t1 = Date.now();
      const r2 = await mod.correrLterm(['reportar', 'stop'], { ...process.env, PATH: `${colgado}${path.delimiter}${entornoViejo.PATH}` }, 300);
      check('colgado: corta al tope y devuelve false', r2 === false && Date.now() - t1 < 3000, `${r2} ${Date.now() - t1} ms`);
      // El `taskkill` asíncrono termina solo; se da un margen antes de borrar la carpeta.
      await new Promise((ok) => setTimeout(ok, 1500));
      try { fs.rmSync(colgado, { recursive: true, force: true }); } catch { /* el árbol puede tardar en morir */ }
    });
  } finally {
    process.env = entornoViejo;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temporal */ }
  }

  report();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
