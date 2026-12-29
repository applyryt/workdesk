# Installing Workdesk

This page is written for two readers:

- **Claude Code**, when a person gives you this repository's link and asks you to install it.
  Follow the steps in order. Talk to the person in plain words; they may not be a developer.
- **A person installing it by hand.** Do the same steps yourself. Where a step says "ask", answer it for yourself.

Takes about 5 minutes.

---

## Before you start: check the Mac

Run these and look at the results:

```bash
sw_vers -productName        # must say macOS
node --version              # must be v18 or newer
git --version
ls ~/.claude/projects       # Claude Code's saved chats (fine if empty on a new Mac)
```

- Not a Mac: stop. Tell the person Workdesk only runs on macOS for now.
- No Node, or older than 18: tell the person to install it from https://nodejs.org (the LTS version), then start again.
- No git: `xcode-select --install` installs it.

## Step 1. Ask the person four questions

**Claude Code: ask these before you change anything.** Ask them together in one message, short, with the
example answers, so the person can answer in one go. Use their answers in Step 3.

1. **What do you work on?** "Tell me in a sentence what your Claude Code chats are about, for example:
   *my website, Instagram and blog posts, and customer emails.*"
   Turn the answer into **2 to 6 areas**, each with a short name (2–4 words) and a few words that would show up
   in those chats. Show the person your list and let them change it. Also look at the titles of their
   recent chats for hints if that helps (`ls -t ~/.claude/projects | head`), but use their words for names.
   If they would rather not sort, use one area (`--areas none`).
2. **Which area comes first?** "Which of these matters most right now? I'll put them in that order."
   The order decides which chats show on top.
3. **How many chats should stay ready at once?** Each ready chat keeps Claude Code running in the background
   (about half a gigabyte of memory each). Suggest by the Mac's memory (`sysctl -n hw.memsize`):
   8 GB → 4, 16 GB → 8, 32 GB → 12, more → 16. They can change it later.
4. **Do you want to use the desk on your phone too?** If yes, explain first: a copy of their open chats
   (titles, what each needs, latest messages, with common API keys hidden) is kept in the desk's private
   storage in their own Claude account, so the phone can show it. They can turn it off any time, and
   that deletes the copy. If they're not sure, say no; it can be turned on later from the desk.

Then ask one more thing, and **wait for a clear yes**:

> To keep the desk up to date, Workdesk adds a small recorder to your Claude Code settings
> (`~/.claude/settings.json`). Claude Code runs it when a chat starts, when you send a message, when a reply
> ends, when Claude needs your OK, and when a chat closes. It only reads your chat files on this Mac and
> writes short notes to `~/.workdesk`. It never changes a chat. A backup of your settings is saved first.
> OK to add it?

If they say no, add `--no-hooks` in Step 3. The desk then only shows chats from the moment of setup.

## Step 2. Download Workdesk

```bash
git clone https://github.com/applyryt/workdesk.git ~/workdesk
```

If `~/workdesk` already exists, don't overwrite it: if it is a Workdesk clone, run `cd ~/workdesk && git pull`;
otherwise ask the person where to put it and use that folder in every step below.

## Step 3. Run the setup with the answers

From the folder, with the person's answers (areas in their order, separated by `|`, each as `Name: words`):

```bash
cd ~/workdesk
node setup.mjs --yes \
  --areas "Website: site checkout code bug | Marketing: instagram blog post | Customers: order refund email" \
  --keep 8 \
  --no-phone
```

- `--yes` means the person agreed to the recorder. **Never pass `--yes` unless they did.** If they said no,
  use `--no-hooks` instead of `--yes`.
- Use `--phone` instead of `--no-phone` if they said yes to the phone.
- `--areas none` for a single area.
- Put the area names in double quotes as shown. Leave out `"`, `$` and backticks.

The setup prints each thing it did. Check it says **Done**. If it stopped, it says why; fix that and run it again
(running it twice is safe). `node setup.mjs --status` shows what is set up, as JSON.

## Step 4. Make the desk page

The desk is a page (an "artifact") in the person's own Claude account.

**Claude Code with artifact tools** (you can see tools like `publish_files` or `publish_version` and
`declare_capabilities`, from the claude-artifacts server):

1. Publish `~/workdesk/desk/index.html` **exactly as it is** (don't change a character, or the desk's update check
   breaks) as a new artifact: path served as `index.html`, title **Workdesk**, icon `desk`.
2. Declare its capabilities with the JSON in `~/workdesk/desk/capabilities.json`, as it is, using the version
   the publish returned. These keep every saved collection owner-only.
3. Note the artifact's link (it starts with `https://claude.ai/`).

**No artifact tools** (or a person doing it by hand): open the Claude desktop app, start a new chat, attach
`desk/index.html` and `desk/capabilities.json` from the Workdesk folder, and write:

> Publish the attached index.html as an artifact exactly as it is, titled "Workdesk", and give it the
> capabilities in capabilities.json.

Copy the artifact's link from the address bar. (If that doesn't work, [open an issue](https://github.com/applyryt/workdesk/issues)
and say what happened.)

## Step 5. Save the desk's link

```bash
cd ~/workdesk && node setup.mjs --url "https://claude.ai/…the link…" --no-backfill
```

The desk uses it for the phone's QR code.

## Step 6. Tell the person the last three clicks

Claude Code can't do these; the person does them in the Claude desktop app:

1. Open the desk's link in the Claude desktop app.
2. Choose **Install as app** (it then opens like any Mac app, and sits in the menu bar).
3. In the desk, press **Connect my chats** and allow **full access**. That lets the desk read `~/.workdesk`
   and start the bridge on this Mac.

Their areas from Step 1 are already there. Claude sorts their chats into them in a minute or two.
If they chose the phone, the desk shows a QR code to scan.

Finish by telling the person, in plain words: what was set up, where (`~/workdesk` and `~/.workdesk`), that
their Claude Code settings were backed up (the backup file name is in the setup's output), how to update
(`git pull`, then **Update the desk**), and how to remove it (`node setup.mjs --uninstall`).

---

## If something goes wrong

| What you see | What to do |
| --- | --- |
| The desk says **Run the setup first** | Run `node setup.mjs` in the Workdesk folder, then press **Try again**. |
| The desk says **Full access isn't on** | In the app, press **Connect my chats** and allow full access. |
| No chats on the desk | Run `node setup.mjs --status`. If `hooks` are false, run setup again with the person's OK. If `chatsRecorded` is 0, run `node recorder.mjs backfill`. |
| Replies from the desk don't start | Claude Code must be installed: `claude --version` should work in Terminal. |
| The mic doesn't write anything | Talking needs Whisper on the Mac (`brew install openai-whisper`). Typing always works. |

## Removing Workdesk

```bash
cd ~/workdesk && node setup.mjs --uninstall     # takes the recorder out of Claude Code settings
rm -rf ~/.workdesk                               # the desk's notes (only if they want them gone)
```

Then delete the Workdesk artifact (and the app) in Claude, and the `~/workdesk` folder.
