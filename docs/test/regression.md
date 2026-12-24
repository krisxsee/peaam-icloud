# Regression
`bun run check` proves that every claim in [requirements.md](../requirements.md) still holds, on real Apple Notes, after each group of changes and after each deploy. It runs the same way locally and on production.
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
- Find it by any word, tag, date, file, text in a photo, and by a related note.
- Send the same request twice, ask for what isn't there, and ask for what isn't shared.
## What must hold after every step
- **Exact:** only what was asked changed. Every other word, style, file and stroke is as it was.
- **Native:** every piece is the real Apple Notes kind, with its style, size and place, and nothing added on Peaam's own.
- **Lasting:** the note is as sound after the last step as after the first, and undoing every step returns the first note.
- **Instant:** Peaam's own part takes under 1 second. Apple's time is shown apart.
- **Natural for an AI:** plain markdown goes in, one call does the whole request, and the reply alone tells what changed, what left and how to undo it. A refusal says what to do instead.
- **True:** what the reply says is what the note holds.
## A result to trust
- Any broken rule turns the run red and names the step, the piece, the rule, and whose fault it is: Peaam's or Apple's.
- The files it attaches are our own, so another site's outage changes nothing.
- It works in one folder of its own. The last note stays there until the next run, to open in Notes on Mac, iPhone and iPad: it looks made by hand.
- A check counts once it catches a planted bug.
- The base is ready when 10 runs in a row are green, each under 2 minutes.
## Checked elsewhere
How an AI understands a person, how a newcomer connects, and sign-in: [acceptance.md](acceptance.md).
