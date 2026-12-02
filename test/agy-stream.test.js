/**
 * executeAgyStreaming (FEAT-009) — invocación de agy en modo fan-out
 * (un turno vía `-p`, NO stdin) con la salida NDJSON parseada a medida que
 * llega. Se prueba contra `process.execPath -e "<script>"` en vez de un
 * `agy` real: un proceso Node de verdad, así que ejercita el spawn, el
 * readline sobre stdout y los timers tal como el código de producción los
 * usa — sin depender de que `agy` esté instalado en la máquina que corre
 * los tests. `crearAcumuladorStream` (el parser NDJSON en sí) ya tiene su
 * propia cobertura en narrate.test.js con líneas sintéticas; acá se prueba
 * el spawn wrapper: onLine en vivo, stopCheck (FEAT-012) y los caminos de
 * error.
 */
const { check, group, report } = require('./lib/assert');

// BE-185 — executeAgyStdin siempre antepone los flags de agy (el contenedor, que pedía `agregarFormatos: false`, se
// retiró en 3.0.0). Node los tomaría como opciones propias, así que acá se quitan antes de lanzar el `-e` y se anotan
// para comprobar que van.
const cp = require('child_process');
const spawnReal = cp.spawn;
const FLAGS_AGY = new Set(['--print-timeout', '--input-format', '--output-format']);
const flagsQuitados = [];
cp.spawn = (bin, args, opts) => {
  if (bin === process.execPath && Array.isArray(args)) {
    let i = 0;
    while (FLAGS_AGY.has(args[i])) i += 2;
    if (i > 0) { flagsQuitados.push(args.slice(0, i)); args = args.slice(i); }
  }
  return spawnReal(bin, args, opts);
};
const { executeAgyStreaming, executeAgyStdin } = require('../mcp-server/agy-stream.js');

// Imprime una lista de eventos NDJSON, uno por línea, con un delay opcional
// antes de cada uno — para poder simular un subagente "lento" sin depender
// de sleeps largos reales.
function scriptQueImprime(eventos, delayMsPorLinea = 0) {
  const payload = JSON.stringify(eventos);
  return `
    const eventos = ${payload};
    let i = 0;
    function siguiente() {
      if (i >= eventos.length) return;
      console.log(JSON.stringify(eventos[i]));
      i++;
      setTimeout(siguiente, ${delayMsPorLinea});
    }
    siguiente();
  `;
}

