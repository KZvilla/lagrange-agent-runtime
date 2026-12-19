#!/usr/bin/env node
/**
 * FEAT-268 (Lagrange Desktop) — Puente agy → Lagrange Terminal. Dentro de un pane de la terminal, la status line deja acá
 * la conversación y el estado de agy, y este módulo se los informa a la terminal con `lterm reportar`:
 *  - la conversación (`reportar sesion --agy <id>`), para dejar escrita la línea que la retoma al reabrir el espacio;
 *  - el estado, con los mismos eventos que el hook de Claude Code: un permiso a la vista (`notification --tipo
 *    permission_prompt`), trabajando (`pre_tool_use`) y fin del turno (`stop`).
 *
 * Nunca demora ni rompe el dibujo: la status line solo escribe un archivo y, si hay algo nuevo, lanza este mismo archivo
 * como un proceso aparte, uno por pane. No hay temporizadores: todo sale de un dibujo de agy. Fuera de un pane no hace
 * nada. No lanza agy. Es independiente (`npm run agy:plugin` copia solo `agy-plugin/`): no importa nada de `mcp-server/`.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** El id que acepta la terminal (`agy_interactivo::es_conversacion`): va a una línea de comandos. */
const RE_SESION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/** `--agy`: son de agy, no del hook de otro agente que herede el entorno del pane. */
const EVENTOS = {
  permiso: ['reportar', 'notification', '--tipo', 'permission_prompt', '--agy', '--json'],
  trabaja: ['reportar', 'pre_tool_use', '--agy', '--json'],
  fin: ['reportar', 'stop', '--agy', '--json']
};
const TOPE_LTERM_MS = 2000;
/** La terminal mira los procesos del pane cada segundo: un agy recién abierto puede no estar todavía. */
const INTENTOS = 3;
const ENTRE_INTENTOS_MS = 1500;
/** Si la terminal no lo aplicó (un interruptor apagado, una versión anterior), no se insiste hasta que pase esto. */
const PAUSA_MS = 60 * 1000;
const VIDA_MS = 25 * 1000;
const CANDADO_VIEJO_MS = 60 * 1000;
/** El candado de anotar dura un par de milisegundos; uno de más de esto quedó de un proceso cortado. */
const ANOTAR_VIEJO_MS = 5 * 1000;
/** Cuánto espera un dibujo (ya dibujado) para anotar: si se rinde el último de un turno, nadie avisa que terminó. */
const PACIENCIA_MS = 500;
const ARCHIVO_VIEJO_MS = 7 * 24 * 60 * 60 * 1000;

const win = process.platform === 'win32';
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const pausaCorta = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** ¿Estamos en un pane de Lagrange Terminal? Las tres variables que `lterm` necesita. */
export function enPane(env = process.env) {
  return Boolean(env.LAGRANGE_PANE_TOKEN && env.LAGRANGE_PANE_ID && env.LAGRANGE_TERM_PIPE);
}

/** La carpeta de trabajo, del usuario (no la temporal compartida de un Linux con varios). */
export function carpeta(env = process.env) {
  const raiz = win ? env.LOCALAPPDATA || os.tmpdir() : env.XDG_RUNTIME_DIR || path.join(env.HOME || os.homedir(), '.cache');
  return path.join(raiz, 'lagrange', 'agy-puente');
}

/** Los archivos del pane, sin su token en el nombre. */
export function base(env = process.env) {
  const h = createHash('sha256').update(`${env.LAGRANGE_TERM_PIPE}\n${env.LAGRANGE_PANE_ID}\n${env.LAGRANGE_PANE_TOKEN}`).digest('hex').slice(0, 24);
  return path.join(carpeta(env), h);
}

const carpetaValida = (c) => (typeof c === 'string' && c.length > 0 && c.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(c) ? c : null);

/** Lo que hay que informar según el JSON de la status line. `abre`: agy recién arranca, lo informado antes ya no vale. */
export function quiere(datos) {
  const d = datos && typeof datos === 'object' ? datos : {};
  const id = typeof d.conversation_id === 'string' ? d.conversation_id.trim() : '';
  const estado = d.agent_state;
  const evento = d.tool_confirmation_pending === true ? 'permiso'
    : estado === 'working' || estado === 'tool_use' ? 'trabaja'
      : estado === 'idle' ? 'fin' : null;
  return { sesion: RE_SESION.test(id) ? id : null, evento, cwd: carpetaValida(d.cwd), abre: !id || estado === 'authenticating' || estado === 'initializing' };
}

/**
 * Lo que falta informar en `t`: la sesión si cambió, y el evento si cambió (el `fin` de un agy que no empezó nada no
 * cuenta). Cada uno con su pausa: con la restauración apagada en la terminal, el estado se sigue informando.
 */
