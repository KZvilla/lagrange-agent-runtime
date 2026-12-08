# Isolation and Security Model

Lagrange runs agents that can execute commands and write files on your machine. This page says plainly what
contains them and what does not.

## What contains an agent

| Level | Used by | What it really stops |
|---|---|---|
| **Prompt guardrails** | `run`, `image`, `research`, `session_summary`, fan-out subagents | Nothing by force. `allow`, `deny`, `deny_paths`, `deny_commands` are written into the prompt as instructions |
| **Git worktree** | `fanout` | Collisions between parallel subagents in your checkout. **Not** writes elsewhere: agy writes to absolute paths outside the worktree |
| **Tool-limited agent or engine** | `cast_agent`, `run` with a read-only `agent`, `engine: "deepseek"` / `"opencode-go"` on `plan`, `review`, `audit` | Whatever the agent or engine has no tool for: an API engine reads a snapshot with no shell, no writes and no network |

The first two are hygiene that reduces the blast radius of a well-behaved model. **3.0.0 retired the Docker
container** that used to run `plan`, `review`, `audit` and the confined `batch`: it re-injected agy's OAuth token
into the container, which conflicts with Antigravity's terms of service. agy now always runs on the host.

### Why the guardrails are not a boundary

Only three things reach `agy` as real flags: `--mode plan`, `--sandbox` and `--dangerously-skip-permissions`.
Every delegating call passes the last one, and with it plan mode still runs shell commands. This is not
theoretical: before the container existed, read-only audits ran the test suite despite `deny_commands`, wrote a
64 KB file into the audited tree despite `deny: ["edit"]`, and once killed every `node` process on the machine.

`run` now rejects `dangerously_skip_permissions: false`: without skip agy still does not gate file-write tools,
so the flag was a brake that did not brake. The real tool barrier is `agent`: a verified agent whose `agent.md` omits
the write tools and `run_command`.

`image` is another prompt-guardrail tool. It runs agy in an empty temporary directory and fixes the policy to
`read` + `network`, with `edit` and `commands` denied; it rejects symlinked output paths and copies only a validated
image. None of that confines the subagent: the rules are instructions, and agy still runs with skip permissions.

`sandbox: true` is narrower than its name: it restricts the terminal, while agy's native file tools walk past it.
On Windows it also ignores the working directory, asks for UAC elevation and leaves a mount behind, so Lagrange
never enables it for audits.

The default `deny_commands` includes `pkill*`, `taskkill /IM*` and friends for that reason: killing processes by
name takes down the bridge daemon and the MCP servers along with whatever the agent meant to stop.

## The read-only container (retired in 3.0.0)

Until 2.34.0, `readonly_isolation` ran plans, reviews and audits in Docker over a read-only snapshot, and `batch`
ran confined tasks there. Both re-injected agy's OAuth token into the container, so 3.0.0 removed them:

- `isolation` is no longer a parameter of `plan`, `review` and `audit`; asking for `"container"` is an error, and
  `"host"` (or nothing) runs on the host and says `Isolation: host`.
- `readonly_isolation` is ignored when read and refused when written (`set_config`, Ajustes).
- `batch`, the `integrar-lote` command and `npm run lotes` are gone. [[ADR-001|ADR-001-Contain-dont-prohibit]] and
  [[ADR-002|ADR-002-Isolation-is-verified-not-assumed]] stay as history.

The snapshot itself survives for the API engines (`engine: "deepseek"` / `"opencode-go"`): tracked and untracked
files as they are on disk, minus gitignored files and anything matching `deny_paths`.

**Deadlines have three owners.** `review` defaults to a 20-minute CLI deadline and a 21-minute process
watchdog; `audit` uses 25/26 minutes. An MCP host may impose a shorter transport deadline; Lagrange honors `notifications/cancelled` and terminates
the process tree, but a client that silently drops its request cannot be inferred from a quiet JSON-mode model.
Raise the host deadline or use a persistent/background path instead of retrying blindly.

When `--print-timeout` itself cuts a turn, agy 1.5.0 reports `finished_reason: "print_timeout"`; Lagrange keeps the
partial response and the conversation thread, so a plan, review or audit can be resumed with the same
`conversation_id` instead of starting over. A model or agent error after partial output is reported separately as a
`--- Partial response ---` block, without treating it as a timeout.

`run`, `plan`, `review`, `audit`, `research` and `session_summary` run agy on the host. They compare `git status` before and after and report every change they
caused; nothing is reverted.

## Engines without tools

Souls, consolidation and narration put **model-written text** into prompts — memory, transcripts. A prompt
injection hidden there must find no way to act, so those roles run on a profile with **no tools at all**:

- on **agy**, a dedicated agent with no tools, launched without `--dangerously-skip-permissions` so agy denies any
  MCP call on its own;
- on **Claude**, `--tools ""` with `--safe-mode --strict-mcp-config`, the prompt on stdin and a stripped environment;
- on **DeepSeek / OpenCode Go**, a request body built from a fixed whitelist that never carries tools.

For agy and Claude this is checked by probes for the installed CLI version before use, and refused until they
pass. See [[ADR-002: Isolation is verified, not assumed|ADR-002-Isolation-is-verified-not-assumed]].

## Content from outside

Photos, web searches and pages reach a Soul only through an isolated mediator that knows nothing about the Soul,
and the Soul sees a description framed as data. The mediator is a one-shot call to `deepseek-v4.1-flash` on OpenCode
Go (since 3.11.1) with a fixed system prompt and no tools; it sends image bytes only while the vision probe is valid.
The search and the page fetch themselves are DeepSeek's tool APIs. A thread that has seen outside content is
**tainted**: it touches no board, and what the Soul wants to remember waits in its quarantine until the user approves or
discards it (since 3.11.0).

## Secrets

- The Telegram token and API keys live only in the bridge `.env`. The daemon removes them from its own environment
  after loading, and Lagrange strips them from every child that runs a model.
- Any process running as you can read a value in that `.env`. To keep credentials out of it, store them in
  KeePassXC and leave only a reference in the `.env` ([[Configuration#secrets-in-keepassxc-optional]]).
- They never appear in tool results, logs or the web console (which only says whether a key is set).
- `/lagrange:setup` never asks for a secret in the chat: anything typed there is stored in the session log, and the
  session summary sends that log to a model.

## Local services

- The **web console** listens on loopback only and checks that the `Host` is loopback too (against DNS rebinding).
  A per-launch token is exchanged for an `HttpOnly; SameSite=Strict` cookie; mutations also check `Origin` /
  `Sec-Fetch-Site`; there is no CORS and the CSP allows nothing inline. Phone access goes through Tailscale Serve
  on a separate channel with its own cookie, the Tailscale login header and a one-time code.
- The **fan-out viewer** also listens on `127.0.0.1` only and requires a per-launch token on every request;
  mutations need it in a custom header, which a hostile `<form>` cannot set.
- The **node network** pairs with a single-use code and then authenticates with Ed25519 keys; across machines it only
  listens on a Tailscale or WireGuard interface. Each node decides what the server may do on it.

## See also

- [[Known Limitations]]
- [[ADR-001: Contain, don't prohibit|ADR-001-Contain-dont-prohibit]]
- [SECURITY.md](https://github.com/KZvilla/lagrange-agent-runtime/blob/main/SECURITY.md) — how to report a vulnerability
