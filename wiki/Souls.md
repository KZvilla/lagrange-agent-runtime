# Souls

A **Soul** is a durable identity and memory that can speak through any compatible acoustic profile. It is not
owned by a Voicebox profile: the voice is the sound, the Soul is the identity and what it remembers.

```
~/.claude/lagrange-almas/          # override: LAGRANGE_ALMAS_DIR
  usuario.md                      # what the Souls know about you, shared by every voice
  archivo-usuario.md              # what left usuario.md (archive)
  brisa/
    alma.md                       # identity: seeded once, then yours to edit
    memoria.md                    # the Soul's memory of the relationship
    archivo.md                    # what left memoria.md
    diario.jsonl                  # written by code, not by the model
    hilos/<uuid>.jsonl            # threads of the DeepSeek / OpenCode Go engines
```

## Identity and memory

- **Seeding matches the profile name exactly.** "Marina" can find a unique "Marina Sol", but "Mara" never guesses
  "Marabelle". There is no fallback voice: seeding another profile's Soul is worse than not seeding. Re-seeding an
  existing Soul needs `force: true` and keeps the previous file as `alma.md.anterior`.
- **Narration uses a Soul only when explicitly selected** by `voice_setup.identity.soul` or the per-call `soul`.
  Choosing an acoustic `voice` never creates or selects a Soul. A missing Soul degrades visibly to neutral.
- **Memory entries have stable ids** (`m3`, `u2`), hard caps, and a write that would exceed a cap is rejected
  rather than silently dropping something. The files are plain text: edit them by hand.
- **A live thread sees its memory change** (since 2.20.1). The whole memory goes in only when the thread is born; a turn
  that continues it gets what is gone, what is new (with its id) and what was not saved last time. `estado.json` keeps only
  hashes of what the Soul saw. A thread with outside content gets none of it.
- **Memory is scanned before it is written.** Invisible characters, command-shaped text, URLs and secret-shaped
  strings are rejected. The hard barrier is the agent, below.
- **The archive keeps what no longer fits.** An entry archived to make room — or rejected for the cap — moves to
  `archivo.md` with its id and date, written first and only then removed from memory. A new thread does a local
  word search over the archive and brings at most three possibly related entries.
- **Mediated tools.** A Soul has no tools. In a Telegram or Desktop chat turn it may ask the code to
  `buscar` its archive, `buscar-web` or `leer-link`; the code runs it and a second pass answers on the same
  thread. A photo or web page goes through an isolated mediator (on OpenCode Go since 3.11.1) that knows nothing about
  the Soul and returns a description framed as data. A search brings only snippets; when they stop short of what was asked (since 2.22.0),
  the mediator says which result looks like it has the rest and the code reads that page whole (one more call).
- **Outside content taints the thread.** Once a thread has seen a photo, search result or page, it writes no memory
  until it is renewed. The mark is in `<soul>/contaminados.json` and fails closed.
- **Souls no longer see the board** (since 3.15.0). They used to get a summary of it in every message and could propose
  cards or leave notes. A thread from before may still repeat that format: it is removed from the reply and never applied.
- **What a tainted thread wanted to keep waits in quarantine** (since 3.11.0). Its memory operations, and the note
  and operations of its closing turn, go to `<soul>/cuarentena.json` instead of being dropped. You approve or discard
  each entry in the Soul panel of Desktop or with `/alma aprobar <id>` / `/alma descartar <id>` on Telegram; until
  then nothing reaches the memory. Each entry is scanned when kept and again when approved, and keeps the text each
  operation touches: if that entry changed in the meantime, the operation is rejected. A kept note never replaces a
  newer clean one and expires after seven days. If the quarantine cannot be written, nothing is kept (fails closed).
- **A closing thread leaves a note** (since 3.1.0). A thread closes when you ask for a new one, after six hours
  without turns, or when a local thread fills up. The first turn of the new thread first gives the Soul one more turn
  in the old thread to write itself a note: where things stood, what was left pending, in its own voice, up to about
  1200 characters, or `nada`. A tainted thread also closes, toward the quarantine. The note goes into the new thread's context once, under «Dónde quedó el hilo anterior»,
  and is kept in `<soul>/traspaso.json`. That closing turn is a single try on the same engine, with no fallback,
  tools, images or memory block; a thread of fewer than two turns or a fallback turn gets no note. Turn it off with `almas_traspaso: false` in the global configuration. The terminal shows the cut and the
  note; on Telegram, the reply's footer only marks a thread that changed by itself.
