# MCP
What an AI can send and what comes back. Streamable HTTP at `{BASE_URL}/mcp`, stateless, requests up to 4 MB.
## Authorization
- OAuth with discovery, PKCE, dynamic registration and client ID metadata documents.
- Redirects use https, or http on this computer, on any port.
- Known AI apps are Claude, ChatGPT, Gemini, Perplexity, Mistral, Grok and Grok Build. Each counts only at its exact address. Any other site outside this computer needs a tick from the user first.
- Access is always to the shared folders, whatever extra scopes a client asks for.
- Access tokens last 1 hour. Refresh tokens last 30 days and rotate. Both are stored hashed.
- A used refresh token works one more minute, for a lost reply. Replayed later, it revokes its chain.
- Disconnect revokes one app, signing out all devices revokes all. Disconnecting a device leaves apps connected. An app removed on its own side can revoke its access too.
- After either, the next call asks every app to sign in again: a 401, or the challenge in the tool's reply for OpenAI's shared client, which ignores the 401.
## Rules for every tool
- Inputs take the forms AIs send: one item or a list, a title or path as reference, a number or a flag written as text, such as `"true"`.
- References: `note:<id>`, `folder:<id>`, a note title, a folder path or its end. A reply that shows or writes a whole note gives `note:<id>@<number>`, and the number names that read. A call that names it gets the same number back.
- When a title fits several notes, the reply lists them to choose from. When a name fits nothing, the reply says create makes that folder. When `search` gets a folder that fits none, the reply lists the shared folders.
- Notes show when they last changed to the minute, in the user's time zone with its offset, or in UTC when it isn't known.
- The user's time zone is the last one their browser gave on a Peaam page or ChatGPT gave with a call. An offset sent with a day counts before it. A search by day says which zone it counts in and what time it is there.
- Many items answer one by one. Edits to one note land as one write.
- A write answers once it is checked, and says it is on its way. Card pictures, copied files and uploads reach Apple after the answer, before the note. A move with a rename, or a new folder, answers when done.
- A named card with a size waits up to 1.5 seconds for its site. The reply names a site that hasn't answered. When the page then turns out dead, the card lands as a plain link, and the next reply says so.
- A write not ready after 5 seconds, such as one with a big file, answers that it goes on by itself, a new note with its id. The reply to the next call says how it went.
- The next call waits for earlier changes, so it sees them: up to 40 seconds for a note it names by id and for a folder change when it names a folder or a title, 2 for any other. Past that, the reply names the change still on its way.
- A change that failed after its answer is told once, in the reply to the next call. One that went in differently is told once, in the reply to the next call that names or shows that note.
- A refusal names the fix. Every other reply ends by telling the AI to answer from the notes given in full, and to call again when the user writes next.
- While an account loads for the first time, a search, or a folder or title not known yet, waits up to 10 seconds for it. Past that, search shows what has come, and shared folders take notes at once. A folder Apple hasn't sent yet is never made anew: the reply says how far the loading is and names the folders open now.
- Every tool sets a title, `readOnlyHint` and `destructiveHint`. `openWorldHint` is true for create and edit, which fetch web pages and files, and for report_problem. search and read only read. edit and delete are destructive.
- Server instructions name what the tools do, the shared folders and the settings link, ask to check the notes for updates before answering, to read a note again before answering about it, and to delete only what the user asks.
## Limits
Per account:
- 120 calls at once, refilling at 60 a minute, at most 1,000 an hour.
- When too many large accounts work at once, a call waits up to 20 seconds, then asks to be sent again in a minute.
- The same call failing the same way 5 times in a row pauses calls 5 minutes.

