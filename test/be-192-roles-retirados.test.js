/**
 * BE-192 — Los agentes persistidos se retiraron en 4.0.0 y con ellos el rol `cast`. Lo que el usuario ya tenga en
 * `motores.roles` y `fallback_agy_roles` no se borra ni rompe nada: se ignora al leer, sobrevive a las tres formas de
 * guardar (la API v2, Ajustes y `set_config`), y pedirlo de nuevo se rechaza diciendo que se retiró.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer, removeFixture } = require('./lib/mcp-client');
const { check, group, report } = require('./lib/assert');
const roles = require('../mcp-server/motores/roles.js');
const motores = require('../mcp-server/motores/index.js');
const forma = require('../mcp-server/lib/forma-fallback.js');
const configMotores = require('../mcp-server/motores/config-motores.js');
const ajustes = require('../mcp-server/lib/ajustes.js');

const RETIRADO = /se retiró en 4\.0\.0/;
const ROLES_CAST = { cast: { motor: 'claude', modelo: 'sonnet' }, 'cast:revisor': { motor: 'antigravity', modelo: 'gemini-3.1-pro', esfuerzo: 'high' } };
const RESPALDOS_CAST = { cast: 'claude@trabajo', 'cast:revisor': null };
const config = () => ({
  model: 'gemini-3.8-flash',
  motores: { cuentas: { trabajo: { configDir: '~/.claude-trabajo' } }, roles: { alma: { motor: 'deepseek', modelo: 'deepseek-flash' }, ...ROLES_CAST } },
  fallback_agy_roles: { texto: 'opencode-go', ...RESPALDOS_CAST }
});
const J = JSON.stringify;

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'be192-roles-'));
  const ruta = path.join(home, '.claude', 'antigravity.json');
  fs.mkdirSync(path.dirname(ruta), { recursive: true });
  const poner = () => fs.writeFileSync(ruta, J(config()));
  const leer = () => JSON.parse(fs.readFileSync(ruta, 'utf8'));
  const intacto = (d) => J({ cast: d.motores.roles.cast, 'cast:revisor': d.motores.roles['cast:revisor'] }) === J(ROLES_CAST)
    && J({ cast: d.fallback_agy_roles.cast, 'cast:revisor': d.fallback_agy_roles['cast:revisor'] }) === J(RESPALDOS_CAST);
  const previo = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home;
  process.env.USERPROFILE = home;

  try {
    await group('al leer, se ignora', () => {
      poner();
      const { loadConfig } = require('../mcp-server/lib/config.js');
      const c = loadConfig(path.join(home, 'proyecto'));
      check('los demás roles siguen', J(Object.keys(c.motores.roles)) === '["alma"]' && J(c.fallbackAgyRoles) === '{"texto":"opencode-go"}', J([c.motores.roles, c.fallbackAgyRoles]));
      check('sin un aviso por cada lectura', !c.avisos.some((a) => /cast/.test(a)), J(c.avisos));
      check('elegir(cast) es el motor por defecto, no la tabla vieja', motores.elegir(c, 'cast:revisor').motor.id === 'antigravity');
      check('una entrada de cast con otra forma tampoco rompe', roles.validarRoles({ alma: { motor: 'antigravity' }, cast: 'cualquier cosa' }).ok && forma.validarMapaRespaldos({ texto: 'deepseek', cast: 7 }, []).ok);
    });

    await group('guardar por un rol (la API v2) conserva lo retirado', () => {
      poner();
      const r = configMotores.guardarRol('alma:ana', { motor: 'opencode-go', modelo: 'glm-5.3' }, { homeDir: home });
      check('guarda', r.ok && leer().motores.roles['alma:ana'].modelo === 'glm-5.3', J(r));
      check('lo de cast queda igual', intacto(leer()), J(leer()));
      check('la respuesta no lo muestra', !Object.keys(r.roles).some((k) => /^cast/.test(k)));
      const b = configMotores.guardarRol('alma', null, { homeDir: home });
      check('quitar otro rol, también', b.ok && intacto(leer()) && !leer().motores.roles.alma);
      for (const rol of ['cast', 'cast:revisor', 'cast:nuevo']) {
        const antes = fs.readFileSync(ruta, 'utf8');
        const malo = configMotores.guardarRol(rol, { motor: 'claude', modelo: 'opus' }, { homeDir: home });
        check(`pedir ${rol}: se rechaza y no escribe`, !malo.ok && RETIRADO.test(malo.motivo) && fs.readFileSync(ruta, 'utf8') === antes, J(malo));
      }
      const conRespaldo = configMotores.aplicarRespaldoRol(leer(), 'texto', 'deepseek');
      check('un respaldo de otro rol conserva los de cast', conRespaldo.ok && intacto(conRespaldo.datos), J(conRespaldo));
      const maloR = configMotores.aplicarRespaldoRol(leer(), 'cast', 'claude@trabajo');
      check('un respaldo de cast se rechaza', !maloR.ok && RETIRADO.test(maloR.motivo), J(maloR));
    });

    await group('guardar Ajustes conserva lo retirado', () => {
      poner();
      const antes = ajustes.leerAjustes({ homeDir: home });
      check('leer Ajustes no avisa por lo de cast', !/cast/.test(J(antes.avisos || [])) && !/cast/.test(J(antes.motores.roles || {})), J(antes.avisos));
      const version = (antes.versiones || {}).general || (antes.general || {}).versionSeccion;
      const r = ajustes.guardarAjustes({ general: { versionSeccion: version, model: 'gemini-4-hydrogen' } }, { homeDir: home });
      check('guarda otra sección', r.ok && leer().model === 'gemini-4-hydrogen', J(r).slice(0, 300));
      check('lo de cast queda igual', intacto(leer()), J(leer()));
      const vm = (ajustes.leerAjustes({ homeDir: home }).versiones || {}).motores;
      const f = ajustes.guardarAjustes({ motores: { versionSeccion: vm, fallback_agy: 'deepseek' } }, { homeDir: home });
      check('y la de motores, también', f.ok && leer().fallback_agy === 'deepseek' && intacto(leer()), J(f).slice(0, 300));
      const v2 = (ajustes.leerAjustes({ homeDir: home }).versiones || {}).motores;
      const malo = ajustes.guardarAjustes({ motores: { versionSeccion: v2, roles: { cast: { motor: 'claude', modelo: 'opus' } } } }, { homeDir: home });
      check('pedir cast se rechaza, sin escribir', !malo.ok && RETIRADO.test(malo.error || malo.motivo || '') && intacto(leer()), J(malo).slice(0, 300));
    });

    await group('set_config conserva lo retirado', async () => {
      poner();
      const server = startServer({ cwd: home, env: { HOME: home, USERPROFILE: home } });
      const texto = (r) => (((r.result || {}).content || [])[0] || {}).text || '';
      try {
        await server.initialize();
        let r = await server.callTool('set_config', { scope: 'global', motores: { roles: { consolidar: { motor: 'deepseek', modelo: 'deepseek-flash' } } } });
        check('guardar roles: los de cast quedan', !r.result.isError && leer().motores.roles.consolidar && intacto(leer()), texto(r) + J(leer()));
        r = await server.callTool('set_config', { scope: 'global', fallback_agy_roles: { texto: 'deepseek' } });
        check('guardar el mapa de respaldos: los de cast quedan', !r.result.isError && leer().fallback_agy_roles.texto === 'deepseek' && intacto(leer()), texto(r) + J(leer()));
        const antes = fs.readFileSync(ruta, 'utf8');
        r = await server.callTool('set_config', { scope: 'global', motores: { roles: { 'cast:nuevo': { motor: 'claude', modelo: 'opus' } } } });
        check('pedir un rol cast: error, sin escribir', r.result.isError && RETIRADO.test(texto(r)) && fs.readFileSync(ruta, 'utf8') === antes, texto(r));
        r = await server.callTool('set_config', { scope: 'global', fallback_agy_roles: { 'cast:nuevo': 'deepseek' } });
        check('pedir un respaldo cast: error, sin escribir', r.result.isError && RETIRADO.test(texto(r)) && fs.readFileSync(ruta, 'utf8') === antes, texto(r));
      } finally {
        await server.stop();
      }
    });
  } finally {
    for (const [k, v] of Object.entries(previo)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    removeFixture(home);
  }
  process.exit(report() ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