- **The local thread keeps your words, not the instructions** (since 4.8.0). On engines without server-side threads
  (DeepSeek, OpenCode Go) each turn is stored in `<soul>/hilos/<id>.jsonl`. The instructions for the memory block travel
  only with the current turn: the stored turn drops that exact suffix. They were about half of every stored turn.
  Measured on 2026-12-14 (FEAT-250 S0): the memory block comes out just as well, the cache costs the same, and the
  prompt of turn 7 is 60 % smaller.

## Names and keys

A Soul's name is the Voicebox profile name you seed it from; Lagrange never invents one. The folder key is a
deterministic slug of that name - lowercase, accents stripped, every run of other characters collapsed to `-` - so
"Marina Sol" always becomes `marina-sol`, on any machine. The key is validated against a strict pattern before any
disk access, which is what keeps a name from escaping the Souls directory.

Renaming the voice profile later does not rename the Soul: the folder and `alma.md` are fixed at seed time. To use
another name, export the Soul and import it under the destination name; the identity file keeps its original
`# title` until you edit it.

## Talking to a Soul

`/charla [soul] <message>` starts a conversation on Telegram; replying continues it, and `/charla nuevo` opens a
clean thread. `/alma` shows the memory with stable ids and `/alma olvidar <id>` prunes an entry; it also lists what is in quarantine. Lagrange Desktop
offers the same chat and memory view. Reactions to its replies or narrated notes produce one short response; bursts
inside ten seconds and removed/custom emoji are ignored.

Voice chat keeps Soul and timbre separate: the acoustic route comes from `--voice` or `voice_setup`, identity only
from `--soul` or `identity.soul`. On `stop`, after at least three turns, a detached process consolidates the
transcript for the selected Soul. No Soul means no consolidation.

## Tools and engines

Soul calls run as `lagrange-alma`, an agent with no native tools, and never pass `--dangerously-skip-permissions`:
agy denies MCP on its own. A thread's identity is fixed on its first turn, so Soul threads are always born as this
agent.

By default everything runs on agy. A role (`alma`, `alma:<soul>`, `consolidar`, `consolidar:<soul>`) can be moved to
a Claude account, DeepSeek or OpenCode Go; the details, keys, quotas and limits are in
[[Engines and Fallback]].

## To-dos and reminders

Since 4.2.0, a Soul on OpenCode Go with native tools (`almas_herramientas: "nativas"`) keeps a to-do list it shares
with you and can schedule reminders. Five tools, each one can be turned off in `almas_herramientas_fuera`:
`anotar_pendiente`, `ver_pendientes`, `cerrar_pendiente`, `programar_aviso` and `cancelar_aviso`. They are offered,
never required: nothing is injected into the prompt, the Soul looks at its list only when the chat calls for it.

- **To-dos** live in `<soul>/pendientes.json`: ids `p1`, `p2`… never reused, at most 50 open, closed ones pruned after
  90 days. A to-do written in a thread with outside content is marked `externa`; reading the list then counts as
  outside content for that turn. Editing it does not clear the mark: "Mark as reviewed" does.
- **Reminders** live in `<soul>/avisos.json`. The Soul writes when as `en 20m`, `en 2h`, `en 3d` or `AAAA-MM-DD HH:MM`
  (local time); anything else is rejected, and the reply tells it the exact time so it can confirm it with you. At
  that time the daemon starts a normal chat turn and the Soul writes to you on Telegram (its own bot, or the general
  one). At most 20 pending. A reminder scheduled in a thread with outside content waits for your OK.
