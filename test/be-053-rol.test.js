/**
 * BE-053 — El rol del daemon, el lock y los instaladores. BE-192 — La red de nodos se retiró en 4.0.0: el único rol es
 * `solo`; un `.env` de servidor arranca con un aviso y uno de nodo no arranca, y dice por qué.
 *
 * Todo lo que importa `bot.js`, `paths.js` o `notify.js` corre en un proceso
 * hijo con `TELEGRAM_BRIDGE_DATA_DIR` temporal: los tres cargan el `.env` al
 * importarse, y sin eso leerían el `.env` real de la máquina.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const { pathToFileURL } = require('url');
const { check, group, report } = require('./lib/assert');
const { resolverBash } = require('../mcp-server/lib/bash');

const REPO_ROOT = path.join(__dirname, '..');
const BRIDGE = path.join(REPO_ROOT, 'telegram-bridge');
const url = (f) => JSON.stringify(pathToFileURL(path.join(BRIDGE, f)).href);

/** Corre `codigo` (módulo ES) en un hijo aislado y devuelve lo que imprima tras `RESULTADO `. */
function enHijo(codigo, { dataDir, env = {} } = {}) {
  const limpio = { ...process.env };
  for (const k of ['TELEGRAM_BOT_TOKEN', 'ALLOWED_USER_IDS', 'BRIDGE_ROL', 'BRIDGE_WEB', 'TELEGRAM_BOTS', 'TELEGRAM_BRIDGE_ENV_FILE']) delete limpio[k];
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', codigo], {
    encoding: 'utf8',
    timeout: 30000,
    env: { ...limpio, TELEGRAM_BRIDGE_DATA_DIR: dataDir, TELEGRAM_BRIDGE_STATE_FILE: path.join(dataDir, 'state.json'), ...env }
  });
  const linea = (r.stdout || '').split(/\r?\n/).find((l) => l.startsWith('RESULTADO '));
  if (!linea) return { error: `${r.stdout || ''}${r.stderr || ''}`.slice(-800) };
  return JSON.parse(linea.slice('RESULTADO '.length));
}

