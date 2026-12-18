---
name: lagrange-setup
description: '[skill, loads itself] Guided setup and troubleshooting for Antigravity CLI, local Voicebox TTS, Telegram notifications, the bidirectional daemon, the Claude Code-only statusline, a second Claude account (`claude-work`) next to the default one, DeepSeek or OpenCode Go for Souls, native opencode, and a local ComfyUI for Soul images (a global plugin and MCP entry for opencode >= 2). Use when the user wants to configure, install, connect or fix those components. Claude Code exposes /lagrange:setup and opencode /lagrange-setup; other hosts discover this skill by intent.'
user-invocable: false
license: MIT
---

# Guided Setup

Walk the user through configuring the optional pieces of this plugin. Diagnose
first, then guide only what is actually missing.

## The one rule that outranks convenience

**Never ask the user to paste a bot token, API key, or any other secret into the
chat, and never write one to disk for them.**

This is not generic caution. Hosts can persist chat transcripts. In Claude Code
there is an additional concrete path: `session_summary` reads its raw session
JSONL and embeds it inside a prompt sent to Gemini. A token pasted into chat can
therefore reach a third-party model through the plugin's own tooling.

So: tell the user exactly which file to create and which two lines to put in it,
and let them do it in their editor. Then verify **by effect** — send a test
notification and ask whether it arrived — never by reading the value back or
asking them to confirm it in the chat.

If the user offers a token anyway, do not repeat it, do not write it, and do not
acknowledge its value. Say plainly that it belongs only in the `.env` file, and
carry on with the steps.

## What the user does, and what you do

The same split holds in every track:

- **The user does**: anything with a secret, every login, edits to their shell
  profile, and installing or restarting a background service. Give them the
  exact file, lines or command, and let them run it.
- **You do**: the read-only diagnosis, and changes through `set_config` or a
  setup script after an explicit yes to a plan that names what will change.
- **Both**: verify by effect, not by assuming the step worked.

## Step 1 — Diagnose before proposing anything

Call these three read-only tools and read the actual state. Never guess, and
never walk someone through a step they have already completed.

| Tool | Tells you |
|---|---|
| `lagrange_status` | `agy` binary path, version, model/effort defaults, permission policy |
| `lagrange_narrate_voices` | whether Voicebox is reachable, which voice profiles exist |
| `lagrange_telegram_bridge_status` | daemon state, which copy of the code each half runs, the effective `.env` path, shared state |

**Start with the inventory.** `node "<root>/scripts/inventario.mjs"` (`<root>` as in Track H, «Where the
script is») lists, per area (images, voice,
engines and accounts, services and files), what Lagrange needs, where it is,
whether it is there, what takes disk space without Lagrange using it, and the
track that installs what is missing (`[pista X]`); `--json` gives all of it. It
only reads files and never reads a secret (a key in KeePassXC shows as unknown),
so it adds to the three tools below (what runs and answers) instead of replacing
them.

These three cover tracks A to D and G. The other five have no status tool, and
their diagnosis is heavier, so run it only for a track the user wants:

- Track E: read `statusLine.command` directly (see Track E below).
- Track F: its diagnosis is step 0 of Track F.
- Track H has no status tool either: its diagnosis is
  `node "<root>/scripts/opencode-setup.mjs" --diagnose` (see Track H below).
- Track I: `GET http://127.0.0.1:8188/system_stats` answers if ComfyUI runs (step 4 of
  Track I); the `imagenes` section of the global `antigravity.json` says whether Soul
  images are on and in which provider order.
- Track J: the inventory lists Lagrange Desktop under services and files
  (`[pista J]`): installed or not, and the exe it runs from. Opening it is the
  user's.

Report a short status of all ten tracks (A–J), marking as "not checked" the ones
you did not diagnose, then work only on what is missing.

## Step 2 — The ten tracks are independent

Present them as such. A linear installer would push someone who only wanted
desktop notifications into registering a background daemon they do not need.

| Track | Needed for | Optional? |
|---|---|---|
| **A. Antigravity CLI** | everything | No |
| **B. Voicebox** | `narrate`, `say`, voice chat | Yes |
| **C. Telegram outbound** | `telegram_notify`, `telegram_ask`, voice notes to phone | Yes |
| **D. Telegram daemon** | messaging the bot *from* the phone, answering `telegram_ask` | Yes — and it needs C |
| **E. Statusline (Claude Code only)** | bridge state, plugin version, Soul quarantine and voice in the status line, next to the one you have | Yes — unavailable in Codex MVP |
| **F. Second Claude account (Claude Code only)** | a `claude-work` command with its own account, for `recall` or a role | Yes — unavailable outside Claude Code |
| **G. DeepSeek and OpenCode Go** | running a Soul (or its consolidation) on one of them instead of agy, or as the fallback when agy cannot run | Yes — needs C's `.env` |
| **H. Native opencode (opencode >= 2)** | `session_summary` and `narrate` reading an opencode session, with the session id injected automatically | Yes — only for someone who also uses opencode |
| **I. Local ComfyUI** | Soul images on the user's GPU, without agy quota, and img2img from a photo | Yes — without it, Soul images go through agy |
| **J. Lagrange Desktop** | the terminal with sessions, the Souls' chats, Ajustes, the inventory and its downloads (Windows) | Yes — needs D |