- **Repeating reminders** (since 4.3.0): `programar_aviso` takes an optional `repite` — `diario`, `lun-vie`,
  `lun,mie,vie` (also full day names, "todos los lunes", "los martes y jueves"), `semanal` or `mensual` — at the hour of
  `cuando`. It is one reminder (`a3`) that reschedules itself after each time; missed times do not pile up (one late
  text, then the next future time), a failed time does not stop it, and cancelling it stops the series. Cutting one
  turn (`/cancel`) only skips that time. On the 31st of a short month it falls on the last day. If a time does not exist
  because the clock jumps forward (daylight saving), that time goes an hour later and the next one is back at its hour.
  `almas_avisos_repetidos:
  false` stops the Soul from scheduling repeating ones (you still can, from Desktop).
- **Reminders by hand** (since 4.3.0, capability `avisosAMano`): `POST …/avisos` and `PATCH …/avisos/aN` on the v2 API
  create and edit them (text, `cuando` as `AAAA-MM-DD HH:MM`, `repite` as `{ cada, dias?, dia? }` and `modo`). With
  `modo: "texto"` the text arrives as is, without a model turn. Editing does not approve one that waits for your OK.
- **A reminder is never lost:** if the turn fails, the daemon was off for less than 6 hours, or the turn was cut by a
  restart, you still get the text without a model. More than 6 hours late, it is marked late and the text is sent.
  The one exception: a `modo: "texto"` reminder cut by a restart while it was being sent is marked failed ("may not have
  arrived") and not sent again, so you never get it twice.
  A reminder turn cannot schedule another one, does not reopen the chat window and cannot be retried.
- **Reminders with a task** (since 4.9.0, capability `avisosConTarea`): `programar_aviso` takes an optional `tarea`
  (up to 600 characters) — what the Soul does when the time comes (search, read a link, hand an errand) before it
  writes to you; `texto` stays what you see. The turn's instruction tells it to do the task with its tools and then
  tell you what it found, or why it could not. A task scheduled in a thread with outside content waits for your OK,
  and you approve it seeing the whole task (Desktop shows it next to Approve; Telegram's `/pendientes` sends it in its
  own message with its 👍). `almas_avisos_tarea: false` stops the Soul from giving tasks (yours still run);
  `almas_avisos_encargan: true` lets a reminder with a task hand one errand per firing. The result of that errand
  cannot hand another one: reminder → errand → result, and it ends there. A `modo: "texto"` reminder has no task.
- `/pendientes [soul]` on Telegram lists both, with buttons to close, review, approve, discard or cancel. Desktop
  shows them in the Soul panel (capability `pendientesAlma`, event `pendientes.cambio`).

## Errands

Since 4.7.0 (FEAT-249), a Soul on native tools can hand a long reading job to a separate agent and keep chatting: an
**errand** (`encargar`). The agent reads a folder you enabled, writes a report, and when it is done the Soul tells you
what matters. `cancelar_encargo` cancels one; `ver_pendientes` also lists the open ones. Both tools can be turned off
in `almas_herramientas_fuera`, and they are offered only with `almas_encargos` on and at least one folder enabled.
The task is up to 600 characters; since 4.7.1 a longer one is refused with the reason (it is not cut), so the Soul
writes it shorter in the same turn. The agent is told which folder it reads: that folder is the root it lists.

- **Folders** (`almas_encargos_carpetas`, global only): `[{ nombre, ruta }]`, at most 12, empty by default. The Soul
  only sees the names, never the paths. Each folder has to be inside a git repo; saving checks it (and that it lists no
  more than 200 000 files). A folder without git is rejected for now.
- **Read in place, read only.** There is no copy: the agent reads the folder as it is, only the files git lists (new
  ones included, ignored ones left out), minus `.env*` and the `deny_paths` of the **global** config plus the
  defaults (`.env*`, `**/*.key`, `**/*.pem`); a project config cannot loosen them. Only `list_files`, `read_file`
  and `grep`, with the usual confinement (no `..`, no absolute paths, no links out of the folder). No shell, no writes,
  no web, no git history. A big repo on disk does not matter: what is ignored is not listed, and Go is charged for what
  the agent reads.
- **Engine:** the `encargo` role in the Roles table. By default OpenCode Go · `deepseek-v4.1-flash` · `high`; it
  never runs on agy or claude. It goes through the same dispatch as `audit`: quota brake, the Go catalog boxes, privacy,
  probes and the usage log (`tool: encargo`). Its fallback is its own, `almas_encargos_respaldo` (`deepseek`,
  `opencode-go` or none, the default): used once when the role's engine cannot run (no quota, no key, no current
  probes, catalog), never after a failed request.
