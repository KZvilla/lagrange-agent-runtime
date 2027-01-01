# Image Models

Since 2.19.0 the image a Soul asks for ([[Souls]]) is made according to the model you use: how its prompt is written,
its steps and sampler, its sizes and its workflow. Everything here is in Ajustes → Imágenes (Lagrange Desktop) and in
the `imagenes` section of the global config. Every option has a switch.

## The four cases

The refiner (a separate, Soul-blind model) picks the case from what was asked. If that case is off or cannot run now,
it is lowered to the next one; the turn says both.

| Case | What it does | Needs |
|---|---|---|
| `nueva` | an image from scratch | — |
| `variacion` | another image based on the photo | the photo |
| `retoque` | changes one part of the photo, the rest stays | the photo, the part («the hat») and third-party nodes |
| `edicion` | changes the photo with an instruction | the photo and an editing model (`comfyui.modelo_edicion`) |

The order down is `edicion` → `retoque` → `variacion` → `nueva`. It never goes up. agy only makes `nueva`: if ComfyUI
is missing the model or a node, `nueva` still goes to agy when agy is in the order.

## Profiles

A profile says how a family of models is used: the prompt rules the refiner receives, the sampling, the sizes, how the
file is loaded and which cases it can do.

| Profile | For | Loads | Prompt | Starting point |
|---|---|---|---|---|
| `sdxl` | SDXL base and derivatives | checkpoint | tags, weights, negative | 30 steps, CFG 7, `dpmpp_2m` + `karras` |
| `sdxl-rapido` | Lightning, Turbo, Hyper | checkpoint | short tags | 6 steps, CFG 1.5, `euler` + `sgm_uniform` |
| `flux` | Flux.1 in separate files | UNET + two CLIPs + VAE | plain English, no negative | 25 steps, guidance 3.5, `euler` + `simple` |
| `flux-fp8` | Flux.1 as one fp8 checkpoint | checkpoint | same as `flux` | same as `flux` |
| `flux-fill` | Flux.1 Fill (`retoque`) | UNET + two CLIPs + VAE | what goes inside the zone | 25 steps, guidance 30 |
| `flux-kontext` | Flux.1 Kontext (`edicion`) | UNET + two CLIPs + VAE | one instruction | 25 steps, guidance 2.5 |
| `anima` | Anima Turbo (anime, 3.6.0) | UNET + one text encoder + VAE | a few tags, then sentences (`mixto`), no negative | 8 steps, CFG 1, `euler` + `simple` |

- **Which profile a model uses:** the one you assigned (`comfyui.perfil_de`); if not, the folder where ComfyUI lists
  the file; if ComfyUI cannot be asked, its name.
- **Your own profiles** (`perfiles_propios`, up to 20) are stored whole: what you save is what is used. One with the id
  of a plugin profile replaces it; deleting it brings the plugin's back. A profile edited by hand that is not valid is
  ignored and listed in Ajustes.
- **The numbers are a starting point.** The distilled SDXL models want exactly the steps they were trained for: make a
  copy of `sdxl-rapido` with yours. For Flux schnell, copy `flux` with 4 steps.
- **Files the Flux profiles expect** in ComfyUI: `clip_l.safetensors`, `t5xxl_fp8_e4m3fn_scaled.safetensors` and
  `ae.safetensors`. Change them in a copy of the profile if yours have other names.
- **Anima** (3.6.0): an anime model of 2B parameters by CircleStone Labs, on Cosmos-Predict2. The profile is for the
  Turbo versions (`anima-turbo-v1.2.safetensors` in `diffusion_models`). It expects `qwen_3_06b_base.safetensors` in
  `text_encoders` and `qwen_image_vae.safetensors` (the Qwen-Image 1 VAE, not the 2.1 one) in `vae`. It does new
  images and variations; inpainting goes through «Qwen inside the crop», and editing through the edit model.
  - **The `mixto` prompt style:** the refiner writes a few tags (the count, the character with its series) and then at
    least two sentences. Naming the character matters: with sentences only, Anima draws a generic one. The system puts
    `masterpiece, best quality, score_7` in front and leaves the refiner's text as it is: it does not reorder it or drop
    repeated words.
  - **Safe mode in Anima** adds `safe` and removes the rating tags the refiner wrote, when they stand alone between
    commas, periods or line breaks. With CFG 1 there is no negative prompt, so the tag only softens: if the prompt asks
    for nudity, the image can still show it. Safe mode relies on the refiner not writing it.
  - **Artists** go as `@name`. Some bring their watermark (`@wlop`), and without a negative prompt it cannot be removed.
  - **License:** the weights are non-commercial; the images can be used commercially.
  - A name with `anima` as a word is recognised as Anima only if it is not loaded as a checkpoint: `animagine`, Anima
    Pencil XL and the like are SDXL.
