# Architecture
One Bun process, one SQLite file. Apple is the source of truth.
## Stack
Bun, Hono, `bun:sqlite`, MCP SDK, remark, sharp, heic-convert, MuPDF.
## Parts
| Part | Does |
| --- | --- |
| Web | Sign-in, consent, folder picker, settings. |
| MCP | OAuth server, tools. |
| Core | Sharing, index, read, write. |
| Files | Opens PDFs, pictures and documents. |
| Apple | Sign-in relay, session, CloudKit, codec. |
| Store | Everything below. |
## Data
Everything a user wrote or signs in with is sealed with the account's key or hashed. Note text and what is kept for notes are compressed first. Ids, dates, the kind of each signed-in device, the sync token, the call log and the count of requests to Apple are plain.

| Data | Lives |
| --- | --- |
| Apple ID, session, trust token | Account |
| Shared folders | Until changed |
| Index: all folders, the text and tags of shared notes, search table | Text, tags and table drop on untick |
| The account's tag names, as keyed hashes and never as text, so no tag is made twice | Account |
| Drawing strokes and the shapes the AI drew, folder order, replica maps, last call | Account |
| Versions of each note, kept as Undo in [requirements.md](../requirements.md) says | 7 days, and with all else kept for single notes at most 50 MB for each account, the oldest dropped first |
| Last 10 copies of each note handed out and its last 10 reads, web file addresses | 1 day |
| The order of a search or a folder read page by page, as note ids | 1 day |
| Each account's last 20 calls with note ids, for a report | 90 days |
| Create retry keys | 10 minutes |
| OAuth tokens, browser sign-in | Until they expire |
| Failed sign-in counts | 1 day |
| Each tool call's time, tool, duration and outcome, with the reason when it failed, cut before any quoted text | 90 days |
| Requests to Apple for each account, counted by minute, kind and Apple's answer: resends, background work and file transfers too, the sign-in itself left out | 90 days |

Unticking a folder also drops its notes' versions, handed-out copies, reads, drawing shapes, stroke files and PDF words. A note Peaam deleted keeps them while the folder it came from is shared.

