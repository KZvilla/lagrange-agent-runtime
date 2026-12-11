/**
 * SEC-022 — Los niveles de la consola (lectura, operar, ejecutar): los usa la sesión que orquesta y la interfaz para
 * frenar antes. Los permisos por nodo se retiraron con la red (BE-192).
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { check, group, report } = require('./lib/assert');

const BRIDGE = path.join(__dirname, '..', 'telegram-bridge');
const imp = (f) => import(pathToFileURL(path.join(BRIDGE, f)).href);

async function main() {
  const srv = await imp('web/servidor.js');

  await group('Tabla de niveles (§3.1, §8.1.1)', () => {
    const mut = srv.metodosDeMutacion();
    const tabla = new Set(Object.keys(srv.NIVEL_DE_MUTACION));
    check('toda ruta mutacion tiene nivel', [...mut].every((m) => tabla.has(m)), [...mut].filter((m) => !tabla.has(m)).join(', '));
    check('la tabla no tiene métodos que no sean de mutaciones', [...tabla].every((m) => mut.has(m)), [...tabla].filter((m) => !mut.has(m)).join(', '));
    // FEAT-138 sumó moverTarjeta (operar).
    // FEAT-138 sumó moverTarjeta; FEAT-149, crearReceta y versionReceta (operar); F3, revisarReceta (lectura) y comprobarReceta (operar);
    // F4b, responderLote (ejecutar). FEAT-156, borrarReceta, duplicarReceta y renombrarReceta (operar).
    // FEAT-154, construirImagen y sondearCuenta (ejecutar).
    // FEAT-151, archivarBorrador (operar).
    // FEAT-162, frenarOrquestacion, cerrarOrquestacion y rechazarOrquestacion (operar) y aprobarOrquestacion (ejecutar).
    // FEAT-162 F3, notaOrquestacion (operar).
    // FEAT-128, crearMeta, editarMeta, borrarMeta y asignarMetaTarea (operar).
    // BE-185 (3.0.0) — Salen las 14 de lotes, recetas y harness: lanzarLote, descartarLote, integrarLote, responderLote,
    // las 7 de recetas, archivarBorrador, construirImagen y sondearCuenta.
    check('son 39', mut.size === 39, String(mut.size));
    check('ya no hay métodos de lotes, recetas ni harness', ['lanzarLote', 'descartarLote', 'integrarLote', 'responderLote', 'crearReceta', 'archivarBorrador', 'construirImagen', 'sondearCuenta']
      .every((m) => !tabla.has(m) && !mut.has(m)));
    check('notaOrquestacion → operar (FEAT-162 F3)', srv.nivelDe('notaOrquestacion', ['o_x', {}]) === 'operar');
    check('ningún método de una ruta GET tiene nivel de mutación', [...srv.metodosPermitidos()].every((m) => !tabla.has(m)));
    check('crearTarjeta sin lanzar → operar', srv.nivelDe('crearTarjeta', [{ titulo: 'x' }]) === 'operar');
    check('crearTarjeta con lanzar: true → ejecutar', srv.nivelDe('crearTarjeta', [{ titulo: 'x', lanzar: true }]) === 'ejecutar');
    check('partirTarjeta → ejecutar', srv.nivelDe('partirTarjeta', ['t_x', {}]) === 'ejecutar');
    check('tareas → lectura; un método desconocido → null', srv.nivelDe('tareas', []) === 'lectura' && srv.nivelDe('borrarTodo', []) === null);
    // La interfaz frena antes lo que pide ejecutar: su lista de rutas tiene que cubrir los métodos de ese nivel.
    // FEAT-136 — La tabla vive en ui/nucleo.js (`export const RUTAS_EJECUTAR = [...]`).
    const appJs = fs.readFileSync(path.join(BRIDGE, 'web', 'public', 'ui', 'nucleo.js'), 'utf8');
    const trozo = appJs.slice(appJs.indexOf('const RUTAS_EJECUTAR = ['), appJs.indexOf('];', appJs.indexOf('const RUTAS_EJECUTAR = [')) + 2);
    const rutasEjecutar = new Function(`${trozo.replace('const RUTAS_EJECUTAR =', 'return')}`)();
    const muestras = { mensaje: '/api/almas/a/mensaje', castear: '/api/cast', reintentarTarea: '/api/tareas/t/reintentar', escucharTarea: '/api/tareas/t/escuchar', prepararVoz: '/api/voz/preparar',
      lanzarTarjeta: '/api/tarjetas/t/lanzar', partirTarjeta: '/api/tarjetas/t/partir', guardarMotor: '/api/motores/rol', crearProgramacion: '/api/programaciones',
      aprobarOrquestacion: '/api/orquestaciones/o/aprobaciones/a/aprobar' };
    const ejecutar = Object.entries(srv.NIVEL_DE_MUTACION).filter(([, n]) => n === 'ejecutar').map(([m]) => m);
    check('la interfaz conoce la ruta de cada método de ejecutar', ejecutar.every((m) => muestras[m] && rutasEjecutar.some((r) => r.test(muestras[m]))), ejecutar.filter((m) => !muestras[m] || !rutasEjecutar.some((r) => r.test(muestras[m]))).join(', '));
    check('y no marca como ejecutar una ruta de operar', !rutasEjecutar.some((r) => r.test('/api/tareas/t/cancelar') || r.test('/api/tarjetas/t/editar') || r.test('/api/programaciones/p/pausar')));
  });

  process.exit(report() ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