export function falta(q, hecho, t = Date.now()) {
  const h = hecho || {};
  const libre = (k) => !(h.pausas && t < h.pausas[k]);
  const evento = q.evento && q.evento !== h.evento && !(q.evento === 'fin' && !h.evento) && libre('evento') ? q.evento : null;
  return { sesion: q.sesion && q.sesion !== h.sesion && libre('sesion') ? q.sesion : null, evento };
}

const leerJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
/** Lo anotado, revalidado: de acá sale una línea de comandos. */
function leerQuiere(b) {
  const q = leerJson(`${b}.quiere.json`);
  if (!q || typeof q !== 'object' || !Number.isFinite(q.t) || !Number.isFinite(q.abre)) return null;
  const sesion = typeof q.sesion === 'string' && RE_SESION.test(q.sesion) ? q.sesion : null;
  const evento = Object.hasOwn(EVENTOS, String(q.evento)) ? q.evento : null;
  return { t: q.t, abre: q.abre, sesion, evento, cwd: carpetaValida(q.cwd) };
}
function escribirJson(p, v) {
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v), { mode: 0o600 });
  // En Windows, renombrar sobre un archivo que otro está leyendo falla por un instante.
  for (let i = 0; ; i++) {
    try { return fs.renameSync(tmp, p); } catch (err) {
      if (i >= 10) { fs.rmSync(tmp, { force: true }); throw err; }
      pausaCorta(5);
    }
  }
}

/** Lo que queda anotado con este dibujo sobre lo que había. Un agy que arranca empieza de cero. */
export function anotacion(q, antes, t) {
  // Sin conversación todavía, los dibujos siguientes son del mismo arranque.
  const sigue = antes && (!q.abre || antes.sesion === null);
  const previo = sigue ? antes : { abre: t, sesion: null, evento: null };
  const evento = q.evento === 'fin' && !previo.evento ? null : q.evento || previo.evento;
  return { t, abre: previo.abre, sesion: q.abre ? null : q.sesion || previo.sesion, evento, cwd: q.cwd };
}

/**
 * Desde la status line, con lo dibujado ya escrito: anota lo que hay que informar y, si falta algo, lanza el proceso que
 * lo informa. `t`: cuándo empezó este dibujo. Dos dibujos pueden solaparse: anotar es leer, comparar y escribir con un
 * candado, así el más viejo no pisa al más nuevo. Devuelve si lanzó.
 */
export function avisar(datos, { env = process.env, t = Date.now(), lanzar = lanzarAparte, paciencia = PACIENCIA_MS } = {}) {
  if (!enPane(env)) return false;
  const b = base(env);
  fs.mkdirSync(path.dirname(b), { recursive: true, mode: 0o700 });
  const candado = `${b}.anotar`;
  const hasta = Date.now() + paciencia;
  let mio = tomarCandado(candado, ANOTAR_VIEJO_MS);
  while (!mio && Date.now() < hasta) {
    pausaCorta(5);
    mio = tomarCandado(candado, ANOTAR_VIEJO_MS);
  }
  if (!mio) return false; // el próximo dibujo lo anota
  let nuevo;
  try {
    const antes = leerQuiere(b);
    if (antes && antes.t > t) return false;
    nuevo = anotacion(quiere(datos), antes, t);
    // También sin cambios: la hora es la que frena a uno más viejo que llegue después.
    escribirJson(`${b}.quiere.json`, nuevo);
  } finally {
    soltarCandado(candado, mio);
  }
  const f = falta(nuevo, hechoVigente(b, nuevo), t);
  if (!f.sesion && !f.evento) return false;
  lanzar(b, env);
  return true;
}

/** Lo informado, si es de este arranque de agy (si no, nada). */
function hechoVigente(b, q) {
  const h = leerJson(`${b}.hecho.json`);
  return h && h.abre === q.abre ? h : { abre: q.abre };
}

function lanzarAparte(b, env) {
  const p = spawn(process.execPath, [fileURLToPath(import.meta.url), '--informar', b], {
    detached: true, stdio: 'ignore', windowsHide: true, env
  });
  p.on('error', () => {});
  p.unref();
}

