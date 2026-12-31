# Telegram Bridge

The Telegram tools (`telegram_notify`, `telegram_ask`, `telegram_send_voice` and `narrate`'s `send_telegram`) need
your own bot token and chat id. **No install channel creates or copies them for you.** `/lagrange:setup telegram`
walks you through the steps and verifies the result, but deliberately never asks for the token in the chat and never
writes the file: anything typed in a session is stored in the session log, and the summary sends that log to a model.

## Setup

1. Get a bot token from [@BotFather](https://t.me/BotFather).
2. Get your numeric user id from [@userinfobot](https://t.me/userinfobot).
3. Copy `telegram-bridge/.env.example` to the durable location and fill in `TELEGRAM_BOT_TOKEN` and
   `ALLOWED_USER_IDS`.

`/lagrange:setup telegram` never asks for a secret and never writes the file for you.

## Where the `.env` lives

`.env` is git-ignored, so no install channel brings it along. It is searched in this order; the first one that
exists wins:

| # | Location | Survives `claude plugin update`? |
|---|---|---|
| 1 | `$TELEGRAM_BRIDGE_ENV_FILE` | Yes |
| 2 | `<plugin>/telegram-bridge/.env` | **No** |
| 3 | `<plugin>/.env` | **No** |
| 4 | `%LOCALAPPDATA%\antigravity-telegram-bridge\.env` (or `$XDG_STATE_HOME/...`) | **Yes** |

If you installed from the marketplace, use row 4: each version installs into its own directory and an update creates
a new, empty one. A `.env` in rows 2 or 3 is left behind. The failure is quiet: the next Telegram call reports
`No hay usuarios configurados` and lists every path it searched.

A dev checkout keeps its own `.env` next to the code. The two copies share runtime state (`state.json`,
`bridge.lock`) in the durable directory, which is what lets an installed `telegram_ask` be answered by a daemon
running from a clone.

The bidirectional bot (`telegram-bridge/bot.js`, `npm run bridge`) is only needed to message the bot *from* your
phone to start tasks or answer `telegram_ask` prompts. Outbound notifications and voice notes work without it.

## A bot per Soul

`TELEGRAM_BOTS` adds bots to the same `.env`, each tied to a Soul:

```dotenv
TELEGRAM_BOTS=alya
TELEGRAM_BOT_ALYA_TOKEN=333:CCC
TELEGRAM_BOT_ALYA_VINCULO=alma:alya
TELEGRAM_BOT_ALYA_USUARIOS=123456789   # optional; subset of ALLOWED_USER_IDS
```

A Soul's bot *is* that Soul: free text talks to it, and in private it only accepts `/charla`, `/alma`, `/pendientes`, `/cancel`, `/otra`, `/variar` and `/help`;
anything else points to the general bot. What the Soul says on its own (`say`, `narrate`, console schedules with
*notify Telegram*) goes out through its bot. A misconfigured bot is left out with the reason in the banner, log and
`telegram_bridge_status`; the general bot and the rest keep working.

### From the Soul's Panel

Since 4.30.0 the daemon can add, change and remove a Soul's bot without a restart, and Lagrange Desktop shows it in the Soul's
Panel (*Ajustes*). Paste the token from @BotFather there, or name an entry you already have in KeePassXC.

- **The token goes to KeePassXC**, never to the `.env` in plain text: the `.env` gets `keepassxc:telegram-<name>`. An entry with
  another value is not overwritten; the new one gets a number. Without an association with KeePassXC it is refused (see
  [[Configuration]]). A literal token you wrote by hand keeps working.
- **Before saving**, the token is checked with Telegram, and a bot that is already the general one or another Soul's is refused.
  If any step fails, nothing changes and the previous bot keeps running.
- **Removing it** deletes that bot's lines from the `.env`, stops it and closes its tables. The KeePassXC entry and the bot in
  @BotFather stay: delete those yourself. The Soul, its memory and its chats are not touched. A turn in progress still gets its answer.
- **Only that bot's lines and `TELEGRAM_BOTS` change** in the `.env`; comments, order and line endings stay.
- **Who can write to it** is not chosen there: `ALLOWED_USER_IDS`, or `TELEGRAM_BOT_<NAME>_USUARIOS` if you set it.

The routes are `GET`, `POST` and `DELETE /api/v2/sujetos/<soul>/bot`. No answer, event or log line carries the token.

A Soul's bot never holds the daemon back. If its token is in KeePassXC and the database is locked or closed, the daemon starts
anyway, what the Soul says goes out through the general bot, and the Soul's bot joins when the token can be read. The daemon never opens the KeePassXC window by itself (since 4.31.0, see
[[Configuration]]): unlock it yourself, or press *Desbloquear KeePassXC* in Lagrange Desktop. If a bot is still waiting after one
minute, the general bot says so once; `telegram_aviso_keepassxc: false` turns that off. A missing entry leaves out only that bot. Before 4.30.0 either one stopped the whole daemon.

## The Soul table

Since 4.29.0, a private group with you and up to three Souls' bots can be a *table* (`/mesa`): you talk to them there, and they
answer each other where you can see it. Each bot can live on a different PC, with its own daemon.

1. In @BotFather, for each Soul's bot: **Bot to Bot** on, **Restrict bot usage** off (with it on, Telegram does not deliver what
   other bots write), **Allow Groups** on. To talk to them without commands, also turn **Group Privacy** off (`/setprivacy` →
   *Disable*) before adding the bot: if it is already in the group, remove it and add it again. Once they are in, turn **Allow
   Groups** off, so nobody else can add them anywhere. The general bot stays out: keep its restriction.
2. Create a group with only you and those bots, none of them as admin.
3. In the group: `/mesa@RemBot si @RamBot`. Since 4.34.0 one command opens the table for every Soul whose bot runs in the same
   daemon, or for none if one of them is not in the group, is not connected or does not have you among its users. For a Soul on
   another PC, the reply carries the command to send to its bot. `/mesa@RemBot no` closes it the same way; `/mesa@RemBot` tells
   how it is. Before 4.34.0, send it once per bot.

- **Talking** (since 4.34.0, with privacy mode off). Write as you would to anyone. Start with a Soul's name to talk to it (*Rem,
  what do you think?*), or put it at the end after a comma; with two names (*Rem y Ram, …*) both answer. Without a name, the last
  one you talked to goes on. A name in passing calls nobody: *Rem, ask Ram what she likes* is for Rem, who decides whether to ask.
  A name wins over a reply. A Soul on another PC is called with its `@username` or by replying to it: its name is not known here,
  so the Soul you were talking to may answer instead.