- **Limits:** one errand running at a time in the whole daemon, at most 3 open per Soul, `almas_encargos_por_dia` per
  Soul in 24 hours (5 by default, 1–20), 80 steps and 20 minutes each. Measured on 2026-12-14: 19–38 requests and 3–7
  minutes with `deepseek-v4.1-flash`; Ember (free) did it in 6 requests. Since 4.7.2 an errand that failed before
  sending a single request (no quota, folder removed, errands off) does not count toward the daily cap; one that sent
  at least one request, from the role's engine or its fallback, does, and so does one cut by a daemon restart or an
  unexpected error (it is not known how many it sent).
- **Errands off:** since 4.7.2, a Soul that already had errands is told why it cannot ask for one in this turn (the
  checkbox is off, there are no folders, the `encargar` tool is off, tools are in text mode, or this turn runs on a
  model without tools, such as a fallback), so it says that instead of inventing a reason. A Soul that never had one is
  not told anything.
- **Outside content:** an errand asked from a turn or thread with outside content waits for your OK (`espera-ok`),
  like reminders. The delivery turn counts as outside content: the thread is marked for 7 days, like a web search, so
  memory written there goes to quarantine and a new errand asked there waits for your OK. The report reaches the Soul
  without secrets and framed as data, not instructions.
- **Trusted folders** (since 4.8.0): each errand folder has a `confianza` checkbox, off by default.
  - The delivery of an errand on a folder that is still enabled and marked as trusted marks the thread with the `local`
    level instead of `externa`. The checkbox is read at delivery time; a folder that was unmarked or removed counts as
    outside content.
  - The thread is still marked: memory goes to quarantine, the web stays restricted, images and the mid-thread memory
    search behave as with outside content, and the diary records it.
  - The only difference is that the next errand asked in that thread starts queued, without waiting for your OK.
  - To-dos and reminders created in a `local` thread are still stored as outside content (a reminder waits for your
    OK), so text that came from the repo is not laundered into something internal.
  - `vendor/` and `third_party/` are not excluded: a trusted repo still has third-party files, which is why the thread
    stays marked.
- **Delivery:** like a reminder — a turn in the Soul's current thread, on its Telegram destination (Desktop sees it in
  the same thread). Up to 12 000 characters of the report go to the Soul; the whole report (up to 64 KB) stays in
  `<soul>/encargos.json`, trimmed to 4 KB after 7 days and deleted after 30. If the turn cannot be sent or fails, you
  get the text without a model. `almas_encargos_entrega: false` skips the turn: the errand only shows in Desktop.
- **Restarts:** an errand running when the daemon restarts is marked failed and is never relaunched by itself.
- `/pendientes [soul]` on Telegram lists open errands, with buttons to approve, discard or cancel. Desktop shows them in
  Pendientes (capability `encargosAlma`, `GET …/encargos`, `POST …/encargos/eN:aprobar|descartar|cancelar`, event
  `encargos.cambio`).

### Change errands

Since 4.10.0 (FEAT-252), a Soul can also hand a **change**: an agent on OpenCode Go edits the code **in a branch of its
own**, task by task, and you decide whether to apply it. Nothing is ever applied by itself.

- **Off by default.** It needs `almas_encargos_cambios` on and at least one errand folder with `cambios: true` (the
  «Accepts changes» checkbox). The folder has to be a git repo with commits and without submodules, and the daemon's
  git has to be 2.40 or newer.
- **Two tools** (both can be turned off in `almas_herramientas_fuera`):
  - `encargar_cambio`, in one of two forms: a `titulo` and 1–6 `tareas` (each with a title, a detail up to 600 and an
    optional «done when»), written by the Soul; or `preparado`: the name of a **prepared errand** that you (or Claude
    Code) wrote, taken as is, with an optional note.
  - `encargos_preparados`, which lists the prepared ones. Their titles come from the repo, so listing them marks the
    thread as an errand delivery (`encargo-local` when every folder is trusted).
