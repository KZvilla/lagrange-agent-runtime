/**
 * FEAT-269 S1 — OpenCode Go contesta en vivo.
 *
 * Contra un servidor HTTP real que manda el SSE cortado en cualquier byte: la respuesta que arma el ejecutor es la misma
 * que daría sin stream, el texto visible sale a medida que llega y nada de eso suma pedidos a Go.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { check, group, report } = require('./lib/assert');

const MCP = path.join(__dirname, '..', 'mcp-server');
const go = require(path.join(MCP, 'motores', 'opencode-go.js'));
const ej = require(path.join(MCP, 'motores', 'opencode-go-ejecutar.js'));
const { fetchLargo } = require(path.join(MCP, 'motores', 'http-largo.js'));
const { crearLectorSse } = require(path.join(MCP, 'motores', 'sse-chat.js'));
const { loadConfig } = require(path.join(MCP, 'lib', 'config.js'));
const charla = require(path.join(MCP, 'almas', 'charla.js'));
const semilla = require(path.join(MCP, 'almas', 'semilla.js'));
const herramientas = require(path.join(MCP, 'almas', 'herramientas.js'));

const MODELO = 'deepseek-v4.1-flash';
const leer = async () => ({ key: 'sk-falsa-feat269-1234567890', motivo: null });
const sinEspera = async () => {};
const USAGE = {
  prompt_tokens: 319, completion_tokens: 87, prompt_tokens_details: { cached_tokens: 100 },
  completion_tokens_details: { reasoning_tokens: 28 }, opencode: { billing_source: 'go', allowance: 0.00006003 }
};
const ev = (o) => `data: ${JSON.stringify(o)}\n\n`;
const delta = (d, fin = null) => ev({ model: MODELO, choices: [{ index: 0, delta: d, finish_reason: fin }] });
const FINAL = `${ev({ model: MODELO, choices: [], usage: USAGE })}data: [DONE]\n\n`;
const TEXTO = 'La mañana de otoño 🍂 es «fría»: ñandú, acción.';
const sseTexto = (texto = TEXTO, fin = 'stop') => `: hola\n\n${delta({ role: 'assistant', reasoning_content: 'SECRETO-PENSADO ' })}${delta({ reasoning_content: 'más' })}${[...texto].map((c) => delta({ content: c })).join('')}${delta({}, fin)}${FINAL}`;
const SSE_TOOLS = delta({ content: 'Voy a mirar.' })
  + delta({ tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'buscar_memoria' } }] })
  + delta({ tool_calls: [{ index: 0, function: { arguments: '{"consulta": "' } }] })
  + delta({ tool_calls: [{ index: 1, id: 'call_b', type: 'function', function: { name: 'leer_link', arguments: '{"url":' } }] })
  + delta({ tool_calls: [{ index: 0, function: { arguments: 'cumpleaños"}' } }] })
  + delta({ tool_calls: [{ index: 1, function: { arguments: '"https://a.b"}' } }] }, 'tool_calls') + FINAL;

const pedidoBase = { perfil: 'sin-tools', prompt: 'hola', modelo: MODELO, esfuerzo: 'low', aislado: true };
const armar = (extra = {}) => go.armar({ ...pedidoBase, ...extra });

function servidor(manejar) {
  return new Promise((ok) => {
    const s = http.createServer((req, res) => { req.resume(); req.on('end', () => manejar(req, res)); });
    s.listen(0, '127.0.0.1', () => ok({ s, url: `http://127.0.0.1:${s.address().port}/` }));
  });
}
/** El `fetch` del ejecutor, contra el servidor falso, contando pedidos. */
function haciaServidor(url) {
  const f = async (_url, init) => { f.pedidos.push(init); return fetchLargo(url, init); };
  f.pedidos = [];
  return f;
}
const trozos = (buf, n) => { const r = []; for (let i = 0; i < buf.length; i += n) r.push(buf.subarray(i, i + n)); return r; };