- **With privacy mode on**, or before 4.34.0: reply to a Soul's message or write `/charla@RemBot …`; for several,
  `/charla@RemBot /charla@RamBot …`. When a Soul names another one, Lagrange adds the command.
- **What privacy mode off means.** Telegram hands the bot everything written in its groups. Lagrange drops, unread and unsaved,
  whatever is not from an open table, and logs one line per person and group, then at most one an hour. To go back, turn it on.
- **The brake.** A Soul answers other Souls 3 times in a row at most (`telegram_mesa_vueltas`, 0 to 6), then waits for you to
  write; also 5 seconds apart and 20 an hour. Since 4.34.1 whatever you say to one resets the count of every Soul in this daemon,
  so the one it asks can answer; before, only of the one you talked to. The count survives a restart. With N Souls, one message of
  yours costs at most N + 3 × N replies.
- **Who can talk.** Only you and the bots you named, only in that group. The number of members is checked when the table opens,
  before each reply and right before sending it. If it changes, or someone else writes, the table closes for every Soul, and one of
  them says so with the command to open it again (tap to copy). Anything else in a
  group is ignored: commands, buttons, reactions, files.
- **Nothing is kept.** At the table a Soul knows who it is and what it remembers of you, but it does not see your private chat's
  recent history, and it writes no memory, diary or thread. It has no tools there. Tell it in private what you want it to keep.
  What it remembers of you can come up in the group, where the other Souls read it.
- `/cancel` in the general bot, or `/cancel alma`, cuts a reply on its way.

## Jobs: which project and which engine

Since 4.27.0, `/plan`, `/run`, `/resume`, free text and *Ejecutar cambios* follow your configuration, like the MCP tools:

- **Project.** `/proyecto` shows buttons with `WORKSPACE_DIR` and the git repositories `/claude` offers: the ones Claude Code
  trusts and those in `sesiones_claude.directorios`, minus `deny_paths` and whatever `ALLOWED_WORKSPACES` leaves out. The
  choice is per chat (or per topic), `/diff` uses it too, and it starts a new session. Without one, `WORKSPACE_DIR` rules as before. A path
  never travels from Telegram, only an id that is looked up again each time.
- **Engine.** `/plan` and free text use the `plan` role, `/run`, `/resume` and *Ejecutar cambios* the `run` role (see
  [[Configuration]]). With the role on `agy`, or none, everything runs as before, and `agy_modo: "manual"` still stops it.
- **On an API engine** a plan reads a copy of the repository, and a run edits files straight in the project folder. There is
  no shell: it cannot run commands or tests. `deny_paths` is enforced, and the project must be a git repository. Before
  writing, the bot says the project, the branch and how many files have uncommitted changes; afterwards, which files it wrote.
