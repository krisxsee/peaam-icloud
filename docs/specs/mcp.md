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
- References: `note:<id>`, `folder:<id>`, a note title, a folder path or its end. A name that fits several, or a note and a folder, is refused, and the reply gives the reference of each. A reply that shows or writes a whole note gives `note:<id>@<number>`, and the number names that read. A call that names it gets the same number back.
- When a title fits several notes, the reply lists them to choose from. When a name fits nothing, the reply says create makes that folder. When `search` gets a folder that fits none, the reply lists the shared folders.
- Notes show when they last changed to the minute, in the user's time zone with its offset, or in UTC when it isn't known.
- The user's time zone is the last one their browser gave on a Peaam page or ChatGPT gave with a call. An offset sent with a day counts before it. A search by day says which zone it counts in and what time it is there.
- Many items answer one by one. Edits to one note land as one write.
- A write answers once it is checked, and says it is on its way. Card pictures, copied files and uploads reach Apple after the answer, before the note. A move with a rename, or a new folder, answers when done.
- A named card with a size waits up to 1.5 seconds for its site. The reply names a site that hasn't answered. When the page then turns out dead, the card lands as a plain link, and the next reply says so.
- A write not ready after 5 seconds, such as one with a big file, answers that it goes on by itself, a new note with its id. The reply to the next call says how it went.
- The next call waits for earlier changes, so it sees them: up to 40 seconds for a note it names by id and for a folder change when it names a folder or a title, 2 for any other. Past that, the reply names the change still on its way.
- A change that failed after its answer is told once, in the reply to the next call. One that went in differently is told once, in the reply to the next call that names or shows that note.
- A refusal names the fix.
- Each tool's text and the server's instructions are at most 2,048 characters.
- While an account loads for the first time, a search, or a folder or title not known yet, waits up to 10 seconds for it. Past that, search shows what has come, and shared folders take notes at once. A folder Apple hasn't sent yet is never made anew: the reply says how far the loading is and names the folders open now.
- Every tool sets a title, `readOnlyHint` and `destructiveHint`. `openWorldHint` is true for create and edit, which fetch web pages and files, and for report_problem. search and read only read. No tool is destructive.
- Server instructions name what the tools do and the settings link, say that access is limited to the shared folders without naming them, ask to read a note again before answering about it, and to delete only what the user asks.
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
- 25 notes per page, best first, each with an excerpt and up to 3 files that match, by kind, name and the words found in them. Without words, 100 per page, last edited first, with title, folder and time and none of their text. Later pages keep the order of the first one for a day, so none is skipped or listed twice while notes change.
- A search brings no note whole: `read` opens the one the AI picks.
- When `query` holds the whole title of one of the 12 best matches, the others on that page show title, folder and time, with no excerpt. A one-word title counts when it is the whole query.
- `query` finds a note with any of its words, so one search covers several topics.
- `type`: image, drawing, scan, pdf, audio, video, link, file.
- `related` lists notes that share words and tags with one note.
- With nothing passed: folders, tags and newest notes.
### read
`{reference | references, section?, attachments?, svg?, history?, cursor?}`
- A note as markdown, files in place with name and id.
- `section` with a heading, or several, returns those parts alone, in the note's order under their parent headings. One that fits no heading is named.
- The note's files follow its text, each with its number, name and id: drawings and pictures as pictures. PDFs, Word, Excel, PowerPoint, EPUB and text files come as text, a page of few words, such as a scan, as a picture, and a page with more drawn shapes than words, such as a map, or with a photo on a twentieth of it or more, as both. Video, audio and other kinds show their name and that they open only in Apple Notes. A part or section brings its own files.
- One read brings every file. The more there are, the smaller the photos; drawings keep full quality. Text, pictures and documents share about 40,000 characters, a picture counting as 6,000. Documents take what is left, each at least its first page, and name the page to read on from.
- A read waits up to 45 seconds for files. A file that comes later is named, and the note still arrives.
- `attachments` with ids returns those files alone. With one id, `cursor` is the page to go on from. `false` leaves files out.
- `svg` returns drawings as code, each with its picture, and the drawing guide after them. A drawing with a person's strokes brings the guide for going on in their hand.
- `history: true` lists the note's versions, with time and change. `history` with a time reads that version as any note, with the files the note no longer has. Files still in the note are named, and load by id.
- When a device changed a note since the AI's last write, the read lists those lines until a read has shown the note whole with them, so the AI keeps them and parts texts that ran together. A line whose numbers only changed format, as a device writes its math answers, is not listed.
- A long note comes in parts of about 40,000 characters, each with the cursor for the next.
- Several notes share one part with their files. Notes that don't fit whole with their files are named to read next.
- A folder lists its notes, 100 per page, last edited first. Later pages keep the order of the first one for a day, so none is skipped or listed twice while notes change. Its own path heads the list, and only notes in its subfolders name theirs. Each note is one line: title, time, tags and how many files of each kind, with none of its text.
- `guide:drawing` returns the drawing guide, with no sign-in. The tool text of create sends the AI there to learn how to draw, and says nothing of svg.
### create
`{markdown? | notes?, folder?}`
- The first line is the title.
- `title` and `body` are taken for `markdown`, the title as its first line.
- Default folder: Notes when shared, else the first shared.
- A missing folder is made inside a shared one. `folder` alone makes only the folder.
- `notes` creates several, linkable by `[[Title]]`, even when an older note has the same title. When two of them share a title, the link goes to the first, and the reply names both.
- A new note holds every line the AI wrote.
### edit
`{reference | references, markdown? | edits? | restore?}`
- `markdown` is the whole note, and what changed since the read its reference names stays. It is refused when it names no read of the last day, and until every part of the note was shown.
- `old`, `new` and `all` passed on their own count as one edit. `old` without `new` is refused, and an empty `new` takes the text out.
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
- Any svg on its own lines is saved as a drawing, read the guide or not. Svg code in a code block stays code.
- One svg unit is one point, 768 wide, as tall as written, growing down to fit. A wider svg shrinks to fit. New elements past the page's edge move and shrink together until they fit.
- Each path, line, polyline, polygon, rect, circle and ellipse becomes one Apple shape with its fill, line color, width, opacity and arrowheads. Later ones lie in front.
- `ink` on the svg, a group or an element draws its lines as strokes of that ink instead, over all shapes and text. `ink="none"` ends it. `stroke-width` stays within what the ink can draw.
- Each `<text>`, and each line of one that starts at its own place, becomes one text box where the svg puts it. One that would pass the page's edge moves inside, and wraps when wider than the page. `inline-size` wraps at a width.
- Text smaller than 14 points on the page is drawn at 14.
- Groups, transforms, `<use>` copies and dashes draw, and a gradient paints as its first color. A hole by `fill-rule="evenodd"` is an outline of its own. A text box takes the look of its first words. The reply names anything else left out: masks, clip paths, patterns, filters, style blocks, images, words on a path.
- `mode="dark"` means colors as seen on dark.
- A shape with no fill and no line color draws a black outline.
- An svg over 1,000,000 points is refused with the fix.
- Create and edit reply with a picture of each new drawing, and ask the AI to fix anything a person wouldn't recognize.
- It reads as a file, with its picture, as code with `svg`: every shape, text box and stroke from the drawing's own file, back to front, each with an id.
- An edit keeps the drawing's id. An unchanged element keeps its record byte for byte, a changed shape keeps its record and what else a device stored in it. An svg without the drawing's id is a new drawing.
- When the drawing changed since the AI read it, what only one side changed lands. A label or stroke both changed stays as the user has it, and one the user erased stays erased.
- `restore` takes a drawing back too, each erased stroke and photo as it was. A photo or hand-drawn stroke the user has moved since stays where it is. The reply names a drawing whose earlier file is not kept.
- An element named by its id alone, as `<path id="1a2b3c4d"/>`, stands for the whole element, in `old`, `new` and `markdown`. Attributes beside the id change it, as `transform` or `stroke`.
- A stroke drawn with pressure, as by hand, stays or is left out. Changing one is refused, and the reply says to draw a new one.
- Photos, and shapes only a device makes, read as `<image id alt="photo|shape">` with their place. An edit keeps each one whole or, when left out, removes it. Moving one is refused.
- A stroke the service can't read stays in the drawing through every edit, and the svg says how many there are. A PDF or scan marked up on a device reads as a file and stays untouched. `svg` says when a drawing's file can't be read, and that a new svg would replace it whole.
