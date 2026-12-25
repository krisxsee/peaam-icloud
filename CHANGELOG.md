# Changelog
## Unreleased
### Changed
- AI knows which totals update by themselves and which it has to update.
- AI sees the time a note last changed, so it knows which is newer.
- Settings has clearer names: Account & devices, and Connect AI, now above Shared folders.
## 0.9.5 - 2026-12-25
### Added
- Math is live: change a price and Notes recalculates the answers.
- AI sees each drawing it makes.
- Earlier versions of a note show their files.
- Settings lists your devices. Disconnect any of them, and your AI stays connected.
### Changed
- Sign out all devices in Settings deletes everything we hold, and says so first.
- When sign-in fails, the message says why.
### Fixed
- Sign-in codes show up on your Apple devices.
- Files open again, and AI finds notes you just moved.
- Bug fixes and improvements.
## 0.9.4 - 2026-12-24
### Changed
- AI rereads a note before answering, so it sees your latest changes.
- Notes with many links and photos save faster.
- Drawings come in pencil with one neon accent, until you ask for another look.
### Fixed
- AI reads Word, Excel, PowerPoint and EPUB files, and PDFs to the last page.
- Search shows what you just changed, and forgives more typos.
- One mistake no longer stops AI's other changes to a note.
- AI says what was saved and what wasn't.
- Undo brings a note back exactly as it was.
- Formatting, tables and links stay as you made them.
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
- AI can report a problem for you, only after you say yes.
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
- **Undo:** any earlier version of a note comes back for 7 days.
- **Organize:** notes and folders created, renamed, moved, merged, split and deleted to Recently Deleted.
- **Privacy:** stored data locked with your own key. Sign out or 30 idle days deletes it all.
- **Claude plugin:** reflect, link, merge, split, tidy and conflicts skills.
- **Self-host:** one Docker container and one SQLite file.