- **Following a job.** These engines keep no conversation, so the bot sends the earlier request and its result along with
  yours. It remembers 10 plans and 10 runs for 7 days (see [Topics](#topics) for the limits with topics); `/reset` starts over and keeps the project.
- **Every `/plan` is a new plan** (since 4.27.2; before, a second `/plan` adjusted the first one). To adjust a plan, reply to
  its message. Free text without a command adjusts the plan the chat is following: the last one you made or adjusted, until
  `/reset`, `/proyecto` or *Descartar*. Each plan keeps its own buttons.
- **Discarding a plan** (*Descartar*) forgets it, so your next request starts from scratch, in the same project (since 4.27.1;
  before, the next request reached the engine as a change to the discarded plan). Discarding an old plan leaves alone whatever
  the chat is following now.
- **A plan runs where it was made,** even if you chose another project since. If that project is no longer in the list, it
  does not run.
- Plans from an API engine are saved in the project's `.lagrange/historial/` and show up in Lagrange Terminal
  (`historial_motores: false` turns that off). If the engine cannot run, its configured fallback does; runs have none.

## Headings and tables

Since 4.26.0, the reply to a job (`/plan`, `/run`, `/resume`, free text and the *Ejecutar cambios* button) that contains a
heading or a table arrives as one rich message, with the plan's buttons in it. Everything else looks as before: chats with
Souls, notices, `/diff`, `/logs` and what agents send.

- Lagrange escapes the whole text and writes the tags itself, so tags in a reply are shown as text. Lists stay as text with
  their indentation, and an image link stays as text: nothing is downloaded.
- Only `http` and `https` links are tappable. Telegram does not look for mentions, commands or phone numbers in it.
- If Telegram rejects the message (over 32,768 characters, 500 blocks or 20 columns) or the network fails, the reply goes out
  in chunks as before. After a network cut it can arrive twice, which beats losing it.
- An old Telegram app may not show these messages. Turn them off with `telegram_enriquecido: false` (see [[Configuration]])
  or, with Lagrange Terminal 0.93.0 or later, in its settings: *General → Telegram → Títulos y tablas en Telegram*.

## Live replies, menu and buttons

Since 4.23.1:

- **Live draft.** While a Soul answers, the chat shows “Thinking…” and then the text as it is written. The draft is only a
  preview: the reply arrives as one normal message and replaces it. With another chat ahead in the queue, the usual notice
  comes first. If Telegram rejects a draft, that turn falls back to the old status message. Turn it off with
  `almas_en_vivo: false` (see [[Configuration]]).
- **Stop button.** It cuts only the reply being written, not the queue. Telegram does not say who pressed it, so the daemon
  accepts it only from the private chat of an allowed user and for a draft that is still being written.
- **`/` menu.** Each bot publishes its own commands when it connects.
- **Protected output.** `/diff` and `/logs` cannot be forwarded or saved from Telegram.

In the @BotFather app, **Restrict bot usage** adds a second lock on top of `ALLOWED_USER_IDS`: Telegram itself turns other
users away.

## Topics

Since 4.28.0, each topic of your private chat with a bot is a separate thread. Turn it on per bot in the @BotFather app
(**Threaded Mode**, with **Disallow users to create threads** off) and create topics from Telegram.

- **What a topic keeps to itself:** the work session, the plans and their buttons, the project, `/diff`, `/status`, `/reset`
  and whether you are talking to a Soul. Progress, errors, drafts, images and voice come back to the topic they belong to.
- **Project.** A new topic uses the project of the main chat until you choose one in it with `/proyecto`.
- **What is shared:** the queues, so a job waits for the one in another topic and the notice says so, and `/cancel`, which cuts
  everything. A Soul is the same in every topic, with one conversation and one memory.
- **What stays in the main chat:** anything that does not answer a message of yours, such as reminders, `telegram_ask`,
  notifications and Claude Code sessions started elsewhere.
- **A deleted topic, or the mode turned off:** whatever was on its way arrives once in the main chat, with a line that says so,
  and a plan's buttons work there.
- It remembers 10 plans and 10 runs per topic, up to 20 of each in total. A topic with no messages for 90 days is forgotten.

Without topics nothing changes. Upgrade the daemon before turning the mode on: earlier versions mix all topics into one.

## Daemon from a clone

The installer **refuses to run** from a managed plugin directory (`.claude/plugins/cache/…` or `…/marketplaces/…`)
on Windows and Linux. The scheduled task and systemd unit store an absolute path; each plugin version installs into
its own directory and updates do not delete old ones. A daemon registered from `…/lagrange/0.9.1/` stays pinned to
0.9.1 forever, while the MCP tools run the new code — and nothing fails. Old versions surviving is exactly what
makes it silent.

Run `/lagrange:bridge` to see which copy each half runs, daemon state, the effective `.env` and shared state paths.
`-Force` bypasses the check if you have a case we did not anticipate.

Install it with `npm run bridge:daemon:install`; `npm run bridge:daemon:start` and `stop` manage it. A dispatcher
picks the service manager:

| Platform | Service manager | Logs | Notes |
|---|---|---|---|
| Windows | Task Scheduler, at logon | `telegram-bridge/daemon.log` | — |
| Linux | `systemd --user` | `journalctl --user -u lagrange-telegram-bridge` | Run `sudo loginctl enable-linger $USER` or it stops at logout |
| macOS | **not supported** | — | Run `npm run bridge` in a terminal or write your own launchd unit |

macOS ships no launchd unit on purpose: an untested unit fails at boot with nobody watching. For a dev checkout,
`npm run bridge` starts the bot in the foreground.

## Bot commands

When the bidirectional daemon runs, your private chat becomes a mobile command center for Antigravity and Claude
Code:

| Command | Action |
|---|---|
| `/claude` | List trusted workspaces and launch a detached `claude --remote-control` session with inline buttons |
| `/claude <project> [account]` | Launch in that project with that account |
| `/claude status` / `stop` / `clean` | List, stop or clean remote sessions |
| `/proyecto` | Choose the project this chat's jobs, or this topic's, run in (since 4.27.0) |
| `/plan <task>` | Start a new read-only plan, with buttons to run or discard it, on the engine of the `plan` role |
| `/run <task>` | Start a new job that can edit files, on the engine of the `run` role |
| `/resume <task>` | Continue the last job |
| `/status` | Project, engines, agy version and permissions |
| `/diff [file]` | Uncommitted changes, confined to the project; anything matching `deny_paths` is never shown, but the rest of the content does reach Telegram |
| `/logs [N]` | Last N lines of the daemon log |
| `/queue` / `/cancel` | Inspect or abort queued tasks; `/cancel` also cuts the Soul images in the queue, `/cancel imagen` only those |
| `/otra` | Replying to a Soul's image: another version of it |
| `/variar` | Replying to a Soul's image: a variation that starts from it |
| `/reset` | Clear the conversation context; the chosen project stays |
| `/charla`, `/alma` | Talk to a Soul, inspect or prune its memory |
| `/pendientes [soul]` | A Soul's to-dos and reminders, with buttons (since 4.2.0) |

## Lagrange Desktop's API

The daemon always listens on `http://127.0.0.1:4518` (`4519` inside WSL; `BRIDGE_WEB_PORT` fixes another) for
Lagrange Desktop. Each start writes a new credential to `api-v2.json` in the data directory, and only that Bearer
opens it: a request with a cookie, an `Origin` or a `Sec-Fetch-Site` header (a browser) is refused, the `Host` must be
loopback and there is no CORS. The turns come from `tareas.json`, written only by the daemon; only Telegram tokens
are redacted, so treat it like the conversations `agy` already stores.

> Retired in 4.0.0: the browser console, its phone access through Tailscale, the board, goals, persistent agents
> (`/cast`) and scheduled work (`/cron`). The cards the board had move once to `tablero-retirado.json`, next to
> `tareas.json`; `programaciones.json` and the agents' files stay on disk, unread. A photo or document sent to the
> general bot is saved and answered with its path, to use in a request.
> An old `.env` with `BRIDGE_WEB`, `BRIDGE_WEB_HOST`, `BRIDGE_WEB_TAILSCALE*`, `BRIDGE_PERF` or `LAGRANGE_ORQUESTADOR`
> still starts, with a warning per variable.

## Remote control security

- **Workspace allowlist (`hasTrustDialogAccepted`).** Only projects where you accepted the trust dialog are offered
  in `/claude`; unconfirmed paths are filtered out. With several accounts, the list joins each account's trusted
  projects, and a session only launches with an account that trusts its folder. Lagrange never writes Claude's
  `.claude.json`; a folder no account trusts shows up and launching tells you the command to accept it.
- **`sesiones_claude` (global only).** `directorios` adds folders with `{ modo: "same-dir"|"worktree", cuenta }`,
  `ocultos` hides paths, `cuenta_por_defecto` picks the account and `max_sesiones` (1–10, default 3) caps
  concurrency. `ALLOWED_CLAUDE_WORKSPACES` and `deny_paths` still filter everything. Each session writes its own
  log and runs with its account folder and without Lagrange's secrets.
- **Environment sanitization.** The spawned Claude process strips internal bot tokens.
- **Mobile control.** Once launched, use the official Claude mobile or web UI to approve tool calls and review
  diffs.
