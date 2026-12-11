/**
 * BE-064 — `escucharTexto` marca `sinVoz` cuando acá no se pudo resolver una voz, y no cuando la voz falló al generar.
 * (Que otra máquina prestara la suya se retiró con la red de nodos, BE-192.)
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { check, group, report } = require('./lib/assert');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'be-064-'));
process.env.TELEGRAM_BRIDGE_ENV_FILE = path.join(raiz, '.env');
process.env.TELEGRAM_BRIDGE_DATA_DIR = path.join(raiz, 'datos');
process.env.TELEGRAM_BRIDGE_STATE_FILE = path.join(raiz, 'state.json');
process.env.LAGRANGE_ALMAS_DIR = path.join(raiz, 'almas');
fs.mkdirSync(process.env.TELEGRAM_BRIDGE_DATA_DIR, { recursive: true });

const BRIDGE = path.join(__dirname, '..', 'telegram-bridge');
const imp = (f) => import(pathToFileURL(path.join(BRIDGE, f)).href);

async function main() {
  const bot = await imp('bot.js');
  const warnOriginal = console.warn;
  console.warn = () => {};

  await group('BE-064 — marca sinVoz solo cuando no tiene voz', async () => {
    const wav = path.join(raiz, 'a.wav');
    let pedido = null;
    const con = (r) => bot.usarEjecutoresDePrueba({ sintetizar: async (o) => { pedido = o; return typeof r === 'function' ? r() : r; } });
    con({ ok: false, motivo: 'setup_required' });
    const a = await bot.escucharTexto({ texto: 'hola' });
    check('setup_required → sinVoz', a.ok === false && a.sinVoz === true && a.codigo === 503, JSON.stringify(a));
    con({ ok: false, motivo: 'provider_unavailable' });
    check('provider_unavailable → sinVoz', (await bot.escucharTexto({ texto: 'hola' })).sinVoz === true);
    con({ ok: false, motivo: 'profile_missing' });
    const pm = await bot.escucharTexto({ texto: 'hola', voz: 'Alya' });
    check('profile_missing (un alma sin su voz) → sinVoz, con el motivo', pm.sinVoz === true && pm.motivo === 'profile_missing');
    for (const m of ['model_not_downloaded', 'compatibility_unknown', 'sample_missing', 'invalid_setup']) {
      con({ ok: false, motivo: m });
      check(`${m} → sinVoz`, (await bot.escucharTexto({ texto: 'hola' })).sinVoz === true);
    }
    con({ ok: false, motivo: 'generacion' });
    const c = await bot.escucharTexto({ texto: 'hola' });
    check('un fallo de la voz no es sinVoz', c.ok === false && !('sinVoz' in c) && c.codigo === 502, JSON.stringify(c));
    for (const m of ['carga', 'sin_archivo', 'vram_blocked', 'texto_vacio']) {
      con({ ok: false, motivo: m });
      const x = await bot.escucharTexto({ texto: 'hola' });
      check(`${m} no es sinVoz`, x.ok === false && !('sinVoz' in x), JSON.stringify(x));
    }
    con(() => { fs.writeFileSync(wav, Buffer.alloc(10, 3)); return { ok: true, wavPath: wav, perfil: 'Diego Alvarez' }; });
    const d = await bot.escucharTexto({ texto: 'hola', voz: 'Alya' });
    check('con voz: el audio, y borra el archivo', d.ok && d.audio.length === 10 && !fs.existsSync(wav));
    check('pasa la voz a sintetizar', pedido.voz === 'Alya' && pedido.texto === 'hola');
    bot.usarEjecutoresDePrueba({});
    const fuente = fs.readFileSync(path.join(BRIDGE, 'web', 'nucleo.js'), 'utf8');
    check('nucleo.escucharTarea deja pasar sinVoz', /r\.sinVoz \? \{ \.\.\.error\(r\.codigo, r\.error\), sinVoz: true \}/.test(fuente));
    const botSrc = fs.readFileSync(path.join(BRIDGE, 'bot.js'), 'utf8');
    check('escucharTarea delega en escucharTexto', /return escucharTexto\(\{ texto: t\.resultado,/.test(botSrc));
  });

  console.warn = warnOriginal;
  fs.rmSync(raiz, { recursive: true, force: true });
  process.exit(report() ? 0 : 1);
}
main().catch((err) => { console.error(err); process.exit(1); });
