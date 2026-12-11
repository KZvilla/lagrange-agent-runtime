/**
 * FEAT-090 §3.2 — Las operaciones de almas, como datos y no como texto: cada
 * superficie arma el suyo con lo que devuelven. Los sobres de exportar e
 * importar van como objeto; el archivo lo escribe o lo lee quien llama.
 */

const fs = require('node:fs');
const rutas = require('./rutas.js');
const archivos = require('./archivos.js');
const recuerdos = require('./recuerdos.js');
const archivo = require('./archivo.js');
const diario = require('./diario.js');
const semilla = require('./semilla.js');
const contexto = require('./contexto.js');
const escaneo = require('./escaneo.js');
const portable = require('./portable.js');

function nombreEnAlma(ruta) {
  const m = /^#\s+(.+)$/m.exec(archivos.leerTexto(ruta));
  return m ? m[1].trim() : null;
}

/** La voz pedida contra las almas que ya existen: "Diego" encuentra `diego-alvarez`. */
function claveExistente(voz) {
  const directa = rutas.claveDeVoz(voz);
  if (!directa) return null;
  const hallada = semilla.perfilPorNombre(rutas.listarClaves().map((name) => ({ name })), voz);
  return hallada ? hallada.name : directa;
}

function existe(clave) {
  try { return fs.existsSync(rutas.rutasDe(clave).alma); } catch { return false; }
}

function listar() {
  return rutas.listarClaves();
}

function modeloResumen(modelo, tope) {
  return { entradas: recuerdos.entradas(modelo), usado: recuerdos.usado(modelo), tope };
}

/** Lo que muestra `alma action:"listar"`. */
function resumenListado() {
  const claves = rutas.listarClaves();
  const almas = claves.map((c) => {
    const r = rutas.rutasDe(c);
    const m = recuerdos.leer(r.memoria, 'm');
    const ultima = diario.ultimas(c, 1)[0];
    return {
      clave: c,
      nombre: nombreEnAlma(r.alma),
      entradas: recuerdos.entradas(m).length,
      usado: recuerdos.usado(m),
      ultima: ultima ? ultima.ts : null,
      tieneAlma: fs.existsSync(r.alma)
    };
  });
  const usuario = recuerdos.leer(rutas.rutaUsuario(), 'u');
  return {
    almas,
    usuario: { entradas: recuerdos.entradas(usuario).length, usado: recuerdos.usado(usuario) },
    topes: { memoria: recuerdos.TOPE_MEMORIA, usuario: recuerdos.TOPE_USUARIO },
    dir: rutas.dirAlmas()
  };
}

/** `{ texto, recortado }` de `alma.md`, o `null` si no existe o está vacía. */
function identidad(clave) {
  if (!existe(clave)) return null;
  return contexto.identidad(clave) || null;
}

/** El contexto de una charla (identidad + memoria), o `null`. */
function contextoDe(clave) {
  if (!existe(clave)) return null;
  return contexto.componerContexto(clave, { conMemoria: true }) || null;
}

/** Lo que muestra `alma action:"ver"`, o `null` si no hay alma ni memoria. */
function ver(clave) {
  const r = rutas.rutasDe(clave);
  if (!fs.existsSync(r.alma) && !fs.existsSync(r.memoria)) return null;
  const alma = archivos.leerTexto(r.alma);
  return {
    clave,
    alma,
    maxAlma: semilla.MAX_ALMA,
    // SEC-015 — solo se informa: el usuario vino a auditar su propio archivo.
    hallazgosAlma: escaneo.hallazgosDeDocumento(alma),
    memoria: modeloResumen(recuerdos.leer(r.memoria, 'm'), recuerdos.TOPE_MEMORIA),
    usuario: modeloResumen(recuerdos.leer(rutas.rutaUsuario(), 'u'), recuerdos.TOPE_USUARIO),
    // FEAT-171 — Lo archivado, de solo lectura (se edita el archivo a mano).
    archivo: archivo.leer(clave),
    archivoUsuario: archivo.leer(clave, { compartido: true }),
    ultimas: diario.ultimas(clave, 10),
    archivos: {
      alma: r.alma, memoria: r.memoria, usuario: rutas.rutaUsuario(), diario: r.diario,
      archivo: archivo.rutaDe(clave, false), archivoUsuario: archivo.rutaDe(clave, true)
    }
  };
}

function anotarDiario(clave, entrada) {
  if (!existe(clave)) throw Object.assign(new Error(`No hay alma para ${clave}.`), { codigo: 404 });
  const limpia = entrada && typeof entrada === 'object' ? { ...entrada } : {};
  diario.anotar(clave, limpia);
  return { ok: true };
}

async function olvidar(clave, id, { superficie = 'alma' } = {}) {
  const profunda = require('./profunda.js');
  const r = await profunda.olvidarPorPedido(clave, id, { superficie });
  return { ...r, compartido: profunda.esCompartido(id), aviso: r && r.ok ? profunda.avisoDeOlvido(r) : '' };
}

