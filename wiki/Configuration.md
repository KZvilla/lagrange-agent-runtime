# Configuration

## Where settings come from

Lagrange reads `antigravity.json` from two places, in this order:

1. **Global** — `~/.claude/antigravity.json`
2. **Project** — `.claude/antigravity.json` in the project root

The project file wins key by key. Two merge rules are worth knowing:

- `permissions` is merged one level deep: a project that sets `deny_commands` replaces the global
  `deny_commands` list, it does not append to it.
- `voice_setup` and `motores.roles` are replaced **as a whole** by the project's version.

You can also set most keys with the `set_config` tool (`scope: "global"` or `"project"`), and the model, effort and
timeout with environment variables (`AGY_MODEL`, `AGY_EFFORT`, `AGY_TIMEOUT_MINUTES`). A value passed in a call
beats all of them.

### Per-call

`run`, `plan`, `review`, `audit` and the other delegating tools accept `model`, `effort` and
`timeout_minutes` in the call. `effort` accepts `low`, `medium` or `high`, and `xhigh` with Gemini 4 Hydrogen when you ask for it in the call (never as a default); `max` belongs to the DeepSeek/OpenCode Go
read-only engines. Models that do not support effort reject an explicit value. `timeout_minutes` must be an integer
from 1 to 120; an invalid per-call value is rejected before launching.

### Persistent defaults

`set_config` writes the same keys to the global or project file. `timeout_minutes` is validated between 1 and 120.

### Environment variables

`AGY_MODEL`, `AGY_EFFORT` and `AGY_TIMEOUT_MINUTES` set defaults for the current process; they are useful for a
one-off shell. `AGY_RUN_MAX_CONCURRENT` (integer 1..8, default 2) caps concurrent `run` calls in one MCP process;
an invalid value falls back to 2 with a `stderr` warning.

## Per-call example

```json
{
  "prompt": "Investigate the authentication bug in src/server/auth.ts",
  "permissions": {
    "deny": ["edit"],
    "deny_paths": [".env*", "config/secrets.json"],
    "sandbox": true
  }
}
```

## A complete example

```json
{
  "model": "gemini-4-hydrogen",
  "effort": "medium",
  "timeout_minutes": 15,
  "permissions": {
    "allow": ["read", "edit", "commands"],
    "deny": [],
    "deny_paths": [".env*", "**/*.key", "**/*.pem"],
    "deny_commands": ["git push*", "npm publish*", "rm -rf*"],
    "sandbox": false
  },
  "voice_setup": {
    "version": 3,
    "status": "configured",
    "languages": ["es", "en"],
    "default_language": "en",
    "defaults": {
      "es": {
        "identity": { "mode": "soul", "soul": "brisa" },
        "audio": { "profile": "Marina Sol", "provider": "omnivoice" }
      },
      "en": {
        "identity": { "mode": "neutral" },
        "audio": { "profile": "Rowan Vale", "provider": "voicebox", "engine": "qwen", "model_size": "0.6B" }
      }
    },
    "fallbacks": {
      "es": [
        { "profile": "Cobre Claro", "provider": "voicebox", "engine": "kokoro" }
      ],
      "en": [
        { "profile": "Juniper Reed", "provider": "omnivoice" }
      ]
    }
  }
}
```

