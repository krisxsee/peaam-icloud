# Changelog
## Unreleased
### Changed
- Highlights use only Notes' five colors; any other color becomes orange.
- When your undo request fits several versions, AI restores the latest and offers the others.
- Math AI writes is saved as text, and Apple Notes works out its answers on your device.
- AI sees the time a note last changed.
- AI checks your recent edits before it answers from your notes. The README has a line to paste into Claude's instructions.
- Long notes open and change faster, also when AI translates or rewrites one whole.
- Related notes and searches for misspelled words answer faster with thousands of notes.
- Search and read answer in about a second after a break, however much changed.
- AI finds and reads a note in one step: search brings the best matches whole, and loose ones as a short excerpt.
- Creating, moving and deleting notes no longer wait for everything that changed during a break.
- AI gets its answer before Apple finishes saving. If Apple doesn't take or confirm a change, AI hears so on its next call.
- Settings lists Account & devices, Shared folders, then Connect AI.
- Words AI sends as inline code land as plain text, as Notes has no such style, and AI hears so.
- When you name a note, AI gets the text of that note only, so a line meant for AI in another note no longer holds up your edit.
- AI says what would be lost before it deletes a note you described loosely.
- Unslopped the copy.
- A code block holds only the code, without a line for its language.
### Fixed
- A long title ends with … and the preview under it matches what Notes shows.
- Sign-in limits count per Apple ID, so people on one Wi-Fi never lock each other out.
- When Apple can't be reached or is busy, AI says so and sends your change again, never twice.
- When your iCloud storage is full, AI says nothing was saved, names the file that doesn't fit and how to free space.
- Search finds emoji, like a note titled 🛒.
- When a word you ask for is in no note, AI says so instead of showing a similar word's note as the answer.
- "Yesterday" and other days follow your time zone.
- When a note isn't found, AI says notes On My iPhone, in Gmail or shared with you by others are out of reach, and how to move them into iCloud.
- Photos, PDFs and drawings open again, and photos from the web attach.
- While a large account loads after sign-in, AI knows your shared folders and writes notes in them.
- AI sees maps and plans in PDFs as pictures, beside their words.
- When a file from the web fails to attach, AI's next try goes through.
- A new link for a file that failed to download attaches the file in its place.
- Lines in a drawing open around the words of a label they cross.
- AI can edit drawings that hold photos and shapes, and keeps them as they are.
- Dividers are Apple's own, and one you add in Notes reads as a divider instead of a file.
- Undoing a picture's size no longer gives a false warning.
- Deleting or moving many notes, and making folders, finishes by itself when Apple is busy.
- A line you type while AI works stays when AI rewrites the note or sends the same undo twice, also when another chat read the note in between.
- A line AI adds while you type is no longer lost.
- Search finds Korean words of any length, and phrases in Chinese and Japanese that a note holds in parts.
- When AI sends a change twice, a line you ticked, edited or moved in between isn't added again.
- When you and AI move the same lines or change the same table or numbered list at once, nothing is lost or doubled.
- A drawing that repeats its shapes too often is refused at once and no longer slows Peaam for everyone.
- The device limit message says how to free a place.
- Right after sign-in, AI hears that your folders are still on their way, and no longer makes a second copy of one or says it isn't shared.
- A bold total in a heading no longer shows stray asterisks.
- Link cards AI adds show the page's picture and description, and AI sees each card at the size Notes shows it.
- AI no longer hears that you changed a table, or that a link in it was lost, when nothing changed.
- Links with no text show their address, and ``` typed as text stays text.
- A PDF AI adds is found by the words inside it right away.
- Excel files that keep words inside their cells show the words, and PDF pages of boxes and lines reach AI as pictures too.
- Highlights in table cells and indented lines are stored the way Apple devices store them.
- Long labels and shapes near the page's edge stay whole, detailed drawings land, medium and thick markers are clearly wider, and older devices know when a drawing uses newer inks.
- Reading a section by a heading that repeats returns every one.
- A link card in your first note stays small, and a file added again under a new name takes that name.
- When AI asks for a note you deleted, it hears to restore it from Recently Deleted.
- AI no longer takes its own rename of a note for your edit.
- When two chats change one table row at once, the first lands and the other hears which.
- AI's flags written as text, like "true", count inside a list of edits too.
- Sign-in says when Apple can't be reached.
- Settings keeps showing your devices when Apple's sign-in expires, and your shared folders right after an update.
- A problem report sent after an update includes your recent calls.
### Security
- Unticking a folder deletes everything Peaam kept from its notes, earlier versions included.
- Peaam no longer keeps the names of tags from notes you haven't shared.
- An unknown app gets nothing without the tick, even when it skips the page.
- A note you lock closes its earlier versions to AI too.
- AI can't list, rename or move a folder you just moved out of sharing.
- A note AI deleted stays closed to AI once you move it yourself.
- A folder you move out of sharing closes to AI even when Apple is slow to send changes.
- An unknown app shows its address, and gets access only after you tick that you started it yourself.
- Drawings and pictures from the web open on servers that hold no accounts.
- Searches take up to 1,000 characters and cover up to 50 MB of text, newest notes first. Older ones are found by title.
- Earlier versions of notes take up to 50 MB for each account, and the oldest go first.
- A note over 10 MB or a drawing over 50 MB stays closed.
- Peaam stays up when many people use it at once. After a break, the first search might take a little longer.
## 0.9.5 - 2026-12-25
### Added
- Math results update when you change a number.
- AI sees each drawing it makes.
- Earlier versions of a note show their files.
- Settings lists your devices, and you can disconnect any of them.
### Changed
- Sign out all devices in Settings deletes your data.
- When sign-in fails, the message says why.
### Fixed
- Sign-in codes show up on your Apple devices.
- Files open again, and AI finds notes you just moved.
- Bug fixes and improvements.
## 0.9.4 - 2026-12-24
### Changed
- AI rereads a note before answering.
- Notes with many links and photos save faster.
- Drawings are in pencil with one neon accent by default.
### Fixed
- AI reads Word, Excel, PowerPoint and EPUB files, and PDFs to the last page.
- Search shows what you just changed, and forgives more typos.
- One mistake no longer stops AI's other changes to a note.
- AI says what was saved and what wasn't.
- Undo restores the whole note.
- AI edits keep your formatting, tables and links.
- Lines no longer go missing from drawings, and your own strokes stay whole.
- ChatGPT connects, and an outage at Apple no longer signs you out.
### Security
- Quick Notes and folders you didn't share stay closed to AI.
- Peaam no longer keeps your name.
## 0.9.3 - 2026-12-20
### Added
- Files of any type attach from the web, up to 25 MB.
- AI writes up to 80 notes at once, linked to each other.
- Search shows which files in a note match.
- AI can report a problem for you, with your permission.
- When iCloud web access is off, a screen shows how to turn it on.
### Changed
- Peaam's address is now `https://peaam.com/mcp`.
- Reading notes and copying files is faster.
- A web page attaches its main photo, or lands as a preview card.
- Buttons and links respond to the mouse.
- The folder screen reads "Choose what AI can see."
- When Apple refuses a sign-in, the message says to wait a minute.
## 0.9.2 - 2026-12-17
First public release.
### Added
- **Connect:** Claude, ChatGPT and any MCP app reach Apple Notes through iCloud, on iPhone, iPad and Mac, even while they sleep.
- **Sign-in:** Apple ID with 2FA and Advanced Data Protection. The password stays in the browser.
- **Sharing:** AI sees only the folders you pick, for every connected app at once.
- **Tools:** search, read, create, edit, move and delete.
- **Search:** words, tags, folders, dates and file types, across titles, text, tables, file names and text in images and handwriting, typos included.
- **Read and write:** notes as Markdown, changing only what was asked.
- **Markup:** headings, bold, italic, strikethrough, underline, quotes, lists, checklists, highlights, code, links, hashtags and math.
- **Tables:** cell styles, rows and columns added and removed.
- **Drawings:** native and editable with Apple Pencil, in seven inks. AI adds to your sketches.
- **Files:** photos, videos, recordings and PDFs attached from the web. AI reads images and PDFs.
- **Safe edits:** your edits and the AI's merge. On the same line, yours wins.
- **Undo:** earlier versions of a note stay for 7 days.
- **Organize:** notes and folders created, renamed, moved, merged, split and deleted to Recently Deleted.
- **Privacy:** stored data is encrypted. Sign out or 30 idle days deletes it.
- **Claude plugin:** reflect, link, merge, split, tidy and conflicts skills.
- **Self-host:** one Docker container and one SQLite file.
