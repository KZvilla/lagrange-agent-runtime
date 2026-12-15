'use strict';

/**
 * FEAT-252 D4, D7 — git para los encargos de cambio.
 *
 * `gitSeguro` corre git sobre el repo o el worktree del agente sin ejecutar nada del repo (R1 F2, N3; R2 F1, F16):
 *   - `copia.prefijoGit`: `core.hooksPath` en una carpeta vacía nuestra, `core.fsmonitor=false`, `core.pager=cat`,
 *     `commit.gpgsign=false`;
 *   - `core.autocrlf=false` y `core.safecrlf=false`: el checkout y el `add` trabajan con los bytes del blob, que es lo que
 *     `edit_file` compara (medido el 2026-12-14 con git 2.49: con `autocrlf=true` el worktree quedaba en CRLF);
 *   - `--attr-source=<árbol vacío>` (git 2.40+): no se lee el `.gitattributes` del árbol, así no hay filtro
 *     `clean`/`smudge` (medido: `add` con la opción no corre el `clean`);
 *   - `--no-optional-locks` y `core.quotePath=false`.
 * Con git anterior a 2.40 no se corren cambios (no se reintenta sin la opción: `add` y `checkout` escriben).
 *
 * `aplicar` es lo único que corre en el checkout del usuario y **sin** `gitSeguro`: es su clic, con sus hooks, sus
 * filtros y sus atributos, como si mergeara a mano (D7, R2 F10b).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { prefijoGit } = require('./copia.js');

const ARBOL_VACIO = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const VERSION_MINIMA = [2, 40];
const TIMEOUT_MS = 120_000;
const MAX_SALIDA = 64 * 1024 * 1024;

/** `git …` asíncrono: `{ ok, stdout, stderr, codigo }`. Nunca lanza. */
function correr(args, { cwd, timeout = TIMEOUT_MS, env } = {}) {
  return new Promise((resolve) => {
    execFile('git', args, {
      cwd, timeout, maxBuffer: MAX_SALIDA, windowsHide: true, encoding: 'utf8',
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...(env || {}) }
    }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || '').trim(), codigo: err ? (err.code ?? 1) : 0 });
    });
  });
}

let versionCache = null;
/** `{ ok, version, motivo? }`: ok si git está y es 2.40 o más nuevo. Se calcula una vez por proceso. */
async function versionGit() {
  if (versionCache) return versionCache;
  const r = await correr(['version']);
  const m = r.ok && r.stdout.match(/git version (\d+)\.(\d+)/);
  if (!m) versionCache = { ok: false, version: null, motivo: 'no encontré git en el PATH del daemon' };
  else {
    const [mayor, menor] = [Number(m[1]), Number(m[2])];
    const alcanza = mayor > VERSION_MINIMA[0] || (mayor === VERSION_MINIMA[0] && menor >= VERSION_MINIMA[1]);
    versionCache = alcanza
      ? { ok: true, version: `${mayor}.${menor}` }
      : { ok: false, version: `${mayor}.${menor}`, motivo: `el git del daemon es ${mayor}.${menor}; los encargos de cambio piden 2.40 o más nuevo` };
  }
  return versionCache;
}
/** Para los tests. */
function olvidarVersion() { versionCache = null; }

/** Una carpeta de hooks vacía, nuestra, para una operación. */
function hooksVacios() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lagrange-cambio-hooks-'));
}

/** git sobre `dir` con todo el prefijo de seguridad. */
async function gitSeguro(dir, args, opciones = {}) {
  const hooks = hooksVacios();
  try {
    return await correr([
      '--no-optional-locks', `--attr-source=${ARBOL_VACIO}`, ...prefijoGit(dir, hooks),
      '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'core.quotePath=false', ...args
    ], opciones);
  } finally {
    try { fs.rmSync(hooks, { recursive: true, force: true }); } catch {}
  }
}

const mal = (codigo, motivo) => ({ ok: false, codigo, motivo });
const corto = (t) => String(t || '').split('\n').filter(Boolean).slice(-2).join(' · ').slice(0, 300);