Ask which ones they want before walking through anything. If they already said
("configurar telegram"), do C, mention D exists, and skip B.

### Track A — Antigravity CLI

From `status`. If the binary is missing or unauthenticated:

1. Install from <https://antigravity.google/cli>.
2. Authenticate: the user runs `agy auth login`.
3. Re-run `status` to confirm.

#### Seeing the agy quota (optional)

Nothing needs to be installed with agy 1.2.15 or later: `usage refresh_quota:
true` reads `agy -p "/usage" --output-format json` (a few seconds, no model
call, no tokens), and `/lagrange-panel` refreshes it by itself when it is older
than 10 minutes. The quota comes in groups (Gemini; Claude and GPT), each with a
weekly and a 5-hour limit, and the account is stored masked, never in full.

With an older agy the quota only shows in the interactive `/usage` panel. They
can paste that panel with `usage quota_text: "…"`, or install the capture:
`npm run pty:install` puts a pseudo-terminal and a terminal emulator (pinned
versions, prebuilt, a few MB) into `%LOCALAPPDATA%\lagrange-pty`, after which
`usage refresh_quota: true` captures the panel. Tell them what each capture
costs: about 15 s, and agy starts their own agy MCP servers for that time (they
all close when it exits). Install it only if they want the quota visible or
`freno_cuota_5h` for agy.

### Track B — Voicebox (local TTS)

From `narrate_voices`. Voicebox is a separate desktop app the plugin does
not install, but on Windows it does **not** need to stay open: when a voice
tool finds it down, the plugin starts its server headless on its own. What it
needs is the app installed and opened **once**, so it downloads the CUDA
backend and the voice models. If `narrate_voices` reports that no server
binary was found, that first run is what is missing; if it warns that Voicebox
runs on CPU, the CUDA backend is. If it reports profiles, the track is done;
offer `narrate_voices` to inspect them and `say` with a short test line.

#### GPU memory

`voice_model` (`status`, `pin`, `release`, `unload`) and
`keep_model: true` on the narration tools keep a voice's model loaded; unpinned
models are freed after `voicebox_idle_unload_minutes`. While Voicebox runs, the
statusline shows a Voicebox/VRAM line (`statusline_voicebox: false` hides it).

#### OmniVoice (optional)

A second voice engine, for Windows with an NVIDIA GPU. Much faster
than Qwen (about 6 s for 36 s of audio instead of 70+) and lighter (~2 GB of
VRAM), a bit flatter in prosody. With it installed, what the user waits to hear
now (`say`, `narrate`, voice chat) goes through OmniVoice and what they
asked to hear later (`modo: "diferido"`, session summaries) through Qwen; a
voice can prefer one engine with `voz_por_perfil` (e.g. `{"Priscilla":
"voicebox"}` via `set_config`): that engine is tried first, the other one is the
fallback with the same voice, and it never changes the routes declared in
`voice_setup`. It clones from the Voicebox voice's sample,
so preset voices keep using Voicebox. Install only if they ask: `npm run
omnivoice:install` downloads ~8 GB (Python 3.12, torch CUDA, weights) into
`%LOCALAPPDATA%\lagrange-omnivoice`. Tell them the weights are CC-BY-NC
(non-commercial use).

#### Voice chat (optional)

In `voice-chat/`. Once Voicebox has a voice, they can
talk with agy: `python voice-chat/text_loop.py` (console, no extra
dependencies) or `python voice-chat/voice_loop.py` (microphone), which first
needs `pip install -r voice-chat/requirements.txt`. Tell them three things
before they start:
- launch it **from the project folder**: agy runs its commands there;
- it has a brake: agy does not run commands, use MCP tools (browsing included)
  or read pages until they say "sí" to the question the chat asks, and that
  "sí" gives that one turn full permissions ("pará" stops it, microphone only);
- agy does not gate file writes, so the chat says when agy changed a file
  without asking. Commands already allowed in agy's own `settings.json`
  (`permissions.allow`) run without a question.

#### Default voices