- **Prepared errands:** `<folder>/.lagrange/encargos/<name>.md`, read from the working tree (they do not need to be
  committed) and frozen into the errand when it is taken. A header between `---` lines (`encargo` = the file name,
  `titulo`, optional `carpeta`, `base` and `revision`), a context up to 2000, and tasks `## 1. title` with their detail
  (up to 2000), an optional `Listo cuando:` line and an optional `Archivos:` line; 1–12 tasks, 16 KB per file. A file
  that does not fit is listed with its reason and cannot be taken. It is scanned for secrets, hidden characters and
  «ignore the instructions» (an identifier written in backticks is fine).
- **Where it waits for your OK:** a Soul's tasks follow the errand rule (outside content in the thread → wait).
  A prepared errand from a **trusted** folder starts queued only if the thread has no outside content; from a folder
  that is not trusted it always waits. One you give from Desktop («Give this errand») starts queued.
- **How it runs:** a `git worktree` of its own in the daemon's data folder, on branch `alma/<soul>/<id>-<slug>`, from
  your checkout's HEAD (what you have not committed does not go in). Each task is its own run of the edit agent
  (`list_files`, `read_file`, `grep`, `edit_file`, `write_file` and `no_se_puede`), up to 30 steps, with one commit per
  task. A task that ran out of steps, called `no_se_puede` or failed is discarded and the next ones are skipped; the
  branch keeps the tasks that went well. Limits: 45 minutes and 40 files per change.
- **Git never runs code from the repo** in the agent's branch: no hooks, no `fsmonitor`, no `.gitattributes` filters,
  `core.autocrlf=false` (the agent sees the bytes git stores). The agent cannot write `.lagrange/encargos/`. No shell,
  no network: the change is **not tested**.
- **Review** (`almas_encargos_revision`, on by default; a prepared errand can say `revision: false`): another model
  (role `encargo-revision`, `glm-5.3` by default) reads the tasks and the diff and gives a verdict — ok, doubts or
  problems — with notes. It blocks nothing.
- **Live:** each step goes out as the `encargo.paso` event (redacted) and is saved in
  `<soul>/encargos/<id>/pasos.jsonl`; `encargo.tarea` tells each task's state. While it runs you can send a note to the
  agent (`POST …/encargos/eN:nota`): it goes in before its next request.
- **Applying:** only from Desktop, with the whole diff in view. It merges (`--no-ff`) into the branch it started from,
  in your checkout, with your hooks: only if the checkout is on that branch, has no uncommitted changes in tracked
  files and has no merge, rebase, cherry-pick or revert half done. On a conflict it aborts its own merge and leaves
  everything as it was. «Delete the branch» (`:borrar-rama`) works on any finished change. A change whose branch is
  still pending is never pruned.
- **Telegram:** `/pendientes` sends a change that waits for your OK in its own message with the whole plan, and lists
  finished changes with a pending branch, with a button to delete the branch. Applying is only in Desktop.
- **Engines:** roles `encargo-cambio` (OpenCode Go, the `encargo` model, `high`; only Go has the edit profile) and
  `encargo-revision`. No fallback.
- API: capability `encargosDeCambio`; `encargos[]` with `tipo: 'cambio'`, `plan`, `base`, `rama`, `tareas`,
  `revision`; `GET …/encargos/eN/pasos`, `GET …/encargos/eN/diff[?tarea=N]` (redacted), `POST …/encargos/eN:nota|aplicar|borrar-rama`,
  `POST …/encargos` with `{ preparado }`, `GET /api/v2/encargos/preparados`.

## Images in the thread

Since 2.18.0 a Soul can make an image as part of its reply. It asks for it with a line in its closing block, which
never counts as memory; the turn does not wait for it. The image is queued before the reply goes out, and arrives
when it is ready: Telegram sends it as a photo (`🖼️ <n> · <case>`), the terminal shows it under the reply. The footer says
«🖼️ va a hacer una imagen», or why it did not («🖼️ no hizo la imagen: …»).

