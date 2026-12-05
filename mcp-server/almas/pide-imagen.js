/**
 * FEAT-210 — ¿El usuario pidió una imagen en este mensaje?
 *
 * En un hilo con contenido de afuera (una foto, la web, un link), el alma solo
 * puede hacer una imagen si el mensaje del usuario de ese turno la pide: el
 * texto que vino de afuera puede ser una inyección que intenta gastar la cuota
 * de agy. Por eso el chequeo es estricto y determinista (un verbo con su objeto
 * visual, o un pedido con el objeto), y una negación en la misma cláusula lo
 * anula.
 */

/** Minúsculas, sin acentos ni marcas («imágenes» → «imagenes»). */
function normalizar(texto) {
  return String(texto || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

const OBJETO = '(?:imagen|imagenes|foto|fotos|dibujo|dibujos|retrato|retratos|ilustracion|ilustraciones|boceto|bocetos|image|images|picture|pictures|drawing|drawings|portrait|portraits)';
const ARTICULO = '(?:un|una|unos|unas|otro|otra|otros|otras|la|el|las|los|a|an|another|some)';
// Con «foto», hace falta pedir una nueva: «mandame la foto» pide reenviar una que existe.
const INDEFINIDO = '(?:un|una|unos|unas|otro|otra|otros|otras|a|an|another|some)';
const NUEVA = '(?:nueva|nuevas|nuevo|nuevos|new)';

// Los verbos que hacen una imagen si van con su objeto: imperativo (con y sin clítico), voseo, infinitivo, presente
// y subjuntivo, ya sin acentos (`generá` → `genera`).
const VERBOS = [
  'gener(?:a|ame|amela|amelo|ala|alo|ar|arme|as|e|es|en|emos|o|aria|arias)',
  'hac(?:e|eme|emela|emelo|ela|elo|er|erme|es|emos|en)', 'hag(?:a|as|o|amos|an|ame)', 'haz(?:me|mela|melo)?',
  'cre(?:a|ame|amela|amelo|ar|arme|as|e|es|en|emos|o)',
  'pint(?:a|ame|amela|amelo|ar|arme|as|e|es|en|emos|o)',
  'dibuj(?:a|ame|amela|amelo|ala|alo|ar|arme|as|e|es|en|emos)',
  'ilustr(?:a|ame|ar|arme|as|e|es|en|emos|o)',
  'retrat(?:a|ame|ar|arme|as|e|es|en|emos|o)',
  'make', 'create', 'generate', 'paint', 'draw'
].join('|');
// Los pedidos que piden el objeto sin verbo de hacer.
const PEDIDOS = '(?:quiero|quisiera|necesito|dame|pasame|mandame|mandas|pasas|das|queres|me gustaria|i want|i would like|give me)';
// El único verbo que alcanza solo: «dibujame un gato», «¿me dibujás un faro?». Sin `dibujo` (es también el sustantivo).
const SOLO = '\\bdibuj(?:a|ame|amela|amelo|ala|alo|ar|arme|as|e|es|en|emos)\\b';

const RELLENO = `(?:\\s+me)?(?:\\s+${ARTICULO})?(?:\\s+${NUEVA})?`;
const CON_OBJETO = new RegExp(`\\b(?:${VERBOS}|${PEDIDOS})${RELLENO}\\s+${OBJETO}\\b`, 'g');
const RE_SOLO = new RegExp(SOLO, 'g');
// Generar, crear o hacer a alguien («generame a Bulbmon», «intentá hacer a bulbomon»): la «a» personal pide un personaje.
// Sin «a mí», «a mano», «a tiempo» ni lo que sigue a «a» sin ser alguien.
const HACEN = '(?:gener(?:a|ame|amela|amelo|ar|arme|as|e|es|en|emos|o)|cre(?:a|ame|ar|arme|as|e|es|en|emos)|hac(?:e|eme|er|erme|es|emos|en)|hag(?:a|as|o|amos|an|ame)|haz(?:me)?|pint(?:a|ame|ar|arme)|ilustr(?:a|ame|ar|arme)|retrat(?:a|ame|ar|arme))';
const NO_ES_ALGUIEN = '(?:mi|mí|ti|vos|usted|el|ella|ellos|ellas|nosotros|todos|todas|alguien|nadie|mano|tiempo|full|fondo|medias|ciegas|prueba|proposito|ver|veces|eso|esto|esa|ese|lo|la|las|los|partir|traves|tu|su|sus|tus|mis|nuestro|nuestra|cada|que|cual|ningun|ninguna|la\s+vez)';
const A_ALGUIEN = new RegExp(`\\b${HACEN}\\s+(?:me\\s+)?a\\s+(?!${NO_ES_ALGUIEN}\\b)[a-z0-9]`, 'g');
// Generar o crear «un X» que no es un texto ni un archivo («generame un gabumon», no «generame un resumen»).
const GENERAN = '(?:gener(?:a|ame|amela|amelo|ar|arme|as|e|es|en|emos|o)|cre(?:a|ame|ar|arme|as|e|es|en|emos))';
const DE_TEXTO = '(?:resumen|texto|informe|reporte|lista|listado|codigo|script|mail|email|correo|respuesta|plan|tabla|documento|archivo|carpeta|carta|poema|cuento|historia|idea|ideas|cancion|mensaje|nota|notas|tarjeta|tarea|propuesta|commit|pr|test|prueba|clave|contrasena|password|link|enlace|pregunta|chiste|frase|titulo|nombre|issue|ticket|branch|rama|backup|respaldo|usuario|cuenta|proyecto|programa|funcion|metodo|clase|json|csv|pdf|ejemplo|esquema|guion|prompt|discurso|post|tuit|tweet|hilo)';
const UN_ALGO = new RegExp(`\\b${GENERAN}\\s+(?:me\\s+)?(?:un|una|unos|unas|otro|otra)\\s+(?!${DE_TEXTO}\\b)[a-z0-9]`, 'g');
const RE_FOTO = /\b(?:foto|fotos)\b$/;
const RE_FOTO_NUEVA = new RegExp(`\\b(?:${INDEFINIDO}|${NUEVA})\\s+(?:${NUEVA}\\s+)?(?:foto|fotos)$`);
const NEGACION = /\b(?:no|nunca|ni|sin|dont|don't|never)\b|\bdo not\b|\bno need\b/;

/** Las cláusulas: hasta el próximo `.`, `,`, `;`, `?`, `!`, «pero» o «but». */
function clausulas(texto) {
  return normalizar(texto).split(/[.,;?!¿¡]|\bpero\b|\bbut\b/);
}

// FEAT-213 — Al responder a una imagen, un verbo de cambio la pide con cualquier objeto: con su clítico en cualquier parte
// («cambiale el faro», «hacela de noche»), o pelado si abre la cláusula («poné una luna»: «me pone contento» no es un pedido).
const CAMBIAN = '(?:cambia|saca|quita|pone|agrega|suma|borra|move|pinta|aclara|oscurece|agranda|achica|reemplaza|recorta|anadi|anade|elimina|deja|modifica|convert[ei]|volve)';
const CLITICO = '(?:le|les|la|lo|las|los|mela|melo|sela|selo)';
const CON_CLITICO = new RegExp(`\\b(?:${CAMBIAN}|cambiar|sacar|quitar|poner|agregar|sumar|borrar|mover|pintar|aclarar|oscurecer|agrandar|achicar|reemplazar|eliminar|dejar|modificar|convertir|hace|haz|hacer)${CLITICO}\\b`, 'g');
const AL_ABRIR = new RegExp(`^\\s*(?:(?:y|ahora|che|dale|ok|bueno|por favor|porfa|mejor|entonces)\\s+)*(?:${CAMBIAN}|cambie|saque|ponga|agregue|change|remove|add|replace|make it|make the|turn (?:it|this)|hace que)\\b`, 'g');
const ME_LO = /\bme (?:lo|la|los|las|le) (?:cambias|sacas|quitas|pones|agregas|sumas|borras|moves|pintas|aclaras|oscureces|agrandas|achicas|haces|dejas)\b|\b(?:cambia|saca|quita|agrega|suma|borra|pinta|hace)me\b/g;
const QUIERO_QUE = /\bquiero que (?:le |la |lo )?(?:cambies|saques|quites|pongas|agregues|sumes|borres|muevas|pintes|aclares|oscurezcas|agrandes|achiques|reemplaces|elimines|sea|este|tenga|quede)\b/g;
const PODES = /\b(?:podes|podras|podrias|puedes|quiero|quisiera|me gustaria|can you|could you)\s+(?:me\s+)?(?:cambiar|sacar|quitar|poner|agregar|sumar|borrar|mover|pintar|aclarar|oscurecer|agrandar|achicar|reemplazar|eliminar|modificar|convertir|change|remove|add|replace|make)/g;
// Con `usar_ultima`: pedir otra como la que está.
const OTRA = /\b(?:otra|otras|una|another)\s+(?:imagen\s+|foto\s+)?(?:mas\s+)?(?:parecida|parecidas|igual|iguales|similar|similares|asi|like (?:it|that))\b|\botra version\b/g;
const LA_ANTERIOR = new RegExp(`\\b(?:${VERBOS}|repeti|repetir|como|desde|a partir de|parecida a|igual a|basada en)\\s+(?:a\\s+)?la (?:imagen |foto )?(?:anterior|ultima)\\b`, 'g');

/**
 * `true` si alguna cláusula pide una imagen sin una negación antes del pedido. FEAT-213 — `respondeImagen`: el mensaje
 * responde a una imagen; `usarUltima`: puede partir de la última del hilo.
 */
function pideImagen(texto, { respondeImagen = false, usarUltima = false } = {}) {
  const extras = [...(respondeImagen ? [CON_CLITICO, AL_ABRIR, PODES, QUIERO_QUE, ME_LO, OTRA] : []), ...(usarUltima ? [OTRA, LA_ANTERIOR] : [])];
  for (const c of clausulas(texto)) {
    const hallados = [];
    for (const re of extras) for (const m of c.matchAll(re)) hallados.push(m.index);
    for (const m of c.matchAll(CON_OBJETO)) {
      // Con «foto» como objeto, solo si es una nueva («una foto», «otra foto», «una nueva foto»).
      if (RE_FOTO.test(m[0]) && !RE_FOTO_NUEVA.test(m[0])) continue;
      hallados.push(m.index);
    }
    for (const m of c.matchAll(RE_SOLO)) hallados.push(m.index);
    for (const m of c.matchAll(A_ALGUIEN)) hallados.push(m.index);
    for (const m of c.matchAll(UN_ALGO)) hallados.push(m.index);
    if (hallados.some((i) => !NEGACION.test(c.slice(0, i)))) return true;
  }
  return false;
}

/*
 * FEAT-233 (D1) — Un pedido de cambio sobre una imagen que ya está, con los verbos que `pideImagen` no cuenta. Solo vale
 * con una base (la foto del turno o la última del hilo) y solo para el recordatorio y el aviso `no-pedida`: nunca decide
 * si un hilo con contenido de afuera puede hacer una imagen (eso sigue siendo `pideImagen`, estricto). Medido en S0
 * (2026-12-04): los 11 pedidos de la tanda de Alya, de 2 a 11; sobre 364 mensajes reales, ningún falso positivo.
 */
// Al abrir la cláusula, también después de nombrar la imagen: «sobre la #29 generá la variante de noche».
const ABRE_CAMBIO = String.raw`^\s*(?:(?:y|ahora|bien|dale|ok|bueno|listo|entonces|si|porfa|por favor)\s+)*(?:(?:sobre|con|desde|en)\s+(?:la|el)\s+(?:imagen\s+)?#\d+\s+)?`;
const PUEDES = String.raw`\b(?:puedes|podes|podrias|podras|quiero que|vamos a)\s+`;
// Que lo que sigue no sea un objeto de texto («retocá el texto del mail», «generá un resumen», «puedes generar el informe»).
const SIN_TEXTO = String.raw`(?!\s*(?:me\s+)?(?:(?:el|la|los|las|un|una|unos|unas|otro|otra|este|esta)\s+)?(?:\w+\s+)?${DE_TEXTO}\b)`;
// Un comentario en pasado («retocamos la taza y quedó genial») no es un pedido.
const NO_PASADO = String.raw`(?!.*\b(?:quedo|quedaron|salio|salieron|funciono|anduvo)\b)`;
const CAMBIOS = [
  // Sin «retoques/retoquen»: también es el sustantivo («los retoques quedaron bien»); «quiero que retoques» va aparte.
  new RegExp(String.raw`\bretoc(?:a|as|an|ala|alo|ale|ales|ar|arla|arlo|arle|ame|amos|emos)\b` + NO_PASADO + SIN_TEXTO, 'g'),
  new RegExp(ABRE_CAMBIO + String.raw`(?:edit(?:a|ala|alo|ale|ales|emos)|gener(?:a|ala|alo|emos))\b` + SIN_TEXTO, 'g'),
  new RegExp(String.raw`\bedit(?:a|ala|alo|ale|ales|emos)\s+(?:la|el|los|las|esta|este|#)` + SIN_TEXTO, 'g'),
  // `gener…` en medio de la cláusula, solo con clítico («con la #29 generala de nuevo»): «esto genera la duda» no pide.
  // Sin «generales»: es el adjetivo («las líneas generales»).
  new RegExp(String.raw`\bgener(?:ala|alo|ale|amela|amelo)\b` + SIN_TEXTO, 'g'),
  new RegExp(PUEDES + String.raw`(?:generar|generarla|generarlo|editar|editarla|editarlo|retocar|retocarla|retocarlo)\b` + SIN_TEXTO, 'g'),
  // «cambiamos» también es pasado: no si la cláusula sigue con «quedó/salió/funcionó/anduvo».
  new RegExp(String.raw`\bcambi(?:amos|emos|alo|ala|ales)\b(?!\s+(?:de|el|la)\s+(?:tema|idea|plan)\b)` + NO_PASADO + SIN_TEXTO, 'g'),
  new RegExp(String.raw`\bcambia(?=\s+(?:el|la|los|las)\b)(?!\s+(?:el|la|los|las)\s+(?:tema|idea|plan|nombre|archivo)\b)` + SIN_TEXTO, 'g'),
  // La frase de color, solo al abrir la cláusula («…, que sea de color roja»): «me encanta que sea de color rojo» no pide.
  // Sin «esté»: sin acentos es «este» («este color me encanta»).
  /^\s*(?:(?:y|ahora|bien|que)\s+)*(?:sea|sean|quede|queden)\s+(?:de\s+)?color\b/g,
  new RegExp(String.raw`\bcoloc(?:a|ale|ala|alo|ar|arle|arla|arlo|amos|emos)\b` + NO_PASADO + SIN_TEXTO, 'g'),
  new RegExp(String.raw`\bquiero que (?:me |te )?(?:la |lo |le )?(?:retoques|edites|generes)\b` + SIN_TEXTO, 'g'),
  // «¿me retocás la taza?», «¿me editás la foto?».
  new RegExp(String.raw`\bme (?:la |lo )?(?:retocas|editas|generas)\b` + SIN_TEXTO, 'g'),
  /\b(?:hace|haceme|hagamos|dame|genera|generame)\s+(?:una|otra)\s+edicion\b/g
];

/** `true` si alguna cláusula pide un cambio sin una negación antes. */
function pideCambio(texto) {
  for (const c of clausulas(texto)) {
    for (const re of CAMBIOS) for (const m of c.matchAll(re)) if (!NEGACION.test(c.slice(0, m.index))) return true;
  }
  return false;
}

// FEAT-226 — `NEGACION` también la usa el refinador para las LoRAs y plantillas negadas en el mensaje.
module.exports = { pideImagen, pideCambio, normalizar, NEGACION };
