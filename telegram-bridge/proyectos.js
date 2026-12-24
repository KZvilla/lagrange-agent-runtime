/**
 * FEAT-272 S1 — En qué proyecto corren las tareas de un chat (`/plan`, `/run`, `/resume`, el texto suelto y «Ejecutar
 * cambios») y qué mira `/diff`.
 *
 * Los que se pueden elegir salen de la lista de `/claude` (`getProjectAllowlist`: los de confianza de Claude Code y los
 * agregados a mano, menos `deny_paths` y lo que `ALLOWED_WORKSPACES` deje afuera). `WORKSPACE_DIR` está siempre: es donde
 * corrían antes, y sigue siendo el que rige si no se eligió ninguno. Una ruta nunca llega desde Telegram: viaja un id, y
 * se busca de nuevo en la lista cada vez que se va a usar.
 */
import fs from 'node:fs';
import path from 'node:path';
import { getProjectAllowlist } from './claude-launcher.js';
import { resolveWorkspace } from './policy.js';

/** El id de `WORKSPACE_DIR`. Los de la lista son 8 dígitos hexadecimales. */
export const ID_FIJO = 'ws';

const misma = (a, b) => {
  const norma = (r) => (process.platform === 'win32' ? path.resolve(r).toLowerCase() : path.resolve(r));
  return norma(a) === norma(b);
};
const esCarpeta = (ruta) => { try { return fs.statSync(ruta).isDirectory(); } catch { return false; } };

/** ¿`dir` está en un repositorio de git? Mira `.git` hacia arriba, sin lanzar git. */
export function esRepo(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return true;
    if (path.dirname(d) === d) return false;
  }
}

const fijo = () => {
  const ruta = resolveWorkspace();
  return { id: ID_FIJO, ruta, nombre: path.basename(ruta) || ruta };
};

/** Los que ofrece `/proyecto`: `WORKSPACE_DIR` y los repositorios de la lista. */
export function listarProyectos({ listar = getProjectAllowlist } = {}) {
  const base = fijo();
  const otros = listar()
    .filter((p) => !misma(p.path, base.ruta) && fs.existsSync(path.join(p.path, '.git')))
    .map((p) => ({ id: p.id, ruta: p.path, nombre: p.displayName }));
  return [base, ...otros];
}

/**
 * El proyecto de un id guardado, si todavía se puede usar: `{ ok: true, id, ruta, nombre }` o `{ ok: false, motivo }`.
 * `ruta`: la que tenía cuando se guardó (un plan). Si ahora es otra, no se usa: `WORKSPACE_DIR` pudo cambiar en el medio.
 */
export function resolverProyecto(id, { ruta = null, listar = getProjectAllowlist } = {}) {
  let p;
  if (!id || id === ID_FIJO) p = fijo();
  else {
    const e = listar().find((x) => x.id === id);
    p = e ? { id: e.id, ruta: e.path, nombre: e.displayName } : null;
  }
  if (!p || !esCarpeta(p.ruta) || (ruta && !misma(ruta, p.ruta))) {
    return { ok: false, motivo: `El proyecto${ruta ? ` \`${path.basename(ruta)}\`` : ''} ya no está disponible: no se corrió nada. Elegí otro con /proyecto.` };
  }
  return { ok: true, ...p };
}
