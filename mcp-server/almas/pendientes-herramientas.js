'use strict';

/**
 * FEAT-244 — Lo que hacen las cinco herramientas de pendientes y avisos dentro del turno (el bucle de FEAT-242 las
 * llama por `ejecutarHerramienta` de `charla.js`). Devuelven la forma del bucle: `{ herramienta, texto, externo? }`, y
 * nunca lanzan. `herramienta.consulta` es lo que se ve en el pie.
 */

const pendientes = require('./pendientes.js');
const cuandoLib = require('./cuando.js');
const contaminados = require('./contaminados.js');
const { sanearParaInyeccion } = require('./escaneo.js');

/** R2 F7 — `bucle` corta un resultado en 4000 caracteres sin marca: la lista se arma con este presupuesto. */
const PRESUPUESTO = 3500;
const MAX_EN_PIE = 60;
const DESDE_UN_AVISO = 'no se agenda un aviso desde un aviso';
const ESPERA_OK = '[Quedó esperando el OK del usuario: este hilo trajo contenido de afuera. Decíselo.]';
const DE_AFUERA = '[Algunos tienen contenido de afuera.]';
const REPETIDOS_APAGADOS = 'los avisos que se repiten están apagados';
/** FEAT-251 D4 — Con `almas_avisos_tarea: false`. */
const TAREA_APAGADA = 'los avisos con tarea están apagados: agendalo sin tarea, solo para recordarle';
/** FEAT-251 D1 (R2 F6) — La tarea en la lista del alma, acotada. */
const MAX_TAREA_EN_LISTA = 200;
const acotar = (t, max) => (t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t);

const corto = (t) => (t.length > MAX_EN_PIE ? `${t.slice(0, MAX_EN_PIE - 1).trimEnd()}…` : t);
const no = (tipo, motivo, consulta = null) => ({
  herramienta: { tipo, ...(consulta ? { consulta } : {}), n: 0, rechazo: motivo }, texto: `[No lo hice: ${motivo}.]`
});

/**
 * R2 F2 — El nivel de lo que se anota o se agenda: en un turno y un hilo limpios, `interna` y sin fuente; si el turno trajo
 * algo de afuera o el hilo ya está contaminado, la fuente junta los motivos del hilo y los del turno, y el nivel sale de
 * `contaminados.nivelDe` (la única regla). Ilegible: `externa` (falla cerrado).
 */
function procedencia(clave, { hilo, externo }, env) {
  let previo = null;
  let enElHilo = false;
  try {
    enElHilo = Boolean(hilo && contaminados.contaminado(clave, hilo, env));
    previo = enElHilo ? contaminados.origenDe(clave, hilo, env) : null;
  } catch {
    return { nivel: 'externa', fuente: [] };
  }
  const delTurno = contaminados.contaminaElTurno(externo) ? (externo.motivos || []) : [];
  if (!enElHilo && !delTurno.length) return { nivel: 'interna', fuente: [] };
  const fuente = [...new Set([...(previo && Array.isArray(previo.fuente) ? previo.fuente : []), ...delTurno])];
  return { nivel: contaminados.nivelDe(fuente), fuente };
}

