'use strict';

/**
 * FEAT-203 S0 — Qué motor, qué modelo y qué esfuerzo admite cada rol, para que la terminal ofrezca solo lo que el
 * núcleo acepta al guardar.
 *
 * No es una regla paralela: cada candidato pasa por `validarRoles` estricto, el mismo validador que escribe
 * (`config-motores.aplicarRol`). Así entran juntos el perfil y las capacidades del rol (`faltaParaRol`), los modelos
 * bloqueados (`modeloBloqueado`), el modelo obligatorio y los esfuerzos que admite cada modelo. Si el núcleo cambia
 * una regla, esta lista cambia sola.
 *
 * agy no entra nunca: sin regla, el rol ya corre en agy, y volver a agy es quitar la regla.
 */

const { CAPACIDADES } = require('./capacidades.js');
const { MODELOS, MODELOS_GO, nivelesPara, fichaGo, entrenaGo, traducidoGo } = require('./niveles.js');
const { validarRoles, ajustesGoDe } = require('./roles.js');
const estimados = require('./go-estimados.js');

const pasa = (rol, entrada, cuentas) => validarRoles({ [rol]: entrada }, { estricto: true, cuentas }).ok;

/**
 * FEAT-247 (D6, R1 F3, R2 F13) — ¿Se ofrece este modelo de Go en un selector? Con «Todos los modelos de Go» apagado, solo
 * la tabla; con «Modelos que entrenan» apagado, ninguno que entrene. Filtra los selectores, nunca `validarRoles`: apagar
 * una casilla no invalida un rol guardado (lo corta `disponible` en la corrida).
 */
function ofreceGo(id, config) {
  const go = ajustesGoDe(config);
  if (!go.catalogoCompleto && !Object.prototype.hasOwnProperty.call(MODELOS_GO, id)) return false;
  if (!go.entrenan && entrenaGo(id)) return false;
  // FEAT-248 (D5) — Con «Modelos de otras APIs» apagada, ninguno que Go traduzca.
  if (!go.traducidos && traducidoGo(id)) return false;
  return true;
}

/** FEAT-247 (D9) — El nombre y el grupo (D8) de un modelo de Go, para agrupar el selector. */
function datosGo(id) {
  const f = fichaGo(id);
  const e = estimados.estimadoDe(id, f ? { tope: f.tope, precio: f.precio } : null);
  return { nombre: e.nombre || (f && f.nombre) || null, grupo: e.grupo, pedidos5h: e.pedidos5h };
}

/**
 * `[{ motor, modelos: [{ id, esfuerzos: [<nivel>…] }…] }…]`. Un modelo entra si pasa sin esfuerzo; `esfuerzos` son
 * los niveles que también pasan (vacío: el modelo no admite esfuerzo, o no está medido). Un motor sin ningún modelo
 * válido no aparece. FEAT-247 — `config`: las casillas de Go; los de Go suman `nombre`, `grupo` y `pedidos5h`.
 */
function admitenDe(rol, { cuentas = null, config = null } = {}) {
  const salida = [];
  for (const motor of Object.keys(CAPACIDADES)) {
    if (motor === 'antigravity') continue;
    const modelos = [];
    for (const id of MODELOS[motor] || []) {
      if (typeof id !== 'string' || (motor === 'opencode-go' && !ofreceGo(id, config)) || !pasa(rol, { motor, modelo: id, esfuerzo: null }, cuentas)) continue;
      const n = nivelesPara(motor, id);
      const esfuerzos = n && n.admite ? n.niveles.filter((nivel) => pasa(rol, { motor, modelo: id, esfuerzo: nivel }, cuentas)) : [];
      modelos.push(motor === 'opencode-go' ? { id, esfuerzos, ...datosGo(id) } : { id, esfuerzos });
    }
    if (modelos.length) salida.push({ motor, modelos });
  }
  return salida;
}

module.exports = { admitenDe, ofreceGo };
