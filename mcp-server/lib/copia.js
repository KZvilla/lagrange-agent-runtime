/**
 * Las reglas de nombres prohibidos y el prefijo de seguridad de git (FEAT-061 fase 2).
 *
 * BE-185 — Este módulo era la copia plana, la sincronización de vuelta y el commit seguro de los lotes confinados.
 * Los lotes se retiraron en 3.0.0 y con ellos `copiaPlana`, `sincronizar`, `commitSeguro`, `crearHooksVacio` y
 * `dentroDeDeclarados` (auditoría de S1, F1). Quedan las dos piezas que usan la instantánea de los motores por API
 * (`lib/instantanea.js`) y la edición por API (`motores/edicion-api.js`):
 *
 *  - `rutaProhibida`: `.git` en cualquier nivel, incluidas las variantes que NTFS resuelve al mismo nombre (`.Git`,
 *    `.git.`, `.git `, `GIT~1`, cualquier nombre con `:`), y los nombres reservados de Windows (`CON`, `NUL`,
 *    `COM1`…), también con extensión.
 *  - `prefijoGit`: los `-c` que van en CUALQUIER invocación de git sobre un árbol ajeno, para que un `.git/config` o
 *    un hook plantado no ejecuten código en el host.
 */

const RESERVADOS_WINDOWS = new Set([
  'con', 'prn', 'aux', 'nul',
  ...Array.from({ length: 10 }, (_, i) => `com${i}`),
  ...Array.from({ length: 10 }, (_, i) => `lpt${i}`)
]);

/**
 * Lleva un nombre a lo que Win32 resuelve realmente: minúsculas y sin puntos ni
 * espacios finales. `".git. "` y `".GIT"` son el mismo directorio para el
 * sistema de archivos; compararlos crudos es el bug.
 */
function normalizarNombreWin32(nombre) {
  return String(nombre || '').replace(/[. ]+$/, '').toLowerCase();
}

/**
 * ¿Este componente de ruta es de los que no se copian nunca?
 */
function nombreProhibido(nombre) {
  const crudo = String(nombre || '');
  if (crudo.includes(':')) return 'flujo alternativo de datos (:)';

  const normal = normalizarNombreWin32(crudo);
  if (!normal) return 'nombre vacío';
  if (normal === '.git') return '.git';
  // Nombre corto 8.3: `GIT~1` resuelve a `.git` sin llamarse `.git`.
  if (/~\d+$/.test(normal)) return 'nombre corto 8.3';
  // El dispositivo manda aunque tenga extensión: `nul.tar.gz` sigue siendo NUL.
  const base = normal.split('.')[0];
  if (RESERVADOS_WINDOWS.has(base)) return `nombre reservado de Windows (${base})`;
  return null;
}

function rutaProhibida(relativa) {
  for (const parte of String(relativa).split(/[\\/]+/)) {
    if (!parte || parte === '.') continue;
    if (parte === '..') return 'salto de directorio (..)';
    const motivo = nombreProhibido(parte);
    if (motivo) return motivo;
  }
  return null;
}

/**
 * El prefijo de seguridad de CUALQUIER invocación de git sobre el worktree.
 *
 * Va en una sola función porque los `-c` no persisten entre comandos: si el
 * `add` los lleva y el `commit` no, el `pre-commit` plantado corre igual. Eso
 * fue un hallazgo de la 1.ª auditoría del plan.
 *
 * `hooksPath` apunta a una carpeta vacía nuestra en vez de a `NUL`: S9 midió
 * que las dos funcionan en Git 2.49 para Windows, y una carpeta real no depende
 * de cómo trate git a un nombre de dispositivo.
 */
function prefijoGit(worktree, hooksPath) {
  return [
    '-C', worktree,
    '-c', `core.hooksPath=${hooksPath}`,
    '-c', 'core.fsmonitor=false',
    '-c', 'core.pager=cat',
    '-c', 'commit.gpgsign=false'
  ];
}

module.exports = {
  RESERVADOS_WINDOWS,
  normalizarNombreWin32,
  nombreProhibido,
  rutaProhibida,
  prefijoGit
};
