/**
 * FEAT-269 S4 — Títulos y tablas en Telegram: el conversor y el envío.
 */
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { crearEntorno, FAKE_TOKEN, BOT_ID_PRUEBA, tg } from './harness.js';

crearEntorno();
process.env.TELEGRAM_BOT_TOKEN = FAKE_TOKEN;
const { htmlEnriquecido } = await import('../enriquecido.js');
const botMod = await import('../bot.js');
const state = await import('../state.js');
const queue = await import('../queue.js');

const N = '&#160;';
const T = '# T\n'; // un título, para que el texto amerite
/** El HTML de `md` sin el título que lo hace ameritar. */
const cuerpo = (md) => htmlEnriquecido(T + md).replace(/^<h1>T<\/h1>\n?/, '');

// ---------------------------------------------------------------------------
// Qué amerita
// ---------------------------------------------------------------------------
for (const md of ['', null, undefined, 'hola', '**negrita** y `código`', '- a\n- b', '> cita', 'texto\n\n---\npie', '#sin espacio', '#', '```\n# adentro\n| a | b |\n|---|---|\n```', 'a | b\nsin separador', '| a | b |', '|---|---|', 'uno `# dos`']) {
  assert.strictEqual(htmlEnriquecido(md), null, `sale como siempre: ${JSON.stringify(md)}`);
}
for (const md of ['# T', '###### T', '| a |\n|---|', 'a | b\n---|---\n1 | 2']) assert(htmlEnriquecido(md), `amerita: ${JSON.stringify(md)}`);
console.log('✔ Test 269s4a: solo un título o una tabla fuera del código lo hacen enriquecido');

// ---------------------------------------------------------------------------
// Bloques
// ---------------------------------------------------------------------------
assert.strictEqual(htmlEnriquecido('# Uno\n## Dos ##\n### C#\n#### `x` y **y**'), '<h1>Uno</h1>\n<h2>Dos</h2>\n<h3>C#</h3>\n<h4><code>x</code> y <b>y</b></h4>');
assert.strictEqual(cuerpo('uno\ndos\n\ntres'), '<p>uno<br>dos</p>\n<p>tres</p>', 'los renglones se conservan');
assert.strictEqual(cuerpo('una **negrita\nque sigue**'), '<p>una <b>negrita<br>que sigue</b></p>');
assert.strictEqual(cuerpo('a\n\n---\n* * *\nb'), '<p>a</p>\n<hr>\n<hr>\n<p>b</p>');
assert.strictEqual(cuerpo('> uno\n> **dos**\nafuera'), '<blockquote>uno<br><b>dos</b></blockquote>\n<p>afuera</p>');
assert.strictEqual(cuerpo('  raíz\n    rama  doble'), `<p>${N}${N}raíz<br>${N.repeat(4)}rama${N}${N}doble</p>`, 'los espacios se conservan');
assert.strictEqual(cuerpo('uno\r\ndos'), '<p>uno<br>dos</p>');
console.log('✔ Test 269s4b: títulos, párrafos, citas y separadores');

// Listas: como texto, con su sangría.
assert.strictEqual(cuerpo('Pasos:\n- a\n  - b\n    * c\n- d\n1. e\n2) f'), `<p>Pasos:<br>• a<br>${N.repeat(3)}• b<br>${N.repeat(6)}• c<br>• d<br>1. e<br>2) f</p>`);
assert.strictEqual(cuerpo('- a\n\n  - b\n\n- c'), `<p>• a</p>\n<p>${N.repeat(3)}• b</p>\n<p>• c</p>`, 'separados por renglones vacíos, el nivel sigue');
assert.strictEqual(cuerpo('- a\n  sigue\nafuera'), `<p>• a<br>${N.repeat(3)}sigue<br>afuera</p>`);
assert.strictEqual(cuerpo('- a\n\t- b'), `<p>• a<br>${N.repeat(3)}• b</p>`);
assert.strictEqual(cuerpo('- a\n\nTexto\n\n  - b'), '<p>• a</p>\n<p>Texto</p>\n<p>• b</p>', 'un párrafo cierra la lista');
assert.strictEqual(cuerpo('*negrita* al principio'), '<p><b>negrita</b> al principio</p>', 'un asterisco pegado no es una lista');
console.log('✔ Test 269s4c: las listas conservan niveles y números');