Per address, the connect page takes 30 requests a minute. A refusal says how long to wait.
## Tools
### search
`{query?, folder?, after?, before?, type?, related?, cursor?}`
- `query` takes up to 1,000 characters.
- 25 notes per page, best first, each with an excerpt and up to 3 files that match, by kind, name and the words found in them. Without words, 100 per page, newest first, with title, folder and time and none of their text.
- The first page brings the whole text of the best matches, about 10,000 characters and at most 12 notes together, as `read` with `attachments: false`. A best match whose title holds every word comes at any length, up to one part. One that can't be opened stays in the list with its excerpt. A better match that doesn't come whole is named above those that do.
- A match comes whole when it holds at least half as much of the query as the fullest match, rare words counting more, a telling word no better match holds, or a title made of the query's words. The others come as excerpts.
- When `query` holds the whole title of one of the 12 best matches, only the notes it names so come with their text. The others on that page show title, folder and time. A one-word title counts when it is the whole query.
- `query` finds a note with any of its words, so one search covers several topics.
- `type`: image, drawing, scan, pdf, audio, video, link, file.
- `related` lists notes that share words and tags with one note.
- With nothing passed: folders, tags and newest notes.
### read
`{reference | references, section?, attachments?, svg?, history?, cursor?}`
- A note as markdown, files in place with name and id.
- `section` with a heading, or several, returns those parts alone, in the note's order under their parent headings. One that fits no heading is named.
- The note's files follow its text, each with its number, name and id: drawings and pictures as pictures. PDFs, Word, Excel, PowerPoint, EPUB and text files come as text, a page of few words, such as a scan, as a picture, and a page with more drawn shapes than words, such as a map, as both. Video, audio and other kinds show their name and that they open only in Apple Notes. A part or section brings its own files.
- One read brings every file. The more there are, the smaller the photos; drawings keep full quality. Text, pictures and documents share about 40,000 characters, a picture counting as 6,000. Documents take what is left, each at least its first page, and name the page to read on from.
- A read waits up to 45 seconds for files. A file that comes later is named, and the note still arrives.
- After the notes come the 3 other shared notes edited last, each with its title, folder and time.
- `attachments` with ids returns those files alone. With one id, `cursor` is the page to go on from. `false` leaves files out.
- `svg` returns drawings as code, with the drawing guide after them.
- `history: true` lists the note's versions, with time and change. `history` with a time reads that version as any note, with the files the note no longer has. Files still in the note are named, and load by id.
- When a device changed a note since the AI's last write, the read lists those lines until a read has shown the note whole with them, so the AI keeps them and parts texts that ran together. A line whose numbers only changed format, as a device writes its math answers, is not listed.
- A long note comes in parts of about 40,000 characters, each with the cursor for the next.
- Several notes share one part with their files. Notes that don't fit whole with their files are named to read next.
- A folder lists its notes, 100 per page, newest made first, so none is skipped while notes change. Its own path heads the list, and only notes in its subfolders name theirs. Each note is one line: title, time, tags and how many files of each kind, with none of its text.
- `guide:drawing` returns the drawing guide and its key, with no sign-in. The tool text of create and edit sends the AI there to learn how to draw, and says nothing of svg or the key.
### create
`{markdown? | notes?, folder?}`
- The first line is the title.
- `title` and `body` are taken for `markdown`, the title as its first line.
- Default folder: Notes when shared, else the first shared.
- A missing folder is made inside a shared one. `folder` alone makes only the folder.
- `notes` creates several, linkable by `[[Title]]`, even when an older note has the same title. When two of them share a title, the link goes to the first, and the reply names both.
- A line copied word for word from the AI's last read of another note, which the user has taken out of that note on a device since, stays out, and the reply names it. A heading, a link that followed its note's rename and a line this service's own write took out never count.
### edit
`{reference | references, markdown? | edits? | restore?}`
- `markdown` is the whole note, and what changed since the read its reference names stays. It is refused when it names no read of the last day, and until every part of the note was shown.
- `old`, `new` and `all` passed on their own count as one edit.
- `edits` are `{old, new}` pairs, applied in order to the note as it is now. `all` changes every match, `new` alone appends. A file whose download failed is found by the way the AI wrote it, too. One that fits nowhere is named in the reply, and the rest land. When the rest hold half of a move, none land.
- A file or card put in place of a link's address takes the place of the whole link when the link is alone on its line.
- For 7 days, a new address in place of one whose download failed attaches the file, also when the AI writes it as a link or rewrites the whole note.
- Every reply gives the edit's time and the time that undoes it.
- `restore` with a time returns the whole note to how it was then, files included. The reply lists the lines taken out and the lines back, up to 20 of each, cut to 100 characters. Lines the user typed since the service's last write are listed apart.
- When `restore` takes back only the service's last write, lines the user typed or changed since stay, and the reply lists them.
- After `restore`, the reply tells the AI to offer to delete the notes and folders the undo leaves behind, and to delete only after the user says yes.
- Going back makes a version too, so the one left can come back.
- The reply counts the lines changed and lists files attached with their ids, lines others changed and lines that differ from those sent. A file keeps the id the reply gave it when Apple refuses the first save and the edit goes again.
- After `markdown` it also lists the lines taken out, as `restore` does.
- A reply that names a link kept as plain text doesn't say the note reads as sent.
### move
`{reference | references, folder?, name?}`
- Moves notes and folders, and brings back a note it deleted, until the user moves that note. A note the user deleted stays in Recently Deleted, and the reply says the user restores it in Notes.
- The reply names the folder each note left and the one it is in now.
- `name` renames a folder or note.
### delete
`{reference | references}`
- To Recently Deleted for 30 days, a folder with its notes. A folder holding an unshared one stays.
- When a shared note with a similar name stays, the reply names it and the lines only the deleted one held, and tells the AI to say so and offer to bring it back.
- A note already in Recently Deleted stays there, and the reply says so. A folder already deleted reads as not found.
- The tool tells the AI: when the user described a note without naming it, read it first, and if it holds something their other notes lack, say what would be lost and ask.
### report_problem
Only when the host files reports.
- Sends Peaam's team a bug, feedback or idea in the user's words, with the support code, the time and the account's last 20 calls: tool, time, result kind and note ids. Titles, note text, paths and emails stay out.
- The AI offers it when calls keep failing or the user is unhappy, says in one line what goes in, and sends only after the user says yes.
- At most 50 reports per account a day.
## Markdown
A note is one markdown document, and each line break is a paragraph. Beyond standard markdown:

| Write | Get |
| --- | --- |
| `#word` | Tag |
| `[[Title\|note:id]]` | Link to a note. `[[Title]]` works for notes made in the same call, and while the title is unique. |
| `+ item` | Dashed list |
| `---` on its own line | Divider |
| `==text==` | Orange highlight |
| `<mark color="purple\|pink\|orange\|mint\|blue">` | Highlight in one of Notes' five colors; any other name is orange |
| `![name](address)` | The file at its own address, any type, up to 25 MB, with 30 seconds to arrive and 30 to reach Apple, and 6 more for each MB. An address without a file name that answers data, like JSON, XML or plain text, is a small card. |
| `![name](url "photo")` | The photo the page shows in link previews, a size after it. A page without one becomes a card. |
| `![name](url "small\|large")` | Preview card |
| `![name](attachment:id "small\|medium\|large")` | Resize, copy or bring back a file, also one of a note the service deleted. Another name copies it under that name. `medium` is for PDFs and scans. |
| `<svg>` on its own lines | Drawing |

- Two spaces before a line, plain or in a list, stand it one level in.
- Headings deeper than ### land as ###.
- A `[[Title]]` with no matching note stays text.
- A code fence's language is dropped, as Notes code has none.
- Math is saved as the text written. A device's math answers stay where they are.
- Inline code lands as plain words, as Notes has no such style, and the reply says so. A `#` or `[[` in it stays text.
- Where markdown would misread a style, it reads as `<b>`, `<i>` or `<s>`.
## Drawing
The guide in `src/mcp.ts` teaches the AI to draw. This is the contract:
- A new svg is saved only with the guide's key, `guide="…"` on the svg. Without it nothing in the call is saved, and the reply brings the guide. An svg that carries its drawing's id, an edit whose `old` holds the svg and svg code in a code block need no key.
- An svg becomes a native drawing: one unit a point, 768 wide, as tall as written, growing down to fit. A wider svg shrinks to fit. A drawing with shapes past the page's edge moves and shrinks to fit, and the user's strokes stay.
- A label stays inside the page and wraps when wider than it.
- `ink`, `weight`, `stroke-width` and `sway` work on the svg or any element. A fill is colored in with the shape's ink.
- `mode="dark"` means colors as seen on dark.
- Shapes, gradients as their first color, patterns, clip paths, masks, markers and `<use>` copies draw. Filters, style blocks, images and text in a mask draw nothing, and the reply names them. A shape with no fill and no line color draws a black outline.
- A line that crosses a label opens around its words. See-through ink and a line drawn for the label itself, as a strike or a ring, stay whole.
- Over 100,000 points, a drawing lands coarser.
- Create and edit reply with a picture of each new drawing.
- It reads as a file, with its picture, as code with `svg`. The AI's own shapes read as written until a device changes them, a person's strokes as paths.
- An edit lands in the same spot under a new id, and unchanged elements keep their strokes. A person's stroke stays whole under a shape drawn over it.
- Photos and shapes placed on a device read as `<image id alt="photo|shape">` with their place. An edit keeps each one whole or, when left out, removes it. Moving one is refused.
- A drawing with strokes the service can't place, or a PDF or scan marked up on a device, reads as a file and stays untouched.
