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
      process.env.PATH = viejo.split(path.delimiter).filter((p) => p !== dir).join(path.delimiter);
      const t = Date.now();
      const sin = await mod.correrLterm(['inbox', '--json'], 5000).promesa;
      check('sin lterm: null y rápido', sin === null && Date.now() - t < 5000);
    } finally {
      process.env.PATH = viejo;
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temporal */ }
    }
  });

  report();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
