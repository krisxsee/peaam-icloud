# Regression
Two parts prove that [requirements.md](../requirements.md) still holds: Peaam's own rules without Apple on each push, and a short run on real Apple Notes before a release.
## On real Apple Notes
`bun run check`, 1 minute at most, on 3 notes. `bun run check rich`, `linked` or `cut` runs one of them alone.
- Three services work on copies of the local data: one for the AI, one as the phone, one that is stopped mid-write.
- **Rich:** every kind of text, list, table, file, card and drawing Format, Files and Draw name. It is written, edited in one call, sent twice, undone and redone, and the phone reads each step. A line typed on the phone survives an undo sent twice and an AI's rewrite, and stands once when the AI writes it too. The AI and the phone write at once, and each change lands once.
- **Linked:** links to the rich one and back. Its folder is deleted, and the note comes back whole. In a private folder it stays closed to every tool, and once the user deletes it there, the AI can't bring it back.
- **Cut:** its service is stopped right after it answers the new note, and again during an edit. Sent again, each is there once and whole.
- **Together**, in a full run: the rich note is renamed, moved and found, and the link to it follows.
- No title or text reaches the log.
- A piece added to the requirements joins the rich note.
## Result
- Any broken rule turns the run red and names the check, what was expected, what came, and whose fault it is: Apple's when Apple refused the call, else Peaam's.
- At 1 minute the run stops, turns red and names the checks it did not finish.
- No verdict: only Apple failed, a site the files come from is down, or another run is going.
- The notes stay in one folder until the next run, to open in Notes on Mac, iPhone and iPad.
- A check counts once it catches a planted bug.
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