- **Qwen-Image 2.1 with Turbo** (4.37.0): with the v0.2 (`omni-v0.2` in the file name) and the LoRA
  `chatrlabs-omni-turbo-v0.2-8step-fp32.safetensors` in `loras`, new images, edits, «Qwen inside the crop» and
  «Reparar defectos» run with 8 steps and CFG 1: on an RTX 3090 an edit takes about 12 s instead of 58.
  - `comfyui.qwen_turbo` is on by default; `false` goes back to the profile's 35 steps and CFG 5. Without the LoRA it
    also uses the profile's numbers, and Settings says so. The steps and the LoRA always go together.
  - **With Turbo there is no negative prompt:** CFG 1 ignores it. A profile with a fixed negative, or with a safe mode
    that adds one, runs without Turbo.
  - It takes one of the four LoRA slots. Do not add its file to your LoRA list: it is skipped there.
  - Your own workflows, and the ones the refiner picks, keep their steps. Other Qwen versions do not change.

## Your own workflows

A workflow of your own replaces the plugin's template **for one profile and one case** (`comfyui.flujos`): `nueva`,
`variacion` or `edicion`. A `retoque` with your own workflow is not supported yet.

1. Export it from ComfyUI in **API format**, as a `.json` of 2 MB at most on this machine. Paths under `deny_paths`,
   with `..` or on the network are rejected.
2. Put the markers where the values go. Always available: `{{prompt}}`, `{{negativo}}`, `{{semilla}}`, `{{ancho}}`,
   `{{alto}}`, `{{pasos}}`, `{{cfg}}`, `{{guia}}`, `{{sampler}}`, `{{scheduler}}`, `{{fuerza}}`, `{{modelo}}`,
   `{{unet}}`, `{{clip_1}}`, `{{clip_2}}` and `{{vae}}`. With a photo, `{{foto}}`; in `edicion`, `{{instruccion}}`.
3. `nueva` needs `{{prompt}}`; `variacion` also `{{foto}}`; `edicion` needs `{{foto}}` and `{{instruccion}}` or
   `{{prompt}}`.
4. It needs a `SaveImage`. With more than one, choose which.
5. Its loader has to match the profile: `CheckpointLoaderSimple` for a checkpoint, `UNETLoader` for a UNET. Any other
   loader (a GGUF one, for example) is not checked.

A marker the case does not provide stops the request before ComfyUI sees it, and the turn names it.

**LoRA slots:** next to `foo.json`, a `foo.ficha.json` declares up to four: `{ "loras": [{ "nodo": "11" }] }`. Node
`i` has to be a `LoraLoader` or `LoraLoaderModelOnly` with `lora_name` `{{lora_i}}` and its strengths
`{{lora_i_fuerza}}`.

## LoRAs

Each one has a file, a key, the families it works with and a strength. The refiner sees the keys and adds one only
when the request asks for that look, up to four. A slot that is not used is bypassed: nothing is loaded for it. Turn
all of them off with `comfyui.loras_activos`, or each with its box.

## Inpainting by text

`retoque` finds the part by its name, repaints it and puts it back. It needs custom nodes that **you** install in
ComfyUI; until then Ajustes lists which ones are missing and the case is lowered.

