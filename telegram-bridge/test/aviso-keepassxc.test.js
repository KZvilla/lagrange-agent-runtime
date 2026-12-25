/**
 * FEAT-277 — El aviso por Telegram de los bots de almas que esperan a KeePassXC: uno solo, por el bot general, y se apaga.
 */
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { crearEntorno, FAKE_TOKEN, BOT_ID_PRUEBA } from './harness.js';

crearEntorno();
process.env.TELEGRAM_BOT_TOKEN = FAKE_TOKEN;
process.env.ALLOWED_USER_IDS = '555';
delete process.env.TELEGRAM_NOTIFY_CHAT_ID;
const { createBot, avisarBotsQueEsperan } = await import('../bot.js');

const x = (nombre, codigo) => ({ nombre, codigo, motivo: 'm', desde: 1 });
const mandados = [];
const responder = async (ctx, texto) => { mandados.push({ chat: ctx.chat.id, texto }); };
createBot({ token: FAKE_TOKEN, allowedUserIds: new Set(['555']) });

assert.strictEqual(avisarBotsQueEsperan({ esperando: [], config: {}, responder }), false);
assert.strictEqual(avisarBotsQueEsperan({ esperando: [x('rom', 'timeout')], config: {}, responder }), false, 'no hay nada que el usuario pueda hacer');
assert.strictEqual(avisarBotsQueEsperan({ esperando: [x('rom', 'bloqueada')], config: { telegramAvisoKeepassxc: false }, responder }), false, 'apagado');
assert.strictEqual(mandados.length, 0);
assert.strictEqual(avisarBotsQueEsperan({ esperando: [x('rom', 'bloqueada'), x('ram', 'bloqueada')], config: null, responder }), true, 'sin configuración rige prendido');
assert.strictEqual(mandados.length, 1, 'un mensaje, aunque esperen dos');
assert.strictEqual(mandados[0].chat, 555);
assert(/rom y ram esperan a KeePassXC, que está bloqueado/i.test(mandados[0].texto), mandados[0].texto);
assert.strictEqual(avisarBotsQueEsperan({ esperando: [x('rom', 'bloqueada')], config: {}, responder: async () => { throw new Error('sin red'); } }), true, 'un fallo al mandar no rompe nada');
const fuente = fs.readFileSync(path.join(import.meta.dirname, '..', 'bot.js'), 'utf8');
assert.strictEqual(fuente.split('avisarBotsQueEsperan').length - 1, 2, 'la función y una sola llamada');
assert(/setTimeout\(avisarBotsQueEsperan, AVISO_DE_ESPERAS_MS\)\.unref\(\);/.test(fuente) && fuente.includes('AVISO_DE_ESPERAS_MS = 60_000;'));
console.log('✔ Test 277b: el aviso de los bots que esperan a KeePassXC, uno por arranque y apagable');
process.exit(0);
