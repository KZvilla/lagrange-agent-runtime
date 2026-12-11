/**
 * FEAT-201 F0 S2 — La credencial v2 (`api-v2.json`) y la rama `/api/v2` del
 * servidor: terminal, solo Bearer, sin navegador, sin tailnet ni orquestador, y
 * sin depender de BRIDGE_WEB.
 */
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { check, group, report } = require('./lib/assert');

const RAIZ = path.join(__dirname, '..');
const importar = (rel) => import(pathToFileURL(path.join(RAIZ, rel)).href);
const TOKEN_V2 = 'c'.repeat(64);

function pedir(puerto, ruta, { headers = {}, method = 'GET' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: puerto, path: ruta, method, headers }, (res) => {
      let texto = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { texto += d; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(texto); } catch {}
        resolve({ status: res.statusCode, texto, json });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function main() {
  const cred = await importar('telegram-bridge/web/v2/credencial.js');
  const { crearServidorV2 } = await importar('telegram-bridge/web/servidor.js');
  const esq = await importar('telegram-bridge/web/v2/esquema.js');
  const contrato = esq.cargarContrato();

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feat-201-s2-'));
  try {
    await group('S2 · credencial api-v2.json', () => {
      const archivo = path.join(dir, cred.ARCHIVO_API_V2);
      cred.escribirCredencial(archivo, { url: 'http://127.0.0.1:1', token: TOKEN_V2, arranque: 'uuid-de-prueba' });
      const r = cred.leerCredencial(archivo, { arranqueEsperado: 'uuid-de-prueba' });
      check('escribe y lee la credencial de este proceso', r.ok && r.credencial.token === TOKEN_V2, JSON.stringify(r));
      if (process.platform !== 'win32') check('modo 0o600 en POSIX', (fs.statSync(archivo).mode & 0o777) === 0o600);
      check('otro arranque → rechazada', cred.leerCredencial(archivo, { arranqueEsperado: 'otro' }).motivo === 'otro-arranque');
      check('PID muerto → rechazada', cred.leerCredencial(archivo, { vivo: () => false }).motivo === 'pid-muerto');
      check('PID reciclado (el proceso empezó después de creado) → rechazada',
        cred.leerCredencial(archivo, { inicio: () => Date.now() + 60_000 }).motivo === 'pid-reciclado');
      check('inicio desconocido → rechazada (falla cerrado)', cred.leerCredencial(archivo, { inicio: () => null }).motivo === 'inicio-desconocido');
      const futuro = path.join(dir, 'futuro.json');
      cred.escribirCredencial(futuro, { url: 'u', token: TOKEN_V2, arranque: 'x', creado: new Date(Date.now() + 3_600_000).toISOString() });
      check('creado en el futuro → rechazada', cred.leerCredencial(futuro).motivo === 'creado-futuro');
      fs.writeFileSync(path.join(dir, 'mal.json'), '{"token":"corto"}');
      check('mal formada → rechazada', cred.leerCredencial(path.join(dir, 'mal.json')).motivo === 'mal-formado');
      check('sin archivo → rechazada', cred.leerCredencial(path.join(dir, 'no.json')).motivo === 'sin-archivo');
      let lanzo = false;
      try { cred.escribirCredencial(path.join(dir, 'x.json'), { url: 'u', token: TOKEN_V2, arranque: '2026-11-17T10:00:00Z' }); } catch { lanzo = true; }
      check('un arranque con «:» (una hora) se rechaza al escribir', lanzo);
      cred.borrarCredencial(archivo, process.pid + 1);
      check('borrar con otro PID no borra', fs.existsSync(archivo));
      cred.borrarCredencial(archivo);
      check('borrar con el PID propio borra', !fs.existsSync(archivo));
    });

    await group('BE-192 · estadoDeApi: dónde está la API, sin el token', () => {
      const dirs = [path.join(dir, 'datos'), path.join(dir, 'bridge')];
      for (const d of dirs) fs.mkdirSync(d, { recursive: true });
      check('sin archivo → null', cred.estadoDeApi({ dirs }) === null);
      cred.escribirCredencial(path.join(dirs[1], cred.ARCHIVO_API_V2), { url: 'http://127.0.0.1:2', token: TOKEN_V2, arranque: 'a' });
      const deRespaldo = cred.estadoDeApi({ dirs });
      check('cae al directorio del bridge', deRespaldo && deRespaldo.url === 'http://127.0.0.1:2' && deRespaldo.vivo === true && deRespaldo.pid === process.pid);
      cred.escribirCredencial(path.join(dirs[0], cred.ARCHIVO_API_V2), { url: 'http://127.0.0.1:1', token: TOKEN_V2, arranque: 'a' });
      const e = cred.estadoDeApi({ dirs, vivo: () => false });
      check('el de datos manda, y dice si el PID murió', e.url === 'http://127.0.0.1:1' && e.vivo === false);
      check('nunca lleva el token', !JSON.stringify(e).includes(TOKEN_V2) && !('token' in e));
    });

    const capacidades = () => ({
      ok: true, version: '9.9.9', contrato: '2.0', arranque: 'uuid-de-prueba',
      capacidades: { voz: false, fotos: false, claudeRemoto: false, secretos: false, salud: { eventLoop: false }, motores: [] },
      limites: { borrador: 8192, texto: 16384, fotoBytes: 10485760 }
    });
    const bearer = { authorization: `Bearer ${TOKEN_V2}` };

    const servidor = crearServidorV2({ v2: { token: TOKEN_V2, capacidades } });
    await new Promise((resolve) => servidor.listen(0, '127.0.0.1', resolve));
    const p = servidor.address().port;
    try {
      await group('S2 · rama /api/v2', async () => {
        const ok = await pedir(p, '/api/v2/', { headers: bearer });
        check('GET /api/v2/ con Bearer → 200', ok.status === 200, ok.texto);
        check('la respuesta valida contra el agregado capacidades', esq.validar(contrato, 'capacidades', ok.json).length === 0, esq.validar(contrato, 'capacidades', ok.json || {}).join('; '));
        check('GET /api/v2 sin barra final → 200', (await pedir(p, '/api/v2', { headers: bearer })).status === 200);
        check('sin Bearer → 401', (await pedir(p, '/api/v2/')).status === 401);
        check('Bearer viejo → 401', (await pedir(p, '/api/v2/', { headers: { authorization: `Bearer ${'d'.repeat(64)}` } })).status === 401);
        check('con cookie → 403', (await pedir(p, '/api/v2/', { headers: { ...bearer, cookie: 'x=1' } })).status === 403);
        check('con Origin → 403', (await pedir(p, '/api/v2/', { headers: { ...bearer, origin: `http://127.0.0.1:${p}` } })).status === 403);
        check('con Sec-Fetch-Site → 403', (await pedir(p, '/api/v2/', { headers: { ...bearer, 'sec-fetch-site': 'same-origin' } })).status === 403);
        check('subruta v2 inexistente → 404', (await pedir(p, '/api/v2/sujetos-que-no-existen', { headers: bearer })).status === 404);
        check('un path con «..» codificado no sirve nada', (await pedir(p, '/api/v2/%2e%2e/api/logs', { headers: bearer })).status === 404);
        check('método equivocado → 405', (await pedir(p, '/api/v2/', { headers: bearer, method: 'POST' })).status === 405);
        check('OPTIONS → 405, sin CORS', (await pedir(p, '/api/v2/', { headers: bearer, method: 'OPTIONS' })).status === 405);
        check('Host ajeno → 403 (loopback antes que v2)', (await pedir(p, '/api/v2/', { headers: { ...bearer, host: 'evil.example' } })).status === 403);
        for (const ruta of ['/', '/app.js', `/login?t=${TOKEN_V2}`, '/api/sujetos', '/api/eventos', '/api/nodos', '/api/orquestaciones']) {
          check(`BE-192: ${ruta.split('?')[0]} (consola retirada) → 404`, (await pedir(p, ruta, { headers: bearer })).status === 404);
        }
      });
    } finally {
      await new Promise((resolve) => servidor.close(resolve));
    }

    await group('BE-192 · la API arranca siempre, con BRIDGE_WEB y sin ella', async () => {
      process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(dir, 'vivo');
      process.env.TELEGRAM_BRIDGE_STATE_FILE = path.join(dir, 'vivo', 'state.json');
      fs.mkdirSync(process.env.TELEGRAM_BRIDGE_DATA_DIR, { recursive: true });
      const bot = await importar('telegram-bridge/bot.js');
      for (const [nombre, extra] of [['sin BRIDGE_WEB', {}], ['con BRIDGE_WEB=1', { BRIDGE_WEB: '1', BRIDGE_WEB_HOST: '0.0.0.0', BRIDGE_WEB_TAILSCALE: 'pc.x.ts.net' }]]) {
        const archivoV2 = path.join(dir, 'vivo', 'api-v2.json');
        const r = await bot.arrancarApiV2({ env: { BRIDGE_WEB_PORT: '0', ...extra }, logFile: path.join(dir, 'no-hay.log'), archivoV2 });
        check(`${nombre}: escucha en loopback`, Boolean(r) && /^http:\/\/127\.0\.0\.1:\d+$/.test(r.url), r && r.url);
        const c = cred.leerCredencial(archivoV2);
        check(`${nombre}: api-v2.json abre /api/v2/`, c.ok && (await pedir(Number(new URL(r.url).port), '/api/v2/', { headers: { authorization: `Bearer ${c.credencial.token}` } })).status === 200, c.motivo);
        await new Promise((resolve) => r.servidor.close(resolve));
        check(`${nombre}: al cerrar, borra su credencial`, !fs.existsSync(archivoV2));
      }
      check('un BRIDGE_WEB_PORT inválido no arranca ni tira', await bot.arrancarApiV2({ env: { BRIDGE_WEB_PORT: 'x' }, archivoV2: path.join(dir, 'n.json') }) === null);
      const viejos = path.join(dir, 'viejos');
      fs.mkdirSync(viejos);
      for (const f of ['web-token.json', 'orquestador-token.json', 'state.json']) fs.writeFileSync(path.join(viejos, f), '{}');
      bot.borrarCredencialesRetiradas({ dirs: [viejos] });
      check('las credenciales de la consola se borran al arrancar, y nada más', fs.readdirSync(viejos).join() === 'state.json', fs.readdirSync(viejos).join());
      const fuente = fs.readFileSync(path.join(RAIZ, 'telegram-bridge', 'bot.js'), 'utf8').replace(/\r\n/g, '\n');
      check('main() las borra y arranca la API sin condición', /\n  borrarCredencialesRetiradas\(\);\n  arrancarApiV2\(\)\.then\(/.test(fuente));
      check('capacidadesV2 usa el arranque opaco (INSTANCIA_PROCESO)', /export function capacidadesV2[\s\S]{0,200}arranque: INSTANCIA_PROCESO/.test(fuente));
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  process.exit(report() ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