/** D4.2 (R1 N7) — `alma/<alma>/<id>-<slug>`: el slug sale del título, sin tildes, `[a-z0-9-]`, hasta 30. */
function nombreDeRama(alma, id, titulo) {
  const slug = String(titulo || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/g, '');
  const a = String(alma || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'alma';
  return `alma/${a}/${id}${slug ? `-${slug}` : ''}`;
}

/** Lo que hace falta antes de tomar un cambio: git nuevo, repo con commits, sin submódulos. */
async function verificarRepo(repo) {
  const v = await versionGit();
  if (!v.ok) return mal('git', v.motivo);
  const top = await gitSeguro(repo, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return mal('repo', 'la carpeta no es un repo git');
  const head = await gitSeguro(repo, ['rev-parse', '--verify', 'HEAD^{commit}']);
  if (!head.ok) return mal('repo', 'el repo no tiene commits todavía');
  if (fs.existsSync(path.join(repo, '.gitmodules'))) return mal('repo', 'el repo tiene submódulos: los encargos de cambio no los manejan');
  return { ok: true, version: v.version };
}

/**
 * D4.1, D4.2 — La base y el worktree. `base`: rama o commit (o null: HEAD). Devuelve `{ ok, sha, ramaBase, rama, dir }`.
 * `ramaBase`: el nombre de la rama de base, o null si es un commit o el checkout está detached.
 */
async function prepararWorktree({ repo, base = null, rama, dir }) {
  const ver = await verificarRepo(repo);
  if (!ver.ok) return ver;
  const ref = base || 'HEAD';
  const sha = await gitSeguro(repo, ['rev-parse', '--verify', `${ref}^{commit}`]);
  if (!sha.ok) return mal('base', `la base «${ref}» no es una rama ni un commit del repo`);
  let ramaBase = null;
  if (!base) {
    const s = await gitSeguro(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    ramaBase = s.ok ? s.stdout.trim() : null;
  } else {
    const esRama = await gitSeguro(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${base}`]);
    ramaBase = esRama.ok ? base : null;
  }
  const formato = await gitSeguro(repo, ['check-ref-format', '--branch', rama]);
  if (!formato.ok) return mal('rama', `«${rama}» no es un nombre de rama válido`);
  const existe = await gitSeguro(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${rama}`]);
  if (existe.ok) return mal('rama', `ya hay una rama «${rama}»: no se pisa`);
  if (fs.existsSync(dir)) return mal('worktree', `ya existe ${dir}`);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const w = await gitSeguro(repo, ['worktree', 'add', '-b', rama, dir, sha.stdout.trim()]);
  if (!w.ok) return mal('worktree', `no se pudo armar el worktree: ${corto(w.stderr)}`);
  return { ok: true, sha: sha.stdout.trim(), ramaBase, rama, dir };
}

/** D4.4 — Un commit con lo que haya. `{ ok, commit: sha | null }` (null: no había cambios). */
async function commitear(dir, { mensaje, autor }) {
  const add = await gitSeguro(dir, ['add', '-A']);
  if (!add.ok) return mal('commit', `git add falló: ${corto(add.stderr)}`);
  const quieto = await gitSeguro(dir, ['diff', '--cached', '--quiet']);
  if (quieto.ok) return { ok: true, commit: null };
  const c = await gitSeguro(dir, ['-c', `user.name=${autor}`, '-c', 'user.email=lagrange@local', 'commit', '--no-verify', '-q', '-m', mensaje]);
  if (!c.ok) return mal('commit', `git commit falló: ${corto(c.stderr)}`);
  const sha = await gitSeguro(dir, ['rev-parse', 'HEAD']);
  return { ok: true, commit: sha.stdout.trim() };
}

/** D4.5 — Lo que una tarea fallida dejó a medias se va: el worktree vuelve al último commit. */
async function descartarAMedias(dir) {
  const a = await gitSeguro(dir, ['reset', '--hard', '-q']);
  const b = await gitSeguro(dir, ['clean', '-fdq']);
  return a.ok && b.ok ? { ok: true } : mal('limpiar', corto(a.stderr || b.stderr));
}

/** `[{ path, mas, menos }]` entre dos commits (los binarios, con `mas`/`menos` null). */
async function stat(repo, desde, hasta) {
  const r = await gitSeguro(repo, ['diff', '--no-ext-diff', '--no-textconv', '--numstat', desde, hasta]);
  if (!r.ok) return [];
  return r.stdout.split('\n').filter(Boolean).map((l) => {
    const [m, q, ...p] = l.split('\t');
    return { path: p.join('\t'), mas: m === '-' ? null : Number(m), menos: q === '-' ? null : Number(q) };
  });
}

/** El diff unificado entre dos commits, hasta `max` bytes. `{ ok, diff, recortado }`. */
async function diff(repo, desde, hasta, { max = 512 * 1024 } = {}) {
  const r = await gitSeguro(repo, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', desde, hasta]);
  if (!r.ok) return mal('diff', corto(r.stderr) || 'no se pudo armar el diff');
  const recortado = Buffer.byteLength(r.stdout, 'utf8') > max;
  return { ok: true, diff: recortado ? Buffer.from(r.stdout, 'utf8').subarray(0, max).toString('utf8') : r.stdout, recortado };
}

/** Los commits de la rama desde la base, del más viejo al más nuevo. */
async function commitsDe(repo, desde, hasta) {
  const r = await gitSeguro(repo, ['rev-list', '--reverse', `${desde}..${hasta}`]);
  return r.ok ? r.stdout.split('\n').filter(Boolean) : [];
}

/** D4.7 — El worktree se va; la rama queda. */
async function quitarWorktree(repo, dir) {
  const r = await gitSeguro(repo, ['worktree', 'remove', '--force', dir]);
  if (!r.ok) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} await gitSeguro(repo, ['worktree', 'prune']); }
  return { ok: true };
}

/** Al arrancar: `worktree prune` en el repo y los `<dir>` huérfanos fuera. */
async function podarWorktrees(repo, base) {
  try {
    for (const e of fs.readdirSync(base, { withFileTypes: true })) if (e.isDirectory()) fs.rmSync(path.join(base, e.name), { recursive: true, force: true });
  } catch {}
  await gitSeguro(repo, ['worktree', 'prune']);
  return { ok: true };
}

/** D7 — `:borrar-rama`. */
async function borrarRama(repo, rama) {
  const r = await gitSeguro(repo, ['branch', '-D', rama]);
  if (!r.ok && !/not found|no se encontr/i.test(r.stderr)) return mal('rama', `no se pudo borrar la rama: ${corto(r.stderr)}`);
  return { ok: true };
}

/** El sha de una ref en el repo, o null. */
async function shaDe(repo, ref) {
  const r = await gitSeguro(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return r.ok ? r.stdout.trim() : null;
}

/**
 * D7 — Aplicar: un merge en el checkout del usuario, sin `gitSeguro` (es su clic: corren sus hooks y sus filtros).
 * Antes: la rama existe y apunta al último commit del encargo; el checkout está en la rama de base; sin cambios en
 * archivos seguidos; sin una operación de git en curso (R1 F6). Si el merge falla y dejó un `MERGE_HEAD` que antes no
 * estaba, `merge --abort`; si no, no se toca nada.
 */
async function aplicar({ repo, ramaBase, rama, shaFinal, mensaje }) {
  const g = (args) => correr(['-C', repo, ...args]);
  if (!ramaBase) return mal('base', `la base no era una rama: mergeá a mano (git merge --no-ff ${rama})`);
  const r = await g(['rev-parse', '--verify', '--quiet', `refs/heads/${rama}`]);
  if (!r.ok) return mal('rama', `la rama ${rama} ya no está`);
  if (shaFinal && r.stdout.trim() !== shaFinal) return mal('rama', `la rama ${rama} cambió desde que terminó el encargo: mergeala a mano si es lo que querés`);
  const baseExiste = await g(['rev-parse', '--verify', '--quiet', `refs/heads/${ramaBase}`]);
  if (!baseExiste.ok) return mal('base', `la rama de base «${ramaBase}» ya no existe: mergeá a mano (git merge --no-ff ${rama})`);
  const actual = await g(['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (!actual.ok || actual.stdout.trim() !== ramaBase) return mal('checkout', `el checkout está en ${actual.ok ? `«${actual.stdout.trim()}»` : 'un commit suelto'}, no en «${ramaBase}»: cambiá a ${ramaBase} y volvé a aplicar`);
  const gitDir = await g(['rev-parse', '--absolute-git-dir']);
  if (!gitDir.ok) return mal('repo', 'no encontré el .git del checkout');
  const gd = gitDir.stdout.trim();
  for (const [f, que] of [['MERGE_HEAD', 'un merge'], ['CHERRY_PICK_HEAD', 'un cherry-pick'], ['REVERT_HEAD', 'un revert'], ['rebase-merge', 'un rebase'], ['rebase-apply', 'un rebase']]) {
    if (fs.existsSync(path.join(gd, f))) return mal('en-curso', `hay ${que} a medias en el checkout: terminalo o abortalo y volvé a aplicar`);
  }
  const sucio = await correr(['--no-optional-locks', '-C', repo, 'status', '--porcelain', '--untracked-files=no']);
  if (!sucio.ok) return mal('status', `git status falló: ${corto(sucio.stderr)}`);
  if (sucio.stdout.trim()) return mal('sucio', 'el checkout tiene cambios sin commitear: commitealos o guardalos (stash) y volvé a aplicar');
  const m = await g(['merge', '--no-ff', '--no-edit', '-m', mensaje, rama]);
  if (!m.ok) {
    if (fs.existsSync(path.join(gd, 'MERGE_HEAD'))) await g(['merge', '--abort']);
    return mal('conflicto', `el merge no salió y quedó como estaba: ${corto(m.stderr || m.stdout)}`);
  }
  const sha = await g(['rev-parse', 'HEAD']);
  return { ok: true, commit: sha.stdout.trim() };
}

module.exports = {
  ARBOL_VACIO, VERSION_MINIMA, versionGit, olvidarVersion, gitSeguro, nombreDeRama, verificarRepo, prepararWorktree, commitear,
  descartarAMedias, stat, diff, commitsDe, quitarWorktree, podarWorktrees, borrarRama, shaDe, aplicar
};