/** Corre `lterm` (en Windows `lterm.cmd`, lo resuelve el shell) y devuelve su JSON, o null. Corta el árbol al vencer. */
export function lterm(args, env = process.env, topeMs = TOPE_LTERM_MS) {
  return new Promise((ok) => {
    let salida = '';
    let p;
    try {
      p = spawn('lterm', args, { shell: win, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, env });
    } catch { return ok(null); }
    const tope = setTimeout(() => {
      try {
        if (win && p.pid) spawnSync('taskkill', ['/pid', String(p.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true, timeout: 2000 });
        else p.kill('SIGKILL');
      } catch {}
      ok(null);
    }, topeMs);
    p.stdout.on('data', (d) => { if (salida.length < 65536) salida += d; });
    p.on('error', () => { clearTimeout(tope); ok(null); });
    p.on('close', () => {
      clearTimeout(tope);
      try { ok(JSON.parse(salida.split(/\r?\n/)[0])); } catch { ok(null); }
    });
  });
}

/** Toma el candado y devuelve su marca, o null. Uno viejo (de un proceso cortado) se aparta con un solo movimiento. */
function tomarCandado(p, viejoMs) {
  const marca = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  for (let i = 0; i < 2; i++) {
    try { fs.writeFileSync(p, marca, { flag: 'wx', mode: 0o600 }); return marca; } catch {}
    try {
      if (Date.now() - fs.statSync(p).mtimeMs < viejoMs) return null;
      const aparte = `${p}.${marca}`;
      fs.renameSync(p, aparte);
      // Entre mirar y apartar, otro pudo renovarlo: se le devuelve (si no puso ya otro) y se abandona.
      const eraNuevo = Date.now() - fs.statSync(aparte).mtimeMs < viejoMs;
      if (eraNuevo && !fs.existsSync(p)) fs.renameSync(aparte, p);
      else fs.rmSync(aparte, { force: true });
      if (eraNuevo) return null;
    } catch {}
  }
  return null;
}

/** Suelta el candado si sigue siendo el propio. */
function soltarCandado(p, marca) {
  try { if (fs.readFileSync(p, 'utf8') === marca) fs.rmSync(p, { force: true }); } catch {}
}

/** Borra lo de panes que ya no están: solo archivos propios (por su nombre), nunca a través de un enlace. */
function barrerViejos(dir) {
  try {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!f.isFile() || !/^[0-9a-f]{24}\./.test(f.name)) continue;
      const p = path.join(dir, f.name);
      try { if (Date.now() - fs.lstatSync(p).mtimeMs > ARCHIVO_VIEJO_MS) fs.rmSync(p, { force: true }); } catch {}
    }
  } catch {}
}

/**
 * El proceso aparte: con el candado del pane, informa lo último anotado hasta ponerse al día. Como manda lo último y no
 * una lista, dos dibujos seguidos no llegan desordenados. Solo lo que la terminal aplicó cuenta como informado. Si se le
 * acaba el tiempo con algo pendiente, le pasa la posta a otro (`relevar`): el que lanzó ese dibujo ya se fue, al
 * encontrar el candado tomado. La cadena termina porque cada cosa tiene tres intentos y después una pausa.
 */
export async function informar(b, { env = process.env, correr = lterm, espera = dormir, relevar = lanzarAparte, vida = VIDA_MS } = {}) {
  const fin = Date.now() + vida;
  const candado = `${b}.candado`;
  const pendiente = () => {
    const q = leerQuiere(b);
    const f = q ? falta(q, hechoVigente(b, q)) : {};
    return f.sesion || f.evento ? { q, f } : null;
  };
  do {
    const mio = tomarCandado(candado, CANDADO_VIEJO_MS);
    if (!mio) return;
    try {
      let intentos = 0;
      let cual = null;
      for (let p = pendiente(); p && Date.now() < fin; p = pendiente()) {
        const { q, f } = p;
        const hecho = hechoVigente(b, q);
        // Primero la sesión; el evento, después.
        const que = f.sesion ? 'sesion' : 'evento';
        // Si lo que hay que informar cambió en la espera, es otra cosa: tiene sus propios intentos.
        const ahora = `${q.abre} ${que} ${f[que]}`;
        if (ahora !== cual) { cual = ahora; intentos = 0; }
        const entorno = { ...env };
        delete entorno.LAGRANGE_HOOK_CWD;
        if (q.cwd) entorno.LAGRANGE_HOOK_CWD = q.cwd;
        const r = await correr(f.sesion ? ['reportar', 'sesion', '--agy', f.sesion, '--json'] : EVENTOS[f.evento], entorno);
        if (r && r.aplicado === true) {
          escribirJson(`${b}.hecho.json`, { ...hecho, [que]: f[que] });
        } else if (++intentos >= INTENTOS) {
          intentos = 0;
          escribirJson(`${b}.hecho.json`, { ...hecho, pausas: { ...hecho.pausas, [que]: Date.now() + PAUSA_MS } });
        } else {
          await espera(ENTRE_INTENTOS_MS);
        }
      }
    } finally {
      soltarCandado(candado, mio);
    }
    // Lo que se anotó entre la última mirada y soltar el candado no lanzó a nadie: se vuelve a mirar.
  } while (pendiente() && Date.now() < fin);
  if (pendiente()) relevar(b, env);
  barrerViejos(path.dirname(b));
}

if (process.argv[2] === '--informar' && process.argv[3] && enPane()) {
  informar(process.argv[3]).then(() => process.exit(0), () => process.exit(0));
}
