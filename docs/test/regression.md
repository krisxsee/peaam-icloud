# Regression
`bun run check` proves that every claim in [requirements.md](../requirements.md) still holds, on real Apple Notes, after each group of changes and after each deploy.
## The note
- As rich as a plan for a month in Japan: long, with every piece Format, Files and Draw name, mixed together and nested in each other.
- New each run: other words, languages, order and sizes. The run prints a number that builds the same note again.
- A piece added to the requirements joins the note.
## What happens to it
Everything a user or an AI can do, on every piece of the note:
- Add, change, restyle, resize, move and remove it, one at a time and many in one call.
- Edit from several chats at the same moment, on different lines, on the same line, and during a rewrite.
- Undo, redo and bring back an older version.
- Rename, move, copy, split, merge, delete and bring back the note, and its folder.
- Change and delete notes elsewhere, then search: the first answer shows it.
- Find it by any word, tag, date, file, text in a photo, and by a related note.
- Send the same request twice, ask for what isn't there, and ask for what isn't shared.
## What must hold after every step
- **Exact:** only what was asked changed, down to each word, style, file and stroke.
- **Native:** every piece is the real Apple Notes kind, with its style, size and place, and nothing added on Peaam's own.
- **Lasting:** undoing every step returns the first note.
- **Instant:** Peaam's own part takes under 1 second. Apple's time is shown apart.
- **Natural for an AI:** plain markdown goes in, one call does the whole request, and the reply alone tells what changed, what left and how to undo it. A refusal says what to do instead.
- **True:** what the reply says is what the next read shows, or the next reply tells why not.
## Result
- Any broken rule turns the run red and names the step, the piece, the rule, and whose fault it is: Peaam's or Apple's.
- It works in one folder of its own. The last note stays there until the next run, to open in Notes on Mac, iPhone and iPad: it looks made by hand.
- A check counts once it catches a planted bug.
## While the user's phone is at work
`bun run check:devices`, on real Apple Notes, in about a minute. It works on copies of the local data, one for the AI and one as the phone, and cleans up after itself.
- A line typed on the phone survives an AI's rewrite and an undo sent twice, and stands once when the AI writes it too.
- Two services write one note at once, and each change lands once.
- An unshared note stays closed to every tool, and a note taken back into a private folder stays private.
- A write cut off by a stop, sent again, is there once and whole.
- A deleted note, and a deleted folder's notes, all come back.
- No title or text reaches the log.
## Without Apple
`bun test`, in about 8 seconds, with made-up accounts on data of its own. Each push runs it, and a failure stops the deploy.
- Rules: merging, a request sent again, shared folders, every time limit, and what a fault report leaves out.
- Notes: random ones with every text style, list and language, edited by two writers, taken back to a version, and totals that follow a number.
- Tables, drawings, search with typos, and the browser's proof of the Apple password.
- Pages clicked in a browser: picking folders, Allow and Deny, Copy, disconnecting a device, signing out all devices.
- A database from an older release opens with sign-ins, apps and folder choices kept.
- The running server: connecting, disconnecting, erasing, two accounts, a rush of large accounts, broken and locked files, and the names and inputs of the tools.
- After a deploy, GitHub checks that the home page, settings and the AI address answer.
## Checked elsewhere
How an AI understands a person, how a newcomer connects, and sign-in: [acceptance.md](acceptance.md).
