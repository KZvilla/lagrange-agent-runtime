---
name: lagrange-audit
description: Adversarial audits with Lagrange, in two cases. New audit - the user asks to audit something (code, a diff, a plan) - call the Lagrange `audit` tool directly, not the queue. Existing request - the user runs /lagrange-audit alone or with a 6-hex request id, or asks to run, list or pick up a pending request - run it from this project's audit queue (.lagrange/auditorias/, or the older .lagrange/agy/) and hand the report back to the session that asked for it.
---

# lagrange-audit

## First: a new audit, or an existing request?

- **New audit:** the user names something to audit ("audit this file", "haceme un audit de X"), also after
  `/lagrange-audit` when the text is not a 6-hex id. Follow **New audit** and do not look at the queue.
- **Existing request:** `/lagrange-audit` alone, a 6-hex id with or without the command, or the user talks about pending requests. Skip to
  **Existing request**.

## New audit (the `audit` tool)

- Call `audit` once. It runs on OpenCode Go, spends the user's quota and can take over 20 minutes: do not retry it on your
  own. Show its report; do not write files or submit anything to the queue.
- `cwd`: the absolute path of the folder with the code (the worktree itself, if you are in one).
  Before calling, check that what the user named is really under it: the tool sees nothing else, and a wrong folder wastes
  the run. If it is in another repository, use that one's root only if the user named that repository; otherwise say where
  you found it and ask, because its code leaves this computer. If you cannot find it, ask. Do not call until it is clear.
- Pass on everything the user said (the error, the context, the criteria), not a summary: the tool does not see this
  conversation.
- To audit a plan: `audit_mode: "plan"` and the full text of the plan in `target`.
- To audit code: `audit_mode: "implementation"`, what to audit in `target` (files, a diff, a branch; the uncommitted
  changes if the user named nothing) and, in `plan`, the text of the plan or the criteria it must meet. Without any,
  say so in `plan`: "No plan was given: audit it for correctness and against this project's own docs and conventions."
- If `audit` is not among your tools, or it answers that it is off («está apagada»), run nothing and do not queue a request
  on your own. Tell the user it is off and how to turn it on: the "Plan, review y audit dentro de agy" checkbox in
  Lagrange Terminal (Motores, agy card), or `agy_motores_en_agy: true` with `set_config` from another session.
  `audit` then shows up within seconds, without restarting agy (restart it only if it does not). Offer the other ways and wait for the answer: audit it yourself in this
  conversation, or leave a request in the queue for another session.

## Existing request

Lagrange (a plugin for Claude Code, opencode and agy) does not launch agy: when a session needs an adversarial audit it
leaves a request in this project's audit queue, and any other session (this one included) can run it. You never audit
a request this conversation asked for: that one is for someone else.

### With the Lagrange MCP (the `audit_queue` tool is available)

Use it for every step, always with `cwd` set to the absolute path of this project's root; it checks who you are, so
do not edit the queue's files by hand.

1. **Find the request.** With an id (6 hex characters, e.g. `a1b2c3`), go to step 2. Without one, call
   `audit_queue` with `action: "list"` (`which: "to_audit"`): resume the row marked "tomado por vos" if there is one,
   otherwise use the first row (the newest); say which one you took and, if there were more, name their ids
   (FEAT-200). With none, say so, mention that naming something to audit starts a new one, and stop. If `list` is empty but
   `.lagrange/agy/pedidos/` has an `tipo: audit` request without a report, it is an older request: follow
   **Without the MCP** for that one.
2. **Take it:** `audit_queue` with `action: "take"` and `id`. The reply carries the whole request (process, task and
   the git context folder). If `take` says there is no such request but `.lagrange/agy/pedidos/<id>.md` exists, it is
   an older request: follow **Without the MCP** for that one. If someone else holds it, say who and stop; take it over with `force: true` only if the
   user asks.
3. **Audit** exactly as the request says. The code is in the folder its `cwd:` field names (a git worktree when it
   differs from `cola:`). Do not edit any file of the project.
4. **Submit the full report:** `audit_queue` with `action: "submit"`, `id` and `report` (the report in Markdown). It
   must contain exactly one of these lines, alone on its line: `## Verdict: PASS`, `## Verdict: PASS WITH RESERVATIONS`
   or `## Verdict: FAIL`. If the tool lists problems, fix them and submit again. If you cannot finish, release it
   (`action: "release"`).
5. Tell the user: "Informe <id> listo: lo recoge la sesión que lo pidió."

### Without the MCP (only files)

1. **Find the request.** With an id, it is `.lagrange/auditorias/pedidos/<id>.md` or, for an older request,
   `.lagrange/agy/pedidos/<id>.md`, at the root of the project's **main checkout**: in a git worktree, that is the
   parent folder of `git rev-parse --path-format=absolute --git-common-dir`, not the worktree (#430). Without an id, list the `*.md` in both folders whose
   frontmatter says `tipo: audit` and that have no `informes/<id>.md` next to them yet (in `.lagrange/auditorias/`,
   also skip the ones with a `tomados/<id>.json`, which another session is auditing). Use the one with the newest
   `creado`; if there were more, name their ids (FEAT-200). If there is none, say so and stop.
2. **Read the whole request** and follow its instructions. It carries the full process, the task and, in
   `pedidos/<id>/`, the git context (status, log, diffs). The code is in the folder of its `cwd:` field; if that
   folder is outside your workspace, tell the user and stop.
3. **Write the report** to the exact path in the request's `informe:` field (relative to the queue's root, the main
   checkout), starting with the exact header
   `---` / `id: <id>` / `---`. The report MUST contain exactly one line `## Verdict: PASS`,
   `## Verdict: PASS WITH RESERVATIONS` or `## Verdict: FAIL`, alone on its line: Lagrange rejects it otherwise.
4. Do not edit any other file of the project. When done, tell the user: "Informe <id> listo: recogelo en la sesión
   que lo pidió."