// Código.
assert.strictEqual(cuerpo('```js\nif (a < b && c) {\n  x("# no", `|`);\n}\n```\nfin'), '<pre><code class="language-js">if (a &lt; b &amp;&amp; c) {\n  x("# no", `|`);\n}</code></pre>\n<p>fin</p>');
assert.strictEqual(cuerpo('```\nabierto\n# no'), '<pre>abierto\n# no</pre>', 'sin cierre, llega al final');
assert.strictEqual(cuerpo('````md\n```\nx\n```\n````'), '<pre><code class="language-md">```\nx\n```</code></pre>', 'un bloque dentro de otro');
assert.strictEqual(cuerpo('~~~\nx\n~~~'), '<pre>x</pre>');
assert.strictEqual(cuerpo('1. a\n   ```sh\n   ls\n     -l\n   ```'), '<p>1. a</p>\n<pre><code class="language-sh">ls\n  -l</code></pre>', 'adentro de una lista, sin la sangría de la lista');
assert.strictEqual(cuerpo('```a"><b\nx\n```'), '<pre><code class="language-a&quot;&gt;&lt;b">x</code></pre>', 'el lenguaje no sale del atributo');
assert.strictEqual(cuerpo('```js title="a"\nx\n```'), '<pre><code class="language-js title=&quot;a&quot;">x</code></pre>', 'lo que sigue al lenguaje no se pierde');
assert.strictEqual(cuerpo('``a `b` c`` y ```d``` y `sin par'), '<p><code>a `b` c</code> y <code>d</code> y `sin par</p>');
console.log('✔ Test 269s4d: el código sale tal cual');

// Tablas.
const tabla = (filas) => `<table bordered striped>${filas.map(([e, ...cs]) => `<tr>${cs.map((c) => { const [a, t] = Array.isArray(c) ? c : ['left', c]; return `<${e} align="${a}">${t}</${e}>`; }).join('')}</tr>`).join('')}</table>`;
assert.strictEqual(htmlEnriquecido('| A | B | C |\n|:--|:-:|--:|\n| 1 | **2** | `3` |\nfin'), `${tabla([['th', 'A', ['center', 'B'], ['right', 'C']], ['td', '1', ['center', '<b>2</b>'], ['right', '<code>3</code>']]])}\n<p>fin</p>`);
assert.strictEqual(htmlEnriquecido('A | B\n--- | ---\n1 | 2'), tabla([['th', 'A', 'B'], ['td', '1', '2']]), 'sin barras a los costados');
assert.strictEqual(htmlEnriquecido('| A | B |\n|---|---|\n| 1 |\n| | 2 |\n| 1 | 2 | 3 | 4 |'), tabla([['th', 'A', 'B'], ['td', '1', ''], ['td', '', '2'], ['td', '1', '2 | 3 | 4']]), 'lo que sobra va en la última y lo que falta queda vacío');
assert.strictEqual(htmlEnriquecido('| A |\n|---|---|\n| 1 | 2 |'), tabla([['th', 'A', ''], ['td', '1', '2']]), 'un encabezado corto no pierde columnas');
assert.strictEqual(htmlEnriquecido('| A | B |\n|---|---|\n| `a|b` | c \\| d |\n| `x \\| y` | ` suelta |'), tabla([['th', 'A', 'B'], ['td', '<code>a|b</code>', 'c | d'], ['td', '<code>x | y</code>', '` suelta']]), 'las barras del código y las escapadas no cortan');
assert.strictEqual(htmlEnriquecido('Mirá:\n| A | B |\n|---|---|\n| 1 | 2 |\n# T'), `<p>Mirá:</p>\n${tabla([['th', 'A', 'B'], ['td', '1', '2']])}\n<h1>T</h1>`, 'pegada a un párrafo y a un título');
assert.strictEqual(cuerpo('| a | b |\n| c | d |'), '<p>| a | b |<br>| c | d |</p>', 'sin separador queda como texto');
assert.strictEqual(cuerpo('a | b\n---\nc'), '<p>a | b</p>\n<hr>\n<p>c</p>', 'un separador de texto no hace una tabla');
console.log('✔ Test 269s4e: tablas con su alineación, y las rotas no pierden nada');

