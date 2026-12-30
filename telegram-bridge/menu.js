/**
 * FEAT-269 S3 — El menú de «/» de cada bot.
 *
 * Una lista para el general y otra para los de las almas: cada una nombra solo lo que ese bot atiende. Telegram pide
 * minúsculas, números y guion bajo en el nombre, y hasta 256 caracteres en la descripción.
 */

const DEL_ALMA = Object.freeze([
  ['charla', 'Seguir la charla; «/charla nuevo» empieza un hilo limpio'],
  ['alma', 'Lo que recuerda, y cómo borrarlo'],
  ['pendientes', 'Sus pendientes y sus avisos'],
  ['cancel', 'Cortar la charla en curso y sus imágenes'],
  ['otra', 'Respondiendo a una imagen: otra versión'],
  ['variar', 'Respondiendo a una imagen: una parecida'],
  ['help', 'Qué puede hacer este bot']
]);

// FEAT-275 — En un grupo, un alma solo atiende la mesa.
const DE_LA_MESA = Object.freeze([
  ['mesa', 'Abrir la mesa: «si» y el usuario de cada otra alma; «no» la levanta'],
  ['charla', 'Hablarle a esta alma en la mesa']
]);

const DEL_GENERAL = Object.freeze([
  ['plan', 'Planear una tarea, sin tocar archivos'],
  ['run', 'Ejecutar una tarea que puede editar archivos'],
  ['resume', 'Seguir la sesión de trabajo actual'],
  ['proyecto', 'Elegir en qué proyecto corren las tareas'],
  ['claude', 'Abrir o manejar sesiones de Claude Code'],
  ['status', 'Proyecto, motores, sesión activa y permisos'],
  ['queue', 'Lo que está en curso y en cola'],
  ['cancel', 'Cortar lo que está en curso y vaciar las colas'],
  ['diff', 'Cambios sin commitear del workspace'],
  ['logs', 'Últimas líneas del log del daemon'],
  ['charla', 'Hablar con un alma'],
  ['alma', 'La memoria de un alma'],
  ['pendientes', 'Los pendientes y los avisos de las almas'],
  ['otra', 'Respondiendo a una imagen: otra versión'],
  ['variar', 'Respondiendo a una imagen: una parecida'],
  ['reset', 'Olvidar la sesión de trabajo actual'],
  ['help', 'Todos los comandos, con detalle']
]);

export function comandosDelMenu(vinculo) {
  return (vinculo?.tipo === 'alma' ? DEL_ALMA : DEL_GENERAL).map(([command, description]) => ({ command, description }));
}

/** Publica el menú. Nunca lanza: sin menú el bot atiende igual. */
export async function publicarMenu(api, vinculo, { avisar = () => {} } = {}) {
  try {
    await api.setMyCommands(comandosDelMenu(vinculo), { scope: { type: 'all_private_chats' } });
    if (vinculo?.tipo === 'alma') await api.setMyCommands(DE_LA_MESA.map(([command, description]) => ({ command, description })), { scope: { type: 'all_group_chats' } });
    return true;
  } catch (err) {
    try { avisar(err); } catch {}
    return false;
  }
}