| For | Custom nodes |
|---|---|
| Mask with Florence-2 (`comfyui.mascara: "florence2"`, the default) | [ComfyUI-Florence2](https://github.com/kijai/ComfyUI-Florence2) |
| Mask with GroundingDINO + SAM 2 (`"sam2"`) | [ComfyUI-SAM2](https://github.com/neverbiasu/ComfyUI-SAM2) |
| Crop and stitch, with either | [ComfyUI-Inpaint-CropAndStitch](https://github.com/lquesada/ComfyUI-Inpaint-CropAndStitch) |

- Florence-2 needs its model (`microsoft/Florence-2-large`) in `ComfyUI\models\LLM\Florence-2-large`. The node tries to
  download it on the first run; with a recent `huggingface_hub`, get it yourself: `hf download
  microsoft/Florence-2-large --exclude pytorch_model.bin --local-dir <that folder>` (1.5 GB).
- **Which mask.** They complement each other. Measured on 2026-12-04 with WAI:
  - **Florence-2** (the default) gets a small, single object right (a hair ornament, a cup). When the part comes in
    two, it marks only one of them (one eye, one hand).
  - **SAM 2** marks every match and big parts (both eyes, both hands, a pair of wings). It misses small objects and
    can go past the edges (a leather jacket that also turns the skirt into leather).
- **Installing ComfyUI-SAM2 on a recent portable (Python 3.13).**
  - Its `requirements.txt` asks for `numpy<2`, which does not exist there. Do not install that file. Install the
    missing packages by name instead: `python_embeded\python.exe -s -m pip install addict yapf hydra-core iopath
    opencv-python timm`. numpy stays as it is.
  - Models: `models\sam2\sam2.1_hiera_base_plus.pt`, `models\grounding-dino\groundingdino_swint_ogc.pth` (with its
    `GroundingDINO_SwinT_OGC.cfg.py`) and `models\bert-base-uncased` (`config.json`, `model.safetensors`,
    `tokenizer.json`, `tokenizer_config.json`, `vocab.txt`). The node downloads them on the first run if they are
    missing.
  - **With transformers 5 the node fails to load GroundingDINO.** The error is `'BertModel' object has no attribute
    'get_extended_attention_mask'`. Until the node fixes it, add those two methods (`get_extended_attention_mask` and
    `invert_attention_mask`) to the wrapper in `local_groundingdino/models/GroundingDINO/bertwarper.py`. The math is
    the same: `(1 - mask) * finfo(dtype).min`, with the mask broadcast to 4 dimensions.
- **Context (3.4.0):** the automatic SDXL templates crop the part with 2.5 times its size around it (it was 1.2). The
  model sees enough of the image to keep the shape of what it repaints. With 1.2 it broke small parts (an ornament, a
  hand) and redrew an eye with a different shape.
- **Strength:** inpainting has its own (`fuerzaRetoque`, 0.9): with the 0.6 of a variation the part barely changes.
  Lower values (0.55, 0.75) do not change a color or a material either. Measured, and kept at 0.9.
- `comfyui.retoque` is `crop-stitch` (your main SDXL model), `fill` (Flux.1 Fill, in `comfyui.modelo_retoque`), `qwen` or
  `no`.
- **`qwen`, Qwen inside the crop (3.5.4, off by default):** the edit model (`comfyui.modelo_edicion`, Qwen-Image) edits
  only the cropped part and the stitch pastes back only what is inside the mask. Measured on the 2026-12-05 requests:
  the color went in 4 of 4 (SDXL: 3 of 10), nothing outside the mask changed and the image kept its size; removing,
  adding on top (glasses, a choker) and swapping for something of the same size also worked (7 of 8, SDXL 3 of 8). The
  crop is a fixed 768×768. With it on, the case classifier also sends «remove», «put on» and «swap for something of the
  same size» of one small part to inpainting; what needs more room (a cup into a wine glass), pairs (both gloves) and
  large parts still go to editing. With `crop-stitch`, a Qwen main model does not inpaint, as before.
- **The zone check:** the mask comes back at 256×256. If it marks less than 0.05 % of the photo, or more than 98 %, the
  image is not used and the turn says why. Florence-2 always marks something, even when the part is not in the photo, so
  for it the check only catches an empty or full mask; the refiner is told to choose inpainting only if the photo shows
  the part. Retrying then makes a variation. It turns off with
  `comfyui.chequeo_zona: false`.
  With `retoque: "qwen"` and a Qwen edit model that ComfyUI can run, the check also refuses a mask that marks more than
  20 % of the photo (SAM 2 sometimes takes the whole person for «the left hand»), and a request refused for any of the
  three reasons (empty, full or too large) does not fail: it is redone once as an edit of the whole photo. With Turbo
  that takes about 30 to 35 s in total on an RTX 3090; without it, about two minutes. «Another version» and «Retry»
  then repeat the edit. A part that really is that large, such as a full kimono, also goes as an edit.

## Starting from an image

Since 2.20.0. Each one has its own switch in the `imagenes` section, on by default.

- **`responder_usa_imagen`:** replying with text to an image the bot sent gives it to its Soul as the photo of the turn,
  with the original file. It is found by bot, chat and message, so it still works after a restart. In a thread with
  outside content the reply has to ask for a change («cambiale el faro»); «qué linda» does not.
- **`usar_ultima`:** «otra parecida» without replying starts from the last image of that thread. The Soul writes
  `imagen-desde-anterior:`. A thread that expired by itself still counts; `/charla nuevo` starts from zero.
- **`foto_cuenta`:** with a photo in the turn, the base is never lost: if nobody can start from it now, the image fails
  (`sin-base`) instead of coming out as a new one.
- **`fuerza_automatica`:** a variation changes as much as the request does. The refiner says `leve`, `medio` or
  `fuerte`, and the strength is the profile's one −0.15, +0 or +0.2 (0.45, 0.6 or 0.8 with SDXL).
- **`clasificar_caso`** (since 3.5.0, on by default): when there is a photo (the last image of the thread, one the
  Soul starts from, or one that came with the message), a separate call decides the case before the refiner: new,
  edit, retouch or variation (and, for a variation, `leve`, `medio` or `fuerte`). With a photo that only came with the
  message, it can decide a new image that does not use it. The refiner
  then writes the prompt for that case only. The decision reads only text: the message, the Soul's request and the
  photo's description. A retouch is only for the color or the material of one small visible part. If that case cannot
  run now, an edit falls back to a variation and a retouch moves up to an edit. «Variar esta» and images without a
  photo skip it. If the call fails, the refiner chooses as before. Off, or with the refiner off, nothing changes.

What the Soul writes depends on the line (since 3.0.1). With `imagen:` it writes the whole scene, because the refiner
reads only that line. With `imagen-desde-…` it writes only the change, in as much detail as it likes, and does not
repeat what stays: the refiner receives the image. When the turn has an image to start from (the last one of the
thread or a photo), a change verb such as «sacale las alas» also reminds the Soul that only the line makes the image;
the reminder does not force one.

### Which image is which

Since 2.21.0. Every finished image has a number per Soul (`#41`) that is never reused, also the older ones. It is the same in
Telegram, in the terminal and for the Soul, which is told where each one came from: «otra versión de la #7», «partió de la #5».

- **Another version** (`/otra`) repeats the request from the same base with another seed. **Varying** (`/variar`, switch
  `variar`) starts from that image: the refiner looks at it and writes its own prompt.
- **By number:** the Soul can write `imagen-desde #7: …` (any image of hers) or `imagen-desde #7 #8: …`, one edit for each, up
  to 4 (switch `varias_bases`).
- **Which one it starts from:** the photo of the turn or the image you replied to; the number; the one you marked with «Partir de
  esta» (switch `partir`), until a newer one is made; the only one since the Soul's last request. With several and none
  chosen, `varias_versiones: "preguntar"` (the default) makes nothing and says between which; `"ultima"` uses the newest.

An image made from an outside photo is never safe again by itself, through any of these roads. Your own mark
(`#segura`, the box in the terminal) still decides.

## The gallery

`GET /api/v2/imagenes` lists every image from the private index, also the ones whose turn left the registry; with it, the
bytes, deleting (it says which ones are in use) and sending an image to a Soul by reference. `tope_por_alma` is how
many each Soul keeps (500 by default, 0 for no limit). Deleting does not touch what was sent through Telegram, nor the
copies ComfyUI keeps in its `output` and `input` folders.

`POST /api/v2/imagenes/<alma>/<tareaId>/<n>:mostrar` opens the Windows File Explorer on the image's folder, with the
image selected (Lagrange Terminal's «Abrir la ubicación»). The daemon opens it, so the path never leaves it; only on
Windows and never on a node (capability `mostrarImagen`). One window at a time: another request within 2 s of one that
opened gets 429 (`motivo: muy-seguido`). It answers 404 when the file is gone, 503 (`motivo: sin-explorador`) where it
cannot open the explorer, and 500 (`motivo: no-se-pudo`) when Windows did not start it.

## Starting and stopping ComfyUI

With a folder in `comfyui.arranque.carpeta` (Windows), the daemon can start ComfyUI. Without it, nothing changes.

| Option | What it does |
|---|---|
| `carpeta` | the portable folder, or one with `.venv` or `venv` next to `main.py`. The Python is not configurable |
| `automatico` | start it when a Soul asks for an image and it does not answer. Other images do not wait for it |
| `apagar_min` | minutes without use before stopping it; 0 = never. What runs in its web page counts; editing without running does not |
| `espera_s` | how long an image waits for it. A slower start goes on, up to 30 minutes |
| `flags` | `{ flag, valor }`, checked against its own `main.py --help`. The network ones are the plugin's |

- **Only its own:** a ComfyUI that was already answering is used and never stopped. Ours is the process with the same
  start time, address and folder that `~/.claude/lagrange-comfyui` says.
- A separate guardian owns it, so restarting the daemon does not touch it; if the guardian dies, another one adopts it.
- It runs with a whitelisted environment: no key or token of the daemon reaches a custom node.
- `GET /api/v2/comfyui/registro` hides paths, credentials and the command line.

## The workshop

The workshop opens an image's workflow in ComfyUI so you can edit it by hand, and brings back what you make there. The
window is the terminal's (Desktop v0.24 and later); the daemon side is `/api/v2/taller…`.

- **What opens:** an image's own workflow (with its prompt, seed, mask and base; one made in the workshop reopens exactly as
  it ran), a template (`nueva`, `variacion`, `retoque` and `edicion` of the active profile, «Retoque a mano» where you paint the
  mask yourself, «Ampliar», and the ones you saved), or what a Soul prepared with «Que lo prepare el alma»: the Soul writes and refines the
  prompt, and instead of generating, the workshop opens with it.
- **«Ampliar» (4.1.0):** doubles an image that already exists, with an upscale model and no prompt (`plugin:ampliar`, capability
  `tallerAmpliar`). It uses the model of the second pass of the profile that made the image, or the first one in ComfyUI's
  `upscale_models`; you can change both the model and the size in the workflow. The result is capped at 12.6 MP, because an image
  over 20 MB cannot be brought back; one that cannot reach 1.25× within that cap (over about 8 MP) is refused. A kept one carries its base's prompt.
- **«Restaurar» (4.4.0):** two templates for old, low-resolution or damaged photos (capability `tallerRestaurar`):
  - **Fiel** (`plugin:restaurar`): SeedVR2 3B (native in ComfyUI 0.46; weights `seedvr2_3b_int8_convrot.safetensors` in
    `diffusion_models/` and `seedvr2_ema_vae_fp16.safetensors` in `vae/`). The photo is enlarged with lanczos and SeedVR2
    restores it at that size: at 2×, or at least 1.5× within the same 12.6 MP cap (at 1× it changed gazes and left artifacts).
    No prompt, no LoRAs; a kept one carries its base's prompt, like «Ampliar».
  - **Reparar defectos** (`plugin:reparar`): Qwen-Image 2.1's edit, with no LoRA but Turbo (see above), with a fixed instruction that removes
    noise, blur, JPEG artifacts and white specks and keeps colors, faces and framing (it names no color: naming one applies it).
    It uses the first Qwen-Image UNET it finds (edit model, main model, candidates, then any), even if the edit model is
    another one. The result is about 1 MP: a large scan gets smaller, and the bar says so.
  - **A photo from disk:** `:abrir` accepts `archivo: { ruta }` instead of `base`, only for these two. The path must be
    absolute, local, JPG/PNG/WebP, up to 20 MB and outside `permissions.deny_paths` (the path and its real path; without the
    policy it is refused). It is copied into the session, never into the gallery; what comes out counts as external. A kept one
    is marked `deArchivo`.
  - **Small photos:** if the short side is under `imagenes.taller.restaurar_umbral_px` (200 by default; 0 = never), the
    workshop opens with a warning that faces will be reinvented, and what you keep is marked `recreacion`.
- **«Variación» (4.1.0)** opens with the prompt of the image you start from. From an edit or a retouch, with the prompt of the
  image it came from, and the bar tells you what was changed afterwards.
- **What comes back:** while a session is open the daemon watches ComfyUI's history. A run belongs to the session if its output
  is in `output/lagrange-taller/<session>/`; if it is not (another `SaveImage`, a `PreviewImage`) but it ran from the workshop
  window, it goes to that window's own strip. Nothing enters the gallery by itself: you keep it, send it to a Soul, or drop it.
- **Trust:** what comes back carries the trust of its base. From a base that came from outside, from one of your own templates,
  or with a `LoadImage` the session did not upload, it counts as from outside. What the mask editor saves on the base's node
  does not.
- **Kept images** have `origen: "taller"`, no thread and no view: they never reach a Soul as its last image. «Otra versión»,
  «Variar esta» and Retry need a turn, so they are not offered; «Abrir en el taller» is.
- **Node layout (2.25.0):** ComfyUI loads an API-format workflow with its own automatic arrangement, which can stack nodes.
  The plugin's templates ship a layout (`plantillas/<family>/<file>.disposicion.json`) that keeps room for the nodes that
  grow when they show an image. You can save your own layout of a template (`POST /api/v2/taller/<session>:disposicion`):
  it is applied the next time it opens, for the plugin's templates, a profile's own workflow and your own templates.
  «Acomodo automático» (`:disposicion-borrar`) drops yours and goes back to the plugin's. Only the visual part is kept
  (positions, sizes, collapsed, colours, groups and the view), never values or links.
- **Settings:** `imagenes.taller` — `activo`, `abrir_en_taller`, `prepara_alma`, `mirar`, `disposicion_plugin` (all on)
  and `al_cerrar` (`preguntar`, `descartar` or `quedar`). With `disposicion_plugin` off, the plugin's templates open with
  ComfyUI's arrangement (or your own layout, if you saved one). With the workshop open, Stop and Restart of ComfyUI answer «busy», also with force.
- **It shares your ComfyUI:** the same models, nodes and workflow folder. «Guardar como plantilla…» goes to Lagrange
  (`~/.claude/lagrange-taller`); ComfyUI's own Save goes to your ComfyUI workflows, as always.

## Recognising an image that came back through Telegram

Telegram recompresses photos, so the file you resend is not the one the bot made. After sending one, the bot downloads
what Telegram stored and keeps its `sha256`; resending that photo to the bot is then recognised as its own. It needs
`reconocer_propias` and turns off with `reconocer_telegram: false`. A photo saved to the gallery and uploaded again may
be recompressed once more and is not recognised.

## Where each rule comes from

| What | Source |
|---|---|
| SDXL: sizes, what the text encoders read | [model card](https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0), [diffusers guide](https://huggingface.co/docs/diffusers/main/en/using-diffusers/sdxl) |
| SDXL sampler: `dpmpp_2m` + `karras`, CFG 5–9 | community consensus, not an official figure; Comfy's own example uses `euler` + `normal` |
| Lightning: `euler` + `sgm_uniform`, steps of the file, no CFG | [ByteDance/SDXL-Lightning](https://huggingface.co/ByteDance/SDXL-Lightning). The profile starts at CFG 1.5 because most merges want 1 to 2 |
| Turbo: 1 to 4 steps, no CFG, no negative | [stabilityai/sdxl-turbo](https://huggingface.co/stabilityai/sdxl-turbo) |
| Flux.1 dev: guidance 3.5, CFG 1, `euler` + `simple` | [Comfy docs](https://docs.comfy.org/tutorials/flux/flux-1-text-to-image), [diffusers](https://huggingface.co/docs/diffusers/main/en/api/pipelines/flux) |
| Flux.1 Fill: guidance 30, `InpaintModelConditioning` + `DifferentialDiffusion` | [Comfy docs](https://docs.comfy.org/tutorials/flux/flux-1-fill-dev) and its template |
| Flux.1 Kontext: guidance 2.5, `ReferenceLatent`; how to write the instruction | [Comfy docs](https://docs.comfy.org/tutorials/flux/flux-1-kontext-dev), [BFL prompt reference](https://docs.bfl.ml/guides/prompting_unified_reference) |
| No negative prompt in Flux: describe what is there | [BFL technical parameters](https://docs.bfl.ml/guides/prompting_unified_technical) |
| Anima: Turbo with CFG 1 and 8 steps, tags and prose mixed, `@artist`, ratings, license | [circlestone-labs/Anima](https://huggingface.co/circlestone-labs/Anima), [Civitai](https://civitai.com/models/2458426/anima); the numbers measured in FEAT-235 S0 |