An account and all of this lives until the user signs out all devices or 30 idle days.
## Keys
- Each account has a random key. Disk holds it only locked.
- What opens it: a key the browser makes from the Apple password, a browser sign-in or an app's token. The password key is never stored and can't sign in to Apple. Each is mixed with `DATA_KEY`.
- Memory holds an open key until the account idles an hour. After a restart, work waits for the account's next request.
## Read
The note decodes into markdown, and each line maps to its place in the note.
- A math answer a device wrote is an object of its own: it reads as its text, and Peaam writes none.
- A note that unpacks to over 10 MB is not opened, nor a drawing over 50 MB.
- A link card's picture opens one at a time. One over 5 MB or 50 megapixels, or one that takes over 15 seconds to arrive or to reach Apple, is left out, and the card stands without it.
- A note read before comes from memory once the change feed says nothing in it changed, files included. Edits start the same way.
- A first read asks for the note and its files in one request, by the ids the index keeps, and in one more for each 200 records past the first 200.
- With `FILES_URL` set, files open on servers running `src/files.ts`, sent only Apple's short-lived link. A drawing being read or changed goes there with its bytes, a picture from the web to be measured, and a new PDF to have its words read. Fly starts and stops them with demand, per `fly.files.toml`. Without it they open here. Either way in a worker, ended with the file after 20 seconds.
## Write
One path for every change. Create edits an empty note. Moves and deletes fetch the notes and sync the folders first.
1. Base: for whole markdown, the text of the read its reference names, which each edit under that number moves by that edit alone. For edits, the note now, else the newest copy that holds the old text. When the user added words at the edge of a line since the chat's read, and an edit replaces or moves the word they stand beside, the base is that read, or without a number the newest copy.
2. Target: the AI's markdown, or the base with edits applied.
3. Merge base, target and the note now. A table counts as one block, a changed one taking the place of the read's table there in order: when both changed it, the user's stays and the reply shows the AI's whole table. A line is the same by its place, never by similar words: one that a side moved and either side reworded is two lines, and both stand. The same new line from both sides stands once at one place, and twice at two. A line that stands once in the note is known by its text when the AI moves it. When the AI replaces several lines and the user edited one, none of that replacement lands.
4. Parse the merged note whole. Unchanged blocks keep what Apple stored. A changed line keeps what stayed of the old line most like it, compared in steps of 20 ms, so a long rewrite doesn't hold up other accounts.
5. Verify the round trip, keep the version before and what the request is about to do, commit one atomic batch, update the index. A new note goes in first and its files right after, each linked to it. They are kept until they land, and tried 4 times. When they still don't, the note is taken back. Files added to an older note land with its change and get their link after. The same request sent again within 10 minutes finds its change already in, known by how far Peaam's own replica clock reaches in the note, or in the table when only cells change. It runs again when the user took the change back.
6. The answer goes out once the note is planned. Then card pictures load, files go to Apple, and the note is committed when all are in. A commit that runs again uses the same downloads and uploads. Files ready at once ask Apple for their upload addresses in one request; when Apple refuses several, each asks alone. Until the change is in, the call that made it stays on disk, sealed.
7. Read the note back from Apple's answer to the save. A difference from what was meant goes to the AI to fix, and to the host as a fault.
## Search
- Memory holds each account's list of notes, up to 250 MB for all together, and lets it go after an idle hour. Past that, the ones idle longest leave first, and their next call reloads them from the database. A call waits up to 20 seconds while its account doesn't fit beside those at work.
- Search tables take up to 150 MB more. Past that, the ones idle longest are saved and closed, and a search waits its turn.
- Four accounts fetch text at once, a batch each in turn.
- The index follows Apple's change feed: folders for all, text for shared ones. On the first walk, shared folders are asked for by id, ahead of the feed.
- Each search and read waits for the sync until 1 s after it began. The sync goes on by itself. When it is late, each call asks Apple where the shared folders are, so one moved out of sharing closes. A read then asks for the note itself, and a write for its notes and folder. Without an answer on folders, no note opens or changes. Only a folder Peaam doesn't know yet, or one to delete, waits for the whole sync.
- A search table is built, and its words gone through, in steps of 20 ms, so other accounts keep their speed.
- Text is fetched newest first, 200 notes at a time, up to 50 MB for each account. Older notes keep their title and first line, and get their text back when they change and there is room.
- File names and text in files have their own column, so a reply names the file that matched. A file changed on a device is read again.
- A PDF added through Peaam is searchable at once: Apple holds no words for it until a device reads it, so Peaam reads up to 500,000 characters and keeps them sealed, never in Apple's record.
- SQLite full-text search ranks by BM25. Its table holds the words, open in memory while used and saved sealed. The notes' text stays in the database, and is opened for the page of results shown. A word found nowhere falls back to the closest words in the notes: one letter off from 4 letters, two from 8. The table keeps each word as written for this, besides its English root.
- Chinese, Japanese, Thai, Lao, Khmer and Burmese are written without spaces: the table holds each letter as a word, so a word is found anywhere inside a line.
- Related notes share the target's 20 most telling words: frequent in it, in at most a quarter of the others. Two shared words or one shared tag make a match, and tags count double.
## Drawing
- `core/svg.ts` reads an svg into shapes, labels and strokes, and `core/drawing.ts` places them, writes the changes and reads a drawing back, in a worker ended after 10 seconds, one at a time for each account and two in all. A drawing file with anything but plain tables is refused.
- Every point is counted as it is read, each `<use>` copy too, so an svg over 1,000,000 is refused before it fills the memory.
- `core/preview.ts` renders the pictures, `apple/codec/paperBundle.ts` writes Apple's format.
- An edit changes only the records of changed elements and keeps the others byte for byte.
- Models get up to 2576 px and 3.75 megapixels. Tall pictures come in overlapping slices, shrunk past 46,720 px.
## Always true
- The account comes only from the login.
- A call writing many notes saves 6 at a time.
- Quick Notes and Recently Deleted are never renamed, moved, deleted or emptied.
- Forms and sign-in steps accept this site's pages only.
- Server log lines name an account by its support code of 8 characters, and a refused sign-in by a keyed hash of its Apple ID, just as long.
- A local server started with `CALL_LOG` keeps every call's full input and answer in that file; production never does.
## When things fail
- A fault in the service reaches the host as it happens: where, the error without quoted text or addresses, and the support code, or for a refused sign-in the hash its log line carries.
- Dead Apple session: renew from the trust token. Only Apple's clear refusal sends the user to settings, and reaches the host as a fault; an outage keeps the session.
- Apple answers no call of any account for 10 minutes: the host hears of it as a fault.
- Apple busy: resend up to three times, after the wait it names. Past 10 seconds the AI is told to try later.
- Apple doesn't confirm a write: read the record again, then send the change again after half a second, 5 seconds, 30 seconds and 2 minutes. After that the next reply says Apple is busy and to send it again.
- Peaam stops: open calls get 5 seconds and changes on their way 15. One cut off is sent again on the account's next call within 9 minutes. Past that the reply asks the AI to check, since a resend could make it twice.
- Writes to one account go to Apple one request at a time, waiting ones together, up to 100 records. When Apple refuses a joined request, each goes alone.
- The note changed meanwhile: refetch once, then refuse.
- A device brings back a folder Peaam deleted in the last day: empty, it is deleted again; with notes or folders in it, it stays.
- A file doesn't load or its server fails: the read names it, and the note still arrives. A failed server, or a file that fails or takes too long to open, also reaches the host as a fault.
- Round-trip check fails: the write stops and nothing changes.
## Codec
Vendored from icloud-md `a5160cc` (MIT), plus highlights, dashed lists, native links and hashtags. The byte round-trip checks stay.