// Lo que escribe el modelo nunca es una etiqueta.
assert.strictEqual(cuerpo('<b>x</b> <script> a & b &nbsp; <img src="http://x.y/z.png">'), `<p>&lt;b&gt;x&lt;/b&gt; &lt;script&gt; a &amp; b &amp;nbsp; &lt;img src="<a href="http://x.y/z.png">http://x.y/z.png</a>"&gt;</p>`);
assert.strictEqual(cuerpo('cuesta $5 y $10, C:\\vs_work\\mi_archivo_x y foo_bar'), '<p>cuesta $5 y $10, C:\\vs_work\\mi_archivo_x y foo_bar</p>');
assert.strictEqual(cuerpo('![foto](https://x.y/a_b.png) y ![](z.png)'), '<p>![foto](https://x.y/a_b.png) y ![](z.png)</p>', 'una imagen queda como texto');
assert.strictEqual(cuerpo('![`foto`](x.png) y ![x](y `z` w)'), '<p>![<code>foto</code>](x.png) y ![x](y <code>z</code> w)</p>', 'el código dentro de una imagen no se pierde');
assert.strictEqual(cuerpo('\u00000\u0000 y `a`'), '<p>0 y <code>a</code></p>', 'un centinela del texto no se confunde con los propios');
assert.strictEqual(cuerpo('@alguien /comando +5491100000000'), '<p>@alguien /comando +5491100000000</p>');
for (const [md, html] of [
  ['[la _guía_](https://x.y/a_b_c?q=1&r="2)', '<a href="https://x.y/a_b_c?q=1&amp;r=&quot;2">la <i>guía</i></a>'],
  ['[https://x.y/a_b_c](https://x.y/a_b_c)', '<a href="https://x.y/a_b_c">https://x.y/a_b_c</a>'],
  ['[ver `a.js`](https://x.y/a)', '<a href="https://x.y/a">ver <code>a.js</code></a>'],
  ['[w](https://x.y/a "un título")', '<a href="https://x.y/a">w</a>'],
  ['[guía](https://x.y/a_b_c?q=1&r=2)', '<a href="https://x.y/a_b_c?q=1&amp;r=2">guía</a>'],
  ['[w](https://x.y/a_(b)) fin', '<a href="https://x.y/a_(b)">w</a> fin'],
  ['(ver https://x.y/a_b_c).', '(ver <a href="https://x.y/a_b_c">https://x.y/a_b_c</a>).'],
  ['(https://x.y/a_(b)), y https://x.y/a...', '(<a href="https://x.y/a_(b)">https://x.y/a_(b)</a>), y <a href="https://x.y/a">https://x.y/a</a>...'],
  ['**https://x.y/a**', '<b><a href="https://x.y/a">https://x.y/a</a></b>'],
  ['[malo](javascript:alert(1)) [otro](file:///c:/x) [ref](./a.md)', '[malo](javascript:alert(1)) [otro](file:///c:/x) [ref](./a.md)'],
  ['`https://x.y`', '<code>https://x.y</code>'],
  ['https://', 'https://']
]) assert.strictEqual(cuerpo(md), `<p>${html}</p>`, md);
console.log('✔ Test 269s4f: todo se escapa, ninguna imagen se baja y solo se marcan enlaces http y https');

// Un texto con de todo no tarda: las expresiones no se disparan con entradas largas.
{
  const t0 = Date.now();
  for (const raro of ['`'.repeat(30000), '|'.repeat(30000), '[' .repeat(30000), '![a]('.repeat(6000), '-'.repeat(30000), '- '.repeat(15000), ' '.repeat(30000), '(https://x.y/'.repeat(3000), 'https://x.y/' + '('.repeat(20000) + ')'.repeat(20000), 'https://x.y/' + ')'.repeat(20000), '#'.repeat(3) + ' ' + '# '.repeat(15000), '| ' + '- | '.repeat(8000), '*'.repeat(20000), '** a'.repeat(8000), '__a '.repeat(8000)]) {
    const t = Date.now();
    htmlEnriquecido(`${T}${raro}\n${raro}`);
    assert(Date.now() - t < 1000, `tarda ${Date.now() - t} ms con ${JSON.stringify(raro.slice(0, 12))}…`);
  }
  console.log(`✔ Test 269s4g: entradas raras de 30.000 caracteres (${Date.now() - t0} ms en total)`);
}

