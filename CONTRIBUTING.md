# Helping with Workdesk

Thanks for wanting to help. This page is for people and for their Claude Code.

## Good first steps

- **Found a bug?** [Open an issue](https://github.com/applyryt/workdesk/issues/new/choose): what you did,
  what you expected, what happened, your macOS and Node versions. Never paste a real chat or a key;
  describe it or use made-up text.
- **Have an idea?** Open an issue first, so we can agree on it before you build it.
- **Want to fix something?** Comment on the issue so no one else starts the same thing.

## Making a change

```bash
git clone https://github.com/<you>/workdesk.git && cd workdesk
npm install                      # Playwright, for the checks
npx playwright install chromium  # once
# …make your change…
node scripts/stamp.mjs           # after any change to desk/index.html
npm test                         # all checks, on made-up chats
```

Then open a pull request. In it, say:

1. **What** it changes, in a sentence or two.
2. **Why**: the issue it fixes, or what was hard before.
3. **How you tested it**: the `npm test` result, and what you tried by hand in the desk app.
4. Screenshots if it changes the screen, **made-up chats only** (`node test/first-run.mjs` with `KEEP=1`
   keeps its screenshots).

If Claude Code is making the change for you, ask it to read [CLAUDE.md](CLAUDE.md) first. Its rules apply
to every change.

## What gets accepted

A maintainer reads every pull request and tries it before it goes in. We say yes to changes that:

- keep the checks passing, and add a check for what they fix or add;
- keep the privacy promises in the README (no analytics, no new servers, the phone off by default);
- keep the screen in plain words;
- work with an older `bridge.mjs` or desk page (people update the two at different times);
- do one thing.

We may say no to a change that is good but doesn't fit, or ask you to split it. That is about the project,
not about you.

## Code style

Match the file you're in. The desk page is one HTML file on purpose: no build step, no packages at run time.
Node scripts use only Node's own modules.

## License

By sending a change you agree it is shared under the [MIT License](LICENSE), like the rest of Workdesk.