/** `ver_pendientes`: los avisos que vienen y los pendientes abiertos más nuevos, hasta el presupuesto. */
function lista(clave, env, ahora, { conTarea = true } = {}) {
  let datos;
  try { datos = pendientes.listar(clave, env); } catch (err) {
    return no('ver-pendientes', `no pude leer tus pendientes (${err.message})`);
  }
  const avisos = datos.avisos.filter((a) => a.estado === 'activo' || a.estado === 'espera-ok')
    .sort((a, b) => Date.parse(a.cuando) - Date.parse(b.cuando));
  const abiertos = datos.pendientes.filter((p) => !p.cerrado).reverse();
  // FEAT-249 (E5) — Los encargos abiertos también: uno ilegible no tapa los pendientes.
  let encargosAbiertos = [];
  try {
    const e = require('./encargos.js').listar(clave, env);
    if (e.ok) encargosAbiertos = e.lista.filter((x) => ['espera-ok', 'en-cola', 'corriendo'].includes(x.estado));
  } catch {}
  if (!avisos.length && !abiertos.length && !encargosAbiertos.length) {
    return { herramienta: { tipo: 'ver-pendientes', n: 0 }, texto: '[No tenés pendientes abiertos ni avisos agendados.]' };
  }
  const lineas = [];
  let usado = 0;
  let externos = 0;
  let mostrados = 0;
  const total = avisos.length + abiertos.length + encargosAbiertos.length;
  const entra = (l) => usado + l.length + 1 <= PRESUPUESTO;
  const sumar = (l, x) => { lineas.push(l); usado += l.length + 1; mostrados += 1; if (x.nivel !== 'interna') externos += 1; };
  if (avisos.length) lineas.push('Avisos que agendaste:');
  for (const a of avisos) {
    const regla = a.repite ? ` · 🔁 ${cuandoLib.describir(a.repite, { conHora: false })}` : '';
    const delUsuario = a.por === 'usuario' ? ' (lo pidió el usuario)' : '';
    // FEAT-251 D1 (R1 N6) — Uno con tarea vigente: «🔧» y la tarea acotada.
    const tarea = pendientes.tareaVigente(a, { conTarea }) ? ` · 🔧 tarea: ${acotar(sanearParaInyeccion(a.tarea), MAX_TAREA_EN_LISTA)}` : '';
    const l = `${a.id} · ${cuandoLib.corto(new Date(a.cuando))}${regla} · ${sanearParaInyeccion(a.texto)}${tarea}${delUsuario}${a.estado === 'espera-ok' ? ' (espera el OK del usuario)' : ''}${a.nivel !== 'interna' ? ' (contenido de afuera)' : ''}`;
    if (!entra(l)) break;
    sumar(l, a);
  }
  if (abiertos.length && mostrados === avisos.length) lineas.push('Pendientes abiertos:');
  for (const p of mostrados === avisos.length ? abiertos : []) {
    const l = `${p.id} · ${sanearParaInyeccion(p.texto)}${p.nivel !== 'interna' ? ' (contenido de afuera)' : ''}`;
    if (!entra(l)) break;
    sumar(l, p);
  }
  const ESTADO_ENCARGO = { 'espera-ok': 'espera el OK del usuario', 'en-cola': 'en cola', corriendo: 'corriendo' };
  if (encargosAbiertos.length && mostrados === avisos.length + abiertos.length) lineas.push('Encargos abiertos:');
  for (const x of mostrados === avisos.length + abiertos.length ? encargosAbiertos : []) {
    const l = `${x.id} · ${ESTADO_ENCARGO[x.estado]} · «${x.carpeta}» · ${sanearParaInyeccion(x.tarea)}${x.nivel !== 'interna' ? ' (contenido de afuera)' : ''}`;
    if (!entra(l)) break;
    sumar(l, x);
  }
  if (mostrados < total) lineas.push(`…y ${total - mostrados} más: están en el panel.`);
  const texto = `${externos ? `${DE_AFUERA}\n` : ''}[${lineas.join('\n')}]`;
  return { herramienta: { tipo: 'ver-pendientes', n: mostrados }, texto, ...(externos ? { externo: { motivos: ['pendiente'], tokens: [] } } : {}) };
}

/**
 * Corre una. `ctx`: `{ clave, env, hilo, externo, origen, ahora, repetidos, tarea }` (`externo`, lo que el turno trajo de
 * afuera hasta ahora; `repetidos`, si los avisos que se repiten están prendidos; `tarea`, FEAT-251, si los avisos con
 * tarea lo están). `null` si el nombre no es de las cinco.
 */
