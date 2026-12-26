# Voice

Voice in Lagrange separates three decisions: **the words**, **who authors them**, and **how they sound**.
Voicebox and OmniVoice are delivery providers, not identities.

## Narration

`/lagrange:narrate` speaks a short status update after a task or checkpoint. Claude does not generate the text in
its own context:

1. Claude invokes `/lagrange:narrate` or the `narrate` tool.
2. The plugin finds the session log and extracts the latest checkpoint (goal, modified files, final test status).
3. `agy` drafts a 2–3 sentence script with `--effort low` (Gemini quota, **zero Claude tokens**).
4. The resolver chooses only declared, available audio resources; if none can be used, the script is returned as
   `text-only` instead of being lost.

`/lagrange:narrate` plays locally. When called programmatically, local playback is off by default
(`local_playback: false`) so background narration does not startle anyone; it still reaches Telegram if configured.

```
/lagrange:narrate
/lagrange:narrate "Cloud Finch"   # one-shot acoustic profile
/lagrange:narrate en             # declared English route
/lagrange:narrate es             # declared Spanish route
```

## Say

`narrate` writes its own script. `say` speaks text you already have:

```json
{ "text": "The deploy finished, thirty-five tests green." }
```

It shares the emission pipeline — resolver, activation, text-only fallback, local playback and Telegram delivery —
and differs only in where the words come from.

- **Always sanitized locally.** Markdown, code blocks, paths, URLs and emoji are stripped; token-shaped strings are
  redacted before synthesis. The spoken text also becomes the Telegram caption and reaches `daemon.log`.
- **`polish: true` is opt-in.** Gemini rewrites the text in spoken style. The prompt is a *rewrite* instruction, not
  a summarize-from-facts one: it cannot add information the message did not contain.

## Voice setup

`voice_setup` is the only source of implicit voice preference. Detecting a profile, sample, model or running
server never makes it a default. A fresh installation without a setup is `unconfigured` and does not start audio
services on its own.

Each language default has two independent parts:

- `identity`: `neutral`, an explicit persistent `soul`, or the compatibility mode `profile`.
- `audio`: a profile plus provider and, for Voicebox, engine/model evidence. Qwen routes require `model_size`;
  OmniVoice routes do not accept `engine` or `model_size`.

The full example is in [[Configuration]]. Only the listed alternatives are tried, in order; an
acoustic fallback never changes the authoring Soul. Per-call `voice` authorizes one profile, and `soul` selects an
already-existing identity independently. An unavailable route yields a diagnostic `text-only` result while keeping
the message. `send_telegram: false` is honored.

**A voice per Claude account.** `identidad_sesion.<account>.voz` can set a voice and language for `say`, `narrate`
and summary narration in a Claude Code session. Precedence: requested voice/Soul → session identity → `voice_setup`
→ text without audio. It is recognized by the `clientInfo.name` of the MCP handshake, not by environment variables;
Codex and opencode do not get an identity. Set it with `set_config identidad_voz`; the account must already have a
name.

**Voicebox without the desktop app.** Once an explicit request or configured route authorizes it, the plugin can
start Voicebox headless with the app's data directory. If the app is open, nothing is started. GPU memory is managed:
one TTS model at a time, `keep_model`/`voice_model pin`, idle unload after `voicebox_idle_unload_minutes` (10) and
shutdown after `voicebox_idle_shutdown_minutes` (30), and a VRAM guard that refuses a model that would not fit. A
keeper never stops a Voicebox the desktop app started. The statusline shows VRAM in use over total; set
`statusline_voicebox: false` to hide it.

**OmniVoice** clones the same Voicebox voices from their samples, about ten times faster than Qwen 1.7B and in about
2 GB of VRAM, with flatter prosody. Install with `npm run omnivoice:install` (Windows + NVIDIA); weights are
CC-BY-NC. It has its own server, frees its model when idle, and keeps one TTS model resident across both engines.
`voz_por_perfil` is a provider preference for an explicit voice; an explicit `provider`/`motor`/`engine` wins.
On a GPU that generates slower than it speaks, long readings had gaps. The server measures every part and switches to
a light mode while that lasts: each part gets as many steps, from 16 to the usual 32, as fit while the previous part plays,
and the sampling temperature drops from 0.7 to 0, because 0.7 with few steps garbled long sentences. Fast GPUs never enter it.
Set `omnivoice_liviano` to `siempre` (always 16 steps) or `nunca` to force it, or `auto` for the default (global scope only).
`omnivoice_class_temperature` overrides the temperature in both modes.
A voice sample is encoded once and kept on disk (`muestras` in the OmniVoice folder); if it does not fit in free VRAM (about 300 MB per second of sample, so
common on 4 GB cards) it is encoded on the CPU, which adds some seconds to the first narration.
Voicebox stays the source of truth for voices and samples; a cache lets OmniVoice keep narrating if Voicebox is down.
When Voicebox is closed and its database has not changed since the last full read, an OmniVoice narration uses that cache
and does not start Voicebox at all.

If no declared provider can be reached, the content is preserved as text with stable reasons such as
`sample_missing`, `model_not_downloaded`, `provider_unavailable` or `setup_required`.

**Personality from the profile.** The `profile` identity mode can read Voicebox's `description` and `personality`
fields to adapt style without changing facts. It is ephemeral: no Soul, no persistent memory. For a persistent
identity use `identity: { "mode": "soul", "soul": "<key>" }`.

