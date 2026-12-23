# Decisions
The choice, then why.
## Apple
- Notes stay in Apple: less to leak, one source of truth.
- Unofficial API: the only way in.
- One sign-in attempt: Apple locks accounts that retry.
- Advanced Data Protection stays on, approved on a device: the user's security stays theirs.
- Write as devices do, with no sync layer: devices already merge.
- Ask Apple what changed before reading a note again: one small answer stands in for the whole note.
## Service
- Deploys only from GitHub: the open code is the running code.
- Only file opening scales out: it takes most memory and processor time and needs no database.
- File servers are an app of their own: a hostile file finds no keys and no accounts there.
- Wrong passwords pause sign-in, briefly, then for a day: guessing stays slow, a typo costs little.
- Calls and changed notes are limited per account: a looping agent can't flood Apple or rewrite thousands of notes.
- 80 notes at once, then 10 a minute: Apple blocked an account for 17 minutes after 186 changes in 10, and this stays at 180.
- Only the connect page is limited per address: AI clients share servers, so a limit there would lock out everyone behind them.
- Each account has its own key, opened by what the user holds: a stolen disk opens nothing.
- A new Apple password starts the account fresh: the old key can't be opened.
- In development, signing in at localhost lets the test bridge in: tests need no consent. A server with its own `DATA_KEY` has no such way in.
## Editing
- Markdown in and out: every model knows it.
- Write only what changed: markdown holds less than Apple.
- Merge instead of refuse, the user wins shared lines: a refusal costs a round trip.
- A whole rewrite starts from the note as last shown whole, and wins over another chat's change: text sent back restores the note.
- Merge first, then parse the whole note: parsed in pieces, tables turn into text.
- Read markdown line by line: in standard markdown one stray line changes its neighbors.
- Match attachments by identity: repeated text lands in the wrong place.
- A `[[Title]]` means a note made in the same call before an older one of that name: a new wiki links to itself.
- Files move by reference: bytes skip the agent.
- Files attach from the web only, for now: Claude doesn't yet pass chat files to custom connectors. ChatGPT does, so it can come first.
- A file that can't be fetched stays a link and is named: a silent link reads as success.
- From a page, only the photo it declares for link previews attaches: every site names it the same way, and other files on a page would be a guess.
- Empty lines are the agent's to place: Notes shows a paragraph gap as an empty row.
- Undo brings back a whole version: people know version history, and reversing single edits among later ones needs many rules.
- A version is named by its time: users think in times, and "the last edit" may be another chat's.
- Versions thin by the hour after a day: small steps matter only while fresh, and a count limit would drop a busy note's original early.
- Versions stay 7 days: damage is often noticed days later, and longer would hold too much old text.
## Tools
- Consent shows the receiving site: a connector can claim any name.
- An AI app is trusted only by an address it alone receives at: Microsoft Copilot and VS Code share theirs with other developers, so they get the warning.
- Tool text states facts: examples push agents into unasked acts.
- Server instructions ask for the result alone: agents tell users about code and tool limits.
- A read brings the files with the note, and only as many notes as fit with theirs: told to ask for them, agents answered without looking.
- Files follow the text instead of sitting inside it: a whole rewrite would write their words into the note.
- Reading one section is its own input: weaker models never tried a heading as the cursor.
- A whole rewrite needs every part of the note shown first: from one part, it would delete the rest.
- A whole rewrite lists what it took out: the agent can't see what it dropped by accident.
- SQLite's full-text engine ranks search: homemade ranking hides the right notes.
- Folder actions live in move and delete: one verb per action.
- Tool names, descriptions and inputs freeze once accepted: new wording makes users approve again.
- Edit and delete count as destructive: both can remove a whole note, so clients ask first.
## Drawing
- SVG inside the markdown: models write it well, with no extra tool.
- The guide loads on request: most sessions never draw.
- The guide holds what models can't know, one default look and one quality line: more slows agents with no gain.
- The agent draws once, with no review: rounds multiply the time.
- The agent names ink and weight, the service sets widths and dark colors: agents miscalculate both.
- A shape without a fill is an outline, unlike SVG: a forgotten `fill="none"` paints black.
- A heavy drawing lands coarser, and the tool text stays silent about it: told about cost, models draw plainer.
- Lines sway, and fills sway with them: drawings look hand made.
- Labels are native text boxes in Bradley Hand: the user edits them in any language.
- The server pictures labels in Pangolin: a free font near Bradley Hand, with Cyrillic.
- A drawing reads as a file or picture, as code only when asked: code costs tokens.
- The agent's shapes read back as it wrote them: rebuilt from strokes, one shape becomes dozens.
- An edit lands as a new drawing in the same spot: Mac and iPad save their old copy over an edit in place. A line drawn on a device during that edit is lost.
## Project
- Contributions come under a CLA: the hosted version and any future license stay open without asking each contributor.
