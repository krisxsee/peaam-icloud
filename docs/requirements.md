# Requirements
Peaam lets Claude, ChatGPT and other AI apps work in the user's Apple Notes. Each line is one behavior to check.
## Privacy
- Notes stay in Apple. Peaam keeps the Apple session and the text of shared folders, encrypted with the user's own key.
- The service's key and disk alone open nothing.
- The Apple password stays in the browser.
- One account never sees another's data.
- Server log lines name an account by its support code of 8 characters.
- A fault in the service reaches the host as it happens: where, the error without quoted text or addresses, and the support code.
- The user's AI sends a report only after the user says yes, with no note text or personal data.
- Sign out, or 30 idle days, deletes everything about the user. 
- When the Apple password changes, the account starts fresh: folder choices stay, apps connect again.
## Speed
- Read, edit, search, move and delete take under 1 second on a huge note, without Apple's save and downloads.
- Pages open at once from what Peaam knows, while Apple is asked.
- One call covers everything a request needs, in as few tokens as possible.
## Connect
- Anyone with an Apple ID signs in with 2FA. Advanced Data Protection can stay on.
- A newcomer signs in, picks folders, then connects an AI.
- When an AI opens Peaam first, the user signs in, picks folders, allows access and returns to the chat.
- When the user is signed in already, the AI asks only for Allow.
- Desktop AI apps connect too, on whatever port they listen.
- Consent names the site that gets access.
- When that site is outside this computer and the main AI apps (Claude, ChatGPT, Gemini, Perplexity, Mistral, Grok, Grok Build), consent warns.
- When Apple needs something, such as new terms or an approval, the user learns what, and folder choices stay.
- When iCloud web access is off, only that user sees how to turn it on, and Try again continues.
- When the connection to Apple ends, the AI gets the settings link to pass on.
## Sharing
- An AI reaches only shared folders. Everything else reads as not found.
- One choice covers every connected AI. Notes starts ticked.
- Ticking a folder ticks what is inside, and any of it can be unticked.
- A folder ticked whole also shares folders added to it later.
- When a folder is unticked or an app disconnected, access ends on the next call.
- When everything is unticked, AIs stay connected and see nothing.
## Search
- By words, tag, folder, date, file type, or nothing at all.
- Covers titles, text, tables, tags, file names and text in images, with typos.
- Finds notes related to a note by shared words and tags.
- Skims a whole folder in one call.
## Write
- Only what was asked changes. Writing a note back as read changes nothing.
- A change lands whole or not at all, and once, even when resent.
- When a note changed since the AI read it, both changes land.
- When both changed the same line, the user's wins and the reply shows both.
- When two chats edit one note, the same rules hold.
- Locked notes, and huge ones Apple stores as a file, stay read-only.
## Undo
- For 7 days, the user can bring back any earlier version of a note exactly as it was, files included.
- A version is kept after every AI edit, and before one when the user changed the note since. After a day, the last of each hour stays, and the oldest.
- "Undo that" brings back the version before the AI's last edit. The version left is kept, so redo brings it back, the user's typing included.
- When the request fits several versions, the AI asks which one, by time and change.
- The reply shows what left the note and what came back.
## Organize
- Create, rename, move and delete notes and folders, nested too.
- Merge and split into new notes. Originals stay until the user asks.
- Deleted notes go to Recently Deleted and can come back. An AI deletes nothing for good.
## Format
Read and write what Apple Notes has:
- **Text:** headings H1 to H3, **bold**, *italic*, ~~strikethrough~~, <u>underline</u>, quote, divider (iOS 27+).
- **Lists:** bullet, dashed, numbered, checklist with done state.
- **Color and code:** five highlight colors, orange by default, code block, inline code.
- **Tables:** inline styles in cells, rows and columns added and removed.
- **Links:** plain, small or large preview, small by default. Note links follow renames. Hashtags are real tags.
- **Math:** written as an expression with its result.
## Files
- Files of any type attach from the web by their own address, up to 25 MB. A page's main photo attaches from the page.
- Files copy, move, leave and change preview size.
- The AI gets the original when it can read it, else a readable copy. Video, audio and other files come as details only.
- A web page shows as a preview card. A file that can't be fetched stays a link, and the reply says so.
## Draw
- The AI draws when the user asks or the context requires it.
- Drawings are native: the user edits them with Apple Pencil, and the AI adds to the user's sketches and keeps their strokes.
- Any look the user names wins. With none, it is monochrome pencil line art.
- Inks: pencil, pen, fountain, marker, monoline, crayon, watercolor, each thin, medium or thick.
- Drawings read in light and dark mode.
- One pass, within a minute, and the reply shows the result.

Looks a user can ask for:

![palettes](draw/palettes.svg)

![layout](draw/layout.svg)

![lines](draw/lines.svg)

![depth](draw/depth.svg)

![form](draw/form.svg)

![face](draw/face.svg)

![feel](draw/feel.svg)

![extras](draw/extras.svg)

![pose](draw/pose.svg)

![fill](draw/fill.svg)

![text](draw/text.svg)

## Sign-in limits
- A browser stays signed in 30 days from the last visit.
- Five sign-in starts per address in 10 minutes.
- Three wrong passwords or codes pause sign-in 15 minutes, three more 24 hours, per Apple ID and per address. A signed-in browser skips its Apple ID count.
## Open source
AGPL-3.0. Use, change, self-host. A modified version offered as a service must publish its source.
Built on discoveries from [apple_cloud_notes_parser](https://github.com/threeplanetssoftware/apple_cloud_notes_parser), [icloud-md](https://github.com/coddingtonbear/icloud-md) and [Notes-Of-Fruit](https://github.com/ericmigi/Notes-Of-Fruit).