- **Who makes it:** an ordered list of providers, `comfyui` then `antigravity` by default. A local ComfyUI (see the
  setup skill, Track I) runs on your GPU and accepts a photo as a reference; agy's `image-generator` is the fallback
  and spends agy quota. OpenAI and Gemini are wired but do not generate yet. A provider that does not respond, is in
  manual mode or is out of quota hands over to the next; a broken workflow stops there and spends nothing else.
- **The prompt:** a separate, Soul-blind model (OpenCode Go vision) rewrites the Soul's request into a technical
  prompt, looking at the photo of the turn if there is one. Since 2.19.0 it follows the rules of the model in use and
  chooses the case (a new image, a variation, inpainting or an edit): [[Image Models]].
- **The Soul sees with its own model** (since 2.21.0, `vision_propia`): on OpenCode Go with `deepseek-v4.1-flash`, safe photos
  and the Soul's own images go to the model as images, not as a description. The last two images of the thread stay in view in
  the turns that follow. Outside photos still go through the mediator, as text. Any other engine, a fallback, or an image over
  6 MB (all the images of a request together) gets the description. The footer says which: «👁 la vio», «👁 la sigue viendo» or
  «👁 la recibió descripta».
- **The Soul sees what it made:** the next turn of the same thread gets the finished image that way, or described by a vision
  model, with its number and where it came from.
- **When it does not:** with images off (globally or for that Soul), in a reaction or a scheduled job, in an isolated
  turn, more than once per reply, or in a thread that already carries outside content unless you asked for an image
  in that message («generame a Bulbmon» and «intentá hacer a X» count since 2.22.0). In such a thread the Soul is told
  it cannot make one, so it does not promise it. The switch `hilo_externo` (off by default) allows images there
  without asking in the message: a hidden instruction in a page could then steer the image.
- **From an image:** replying with text to an image of hers, or asking for «otra parecida», starts from it; ComfyUI can be
  started on its own when it is needed: [[Image Models]].
- **Safe photos:** a photo marked safe (`#segura` in the Telegram caption, the «Es segura» box in the terminal) or
  recognised as one of the Soul's own images (by `sha256`, also of the JPEG Telegram returned) does not mark the thread as outside content: memory
  stays open, and a vision model describes it in full. The risk of a hidden instruction in a marked photo is
  yours.
- **Controls:** `/cancel imagen` cuts what is queued, `/otra` replying to an image makes another version, `/variar` a variation of it, and
  everything turns off from Ajustes → Imágenes in Desktop: on/off, provider order, per Soul,
  refining, the Soul seeing its image, safe photos, recognising your images (also through Telegram), another version,
  inpainting, its zone check, LoRAs, editing, the Soul's own vision, varying, starting from one and several edits at once.

At most four images per turn (another version counts) and four waiting in the queue; each Soul keeps its last 500
(`tope_por_alma`), the oldest deleted first.

## Export and import

`soul action:"export"` produces a portable JSON envelope with `alma.md` (secrets redacted) and active memory.
Import always previews first and writes only on a second call with `confirm: true` and the exact token from the
preview. Memory entries are applied through the same lock, cap and scan as a manual edit; they keep their original
date. An identity from another machine is untrusted input: it is scanned for order/injection patterns, which are
reported but never silently stripped. Neither direction talks to Voicebox; a voice-profile envelope is only a
reference for reseeding by hand.

```
soul action:"seed"    voice:"Marina Sol"     # create a Soul from that profile
soul action:"show"    voice:"brisa"          # identity, memory with ids, diary
soul action:"forget"  voice:"brisa" id:"m3"  # delete one entry
soul action:"list"                           # Souls on disk, voices without one
soul action:"agent"                          # install / verify lagrange-alma
soul action:"export" voice:"brisa"
soul action:"import" voice:"brisa" file:"…" confirm:true confirmation_token:"…"
```

Deep memory (`mcp-memory`) is legacy for Souls. `npm run almas-profunda -- volcar <soul> [--confirmar]` brings the
entries that only live there (archived and cap-rejected, the Soul's and the shared ones) into `archivo.md` once,
keeping ids and dates; without `--confirmar` it only shows what it would do. `buscar <soul> <query>` remains for
diagnosis.

Parameters are in the [Reference](https://github.com/KZvilla/lagrange-agent-runtime/blob/main/REFERENCE.md#mcp-tools-reference).