// ---------------------------------------------------------------------------
// Con el bot
// ---------------------------------------------------------------------------
const USUARIO = 555000111;
const chat = tg(USUARIO);
let rechazo = null;
const logFile = path.join(os.homedir(), 'daemon-269s4.log');
fs.writeFileSync(logFile, '# Un título en el log\n\n| a | b |\n|---|---|\n| 1 | 2 |\n');
function botDePrueba() {
  const bot = botMod.createBot({ token: FAKE_TOKEN, allowedUserIds: new Set([String(USUARIO)]), logFile });
  const llamadas = [];
  bot.api.config.use(async (prev, method, payload) => {
    llamadas.push({ method, payload });
    if (method === 'sendRichMessage' && rechazo) return rechazo();
    if (method === 'sendMessage' || method === 'sendRichMessage') return { ok: true, result: { message_id: llamadas.length, date: 0, chat: { id: USUARIO, type: 'private' }, text: payload.text } };
    return { ok: true, result: true };
  });
  bot.botInfo = {
    id: Number(BOT_ID_PRUEBA), is_bot: true, first_name: 'test', username: 'test_bot', can_join_groups: true,
    can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business_account: false, has_main_web_app: false
  };
  return { bot, llamadas };
}
let n = 26940;
const de = { id: USUARIO, is_bot: false, first_name: 'Test' };
const mensaje = (text) => ({ update_id: ++n, message: { message_id: n, date: Math.floor(Date.now() / 1000), chat: { id: USUARIO, type: 'private' }, from: de, text, ...(text.startsWith('/') ? { entities: [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }] } : {}) } });
const boton = (data) => ({ update_id: ++n, callback_query: { id: String(n), from: de, chat_instance: 'ci', data, message: { message_id: n, date: 0, chat: { id: USUARIO, type: 'private' }, from: { id: Number(BOT_ID_PRUEBA), is_bot: true, first_name: 'bot' }, text: 'plan' } } });

const PLAN = '## Plan\n\n| Paso | Qué |\n|---|---|\n| 1 | tocar `a.js` |';
const { bot, llamadas } = botDePrueba();
let proxima;
let corridas = [];
/** Manda `update`, espera a que el turno termine y devuelve lo que salió después de «Completado en». */
async function turno(update, respuesta) {
  proxima = { success: true, conversationId: 'c-1', data: {}, durationSeconds: 1, ...respuesta };
  const desde = llamadas.length;
  const antes = corridas.length;
  await bot.handleUpdate(update);
  const limite = Date.now() + 4000;
  const respuestas = () => llamadas.slice(desde).filter((c) => c.method === 'sendRichMessage' || (c.method === 'sendMessage' && /Antigravity CLI|Fin del texto/.test(c.payload.text)));
  while ((corridas.length === antes || botMod.carrilOcupado('principal') || !respuestas().length) && Date.now() < limite) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(corridas.length, antes + 1, `corrió: ${JSON.stringify(update.message?.text ?? update.callback_query?.data)}`);
  const todas = llamadas.slice(desde);
  return { ricos: todas.filter((c) => c.method === 'sendRichMessage').map((c) => c.payload), comunes: todas.filter((c) => c.method === 'sendMessage' && c.payload.parse_mode === 'HTML').map((c) => c.payload) };
}
const casa = path.join(os.homedir(), '.claude');
const archivo = path.join(casa, 'antigravity.json');
assert(/lagrange-home-/.test(os.homedir()), `el home del test es falso: ${os.homedir()}`);
const previo = fs.existsSync(archivo) ? fs.readFileSync(archivo) : null;

