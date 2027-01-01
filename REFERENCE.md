# Lagrange Reference

The [README](README.md) is the front page. This file holds what is derived from the code and gated by `npm test`:
the tool table, the parameter tables, permission fields, slash commands, components and the host capability matrix.

## Table of Contents
- [Slash Commands](#slash-commands)
- [MCP Tools Reference](#mcp-tools-reference)
- [`run` — Full Parameters](#run--full-parameters)
- [`image` — Parameter Reference](#image--parameter-reference)
- [Permission Fields](#permission-fields)
- [Host capability matrix](#host-capability-matrix)
- [Components](#components)

## Slash Commands

| Command | Description |
|---------|-------------|
| `/lagrange:run <prompt>` | Delegate any task to Antigravity (read + write) |
| `/lagrange:plan <task>` | Generate an architectural plan (read-only, no file changes) |
| `/lagrange:review [target]` | Adversarial code review on staged/unstaged diffs or specific files |
| `/lagrange:audit [target]` | Heavyweight, evidence-based adversarial audit (Mode 1: Code vs Plan, Mode 2: Plan vs Repo) |
| `/lagrange:summary [focus]` | Generate structured session summary from Claude Code's raw JSONL logs (`full`, `decisions`, `changes`, `debugging`, `handoff`) |
| `/lagrange:narrate [voice/lang]` | Narrate the latest task/checkpoint with an explicit profile or the configured `voice_setup` route |
| `/lagrange:voices [lang]` | Inspect live/cached profiles, configured roles, languages, and service health without starting providers |
| `/lagrange:research <topic>` | Conduct deep web research with cited sources and structured insights |
| `/lagrange:usage` | Display token telemetry, context saturation, and quota health |
| `/lagrange:bridge` | Diagnose the Telegram bridge: daemon state, which copy of the code each half runs, credentials and shared state |
| `/lagrange:setup [track]` | Guided setup for the optional pieces — Voicebox, Telegram notifications, the bidirectional daemon, a second Claude account, native opencode (`voicebox`, `telegram`, `daemon`, `cuenta`, `opencode`) |


> **Tip:** You can also ask Claude naturally — *"Delegale a agy que resuma esta sesión"*, *"¿Qué voces tengo disponibles?"* o *"Cuando termines, ejecuta la narración con Cloud Finch"* — and it will pick the right tool automatically.

---

## MCP Tools Reference

The tools exposed via the MCP server: `agy_*` tools (the ones whose result Antigravity produces, or that report on it), Lagrange tools without a prefix (your host adds the server's: `lagrange_say` in opencode, `mcp__plugin_lagrange_lagrange__say` in Claude Code), and `telegram_*` bridge tools. `npm test` checks this table against what the server actually registers:

| Tool | Mode | Default Timeout | Description |
|------|------|-----------------|-------------|
| `run` | read + write | 15m | Execute a full subagent session with optional permission guardrails |
| `image` | read + network (no edits/commands) | 10m | Generate or edit an image through agy's built-in `image-generator` subagent; copies the JPEG artifact to a durable path and returns format, dimensions and size. JPEG 1K by default; use the Gemini API for 2K/4K or PNG |
| `plan` | read-only (asked, not enforced) | 15m | Step-by-step architectural / implementation plan; `mode: "consultation"` returns a short second opinion instead (recommendation, why, risks, what would change it, confidence). agy runs on the host (the read-only container was retired in 3.0.0) - see [Isolation and Security Model](https://github.com/KZvilla/lagrange-agent-runtime/wiki/Isolation-and-Security-Model) |
| `review` | read-only (asked, not enforced) | 20m | Adversarial code review on git diffs or specific files |
| `audit` | read-only (asked, not enforced) | 25m | Rigorous adversarial audit with severity rubric (BLOCKER, MAJOR, MINOR); always forces `sandbox=false`. With `agy_modo: "manual"` (FEAT-192) these three tools write a request and return its id (`audit` in the cross-harness queue `.lagrange/auditorias/`, FEAT-195, which any other session can take; `review` and `plan` under `.lagrange/agy/`); you run it in your agy (`/lagrange-audit <id>` and friends, from `npm run agy:plugin`) and collect the report with `request_id: "<id>"` (`wait_seconds` up to 600). Every automatic run of the three (agy launched by Lagrange, OpenCode Go, DeepSeek, or a fallback; FEAT-259) is also saved in the project under `.lagrange/historial/<id>.md` (git-ignored, swept after 30 days) with engine, model, state and verdict, and the answer ends with a `History: <id>` line. Lagrange Terminal lists those runs next to the manual requests; `request_id: "<id>"` reads one back from another session (a queue request with that id wins). `historial_motores: false` turns it off |
| `research` | no-edit (prompt) | 20m | Deep web research with cited sources — requires the `network` capability, errors out if denied |
| `session_summary` | no-edit (prompt) | 15m | Parse session JSONL and generate structured summary doc with Gemini |
| `voice_stream` | conversational | persistent (no fixed timeout) | Manage a long-lived, streaming `agy.exe` process for low-latency voice chat ("Modo Charla") — the backend behind `voice-chat/` |
| `narrate` | audio/text | 3m | Update of the latest checkpoint through the configured voice route, with text-only preservation when audio is unavailable; it writes the script from the session log |
| `say` | audio TTS | — (3m with `polish`) | Speak a specific text you already have. Sanitized locally by default (markdown, paths, URLs, emoji stripped; secrets redacted); `polish: true` has Gemini condense it first |
| `narrate_voices` | read-only | — | Inspect live/cached profiles, setup state, languages, roles, and service health; never starts a provider or loads a model |
| `voice_model` | GPU memory | — | Start Voicebox headless (or OmniVoice with `engine: "omnivoice"`), and pin / release / unload the TTS model in VRAM across both (`status` is read-only) |
| `usage` | — | — | Session token telemetry, context window saturation, model limits, quota health |
| `status` | — | — | Binary path, CLI version, active model/effort defaults, permission policies |
| `set_config` | — | — | Persist model, effort, timeout, permissions, the versioned `voice_setup` block, the voice of a session identity (`identidad_voz`), engines (`motores`, `fallback_agy`), `agy_modo` (FEAT-191: `manual` = Lagrange never launches agy) and Voicebox/OmniVoice tuning |
| `telegram_notify` | outbound | - | Push a notification (with optional file attachment) to your phone - see [Telegram Bridge Setup](https://github.com/KZvilla/lagrange-agent-runtime/wiki/Telegram-Bridge#setup) |
| `telegram_ask` | Human-in-the-Loop | 5m | Ask a question with tappable choice buttons and block until you answer on your phone |
| `telegram_send_voice` | outbound audio | — | Send an audio file (or the latest Voicebox generation) as a native voice note |
| `telegram_bridge_status` | read-only | — | Diagnose the bridge: daemon state, which copy of the code each half runs, where credentials and shared state resolve — `/lagrange:bridge` |
| `recall` | read-only | — | Read this project's Claude Code memory from another Claude account on this machine; never writes — see [Recall](https://github.com/KZvilla/lagrange-agent-runtime/wiki/Sessions-and-Messages#recall) |
| `audit_queue` | local files | single check (`wait_seconds` up to 600) | Cross-harness audit queue under `.lagrange/auditorias/` of the main checkout (from a git worktree too, #430: the request records the worktree as the code to audit), for manual mode (FEAT-195): one session asks (`request`), another one — in the harness the user picks — takes it (`take`), audits it and delivers the report (`submit`); the asker collects it (`collect`). Nobody audits their own request; one auditor at a time (`force`, `release`). `list` shows what you can audit, or what you asked for. Inside agy (FEAT-196, `npm run agy:plugin -- --mcp`) it is one of the only three tools Lagrange exposes, with `status` and `usage` (plus `plan`, `review` and `audit` on OpenCode Go with `agy_motores_en_agy`, FEAT-268); there a new audit goes to `audit` when it is on, `request` always uses the queue, and the identity is the agy conversation |
| `message` | local, via the daemon | up to 10m (`wait`) | Messages between the agent sessions of this machine: list them, send, read, reply, with an optional wait for the answer — see [Messages between sessions](https://github.com/KZvilla/lagrange-agent-runtime/wiki/Sessions-and-Messages#messages) |
| `soul` | local files | — | Manage Souls independently from acoustic profiles: list, inspect, explicitly seed and prune identity/memory files; install the tool-less `lagrange-alma` agent — see [Souls](https://github.com/KZvilla/lagrange-agent-runtime/wiki/Souls) |
| `knowledge` | local files | — | The project's shared knowledge base (`~/.claude/lagrange-conocimiento/`, Open Knowledge Format), common to every account and session: recent log, search, read, write notes, mark a note as confirmed by the user. What it returns is data written by other sessions; secrets are redacted |

### `run` — Full Parameters

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `prompt` | `string` | *required* | Task instructions for Antigravity |
| `model` | `string` | configured | Model override; without one, the configured default, and without that agy's own `/model` |
| `effort` | `string` | configured | Reasoning effort: `"low"`, `"medium"`, `"high"`, `"xhigh"` (Gemini 4 Hydrogen only; explicit request only, never a default). The configured default applies only to Gemini models without an effort suffix; with none, Hydrogen runs `medium` (`audit`: `high`) |
| `agent` | `string` | — | Optional agent name, verified with `agy agents` before launching. Unknown names fail closed; on a resumed thread the recorded agent must match, and `continue_session` plus `agent` is rejected |
| `output_schema` | `object` | — | Optional JSON Schema for the final result, serialized to a temporary file and passed as `--json-schema <path>` (max 16 KB). The parsed JSON appears in `structuredContent.output` with MCP 2025-06-18; invalid JSON is reported in `output_error` without failing the turn |
| `mode` | `string` | `"accept-edits"` | `"accept-edits"` (read+write) or `"plan"` (no edits requested — not enforced, see below) |
| `permissions` | `object` | — | Granular ALLOW/DENY policies (see below) |
| `conversation_id` | `string` | — | Resume a previous conversation |
| `continue_session` | `boolean` | — | Continue the most recent conversation (`-c`) |
| `timeout_minutes` | `integer` | `15` | Max runtime in minutes, 1..120; invalid values are rejected before launching |
| `cwd` | `string` | — | Requested project directory. The absolute path is used for the agy process and framed as the default `Cwd` of `run_command`; this is guidance, not confinement |
| `dangerously_skip_permissions` | `boolean` | `true` | Only `true` is supported. `false` is rejected: agy does not gate file-write tools and `run` cannot report denials |

**No automatic retry:** `run` returns a transient failure as-is. The JSON output cannot prove that no tool ran, so retrying can duplicate side effects. Start a new thread and inspect the change report.

---

### `image` — Parameter Reference

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `prompt` | `string` | *required* | Visual brief: what to generate, or how to edit the source images |
| `image_paths` | `string[]` | — | Source/reference images for an edit or fusion: JPEG, PNG or WebP, up to 20 MB, relative to `cwd` or absolute. Passed to the subagent as `ImagePaths` with forward slashes |
| `output_path` | `string` | `~/.claude/lagrange-images/…` | Destination `.jpg`/`.jpeg` file or directory. A directory (or a path without an extension) gets an auto-generated name; explicit `.png`/`.webp` is rejected because agy currently returns JPEG |
| `overwrite` | `boolean` | `false` | Replace an existing output file instead of failing before launching agy |
| `aspect_ratio` | `string` | `1:1` | `1:1`, `2:3`, `3:2`, `3:4`, `4:3`, `4:5`, `5:4`, `9:16`, `16:9`, `21:9`, `1:4`, `4:1`, `1:8` or `8:1` |
| `model` | `string` | configured | Orchestrator model; it does not select the image model |
| `effort` | `string` | configured | Orchestrator effort: `"low"`, `"medium"` or `"high"` |
| `timeout_minutes` | `integer` | `10` | Whole-run timeout, 1..30; generation with subagent retries can take several minutes |
| `cwd` | `string` | current directory | Base only for resolving relative `image_paths` and `output_path`; agy itself runs in an empty temporary directory |

The tool denies edits and shell commands and forbids web tools, but `agy` still runs on the host with `--dangerously-skip-permissions`: the security rules are prompt guardrails, not a filesystem barrier. The image generator saves the artifact in `~/.gemini/antigravity-cli/brain/<conversation-id>/`; `image` copies it to the durable output path and never moves the original.

---

## Permission Fields

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `allow` | `string[]` | `["read", "edit", "commands", "network"]` | Capabilities explicitly allowed |
| `deny` | `string[]` | `[]` | Capabilities blocked. Denying `"edit"` forces `--mode plan` |
| `deny_paths` | `string[]` | `[".env*", "**/*.key", "**/*.pem"]` | Paths forbidden from access |
| `deny_commands` | `string[]` | `["git push*", "git reset --hard*", "npm publish*", "rm -rf /*", "Stop-Process -Name*", "kill -Name*", "taskkill /IM*", "taskkill /F /IM*", "pkill*", "killall*"]` | Shell commands prohibited (killing processes by name would also take down the daemon and the MCP servers) |
| `sandbox` | `boolean` | `false` | Enables native terminal sandbox (`--sandbox`) |

Denying `"network"` tells the subagent not to search or fetch URLs (a prompt guardrail), and makes `research` fail with an explicit error instead of answering from memory.

**Scope:** the policy applies to every delegating tool — `run` plus the no-edit ones (`plan`, `review`, `audit`, `research`, `session_summary`). The no-edit tools always tell the subagent not to edit, whatever the policy says, and run it with `--mode plan`; `commands`, `network`, `deny_paths` and `deny_commands` travel with that instruction. `sandbox` also applies except to `audit`, which always forces it off because the Windows implementation is actively harmful for long headless audits. Each tool's output footer prints the policy it ran under.

## Host capability matrix

| Capability | Claude Code | Codex MVP |
|---|---:|---:|
| Planning, implementation, review, audit and research | Full | Full |
| Souls | Full | Full; effective permissions are verified in the next phase |
| Explicit speech with `say` and outbound Telegram | Full | Full |
| `session_summary` | Full | Full after trusting the packaged session hook |
| Automatic checkpoint narration with `narrate` | Full | Full after trusting the packaged session hook; otherwise use `say` |
| Telegram `/claude` reverse control | Full | Claude Code only |
| Slash commands | `/lagrange:*` | Not applicable; use skills or semantic tool intent |

## Components

| Component | Path | Description |
|-----------|------|-------------|
| **MCP Server** | `mcp-server/index.js` | Zero-dependency JSON-RPC stdio server (tools listed in [MCP Tools Reference](#mcp-tools-reference)) |
| | `mcp-server/fanout-statusline.js` | The Claude Code statusline: base line, bridge state, versions, Soul quarantine and voice (the name is from the retired `fanout`) |
| | `mcp-server/lib/sentence-chunker.js` | Groups streamed `text_delta` fragments into complete sentences for TTS |
| **Subagent** | `agents/agy.md` | Autonomous subagent definition (`lagrange:agy` / `agy`) |
| **Skills** | `skills/agy-cli/SKILL.md` | Context-aware delegation guidelines |
| | `skills/adversarial-review/SKILL.md` | Skeptical, evidence-based audit guidelines |
| | `skills/session-summary/SKILL.md` | Session summary & anti-compaction skill |
| | `skills/setup/SKILL.md` | Guided setup for Voicebox, Telegram and the daemon — never handles secrets |
| | `skills/recall/SKILL.md` | Bring a project's memory from another Claude account and save it with judgment |
| **Daemon** | `telegram-bridge/daemon.mjs` | Platform dispatcher — same npm command everywhere |
| | `telegram-bridge/daemon.ps1` | Windows: Task Scheduler, at logon |
| | `telegram-bridge/daemon.sh` | Linux: `systemd --user`, journald logs |
| | `telegram-bridge/claude-launcher.js` | Lifecycle engine & process manager for Claude Code Remote Control |
| **Commands** | `commands/run.md` | `/lagrange:run <prompt>` |
| | `commands/plan.md` | `/lagrange:plan <task>` |
| | `commands/review.md` | `/lagrange:review [target]` |
| | `commands/audit.md` | `/lagrange:audit [target]` |
| | `commands/summary.md` | `/lagrange:summary [focus]` |
| | `commands/narrate.md` | `/lagrange:narrate [voice/lang]` |
| | `commands/voices.md` | `/lagrange:voices [lang]` |
| | `commands/research.md` | `/lagrange:research <topic>` |
| | `commands/usage.md` | `/lagrange:usage` |
| | `commands/bridge.md` | `/lagrange:bridge` |
| | `commands/setup.md` | `/lagrange:setup [track]` |

| **Tests** | `test/` | Dependency-free suites that drive the MCP server over real stdio with `agy` stubbed — `npm test`, or `npm run gates` for every gate at once |
| **Voice Chat** | `voice-chat/text_loop.py` / `voice_loop.py` | Real-Time Voice Mode companion scripts (console / real mic + VAD) |
| **Distribution** | `.claude-plugin/marketplace.json` | Marketplace manifest - the recommended install channel |
| | `scripts/stamp-release.mjs` | Pins the marketplace entry to the release tag's commit sha (`npm run release:stamp`) |
| | `scripts/wiki-publicar.mjs` | Publishes `wiki/` to the GitHub wiki (`npm run wiki:publish`) |

---
