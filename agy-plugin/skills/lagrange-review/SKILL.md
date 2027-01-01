---
name: lagrange-review
description: Code reviews with Lagrange, in two cases. New review - the user asks for a review from Lagrange, OpenCode Go or another model - call the Lagrange `review` tool directly. Existing request - the user runs /lagrange-review alone or with a 6-hex request id, or asks to run a pending review request - run it from .lagrange/agy/pedidos/ of this project and write the report where Lagrange collects it.
---

# lagrange-review

## First: a new review, or an existing request?

- **Existing request:** `/lagrange-review` alone, a 6-hex id with or without the command, or the user talks about pending requests. Skip to
  **Existing request**.
- **New review:** text that is not a 6-hex id after `/lagrange-review`, or the user asks for a review from Lagrange,
  OpenCode Go or another model. Follow **New review**. If they just want yours, this skill is not needed.

## New review (the `review` tool)

- Call `review` once. It runs on OpenCode Go, spends the user's quota and can take over 20 minutes: do not retry it on your
  own. Show its report; do not write files or submit anything to the queue.
- `cwd`: the absolute path of the folder with the code (the worktree itself, if you are in one).
  Before calling, check that what the user named is really under it: the tool sees nothing else, and a wrong folder wastes
  the run. If it is in another repository, use that one's root only if the user named that repository; otherwise say where
  you found it and ask, because its code leaves this computer. If you cannot find it, ask. Do not call until it is clear.
- Pass on everything the user said (the error, the context, the criteria), not a summary: the tool does not see this
  conversation.
- `review_target`: what to review (files, a diff, a commit range; the uncommitted changes if the user named nothing).
  `guidelines`: the standards the user named, if any.
- If `review` is not among your tools, or it answers that it is off («está apagada»), run nothing and do not queue a request
  on your own. Tell the user it is off and how to turn it on: the "Plan, review y audit dentro de agy" checkbox in
  Lagrange Terminal (Motores, agy card), or `agy_motores_en_agy: true` with `set_config` from another session.
  `review` then shows up within seconds, without restarting agy (restart it only if it does not). Offer to do it yourself in this conversation, and wait for the answer.

## Existing request

Lagrange (a Claude Code plugin) does not launch agy: when it needs a code review it writes a request file and the user
runs it here, in their own agy session.

1. **Find the request.** With an id (6 hex characters, e.g. `a1b2c3`), the request is
   `.lagrange/agy/pedidos/<id>.md` at the root of the project's main checkout (in a git worktree, the parent folder of
   `git rev-parse --path-format=absolute --git-common-dir`, #430). Without an id, list
   `.lagrange/agy/pedidos/*.md` whose frontmatter says `tipo: review` and that have no
   `.lagrange/agy/informes/<id>.md` yet: if there is exactly one, use it; if there are several, show them (id,
   `creado`, `rama`) and ask which one; if there is none, say so and stop.
2. **Read the whole request** and follow its instructions. It carries the full process, the task and, in
   `.lagrange/agy/pedidos/<id>/`, the git context (status, log, diffs). The code is in the folder of its `cwd:` field;
   if that folder is outside your workspace, tell the user and stop.
3. **Write the report** to the exact path in the request's `informe:` field, starting with the exact header the
   request gives (`---
id: <id>
---`). 
4. Do not edit any other file of the project. When done, tell the user: "Informe <id> listo: recogelo en Claude Code."