The `voice_setup` block is documented in [[Voice]]; the `set_config` row is in the
[Reference](https://github.com/KZvilla/lagrange-agent-runtime/blob/main/REFERENCE.md#mcp-tools-reference).

## Global-only keys

Some settings decide **which account, key or third party sees your data**. A repository you cloned must not be
able to choose that for you, so these are read **only from the global file**; in a project file they are ignored
with a warning:

| Key | Why it is global-only |
|---|---|
| `fallback_agy` | Sends texts, Soul chats and session transcripts to another account or provider |
| `motores.cuentas` | Which Claude logins exist |
| `motores.opencode-go.catalogo_completo` / `modelos_que_entrenan` / `modelos_traducidos` | Which OpenCode Go models are offered, whether one that trains on what it gets may be sent anything (since 4.5.0), and whether the ones Go translates from another API are offered (since 4.6.0) |
| Roles on `deepseek` / `opencode-go` in `motores.roles` | Sends a Soul's memory to a third party with your key |
| `identidad_sesion` | Which voice each Claude account speaks with |
| `sesiones_claude` | Remote Claude Code sessions launched from Desktop or Telegram |
| `agy_modo` | Whether Lagrange may launch agy at all; a cloned repository must not turn it back on |
| `guardas` / `guardas_efecto` | Which commands ask or deny for every account; a cloned repository must not choose that |
| `almas_web` / `almas_web_tope` | Whether a Soul's web search launches agy on its own (the only exception to `agy_modo: "manual"`), and how often |
| `almas_herramientas` / `almas_herramientas_fuera` | Whether a Soul asks for things in text, once per turn, or uses native tools and can chain them, and which tools are off |
| `imagenes` | Whether Souls make images, through which providers (a remote one sends prompts and photos to a third party) and which workflow files ComfyUI reads. Model profiles, LoRAs and editing: [[Image Models]] |

## The keys you will touch first

| Key | Default | What it does |
|---|---|---|
| `model` | none (agy decides) | Default model for delegated work |
| `effort` | none | Default reasoning effort (`low`, `medium` or `high`; `xhigh` is ignored with a warning); only applied to Gemini models without an effort suffix. Without it Gemini 4 Hydrogen runs `medium`, and `audit` `high` |
| `timeout_minutes` | `15` | Default for `run`, `plan` and the others without their own default (reviews use 20, audits 25, images 10) |
| `permissions` | see below | The ALLOW / DENY policy |
| `guardas_efecto` | `"ask"` | Whether a matching guard asks or denies; `"deny"` keeps the old hard stop, and an invalid value also falls back to `deny` |

| `motores` | everything on agy | Engine per role — see [[Engines and Fallback]] |
| `fallback_agy` | off | Who answers when a role's engine cannot (any engine since 2.15.0; `"antigravity"` is also a destination) |
| `agy_modo` | `"auto"` | `"manual"`: Lagrange never launches agy (no `agy_*` model calls, the bot, isolation probes or `/usage` refresh); tools with `fallback_agy` use it, and `audit` / `review` / `plan` write a request for you to run in your agy (`npm run agy:plugin` installs its `/lagrange-audit`, `/lagrange-review` and `/lagrange-plan` skills; add `-- --statusline` or `-- --statusline-stack` for a status bar with context, quota and pending requests, or `-- --statusline-off` to remove it) and collect the report with `request_id: "<id>"`, or take `engine: "opencode-go"` / `"deepseek"`. You run agy yourself, in your own terminal. Meant for an account that already got a Google warning for automated use. `LAGRANGE_AGY_MODO=manual` also forces it |
| `agy_motores_en_agy` | off | Global only (since 4.35.0). When Lagrange runs inside agy (`npm run agy:plugin -- --mcp`), also offer `plan`, `review` and `audit` there, next to `audit_queue`, `status` and `usage`. They always run on OpenCode Go, never on agy and with no fallback, one at a time across every open agy, and need `cwd`. They spend the OpenCode Go quota. Register agy again with `--mcp` from this version (it raises the time agy waits for a tool from 3 to 30 minutes; without it they refuse to start) and restart agy once. Since 4.36.2, turning this on or off reaches an agy that is already open, without restarting it. Since 4.36.0, Lagrange Terminal 0.97.0 or later has it in Motores, on the agy card. Since 4.36.1, asking agy for an audit goes to `audit` instead of the queue; `/lagrange-audit` alone or with an id still runs queued requests. Run `npm run agy:plugin -- --mcp` again to copy the new skills |
| `almas_web` | none (DeepSeek) | Global only (since 3.12.0). Where a Soul's `buscar-web:` goes: none keeps DeepSeek's search and link reader; `"agy"` runs `agy -p` with its `search_web` (one search at a time, 15 s apart, at most `almas_web_tope` a day, default 20, from 1 to 50) and reads links locally (public addresses only); `"apagada"` turns web search and links off. It is the only launch of agy allowed in `agy_modo: "manual"`, and `LAGRANGE_AGY_MODO=manual` still blocks it. If Google answers with a 403 or a terms warning, Lagrange sets it to `"apagada"` by itself, records `almas_web_apagada_por` (read-only) and never retries; choose `"agy"` again in Desktop → Settings → Souls to turn it back on. `set_config` does not change it |
| `almas_herramientas` | none (in text) | Global only (since 3.13.0). With none, a Soul asks for one thing per turn by writing a line (`buscar:`, `buscar-web:`, `leer-link:`). With `"nativas"`, a Soul on OpenCode Go with `deepseek-v4.1-flash` gets real tools and can chain up to 4 rounds in a turn (3 memory searches, 2 web searches, 2 pages); what it read stays in its thread. Since 3.14.0 it also asks for an image (`pedir_imagen`, one per answer) and looks again at one of its own (`ver_imagen`, 2 per turn), if images are on for that Soul. Other engines and models keep the text request. Reminder turns use the same tools (since 4.2.0; they cannot schedule another reminder, and can hand an errand only with `almas_avisos_encargan`); reactions and thread closing never use tools. Change it in Desktop → Settings → Souls; `set_config` does not |
| `almas_herramientas_fuera` | `[]` | Global only (since 3.13.0). Tools a Soul is not offered, in either mode: `buscar_memoria`, `buscar_web`, `leer_link`, `pedir_imagen`, `ver_imagen`, and since 4.2.0 `anotar_pendiente`, `ver_pendientes`, `cerrar_pendiente`, `programar_aviso`, `cancelar_aviso`, and since 4.7.0 `encargar`, `cancelar_encargo` (native only; see [[Souls]]). With `pedir_imagen` off, the Soul makes no images in text mode either; with `leer_link` off, a web search does not open a page (since 3.14.0) |
| `almas_encargos` | on | Global only (since 4.7.0). Whether Souls can hand errands to a reading agent (`encargar`, `cancelar_encargo`); without folders nothing is offered — see [[Souls]] |
| `almas_encargos_carpetas` | `[]` | Global only (since 4.7.0). The folders an errand can read: `[{ nombre, ruta, confianza?, cambios? }]`, at most 12, unique names; each one inside a git repo (checked when saving). `cambios: true` (since 4.10.0, off by default): change errands can work on it |
| `almas_encargos_por_dia` | `5` | Global only (since 4.7.0). Errands per Soul in 24 hours, 1–20 |
| `almas_encargos_entrega` | on | Global only (since 4.7.0). Whether the Soul tells you the result in a turn; off, it only shows in Desktop |
| `almas_encargos_respaldo` | none | Global only (since 4.7.0). The errand's own fallback: `deepseek` or `opencode-go`; never agy |
| `almas_avisos_repetidos` | on | Global only (since 4.3.0). Whether a Soul can schedule reminders that repeat (`repite` in `programar_aviso`). `false` takes the argument out of the tool and rejects it; reminders you create from Desktop can still repeat — see [[Souls]] |
| `almas_avisos_tarea` | on | Global only (since 4.9.0). Whether a Soul can give a reminder a task (`tarea` in `programar_aviso`): at that time it does it with its tools and then tells you. `false` takes the argument out of the tool and rejects it, and the Soul's reminders that already had a task fire without it; the ones you create from Desktop keep theirs — see [[Souls]] |
| `almas_avisos_encargan` | off | Global only (since 4.9.0). Whether a reminder with a task can hand an errand (`encargar`, once per firing, with the errand limits). Off by default: it spends OpenCode Go quota while you are away |
| `almas_encargos_cambios` | off | Global only (since 4.10.0). Change errands (`encargar_cambio`, `encargos_preparados`): an agent edits code in a branch of its own and you decide whether to apply it. Also needs a folder with `cambios: true` in `almas_encargos_carpetas` |
| `almas_encargos_revision` | on | Global only (since 4.10.0). After a change errand, another model (role `encargo-revision`) reviews the diff against the tasks and gives a verdict. Only `false` turns it off |
| `aviso_terminal` | on | Global only (since 4.14.0, FEAT-261). Inside a Lagrange Terminal pane, any Lagrange tool that runs longer than 3 s is shown in that pane (tool, engine, model, elapsed time and deadline) through `lterm reportar corriendo`; the data goes on stdin. Outside a pane it does nothing. `false` turns it off |
| `historial_motores` | on | Global only (since 4.13.1, FEAT-259). Every automatic run of `audit`, `review` and `plan` is saved under `.lagrange/historial/<id>.md` in the project, for Lagrange Terminal and for `request_id`. `false` turns it off |
| `almas_traspaso` | on | Global only (since 3.1.0). When a Soul's chat thread closes, the Soul leaves itself a note for the next one — see [[Souls]]. `false` turns it off |
| `almas_en_vivo` | on | Global only (since 4.23.1). A private Telegram chat with a Soul shows the reply as a live draft with a stop button, and OpenCode Go streams for it. Since 4.24.0, Lagrange Terminal 0.88.0 or later can ask for it too, and it is in its settings. `false` goes back to one reply at the end and the status message |
| `telegram_enriquecido` | on | Global only (since 4.26.0). Replies to jobs in Telegram (`/plan`, `/run`, `/resume`, free text and *Ejecutar cambios*) that contain a heading or a table arrive as one message with real headings and tables. `false` goes back to plain chunks; no restart needed. Since 4.32.0, Lagrange Terminal 0.93.0 or later has it in its settings; `set_config` does not |
| `telegram_aviso_keepassxc` | on | Global only (since 4.31.0). When a Soul's bot is still waiting for KeePassXC one minute after the daemon starts, the general bot says so once. `false` turns it off; no restart needed |
| `telegram_mesa_vueltas` | `3` | Global only (since 4.29.0). In a Soul table (see [[Telegram-Bridge]]), how many times in a row a Soul answers other Souls before it waits for you: 0 to 6. `0` means Souls never answer each other. Edit the file; no restart needed |

The Reference has the full list in the
[`set_config` row](https://github.com/KZvilla/lagrange-agent-runtime/blob/main/REFERENCE.md#mcp-tools-reference) and a complete
[example file](#a-complete-example).

## Permissions

```json
{
  "permissions": {
    "allow": ["read", "edit", "commands", "network"],
    "deny": [],
    "deny_paths": [".env*", "**/*.key", "**/*.pem"],
    "deny_commands": ["git push*", "git reset --hard*", "npm publish*", "rm -rf /*",
                      "Stop-Process -Name*", "kill -Name*", "taskkill /IM*", "taskkill /F /IM*", "pkill*", "killall*"],
    "sandbox": false
  }
}
```

Those are the defaults. Read [[Isolation and Security Model]] before relying on them: on your machine they are
**instructions to the model**, not a barrier. With an API engine (`engine: "deepseek"` or `"opencode-go"` on
`plan`, `review` and `audit`), `deny_paths` becomes real — the matching files are left out of the read-only
snapshot. (The Docker container that did the same for agy was retired in 3.0.0.)

The policy applies to every delegating tool except `image`: `run` plus the no-edit ones (`plan`,
`review`, `audit`, `research`, `session_summary`). The no-edit tools always tell the subagent not to
edit, whatever the policy says, and run it with `--mode plan`; `commands`, `network`, `deny_paths` and
`deny_commands` travel with that instruction. `image` uses a fixed `read` + `network` / no `edit` / no `commands`
policy in an empty temporary directory and only propagates `deny_paths`; its default timeout is 10 minutes.
`sandbox` also applies except to `audit`, which always forces it off because the Windows implementation is
harmful for long headless audits. Each tool's output footer prints the policy it ran under. The field table is in the
[Reference](https://github.com/KZvilla/lagrange-agent-runtime/blob/main/REFERENCE.md#permission-fields).

## Secrets

Secrets never go in `antigravity.json`. The Telegram token, `DEEPSEEK_API_KEY` and `OPENCODE_GO_API_KEY` live in
the bridge's `.env` (on Windows, `%LOCALAPPDATA%\antigravity-telegram-bridge\.env`), which you create yourself.
Lagrange strips its own secrets from the environment of every child process that runs a model.

### Secrets in KeePassXC (optional)

A credential in the `.env` can be a reference instead of a value: `DEEPSEEK_API_KEY=keepassxc:deepseek`. Lagrange then
asks KeePassXC (2.7 or later) for the entry `lagrange://deepseek` in the group `Lagrange`, over KeePassXC's
browser-integration protocol. The browser extension is not needed. Use a separate `.kdbx` just for Lagrange.

- **Which variables:** `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_<NAME>_TOKEN`, `LAGRANGE_MEMORY_TOKEN`, `DEEPSEEK_API_KEY`
  and `OPENCODE_GO_API_KEY`. `ALLOWED_USER_IDS` and `TELEGRAM_NOTIFY_CHAT_ID` are IDs, not credentials, and stay
  literal. A literal keeps working.
- **Setup:** in KeePassXC, enable *Settings → Browser Integration* (no browser has to be ticked) and open the
  database. Then, from the plugin folder:
  1. `node scripts/secretos.mjs asociar`: KeePassXC asks you to name the connection.
  2. `node scripts/secretos.mjs migrar --simular` shows what would change; `migrar` does it. For each credential
     in plain text it creates the entry, reads it back, and only then rewrites that line. It never overwrites an
     entry that already exists with another value, and it keeps no copy of the old `.env` (make your own first if
     you want one).
  3. `node scripts/secretos.mjs probar`: yes or no for each secret, never the value.
  4. Restart the daemon.
- **When it is read:** the general bot's token and the memory token once, when the daemon starts. If the database is
  locked, the daemon waits until you unlock it; if KeePassXC is closed, it retries. With
  no association or no entry, it stops and says which variable and why. The Souls' bots do not hold it back (since
  4.30.0): each one joins when its token can be read. The engine keys are
  read on each request and cached in memory for 5 minutes; a failed read is not cached.
- **The unlock window never opens by itself** (since 4.31.0). Lagrange asks KeePassXC to show it only when you press
  *Desbloquear KeePassXC* in Lagrange Desktop (0.92.0 or later). If a window asks for your master password and you did not
  press that button or open KeePassXC, it is not Lagrange: reject it. What waits is shown in the terminal's bar, in
  `telegram_bridge_status` and, after one minute, in a single Telegram message (`telegram_aviso_keepassxc`).
- **Dialogs you may miss:** KeePassXC's dialogs make no sound and do not take focus. When a key request waits more
  than 2 seconds, the daemon tells you on Telegram.
- **Status:** `telegram_bridge_status` marks the tokens kept in KeePassXC and lists any it could not read as
  *no verificable*. It also shows a daemon that is waiting for KeePassXC, and warns about credentials still in plain
  text. *Ajustes* in Lagrange Desktop says *Key en KeePassXC* and shows a failed last read.
- **What it protects:** the `.env` no longer holds credentials, so a process that copies it gets nothing. A process
  running as you that reads the association (`keepassxc.json` in the data directory) can still ask KeePassXC on
  Lagrange's behalf. What limits that is KeePassXC: auto-lock on inactivity, *Remember* left off for the keys with
  a balance, and revoking the association (*Database → Database settings → Browser Integration*).
- **The daemon as the only reader (2.4.0 and later):** while the daemon is running, the MCP server, `notify.js` and
  the engines ask it for the engine keys and bot tokens, over loopback with their own credential
  (`secretos.json`, rotated on every start). The daemon keeps each key in memory for 16 hours
  (`LAGRANGE_SECRETOS_CACHE`, from `5m` to `24h`, or `daemon` for the life of the process) and asks KeePassXC once
  per entry, so a locked database stops nothing until the cache expires. Never written to disk. With the daemon down,
  each process reads KeePassXC directly, as before. The terminal's daemon dialog (*Salud*) shows which entries are
  cached and for how long, never the value, with *Olvidar todo*. `LAGRANGE_SECRETOS_INTERMEDIARIO=0` in the `.env`
  turns it off.
  - **The trade-off:** while a key is cached, any process running as you that reads `secretos.json` gets it without
    a KeePassXC dialog, even with the database locked. Today that same process can already read the association.
- **Not covered:** a daemon in WSL with KeePassXC on Windows (the named pipe is not reachable from WSL). The Linux
  and macOS socket paths come from KeePassXC's sources and are untested; `LAGRANGE_KEEPASSXC_SOCKET` overrides them.
