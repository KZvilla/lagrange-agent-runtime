/** Lo que se muestra de cada evento `stream-json` de agy (`motores/antigravity/eventos.js`). */
const { check, group, report } = require('./lib/assert');
const { interpretarEvento } = require('../mcp-server/motores/antigravity/eventos.js');

/**
 * Secuencia REAL capturada de `agy` v1.1.28 el 2026-09-09
 * (`agy -p "cuenta del 1 al 5..." --output-format stream-json --mode plan`).
 * Se guarda literal a propósito: el demo con el que se validó FEAT-013
 * emitía un delta prolijo por "pensamiento" y por eso escondió que la prosa
 * viene partida A MITAD DE PALABRA. Los tests se hacen contra esto, no
 * contra datos inventados que quedan lindos.
 */
const CAPTURA_REAL = [
  { event: 'step_update', step_update: { step_index: 0, state: 'DONE', step_type: 'user_input' } },
  { event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response', duration_seconds: 2.59, usage: { total_tokens: 18406 } } },
  { event: 'step_update', step_update: { step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'write_to_file', tool_info: { name: 'write_to_file', parameters: { TargetFile: 'C:\\brain\\plan_conteo.md' } } } },
  { event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'write_to_file', duration_seconds: 0.035, tool_info: { name: 'write_to_file', parameters: { TargetFile: 'C:\\brain\\plan_conteo.md' } } } },
  { event: 'step_update', step_update: { step_index: 3, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'He creado el plan' } },
  { event: 'step_update', step_update: { step_index: 3, state: 'ACTIVE', step_type: 'agent_response', text_delta: ' de implementación en e' } },
  { event: 'step_update', step_update: { step_index: 3, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'l artefacto [plan_conteo' } },
  { event: 'step_update', step_update: { step_index: 3, state: 'ACTIVE', step_type: 'agent_response', text_delta: '.md](file:///C:/brain/' } },
  { event: 'step_update', step_update: { step_index: 3, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'plan_conteo.md).\n\nPor favor, revisa el plan.' } }
].map(e => JSON.stringify(e));

async function main() {
  await group('interpretarEvento — la captura real de agy (FEAT-014)', () => {
    const eventos = CAPTURA_REAL.map(interpretarEvento);

    check('el eco del prompt (user_input) no se muestra', eventos[0] === null);
    check('un agent_response que cierra en DONE sin texto tampoco (paso de "pensamiento")', eventos[1] === null);

    check('el paso `tool` ACTIVE sí se muestra — antes se descartaba entero',
      eventos[2] && eventos[2].tipo === 'tool', JSON.stringify(eventos[2]));
    check('resume la herramienta con su parámetro', /write_to_file → .*plan_conteo\.md/.test(eventos[2].texto), eventos[2].texto);
    check('el DONE de la misma herramienta no repite la línea', eventos[3] === null);

    const prosa = eventos.slice(4);
    check('los 5 deltas salen TODOS, sin retener ninguno', prosa.every(e => e && e.tipo === 'prosa'), JSON.stringify(prosa));
    check('todos comparten el mismo stepIndex (la clave para unirlos al pintar)',
      prosa.every(e => e.stepIndex === 3), JSON.stringify(prosa.map(e => e.stepIndex)));

    // Lo que importa: concatenados dan la frase entera, sin palabras partidas.
    const unido = prosa.map(e => e.texto).join('');
    check('concatenados reconstruyen el texto original',
      unido.startsWith('He creado el plan de implementación en el artefacto'), unido);
    check('no se pierde el final', /Por favor, revisa el plan\.$/.test(unido), unido);
    check('conserva los saltos de línea (no los aplasta como la CLI)', unido.includes('\n\n'));
  });

  await group('interpretarEvento — un paso sin DONE se muestra igual (regresión del plan rechazado)', () => {
    // El plan original acumulaba hasta el `DONE` del paso. Si a un subagente
    // lo matan (FEAT-012), ese DONE nunca llega: todo lo acumulado se habría
    // perdido. Acá se comprueba que un paso truncado a mitad igual entrega
    // todo lo que alcanzó a llegar.
    const truncado = CAPTURA_REAL.slice(4, 7).map(interpretarEvento);
    check('los 3 deltas del paso inconcluso se entregan', truncado.every(e => e && e.tipo === 'prosa'));
    check('con su texto completo hasta donde llegó',
      truncado.map(e => e.texto).join('') === 'He creado el plan de implementación en el artefacto [plan_conteo',
      truncado.map(e => e.texto).join(''));
  });

  await group('interpretarEvento — herramientas con formas de parámetro distintas', () => {
    const conCommandLine = interpretarEvento(JSON.stringify({
      event: 'step_update',
      step_update: { step_index: 5, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { parameters: { CommandLine: 'npm test' } } }
    }));
    check('run_command usa su propio parámetro, no TargetFile', /run_command → npm test/.test(conCommandLine.texto), conCommandLine.texto);

    const desconocida = interpretarEvento(JSON.stringify({
      event: 'step_update',
      step_update: { step_index: 6, state: 'ACTIVE', step_type: 'tool', tool_name: 'herramienta_nueva', tool_info: { parameters: { ParametroRaro: 'x' } } }
    }));
    check('una herramienta desconocida degrada al nombre solo, nunca a "undefined"',
      desconocida.texto === 'herramienta_nueva', desconocida.texto);

    const payload = interpretarEvento(JSON.stringify({
      event: 'step_update',
      step_update: { step_index: 7, state: 'ACTIVE', step_type: 'tool', tool_name: 'write_to_file', tool_info: { parameters: { TargetFile: 'a.js', CodeContent: 'x'.repeat(50000) } } }
    }));
    check('no vuelca el payload de kilobytes', payload.texto.length < 200, `largo = ${payload.texto.length}`);
    check('pero sí muestra el archivo', /a\.js/.test(payload.texto), payload.texto);

    const rutaLarga = interpretarEvento(JSON.stringify({
      event: 'step_update',
      step_update: { step_index: 8, state: 'ACTIVE', step_type: 'tool', tool_name: 'view_file', tool_info: { parameters: { AbsolutePath: '/muy/'.repeat(80) + 'final.js' } } }
    }));
    check('trunca un parámetro largo con elipsis', rutaLarga.texto.length < 200 && rutaLarga.texto.includes('…'), rutaLarga.texto);
  });

  await group('interpretarEvento — resiliencia (no tira excepción)', () => {
    check('JSON corrupto', interpretarEvento('{no es json').tipo === 'raro');
    check('un evento desconocido', interpretarEvento(JSON.stringify({ event: 'nuevo' })).tipo === 'raro');
    check('sin campo event', interpretarEvento('{}').tipo === 'raro');
    check('el final, bien y mal', interpretarEvento(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', duration_seconds: 2 } })).tipo === 'fin-ok'
      && interpretarEvento(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'x' } })).tipo === 'fin-error');
  });

  process.exit(report() ? 0 : 1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
