# Changelog
## Unreleased
### Added
- One-click buttons add Peaam to Grok Build, VS Code and LM Studio.
### Changed
- AI reads a note again before answering about it, so it sees what you changed in Apple Notes.
- After saving, AI checks the note against what it meant to write, and corrects any difference.
- AI sees every line you changed on your devices since its last edit, and fixes mixed-up text in the same note.
- Before sending a report, AI says exactly what goes in it.
- AI changes as many notes as Apple allows.
- Drawings come in pencil, mostly monochrome with one neon accent, until you ask for another look.
- While Peaam first loads your notes, it says this might take a few minutes.
### Fixed
- Search shows what you just changed or deleted in Apple Notes, and AI says so when Apple hasn't sent it yet.
- Quick Notes you didn't share stay closed to AI while Peaam first loads your notes.
- AI sees and writes indents on plain lines, not only in lists.
- AI nests folders up to five levels, as Notes shows them, so none land side by side.
- AI reads a note's drawings, pictures, scans and PDFs together with its text, and long PDFs to the last page.
- A long note with a long PDF no longer overfills one reply: AI gets the PDF's first page and reads on from there.
- AI reads Word, Excel, PowerPoint and EPUB files.
- AI tells drawings in one note apart.
- A slow file no longer keeps AI from reading the note.
- AI can no longer rewrite a long note it has read only in part.
- AI misses no note in a big folder that changes while it reads.
- ChatGPT connection.
- Settings shows each connected app by its own name, so ChatGPT and Codex read apart.
- An app that reports its own removal leaves Settings.
- After Disconnect or sign out, AI apps are asked to sign in again.
- The notes list shows the line under the title for notes AI writes, links and tags included.
- Undo brings back each paragraph exactly as saved, even when a device deletes text in it at the same moment.
- An outage at Apple no longer signs you out.
- When Apple doesn't confirm a change, AI says so, and sending it again never makes it twice.
- When only part of a change lands, AI says which part.
- Undo brings back removed preview cards, and every edit keeps a version to return to.
- AI names what you changed on your devices before its edit, also when it edits without reading again.
- Code blocks with long fences, inside lists or on one line keep their shape.
- Emoji made of several, such as families, stay whole.
- Search finds words with one or two letters wrong, words split in two, and other word endings.
- Reading a long note part by part shows every character, also in one very long paragraph.
- AI reads the section you name, and hears when no heading fits.
- Notes made together link to each other at once, and keep those links when the request is sent twice.
- A note with a very long paragraph opens and saves in seconds.
- One wrong line no longer stops the other changes AI makes to a note, and AI says which one is left.
- AI no longer takes a preview card's new title for your edit.
- Drawings keep the height AI gave them, and lines with an ink and no color show in black.
- Filled shapes are colored in with their own ink, with clean edges and tips.
- Notes with many links and pictures save faster.
- An edit that finds no matching text says so.
- A note the AI deleted comes back even if Peaam restarted meanwhile.
- A change by title finds a note just renamed on a device.
- Drawings take arrowheads, repeated shapes, percent sizes and offsets, and the reply names what ink can't draw.
- Your own strokes stay whole when AI draws a shape over them.
- AI sees a drawn shape you moved, recolored or relabeled as it is now.
- Code blocks keep their language, and three dashes stay a divider.
- A note deleted and asked for again is made again.
- AI opens one file by the id shown in the note.
- A line two of you moved at once shows once, and a link you renamed keeps its new name.
- Numbered lists keep their first number when their first line goes.
- A file from the web lands also from a slow site, and an address that turns AI away is named in the reply.
- One broken page no longer hides the rest of a PDF, and AI says when a file is locked with a password.
- A file AI copies back from Recently Deleted shows again.
- Table cells keep their text color and alignment when AI edits them, and moved rows stay as they were.
- A rewrite sent twice keeps the line you added in between.
- AI's change lands when you changed the line next to it, in tables too.
- "No change" and "already in" are said only after a fresh look at the note.
- Undo brings back centering and text color, and centering stays when a line changes style.
- Search stays instant with very long notes.
- Drawings wider than the page shrink to fit, lines at the page's edge show whole, and centered labels in mixed styles stand side by side.
- A drawing copied to another note keeps its shapes, so AI can go on changing them.
- Splitting into many notes saves every one, even when Apple misses one the first time.
- AI says when a table's column alignment is left out.
- Older Cyrillic text files read as written.
- Very tall pictures read in fewer parts.
### Security
- Peaam no longer keeps your name.
- A web page, file or drawing built to stall Peaam no longer slows it down.
- A folder you unticked stays closed to AI wherever its parent moves, and links to notes in it never show their new titles.
- Signing out erases your notes' text from the disk at once.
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