botMod.resetRuntimeState();
queue.clearQueue();
botMod.usarEjecutoresDePrueba({ runAgyTask: async (op) => { corridas.push(op); return proxima; } });
try {
  // Los cinco caminos.
  let r = await turno(mensaje('/plan algo'), { conversationId: 'plan-r', responseText: PLAN });
  assert.strictEqual(r.ricos.length, 1, 'un plan con título sale enriquecido');
  assert.strictEqual(r.comunes.length, 0, 'y en un solo mensaje');
  const [rico] = r.ricos;
  assert.deepStrictEqual(Object.keys(rico.rich_message).sort(), ['html', 'skip_entity_detection']);
  assert.strictEqual(rico.rich_message.skip_entity_detection, true);
  assert(rico.rich_message.html.startsWith('<h2>Plan</h2>') && rico.rich_message.html.includes('<table') && rico.rich_message.html.includes('Antigravity CLI') && rico.rich_message.html.includes('respondé a este mensaje'), rico.rich_message.html);
  assert(JSON.stringify(rico.reply_markup).includes('exec_plan:plan-r') && JSON.stringify(rico.reply_markup).includes('drop_plan:plan-r'), 'con sus botones');
  assert.strictEqual(rico.chat_id, USUARIO);
  assert.strictEqual(state.getPlan('plan-r').texto, PLAN, 'el plan guardado es el texto original');

  r = await turno(boton('exec_plan:plan-r'), { conversationId: 'c-e', responseText: '# Hecho' });
  assert(corridas.at(-1).prompt.includes(PLAN), 'se ejecuta el texto original, no el HTML');
  assert.strictEqual(r.ricos.length, 1, '«Ejecutar cambios»');
  assert.strictEqual(r.ricos[0].reply_markup, undefined, 'sin botones');
  for (const texto of ['/run algo', '/resume seguí', 'texto suelto']) {
    r = await turno(mensaje(texto), { responseText: '# Hecho' });
    assert.deepStrictEqual([r.ricos.length, r.comunes.length], [1, 0], texto);
  }
  r = await turno(mensaje('/plan cortado'), { responseText: PLAN, parcial: true });
  assert(r.ricos.length === 1 && !r.ricos[0].reply_markup && r.ricos[0].rich_message.html.includes('no se guardó ni se ofrece para ejecutar'), 'un plan cortado, sin botones');

  // Sin título ni tabla: como siempre.
  r = await turno(mensaje('/plan simple'), { conversationId: 'plan-s', responseText: 'PLAN: tocar a.js' });
  assert.deepStrictEqual([r.ricos.length, r.comunes.length], [0, 1]);
  assert(JSON.stringify(r.comunes[0].reply_markup).includes('exec_plan:plan-s'));
  console.log('✔ Test 269s4h: los trabajos con título o tabla salen en un solo mensaje, con sus botones, y el plan guardado no cambia');

  // Rechazado, o sin red: los trozos de siempre, con todo el texto y los botones en el último.
  const largo = `${PLAN}\n\n${Array.from({ length: 300 }, (_, i) => `Renglón ${i} con algo de texto.`).join('\n')}\n\nFin del texto`;
  for (const [caso, falla] of [
    ['rechazo', () => ({ ok: false, error_code: 400, description: 'Bad Request: RICH_MESSAGE_TEXT_TOO_LONG' })],
    ['red', () => { throw new Error('socket hang up'); }]
  ]) {
    rechazo = falla;
    r = await turno(mensaje('/plan largo'), { conversationId: `plan-${caso}`, responseText: largo });
    rechazo = null;
    assert.strictEqual(r.ricos.length, 1, `${caso}: un intento`);
    assert(r.comunes.length >= 2, `${caso}: en trozos`);
    const junto = r.comunes.map((c) => c.text).join('\n');
    for (let i = 0; i < 300; i++) assert(junto.includes(`Renglón ${i} con`), `${caso}: falta el renglón ${i}`);
    assert(junto.includes('## Plan') && junto.includes('Fin del texto'));
    assert.deepStrictEqual(r.comunes.map((c) => Boolean(c.reply_markup)), r.comunes.map((_, i) => i === r.comunes.length - 1), `${caso}: los botones, en el último`);
    assert.strictEqual(state.getPlan(`plan-${caso}`).texto, largo);
  }
  console.log('✔ Test 269s4i: si Telegram lo rechaza o se corta la red, sale en trozos sin perder texto ni botones');

  // Apagado entre dos turnos del mismo bot, sin reiniciar.
  fs.mkdirSync(casa, { recursive: true });
  fs.writeFileSync(archivo, JSON.stringify({ telegram_enriquecido: false }));
  r = await turno(mensaje('/run apagado'), { responseText: PLAN });
  assert.deepStrictEqual([r.ricos.length, r.comunes.length], [0, 1], 'apagado');
  assert(r.comunes[0].text.includes('## Plan'), 'como antes');
  fs.writeFileSync(archivo, JSON.stringify({ telegram_enriquecido: true }));
  r = await turno(mensaje('/run prendido'), { responseText: PLAN });
  assert.deepStrictEqual([r.ricos.length, r.comunes.length], [1, 0], 'prendido otra vez');
  console.log('✔ Test 269s4j: `telegram_enriquecido` se apaga y se prende sin reiniciar');

  // FEAT-278 — Lo mismo, guardado desde Ajustes.
  const ajustes = createRequire(import.meta.url)('../../mcp-server/lib/ajustes.js');
  const guardar = (valor) => ajustes.guardarAjustes({ general: { versionSeccion: ajustes.leerAjustes({ homeDir: os.homedir() }).versiones.general, telegram_enriquecido: valor } }, { homeDir: os.homedir() });
  assert.strictEqual(guardar(false).ok, true);
  r = await turno(mensaje('/run apagado desde Ajustes'), { responseText: PLAN });
  assert.deepStrictEqual([r.ricos.length, r.comunes.length], [0, 1], 'apagado desde Ajustes');
  assert.strictEqual(guardar(null).ok, true);
  assert(!('telegram_enriquecido' in JSON.parse(fs.readFileSync(archivo, 'utf8'))), 'prendido no deja la clave');
  r = await turno(mensaje('/run prendido desde Ajustes'), { responseText: PLAN });
  assert.deepStrictEqual([r.ricos.length, r.comunes.length], [1, 0], 'prendido desde Ajustes');
  console.log('✔ Test 278a: apagarlo desde Ajustes cambia la respuesta siguiente, sin reiniciar');

  // Lo que no cambia: `/logs`, `/diff`, el aviso de una tarea que falló y un alma que contesta con un título.
  {
    const antes = llamadas.length;
    await bot.handleUpdate(mensaje('/logs 10'));
    await bot.handleUpdate(mensaje('/diff'));
    proxima = { success: false, error: PLAN };
    await bot.handleUpdate(mensaje('/run falla'));
    const enviados = () => llamadas.slice(antes).filter((c) => c.method === 'sendMessage').map((c) => c.payload);
    const tope = Date.now() + 4000;
    while (!enviados().some((p) => p.text.includes('Error al ejecutar')) && Date.now() < tope) await new Promise((x) => setTimeout(x, 5));
    assert(enviados().some((p) => p.protect_content && p.text.includes('Un título en el log')), '/logs, protegido y como siempre');
    assert(enviados().filter((p) => p.protect_content).length >= 2, '/diff también');
    assert(enviados().some((p) => p.text.includes('Error al ejecutar') && p.text.includes('## Plan')), 'el aviso del error, como siempre');
    assert(!llamadas.slice(antes).some((c) => c.method === 'sendRichMessage'), 'ninguno sale enriquecido');
  }
  const semilla = (await import('../../mcp-server/almas/semilla.js')).default;
  semilla.sembrar('alya', { name: 'Alya', personality: 'Tsundere', language: 'es' });
  botMod.usarEjecutoresDePrueba({ charlar: async () => ({ ok: true, clave: 'alya', respuesta: PLAN, aplicadas: [], rechazadas: [] }) });
  const desde = llamadas.length;
  await bot.handleUpdate(mensaje('/charla alya hola'));
  const limite = Date.now() + 4000;
  while (!llamadas.slice(desde).some((c) => c.method === 'sendMessage' && c.payload.text.includes('## Plan')) && Date.now() < limite) await new Promise((x) => setTimeout(x, 5));
  assert(llamadas.slice(desde).some((c) => c.method === 'sendMessage' && c.payload.text.includes('## Plan')), 'la charla sale como siempre');
  assert(!llamadas.slice(desde).some((c) => c.method === 'sendRichMessage'), 'sin mensaje enriquecido');
  console.log('✔ Test 269s4k: `/logs`, `/diff`, los avisos y las charlas con las almas no cambian');
} finally {
  if (previo) fs.writeFileSync(archivo, previo); else fs.rmSync(archivo, { force: true });
  botMod.resetRuntimeState();
}