Without a `voice_setup` (and without an identity voice for
the session, below), `say` and `narrate` with no `voice` return the text
without audio (`setup_required`) and never start Voicebox: that is deliberate. Offer to write one with `set_config
voice_setup` after checking the real profiles with `narrate_voices` (it never
starts anything). In Lagrange Desktop, **Ajustes → Voz** edits the same things
without JSON and can test a voice. **A voice per Claude account** (optional): if
`identidad_sesion` names their accounts (the status-line identity), each one can
have its own voice with `set_config identidad_voz: { cuenta, es, en, idioma }`
(global only; it writes only the `voz` block). The account must already have a
`nombre` there: `nombre`, `emblema` and `color` are edited by hand in
`~/.claude/antigravity.json`, no tool writes them. Then, in a Claude Code session,
`say`/`narrate` without `voice` or `soul` speak with that account's voice, and
the spinner shows the identity name. Codex and opencode sessions use
`voice_setup`.

In opencode, `voice_setup` is the default voice; the per-account identity voices
(`identidad_voz`, FEAT-133) only apply to Claude Code sessions.

#### Port and platform

Non-default port: `voicebox_url` / `voicebox_port` on the narration tools, or
persist it with `set_config`.

**Outside Windows**, the *synthesis* goes over HTTP and works anywhere Voicebox
is listening, but the bridge only knows the on-disk location of the generated
`.wav` files on Windows (`%APPDATA%\sh.voicebox.app`). On Linux or macOS, voice
notes therefore fail with a message saying so, immediately rather than after a
timeout. If they do have Voicebox there, `VOICEBOX_DIR` points at the directory
containing `generations/` and `captures/`. If they do not, say plainly that this
track does not apply on their platform and move on — nothing else in the bridge
depends on it.

### Track C — Telegram outbound

This is the track with real friction, and the `.env` location is the part people
get wrong. Take the exact durable path from `telegram_bridge_status` output
(field: *Ubicación duradera recomendada* / *Estado compartido → Directorio de
datos*) rather than typing a path from memory — it differs per platform and can
be overridden by `TELEGRAM_BRIDGE_DATA_DIR`.

Guide them through:

