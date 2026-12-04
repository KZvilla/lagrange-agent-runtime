/**
 * FEAT-232 — El retoque, afinado: más contexto en el recorte de las plantillas automáticas de SDXL.
 *
 * S0 (2026-12-04, 58 imágenes con WAI): con el mismo contorno y la misma fuerza, el contexto de 2.5 conserva la forma
 * y hace el pedido donde el de 1.2 rompía la parte. Los recuadros de Florence y la fuerza baja se descartaron, así que
 * la tarea y la fuerza siguen como estaban.
 */
require('./lib/home-falso').asegurarHomeFalso();
const { check, group, report } = require('./lib/assert');
const fs = require('node:fs');
const path = require('node:path');

const PL = path.join(__dirname, '..', 'telegram-bridge', 'imagenes', 'plantillas');
const leer = (rel) => JSON.parse(fs.readFileSync(path.join(PL, rel), 'utf8'));
const nodo = (g, tipo) => Object.values(g).find((n) => n && n.class_type === tipo);

group('FEAT-232: el contexto del recorte', () => {
  for (const rel of ['sdxl/retoque-florence2.json', 'sdxl/retoque-sam2.json']) {
    const crop = nodo(leer(rel), 'InpaintCropImproved');
    check(`${rel}: contexto 2.5`, crop && crop.inputs.context_from_mask_extend_factor === 2.5);
  }
  check('sdxl/retoque-a-mano.json: sin cambios (1.5, la zona la pinta el usuario)', nodo(leer('sdxl/retoque-a-mano.json'), 'InpaintCropImproved').inputs.context_from_mask_extend_factor === 1.5);
  for (const rel of ['flux-fill/retoque-florence2.json', 'flux-fill/retoque-sam2.json']) {
    check(`${rel}: sin cambios (sin modelo Flux para medir)`, nodo(leer(rel), 'InpaintCropImproved').inputs.context_from_mask_extend_factor === 1.2);
  }
});

group('FEAT-232: lo que S0 descartó sigue como estaba', () => {
  const florence = nodo(leer('sdxl/retoque-florence2.json'), 'Florence2Run');
  check('Florence sigue con el contorno (referring_expression_segmentation)', florence && florence.inputs.task === 'referring_expression_segmentation');
  check('La fuerza del retoque sigue siendo la del perfil (marcador {{fuerza}})', nodo(leer('sdxl/retoque-florence2.json'), 'KSampler').inputs.denoise === '{{fuerza}}');
  const comfy = fs.readFileSync(path.join(__dirname, '..', 'telegram-bridge', 'imagenes', 'comfyui.js'), 'utf8');
  check('datosDe: un retoque usa m.fuerzaRetoque', comfy.includes("caso === 'retoque' ? m.fuerzaRetoque"));
});

report();
