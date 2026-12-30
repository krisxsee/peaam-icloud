# Decisions
The choice, then why.
## Apple
- Notes stay in Apple: less to leak, one source of truth.
- Unofficial API: the only way in.
- Each sign-in goes to Apple once, never retried: Apple locks accounts that retry.
- Works with Advanced Data Protection: turning it off would weaken the user's iCloud security.
- Changes are saved the way Apple devices save them: devices then merge them, so Peaam needs no sync of its own.
- Server instructions leave the shared folders unnamed: with an Ideas folder named up front, AIs read "my latest idea" as that folder and missed a newer note in another.
- A folder lists last edited first, the order search lists in: listed newest made first, AIs asked for a folder's latest note named a second one beside it.
- Later pages of a search or a folder follow the order kept from the first page: an order worked out anew on each page skips a note edited in between.
- Search lists notes and read opens one: when search brought whole notes, AIs searched every folder for text instead of opening the note in the folder the user named.
- Ask Apple what changed before reading or changing a note again: an unchanged note needs no second download, and one the user just moved is still found.
## Service
- Deploys only from GitHub: anyone can check that the public code is what runs.
- Development and the server run one fixed Bun version: a newer one on the server alone broke opening files, and no local test could show it.
- Files open on separate servers that start and stop with demand: opening files takes the most memory, and a malicious file can't reach accounts.
- Sign-in pauses for 15 minutes after three wrong passwords, and for 24 hours after three more: a user has room for typos, and an attacker gets few guesses.
- Sign-in limits count per Apple ID, never per address: people on one Wi-Fi never lock each other out.
- AI calls are limited per account, never per address: an AI stuck in a loop can't flood Apple, and AI apps share servers, so an address limit would lock out everyone behind them.
- Each account has its own key, opened by what the user holds: a stolen disk can't be read.
- A new Apple password starts the account fresh: the old key can't be opened.
- In development, signing in at localhost lets the test bridge in: tests need no consent. A server with its own `DATA_KEY` has no such way in.
## Editing
- Markdown in and out: every AI knows it.
- Write only what changed: markdown can't hold everything a note has, so saving the whole note would lose the rest.
- When the user and the AI change one note, both changes are merged, and the user's wins on the same line: refusing would make the AI read and send again.
- The same line means the same place: a guess by similar words named the wrong line in replies, while a line that stands twice is seen and removed.
- What isn't certain is kept twice or asked about, never guessed: a wrong guess changes a note without a word, and the AI answers most questions from the user's request.
- A whole rewrite merges from the text it was written from, which the number in the note's reference names: Peaam can't tell chats apart, and merged from another chat's read, a rewrite takes out lines its own chat never saw.
- A rewrite that names no read is refused: sending it again costs time, a wrong guess costs the user's lines.
- A change is answered before its pictures and files reach Apple and before Apple saves it: uploads take seconds, and the user feels every one. The next call waits for the save, so the AI never reads old text.
- Beside a note asked for by its title, the others show no excerpt, and a list of notes shows no text: a line meant for AI in an unrelated note made Claude's safety check stop the edit the user asked for.
- Only the server instructions ask to read a note again: a reminder at the end of every reply cost words on each call, and AIs read again without it.
- A read shows only the notes asked for: the user named where to look, and other notes pull the AI away from it.
- Merge first, then parse the whole note: parsed in pieces, tables turn into text.
- A table both changed stays the user's whole, and the reply shows the AI's: markdown gives rows and columns no identity, so any finer merge guesses, and the AI reads again and redoes its change on the user's table.
- Each markdown line is read alone: in standard markdown, one line can change how the next one looks.
- Files are matched by id: matched by the text around them, a file could land beside the wrong copy of that text.
- A `[[Title]]` links to a note made in the same call before an older one with that name: a new wiki's links stay inside it.
- The AI moves a file by its id: the file itself doesn't pass through the AI, which saves time and tokens.
- Files attach from the web only, for now: Claude doesn't yet pass chat files to custom connectors. ChatGPT does, so it can come first.
- A file that can't be downloaded stays a link, and the reply says so: otherwise the user thinks it's attached. Only a slow site's card is told in the next reply: waiting for the site held up every answer.
- From a page, only the photo it declares for link previews attaches: every site names it the same way, and other files on a page would be a guess.
- The AI places empty lines itself: Notes shows each one as an empty row, so adding them automatically would leave extra gaps.
- Undo brings back a whole version: people know version history, and reversing single edits among later ones needs many rules.
- Undo of the AI's last edit leaves in what the user typed since: they take back the AI's change, not their own. Lines they took out come back, since that may be the accident to undo.
- A version is named by its time: users think in times, and "the last edit" may be another chat's.
- Versions stay 7 days and thin by the hour after the first: damage is often noticed days later, small steps matter only while fresh, and a count limit would drop a busy note's original early.
- Math is plain text and Notes on a device works out its answers, as when a user types it: answers Peaam calculated and stored itself broke in big notes.
## Tools
- Consent shows the receiving site: a connector can claim any name.
- Each AI app has one live connection: stale connections never pile up.
- An AI app is trusted only when nobody else can receive at its address: Microsoft Copilot and VS Code share theirs with other developers, so they get the warning.
- Tool descriptions hold facts, no examples: AIs act on examples nobody asked for.
- A read brings the files with the note, and only as many notes as fit with theirs: when AIs have to ask for files, they answer without looking.
- Files follow the text instead of sitting inside it: a whole rewrite would write their words into the note.
- Reading one section has its own input: weaker AIs miss it when it hides in another.
- A whole rewrite needs every part of the note shown first and lists what it took out: from one part it would delete the rest, and the AI can't see what it dropped by accident.
- SQLite's built-in search orders the results: our own ranking would hide the right notes.
- Tool names, descriptions and inputs freeze once accepted: new wording makes users approve again.
- No tool counts as destructive: every edit can be undone and a deleted note waits 30 days in Recently Deleted, and clients that must ask first hide such tools in voice mode.
## Drawing
- SVG inside the markdown: AIs write it well, with no extra tool.
- A drawing saves without the guide, and Peaam does what the guide used to ask: a refusal made the user wait for a second drawing, and a made-up key is no part of svg.
- The drawing guide holds what AIs can't know, one default look and one quality line: more text slows them with no gain.
- Each tool's text and the server's instructions stay within 2,048 characters: Claude apps cut the rest without a word.
- The AI names ink and weight, Peaam sets widths and dark colors: AIs miscalculate both.
- A shape without a fill is an outline, unlike SVG: a forgotten `fill="none"` paints black.
- A heavy drawing lands coarser, and the tool text stays silent about it: AIs that know the cost draw plainer.
- Drawn lines are slightly uneven, and fills follow them: drawings look hand made.
- Labels are native text boxes in Bradley Hand, pictured by the server in Pangolin: the user edits them in any language, and Pangolin is a free font near it, with Cyrillic.
- A drawing reads as a file or picture, as code only when asked: code costs tokens.
- The AI's shapes read back as it wrote them: rebuilt from strokes, one shape becomes dozens.
- An edit lands as a new drawing in the same spot: Mac and iPad save their old copy over an edit in place.
## Project
- Contributions come under a CLA: the hosted version and any future license stay open without asking each contributor.