async function main() {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'be-053-'));
  const nuevoDir = (n) => { const d = path.join(raiz, n); fs.mkdirSync(d, { recursive: true }); return d; };
  try {
    await group('leerRol', () => {
      const r = enHijo(`
        const { leerRol } = await import(${url('paths.js')});
        console.log('RESULTADO ' + JSON.stringify({
          vacio: leerRol({}), espacios: leerRol({ BRIDGE_ROL: ' NODO ' }), solo: leerRol({ BRIDGE_ROL: 'solo' }),
          servidor: leerRol({ BRIDGE_ROL: ' Servidor ' }), foo: leerRol({ BRIDGE_ROL: 'foo' })
        }));
      `, { dataDir: nuevoDir('rol') });
      check('se ejecuta', !r.error, r.error);
      if (r.error) return;
      check('vacío y solo → solo, sin aviso', [r.vacio, r.solo].every((x) => x.rol === 'solo' && x.error === null && x.aviso === null), JSON.stringify(r));
      check('" Servidor " → solo, con aviso', r.servidor.rol === 'solo' && r.servidor.error === null && /se retiró en 4\.0\.0/.test(r.servidor.aviso || ''), JSON.stringify(r.servidor));
      check('" NODO " → error: se retiró, y qué poner', r.espacios.rol === null && /se retiró en 4\.0\.0/.test(r.espacios.error || '') && /TELEGRAM_BOT_TOKEN/.test(r.espacios.error || ''), r.espacios.error);
      check('foo → error', r.foo.rol === null && /no es un rol válido/.test(r.foo.error || ''), r.foo.error);
    });

    await group('planDeArranque', () => {
      const r = enHijo(`
        const { planDeArranque } = await import(${url('bot.js')});
        const T = '1234567890:AAFakeTokenForTestingOnly_DoNotUse';
        console.log('RESULTADO ' + JSON.stringify({
          soloSinToken: planDeArranque({}),
          soloConToken: planDeArranque({ TELEGRAM_BOT_TOKEN: T, ALLOWED_USER_IDS: '1', BRIDGE_WEB_PORT: '4600' }),
          soloSinUsuarios: planDeArranque({ TELEGRAM_BOT_TOKEN: T }),
          nodo: planDeArranque({ BRIDGE_ROL: 'nodo', TELEGRAM_BOT_TOKEN: T }),
          // BE-192 — El .env de un servidor de antes de 4.0.0, con todas sus variables.
          viejo: planDeArranque({
            BRIDGE_ROL: 'servidor', BRIDGE_WEB: '1', BRIDGE_PERF: '1', BRIDGE_NODO_PERMITE: 'ejecutar', BRIDGE_NOMBRE_NODO: 'A]b', BRIDGE_WEB_TAILSCALE: 'pc.tail1.ts.net',
            BRIDGE_WEB_TAILSCALE_USUARIO: 'yo@example.com', BRIDGE_WEB_HOST: '127.0.0.1', LAGRANGE_ALMAS_TABLERO: '0', LAGRANGE_ORQUESTADOR: 'x', BRIDGE_WEB_PORT: '4600',
            TELEGRAM_BOT_TOKEN: T, ALLOWED_USER_IDS: '1', TELEGRAM_BOTS: 'wsl', TELEGRAM_BOT_WSL_TOKEN: '2222222222:BB', TELEGRAM_BOT_WSL_VINCULO: 'nodo:casa-wsl'
          }),
          vacias: planDeArranque({ TELEGRAM_BOT_TOKEN: T, ALLOWED_USER_IDS: '1', BRIDGE_WEB: '', BRIDGE_PERF: ' ' })
        }));
      `, { dataDir: nuevoDir('plan') });
      check('se ejecuta', !r.error, r.error);
      if (r.error) return;
      check('solo sin token → fatal, como hoy', /TELEGRAM_BOT_TOKEN/.test(r.soloSinToken.fatal || ''), r.soloSinToken.fatal);
      const s = r.soloConToken;
      check('solo con token → polling, sin avisos (BRIDGE_WEB_PORT sigue valiendo)', s.polling && !s.fatal && s.token && s.avisos.length === 0, JSON.stringify(s));
      check('solo sin ALLOWED_USER_IDS → aviso', r.soloSinUsuarios.avisos.some((a) => /ALLOWED_USER_IDS/.test(a)));
      const av = r.viejo.avisos;
      check('el .env de un servidor: arranca, con polling', !r.viejo.fatal && r.viejo.polling, JSON.stringify(r.viejo));
      check('BE-192: un aviso por cada cosa retirada, con sus variables', av.length === 6 && /^BRIDGE_ROL=servidor se ignora/.test(av[0])
        && av[1].startsWith('BRIDGE_NODO_PERMITE, BRIDGE_NOMBRE_NODO: se ignoran, eran de la red de nodos')
        && av[2].startsWith('BRIDGE_WEB: se ignora, era de la consola web')
        && av[3].startsWith('BRIDGE_WEB_HOST, BRIDGE_WEB_TAILSCALE, BRIDGE_WEB_TAILSCALE_USUARIO: se ignoran')
        && av[4].startsWith('BRIDGE_PERF: se ignora')
        && av[5].startsWith('LAGRANGE_ALMAS_TABLERO, LAGRANGE_ORQUESTADOR: se ignoran'), JSON.stringify(av));
      check('ningún aviso repite un valor del .env', !/yo@example|tail1/.test(JSON.stringify(av)));
      check('una variable vacía no avisa', r.vacias.avisos.length === 0, JSON.stringify(r.vacias.avisos));
      check('BRIDGE_ROL=nodo → fatal, sin polling ni token', /se retiró en 4\.0\.0/.test(r.nodo.fatal || '') && !r.nodo.polling && r.nodo.token === null, JSON.stringify(r.nodo));
    });

    await group('Lock', () => {
      const dir = nuevoDir('lock');
      const r = enHijo(`
        import fs from 'node:fs';
        import path from 'node:path';
        const { datosDeLock, mensajeLockOcupado } = await import(${url('bot.js')});
        const { estadoDaemon } = await import(${url('paths.js')});
        const dir = process.env.TELEGRAM_BRIDGE_DATA_DIR;
        const escrito = datosDeLock();
        fs.writeFileSync(path.join(dir, 'bridge.lock'), JSON.stringify(escrito));
        const conRol = estadoDaemon({ dataDir: dir });
        // El lock de un daemon anterior a 4.0.0, todavía vivo.
        fs.writeFileSync(path.join(dir, 'bridge.lock'), JSON.stringify({ ...escrito, rol: 'servidor' }));
        const deServidor = estadoDaemon({ dataDir: dir });
        const { rol, ...sinRol } = escrito;
        fs.writeFileSync(path.join(dir, 'bridge.lock'), JSON.stringify(sinRol));
        const viejo = estadoDaemon({ dataDir: dir });
        fs.writeFileSync(path.join(dir, 'bridge.lock'), String(process.pid));
        const legado = estadoDaemon({ dataDir: dir });
        fs.unlinkSync(path.join(dir, 'bridge.lock'));
        const sinLock = estadoDaemon({ dataDir: dir });
        const tardio = datosDeLock({ ahora: Date.parse('2026-11-28T19:00:11.000Z'), uptime: 208.7 });
        const ahoraMismo = Date.parse(datosDeLock().startedAt) - (Date.now() - process.uptime() * 1000);
        const lock = { pid: 42, startedAt: 'ayer' };
        console.log('RESULTADO ' + JSON.stringify({
          tardio: tardio.startedAt, ahoraMismo,
          escrito, conRol: conRol.rol, deServidor: deServidor.vivo, viejo: viejo.rol, legado: legado.rol, sinLock: sinLock.rol,
          ocupado: mensajeLockOcupado({ lock: { ...lock, rol: 'servidor' }, file: 'f' })
        }));
      `, { dataDir: dir });
      check('se ejecuta', !r.error, r.error);
      if (r.error) return;
      check('startedAt es la hora en que nació el proceso, no la del lock (3,5 min esperando a KeePassXC)', r.tardio === '2026-11-28T18:56:42.300Z', r.tardio);
      check('startedAt del proceso real: a menos de 1 s de su inicio', Math.abs(r.ahoraMismo) < 1000, String(r.ahoraMismo));
      check('el JSON del lock lleva rol', r.escrito.rol === 'solo' && Number.isInteger(r.escrito.pid));
      check('estadoDaemon devuelve el rol del lock', r.conRol === 'solo', r.conRol);
      check('el lock de un daemon servidor anterior cuenta como vivo', r.deServidor === true);
      check('un lock JSON sin rol se lee solo', r.viejo === 'solo', r.viejo);
      check('un lock legado (solo el PID) se lee solo', r.legado === 'solo', r.legado);
      check('sin lock, rol null', r.sinLock === null);
      check('lock ocupado: el PID y el 409', r.ocupado.some((l) => /PID: 42/.test(l)) && r.ocupado.some((l) => /409/.test(l)), r.ocupado.join(' | '));
    });

    await group('BE-164: identidad de arranque (boot_id en WSL2, exe en locks viejos)', () => {
      const dir = nuevoDir('boot');
      const r = enHijo(`
        import fs from 'node:fs';
        import path from 'node:path';
        const { identidadDeArranque, mismoArranque } = await import(${url('boot.js')});
        const { estadoDaemon } = await import(${url('paths.js')});
        const dir = process.env.TELEGRAM_BRIDGE_DATA_DIR;
        const UUID = '0b1c2d3e-aaaa-bbbb-cccc-123456789abc';
        const linux = identidadDeArranque({ plataforma: 'linux', leerBootId: () => UUID + '\\n' });
        const sinBootId = identidadDeArranque({ plataforma: 'linux', ahora: 600000, uptime: 0, leerBootId: () => { throw new Error('x'); } });
        const win = identidadDeArranque({ plataforma: 'win32', ahora: 600000, uptime: 0 });
        const vivo = () => {};
        const muerto = () => { const e = new Error('no'); e.code = 'ESRCH'; throw e; };
        const estado = (lock, o) => {
          fs.writeFileSync(path.join(dir, 'bridge.lock'), JSON.stringify({ pid: 4242, startedAt: 'x', rol: 'solo', ...lock }));
          return estadoDaemon({ dataDir: dir, killFn: vivo, identidad: linux, exeDe: () => '/usr/bin/node', ...o }).motivo;
        };
        console.log('RESULTADO ' + JSON.stringify({
          linux, sinBootId, win,
          aceptaConSalto: mismoArranque({ bootUuid: UUID }, linux),
          mismoUuid: estado({ bootUuid: UUID, bootId: '1' }),
          otroUuid: estado({ bootUuid: 'otro-uuid' }),
          viejoExeIgual: estado({ bootId: '1', exe: '/usr/bin/node' }, { exeDe: () => '/usr/bin/node' }),
          viejoExeDistinto: estado({ bootId: '1', exe: '/usr/bin/node' }, { exeDe: () => '/usr/bin/python3' }),
          viejoBootIdMas1: estado({ bootId: '9' }, { identidad: { bootUuid: null, bootId: '10' } }),
          viejoBootIdMas2: estado({ bootId: '8' }, { identidad: { bootUuid: null, bootId: '10' } }),
          pidMuerto: estado({ bootUuid: UUID }, { killFn: muerto }),
          legado: estado({}, { identidad: { bootUuid: null, bootId: '10' } })
        }));
      `, { dataDir: dir });
      check('se ejecuta', !r.error, r.error);
      if (r.error) return;
      check('Linux: bootUuid sin salto de línea y bootId null', r.linux.bootUuid === '0b1c2d3e-aaaa-bbbb-cccc-123456789abc' && r.linux.bootId === null, JSON.stringify(r.linux));
      check('Linux sin boot_id: cae al minuto del uptime', r.sinBootId.bootUuid === null && r.sinBootId.bootId === '10', JSON.stringify(r.sinBootId));
      check('Windows: bootId por uptime', r.win.bootUuid === null && r.win.bootId === '10', JSON.stringify(r.win));
      check('mismoArranque acepta el boot_id leído con \\n', r.aceptaConSalto === true);
      check('lock con bootUuid del mismo arranque → vivo (aunque bootId esté corrido)', r.mismoUuid === 'vivo', r.mismoUuid);
      check('lock con bootUuid de otro arranque → otro-arranque', r.otroUuid === 'otro-arranque', r.otroUuid);
      check('lock viejo sin bootUuid, PID vivo y exe igual → vivo', r.viejoExeIgual === 'vivo', r.viejoExeIgual);
      check('lock viejo sin bootUuid, PID vivo y exe distinto → otro-arranque', r.viejoExeDistinto === 'otro-arranque', r.viejoExeDistinto);
      check('lock viejo sin bootUuid ni exe, bootId ±1 → vivo', r.viejoBootIdMas1 === 'vivo', r.viejoBootIdMas1);
      check('lock viejo sin bootUuid ni exe, bootId ±2 → otro-arranque', r.viejoBootIdMas2 === 'otro-arranque', r.viejoBootIdMas2);
      check('PID muerto → pid-muerto', r.pidMuerto === 'pid-muerto', r.pidMuerto);
      check('lock sin datos de arranque → vivo, como antes', r.legado === 'vivo', r.legado);
    });

    await group('Programaciones sin destino: se posponen sin contar fallo', () => {
      const r = enHijo(`
        const botMod = await import(${url('bot.js')});
        const prog = await import(${url('programaciones.js')});
        const f = (h) => new Date(2026, 8, 26, h, 0);
        const p = prog.crear({ titulo: 'guardia', pedido: 'p', sujeto: { tipo: 'alma', clave: 'alya', voz: 'Alya' }, horario: 'cada 1h', origen: 'web', ahora: () => f(1) }).programacion;
        const res = await botMod.dispararProgramacion(p, { ahora: () => f(3) });
        const despues = prog.obtener(p.id);
        console.log('RESULTADO ' + JSON.stringify({ res, despues }));
      `, { dataDir: nuevoDir('prog') });
      check('se ejecuta', !r.error, r.error);
      if (r.error) return;
      check('sin canal web ni ALLOWED_USER_IDS → "sin destino"', r.res.ok === false && r.res.motivo === 'sin destino', JSON.stringify(r.res));
      check('no cuenta fallo', (r.despues.fallosSeguidos || 0) === 0);
      check('queda el motivo "no hay a quién avisarle"', JSON.stringify(r.despues).includes('no hay a quién avisarle'));
      check('no cuenta disparo', (r.despues.disparos || 0) === 0);
    });

    await group('Consulta de los instaladores (paths.js --informe-env)', () => {
      const datos = nuevoDir('informe');
      const envNodo = path.join(datos, '.env');
      fs.writeFileSync(envNodo, 'BRIDGE_ROL=servidor\n');
      const limpio = { ...process.env };
      for (const k of ['TELEGRAM_BOT_TOKEN', 'ALLOWED_USER_IDS', 'BRIDGE_ROL', 'TELEGRAM_BRIDGE_ENV_FILE']) delete limpio[k];
      // Un directorio del bridge sin .env propio: gana el del directorio de datos.
      const falso = nuevoDir('bridge-falso/telegram-bridge');
      const correr = (extraEnv = {}) => execFileSync(process.execPath, [path.join(BRIDGE, 'paths.js'), '--informe-env', falso], {
        encoding: 'utf8', env: { ...limpio, TELEGRAM_BRIDGE_DATA_DIR: datos, ...extraEnv }
      });
      const salida = correr();
      check('encuentra el .env que solo está en el directorio de datos', salida.includes(`USA\t${envNodo}`), salida);
      check('un .env de servidor es rol solo, sin ERROR', /^ROL\tsolo$/m.test(salida) && !/^ERROR/m.test(salida), salida);
      check('informa que no hay token (sin revelar nada)', /^TOKEN\t0$/m.test(salida));
      fs.writeFileSync(path.join(falso, '.env'), 'TELEGRAM_BOT_TOKEN=1:x\nALLOWED_USER_IDS=1\n');
      const dos = correr();
      check('con dos .env gana el del bridge, en el orden de paths.js', dos.includes(`USA\t${path.join(falso, '.env')}`) && dos.includes(`IGNORA\t${envNodo}`), dos);
      check('y el rol es el del ganador', /^ROL\tsolo$/m.test(dos) && /^TOKEN\t1$/m.test(dos));
      check('no imprime valores', !dos.includes('1:x'));
      fs.unlinkSync(path.join(falso, '.env'));
      const malo = correr({ BRIDGE_ROL: 'foo' });
      check('un rol inválido sale como ERROR', /^ERROR\tBRIDGE_ROL=foo no es un rol válido/m.test(malo), malo);
      const nodo = correr({ BRIDGE_ROL: 'nodo' });
      check('el de un nodo, también (retirado en 4.0.0)', /^ERROR\tBRIDGE_ROL=nodo se retiró en 4\.0\.0/m.test(nodo), nodo);
      fs.unlinkSync(envNodo);
      const nada = correr();
      check('sin .env: NINGUNO y la ruta duradera', /^NINGUNO\t-$/m.test(nada) && nada.includes(`DURADERO\t${envNodo}`), nada);
    });

    await group('Instaladores: estático', () => {
      const ps1 = fs.readFileSync(path.join(BRIDGE, 'daemon.ps1'), 'utf8');
      const sh = fs.readFileSync(path.join(BRIDGE, 'daemon.sh'), 'utf8');
      check('daemon.ps1 usa la consulta de paths.js', /paths\.js'\)\s+'--informe-env'/.test(ps1));
      check('daemon.ps1 ya no arma su propia lista de .env', !/\$envRoot/.test(ps1) && !/\$envLocal/.test(ps1));
      check('daemon.ps1 sigue guardado en UTF-8 con BOM', fs.readFileSync(path.join(BRIDGE, 'daemon.ps1'))[0] === 0xEF);
      check('daemon.sh usa la consulta de paths.js', /paths\.js" --informe-env/.test(sh));
      check('ninguno ofrece instalar un nodo (BE-192)', !/BRIDGE_ROL=nodo/.test(ps1) && !/BRIDGE_ROL=nodo/.test(sh));
      check('daemon.sh tiene el mensaje de WSL', /systemd=true/.test(sh) && /wsl --shutdown/.test(sh));
    });

    await group('daemon.sh: mensaje de WSL sin systemd', () => {
      const BASH = resolverBash();
      if (!BASH) { check('omitido, sin bash de Git', true); return; }
      const dir = nuevoDir('wsl');
      const procWsl = path.join(dir, 'version-wsl');
      const procLinux = path.join(dir, 'version-linux');
      fs.writeFileSync(procWsl, 'Linux version 6.6.87.2-microsoft-standard-WSL2\n');
      fs.writeFileSync(procLinux, 'Linux version 6.8.0-generic\n');
      const script = path.join(dir, 'probar.sh');
      const sh = path.join(BRIDGE, 'daemon.sh').replace(/\\/g, '/');
      fs.writeFileSync(script, [
        '#!/usr/bin/env bash',
        "C_INFO=''; C_OK=''; C_WARN=''; C_ERR=''; C_DIM=''; C_OFF=''",
        `eval "$(sed -n '/^info()/,/^fail()/p' "${sh}")"`,
        `eval "$(sed -n '/^es_wsl()/,/^}/p' "${sh}")"`,
        `eval "$(sed -n '/^require_systemd()/,/^}/p' "${sh}")"`,
        // Sin systemctl: se lo tapa con una función que falla.
        'systemctl() { return 1; }',
        'require_systemd'
      ].join('\n'));
      const correr = (proc) => spawnSync(BASH, [script], { encoding: 'utf8', env: { ...process.env, PROC_VERSION: proc.replace(/\\/g, '/') } });
      const wsl = correr(procWsl);
      check('en WSL sugiere systemd=true en /etc/wsl.conf', /systemd=true/.test(wsl.stderr) && /wsl --shutdown/.test(wsl.stderr), wsl.stderr);
      const linux = correr(procLinux);
      check('fuera de WSL sigue sugiriendo linger', /enable-linger/.test(linux.stderr) && !/wsl\.conf/.test(linux.stderr), linux.stderr);
    });

    await group('daemon.ps1: Test-Prerequisites', () => {
      const ps = ['powershell', 'pwsh'].find((exe) => spawnSync(exe, ['-NoProfile', '-Command', 'exit 0']).status === 0);
      if (!ps) { check('omitido, sin PowerShell', true); return; }
      const datos = nuevoDir('ps-datos');
      const probar = (contenido) => {
        if (contenido === null) { try { fs.unlinkSync(path.join(datos, '.env')); } catch {} }
        else fs.writeFileSync(path.join(datos, '.env'), contenido);
        // Se cargan las funciones REALES del script (sin ejecutar su switch final).
        const cmd = [
          "$ErrorActionPreference = 'Stop'",
          `$BridgeDir = '${BRIDGE.replace(/'/g, "''")}'`,
          "$BotScript = Join-Path $BridgeDir 'bot.js'",
          `$ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $BridgeDir 'daemon.ps1'), [ref]$null, [ref]$null)`,
          "$fns = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true) | Where-Object { $_.Name -in @('Info','Ok','Warn','Fail','Get-NodePath','Test-Prerequisites') }",
          'foreach ($f in $fns) { . ([scriptblock]::Create($f.Extent.Text)) }',
          '$null = Test-Prerequisites',
          "Write-Host 'PASO'"
        ].join('; ');
        const limpio = { ...process.env };
        for (const k of ['TELEGRAM_BOT_TOKEN', 'ALLOWED_USER_IDS', 'BRIDGE_ROL', 'TELEGRAM_BRIDGE_ENV_FILE']) delete limpio[k];
        return spawnSync(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], {
          encoding: 'utf8', timeout: 60000, env: { ...limpio, TELEGRAM_BRIDGE_DATA_DIR: datos }
        });
      };
      // El bridge del repo no tiene .env propio en CI; si lo tuviera, ganaría él.
      if (fs.existsSync(path.join(BRIDGE, '.env')) || fs.existsSync(path.join(REPO_ROOT, '.env'))) {
        check('omitido: hay un .env junto al código que taparía al del directorio de datos', true);
        return;
      }
      const completo = probar('BRIDGE_ROL=servidor\nTELEGRAM_BOT_TOKEN=1:x\nALLOWED_USER_IDS=1\n');
      const salidaCompleta = `${completo.stdout}${completo.stderr}`;
      check('encuentra el .env del directorio de datos y pasa, también con el de un servidor', completo.status === 0 && /PASO/.test(salidaCompleta) && /Configuraci.*\.env/.test(salidaCompleta), salidaCompleta.slice(-600));
      const nodo = probar('BRIDGE_ROL=nodo\n');
      const salidaNodo = `${nodo.stdout}${nodo.stderr}`;
      check('el de un nodo corta, y dice que se retiró', nodo.status !== 0 && /4\.0\.0/.test(salidaNodo), salidaNodo.slice(-600));
      const solo = probar('ALLOWED_USER_IDS=1\n');
      check('sin token, corta', solo.status !== 0 && /Falta TELEGRAM_BOT_TOKEN/.test(`${solo.stdout}${solo.stderr}`), `${solo.stdout}${solo.stderr}`.slice(-400));
      const nada = probar(null);
      const salidaNada = `${nada.stdout}${nada.stderr}`;
      check('sin .env falla y nombra la ruta duradera', nada.status !== 0 && salidaNada.replace(/\s+/g, '').includes(path.join(datos, '.env').replace(/\s+/g, '')), salidaNada.slice(-400));
    });

    // BE-097 — Con un .env cargado al que le falta algo, el error nombra ese archivo.
    await group('BE-097: notify.js con un .env cargado sin ALLOWED_USER_IDS ni token', () => {
      const dir = nuevoDir('notify-097');
      fs.writeFileSync(path.join(dir, '.env'), 'BRIDGE_ROL=solo\n');
      const r = enHijo(`
        const n = await import(${url('notify.js')});
        let sinUsuarios = null;
        try { await n.sendTelegramNotification({ message: 'hola' }); } catch (e) { sinUsuarios = e.message; }
        let sinToken = null;
        try { await n.sendTelegramNotification({ message: 'hola', targetChatId: '1' }); } catch (e) { sinToken = e.message; }
        console.log('RESULTADO ' + JSON.stringify({ sinUsuarios, sinToken }));
      `, { dataDir: dir });
      check('se ejecuta', !r.error, r.error);
      if (r.error) return;
      const env = path.join(dir, '.env');
      for (const [caso, texto] of [['sin ALLOWED_USER_IDS', r.sinUsuarios], ['sin token', r.sinToken]]) {
        check(`${caso}: nombra el .env cargado`, (texto || '').includes(env) && /Se usó el \.env de/.test(texto || ''), texto);
        check(`${caso}: no dice "No se encontró ningún .env"`, !/No se encontró ningún \.env/.test(texto || ''));
        check(`${caso}: no sugiere moverlo (ya es el duradero)`, !/conviene moverlo/.test(texto || ''));
      }
    });
  } finally {
    fs.rmSync(raiz, { recursive: true, force: true });
  }
  process.exit(report() ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