async function main() {
  await group('camino feliz: mismo contrato de retorno que executeAgy', async () => {
    const cid = 'cid-feliz';
    const eventos = [
      { event: 'init', conversation_id: cid, init: {} },
      { event: 'step_update', step_update: { conversation_id: cid, step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'hola' } },
      { event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: 'hola', duration_seconds: 0.1, usage: { total_tokens: 3 } } }
    ];

    const r = await executeAgyStreaming(process.execPath, ['-e', scriptQueImprime(eventos), '--', '--output-format', 'ignorado-por-node'], { timeoutMinutes: 1 });

    check('success true', r.success === true, JSON.stringify(r));
    check('data.response trae el texto', r.data.response === 'hola', JSON.stringify(r.data));
    check('data.conversation_id', r.data.conversation_id === cid);
    check('data.usage', r.data.usage && r.data.usage.total_tokens === 3);
  });

  await group('onLine se llama por cada línea, en orden, antes del cierre', async () => {
    const eventos = [
      { event: 'init', conversation_id: 'x', init: {} },
      { event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'a' } },
      { event: 'result', result: { status: 'SUCCESS', response: 'a' } }
    ];

    const recibidas = [];
    const r = await executeAgyStreaming(process.execPath, ['-e', scriptQueImprime(eventos, 5), '--', '--output-format', 'ignorado-por-node'], {
      timeoutMinutes: 1,
      onLine: (linea) => recibidas.push(JSON.parse(linea).event)
    });

    check('resolvió bien', r.success === true, JSON.stringify(r));
    check('recibió las 3 líneas en orden', recibidas.join(',') === 'init,step_update,result', recibidas.join(','));
  });

  await group('error del result (status ERROR)', async () => {
    const eventos = [{ event: 'result', result: { status: 'ERROR', error: 'se rompió adentro' } }];
    const r = await executeAgyStreaming(process.execPath, ['-e', scriptQueImprime(eventos), '--', '--output-format', 'ignorado-por-node'], { timeoutMinutes: 1 });

    check('success false', r.success === false);
    check('el error del result queda en el mensaje', /se rompió adentro/.test(r.error), r.error);
  });

  await group('falla al spawnear (binario inexistente)', async () => {
    const r = await executeAgyStreaming('binario-que-no-existe-xyz', [], { timeoutMinutes: 1 });
    check('success false', r.success === false);
    check('no revienta el proceso de test', typeof r.error === 'string' && r.error.length > 0);
  });

  await group('stopCheck (FEAT-012) mata antes de que el script termine solo', async () => {
    // El script espera 3s antes de imprimir nada — de sobra para que un
    // sondeo de 30ms dispare varias veces antes.
    const script = `setTimeout(() => { console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'tarde'}})); }, 3000);`;

    let consultas = 0;
    const stopCheck = () => { consultas++; return consultas >= 2 ? 'porque sí' : false; };

    let matado = false;
    const terminate = (child) => { matado = true; try { child.kill('SIGKILL'); } catch {} };

    const inicio = Date.now();
    const r = await executeAgyStreaming(process.execPath, ['-e', script, '--', '--output-format', 'ignorado-por-node'], {
      timeoutMinutes: 1,
      stopCheck,
      stopCheckIntervalMs: 30,
      terminate
    });
    const elapsedMs = Date.now() - inicio;

    check('resuelve mucho antes de los 3s del script', elapsedMs < 1000, `elapsed = ${elapsedMs}ms`);
    check('success false, stopped true', r.success === false && r.stopped === true, JSON.stringify(r));
    check('propaga el motivo', r.motivo === 'porque sí', r.motivo);
    check('llamó a terminate', matado === true);
  });

  await group('sin stopCheck no cambia nada (no-op por defecto)', async () => {
    const eventos = [{ event: 'result', result: { status: 'SUCCESS', response: 'ok' } }];
    const r = await executeAgyStreaming(process.execPath, ['-e', scriptQueImprime(eventos), '--', '--output-format', 'ignorado-por-node'], { timeoutMinutes: 1 });
    check('funciona igual sin stopCheck', r.success === true && r.data.response === 'ok');
  });

  await group('stdin a través de un binario exterior', async () => {
    const script = `let s='';process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>{const e=JSON.parse(s.trim());process.stdout.write(JSON.stringify({event:'result',result:{status:'SUCCESS',response:String(e.message.content.length)}})+'\\r\\n')})`;
    const prompt = 'x'.repeat(150 * 1024);
    const r = await executeAgyStdin(process.execPath, prompt, ['-e', script], { timeoutMinutes: 1 });
    check('no antepone flags al wrapper', r.success === true, JSON.stringify(r));
    check('entrega completo un prompt mayor a 128 KiB', r.data.response === String(prompt.length), r.data.response);
    check('acepta NDJSON con CRLF', r.data.response.length > 0);
    const ultimos = flagsQuitados[flagsQuitados.length - 1] || [];
    check('BE-185: antepone los formatos stream-json siempre', ultimos.join(' ').includes('--input-format stream-json --output-format stream-json'), JSON.stringify(ultimos));
  });

  await group('BE-049: corte por --print-timeout (exit 0 + SUCCESS + aviso en stderr)', async () => {
    const cid = 'cid-corte';
    const parcial = 'mitad de la respuesta que menciona quota';
    const eventos = [
      { event: 'init', conversation_id: cid, init: {} },
      { event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: parcial } }
    ];
    const conAviso = (script) => `${script}; process.stderr.write('[agy] print timeout after 8s with turn in progress; returning partial output\\n');`;

    const s = await executeAgyStreaming(process.execPath, ['-e', conAviso(scriptQueImprime(eventos)), '--', '--output-format', 'ignorado-por-node'], { timeoutMinutes: 1 });
    check('streaming: success false', s.success === false, JSON.stringify(s));
    check('streaming: parcial true', s.parcial === true);
    check('streaming: el parcial queda en data.response', s.data && s.data.response === parcial);
    check('streaming: conversation_id conservado', s.data && s.data.conversation_id === cid);
    check('streaming: el error nombra el límite y el hilo', /8s/.test(s.error) && s.error.includes(cid), s.error);
    check('streaming: el error NO lleva el parcial (esErrorDeCuota)', !s.error.includes(parcial) && !/quota/i.test(s.error), s.error);

    // executeAgyStdin: stdin cerrado, luego imprime; sin agregar formatos (el wrapper es node).
    const scriptStdin = conAviso(`process.stdin.resume();process.stdin.on('end',()=>{${eventos.map(e => `console.log(${JSON.stringify(JSON.stringify(e))})`).join(';')}})`);
    const d = await executeAgyStdin(process.execPath, 'prompt', ['-e', scriptStdin], { timeoutMinutes: 1 });
    check('stdin: success false', d.success === false, JSON.stringify(d));
    check('stdin: parcial true', d.parcial === true);
    check('stdin: el error trae la respuesta parcial', /--- Partial response ---/.test(d.error) && d.error.includes(parcial), d.error);
    check('stdin: data.conversation_id conservado', d.data && d.data.conversation_id === cid);

    const control = await executeAgyStreaming(process.execPath, ['-e', scriptQueImprime(eventos), '--', '--output-format', 'ignorado-por-node'], { timeoutMinutes: 1 });
    check('control: sin el aviso sigue siendo éxito', control.success === true && !control.parcial, JSON.stringify(control));
  });

  await group('BE-049: corte por --print-timeout de agy 1.5.0 (exit 3 + ERROR + finished_reason, sin stderr)', async () => {
    const cid = 'cid-corte-v15';
    const parcial = 'mitad de la respuesta que menciona quota';
    const aviso = 'print timeout after 8s with the turn still in progress; the response is partial';
    const eventos = [
      { event: 'init', conversation_id: cid, init: {} },
      { event: 'result', result: { conversation_id: cid, status: 'ERROR', response: parcial, error: aviso, finished_reason: 'print_timeout' } }
    ];
    const guion = (cuerpo) => `
      ${cuerpo}
      const datos = ${JSON.stringify(eventos)}.map((e) => JSON.stringify(e)).join('\\n') + '\\n';
      process.stdout.write(datos, () => process.exit(3));
    `;

    const s = await executeAgyStreaming(process.execPath, ['-e', guion(''), '--', '--output-format', 'ignorado-por-node'], { timeoutMinutes: 1 });
    check('streaming v15: success false', s.success === false, JSON.stringify(s));
    check('streaming v15: parcial true', s.parcial === true);
    check('streaming v15: el parcial queda en data.response', s.data && s.data.response === parcial);
    check('streaming v15: conversation_id conservado', s.data && s.data.conversation_id === cid);
    check('streaming v15: el error nombra el límite y el hilo', /8s/.test(s.error) && s.error.includes(cid), s.error);
    check('streaming v15: el error NO lleva el parcial (esErrorDeCuota)', !s.error.includes(parcial) && !/quota/i.test(s.error), s.error);

    const scriptStdin = guion('process.stdin.resume(); process.stdin.on("end", () => {');
    const scriptStdinCerrado = `${scriptStdin}\n    });`;
    const d = await executeAgyStdin(process.execPath, 'prompt', ['-e', scriptStdinCerrado], { timeoutMinutes: 1 });
    check('stdin v15: success false', d.success === false, JSON.stringify(d));
    check('stdin v15: parcial true', d.parcial === true);
    check('stdin v15: el error trae la respuesta parcial', /--- Partial response ---/.test(d.error) && d.error.includes(parcial), d.error);
    check('stdin v15: data.conversation_id conservado', d.data && d.data.conversation_id === cid);

    const eventosError = [
      { event: 'init', conversation_id: 'cid-error', init: {} },
      { event: 'result', result: { conversation_id: 'cid-error', status: 'ERROR', response: 'algo', error: 'modelo caído', finished_reason: 'error' } }
    ];
    const guionError = `
      const datos = ${JSON.stringify(eventosError)}.map((e) => JSON.stringify(e)).join('\\n') + '\\n';
      process.stdout.write(datos, () => process.exit(3));
    `;
    const e = await executeAgyStreaming(process.execPath, ['-e', guionError, '--', '--output-format', 'ignorado-por-node'], { timeoutMinutes: 1 });
    check('finished_reason error no es corte', e.success === false && !e.parcial, JSON.stringify(e));
    check('finished_reason error: error genérico', /Antigravity error/.test(e.error), e.error);
  });

  process.exit(report() ? 0 : 1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