/** El perfil lo resuelve quien pide (su Voicebox); acá solo se escribe. */
function sembrar(perfil, { forzar = false } = {}) {
  if (!perfil || typeof perfil.name !== 'string') throw Object.assign(new Error('Falta el perfil de voz.'), { codigo: 400 });
  const clave = rutas.claveDeVoz(perfil.name);
  if (!clave) throw Object.assign(new Error('Ese nombre no da una clave de alma.'), { codigo: 400 });
  const r = semilla.sembrar(clave, perfil, { forzar: Boolean(forzar) });
  if (r.creado) diario.anotar(clave, { superficie: 'alma', tipo: 'semilla', resumen: r.existia ? 're-sembrada' : 'sembrada' });
  return { clave, ...r };
}

/** Un sobre (FEAT-051): el archivo lo escribe quien lo pidió. */
function exportar(tipo, clave, opciones = {}) {
  if (tipo === 'usuario') return portable.exportarUsuario();
  if (!clave) throw Object.assign(new Error('Falta la clave del alma.'), { codigo: 400 });
  if (tipo === 'identidad') return portable.exportarIdentidad(clave);
  return portable.exportarAlma(clave, { incluirDiario: Boolean(opciones.incluirDiario), incluirHilo: Boolean(opciones.incluirHilo) });
}

/** La previsualización de un import: la misma que arma `alma importar` sin `confirmar`. */
function previsualizarImportacion(sobre, clave) {
  if (sobre.tipo === 'usuario-memoria') {
    const ruta = rutas.rutaUsuario();
    const entradas = sobre.contenido.usuario && sobre.contenido.usuario.entradas;
    if (!Array.isArray(entradas)) throw Object.assign(new Error('El sobre dice ser de `usuario.md` pero no trae `contenido.usuario.entradas`.'), { codigo: 400 });
    return {
      tipo: 'usuario',
      sim: portable.simularEntradas(entradas, ruta, 'u', recuerdos.TOPE_USUARIO),
      simArchivo: portable.importarArchivo(sobre.contenido.archivo_usuario, null, { compartido: true, simular: true }),
      token: portable.tokenEntradas(sobre, ruta, 'u')
    };
  }
  const previewAlma = portable.previsualizarAlma(sobre, clave);
  const entradasMemoria = sobre.contenido.memoria ? sobre.contenido.memoria.entradas : null;
  const simMemoria = entradasMemoria ? portable.simularEntradas(entradasMemoria, rutas.rutasDe(clave).memoria, 'm', recuerdos.TOPE_MEMORIA) : null;
  const simArchivo = portable.importarArchivo(sobre.contenido.archivo, clave, { simular: true });
  return { tipo: 'alma', previewAlma, simMemoria, simArchivo };
}

/**
 * Aplica un import ya previsualizado. `diarioDe` es el alma a la que se le
 * anota (para `usuario.md`, una existente que elige quien pide).
 */
function importar(sobre, clave, { confirmacion = null, diarioDe = null } = {}) {
  if (sobre.tipo === 'usuario-memoria') {
    const ruta = rutas.rutaUsuario();
    const entradas = sobre.contenido.usuario && sobre.contenido.usuario.entradas;
    if (!Array.isArray(entradas)) throw Object.assign(new Error('El sobre dice ser de `usuario.md` pero no trae `contenido.usuario.entradas`.'), { codigo: 400 });
    if (confirmacion !== portable.tokenEntradas(sobre, ruta, 'u')) return { resultado: 'conflicto', motivo: 'Confirmación inválida' };
    const resultado = portable.importarEntradas(entradas, ruta, 'u', recuerdos.TOPE_USUARIO);
    const resArchivo = portable.importarArchivo(sobre.contenido.archivo_usuario, diarioDe, { compartido: true });
    if (diarioDe) diario.anotar(diarioDe, { superficie: 'alma', tipo: 'importar', resumen: `usuario.md: ${resultado.aplicadas.length} agregadas, ${resultado.rechazadas.length} rechazadas${resArchivo ? `; archivo: ${resArchivo.escritas.length} sumadas` : ''}` });
    return { resultado: 'aplicado', usuario: resultado, archivo: resArchivo };
  }
  const resultado = portable.importarAlma(sobre, clave, { confirmacion });
  if (resultado.resultado === 'conflicto') return resultado;
  const entradasMemoria = sobre.contenido.memoria ? sobre.contenido.memoria.entradas : null;
  const resMemoria = entradasMemoria ? portable.importarEntradas(entradasMemoria, rutas.rutasDe(clave).memoria, 'm', recuerdos.TOPE_MEMORIA) : null;
  const resArchivo = portable.importarArchivo(sobre.contenido.archivo, clave);
  diario.anotar(clave, {
    superficie: 'alma',
    tipo: 'importar',
    resumen: `identidad: ${resultado.resultado}${resMemoria ? `; memoria: ${resMemoria.aplicadas.length} agregadas, ${resMemoria.rechazadas.length} rechazadas` : ''}${resArchivo ? `; archivo: ${resArchivo.escritas.length} sumadas` : ''}`
  });
  return { ...resultado, memoria: resMemoria, archivo: resArchivo };
}

module.exports = {
  claveExistente,
  existe,
  listar,
  resumenListado,
  identidad,
  contexto: contextoDe,
  ver,
  anotarDiario,
  olvidar,
  sembrar,
  exportar,
  previsualizarImportacion,
  importar
};
