# MCP
What an AI can send and what comes back. Streamable HTTP at `{BASE_URL}/mcp`, stateless, requests up to 4 MB.
## Authorization
- OAuth with discovery, PKCE, dynamic registration and client ID metadata documents.
- Redirects use https, or http on this computer, on any port.
- Known AI apps are Claude, ChatGPT, Gemini, Perplexity, Mistral, Grok and Grok Build. Consent warns about any other site outside this computer.
- Access is always to the shared folders, whatever extra scopes a client asks for.
- Access tokens last 1 hour. Refresh tokens last 30 days and rotate. Both are stored hashed.
- A used refresh token works one more minute, for a lost reply. Replayed later, it revokes its chain.
- Disconnect revokes one app, sign out all. An app removed on its own side can revoke its access too.
- After disconnect or sign out, the next call asks every app to sign in again: a 401, or the challenge in the tool's reply for OpenAI's shared client, which ignores the 401.
## Rules for every tool
- Each tool states what it does and its defaults, once.
- Inputs take the forms AIs send: one item or a list, a title or path as reference.
- References: `note:<id>`, `folder:<id>`, a note title, a folder path or its end.
- When a title fits several notes, the reply lists them to choose from. When a name fits nothing, the reply says create makes that folder.
- Many items answer one by one. Edits to one note land as one write.
- A refusal names the fix.
- Every tool sets a title, `readOnlyHint` and `destructiveHint`. `openWorldHint` is true for create and edit, which fetch web pages and files, and for report_problem. search and read only read. edit and delete are destructive.
- Server instructions name what the tools do, the shared folders and the settings link, ask to read a note again before answering about it, and to delete only what the user asks.
## Limits
Per account:
- 120 calls at once, refilling at 60 a minute, at most 1,000 an hour.
- The same call failing the same way 5 times in a row pauses calls 5 minutes.
- Writes change at most 80 notes at once, refilling at 10 a minute, at most 500 a day. Moving or renaming a folder counts as one, deleting it as every note inside.

Per address, the connect page takes 30 requests a minute. A refusal says how long to wait.
## Tools
### search
`{query?, folder?, after?, before?, type?, related?, cursor?}`
- 25 notes per page, best first, each with an excerpt and up to 3 files that match, by kind, name and the words found in them.
- `type`: image, drawing, scan, pdf, audio, video, link, file.
- `related` lists notes that share words and tags with one note.
- With nothing passed: folders, tags and newest notes.
### read
`{reference | references, section?, attachments?, svg?, history?, cursor?}`
- A note as markdown, files in place with name and id.
- `section` with a heading returns that part alone, under its parent headings.
- The note's files follow its text, each with its number, name and id: drawings, pictures, scanned pages and pages of few words as pictures, PDFs, Word, Excel, PowerPoint, EPUB and text files as text. A part or section brings its own files.
- One read brings every file. The more there are, the smaller the photos; drawings keep full quality. Documents share about 40,000 characters, each from its first page, and name the page to read on from.
- A read waits up to 45 seconds for files. A file that comes later is named, and the note still arrives.
- `attachments` with ids returns those files alone. With one id, `cursor` is the page to go on from. `false` leaves files out.
- `svg` returns drawings as code.
- `history: true` lists the note's versions, with time and change. `history` with a time returns that version whole.
- When a device changed a note since the AI's last write, the read lists those lines, so the AI keeps them and parts texts that ran together.
- A long note comes in parts of about 40,000 characters, each with the cursor for the next.
- Several notes share one part with their files. Notes that don't fit whole with their files are named to read next.
- A folder lists its notes, 100 per page, newest made first, so none is skipped while notes change. A note of files alone opens with the words Apple read in them.
- `guide:drawing` returns the drawing guide, with no sign-in.
### create
`{markdown? | notes?, folder?}`
- The first line is the title.
- Default folder: Notes when shared, else the first shared.
- A missing folder is made inside a shared one. `folder` alone makes only the folder.
- `notes` creates several, linkable by `[[Title]]`, even when an older note has the same title. When two of them share a title, the link goes to the first, and the reply names both.
- A resent create makes one note.
### edit
`{reference | references, markdown? | edits? | restore?}`
- `markdown` is the whole note. It is refused until every part of the note was shown.
- `edits` are `{old, new}` pairs, applied in order to the note as it is now. `all` changes every match, `new` alone appends.
- Every reply gives the edit's time and the time that undoes it.
- `restore` with a time returns the whole note to how it was then, files included. The reply lists the lines taken out and the lines back, up to 20 of each, cut to 100 characters.
- Going back makes a version too, so the one left can come back.
- A resent edit that already landed answers so and changes nothing.
- The reply counts the lines changed and lists files attached with their ids, lines others changed and lines that differ from those sent.
- After `markdown` it also lists the lines taken out, as `restore` does.
### move
`{reference | references, folder?, name?}`
- Moves notes and folders, and brings back a deleted note.
- `name` renames a folder or note.
### delete
`{reference | references}`
- To Recently Deleted for 30 days, a folder with its notes. A folder holding an unshared one stays.
### report_problem
Only when the host files reports.
- Sends Peaam's team a bug, feedback or idea in the user's words, with the support code, the time and the account's last 20 calls: tool, time, result kind and note ids. Titles, note text, paths and emails stay out.
- The AI offers it when calls keep failing or the user is unhappy, says in one line what goes in, and sends only after the user says yes.
- At most 50 reports per account a day.
- Service faults end by pointing the AI to it.
## Markdown
A note is one markdown document, and each line break is a paragraph. Beyond standard markdown:

| Write | Get |
| --- | --- |
| `#word` | Tag |
| `[[Title\|note:id]]` | Link to a note. `[[Title]]` works for notes made in the same call, and while the title is unique. |
| `+ item` | Dashed list |
| `==text==` | Orange highlight |
| `<mark color="purple\|pink\|mint\|blue">` | Other highlights |
| `![name](address)` | The file at its own address, any type, up to 25 MB |
| `![name](url "photo")` | The photo the page shows in link previews, a size after it. A page without one becomes a card. |
| `![name](url "small\|large")` | Preview card |
| `![name](attachment:id "small\|medium\|large")` | Resize, copy or bring back a file. `medium` is for PDFs and scans. |
| `name = value`, one per line | Math with its result |
| `<svg>` on its own lines | Drawing |

- Headings deeper than ### land as ###.
- A `[[Title]]` with no matching note stays text.
- Table column alignment is left out, and the reply says so.
- Where markdown would misread a style, it reads as `<b>`, `<i>`, `<s>` or `<code>`.
## Drawing
The guide in `src/mcp.ts` teaches the AI to draw. This is the contract:
- An svg becomes a native drawing: one unit a point, 768 wide, growing down to fit. A wider svg shrinks to fit.
- `ink`, `weight`, `stroke-width` and `sway` work on the svg or any element.
- `mode="dark"` means colors as seen on dark.
- Text becomes editable text boxes.
- Shapes, gradients as their first color, patterns, clip paths, masks, markers and `<use>` copies draw. Filters, style blocks and images draw nothing, and the reply names them.
- Over 100,000 points, a drawing lands coarser.
- It reads as a file, with its picture, as code with `svg`. The AI's own shapes read as written until a device changes them, a person's strokes as paths.
- An edit lands in the same spot under a new id, and unchanged elements keep their strokes. A person's stroke stays whole under a shape drawn over it.
- A drawing with strokes the service can't place reads as a file and stays untouched.
- Create and edit reply with a picture of each new drawing, under its id.