async function main() {
  await group('El lector arma lo mismo con cualquier corte', () => {
    const entero = Buffer.from(sseTexto());
    for (const n of [1, 2, 3, 7, 64, entero.length]) {
      const visto = [];
      const l = crearLectorSse({ onTexto: (t) => visto.push(t) });
      for (const t of trozos(entero, n)) l.agregar(t);
      const { respuesta } = l.cerrar();
      const m = respuesta && respuesta.choices[0].message;
      check(`de a ${n} bytes: texto, razonamiento y uso`, m && m.content === TEXTO && m.reasoning_content === 'SECRETO-PENSADO más' && respuesta.usage.opencode.allowance === 0.00006003 && respuesta.model === MODELO);
      check(`de a ${n} bytes: el texto en vivo es el mismo, sin el razonamiento`, visto.join('') === TEXTO);
    }
    const l = crearLectorSse();
    for (const t of trozos(Buffer.from(SSE_TOOLS.replace(/\n/g, '\r\n')), 5)) l.agregar(t);
    const c = l.cerrar().respuesta.choices[0];
    check('dos herramientas intercaladas, cada una con sus argumentos', c.finish_reason === 'tool_calls' && c.message.tool_calls.length === 2
      && c.message.tool_calls[0].id === 'call_a' && JSON.parse(c.message.tool_calls[0].function.arguments).consulta === 'cumpleaños'
      && c.message.tool_calls[1].function.name === 'leer_link' && JSON.parse(c.message.tool_calls[1].function.arguments).url === 'https://a.b');
    check('sin `index` en lo que vuelve a Go', !('index' in c.message.tool_calls[0]));
    const sinUso = crearLectorSse();
    sinUso.agregar(delta({ content: 'entera' }, 'stop'));
    const su = sinUso.cerrar();
    check('terminada pero sin el uso: la respuesta vale', su.respuesta && su.respuesta.choices[0].message.content === 'entera' && su.respuesta.usage === null);
    const quejoso = crearLectorSse({ onTexto: () => { throw new Error('x'); } });
    quejoso.agregar(sseTexto());
    check('un error de quien mira no corta la respuesta', quejoso.cerrar().respuesta.choices[0].message.content === TEXTO);
  });

  await group('Cuándo se pide en vivo', () => {
    const vivo = armar({ goEnVivo: true });
    check('con `goEnVivo`: stream y el uso incluido', vivo.cuerpo.stream === true && vivo.cuerpo.stream_options.include_usage === true);
    check('siempre con la sesión de Go', typeof vivo.headers['x-opencode-session'] === 'string' && vivo.headers['x-opencode-session'].length > 10);
    for (const extra of [{}, { formato: 'stream' }, { goEnVivo: false }]) {
      const c = armar(extra).cuerpo;
      check(`${JSON.stringify(extra)}: como siempre`, c.stream === false && !('stream_options' in c));
    }
    check('todas las claves del cuerpo están permitidas', Object.keys(vivo.cuerpo).every((k) => go.CLAVES_DEL_CUERPO.includes(k)));
  });

  await group('El ejecutor contra un servidor real', async () => {
    let caso = 'bien';
    let veces = 0;
    const { s, url } = await servidor((req, res) => {
      veces += 1;
      if (caso === 'upstream' && veces === 1) { res.statusCode = 429; res.end('data: {"choices":[{"delta":{"content":"NO"}}]}\n\nEndpoint is unavailable'); return; }
      if (caso === 'json') { res.end(JSON.stringify({ model: MODELO, choices: [{ message: { role: 'assistant', content: 'entera' }, finish_reason: 'stop' }], usage: USAGE })); return; }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (caso === 'corte') { res.write(sseTexto().slice(0, 900)); setTimeout(() => res.destroy(), 40); return; }
      if (caso === 'incompleta') { res.end(sseTexto().split('"finish_reason":"stop"')[0]); return; }
      if (caso === 'sinfin') { res.end(delta({ content: 'media' })); return; }
      if (caso === 'cuelga') { res.write(delta({ content: 'uno' })); return; }
      const partes = trozos(Buffer.from(caso === 'tools' ? SSE_TOOLS : sseTexto()), 701);
      const seguir = () => { const p = partes.shift(); if (!p) return void res.end(); res.write(p); setTimeout(seguir, 5); };
      seguir();
    });
    const correr = async (c, op = {}) => {
      caso = c; veces = 0;
      const fetchImpl = haciaServidor(url);
      const visto = [];
      const spec = armar({ goEnVivo: true });
      const crudo = await ej.ejecutarOpencodeGo(spec, { leer, fetchImpl, esperar: sinEspera, onTexto: (t) => visto.push({ t, en: Date.now() }), ...op });
      return { crudo, r: go.interpretar(crudo, op.pedido || pedidoBase), visto, texto: visto.map((v) => v.t).join(''), pedidos: fetchImpl.pedidos };
    };
    try {
      const a = await correr('bien');
      check('la respuesta sale igual que sin stream', a.r.ok && a.r.texto === TEXTO && a.r.costoUsd === 0.00006003 && a.r.uso.cache_read_tokens === 100 && a.r.uso.thinking_tokens === 28);
      check('el texto llega de a poco, no todo junto al final', a.texto === TEXTO && a.visto[a.visto.length - 1].en > a.visto[0].en);
      check('un solo pedido a Go', a.pedidos.length === 1);

      const t = await correr('tools', { pedido: { perfil: 'charla', modelo: MODELO } });
      check('las herramientas llegan a `interpretar`', t.r.ok && t.r.llamadas.length === 2 && t.r.mensaje.content === 'Voy a mirar.');

      const u = await correr('upstream');
      check('el 429 de atrás se reintenta y no muestra nada de su cuerpo', u.r.ok && u.pedidos.length === 2 && u.texto === TEXTO);
      check('la misma sesión en el reintento', u.pedidos[0].headers['x-opencode-session'] === u.pedidos[1].headers['x-opencode-session']);

      const j = await correr('json');
      check('si Go contesta entera igual sirve', j.r.ok && j.r.texto === 'entera' && j.texto === '');

      for (const c of ['corte', 'incompleta', 'sinfin']) {
        const x = await correr(c);
        check(`${c}: es un error y no se repite`, !x.r.ok && x.pedidos.length === 1 && /OpenCode Go/.test(x.r.error));
      }

      let cortar = null;
      const cancelada = correr('cuelga', { onSpawn: (f) => { cortar = f; } });
      setTimeout(() => cortar(), 120);
      const k = await cancelada;
      check('frenar a la mitad cancela', k.crudo.cancelled === true && k.pedidos.length === 1);
    } finally { s.closeAllConnections?.(); s.close(); }
  });

  await group('El turno del alma', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'feat269-home-'));
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'feat269-almas-'));
    const env = { LAGRANGE_ALMAS_DIR: base };
    try {
      semilla.sembrar('alya', { name: 'Alya', description: 'Estudiante', personality: 'Tsundere', language: 'es' }, { env });
      const config = { motores: { roles: { alma: { motor: 'opencode-go', modelo: MODELO, esfuerzo: 'low' } } } };
      const turno = async (cfg, opciones, guion) => {
        const specs = [];
        const r = await charla.charlar({
          clave: 'alya', texto: 'hola', agyBin: 'agy', ejecutar: async () => ({ success: false, error: 'agy no' }), env, homeDir: home,
          contextoMotor: { config: cfg, leerKeyOpencodeGo: () => 'sk-falsa-feat269', modelosServidos: () => null, cupoSinEsperar: () => null },
          ejecutarOpencodeGo: async (spec, op) => { specs.push(spec); return guion(spec, op, specs.length); },
          opciones
        });
        return { r, specs };
      };
      const bien = (spec, op) => {
        if (op.onTexto) op.onTexto('hola vos');
        return { success: true, cancelled: false, lanzado: false, status: 200, respuesta: { model: MODELO, choices: [{ message: { role: 'assistant', content: 'hola vos' }, finish_reason: 'stop' }], usage: USAGE }, hilo: spec.hiloPrevisto, user: spec.user };
      };
      const visto = [];
      const a = await turno(config, { stream: true, goEnVivo: true, onTexto: (t) => visto.push(t) }, bien);
      check('con quien lo pida, el turno va en vivo', a.r.ok && a.specs[0].cuerpo.stream === true && visto.join('') === 'hola vos');
      const b = await turno({ ...config, almasEnVivo: false }, { stream: true, goEnVivo: true, onTexto: () => {} }, bien);
      check('`almas_en_vivo: false` lo deja como antes', b.r.ok && b.specs[0].cuerpo.stream === false);
      const c = await turno(config, { stream: true, onTexto: () => {} }, bien);
      check('sin pedirlo (la terminal), como antes', c.r.ok && c.specs[0].cuerpo.stream === false);

      // Dos peticiones en un turno: lo que escribió la primera se borra antes del texto de la segunda, también si la
      // herramienta se rechazó (ahí nadie avisa con 'onReinicio').
      const nativas = { ...config, almasHerramientas: 'nativas', almasHerramientasFuera: [] };
      const orden = [];
      const d = await turno(nativas, { stream: true, goEnVivo: true, herramientas: herramientas.tiposDeLaConfig(nativas), onTexto: (t) => orden.push(t), onCorte: () => orden.push('|') }, (spec, op, n) => {
        if (n === 1) { op.onTexto('media'); return { success: true, status: 200, respuesta: { model: MODELO, choices: [{ message: { role: 'assistant', content: 'media', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'no_existe', arguments: '{}' } }] }, finish_reason: 'tool_calls' }], usage: USAGE }, hilo: spec.hiloPrevisto, user: spec.user }; }
        op.onTexto('fin'); return bien(spec, {});
      });
      check('la segunda petición borra lo de la primera', d.r.ok && d.specs.length === 2 && orden.join('') === 'media|fin', orden.join(''));
      check('las dos en vivo y con la misma sesión', d.specs.every((s) => s.cuerpo.stream === true) && d.specs[0].headers['x-opencode-session'] === d.specs[1].headers['x-opencode-session']);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  await group('El ajuste', () => {
    const casa = fs.mkdtempSync(path.join(os.tmpdir(), 'feat269-casa-'));
    const proyecto = fs.mkdtempSync(path.join(os.tmpdir(), 'feat269-proy-'));
    const previo = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    process.env.HOME = casa;
    process.env.USERPROFILE = casa;
    try {
      for (const d of [casa, proyecto]) fs.mkdirSync(path.join(d, '.claude'));
      const con = (donde, valor) => { fs.writeFileSync(path.join(donde, '.claude', 'antigravity.json'), JSON.stringify({ almas_en_vivo: valor })); return loadConfig(proyecto); };
      check('prendido de fábrica', loadConfig(proyecto).almasEnVivo === true);
      const p = con(proyecto, false);
      check('el del proyecto se ignora y avisa', p.almasEnVivo === true && p.avisos.some((a) => a.includes('almas_en_vivo')));
      check('el global lo apaga', con(casa, false).almasEnVivo === false);
      check('un valor raro se ignora', con(casa, 'no').almasEnVivo === true);
    } finally {
      for (const [k, v] of Object.entries(previo)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      for (const d of [casa, proyecto]) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  process.exit(report() ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
