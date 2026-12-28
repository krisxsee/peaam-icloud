# Changelog
## Unreleased
### Added
- AI finds and reads a note in one step: the best matches come whole.
- AI writes math as text, and Notes works out the answers on your device.
- AI says what would be lost before it deletes a note you described loosely.
### Changed
- Search, read and edits answer in about a second, also in long notes and with thousands of notes.
- AI gets its answer before Apple finishes saving, and hears on its next call if Apple didn't take it.
- Undo of AI's last edit keeps what you typed since.
- Notes AI writes look like ones made on your iPhone: titles, previews, tables, dividers and Notes' five highlight colors.
- Settings lists Account & devices, Shared folders, then Connect AI.
### Fixed
- Nothing you or AI type is lost or doubled when you both change a note at once, also when another chat rewrites it whole or a Mac opens it right after.
- AI mentions what you changed in Notes once, not again on every read.
- Search puts the best match first, also when it is too long to show whole.
- Search finds a mistyped English word even when its ending looks like the start of another word.
- A note whose first line is empty keeps its title.
- Two notes with one title made moments apart stay two notes.
- When undo takes out lines you typed in Notes, AI hears which ones.
- AI reads several folders in one step, and puts back photos from notes it deleted.
- Photos, PDFs, drawings and files from the web open and attach again.
- Search by type finds WebM, M4V and AVI videos and AAC sounds.
- A web address asked for as a preview card stays a card, whatever the site sends, and a site that answers data becomes a card, not a file.
- A folder AI deleted stays deleted when a device that still had it saves it back empty.
- A new note keeps its title when another note links to one with the same words.
- Links and photo ids AI writes stay right while another chat moves those notes.
- Search finds emoji, Korean, Chinese and Japanese, and "yesterday" follows your time zone.
- When Apple is busy, unreachable or your iCloud is full, AI says so plainly.
- Sign-in limits count per Apple ID, so people on one Wi-Fi never lock each other out.
- When you and AI both change one table, your table stays and AI sees its own version to redo.
- Other people keep getting answers while AI rewrites a long note.
- Notes on a Mac stays open when AI changes many notes at once, among them the one on screen.
- AI names the videos and sounds in a note and says they open only in Apple Notes.
- A note whose last line is an empty quote saves instead of being refused.
- An edit keeps a damaged line of a note as you had it.
### Security
- Unticking a folder deletes everything Peaam kept from its notes, earlier versions included.
- An unknown app gets access only after you tick that you started it yourself.
- A note you lock closes its earlier versions to AI too.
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
