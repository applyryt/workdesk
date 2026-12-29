# Workdesk: notes for Claude Code

You are in the Workdesk folder. People usually ask you one of three things here:

- **"Install Workdesk"**: follow [INSTALL.md](INSTALL.md) from the top. Ask the person its questions first.
- **"Update Workdesk"**: run `git pull` in this folder, then tell the person to press **Update the desk** in
  the desk app. If `git pull` reports local changes, ask before you do anything with them.
- **"Change Workdesk"** (fix a bug, add something): read the rest of this page first.

People reading this file are welcome too: it is the short version of how the code is put together.

## The parts

| File | What it is |
| --- | --- |
| `recorder.mjs` | Run by Claude Code hooks. Reads `~/.claude/projects/*/*.jsonl`, writes `~/.workdesk/chats/<id>.json` (one row per chat) and `~/.workdesk/slim/<id>.jsonl` (a slim copy). Must never change a chat and must always exit 0. |
| `bridge.mjs` | Started by the desk app. Builds the chat list, runs Claude Code for replies sent from the desk, keeps a few chats ready (`settings.json` `keepMax`). One command per call, JSON lines out. |
| `desk/index.html` | The whole desk page, one file: the Mac view and the phone view. It runs as a claude.ai artifact and uses `window.claude.use(...)` capabilities (declared in `desk/capabilities.json`). |
| `setup.mjs` | Writes `~/.workdesk/config.json`, adds the recorder hooks after a yes, runs a backfill. `--help` lists the options. |
| `stt_server.py` | Optional: keeps Whisper loaded while the mic is on. |
| `test/` | Checks, all on made-up chats (`test/fixtures.mjs`). |

The data folder is `~/.workdesk` (`WD_HOME` changes it, for tests).

## Rules

1. **Never use a real chat** in a test, an example, a screenshot, an issue or a commit. Tests use the made-up
   chats in `test/fixtures.mjs` and a throwaway `HOME`. Nothing from `~/.claude` or `~/.workdesk` goes in the repo.
2. **Never change `~/.claude/settings.json` by hand.** Only `setup.mjs` does it, and only after the person said
   yes (`--yes`). Never run the tests in a way that touches the real one; `test/setup-check.mjs` proves it doesn't.
3. **After any change to `desk/index.html`, run `node scripts/stamp.mjs`.** The desk compares that stamp with
   the file to know when to offer an update, and the checks fail if it is stale.
4. **Run the checks before you say a change works:** `npm install` once, then `npm test`
   (setup checks, first-run checks, the full desk checks; a few minutes, all on made-up chats).
   `test/keeper-check.mjs` uses real Claude Code and a little Claude use, so run it only when you change how
   chats are kept ready, and only with the person's OK.
5. **Privacy stays as the README says.** No analytics, no calls to servers other than claude.ai (and the font).
   The phone link stays off until the person turns it on. Every new saved collection gets an owner-only rule in
   `desk/capabilities.json`.
6. **Plain words on screen.** The desk is for people who are not developers: short sentences, no jargon,
   US English. Say what happened and what to do next.
7. **Keep old desks working.** People update the page and the bridge at different times. A newer page must work
   with an older `bridge.mjs` and the other way round: add options, don't rename or remove them.
8. **Clean up what you make while testing**: temp folders, screenshots, servers, browser windows.

## Sending a change

See [CONTRIBUTING.md](CONTRIBUTING.md). In short: one change per pull request, say what you tested and how,
include `npm test` output, no real chats anywhere. A maintainer reads every change before it goes in.
