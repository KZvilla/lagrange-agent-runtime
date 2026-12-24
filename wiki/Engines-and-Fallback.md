# Engines and Fallback

"Engine" is what actually produces an answer. Lagrange has four:

| Engine | What it is | Tools it can have |
|---|---|---|
| `antigravity` | The `agy` CLI — **the default for everything** | Whatever the call needs |
| `claude` | `claude -p` on one of your Claude accounts | None, or read-only (`Read`, `Grep`, `Glob`) |
| `deepseek` | The DeepSeek API, called directly | None (or Lagrange's read-only tools, see below) |
| `opencode-go` | DeepSeek V4.1 Flash through an OpenCode Go subscription | Same as `deepseek` |

## Who answers what

There are three independent mechanisms. Keep them apart and the rest is easy.

### 1. Delegated work always starts on agy

`run`, `plan`, `review`, `audit`, `research`, narration and the voice session run
on Antigravity. The one exception is on request: `plan`, `review` and `audit` accept
`engine: "deepseek"` or `engine: "opencode-go"`, which runs that model with three read-only tools (`list_files`,
`read_file`, `grep`) over a snapshot of your working tree — no shell, no writes, no network. Audits and reviews use
`max` effort, plans `high`.
Since 4.1.2, an audit that comes back without reading any code (no `read_file` or `grep` that returned code: errors and empty greps don't count; the
footer shows `tool calls: N (reads: 0)`) is annulled: it returns as an error, without the report, because it cannot be
based on the code. Repeat the request; nothing is retried on its own. Reviews (the code may come in the request) and
plans (they may be conceptual) are exempt.

### 2. Roles can be moved to another engine (`motores.roles`)

A **role** is a recurring kind of work outside the `agy_*` tools:

| Role | Work |
|---|---|
| `alma`, `alma:<soul>` | A Soul's chat |
| `consolidar`, `consolidar:<soul>` | Turning a voice chat into memory |

> `cast` and `cast:<agent>` (persistent agents) were retired in 4.0.0. Entries an older configuration has are ignored on
> load and kept when something else is saved; asking for one is refused.

**Intention roles (2.5.0 and later).** `audit`, `review`, `plan`, `research`, `run`, `texto`, `imagen` and `voz` name
the work a tool does. An engine takes a role only if it has the profile the role needs (`lectura` for `audit`,
`edicion` for `run`, no tools for `texto`…), and for an intention role that profile must be verified or probed.
Since 4.7.0 there is one more, `encargo` (a Soul's errand, see [[Souls]]): `lectura`, and without an entry it runs on
OpenCode Go · `deepseek-v4.1-flash` · `high` instead of agy. It only runs on `deepseek` or `opencode-go`.
Since 2.8.0, `audit`, `review` and `plan` read their role: with `roles.audit` on `opencode-go` (any model of its
table) or `deepseek`, the audit runs on that engine's read-only tools over a snapshot of the working tree, without
launching agy, also in agy manual mode, and without falling back. Without the role, everything runs where it runs
now. The `engine` argument of a call still wins over the role, and `engine: "agy"` forces Antigravity.

Since 2.10.0, `run` reads `roles.run`. On `opencode-go` with a model whose `edicion` profile is verified or probed
(`deepseek-v4.1-flash` or `glm-5.3`, each after its edit probe passes), run edits the **live working tree** with Lagrange's own tools,
`edit_file` (one exact, unique replacement) and `write_file`, plus `list_files`, `read_file` and `grep`:
- there is no shell and no network, so the caller runs tests afterwards;
- paths outside the repo, `.git`, `.env` files, `deny_paths` and anything reached through a symlink are refused by
  the tools themselves, and each tool answers with a structured result;
- every write goes through a temporary file and a rename, so no file is left half-written;
- an existing file keeps its line endings, CRLF or LF, and `edit_file` matches either (since 4.27.1);
- the reply lists each file written with its diff, plus the usual working-tree comparison;
- `mode: "plan"` or a missing `edit` permission reads a snapshot instead;
- it takes no `conversation_id`, `continue_session`, `agent` or `output_schema`: remove the role to use agy.

`deepseek-v4.1-flash` and `glm-5.3` have `edicion` probed too (their edit probe passed on 2026-11-21). A probe is
tied to the Lagrange version: after an update it runs again in the background when Lagrange starts, for each Go model
a role uses, and until it passes a `run` on that model is refused.

Since 2.11.0, `texto` is read by the texts Lagrange writes for you: the persona rewrite and polish of `say`, the
script of `narrate` and `session_summary` (with its review pass). With `roles.texto` on `claude`, `deepseek` or
`opencode-go`, those texts are written there with the role's model and effort, with no tools and no thread, also in
agy manual mode. A role set here is fixed. Since 2.15.0, if that engine cannot answer (no quota, no key, down) the
text goes to the role's fallback, if it has one that applies (see section 3
below); before 2.15.0 it failed and said so. Without the role, agy writes them as before. The other intention roles
(`research`, `imagen`, `voz`) are validated and saved, and their tools read them in later releases.

**Threads have an owner.** Lagrange records which engine (and which Claude account) each resumable thread belongs to.
A `conversation_id` resumes only on its own engine: a thread of another engine is refused before anything is
launched, whatever `engine` or the role say, and it never changes engine through the fallback. Threads recorded
before 2.11.0, and threads Lagrange never recorded, are Antigravity's, as before.

The specific role (`alma:alya`) replaces the general one (`alma`) **entirely** — it never inherits a missing model
or effort. A role on `claude` must name its model. A role set here is **fixed**: it always starts on its engine. Since 2.15.0 it falls back
when that engine cannot answer, like any other role (before 2.15.0 it never did).

```jsonc
{ "motores": { "roles": {
  "alma":       { "motor": "claude", "modelo": "sonnet", "esfuerzo": "medium" },
  "alma:alya":  { "motor": "opencode-go", "modelo": "deepseek-v4.1-flash", "esfuerzo": "low" }
} } }
```

#### DeepSeek and OpenCode Go roles

A Soul or its consolidation can also run on DeepSeek or OpenCode Go.
Both are global-only: a project file that defines `motores.roles` replaces the whole table, and a role on a
third-party engine is dropped with a warning. See [[Configuration#global-only-keys]]. The keys live only in the bridge
`.env` (`DEEPSEEK_API_KEY`, `OPENCODE_GO_API_KEY`), never in `antigravity.json` or a child environment. A key can
also be a KeePassXC reference in that `.env`; see [[Configuration#secrets-in-keepassxc-optional]].

- **DeepSeek** (`deepseek-flash`): no tools by construction (the request body never carries them). The thread is
  stored as `<soul>/hilos/<uuid>.jsonl`; if it is missing, truncated or past 200k prompt tokens (since 3.1.1), the next turn starts
  a new thread with the memory snapshot. Since 3.2.0 the first line also keeps the cost: on Go, what each turn took from the
  quota (`usage.opencode.allowance`) is added up per thread, with the last turn and its cache hit; the soul panel shows it. No live streaming; when DeepSeek cannot answer, the role's fallback applies (since 2.15.0).
- **OpenCode Go** (`deepseek-v4.1-flash` by default; also `glm-5.3`, the models of its table, and since 4.5.0 every chat model of Go's
  live catalog that speaks chat-completions, and since 4.6.0 also the ones that speak Responses, Messages or Google's API; see *OpenCode Go's catalog* below): same construction and thread handling, plus its own quota windows
  (5-hour, weekly, monthly). If Go cannot answer, the role's fallback applies (since 2.15.0); with no fallback of its
  own, the turn is repeated once on agy with the bot's model (see below). The evaluation closed on 2026-11-10 after 10.3 days of continuous use; Go proved
  useful and remains available. Since 3.11.1 (BE-191, which closes FEAT-174) the Souls' isolated mediator runs on Go too.
- **Effort:** `low` (default), `high` or `max`.

#### OpenCode Go's catalog (since 4.5.0, FEAT-247)

Go's `GET /models` (read with your key every 6 hours, or with **Refresh catalog** in Desktop) now decides which models you
can pick, not only whether a table model is still served. The table (`deepseek-v4.1-flash`, `glm-5.3`) stays as the
measured correction; any other chat model that speaks chat-completions (and, since 4.6.0, Responses, Messages or
Google's API) is *derived* from the catalog:

- **Profiles:** no-tools, read and edit, all *probed*: no real request goes to a derived model until its probe for that
  profile passes. Native Soul tools stay table-only (a Soul on a derived model asks in text).
- **Request:** the smallest body (no `thinking`, no default effort); the efforts offered are the ones Go declares within
  `low`…`max`.
- **Quota:** Go's allowance is one monthly pool, spent in proportion to each model's monthly cap (Kimi K3's $15 cap spends
  it ~7× faster per dollar than DeepSeek Flash's $100). Requests per 5 h come from the Console (the user passes them;
  `go-estimados.js`) and are rescaled with the live cap when a promotion changes it. Only cheap models (free, or ≥ 3000
  requests per 5 h) are probed automatically; expensive ones and models without an estimate only from Desktop, with a
  confirmation. A probe that failed because of the model's answer is not repeated by itself; a transient one (5xx,
  network) is retried at most once an hour.
- **Privacy:** a model Go declares as training on what it gets (`go.training`, the *Contributor* ones) is hidden and
  **never sent anything** unless you turn on `motores.opencode-go.modelos_que_entrenan`. Models without zero data
  retention are marked.
- **Switches** (global only): `motores.opencode-go.catalogo_completo` (default true; false = only the table),
  `motores.opencode-go.modelos_que_entrenan` (default false) and `motores.opencode-go.modelos_traducidos` (default true,
  since 4.6.0). Turning one off never deletes a saved role: the role stops
  running and its fallback runs (`run`, which has no fallback, returns the reason).
- **Models of other APIs** (since 4.6.0, FEAT-248): a chat model that speaks Responses, Messages or Google's API instead of
  chat-completions (Muse Ember, SubQ Savant, GPT-6 Luna, Claude Haiku, Qwen3.8, Gemini…) is offered too, through the same
  chat-completions endpoint: Go translates the request. Its body never carries `user_id` (Go cannot translate it and
  answers 400), and Desktop shows it as *via Responses*, *via Messages* or *via Google*. What the translation cannot do is
  decided by its probes (SubQ answers, but its tool round trip fails in the translation, so it stays for Souls). Switch:
  `motores.opencode-go.modelos_traducidos` (default true; false = none of them).
- **A rejected request is not repeated:** if Go answers 400 to a real request to a derived model, its probe for that
  profile is marked failed, so the next turn falls back instead of sending it again; **Probe** in Desktop brings it back.
  The edit probe of a derived model only runs by itself after its read probe passed.
- **A model that leaves:** at load, only that role is dropped (with a warning), not the whole table. Without any catalog
  (never read, no file in `~/.claude/lagrange-opencode-go/catalogo.json`) a saved role is kept and cut at run time until
  the catalog is read.
- Chat models that speak none of those APIs are listed with the reason, not offered.

#### Claude roles

A role on `claude` must name its model. A Soul runs with **zero tools**.
Every launch repeats `--safe-mode --strict-mcp-config --permission-mode default`, never inherits `auto` mode, sends
the prompt on stdin and strips the parent environment. Two short probes (three with an account) must pass for the installed Claude Code and
Lagrange versions before the role runs; until then it is refused, never silently moved. `motores.claude.bin` wins
over `PATH`; an npm `.cmd` shim is rejected. The quota brake (`freno_cuota`, see [Quota and the brake](#quota-and-the-brake))
refuses scheduled/background work above the configured utilization; your own requests are never braked. Desktop
shows each role's engine and lets you change it per subject.

#### Quota and the brake

Since 2.9.0 (FEAT-202 S4) every engine reports its quota in the same shape: time windows for `antigravity` (per model
group, from `/usage`), `claude` (the 5-hour and weekly windows of the last `rate_limit_event`) and `opencode-go`
(rolling, weekly and monthly), and a balance for `deepseek`. `status` lists every engine with whether it is available
and why not, its quota and the roles it runs, never a path or a key variable.

Since 2.11.0 the terminal's API (`/api/v2/motores`, its `cupo` and `rol` routes) returns the same through an
allow-list: each engine with its capabilities, availability as a code, quota, models (with the state of their probe)
and the resolved role table, saying for each role whether it comes from your configuration or the default. A reason
is a code with Lagrange's own text, never the provider's message, a folder or the name of a key variable.

Since 2.12.0 each role (and each soul and consolidation) also says which engine, model and effort it accepts
(`admiten`), computed with the same validator that saves it, so the terminal only offers what would be accepted; agy
is never listed (a role without a rule already runs on agy). The role table has the intent roles plus `consolidar`,
which can now be saved through the API too, and the view carries the global fallback destination
(`respaldo.destino`). `/api/v2/ajustes` reads and saves two sections of Settings, `motores` (the fallback destination)
and `general` (agy defaults, background toasts and the brakes), with per-section
versions and a conflict answer; identities, voice and roles are not exposed there, nor any path or
`configDir`. Saving a brake from Settings now writes `freno_cuota`.

- **The brake** is opt-in: `motores.<engine>.freno_cuota` (0-1) on `antigravity`, `claude` or `opencode-go`. Work you
  did not start (scheduled, background, orchestrator) is refused while the shortest current window **with a known
  length** is above it: 5 hours on agy and Claude, 7 days on OpenCode Go (its rolling window has no stated length, so
  the brake skips it). A window stops counting when its reset time passes or the reading is older than the window.
  `freno_cuota_5h` is still read as an alias on agy and Claude; `motores.opencode-go` takes only `freno_cuota`.
- **No balance brake:** `deepseek` has no `motores.deepseek` section.
- **Out of quota:** OpenCode Go with an exhausted window, or DeepSeek reporting no balance, is refused before the
  request goes out, for you too; the fallback treats it as "cannot run". Both read a cached value and never wait on the
  network for it.

An account is a folder where you logged in once with the official Claude Code binary, and its label is yours to
choose: lowercase letters, digits and hyphens, up to 32 characters. `principal` is the default folder for roles and
sessions that name no account, and needs no entry; the fallback instead always requires an entry in `motores.cuentas`,
so `claude@principal` is not a valid target. A label is never a secret: Lagrange stores only the folder path
(`configDir`).

### 3. The fallback covers the moments a role's engine cannot answer (`fallback_agy`)

Off by default, **global only**. Since 2.15.0 (FEAT-206) the fallback is provider-agnostic: when **the role's own
engine** cannot answer, whatever it is, the same work is retried once on the destination. Before 2.15.0 it only
covered agy.

| Destination | Covers | Model and effort |
|---|---|---|
| `"claude@<account>"` | Texts, Soul chat, consolidation | Haiku 5.5 for texts (`low`), Souls (`medium`) and consolidation |
| `"deepseek"` | Texts, Soul chat, consolidation, and `plan` / `review` / `audit` | `deepseek-flash`; `low` for texts and chat, `high` for consolidation and plans, `max` for reviews and audits |
| `"opencode-go"` | Same as `deepseek` | `deepseek-v4.1-flash`, same efforts |
| `"antigravity"` | Everything above | agy with its default model; never in manual mode |

When an engine "cannot" is a closed list, carried as a structured cause, never guessed from the error text (agy keeps
its patterns):

| Engine | Falls back on |
|---|---|
| agy | out of quota, not installed, down, manual mode |
| `deepseek` | out of credit (402) or rate limit (429), key missing or rejected (401/403), down (5xx, network) |
| `opencode-go` | the same, plus a model probe that is not current; Go's "Endpoint is unavailable" 429 counts as down |
| `claude` | binary missing, isolation probes not current, quota (the 5-hour brake or a rejected rate limit), down (a 5xx from the API, or a CLI that does not start or dies without an answer) |

Rules that hold for every destination:

- **One hop.** If the destination cannot either, the request fails with both reasons.
- **A timeout, a cancellation, a 400, an invalid model or an empty answer never switch engines.**
- **Fixed roles inherit the fallback too** (since 2.15.0). A destination that is the role's own engine does not
  apply, and **a role on claude never falls back to another Claude account** (it borders on the terms of use).
- **An explicit API `engine` (`deepseek`, `opencode-go`) on an `audit` / `review` / `plan` call runs that engine
  and never falls back**; `engine: "agy"` keeps agy's fallback. A call that resumes a thread never falls back either.
- **agy's quota and manual mode only matter when agy runs**, as the role's engine or as the destination. In manual
  mode, a `plan` / `review` / `audit` on agy with a capable fallback runs the fallback instead of queueing.
- **The output says who wrote it and why**, for example `OpenCode Go (DeepSeek sin cupo)`, and usage is recorded once
  per launched attempt, the fallback's under `fallback:<path>`.

A Soul chat or consolidation fixed on `opencode-go` **with no fallback that applies** (none chosen, or one that is Go
itself, for example a global `opencode-go`) keeps its safety net: if Go cannot answer, for any reason other than a
cancellation, the turn is repeated **once on agy**. A `null` fallback for that role (its own or inherited) turns that
off.

> **Mixed plugin versions.** Plugins older than 2.15.0 ignore `"antigravity"` (with a warning). Do not set it as the
> global `fallback_agy` while an account still runs one: saving Ajustes from an old plugin drops the global value.

#### Configuring the fallback

```jsonc
{
  "motores": { "cuentas": { "trabajo": { "configDir": "~/.claude-work" } } },
  "fallback_agy": "claude@trabajo"
}
```

Set it in the **global** `~/.claude/antigravity.json` or with `set_config` (`scope: "global"`); a project file
cannot turn it on. The account must be listed in `motores.cuentas` or the value is ignored with a warning.
`"fallback_agy": "deepseek"` and `"opencode-go"` use the keys in the bridge `.env` (`DEEPSEEK_API_KEY`,
`OPENCODE_GO_API_KEY`); without the key the request keeps the first engine's error and says why. The retired `"fallback_agy":
"codex"` is ignored with a warning. The global-only rule is in [[Configuration#global-only-keys]].

#### A different fallback per role (`fallback_agy_roles`)

Since 2.13.1 each role can pick its own fallback; `fallback_agy` stays the default for every role that does not.
Also **global only**.

```jsonc
{
  "fallback_agy": "deepseek",
  "fallback_agy_roles": { "audit": "opencode-go", "alma:alya": "claude@trabajo", "consolidar": null }
}
```

- **Inheritance** follows the engine roles: `alma:<x>` → `alma` → `fallback_agy`, `consolidar:<x>` → `consolidar` →
  `fallback_agy`. `texto`, `audit`, `review` and `plan` go straight to
  `fallback_agy`.
- **`null` means "no fallback for this role"**, even with a global one, and it also cuts the inheritance
  (`"consolidar": null` leaves every soul's consolidation without one).
- **What each role accepts** is what its path can run:

  | Role | Accepts |
  |---|---|
  | `texto`, `alma`, `alma:<x>`, `consolidar`, `consolidar:<x>` | `"claude@<account>"`, `"deepseek"`, `"opencode-go"`, `"antigravity"` |
  | `audit`, `review`, `plan` | `"deepseek"`, `"opencode-go"`, `"antigravity"` |
  | `research`, `run`, `imagen`, `voz` | none |
  | `encargo` | none here: its own `almas_encargos_respaldo` (`deepseek` or `opencode-go`) |

  A `claude@<account>` must be in `motores.cuentas` and cannot be `principal`. Writing an entry a role does not
  accept fails (terminal, `set_config`, Ajustes); a hand-written one is ignored on load with a warning.
- **The engine is the role's effective one** (with inheritance: `alma:<x>` takes `alma`'s engine). Writing a
  fallback that is that same engine, or a `claude@` for a role on claude, fails, also when it is the role that
  changes (`set_config`, Motores → Roles, Ajustes). To clear one entry, send the whole map with that role set to
  `null`, or pick another fallback in the terminal: Ajustes does not edit this map. On load, such an entry is kept
  and simply does not apply.
- **`null` also stops the agy retry** of a Soul or consolidation on `opencode-go`.
- **The rules above still hold:** a resumed thread never falls back, and an explicit API `engine` on an `audit` /
  `review` / `plan` call runs that engine and never falls back (`engine: "agy"` keeps agy's fallback).
- **`audit`, `review` and `plan` cannot be fixed on claude** (since 2.15.0): claude has no reading profile. A
  hand-written entry is dropped on load with a warning, and the rest of `motores.roles` stays.
- **Where to set it:** Lagrange Terminal, Motores → Roles (one selector per row, including "Almas (todas)"),
  or `set_config` with the whole map (`fallback_agy_roles`, or `null` to drop it). The quota
  message points to Roles when the role has its own rule.

## Why it is shaped like this

- agy is the main engine because delegation, isolation and the container all revolve around it; the others are
  understudies for specific work. See [[ADR-003: agy first, opt-in fallback|ADR-003-agy-first-opt-in-fallback]].
- Every non-agy engine that sees model-written text (a Soul's memory, a transcript) must have **no way to act**.
  For `claude` that is proven by probes before each version is used; for `deepseek` and `opencode-go` it holds by
  construction, because the request body never carries tools. See [[ADR-002: Isolation is verified, not assumed|ADR-002-Isolation-is-verified-not-assumed]].
- Choosing a third-party engine sends your data there with your key, so only your global configuration can do it.
  See [[Configuration]].
