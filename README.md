# Workdesk

> **Claude Code:** if someone gave you this link and asked you to install Workdesk, open
> [INSTALL.md](INSTALL.md) and follow it from the top. Ask the person its questions before you change anything on their Mac.

**All your Claude Code chats on one screen, sorted by what needs you. Answer them from your Mac or your
phone, and keep every new idea in one place.**

![Workdesk with made-up chats: the chats that need you on top, a chat asking you to choose, a chat asking for your OK, and an idea saved to the ideas pad](docs/demo.gif)

## Why I built this

I'm Ruchith, co-founder and CTO of [ApplyRyt](https://applyryt.com/?utm_source=github&utm_medium=readme&utm_campaign=workdesk&utm_content=story).
We apply to jobs for job seekers: only jobs they qualify for, each with a resume built for that job.

As a founder, I do many things at the same time. On a normal day I have Claude Code chats going for our
product, our marketing, our ads and our hiring, all at once. Keeping track of them was the hard part.
A chat would sit and wait for my answer while I was busy in another one. A new idea would come to me in
the middle of a task, and by the time I finished, it was gone.

So I built Workdesk for myself:

- Every chat is on one screen, with the most important ones on top, so my main work always comes first.
- When an idea comes up while I'm working, I say it or type it into the ideas pad and get back to what I was doing.
- I can see which chats need me and answer them from my phone, wherever I am, as long as my Mac is on with the desk open.

Now I get more done in a day, and my main work still gets done first. It works for me, so we're sharing it
free. I hope it helps you too. If it does, a star here on GitHub helps other people find it.

Ruchith

Workdesk runs on your Mac. It is free and open source (MIT).

## What it does

- **One list, most important first.** Every open chat, in areas you name (for example *Website*,
  *Marketing*, *Orders & customers*), in the order you choose. A blue dot marks the chats waiting for you.
- **A one-line summary of each chat.** Claude reads each chat's latest reply and writes one plain line:
  what it did, and what it needs from you.
- **Answer from the desk.** Reply, pick one of the options Claude offered, or press **Allow** / **Don't allow**
  when Claude asks to run a step.
- **Chats stay ready.** Workdesk keeps a few chats running in the background, so your reply starts fast.
  You pick how many (each takes some memory).
- **Ideas pad and calendar.** Say or type an idea while you work. It's saved as one card, exactly as you said it.
  Later, give it an area, start a chat from it, or plan it on the calendar.
- **Talk instead of type** (optional; uses Whisper on your Mac if you have it).
- **Your phone** (optional, off until you turn it on). See your chats and answer them from your phone.

| A chat asking you to choose | A chat asking for your OK |
| --- | --- |
| ![A chat with options to pick](docs/chat.png) | ![A chat asking to allow a step](docs/allow.png) |

| First run: your areas | On your phone |
| --- | --- |
| ![The first-run questions](docs/setup.png) | ![The desk on a phone](docs/phone.png) |

*The demo and all pictures use made-up chats from a pretend candle shop.*

## Install

**The easy way:** open Claude Code on your Mac and say:

```
Install Workdesk from https://github.com/applyryt/workdesk
```

Claude Code reads [INSTALL.md](INSTALL.md), asks you four short questions (what you work on, the order,
how many chats to keep ready, and the phone), sets it up, and makes your desk page. It asks before it
changes your Claude Code settings.

**By hand:** follow [INSTALL.md](INSTALL.md) yourself. Each step says what to run.

**You need:**

- a Mac (macOS) with [Claude Code](https://docs.claude.com/en/docs/claude-code) and a claude.ai account
- the Claude desktop app (the desk installs as a Mac app from it)
- Node 18 or newer, and git

## How it works

Three small parts, all in this folder:

| Part | What it does |
| --- | --- |
| `recorder.mjs` | Claude Code runs it at 5 moments (a chat starts, you send a message, a reply ends, Claude needs your OK, a chat closes). It reads the chat files in `~/.claude/projects` and writes short notes to `~/.workdesk`. It never changes a chat. |
| `bridge.mjs` | The desk app starts it on your Mac. It reads those notes, and runs Claude Code for the chats you answer from the desk. |
| `desk/index.html` | The desk itself. It lives as a private page (an "artifact") in your own Claude account. Installed as a Mac app, it can reach `~/.workdesk` and start the bridge. |

`setup.mjs` sets these up: `node setup.mjs --help` lists what it can do.

## Privacy: what leaves your Mac

Your chats stay on your Mac. These are the only things that leave it:

- **Summaries and sorting.** To write each chat's one-line summary, and to put chats in your areas,
  the desk sends a chat's title and parts of its latest messages to Claude, through your own Claude account
  (the same way any chat with Claude works).
- **Your areas, ideas and plans** are saved in the desk page's own storage in your Claude account.
  Only you can read them, even if you share the page.
- **The phone link, only if you turn it on.** A copy of your open chats (each title, what it needs and its
  latest messages, with common API keys hidden) is kept in the same private storage so your phone can show it.
  Turn it off and that copy is deleted. A photo you send from your phone goes through the page's own file storage.
- **The font.** The page loads the Inter font from Google Fonts.
- **Talking (optional).** Whisper turns your voice into text on your Mac. The first time, Whisper itself
  downloads its speech model.

Nothing is sent to us, and there are no analytics. To check, read `bridge.mjs`, `recorder.mjs` and
`desk/index.html`: everything Workdesk sends is in those three files.

## Updating

```
cd ~/workdesk && git pull
```

The desk notices the new version and shows an **Update the desk** button. Press it. (Or tell Claude Code:
"Update Workdesk.")

## Removing it

```
cd ~/workdesk && node setup.mjs --uninstall
```

This takes the recorder out of your Claude Code settings. Your desk's notes stay in `~/.workdesk` until you
delete that folder. Delete the Workdesk page (and app) in Claude.

## Questions and ideas

- Something broken or confusing: [open an issue](https://github.com/applyryt/workdesk/issues).
- Want to help: see [CONTRIBUTING.md](CONTRIBUTING.md). Every change is checked by a person before it goes in.
- A security problem: see [SECURITY.md](SECURITY.md). Please don't post it in a public issue.

## Who made this

Ruchith, co-founder and CTO of [ApplyRyt](https://applyryt.com/?utm_source=github&utm_medium=readme&utm_campaign=workdesk&utm_content=footer).
Built for running many Claude Code chats a day, and shared free.

Workdesk is not made by, or affiliated with, Anthropic. Claude and Claude Code are Anthropic's products.

## License

[MIT](LICENSE)
