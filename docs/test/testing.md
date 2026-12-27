# Testing
Three tests prove that [requirements.md](../requirements.md) holds.

| Test | Question | When | Time |
|---|---|---|---|
| `bun test` | Does Peaam's own code work, such as joining the user's edits with the AI's? It runs the real code, so the answer is reliable. | On each push, by itself | 25 seconds |
| `bun run check` | Does Apple accept and save the note? Only real Apple Notes can tell. | Before a release, by hand | 1 minute |
| [User tests](user-tests.md) | Does a real AI understand people and get it right the first time? | When the user asks, by hand | The length of the chats |

Whether a note looks right on an iPhone, only a person looking at it can tell.
## Rules
- No fake Apple. What needs Apple runs on real Apple Notes, and the rest runs without it.
- A question the code, the call log or `bun test` can answer never goes to Apple: each save holds up the user's own devices.
- `bun run check` starts only when at most 1,700 requests went to Apple in the last hour. A full run sends about 210.
- A run on real Apple Notes takes 1 minute at most, with the fewest notes and calls possible.
- As reliable as possible, and covering the product well.
- A check counts once it catches a planted bug.
- A failure breaks a rule, so its fix covers every case of that kind.
## How a result is judged
- The reference is a note made by hand on an Apple device. The same thing done through Peaam gives the same note, compared side by side in Notes.
- A rule holds on a new note and on a large one after 100 edits from a phone, a Mac and two AIs.
## bun test
Made-up accounts on data of their own, and no call to Apple. A failure stops the deploy.
- Random content is new on every run. A failure shows the smallest case it finds and the command that runs it again. `DEEP=20 bun test` tries 20 times as many cases.
- Rules: a request sent again, shared folders, also while they still load after sign-in, every time limit, and what a fault report leaves out.
- Merging: 30,000 random notes and tables that the user and the AI change at once. No line of the user's is lost or doubled, and what the AI wrote is in or named.
- Notes: random ones in every text style, list and language, edited by two writers, edited by the user and the AI at once, and taken back to any version, styles included.
- Broken markdown and damaged notes: no word is lost, the lines beside an edit stay, and nothing crashes.
- A note made on Apple devices, kept in `data/device-note.json` out of the repository: written from scratch it is stored as the device stored it, and a changed line leaves the others as they were. Without the file this is skipped, as on GitHub.
- Tables with typed signs, equal rows and one cell. Tables whose rows and columns come, go and move, and drawings where one shape changes and the user's strokes stay.
- Search: every word finds its note, with one letter wrong too. The browser's proof of the Apple password.
- Pages clicked in a browser: picking folders, Allow and Deny, Copy, disconnecting a device, signing out all devices.
- A database from an older release opens with sign-ins, apps and folder choices kept.
- The running server: connecting, disconnecting, erasing, two accounts, a rush of large accounts, broken and locked files, and the names and inputs of the tools.
- After a deploy, GitHub checks that the home page, settings and the AI address answer.
## bun run check
On 3 notes. `bun run check rich`, `linked` or `cut` runs one of them alone.
- Three services work on copies of the local data: one for the AI, one as the phone, one that is stopped mid-write. The local service first asks Apple for what changed since the last run, once for all three, and keeps it for the next run.
- **Rich:** every kind of text, list, table, file, card and drawing Format, Files and Draw name. It is written, edited in one call, sent twice, undone and redone, and the phone reads each step. A line typed on the phone survives an undo sent twice and an AI's rewrite, and stands once when the AI writes it too. The AI and the phone write at once, and each change lands once.
- **Linked:** links to the rich one and back. Its folder is deleted, and the note comes back whole. In a private folder it stays closed to every tool, and once the user deletes it there, the AI can't bring it back.
- **Cut:** its service is stopped right after it answers the new note, and again during an edit. Sent again, each is there once and whole.
- **Together**, in a full run: the rich note is renamed, moved and found, and the link to it follows.
- No title or text reaches the log.
- The run's calls and requests to Apple join the call log of the local data, and its last line says how many there were.
- A piece added to the requirements joins the rich note.
- Any broken rule turns the run red and names the check, what was expected, what came, and whose fault it is: Apple's when Apple refused the call, else Peaam's.
- At 1 minute the run stops, turns red and names the checks it did not finish.
- No verdict: only Apple failed, a site the files come from is down, or another run is going.
- The notes stay in one folder until the next run, to open in Notes on Mac, iPhone and iPad.
