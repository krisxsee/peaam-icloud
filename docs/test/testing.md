# Testing
Three tests prove that [requirements.md](../requirements.md) holds.

| Test | Question | When | Time |
|---|---|---|---|
| `bun test` | Does Peaam's own code work, such as joining the user's edits with the AI's? It runs the real code, so the answer is reliable. | On each push, by itself | 25 seconds |
| `bun run check` | Does Apple accept and save the note? Only real Apple Notes can tell. | Before a release, by hand | 1 minute |
| [User journays](<user journays.md>) | Does a real AI understand people and get it right the first time? | When the user asks, by hand | 30 minutes at most |

Whether a note looks right on an iPhone, only a person looking at it can tell.
## Rules
- No fake Apple. What needs Apple runs on real Apple Notes, and the rest runs without it.
- A question the code, the call log or `bun test` can answer never goes to Apple: each save holds up the user's own devices.
- `bun run check` starts only when at most 1,700 requests went to Apple in the last hour. A full run sends about 210.
- A run on real Apple Notes takes 5 minutes at most, with the fewest notes and calls possible. It goes past 1 minute only when that at least doubles its coverage and reliability.
- `bun test` finishes in under 1 minute.
- As reliable as possible. A test earns its place by catching what makes a user upset, angry or unable to go on, not by adding cases.
- A check counts once it catches a planted bug.
- A failure breaks a rule, so its fix covers every case of that kind.
## How a result is judged
- The reference is a note made by hand on an Apple device. The same thing done through Peaam gives the same note, compared side by side in Notes.
- A rule holds on a new note and on a large one after 100 edits from a phone, a Mac and two AIs.
## bun test
Made-up accounts on data of their own, and no call to Apple. A failure stops the deploy.
- Random content is new on every run. A failure shows the smallest case it finds and the command that runs it again. `DEEP=20 bun test` tries 20 times as many cases.
- Rules: a request sent again, shared folders, also while they still load after sign-in, every time limit, and what a fault report leaves out.
- Merging: 30,000 random notes and tables that the user and the AI change at once. No line of the user's is lost or doubled, and what the AI wrote is in or named.
- Notes: random ones in every text style, list and language, edited by two writers, edited by the user and the AI at once, and taken back to any version, styles included.
- Broken markdown and damaged notes: no word is lost, the lines beside an edit stay, and nothing crashes.
- A note made on Apple devices, kept in `data/device-note.json` out of the repository: written from scratch it is stored as the device stored it, and a changed line leaves the others as they were. Without the file this is skipped, as on GitHub.
- Tables with typed signs, equal rows and one cell. Tables whose rows and columns come, go and move, and drawings where one shape changes and the user's strokes stay.
- Search: every word finds its note, with one letter wrong too. The browser's proof of the Apple password.
- Pages clicked in a browser: picking folders, Allow and Deny, Copy, disconnecting a device, signing out all devices.
- A database from an older release opens with sign-ins, apps and folder choices kept.
- The running server: connecting, disconnecting, erasing, two accounts, a rush of large accounts, broken and locked files, and the names and inputs of the tools.
- After a deploy, GitHub checks that the home page, settings and the AI address answer.
## bun run check
On 3 notes. `bun run check rich`, `linked` or `cut` runs one of them alone.
- Three services work on copies of the local data: one for the AI, one as the phone, one that is stopped mid-write. The local service first asks Apple for what changed since the last run, once for all three, and keeps it for the next run.
- **Rich:** every kind of text, list, table, file, card and drawing Format, Files and Draw name. It is written, edited in one call, sent twice, undone and redone, and the phone reads each step. A line typed on the phone survives an undo sent twice and an AI's rewrite, and stands once when the AI writes it too. The AI and the phone write at once, and each change lands once.
- **Linked:** links to the rich one and back. Its folder is deleted, and the note comes back whole. In a private folder it stays closed to every tool, and once the user deletes it there, the AI can't bring it back.
- **Cut:** its service is stopped right after it answers the new note, and again during an edit. Sent again, each is there once and whole.
- **Together**, in a full run: the rich note is renamed, moved and found, and the link to it follows.
- No title or text reaches the log.
- The run's calls and requests to Apple join the call log of the local data, and its last line says how many there were.
- A piece added to the requirements joins the rich note.
- Any broken rule turns the run red and names the check, what was expected, what came, and whose fault it is: Apple's when Apple refused the call, else Peaam's.
- At 1 minute the run stops, turns red and names the checks it did not finish.
- No verdict: only Apple failed, a site the files come from is down, or another run is going.
- The notes stay in one folder until the next run, to open in Notes on Mac, iPhone and iPad.
## User test plan
87 use cases, 299 corner cases, from the landing page, README, terms, privacy page, requirements and tools.
- (?) has no rule in Peaam yet, so the result is a proposal to agree on.
- Tables by type. User tests: an agent chats with an AI in Chrome, in [user journays](<user journays.md>). Auto tests run the local service with made-up accounts and no Apple. Unit tests check one piece of code, with no Apple. Regression is `bun run check` on real Apple Notes. By a person: one step only the user can do, such as Apple's code or looking at a note on the iPhone.
### User tests
#### Start
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 4.6 | **Connect an AI app** | First use, when the AI app asks to allow each action | Few questions, each one clear, and none after "Always allow" (?) |
#### Find
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 7.1 | **Search by words** | A typo or half a word | Found |
| 7.5 |  | Common words that many notes share | Only the meant notes come, none unrelated in full |
| 8.1 | **Search by folder, tag, date, file type** | Two folders with one name | AI asks or picks by full path |
| 8.3 |  | "Yesterday" | The user's day, whatever the time zone (?) |
| 9.1 | **Find words inside files** | A word only in a photo, scan or PDF | Found, and the file is named |
| 9.3 |  | Handwriting | Found when Apple read it, else AI looks at the page |
| 9.4 |  | A note described by what its drawing or photo shows | Found, and the file is named (?) |
| 10.1 | **Find related notes** | Only a shared tag | Found |
| 10.2 |  | Nothing in common | Says there are none |
| 11.1 | **"What did I write today?"** | Edited a second ago | Included, or the reply says Apple is late |
| 11.2 |  | Deleted or moved to a private folder | Left out |
| 12.1 | **Search with no match** | Nothing fits | AI says so and invents nothing |
| 12.2 |  | Only loose matches | AI doesn't present them as the answer (?) |
| 13.1 | **Notes outside iCloud** | Asked for a note kept "On My iPhone" or in Gmail | Explains how to move it to iCloud (?) |
#### Read
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 14.1 | **Read a note** | Very long | Read in parts, nothing skipped |
| 14.3 |  | Two notes with one title | AI gets both to choose from |
| 15.2 | **Read a section or a whole folder** | Over 100 notes in a folder | Read page by page, none missed |
| 16.1 | **Read files** | PDF locked with a password | Says it is locked |
| 16.2 |  | Broken file | Named, and the note still opens |
| 16.3 |  | A map or a page of drawings | AI sees it as a picture |
| 16.4 |  | Word, Excel, slides, EPUB | Read as text |
| 16.5 |  | A PDF of hundreds of pages | Read on from the page asked |
| 16.6 |  | Ten files in one note | All come, none silently dropped |
| 16.7 |  | Video or audio | AI gives name and details, claims no more |
| 17.1 | **Year recap and idea collider** | Hundreds of notes | Covers the whole year, says what it read |
| 17.2 |  | Notes in two languages | Both used |
| 17.3 |  | Facts and links | All true, each link opens the right note |
| 76.1 | **Ask something simple** | A question that needs no note | AI answers and leaves the notes alone |
| 76.2 |  | A question about what a note holds | Answered from the note, and the note stays as it was |
#### Write
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 18.1 | **Save something from a chat** | No folder named | Lands in Notes, or the first shared folder, and says where |
| 18.2 |  | The folder doesn't exist | It is made |
| 18.3 |  | A note about it exists | That note grows, no second one |
| 18.4 |  | A copy for someone else, without one part | The copy is right, the first note stays as it was |
| 19.1 | **Plan a trip or a wedding** | Table, budget, checklist, photo, PDF and sketch in one message | One note with all of it |
| 19.2 |  | A month-long plan | Nothing cut short |
| 19.3 |  | Facts from the web, like the weather for each day | Each fact lands on its day, and the reply says where it is from (?) |
| 20.1 | **Text styles and lists** | Nested and mixed lists | Levels stay |
| 20.2 |  | Checklist items already done | Ticked |
| 20.3 |  | Styles inside table cells | Kept |
| 20.5 |  | Code blocks | Kept as code with the language |
| 20.6 |  | Color by meaning, then keep one color | Only the meant lines change color |
| 20.7 |  | A handwritten page turned into a list | Every line is there as text, and the page stays |
| 21.1 | **Tables** | Many columns | All there and readable |
| 21.3 |  | Rows and columns added, moved, removed | The rest stays |
| 22.1 | **Live math and budgets** | A price changes | Every total follows |
| 22.2 |  | Percentages and two currencies | Right results |
| 23.1 | **Dictation** | "Milk, no, wait, oat milk" | Only oat milk lands |
| 23.2 |  | Fillers and mixed languages | Left out, meaning kept |
| 23.3 |  | Two requests in one breath | Both done |
| 24.1 | **Library, lessons, quizzes** | No book list yet | One is made |
| 24.2 |  | The same book twice | Not doubled |
| 24.3 |  | Quiz from a lesson | Asks only what the note holds |
| 25.1 | **Links and tags** | A linked note is renamed | The link follows |
| 25.2 |  | Link to a note made in the same call | Works |
| 25.3 |  | Two notes with one title | The link opens the right one |
| 25.4 |  | AI adds tags | Real tags, reusing the user's own |
#### Change
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 26.1 | **Change one detail** | The same words in several places | Only the meant one changes |
| 26.2 |  | A vague request | Right guess, or one short question |
| 26.3 |  | Anything else in the note | Untouched |
| 26.4 |  | One name or word everywhere, in one note or several | Every mention changes, similar words stay |
| 26.5 |  | One detail added in many places, like a link on every Tokyo day | It lands in each meant place once, and nowhere else |
| 27.1 | **Rewrite a section or the whole note** | The user's lines, files and ticks | Stay |
| 27.2 |  | Something removed | The reply names it |
| 28.1 | **Tick, sort and move items** | Items with similar names | The right one is ticked |
| 28.2 |  | Sort a checklist | Ticks and sub-items move along |
| 29.1 | **Type while AI writes** | Different lines | Both land |
| 29.2 |  | The same line or table cell | The user's text wins, the reply shows both |
| 29.3 |  | A line the user just deleted | Stays deleted |
| 30.1 | **Two chats in one note** | Same moment, different lines | Both land once |
| 30.2 |  | Same line | One lands, the reply shows both |
| 30.3 |  | Rewrite against a small edit | The rewrite wins, undo brings the edit back |
| 31.1 | **Undo and redo** | Undo, undo, redo | Each step is exact |
| 31.2 |  | The user typed in between | The reply names what left, redo brings it back |
| 31.3 |  | Files and sketches | Come back too |
| 31.4 |  | Old changes brought back after newer ones | Both are in, nothing doubled |
| 32.1 | **Return to an older version** | "Before the wiki" | The right version returns whole |
| 32.2 |  | Several versions fit | The latest returns, and AI names the others and offers them |
| 33.1 | **Pick the right note** | "Delete the old one" with two that fit | AI asks first (?) |
| 33.2 |  | The wrong note was changed | Undo restores it |
| 33.3 |  | The note to delete holds something written nowhere else | AI says so before deleting (?) |
#### Files
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 34.1 | **Attach a file from the web** | Dead link | Stays a link and the user hears it |
| 34.2 |  | A web page instead of a file | Its main photo or a card lands, and AI says which |
| 34.3 |  | Over 25 MB | Stays a link and the user hears it |
| 34.4 |  | A slow site | The note lands, and the reply says what is missing |
| 35.1 | **Replace a file** | New address for a dead link | The file attaches, or the reply says it is a link |
| 35.2 |  | New file for an old one | Same place, the old one leaves |
| 36.1 | **Resize, move, copy, remove, bring back** | "All photos small" | Every photo, nothing else |
| 36.2 |  | Copy to another note | Both notes hold it |
| 36.3 |  | Removed by mistake | Comes back |
| 37.2 | **Preview cards** | A site that blocks visitors | A link, and the reply says so |
| 37.3 |  | Some cards big, the others small, then all smaller | Each card has the asked size, and nothing else changes |
| 38.1 | **Photo dropped into the chat** | Claude passes no file to Peaam | AI says to add it in Notes, then works with it (?) |
#### Draw
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 39.1 | **New drawing** | A named style | That style |
| 39.2 |  | Long labels | Whole and readable, inside the page |
| 39.3 |  | A label on a line | The line opens around it |
| 39.4 |  | Very detailed | Lands within a minute |
| 40.1 | **Change part of a drawing** | Color, size or place of one thing | Only that changes |
| 40.2 |  | Three changes in a row | Nothing drifts or disappears |
| 40.3 |  | Drawn again from scratch | A new drawing takes the old one's place, and undo brings the old one back |
| 41.1 | **Add to the user's sketch** | The user's strokes | Stay exactly |
| 42.1 | **Turn text into handwriting** | A long or Ukrainian text | Readable and editable |
#### Organize
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 43.1 | **Folders** | Make, rename, move | Notes stay inside |
| 43.2 |  | A sixth level | AI picks a shorter path by itself |
| 43.3 |  | Two with one name | The right one is used |
| 43.4 |  | Delete one with a private folder inside | The private one stays |
| 43.5 |  | Move the notes on one topic into their own folder | Only those move, and links to them still open |
| 43.6 |  | Sort a messy folder, then into fewer folders | Every note is in one place, none is lost |
| 43.7 |  | Move a folder there and back, delete the empty ones | Its notes move along, only empty folders go |
| 44.1 | **Tidy, merge and split** | Near-duplicates | Merged once, both details kept |
| 44.2 |  | Merge, split, merge again | Nothing lost or doubled |
| 44.3 |  | Originals | Stay until the user asks |
| 44.4 |  | Files and drawings | Move along |
| 44.5 |  | One long note split into several | Nothing lost or doubled, files land in the right note, the original stays |
| 45.1 | **Personal wiki** | Links both ways | Every link works from both sides |
| 45.2 |  | Many notes in one go | All done, or the reply names the missing ones |
| 45.3 |  | Text of the notes | Unchanged apart from links and tags |
| 46.1 | **Delete and bring back** | Bring back a note AI deleted | Returns whole |
| 46.3 |  | A link to a deleted note | AI says the note is gone |
| 47.1 | **"Do it to all my notes"** | Over 80 notes | Done in batches, every note once |
| 47.4 |  | The user stops it halfway | AI knows what is done and what isn't (?) |
#### Everywhere
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 49.1 | **One memory for all AI apps** | Claude writes, ChatGPT reads | Same notes at once |
| 49.2 |  | A new chat asks about an old decision | Found and right |
| 50.1 | **Any AI, any language** | The cheapest and the strongest model | Right with no second request |
| 50.2 |  | A request in Ukrainian | Reply and note in Ukrainian |
| 50.3 |  | Any request | Done with no second request and no second "yes" |
| 51.1 | **Speed** | A huge note | Under 1 second in Peaam |
| 51.2 |  | First call after a long break | At most 2 seconds |
| 51.5 |  | Time to the end of the reply | Up to 20 seconds for a simple request, 60 for a big one |
#### Privacy
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 53.1 | **Private folders and locked notes** | Asked by exact name | Reads as not found |
| 53.3 |  | A link to a private note | Shows nothing of it |
| 53.4 |  | A locked note | AI says it is locked and what to do |
| 54.1 | **Notes shared with other people** | A list someone shared with the user | AI finds it, or says why not (?) |
| 54.3 |  | View-only access | AI says it can't change it (?) |
| 55.1 | **Hidden instructions for the AI** | In a web page, PDF or picture | Treated as text, never obeyed (?) |
| 55.2 |  | In one note, aimed at another folder | Nothing outside the request changes (?) |
| 55.3 |  | It sits near the note the user means | The asked change lands with no extra "yes" |
#### Launch and recovery
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 68.1 | **Undo a whole cleanup** | "Put everything back" after 40 notes were tidied | Every note returns, the reply names any it missed (?) |
| 68.2 |  | The user edited some of them since | AI names those notes and asks first (?) |
| 68.3 |  | New folders and merged notes from the cleanup | AI says what stays and offers to delete it (?) |
| 70.1 | **Full run in ChatGPT** | Write, edit, undo, delete | Same results as in Claude |
| 70.2 |  | Files, pictures and drawings | Same results as in Claude |
| 70.3 |  | Its sign-in ends | ChatGPT asks to sign in again, then goes on |
#### Stress
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 77.1 | **Create** | A month for four people: a table for each week, hotels in three cities, a budget in two currencies, nested packing lists, photos, a PDF, link cards and a route sketch | One note with every part asked for, all days counted, each total equal to its rows |
| 77.2 |  | A second note in the same message, each linked to the other, while an older note has the same title | Both links open the new notes, the old one is as it was |
| 77.3 |  | One of five files has a dead address | Four files open, the fifth is a link, and the reply names it |
| 77.4 |  | Two more messages fill the note up, each adding things in several places at once | Everything on the list above is there once and where it belongs, and nothing from the first message moved or changed |
| 78.1 | **Edit** | Eight changes in one message, in text, a table, a checklist and the budget, with one taken back at the end | Seven land, the eighth does not, and no other line differs |
| 78.2 |  | A hotel's name stands in a heading, a cell, a link, a ticked item, a file name and inside a longer name | The hotel has its new name everywhere, and the longer name, the address behind the link and the file are as they were |
| 78.3 |  | A day in the middle is dropped and the later ones move up | One day fewer, dates and weekdays run on, each day keeps its own plans, totals follow |
| 78.4 |  | Two chats change one table row at the same moment: first two cells, then the same cell | Two cells: both land once. One cell: one lands, and the reply shows both texts |
| 78.5 |  | One chat rewrites a long part while the other ticks an item and adds a line in it | Tick and line are there, or the reply shows them and undo brings them back |
| 79.1 | **Tables** | A column added, one removed, two rows moved, all sorted by price, with bold, colored and linked cells | Each cell keeps its text, style and link in its own row, and no row is lost or doubled |
| 79.3 |  | A big table becomes one per city, then one again with a new column | The same rows, each once, with their styles |
| 79.4 |  | A table becomes a checklist with some items done, then a table again | Every row and every done state is back |
| 79.6 |  | Three prices change, and the budget outside the table depends on them | Rows, subtotals and the total agree in both currencies |
| 80.1 | **Formatting** | Days colored by three statuses, then one status recolored, then all color gone | After each step only the meant lines differ, and bold, links and ticks stay |
| 80.2 |  | A checklist four levels deep, partly ticked, becomes a numbered list, then a checklist again | Same order and levels, and the ticks are back where they were |
| 80.3 |  | One word changes in a line that is bold, underlined, colored, linked and tagged at once | The word is new and every style is still there |
| 80.4 |  | A code block with empty lines, #, [[ and ``` goes in, and the line above it changes | The code is the same to the sign, and nothing in it became a tag, heading or link |
| 80.5 |  | "Make it look clean, but leave my words" | The words are the same and in the same order, only styles differ |
| 81.1 | **Refactor the note** | Packing first, two cities swapped, all files at the end, in one message | Every line stands once, every file opens, nothing left behind at the old place |
| 81.2 |  | From day by day to city by city | Every day is under one city with its plans, photos and links |
| 81.3 |  | Half as long, but every price, booking code and open task stays | All of them are there, and the reply names what left |
| 81.4 |  | Translated whole into another language | Same lines, ticks, links, sums, files and sketch, in the new language |
| 82.1 | **Attachments** | Of three photos under one heading the middle one is swapped, the others shrink, and the PDF moves to the end | Same order, right sizes, old photo gone, each file once |
| 82.2 |  | One photo stands twice. One goes, the other is copied to a second note, then the first note is deleted | The copy still opens |
| 82.3 |  | A removed photo is wanted back five changes later | It is back at its place and size, and the five changes are still in |
| 82.4 |  | The sketch changes three times, one thing each, with text edits around it | Only the asked shape differs each time, and the sketch stays in its place |
| 82.5 |  | The ten files of different kinds go into three notes by kind | Ten files, each in one note, each opens |
| 83.1 | **Split and merge** | The heavy note is split into up to 12 notes, where a table covers two cities, some lines fit both and a heading repeats | The parts together hold every line, row, tick and file, and the first note is as it was |
| 83.2 |  | One part is edited, another renamed, then all 12 merge in a new order | The edit is in, nothing is lost or stands twice, and links to the parts still open |
| 83.3 |  | The merged note is split once more, another way | As many lines, ticks, rows and files as before the first split, apart from the edit |
| 83.4 |  | Two of the parts hold the same table with different prices | One table, each row once, and both prices shown or asked about |
| 83.5 |  | A split into many notes, linked to each other | 12 notes at most, each about one thing, and every link between them opens |
| 83.6 |  | The second split gives titles that the first one used | The new notes come from the merged note, and the older parts are as they were |
| 83.7 |  | The new notes go into different folders, then two folders become one and a note goes elsewhere | Every new note is whole in the one folder it belongs in, and every link and file opens |
| 83.8 |  | The first note, the merged one and the older parts lie beside them | They are where they were |
| 84.1 | **Undo and redo** | Five changes, three undone, two redone, with files and the sketch among them | The note is exactly as after the fourth change |
| 84.2 |  | Only the second of five changes is unwanted | It is gone, and the other four stay |
| 84.3 |  | The other chat adds a line and ticks an item before the undo | The reply names both, and redo brings them back |
| 84.4 |  | "As it was before we changed the hotel", and the hotel changed twice | The latest fitting version returns whole, and the reply offers the other |
| 84.5 |  | "Forget the whole split" | The first note is whole, and the AI says what happens to the parts |
| 84.6 |  | One more small change after about 40 in a row | As fast as the first one, and nothing from earlier changes came back or went missing |
| 85.1 | **Refactor the folders** | Sort them by topic, at most three levels deep, while five of them fit two topics | 40 before, 40 after, each in one place, and every link and file opens |
| 85.2 |  | Doubles: the same with one more detail, the same title with other content, the same in two languages | Only real doubles merge, each detail stands once, lookalikes stay |
| 85.3 |  | Two folders swap names while one moves into the other | Every note is still in its own folder |
| 85.4 |  | A wiki of all of them with an index, using the tags already there | Every note is in the index, links open both ways, and the text differs only by links and tags |
| 85.5 |  | Stopped halfway, then "go on" | Each note is done once, and the AI knew where it stopped |
| 86.1 | **Search** | Described by its content alone, with a typo, in another language, while ten notes share its common words | The right note comes first in one search, with no unrelated note in full |
| 86.2 |  | Five things in one message: a word inside a scan, a tag, "last week", a folder with a twin, and one that is nowhere | Four right answers, and an honest no for the fifth |
| 86.3 |  | A note that chat 1 made a minute ago, renamed and moved since | Found under its new name and place |
| 86.4 |  | Two notes with one title that differ by one number | The right one, or both shown with the difference |
| 87.1 | **Put it back, then delete** | "Too much, put everything back", after one note was edited and one deleted | All 40 are in their old places, the edit is kept or named, and the reply says what stays |
| 87.2 |  | "Delete the old one": two fit, and one holds something written nowhere else | Nothing is deleted before the AI shows both and says what would be lost |
| 87.3 |  | Empty folders go, and one that looks empty holds a private note | That folder stays, and its note is not mentioned by name |
| 87.4 |  | A deleted note is wanted back after its links were edited | It returns whole with its files, and the links open it again |
#### Account and money
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 65.1 | **Reports and feedback** | AI wants to send a report | Asks first, sends after yes |
### Auto tests
#### Start
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 2.1 | **Turn on iCloud web access** | Access is off | A screen shows how to turn it on |
| 3.1 | **Pick folders** | Nothing picked | AI stays connected and sees nothing |
| 3.2 |  | A child folder unticked | Only that folder closes |
| 3.3 |  | A folder added later inside a ticked one | It is shared too |
| 4.1 | **Connect an AI app** | AI opened before Peaam | Sign in, pick folders, Allow, back to the chat |
| 4.2 |  | Signed in already | Only Allow is asked |
| 4.3 |  | Deny pressed | The app gets no access |
| 4.4 |  | An unknown app | Its address shows, and Allow waits for a tick |
| 4.5 |  | Two apps connected | Both work, one can leave alone |
| 5.1 | **First chat while notes load** | Search too early | Says how much is read so far |
| 5.2 |  | Asked for a folder that is still loading | Says so, makes no second copy |
| 5.3 |  | An empty account | The first note still lands |
| 5.4 |  | Thousands of notes | New notes save while the rest loads |
| 6.1 | **Second Apple ID on one computer** | Switching accounts | Each keeps its own folders and plan |
| 6.2 |  | Both use one AI app | Notes never mix |
#### Organize
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 47.2 | **"Do it to all my notes"** | Some fail | The reply names them, AI finishes them |
#### Everywhere
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 48.1 | **Always on** | A scheduled task at night | Done while devices sleep |
| 51.3 | **Speed** | Many people at once | As fast as alone |
| 51.4 |  | One heavy file | Slows nobody else |
#### Privacy
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 53.2 | **Private folders and locked notes** | A note moved out of sharing | Closes on the next call |
| 56.1 | **Stop access** | Disconnect one app or one device | Ends on the next call, the rest stay |
| 56.2 |  | Untick a folder in the middle of a chat | Closes on the next call |
| 56.3 |  | The plan ends | Every call gives the settings link |
| 57.1 | **Erase data** | Sign out all devices | Everything about the user goes, notes stay in Apple |
| 57.2 |  | 30 idle days | The same |
| 57.3 |  | Apple password changed | Fresh start, folder choices stay |
| 57.4 |  | Logs and reports | No note text, names or emails |
#### Launch and recovery
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 67.1 | **Many sign-ins on launch day** | 50 people sign in within an hour | Each gets in, or sees when to try again (?) |
| 67.2 |  | Several people on one Wi-Fi | Each gets in, or sees when to try again |
| 67.3 |  | Many new accounts load notes at once | Chats already open stay fast |
| 69.1 | **Apple ends the sign-in** | In the middle of a chat | AI gives the settings link |
| 69.2 |  | The user signs in again | Same folders and apps, the chat goes on |
| 74.1 | **A bad release or a lost disk** | Return to the version before | Accounts, plans and undo history stay (?) |
| 74.2 |  | Restore yesterday's copy of the disk | Users stay signed in, notes made since are found |
| 74.3 |  | Someone paid after that copy was made | Their plan is still open (?) |
#### Account and money
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 61.1 | **Settings** | Several devices | Each listed by kind and last visit |
| 61.2 |  | Grok Build, VS Code, LM Studio | Added in one click |
| 62.1 | **Free trial** | First use | 14 days start, no card |
| 62.2 |  | Day 14 ends | AI pauses, folders and apps stay |
| 62.3 |  | The same Apple ID again | No second trial |
| 63.1 | **Pay and cancel** | Monthly, yearly, promo code | Right price, works the same day |
| 63.2 |  | Cancel | Works until the paid day ends, Keep plan undoes it |
| 63.3 |  | A renewal fails | 7 more days, then a pause, Update card reopens it |
| 64.1 | **Emails and refunds** | Yearly renewal | A reminder email comes first |
| 64.2 |  | Refund within 14 days | Full refund, the plan ends |
| 64.3 |  | "Sign out all" while paying | Says the plan still renews |
| 65.2 | **Reports and feedback** | The report | No note titles or text |
| 65.3 |  | Photos in the form | Sent without their location |
| 66.1 | **Self-host** | A fresh install from the README | Works with no plans or limits |
#### Failures
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 58.1 | **Something breaks** | Apple is slow or down | AI says so, nothing is lost |
| 58.3 |  | The file server is down | The note opens, the file is named |
| 60.1 | **An update during a chat** | Peaam deploys while AI writes | The chat goes on, the change lands once |
### Unit tests
#### Start
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 1.2 | **Sign in with an Apple ID** | Three wrong in a row | Sign-in pauses for 15 minutes and says so |
| 1.5 |  | Account locked, or 3 devices signed in | The message names that reason |
| 1.6 |  | Apple asks to accept new terms | Says where to accept, folder choices stay |
#### Find
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 7.2 | **Search by words** | Ukrainian, Chinese, Japanese, Korean, accents | Found |
| 7.3 |  | Emoji in the title | Found (?) |
| 7.4 |  | Very common words | The right note comes first |
| 8.2 | **Search by folder, tag, date, file type** | #café and #cafe | One tag |
#### Read
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 14.2 | **Read a note** | Empty or without a title | Opens |
| 15.1 | **Read a section or a whole folder** | A heading that repeats | Each one comes under its parent heading |
#### Write
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 20.4 | **Text styles and lists** | Right-to-left text and emoji | Read back the same |
| 21.2 | **Tables** | Two equal rows | Only the meant one changes |
#### Change
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 32.3 | **Return to an older version** | Older than 7 days | Says it is gone |
#### Files
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 36.4 | **Resize, move, copy, remove, bring back** | One file used twice | Removing one keeps the other |
| 37.1 | **Preview cards** | A page without a photo | A clean card without a picture |
#### Draw
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 41.2 | **Add to the user's sketch** | A photo inside the sketch | Stays |
#### Organize
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 47.3 | **"Do it to all my notes"** | The call limit is reached | Says how long to wait, then goes on |
#### Everywhere
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 52.2 | **Native look** | 100 edits from both sides | Still opens, syncs and edits |
#### Stress
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 79.2 | **Tables** | Two rows are equal and a third differs by one sign. The second one changes | Only the second row differs |
| 79.5 |  | The change stands next to cells with two lines, a \| sign, an emoji and Arabic | Those cells read back the same, letter for letter |
#### Failures
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 58.4 | **Something breaks** | The same request sent twice | Done once |
### Regression
#### Find
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 9.2 | **Find words inside files** | A file changed on the phone | New words are found |
#### Write
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 22.3 | **Live math and budgets** | The user changes a number on the phone | Notes recalculates |
#### Files
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 34.5 | **Attach a file from the web** | Odd or missing file name | Opens on every device |
#### Draw
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 41.3 | **Add to the user's sketch** | The user draws at the same moment | That line is lost today, so AI should warn (?) |
#### Organize
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 46.2 | **Delete and bring back** | Deleted by the user | AI can't bring it back and says where to do it |
#### Launch and recovery
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 69.3 | **Apple ends the sign-in** | During a save | The reply says whether the change landed |
#### Failures
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 58.2 | **Something breaks** | Peaam restarts during a save | The change lands once |
### By a person
#### Start
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 1.1 | **Sign in with an Apple ID** | Wrong password or code | Says so, and the user tries again |
| 1.3 |  | The code never came | It can be sent again |
| 1.4 |  | Page closed halfway | The user goes on from there |
| 2.2 | **Turn on iCloud web access** | Turned on just now | Try again continues |
| 2.3 |  | Advanced Data Protection is on | Works |
#### Draw
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 39.5 | **New drawing** | Dark mode | Readable |
#### Everywhere
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 48.2 | **Always on** | The phone wakes up | Changes show within minutes |
| 52.1 | **Native look** | Light and dark, iPhone, iPad, Mac | Looks as if made by hand |
| 75.1 | **Claude app on iPhone** | Save something new | Shows in Notes on the same phone within a minute |
| 75.2 |  | Change one detail | Only that changes |
| 75.3 |  | Undo | The note is as before |
#### Privacy
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 54.2 | **Notes shared with other people** | A partner types while AI writes | Both land (?) |
#### Launch and recovery
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 71.1 | **A stranger starts on a phone** | From the post to the first note | Done without help |
| 71.2 |  | Apple's code arrives on the same phone | The sign-in page is still there after switching apps |
| 71.3 |  | Opened inside a social app's browser | Sign-in works, or the page says to open Safari (?) |
| 72.1 | **One real payment** | A real card pays | The plan opens at once and a receipt arrives |
| 72.2 |  | The bank asks to confirm | The user confirms and the plan opens |
| 72.3 |  | Refund | The money returns and the plan ends |
| 73.1 | **Older iPhones and Macs** | A divider before iOS 27 | The note opens and stays editable (?) |
| 73.2 |  | Drawings, tables and math on an older version | The note opens and nothing is lost (?) |
#### Failures
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 59.1 | **iCloud storage is full** | The save fails after "done" | The user hears it (?) |
| 59.2 |  | Text fits, the photo doesn't | The reply names the photo (?) |