// El ajuste.
{
  const { loadConfig } = createRequire(import.meta.url)('../../mcp-server/lib/config.js');
  const proyecto = fs.mkdtempSync(path.join(os.tmpdir(), 'lagrange-269s4-'));
  fs.mkdirSync(path.join(proyecto, '.claude'));
  const con = (donde, valor) => { fs.writeFileSync(path.join(donde, '.claude', 'antigravity.json'), JSON.stringify({ telegram_enriquecido: valor })); return loadConfig(proyecto); };
  try {
    assert.strictEqual(loadConfig(proyecto).telegramEnriquecido, true, 'prendido de fábrica');
    const p = con(proyecto, false);
    assert(p.telegramEnriquecido === true && p.avisos.some((a) => a.includes('telegram_enriquecido')), 'el del proyecto se ignora y avisa');
    assert.strictEqual(con(os.homedir(), false).telegramEnriquecido, false, 'el global lo apaga');
    assert.strictEqual(con(os.homedir(), 'no').telegramEnriquecido, true, 'un valor raro se ignora');
  } finally {
    if (previo) fs.writeFileSync(archivo, previo); else fs.rmSync(archivo, { force: true });
    fs.rmSync(proyecto, { recursive: true, force: true });
  }
}
console.log('✔ Test 269s4l: el ajuste es solo global y viene prendido');
process.exit(0);
