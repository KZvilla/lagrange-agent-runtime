/**
 * Lo que quedó de los agentes persistidos (FEAT-018, FEAT-024), retirados en 4.0.0 (BE-192), porque lo usa código que
 * sigue:
 *
 *   - `motores/antigravity/agentes.js`: `agy --agent <inexistente>` NO falla, corre con el agente por defecto y escritura
 *     completa. `verificarResuelve` dice que no cuando el agente no está y también cuando no se pudo consultar la lista.
 *   - `lib/cliente-memoria.js`: el cliente MCP de la memoria profunda de las almas. Un servicio caído no lanza.
 *   - `lib/almacen.js`: los JSON de estado. Uno ilegible se aparta, nunca se pisa.
 *
 * El binario de agy nunca se ejecuta: se parchea `execFile` antes de requerir el módulo, que lo captura al cargarse.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const cp = require('node:child_process');
const { check, group, report } = require('./lib/assert');

let salidaAgy = { err: null, stdout: '' };
cp.execFile = function (_bin, _args, _opts, cb) {
  setImmediate(() => cb(salidaAgy.err, salidaAgy.stdout, ''));
};

const registro = require('../mcp-server/motores/antigravity/agentes.js');
const memoria = require('../mcp-server/lib/cliente-memoria.js');
const almacen = require('../mcp-server/lib/almacen.js');

const borrar = d => { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); } catch {} };

async function main() {
  await group('el nombre de un agente es un segmento de ruta', () => {
    check('rechaza un nombre con separador, vacío o con barra', !registro.nombreValido('../evil') && !registro.nombreValido('') && !registro.nombreValido('a/b'));
    check('acepta un nombre normal', registro.nombreValido('code-reviewer'));
    check('ninguna tool de escritura está entre las de lectura', registro.TOOLS_ESCRITURA.every((t) => !registro.TOOLS_LECTURA.includes(t)));
  });

  await group('verificación contra `agy agents` (guardarrail del fail-open)', async () => {
    salidaAgy = { err: null, stdout: 'reviewer\nsecurity\n\n' };
    let res = await registro.agentesResueltos('agy');
    check('parsea la lista de nombres',
      res.ok && res.agentes.length === 2 && res.agentes[0] === 'reviewer');

    salidaAgy = { err: null, stdout: 'reviewer\n  * decorativo raro\nsecurity\n' };
    res = await registro.agentesResueltos('agy');
    check('descarta líneas que no son nombres de agente',
      res.agentes.length === 2 && !res.agentes.includes('* decorativo raro'));

    salidaAgy = { err: null, stdout: 'reviewer\n' };
    check('acepta un agente que resuelve',
      (await registro.verificarResuelve('reviewer', 'agy')).ok === true);

    const ausente = await registro.verificarResuelve('no-registrado', 'agy');
    check('rechaza un agente que agy no resuelve', ausente.ok === false);
    check('el motivo nombra los disponibles', ausente.motivo.includes('reviewer'));

    // Si no se puede consultar la lista, la única respuesta segura es que no:
    // lanzar igual entregaría el agente por defecto, con escritura completa.
    salidaAgy = { err: new Error('agy no está en el PATH'), stdout: '' };
    const sinAgy = await registro.verificarResuelve('reviewer', 'agy');
    check('falla cerrado cuando no se puede consultar agy', sinAgy.ok === false);
    check('el motivo explica por qué se aborta', /falla abierto/.test(sinAgy.motivo));

    salidaAgy = { err: null, stdout: '' };
  });

  await group('descubrimiento del servicio de memoria', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentes-mem-'));
    try {
      check('sin config no hay servicio', memoria.descubrirConfig(home) === null);
      const dir = path.join(home, '.gemini', 'config');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'mcp_config.json'), JSON.stringify({
        mcpServers: { 'mcp-memory': { url: 'http://127.0.0.1:8080/mcp', headers: { Authorization: 'Bearer x' } }, playwright: { command: 'npx' } }
      }), 'utf8');
      const config = memoria.descubrirConfig(home);
      check('encuentra la URL del servicio', config.url === 'http://127.0.0.1:8080/mcp');
      check('arrastra la cabecera de autorización', config.headers.Authorization === 'Bearer x');
      fs.writeFileSync(path.join(dir, 'mcp_config.json'), 'no json', 'utf8');
      check('un mcp_config corrupto no revienta', memoria.descubrirConfig(home) === null);
    } finally {
      borrar(home);
    }
  });

  await group('el cliente contra un servicio real, en JSON y en SSE, y contra uno caído', async () => {
    check('aplana el content textual', memoria.textoDeResultado({ content: [{ type: 'text', text: 'hola' }] }) === 'hola');
    check('ignora content no textual', memoria.textoDeResultado({ content: [{ type: 'image' }] }) === '');
    let sse = false;
    let ilegible = false;
    const pedidos = [];
    const servidor = http.createServer((req, res) => {
      let cuerpo = '';
      req.on('data', c => { cuerpo += c; });
      req.on('end', () => {
        const p = JSON.parse(cuerpo);
        pedidos.push({ metodo: p.method, sesion: req.headers['mcp-session-id'] || null, args: p.params.arguments });
        const result = p.method === 'initialize' ? { protocolVersion: '2024-11-05', capabilities: {} } : { content: [{ type: 'text', text: 'listo' }] };
        const json = JSON.stringify({ jsonrpc: '2.0', id: p.id, result });
        res.writeHead(200, { 'content-type': sse ? 'text/event-stream' : 'application/json', 'mcp-session-id': 'sess-1' });
        res.end(ilegible ? '<html>502</html>' : sse ? `event: message\ndata: ${json}\n\n` : json);
      });
    });
    await new Promise(r => servidor.listen(0, '127.0.0.1', r));
    const config = { url: `http://127.0.0.1:${servidor.address().port}/mcp`, headers: {} };
    try {
      for (const modo of [false, true]) {
        sse = modo;
        pedidos.length = 0;
        const cliente = new memoria.ClienteMemoria(config);
        const r = await cliente.llamar('memory_search', { query: 'té' });
        check(`${modo ? 'SSE' : 'JSON'}: responde`, memoria.textoDeResultado(r) === 'listo');
        check(`${modo ? 'SSE' : 'JSON'}: inicializa una vez y sigue la sesión`, pedidos.map((p) => p.metodo).join() === 'initialize,tools/call' && pedidos[1].sesion === 'sess-1' && pedidos[1].args.query === 'té', JSON.stringify(pedidos));
      }
      ilegible = true;
      check('un cuerpo ilegible da null, sin lanzar', await new memoria.ClienteMemoria(config).llamar('memory_search', {}) === null);
    } finally {
      await new Promise(r => servidor.close(r));
    }
    const muerto = new memoria.ClienteMemoria({ url: 'http://127.0.0.1:9/mcp', headers: {} }, { timeoutMs: 400 });
    check('un servicio caído no lanza: null y el motivo', await muerto.llamar('memory_search', {}) === null && typeof muerto.ultimoError === 'string' && muerto.ultimoError.length > 0);
  });

  await group('almacen: lectura y escritura de los JSON de estado', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'almacen-'));
    try {
      const ruta = path.join(dir, 'sub', 'datos.json');

      const ausente = almacen.leerJson(ruta);
      check('un archivo que no existe no es ilegible',
        ausente.datos === null && ausente.ilegible === false);

      almacen.guardarJson(ruta, { agents: { a: 1 } }, {});
      check('crea el directorio que falte', fs.existsSync(ruta));
      check('lo escrito se relee', almacen.leerJson(ruta).datos.agents.a === 1);

      fs.writeFileSync(ruta, '', 'utf8');
      const vacio = almacen.leerJson(ruta);
      check('un archivo vacío tampoco es ilegible (es el caso de primera vez)',
        vacio.datos === null && vacio.ilegible === false);

      fs.writeFileSync(ruta, '{roto', 'utf8');
      check('un archivo que no parsea sí es ilegible', almacen.leerJson(ruta).ilegible === true);

      // Sin la marca, guardar pisa el archivo roto y se pierde lo que hubiera.
      almacen.guardarJson(ruta, { agents: { b: 2 } }, { ilegible: true });
      const apartados = fs.readdirSync(path.dirname(ruta)).filter(f => f.includes('.corrupto-'));
      check('con la marca, el roto se aparta', apartados.length === 1);

      // El temporal no puede ser fijo: dos escrituras concurrentes se pisan.
      const sobrantes = fs.readdirSync(path.dirname(ruta)).filter(f => f.includes('.tmp'));
      check('no deja temporales colgados', sobrantes.length === 0, JSON.stringify(sobrantes));
    } finally {
      borrar(dir);
    }
  });

  report();
}

main().catch((err) => { console.error(err); process.exit(1); });