1. **Bot token** — message [@BotFather](https://t.me/BotFather), `/newbot`, follow
   the prompts. It replies with a token. *They keep it; you never see it.*
2. **Numeric user ID** — message [@userinfobot](https://t.me/userinfobot); it
   replies with their ID. This one is not a secret, but there is no reason to
   have it in the chat either.
3. **Create the file** at the durable path the status tool reported, containing:
   ```
   TELEGRAM_BOT_TOKEN=<the token from BotFather>
   ALLOWED_USER_IDS=<the numeric id from userinfobot>
   ```
   Point out *why* that path and not next to the code: every plugin version
   installs into its own directory and an update leaves a `.env` there behind,
   silently. `telegram-bridge/.env.example` documents the full search order and
   the other optional settings.
   If they would rather not keep the token in plain text, it can live in
   KeePassXC instead (Configuration wiki, *Secrets in KeePassXC*): once the
   bridge works, they run `node <plugin-root>/scripts/secretos.mjs asociar`,
   then `migrar` and `probar`, themselves. The script never prints a value.
4. **Verify by effect** — call `telegram_notify` with a short test message and
   ask whether it arrived on their phone. If it fails, the error now lists every
   path that was searched; read it back to them rather than speculating.

Common outcomes worth naming:
- *"No hay usuarios configurados"* → the `.env` was not found where the process
  looked. The error enumerates the paths; compare with where they saved it.
- Notification reports success but nothing arrives → they have never sent a
  message to their own bot. Telegram will not let a bot open a conversation;
  they must send it `/start` once.
- Wrong `ALLOWED_USER_IDS` → the bot ignores them silently by design. Re-check
  the ID from @userinfobot.

### Track D — Bidirectional daemon (optional)

Only needed to message the bot *from* the phone or answer `telegram_ask`.
Outbound notifications and voice notes work without it.

Installing a service is the user's step: give them the commands. The
commands are the same on every platform — a dispatcher picks the right service
manager:

```bash
git clone https://github.com/KZvilla/lagrange-agent-runtime.git
cd lagrange-agent-runtime
npm install --prefix telegram-bridge
npm run bridge:daemon:install
```

| Platform | Service manager | Logs |
|---|---|---|
| Windows | Task Scheduler, at logon | `telegram-bridge/daemon.log` |
| Linux | `systemd --user` | `journalctl --user -u lagrange-telegram-bridge` |
| macOS | **not supported** — `npm run bridge` in a terminal, or write your own launchd unit | — |

Explain why it must come from a clone: the installer refuses to run from a
managed plugin directory, on both platforms, because the scheduled task and the
systemd unit each store an **absolute path**. Installed from
`plugins/cache/…/<version>/`, the daemon would stay pinned to that version
forever — and since updates do not delete old versions, it would keep running
stale code with nothing failing to reveal it.

**On Linux, do not skip the linger step.** A `systemd --user` service stops when
the user's last session ends and does not start at boot. The installer detects
this and prints the fix, but confirm they ran it:

```bash
sudo loginctl enable-linger $USER
```

Without it the daemon looks fine right after installing and is silently gone
after the next reboot — which is exactly the sort of failure that gets blamed on
the bridge rather than on the missing setting.

Credentials and state are shared, so the clone uses the same `.env` and the same
`state.json` as the installed plugin. They do **not** configure anything twice.

Verify with `telegram_bridge_status`: the service should be `Running` (Windows)
or `active` (Linux) with a live PID. Then have them send `/status` to the bot
from their phone. `npm run bridge:daemon` gives the platform-native view, and on
Linux additionally reports the linger state.

### Track E — Lagrange in the statusline (optional)

**opencode:** this track relies on Claude Code's `statusLine.command` contract,
which opencode does not have. In opencode, skip Track E entirely.

This track is **Claude Code only in the current MVP**. Codex does not consume
Claude Code's `statusLine.command`; when the active host is Codex, report the
limitation and skip this track without editing `~/.claude/settings.json`.

The script adds one line with what needs attention (bridge down, another account on a
newer plugin, memories in quarantine) and one for voice. Its file name,
`fanout-statusline.js`, comes from the `fanout` tool, retired in 4.0.0; installed
status lines point at it, so it stays.

**Diagnose first, and never silently overwrite a customized statusline** —
this is the one track where "just install it" would actively break something
the user already has (most commonly `claude-hud`).

1. Read `statusLine.command` from `~/.claude/settings.json`. Three cases:
   - **Not set** — nothing to preserve; skip straight to step 3.
   - **Already our own `fanout-statusline.js`** — track is already active;
     report that and stop.
   - **Anything else** (their own script, `claude-hud`, etc.) — this is the
     one to preserve.

2. If there's something to preserve, save it as the delegate **before**
   touching `statusLine.command`, via:
   ```
   set_config(scope: "global", fanout_statusline_delegate: "<the exact command string from step 1>")
   ```
   Do this before step 3, never after — if it fails, nothing has been
   overwritten yet.

3. Rewrite `statusLine.command` to resolve the installed plugin's *latest*
   version at each invocation, the same way `claude-hud`'s own statusline
   command does (never hardcode today's version
   string — the plugin's version directories are never deleted on update, so
   a pinned path silently runs stale code forever, same failure mode already
   called out for the Track D daemon):
   ```
   plugin_dir=$(ls -1d "${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/plugins/cache/*/lagrange/*/ 2>/dev/null | sort -V | tail -1); exec "node" "${plugin_dir}mcp-server/fanout-statusline.js"
   ```
   If a delegate was saved in step 2, `fanout-statusline.js` runs it itself
   and prepends its output — the statusline command in settings.json only
   ever needs to point at our script.

4. **Verify by effect**, not by assuming the edit worked: confirm the
   statusline still renders whatever it rendered before (if there was a
   delegate), and that running the script by hand with `{}` on stdin exits with 0.

5. **Reverting**: restore `statusLine.command` to the value saved in
   `fanout_statusline_delegate` (or unset it if there was none), then clear
   `fanout_statusline_delegate` with `set_config`.

### Track F — A second Claude account (optional, Claude Code only)

This track prepares the folder of a second Claude account (for example
`~/.claude-work`) so it can be used side by side with the default one, with a
`claude-work` command, without `/logout` and `/login`. It is **Claude Code
only**: it works on Claude Code's own folder layout. In Codex or opencode,
report that and skip it.

**opencode note:** Track F prepares a Claude Code account folder. From opencode, only walk through it if the user uses Claude Code too; the `claude-work` command is for their terminal.

**The login is always the user's.** Never start, read or copy a session or a
credential. The user runs `claude-work` and `/login` themselves.

**Only act inside the new folder, and only after an explicit "yes"** to a plan
that lists the exact paths and commands. Everything already in place is
reported and left alone; anything that exists but differs (a real folder where
a junction would go, a `settings.json` of their own) is never overwritten —
report it and ask. Running the track twice must change nothing.

0. **Diagnose (read-only).**
   - Does the target folder exist? Are `agents/`, `skills/` and `commands/`
     there, and are they links or real folders? Is there a `settings.json`?
   - Is the command already defined: the `claude-work` function in `$PROFILE`,
     or the alias in `~/.bashrc` / `~/.zshrc`?
   - Is it logged in? Run `claude auth status --json` with `CLAUDE_CONFIG_DIR`
     pointing at the folder, and read `loggedIn` and `configDirectory` — it
     reports the account, never a token.
   - Is it in `motores.cuentas`? Read `~/.claude/antigravity.json` (a missing
     file means no accounts and no roles yet).
1. **The folder.** `~/.claude-work` by default; the user picks the name. As a
   Lagrange account it must be lowercase letters, digits and hyphens, up to 32
   characters, and not `principal` (reserved for the default folder).
2. **Links to `agents/`, `skills/` and `commands/`** of `~/.claude`, only where
   the source exists and the target does not: a junction on Windows
   (`New-Item -ItemType Junction`, no admin rights needed), `ln -s` on Linux and
   macOS. Do **not** link `hooks/`: hooks live in `settings.json` with absolute
   paths to `~/.claude/hooks/`, so the copy in step 3 already brings them, and
   linking the folder would make both accounts share the hooks' state.
3. **`settings.json` is copied, never linked**, and only if the target has none
   (if there is no source `settings.json`, skip this step). A link breaks on
   Claude Code's atomic writes, and a `/model` in one account would change the
   other. Before writing the copy:
   - **Remove credentials.** From its `env` block drop every variable that
     overrides the folder's login — `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`,
     `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_OAUTH_REFRESH_TOKEN`,
     `CLAUDE_CODE_OAUTH_SCOPES`, `ANTHROPIC_PROFILE`,
     `ANTHROPIC_FEDERATION_RULE_ID`, `ANTHROPIC_ORGANIZATION_ID` — and
     `apiKeyHelper`. Tell the user which names were removed, never the values.
   - **Plugins.** Ask whether they want the same plugins there. If yes, keep
     `enabledPlugins` and `extraKnownMarketplaces` and tell them to reinstall
     the plugins from the marketplace inside the new account
     (`installed_plugins.json` holds absolute paths and is not copied). If no,
     drop both keys.
   - **Statusline.** If `statusLine.command` looks for plugins under
     `…/plugins/cache/` (Track E and `claude-hud` do), it fails in the new
     account until the plugins are reinstalled. Drop it from the copy if they
     will not reinstall them; keep it, with that warning, if they will.
4. **Never create, copy or link** `projects/`, `sessions/`, `.claude.json`,
   `.credentials.json` or `plugins/`. Those belong to each account; the memory
   of a project is brought over with `recall`, not copied.
5. **The command — the user pastes it.** Give them the exact block and where it
   goes; do not edit their shell profile yourself.
   PowerShell (`notepad $PROFILE`, then `. $PROFILE`):
   ```powershell
   function claude-work {
       $oldConfig = $env:CLAUDE_CONFIG_DIR
       try {
           $env:CLAUDE_CONFIG_DIR = "$HOME\.claude-work"
           & claude @args
       }
       finally {
           if ($null -eq $oldConfig) { Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction SilentlyContinue }
           else { $env:CLAUDE_CONFIG_DIR = $oldConfig }
       }
   }
   ```
   bash or zsh (`~/.bashrc` or `~/.zshrc`):
   ```bash
   alias claude-work='CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude'
   ```
   Warn them never to set `CLAUDE_CONFIG_DIR` globally (`setx`, or a permanent
   `$env:` line in `$PROFILE`): plain `claude` would then use the second account.
6. **Login.** In a new terminal, the user runs `claude-work` and `/login`.
7. **Register it in Lagrange** (for `recall`, or to assign it to a role).
   `set_config` with `motores.cuentas` **replaces the whole table**, and so does
   `motores.roles` — that is how an account or a role is removed. So: read the
   current `motores.cuentas` and `motores.roles` from
   `~/.claude/antigravity.json` (empty if missing), then write the **complete**
   accounts table (the existing ones plus the new one) — and, to give a role
   the account, the **complete** roles table with that one change. Show the
   user both tables before and after.
   ```
   set_config(scope: "global", motores: { cuentas: { <existing…>, work: { configDir: "~/.claude-work" } } })
   ```
8. **Verify by effect.**
   - `claude auth status --json` with the folder: `loggedIn` and the expected
     `configDirectory`.
   - From a session of the default account, `recall` without `from` lists the
     new account.
   - **Probes only if a role uses the account.** `soul action:"agent"
     probes: true` runs the isolation probes of `claude@<account>` only for
     accounts that some Claude role uses, and they cost five short Haiku calls
     on that account. Say so before running them. With no role, there is
     nothing to probe: the account is only used by `recall`.
   - **Same Lagrange version in both accounts.** Each account has its own copy
     of the plugin (`installed_plugins.json` is per account), so after a release
     one of them can lag behind, and an open session keeps running the code it
     started with. `telegram_bridge_status` lists this session's version, the
     daemon's and each account's, and prints the update command when they
     differ. Update each account from its own folder and restart its sessions.

9. **Before closing, two warnings.** Do not restart the Telegram daemon from a
   `claude-work` terminal: the bot's interactive session would inherit that
   folder. And a project's memory is brought over with `recall`, never copied.

### Track G — DeepSeek and OpenCode Go (optional)

agy stays the main actor. These two providers are understudies, and each needs
its own API key:

- **DeepSeek** (`deepseek-flash`): for Souls and their consolidation only.
- **OpenCode Go** (`deepseek-v4.1-flash` by default, served by an OpenCode Go subscription;
  since 4.5.0 also `glm-5.3` and every chat model of Go's catalog that speaks
  chat-completions, and since 4.6.0 the ones that speak Responses, Messages or
  Google's API (Go translates them; off with `motores.opencode-go.modelos_traducidos`),
  each after its probe passes): for Soul chat turns and voice-chat
  consolidation, `texto`, and the read-only roles. It can also be the agy fallback.
  Models Go declares as training on what they get are never used unless the user
  turns on `motores.opencode-go.modelos_que_entrenan`.

1. **The key goes in the bridge `.env`**, the same file as the Telegram token (the
   durable path `telegram_bridge_status` reports): a line `DEEPSEEK_API_KEY=…` or
   `OPENCODE_GO_API_KEY=…` (never `OPENCODE_API_KEY`, which is the opencode
   CLI's). The **user** pastes it; never ask for it in chat, never write it
   yourself, never put it in `antigravity.json` (there is no field for it).
   The line can also be a KeePassXC reference (`DEEPSEEK_API_KEY=keepassxc:deepseek`):
   `node <plugin-root>/scripts/secretos.mjs migrar` moves a pasted key there.
   Then `telegram_bridge_status` says *key en KeePassXC*.
2. **Restart the daemon** (the user runs `npm run bridge:daemon:update`) so the
   engine sees it.
3. **Choose the Soul**, in the **global** config only (a project file cannot do
   it): `set_config(scope: "global", motores: { roles: { "alma:<soul>":
   { motor: "deepseek", modelo: "deepseek-flash" } } })`, or the same with
   `{ motor: "opencode-go", modelo: "deepseek-v4.1-flash", esfuerzo: "low" }`;
   Desktop does it too, in Ajustes → Motores. `motores.roles` replaces the
   whole table, so read the current one and write it complete (Track F, step 7).
4. **Optional fallback:** `set_config(scope: "global", fallback_agy:
   "opencode-go")` lets Go pick up `agy`'s texts, Soul chat and consolidation when
   `agy` cannot; it does not cover audits, reviews or plans.
5. **Verify by effect:** `telegram_bridge_status` says *key configurada* for that
   provider; Desktop shows the DeepSeek balance under Ajustes → Motores, or
   the OpenCode Go quota windows in the Soul panel; one `/charla` with that Soul
   answers, and the footer names the engine (`deepseek` or `opencode-go`).
6. **Say the limits:**
   - DeepSeek: no live streaming (the reply arrives whole), and if it fails the
     turn fails (no fallback to Claude).
   - OpenCode Go: if it fails the turn repeats on agy; its terms target coding
     agents.

### Track H — Native opencode (optional, opencode >= 2)

The plugin (`id: lagrange`) lives in opencode's **global** plugin folder; its source
is `.opencode/lagrange-plugin.js`, outside `.opencode/plugins/` on purpose: opencode
loads that folder by itself and refuses two plugins with the same id (BE-167). Inside
the clone opencode also loads `opencode.json` and the addon
`.opencode/plugins/lagrange-addon.js` (its own id), which only injects the session id
while the global copy is missing. So opencode needs, here and in any **other**
project, a **global copy of the plugin** and an MCP entry with an **absolute** path,
plus `LAGRANGE_HOST=opencode`. The track is to **install, verify and refresh** that copy;
`scripts/opencode-setup.mjs` does the work. It is plain Node with no dependencies and it
never installs opencode. It also copies the commands (`/lagrange-setup`, `/lagrange-audit`
and the rest) to `<config dir>/commands/` and these skills to `<config dir>/skills/lagrange-*`,
so they work in any project, not only inside the clone.

**Where the script is.** This skill may be the global copy: then it has no `scripts/` and no `mcp-server/`
next to it. Inside a clone, `<root>` is the clone root. Anywhere else, read
`raiz` from `<config dir>/plugins/lagrange-tui/lagrange.json` (the setup writes it; the config
dir is `~/.config/opencode` unless `OPENCODE_CONFIG_DIR` or `XDG_CONFIG_HOME` says otherwise):
that is the copy of the plugin the integration came from. If that file is missing, or its
folder no longer has `scripts/opencode-setup.mjs`, take the newest copy in the Claude Code
cache:
   ```
   plugin_dir=$(ls -1d "${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/plugins/cache/*/lagrange/*/ 2>/dev/null | sort -V | tail -1); node "${plugin_dir}scripts/opencode-setup.mjs" --diagnose
   ```
With neither, Lagrange is not installed here: say so and stop. Do not hand someone a copied
`SKILL.md` alone and expect it to work: copy the plugin or the clone.

0. **Diagnose, read-only:**
   ```
   node "<root>/scripts/opencode-setup.mjs" --diagnose
   ```
   Show the user the host, whether their working directory is inside a clone (here
   it will be), the Lagrange version of the script, the effective opencode config
   (`opencode.json` or `opencode.jsonc`, and which one wins), the shape of the MCP
   entry, the global plugin (is it stale?), its TUI part (`plugins/lagrange-tui/tui.js`,
   the bridge that tells Lagrange Terminal the pane's session, a pending permission
   and the end of a turn; the global plugin then takes the messages from other
   panes and injects them as a system notice) and the proposed actions. `--json` gives
   the exact fields. `--probe` also asks opencode (`mcp list`, `plugin list`,
   `debug paths config`); it talks to opencode's background service and `debug
   paths` creates directories, so it is opt-in and reflects that service's state.
1. **Apply,** with the same `<root>`, also inside the clone (since BE-167 `insideClone` only informs):
   ```
   node "<root>/scripts/opencode-setup.mjs" --apply --yes
   ```
   The global copy and the MCP path then point at this clone, and the copy goes stale
   each time `.opencode/lagrange-plugin.js` changes: run the track again after that.
   `--cwd <dir>` measures another directory instead of the current one. If the TUI
   shows `lagrange@Plugin fail` with no reason, ask the server:
   `opencode api get "/api/plugin?location[directory]=<clone>"` gives each plugin's
   state and error; `Duplicate plugin ID` means an old `.opencode/plugins/lagrange.js`
   is still on disk. Explain each proposed action first and ask for an explicit yes; without `--yes`
   it refuses and writes nothing. It backs up what it replaces to
   `<config dir>/.backups/` (five of each kind), writes atomically, aborts before
   touching anything if the config needs a human (both entry shapes, a `remote`
   entry, unreadable JSON, a newer copy in the Claude Code plugin cache unless
   `--force`), and a second run changes nothing.
2. **Verify by effect, in a later run.** The new state is not visible right away:
   restart opencode (or run `opencode reload`), then `--diagnose --probe` or
   `opencode mcp list` and `opencode plugin list`, and look for a single `lagrange`
   connected and the plugins `lagrange` and `lagrange-addon` listed. Measured with opencode 2.1.4: right after
   `--apply`, the first `mcp list` still said «No MCP servers configured»; only after
   `opencode reload` did it say «✓ lagrange connected», so do not trust a check made
   before the reload.
3. **A `.jsonc` config is never rewritten** by `--apply --yes` (only `--mcp-server <path>`, which Lagrange
   Desktop uses, replaces the path in the `lagrange` entry's `command` and nothing else). The script prints a merge fragment with
   `"type": "local"` and where it goes; the user pastes it. If `opencode.json` and
   `opencode.jsonc` both exist, opencode reads the `.jsonc`: say so and leave the
   `.json` alone.
4. **Refresh after every release.** The global plugin, the commands, the skills and the
   MCP path are frozen at the version that ran the script, and nothing updates them by itself.
   A command or skill that a later version drops is not deleted from the config dir. If the clone
   moves or is deleted, the absolute MCP path stops existing.
5. **Limits to say out loud:** opencode >= 2 only; no npm publishing; no secrets read
   or written; `LAGRANGE_HOST` goes only in opencode's own config; always restart or
   reload before verifying. DeepSeek/OpenCode Go for Souls are Track G, above.

**Guardas and the damage preview (FEAT-187 + FEAT-188).** The global plugin also
installs, through opencode's `permission.evaluate`, the same `guardas` of
`~/.claude/antigravity.json`: a matching `shell` command asks with the rule's
reason, or denies with `guardas_efecto: "deny"`. OpenCode's `--auto` auto-approves
the ask, so use `deny` for an unattended session where the guard must hold. If no
rule matches, it measures a destructive command and asks (`ask`) when it would
follow a link, delete tracked files, lose commits in a forced push, or kill every
`node`. It only sees opencode's `shell` tool, not `run` or MCP tools, and a
rule's `raiz` is compared against the session directory, not the tool's `workdir`.
No extra configuration: the rules are the ones Claude Code already uses.

### Track I — Local ComfyUI for Soul images (optional)

Since 2.18.0 a Soul can make an image in its reply (`imagenes` in the global
config, on by default). The order of providers is `comfyui` first, then
`antigravity` (agy's `image-generator`): without ComfyUI everything still works
through agy, which spends agy quota and returns JPEG 1K. ComfyUI runs on the
user's GPU, costs no quota and takes a photo as a reference (img2img).

**Installing it is the user's job; you never download anything.** Walk them
through it:

1. **ComfyUI portable for Windows** (NVIDIA): from the ComfyUI GitHub releases,
   the `ComfyUI_windows_portable_nvidia` 7z. Extract it anywhere outside the
   plugin clone (for example `C:\ComfyUI`).
2. **The SDXL checkpoint:** `sd_xl_base_1.0.safetensors` (from Stability AI on
   Hugging Face) goes in `ComfyUI\models\checkpoints\`. It is about 7 GB and
   needs roughly 8 GB of VRAM; with Voicebox or OmniVoice loaded at the same
   time it may not fit (Track B, GPU memory).
3. **Start it on 8188, loopback only:** `run_nvidia_gpu.bat` listens on
   `127.0.0.1:8188` by default. Do not add `--listen`: Lagrange only accepts a
   loopback URL (`127.0.0.1`, `localhost` or `[::1]`) and rejects anything else.
4. **Verify by effect:** `GET http://127.0.0.1:8188/system_stats` answers JSON
   with the GPU and its free VRAM. From Lagrange Desktop, Ajustes → Imágenes →
   **Probar conexión** does the same (`POST /api/v2/imagenes:probar`).
5. **Nothing to configure for the defaults:** URL `http://127.0.0.1:8188`, model
   `sd_xl_base_1.0.safetensors` with the `sdxl` profile (30 steps, CFG 7), 300 s
   per image, and the plugin's workflow for each case. Another family (Flux,
   Kontext, Fill, Lightning) has its own profile and templates since 2.19.0: the
   user only picks the model in Ajustes → Imágenes. Their own workflow (exported
   in **API format**, with markers) goes per profile and case there too. The
   markers, the profiles, the LoRAs and the custom nodes that inpainting needs
   are in the wiki page «Image Models» (`wiki/Image-Models.md`).
6. **One image in a chat:** ask a Soul for one («dibujame un gato»). The footer
   says «🖼️ va a hacer una imagen», and the image arrives by itself when it is
   ready (Telegram sends it as a photo; the terminal shows it under the reply).
   The first one, cold, pays the model load.
7. **Say the switches:** Ajustes → Imágenes in Desktop (on/off,
   provider order, per Soul); `/cancel imagen` cuts what is queued;
   `/otra` replying to an image makes another version, `/variar` a variation of it. Turning images off stops
   the queue at once.

### Track J — Lagrange Desktop (optional, Windows)

Lagrange Desktop is the Windows app: a terminal with persistent sessions, the
Souls' chats, Ajustes and the daemon dialog. It talks to the daemon through the
v2 API, so it needs Track D running.

1. **The inventory, in the terminal:** the «Instalación» dialog shows the same
   inventory as `scripts/inventario.mjs`, plus a group of its own (the
   terminal's exe, data and settings), and opens the folder of anything that is
   there.
2. **Downloads:** from that dialog the user downloads a missing image model that
   has a known source (one at a time, verified by SHA-256 before it lands in
   ComfyUI's `models\` folder). Only the user starts one; you never do. Hugging
   Face and Civitai need a token: `HF_TOKEN` and `CIVITAI_TOKEN` in the bridge
   `.env`, or the KeePassXC entries `lagrange://huggingface` and
   `lagrange://civitai` (Configuration wiki, *Secrets in KeePassXC*). Never print
   them.
3. **Claude Code and each account's plugins:** the «Claude» tab of the daemon
   dialog updates them in a visible pane, with the right account.

## After a Lagrange update

Three things keep running the previous version until someone refreshes them. If
the user says something stopped matching after an update, check these first;
`telegram_bridge_status` lists the version of this session, the daemon and each
account, and prints the update command for whichever lags behind.

- **The daemon** (Track D): the user runs `npm run bridge:daemon:update` from the
  clone.
- **Each Claude account** (Track F): every account has its own copy of the
  plugin. Update each one from its own folder and restart its open sessions.
- **The opencode copy** (Track H): run that track again; nothing updates it by
  itself.

## Step 3 — Close honestly

Summarize what is now working and what they chose to skip. If a track failed,
say so plainly with the actual error — do not report a setup as complete because
the steps were followed. The whole point of verifying by effect is that
following the steps and it working are different things.