**A voice per Soul (since 2.14.0).** A Soul speaks its chats with the Voicebox profile named after it. The global
`voz_por_alma` (`{ "<soul key>": "<profile>" }`) overrides that for listening to a turn, auto-read, preparing the
voice and Telegram voice replies. It does not apply to `say` or `narrate`, and it
does not rename the Soul. It is read on every synthesis, so a change applies without restarting the daemon. If the
profile is missing in Voicebox, the default voice is used, as before.

**Editing a voice's character (since 2.14.0).** The Lagrange Desktop terminal can edit a profile's `description` and
`personality`. With Voicebox 0.5, 0.6 or 0.7 (0.6 and 0.7 since 4.33.0), and only while it is running (it is never
started for this), the plugin
sends the five fields Voicebox's `PUT /profiles/{id}` writes, copied from the profile, with the two new texts. Then it
checks the profile and its sample count again. If anything else changed, it restores what the PUT can restore and
reports what it could not. A designed voice made before Voicebox 0.7 also gets the design engine: Voicebox 0.7 sets
it on any save. The profile name, language, engine and samples are still edited in Voicebox.

**A voice's effects (since 2.16.0).** The terminal can also set a profile's Voicebox effects to one of Voicebox's
presets (Robotic, Radio, Echo Chamber, Deep Voice and any you created in the Voicebox app), or remove them. It has
the same limits as the character: Voicebox 0.5, 0.6 or 0.7, and only while it is running. The plugin sends
`PUT /profiles/{id}/effects` with the preset's chain, or `null` to remove it, then reads the profile again to check.
It never creates or edits presets, and it does not rebuild a custom chain made in the Voicebox app: choosing a preset
replaces it.

**Reading by fragments (since 2.17.0).** Spoken text is normally cut at 1,200 characters. The Lagrange Desktop terminal
can instead read a whole reply in fragments of about 400 characters. `GET /api/v2/turnos/<id>/voz` lists each
fragment's exact range in the displayed text, and whether it is mute (only code, links or emoji). It also lists the
ranges that are shown but not spoken. `POST /api/v2/turnos/<id>:escuchar` with `{ fragmento, huella, version }`
returns that fragment's audio with no 1,200-character cut. The terminal plays one fragment and asks for the next, so
it never makes two requests at once. A Telegram voice reply that finds a fragment synthesizing waits for that
fragment, so it is not dropped. Without a body, `:escuchar` reads the whole reply, as before. Telegram notes, `say`
and `narrate` keep the 1,200-character cut. Since this version, `say` and `narrate` also redact `sk-…` keys before
speaking.

- **When you hear them.** Voicebox applies a profile's effects on every generation. `say`, `narrate`, chat replies
  and Telegram voice notes use the processed file. If Voicebox has not finished processing 5 seconds after the clean
  file, the clean file is used.
- **When you don't.** OmniVoice does not apply effects. A voice with a sample and no preferred engine speaks through
  OmniVoice first in immediate mode, so the terminal's **Test with Voicebox** button forces Voicebox. The real-time
  voice chat (`voice-chat/`) still plays the clean file.
- **Conflicts.** Saves of the character and of the effects run one at a time in the daemon. If the effects changed
  in Voicebox after the terminal read them, the save is refused with the current reading. Voicebox has no versioning,
  so a change made in the Voicebox app at the same instant can still win.

## Real-time voice

`voice-chat/*.py` are standalone companions, not a slash command: a persistent audio loop with barge-in does not
fit Claude Code's request/response model. They talk to the same MCP server (`voice_stream`) over stdio and keep
one `agy.exe` process alive across turns.

- `voice-chat/text_loop.py` — console input, stdlib only.
- `voice-chat/voice_loop.py` — microphone input with Silero VAD and real barge-in: speech cuts playback and cancels
  in-flight synthesis.

Both use the same `voice_setup` resolution as Node and exit with `setup_required` before starting a provider or
opening the microphone unless a persisted setup or explicit `--voice` authorizes the route. `--soul` selects
identity independently. The microphone loop verifies its STT model and refuses conflicting VRAM pins
(`--soltar-pin` releases one); it needs `pip install -r voice-chat/requirements.txt`.

**Progress signals** play short cached cues in the chat voice (OmniVoice only): thinking, web search, reading a
page, reviewing files, and named MCP servers. At most three per turn and never the same one twice; `--senal-ms 0`
turns them off.

**Project directory.** The chat treats the directory you launch it from as the project; agy runs its commands there.
Without it, agy's shell starts in its own scratch folder.

**Confirmation brake.** Both loops open with `confirmacion: true`, so agy runs without
`--dangerously-skip-permissions` and denies shell commands, MCP calls and `read_url` on its own. When a turn ends
with something denied, the chat asks out loud; a short "yes" relaunches agy with full permissions on the same
conversation for that turn only, then returns to the braked session. `voice_loop.py` can stop it with "stop". agy
does not gate `write_to_file`, so the chat says when it changed a file without asking. `--mode plan` is not a brake.

```bash
python voice-chat/text_loop.py --voice "Cloud Finch" --language en --soul brisa
python voice-chat/voice_loop.py --voice "Marina Sol" --language es --stt-model turbo
python voice-chat/text_loop.py
```

See [[Configuration]] for the keys and the
[Reference](https://github.com/KZvilla/lagrange-agent-runtime/blob/main/REFERENCE.md#mcp-tools-reference) for tool
parameters.