function ejecutar(nombre, args, { clave, env = process.env, hilo = null, externo = null, origen = 'usuario', ahora = Date.now(), repetidos = true, tarea = true } = {}) {
  try {
    if (nombre === 'ver_pendientes') return lista(clave, env, ahora, { conTarea: tarea });
    if (nombre === 'anotar_pendiente') {
      const p = procedencia(clave, { hilo, externo }, env);
      const r = pendientes.anotar(clave, { texto: args.texto, por: 'alma', hilo, ...p }, env, ahora);
      if (!r.ok) return no('pendiente', r.motivo);
      return {
        herramienta: { tipo: 'pendiente', consulta: `${r.item.id}: ${corto(r.item.texto)}`, n: 1 },
        texto: `[Anotado como ${r.item.id}.${p.nivel !== 'interna' ? ' Queda marcado: este hilo trajo contenido de afuera.' : ''}]`
      };
    }
    if (nombre === 'cerrar_pendiente') {
      const id = `p${args.numero}`;
      const r = pendientes.cerrar(clave, id, { por: 'alma', nota: args.nota || null }, env, ahora);
      if (!r.ok) return no('cerrar-pendiente', r.motivo, id);
      return { herramienta: { tipo: 'cerrar-pendiente', consulta: `${id}: ${corto(r.item.texto)}`, n: 1 }, texto: `[Cerrado ${id}.]` };
    }
    if (nombre === 'programar_aviso') {
      // D6 — Un aviso no se encadena solo: la herramienta sigue en la lista (la caché), y acá se rechaza.
      if (origen === 'aviso') return no('aviso', DESDE_UN_AVISO);
      // FEAT-245 D3 — Con los que se repiten apagados, un `repite` que llegue igual se rechaza: no se agenda de una vez.
      if (args.repite && !repetidos) return no('aviso', REPETIDOS_APAGADOS);
      // FEAT-251 D4 — Lo mismo con una tarea que llegue con la casilla apagada.
      if (args.tarea && !tarea) return no('aviso', TAREA_APAGADA);
      const c = cuandoLib.interpretar(args.cuando, new Date(ahora));
      if (!c.ok) return no('aviso', c.motivo);
      let repite = null;
      if (args.repite) {
        const rr = cuandoLib.repeticion(args.repite, c.fecha);
        if (!rr.ok) return no('aviso', rr.motivo);
        repite = rr.repite;
      }
      const p = procedencia(clave, { hilo, externo }, env);
      const r = pendientes.agendar(clave, { cuando: c.fecha, texto: args.texto, hilo, repite, ...(args.tarea ? { tarea: args.tarea } : {}), ...p }, env, ahora);
      if (!r.ok) return no('aviso', r.motivo);
      const espera = r.item.estado === 'espera-ok';
      const primera = new Date(r.item.cuando);
      const despues = repite ? `, y después ${cuandoLib.describir(repite, { conHora: false })} a las ${repite.hora}` : '';
      const enPie = `${repite ? ` · 🔁 ${cuandoLib.describir(repite, { conHora: false })}` : ''}${r.item.tarea ? ' · 🔧' : ''}`;
      return {
        herramienta: { tipo: 'aviso', consulta: `${r.item.id} para ${cuandoLib.corto(primera)}${enPie}${espera ? ' (espera tu OK: /pendientes)' : ''}`, n: 1 },
        texto: `[Agendado ${r.item.id}: ${cuandoLib.enPalabras(primera, new Date(ahora))}${despues}${r.item.tarea ? ', con su tarea: a esa hora la hacés y después le contás' : ''}. Confirmáselo al usuario.]${espera ? `\n${ESPERA_OK}` : ''}`
      };
    }
    if (nombre === 'cancelar_aviso') {
      const id = `a${args.numero}`;
      const r = pendientes.cancelarAviso(clave, id, { por: 'alma' }, env, ahora);
      if (!r.ok) return no('cancelar-aviso', r.motivo, id);
      return { herramienta: { tipo: 'cancelar-aviso', consulta: `${id}: ${corto(r.item.texto)}`, n: 1 }, texto: `[Cancelado ${id}.]` };
    }
  } catch (err) {
    return no(nombre === 'ver_pendientes' ? 'ver-pendientes' : 'pendiente', `falló (${err.message})`);
  }
  return null;
}

/** R2 F4 — Los textos de pendientes y avisos, para lo que la web no se puede llevar (`loQueSabeDelUsuario`). */
function textos(clave, env = process.env) {
  const d = pendientes.listar(clave, env);
  // FEAT-251 (R1 N6) — La tarea también: la web no se la lleva.
  return [...d.pendientes.map((p) => p.texto), ...d.avisos.flatMap((a) => (a.tarea ? [a.texto, a.tarea] : [a.texto]))];
}

const NOMBRES = Object.freeze(['anotar_pendiente', 'ver_pendientes', 'cerrar_pendiente', 'programar_aviso', 'cancelar_aviso']);

module.exports = { ejecutar, textos, procedencia, NOMBRES, PRESUPUESTO, DESDE_UN_AVISO, ESPERA_OK, REPETIDOS_APAGADOS, TAREA_APAGADA, MAX_TAREA_EN_LISTA };
