# Security

Workdesk reads your Claude Code chats and can send replies to them, so we take security problems seriously.

## Telling us about a problem

Please **don't open a public issue** for a security problem. Use GitHub's private report instead:
on this repository, go to **Security** → **Report a vulnerability**. Only the maintainers see it.

Say what the problem is, how to make it happen (with made-up data), and what someone could do with it.
We will answer within a few days and tell you when it is fixed.

## What Workdesk does, for checking

- `recorder.mjs` only reads chat files under `~/.claude/projects` and writes under `~/.workdesk`. (Its
  `backup` command, which you run yourself if you want it, also writes a locked copy to your Google Drive folder.)
- `bridge.mjs` runs on your Mac only. It is started by the desk app and never listens on a network port.
  It runs Claude Code (`claude`) for the chats you answer from the desk, and opens Terminal, VS Code or a link
  only when you press the button for it.
- The desk page talks only to claude.ai (your own account) and loads one font from Google Fonts.
- Every collection the page saves is owner-only (`desk/capabilities.json`).
- `setup.mjs` changes `~/.claude/settings.json` only after you say yes, and saves a backup first.

If you find Workdesk doing anything outside this list, that is a bug we want to hear about.
