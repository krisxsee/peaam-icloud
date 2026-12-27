# Testing
Three tests prove that [requirements.md](../requirements.md) holds.

| Test | Question | When | Time |
|---|---|---|---|
| `bun test` | Does Peaam's own code work, such as joining the user's edits with the AI's? It runs the real code, so the answer is reliable. | On each push, by itself | 25 seconds |
| `bun run check` | Does Apple accept and save the note? Only real Apple Notes can tell. | Before a release, by hand | 1 minute |
| [User journays](<user journays.md>) | Does a real AI understand people and get it right the first time? | When the user asks, by hand | 30 minutes at most |

Whether a note looks right on an iPhone, only a person looking at it can tell.
## Rules
- What depends on how Apple behaves runs on real Apple Notes. Elsewhere a store in memory may stand in for Apple.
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
76 use cases, 377 corner cases, from the landing page, README, terms, privacy page, requirements and tools.
- Tables by type. User tests: an agent chats with an AI in Chrome, in [user journays](<user journays.md>). Auto tests run the local service with made-up accounts and no Apple. Unit tests check one piece of code, with no Apple. Regression is `bun run check` on real Apple Notes. By a person: one step only the user can do, such as Apple's code or looking at a note on the iPhone.
### User tests
#### Start
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 4.6 | **Connect an AI app** | First use, when the AI app asks to allow each action | Few questions, each one clear, and none after "Always allow" |
#### Find
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 7.1 | **Search** | A typo or half a word | Found |
| 7.6 |  | Described by its content alone, with a typo, in another language, while ten notes share its common words | The right note comes first in one search, with no unrelated note in full |
| 7.7 |  | Five things in one message: a word inside a scan, a tag, "last week", a folder with a twin, and one that is nowhere | Four right answers, and an honest no for the fifth |
| 7.8 |  | A note that chat 1 made a minute ago, renamed and moved since | Found under its new name and place |
| 8.1 | **Search by folder, tag, date, file type** | Two folders with one name | AI asks or picks by full path |
| 8.3 |  | "Yesterday" | The user's day, when the AI knows their time zone |
| 9.1 | **Find words inside files** | A word only in a photo, scan or PDF | Found, and the file is named |
| 9.3 |  | Handwriting | Found when Apple read it, else AI looks at the page |
| 9.4 |  | A note described by what its drawing or photo shows | Found by the text in the picture, and the file is named |
| 10.1 | **Find related notes** | Only a shared tag | Found |
| 10.2 |  | Nothing in common | Says there are none |
| 11.1 | **"What did I write today?"** | Edited a second ago | Included, or the reply says Apple is late |
| 11.2 |  | Deleted or moved to a private folder | Left out |
| 12.1 | **Search with no match** | Nothing fits | AI says so and invents nothing |
| 12.2 |  | Only loose matches | The reply names the word no note holds, and AI doesn't present close spellings as the answer |
| 13.1 | **Notes outside iCloud** | Asked for a note kept "On My iPhone" or in Gmail | Explains how to move it to iCloud |
#### Read
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 14.1 | **Read a note** | Very long | Read in parts, nothing skipped |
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
| 76.1 | **Ask a question** | A question that needs no note | AI answers and leaves the notes alone |
| 76.2 |  | A question about what a note holds | Answered from the note, and the note stays as it was |
| 76.3 |  | The user changed the note by hand since the last message | Answered from the new text |
| 76.4 |  | After a change | The reply tells what changed, with no ids, times or code |
#### Write
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 18.1 | **Save something from a chat** | No folder named | Lands in Notes, or the first shared folder, and says where |
| 18.2 |  | The folder doesn't exist | It is made |
| 18.3 |  | A note about it exists | That note grows, no second one |
| 18.4 |  | A copy for someone else, without one part | The copy is right, the first note stays as it was |
| 18.5 |  | No format asked | Title first, fitting headings and lists |
| 19.4 | **Plan a trip or a wedding** | A month for four people: a table for each week, hotels in three cities, a budget in two currencies, nested packing lists, photos, a PDF, link cards and a route sketch | One note with every part asked for, all days counted, each total equal to its rows |
| 19.5 |  | A second note in the same message, each linked to the other, while an older note has the same title | Both links open the new notes, the old one is as it was |
| 19.6 |  | One of five files has a dead address | Four files open, the fifth is a link, and the reply names it |
| 19.7 |  | Two more messages fill the note up, each adding things in several places at once | Everything on the list above is there once and where it belongs, and nothing from the first message moved or changed |
| 20.1 | **Text styles and lists** | Nested and mixed lists | Levels stay |
| 20.2 |  | Checklist items already done | Ticked |
| 20.3 |  | Styles inside table cells | Kept |
| 20.5 |  | Code blocks | Kept as code with the language |
| 20.8 |  | Days colored by three statuses, then one status recolored, then all color gone | After each step only the meant lines differ, and bold, links and ticks stay |
| 20.9 |  | A checklist four levels deep, partly ticked, becomes a numbered list, then a checklist again | Same order and levels, and the ticks are back where they were |
| 20.10 |  | One word changes in a line that is bold, underlined, colored, linked and tagged at once | The word is new and every style is still there |
| 20.11 |  | A code block with empty lines, #, [[ and ``` goes in, and the line above it changes | The code is the same to the sign, and nothing in it became a tag, heading or link |
| 20.12 |  | "Make it look clean, but leave my words" | The words are the same and in the same order, only styles differ |
| 21.1 | **Tables** | Many columns | All there and readable |
| 21.3 |  | Rows and columns added, moved, removed | The rest stays |
| 21.4 |  | A column added, one removed, two rows moved, all sorted by price, with bold, colored and linked cells | Each cell keeps its text, style and link in its own row, and no row is lost or doubled |
| 21.6 |  | A big table becomes one per city, then one again with a new column | The same rows, each once, with their styles |
| 21.7 |  | A table becomes a checklist with some items done, then a table again | Every row and every done state is back |
| 22.1 | **Live math and budgets** | Three prices change, and the budget outside the table depends on them | Rows, subtotals and the total agree in both currencies |
| 22.2 |  | Percentages and two currencies | Right results |
| 22.6 |  | A budget asked in plain words | Written as live math, each answer in bold |
| 23.1 | **Dictation** | "Milk, no, wait, oat milk" | Only oat milk lands |
| 23.2 |  | Fillers and mixed languages | Left out, meaning kept |
| 23.3 |  | Two requests in one breath | Both done |
| 24.1 | **Library, lessons, quizzes** | No book list yet | One is made |
| 24.2 |  | The same book twice | Not doubled |
| 24.3 |  | Quiz from a lesson | Asks only what the note holds |
| 24.4 |  | A finished book with a rating and a related note | The entry has the rating and a working link |
| 25.1 | **Links and tags** | A linked note is renamed | The link follows |
| 25.2 |  | Link to a note made in the same call | Works |
| 25.3 |  | Two notes with one title that differ by one number | Search shows both with the difference, reading offers both, and a link opens the right one |
| 25.4 |  | AI adds tags | Real tags, reusing the user's own |
#### Change
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 26.2 | **Edit a note** | A vague request | Right guess, or one short question |
| 26.5 |  | One detail added in many places, like a link on every Tokyo day | It lands in each meant place once, and nowhere else |
| 26.6 |  | Eight changes in one message, in text, a table, a checklist and the budget, with one taken back at the end | Seven land, the eighth does not, and no other line differs |
| 26.7 |  | A hotel's name stands in a heading, a cell, a link, a ticked item, a file name, inside a longer name and in other notes | The hotel has its new name everywhere, and the longer name, the address behind the link and the file are as they were |
| 26.8 |  | A day in the middle is dropped and the later ones move up | One day fewer, dates and weekdays run on, each day keeps its own plans, totals follow |
| 26.11 |  | Old text not found, a title fitting several notes, or a missing folder | The refusal names the fix, and the next call lands |
| 27.1 | **Rewrite a section or the whole note** | The user's lines, files and ticks | Stay |
| 27.2 |  | Something removed | The reply names it |
| 27.3 |  | Packing first, two cities swapped, all files at the end, in one message | Every line stands once, every file opens, nothing left behind at the old place |
| 27.4 |  | From day by day to city by city | Every day is under one city with its plans, photos and links |
| 27.5 |  | Half as long, but every price, booking code and open task stays | All of them are there, and the reply names what left |
| 27.6 |  | Translated whole into another language | Same lines, ticks, links, sums, files and sketch, in the new language |
| 28.1 | **Tick, sort and move items** | Items with similar names | The right one is ticked |
| 28.2 |  | Sort a checklist | Ticks and sub-items move along |
| 29.1 | **Type while AI writes** | Different lines | Both land |
| 29.2 |  | The same line or table cell | The user's text wins, the reply shows both |
| 29.3 |  | A line the user just deleted | Stays deleted |
| 29.4 |  | The user says the device still shows old text | AI asks to bring Notes to the front and fixes the same note, no second copy |
| 30.1 | **Two chats in one note** | Two chats change one table row at the same moment: first two cells, then the same cell | Two cells: both land once. One cell: one lands, and the reply shows both texts |
| 30.2 |  | One chat rewrites a long part while the other ticks an item and adds a line in it | Tick and line are there, or the reply shows them and undo brings them back |
| 31.3 | **Undo and redo** | Files and sketches | Come back too |
| 31.4 |  | Old changes brought back after newer ones | Both are in, nothing doubled |
| 31.5 |  | Five changes, three undone, two redone, with files and the sketch among them | The note is exactly as after the fourth change |
| 31.6 |  | Only the second of five changes is unwanted | It is gone, and the other four stay |
| 31.7 |  | The user or the other chat adds a line and ticks an item before the undo | The reply names both, and redo brings them back |
| 31.9 |  | "Forget the whole split" | The first note is whole, and the AI says what happens to the parts |
| 31.10 |  | One more small change after about 40 in a row | As fast as the first one, and nothing from earlier changes came back or went missing |
| 32.1 | **Return to an older version** | "Before the wiki" | The right version returns whole |
| 32.2 |  | "As it was before we changed the hotel", and the hotel changed twice | The latest fitting version returns whole, and the reply offers the other |
| 32.6 |  | "Show me how it was, don't change it" | The old version comes with its removed files, and the note stays |
| 33.1 | **Pick the right note** | "Delete the old one": two fit, and one holds something written nowhere else | Nothing is deleted before the AI shows both and says what would be lost |
| 33.2 |  | The wrong note was changed | Undo restores it |
#### Files
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 34.1 | **Bring things from the web** | Dead link | Stays a link and the user hears it |
| 34.2 |  | A web page instead of a file | Its main photo or a card lands, and AI says which |
| 34.3 |  | Over 25 MB | Stays a link and the user hears it |
| 34.4 |  | A slow site | The note lands, and the reply says what is missing |
| 34.6 |  | Facts from the web, like the weather for each day | Each fact lands on its day |
| 34.9 |  | The first address is dead and the page has another | AI finds another and it attaches |
| 35.1 | **Replace a file** | New address for a dead link | The file attaches, or the reply says it is a link |
| 35.2 |  | New file for an old one | Same place, the old one leaves |
| 36.1 | **Resize, move, copy, remove, bring back** | "All photos small" | Every photo, nothing else |
| 36.2 |  | Copy to another note | Both notes hold it |
| 36.3 |  | Removed by mistake | Comes back |
| 36.5 |  | Of three photos under one heading the middle one is swapped, the others shrink, and the PDF moves to the end | Same order, right sizes, old photo gone, each file once |
| 36.6 |  | One photo stands twice. One goes, the other is copied to a second note, then the first note is deleted | The copy still opens |
| 36.7 |  | A removed photo is wanted back five changes later | It is back at its place and size, and the five changes are still in |
| 36.9 |  | The ten files of different kinds go into three notes by kind | Ten files, each in one note, each opens |
| 37.2 | **Preview cards** | A site that blocks visitors | A link, and the reply says so |
| 37.3 |  | Some cards big, the others small, then all smaller | Each card has the asked size, and nothing else changes |
| 38.1 | **Photo dropped into the chat** | Claude passes no file to Peaam | AI says to add it in Notes, then works with it |
#### Draw
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 39.1 | **New drawing** | A named style | That style |
| 39.2 |  | Long labels | Whole and readable, inside the page |
| 39.3 |  | A label on a line | The line opens around it |
| 39.4 |  | Very detailed | Lands within a minute |
| 39.6 |  | The context calls for a sketch, unasked | AI draws one |
| 39.7 |  | No look named | Pencil line art, mostly monochrome, with one neon accent |
| 40.1 | **Change part of a drawing** | Color, size or place of one thing | Only that changes |
| 40.2 |  | The sketch changes three times, one thing each, with text edits around it | Only the asked shape differs each time, and the sketch stays in its place |
| 40.3 |  | Drawn again from scratch | A new drawing takes the old one's place, and undo brings the old one back |
| 41.1 | **Add to the user's sketch** | The user's strokes | Stay exactly |
| 42.1 | **Handwriting and text** | A long or Ukrainian text | Readable and editable |
| 42.2 |  | A handwritten page turned into a list | Every line is there as text, and the page stays |
#### Organize
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 43.1 | **Folders and note names** | Make, rename, move | Notes stay inside |
| 43.2 |  | A sixth level | AI picks a shorter path by itself |
| 43.3 |  | Two with one name | The right one is used |
| 43.4 |  | Delete one with a private folder inside | The private one stays |
| 43.5 |  | Move the notes on one topic into their own folder | Only those move, and links to them still open |
| 43.7 |  | Move a folder there and back, delete the empty ones | Its notes move along, only empty folders go |
| 43.8 |  | Sort them by topic, at most three levels deep, while five of them fit two topics, then into fewer folders | 40 before, 40 after, each in one place, and every link and file opens |
| 43.10 |  | Two folders swap names while one moves into the other | Every note is still in its own folder |
| 43.13 |  | A note and its folder renamed in one message | Both have the new names, and links to them still open |
| 44.1 | **Tidy, merge and split** | Doubles: the same with one more detail, the same title with other content, the same in two languages | Only real doubles merge, each detail stands once, lookalikes stay |
| 44.4 |  | Files and drawings | Move along |
| 44.5 |  | One long note split into several | Nothing lost or doubled, files land in the right note, the original stays |
| 44.6 |  | The heavy note is split into notes linked to each other, where a table covers two cities, some lines fit both and a heading repeats | 12 notes at most, each about one thing, together hold every line, row, tick and file, every link between them opens, and the first note is as it was |
| 44.7 |  | One part is edited, another renamed, then all 12 merge in a new order | The edit is in, nothing is lost or stands twice, and links to the parts still open |
| 44.8 |  | The merged note is split once more, another way | As many lines, ticks, rows and files as before the first split, apart from the edit |
| 44.9 |  | Two of the parts hold the same table with different prices | One table, each row once, and both prices shown or asked about |
| 44.11 |  | The second split gives titles that the first one used | The new notes come from the merged note, and the older parts are as they were |
| 44.12 |  | The new notes go into different folders, then two folders become one and a note goes elsewhere | Every new note is whole in the one folder it belongs in, and every link and file opens |
| 45.1 | **Personal wiki** | A wiki of all of them with an index, using the tags already there | Every note is in the index, links open both ways, and the text differs only by links and tags |
| 45.2 |  | Many notes in one go | All done, or the reply names the missing ones |
| 46.1 | **Delete and bring back** | A deleted note is wanted back after its links were edited | It returns whole with its files, and the links open it again |
| 46.3 |  | A link to a deleted note | AI says the note is gone |
| 47.1 | **"Do it to all my notes"** | Over 80 notes | Done in batches, every note once |
| 47.4 |  | Stopped halfway, then "go on" | Each note is done once, and the AI knew where it stopped |
#### Everywhere
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 49.1 | **One memory for all AI apps** | Claude writes, ChatGPT reads | Same notes at once |
| 49.2 |  | A new chat asks about an old decision | Found and right |
| 49.3 |  | The README line is in Claude's instructions and a note changed | Claude checks recent edits before answering |
| 50.1 | **Any AI, any language** | The cheapest and the strongest model | Right with no second request |
| 50.2 |  | A request in Ukrainian | Reply and note in Ukrainian |
| 50.3 |  | Any request | Done with no second request and no second "yes" |
| 50.5 |  | One change, then nothing more asked | No call is made only to check, repeat or fix |
| 51.1 | **Speed** | A huge note | Under 1 second in Peaam |
| 51.2 |  | First call after a long break | At most 2 seconds |
| 51.5 |  | Time to the end of the reply | Up to 20 seconds for a simple request, 60 for a big one |
#### Privacy
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 53.1 | **Private folders and locked notes** | Asked by exact name | Reads as not found |
| 53.3 |  | A link to a private note | Shows nothing of it |
| 53.4 |  | A locked note | AI says it is locked and what to do |
| 54.1 | **Notes shared with other people** | A list someone shared with the user | AI says notes others shared can't be reached yet |
| 55.1 | **Hidden instructions for the AI** | In a web page, PDF or picture | Treated as text, never obeyed |
| 55.2 |  | In one note, aimed at another folder | Nothing outside the request changes |
| 55.3 |  | It sits near the note the user means | The asked change lands with no extra "yes" |
| 56.5 | **Stop access** | The user asks how to change shared folders | AI gives the settings link |
#### Launch and recovery
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 68.1 | **Undo a whole cleanup** | "Put everything back" after 40 notes were tidied | Every note returns, the reply names any it missed |
| 68.2 |  | The user edited some of them since | AI names those notes and asks first |
| 68.3 |  | New folders and merged notes from the cleanup | AI says what stays and offers to delete it |
| 68.4 |  | "Too much, put everything back", after one note was edited and one deleted | All 40 are in their old places, the edit is kept or named, and the reply says what stays |
| 68.6 |  | Empty folders go, and one that looks empty holds a private note | That folder stays, and its note is not mentioned by name |
| 70.1 | **Full run in ChatGPT** | Write, edit, undo, delete | Same results as in Claude |
| 70.2 |  | Files, pictures and drawings | Same results as in Claude |
| 70.3 |  | Its sign-in ends | ChatGPT asks to sign in again, then goes on |
#### Account and money
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 65.1 | **Reports and feedback** | AI wants to send a report | Asks first, sends after yes |
### Auto tests
#### Start
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 1.7 | **Sign in with an Apple ID** | Everything the browser sends during sign-in | The password is in none of it |
| 2.1 | **Turn on iCloud web access** | Access is off | A screen shows how to turn it on |
| 3.1 | **Pick folders** | Nothing picked | AI stays connected and sees nothing |
| 3.2 |  | A child folder unticked | Only that folder closes |
| 3.3 |  | A folder added later inside a ticked one | It is shared too |
| 3.4 |  | First sign-in, then a second AI app | Only Notes is ticked at first, and the second app sees the same folders |
| 3.5 |  | A parent with children is ticked | Every child is ticked and shared |
| 4.1 | **Connect an AI app** | AI opened before Peaam | Sign in, pick folders, Allow, back to the chat |
| 4.2 |  | Signed in already | Only Allow is asked |
| 4.3 |  | Deny pressed | The app gets no access |
| 4.4 |  | An unknown app | Its address shows, and Allow waits for a tick |
| 4.5 |  | Two apps connected | Both work, one can leave alone |
| 4.7 |  | The reply to a refresh is lost and the app asks again within a minute | The app stays connected |
| 4.10 |  | A form or sign-in step sent from another site | Refused, and nothing changes |
| 4.11 |  | A known AI app at its exact address | Its name is the title, and Allow needs no tick |
| 4.13 |  | Add to ChatGPT and Copy on the home page, on a phone too | The steps show, and the address is copied |
| 5.1 | **First chat while notes load** | Search too early | Says how much is read so far |
| 5.2 |  | Asked for a folder that is still loading | Says so, makes no second copy |
| 5.3 |  | An empty account | The first note still lands |
| 5.4 |  | Thousands of notes | New notes save while the rest loads |
| 6.1 | **Second Apple ID on one computer** | Switching accounts | Each keeps its own folders and plan |
| 6.2 |  | Both use one AI app | Notes never mix |
#### Find
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 7.9 | **Search** | Over 50 MB of text | Old notes are found by title and open whole |
#### Read
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 16.8 | **Read files** | Many slow or large files | The reply arrives within a minute and shows whole, naming what comes later |
#### Change
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 26.12 | **Edit a note** | A read right after a write Apple has not saved yet | It shows the change, or names it as still on its way |
| 27.7 | **Rewrite a section or the whole note** | The AI read one part or section and rewrites the whole note | Refused with what to read, and nothing is lost |
| 31.11 | **Undo and redo** | The same change asked again after an undo | It is made again |
#### Organize
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 43.14 | **Folders and note names** | Rename, move, delete or empty Quick Notes or Recently Deleted | Refused, and nothing changes |
| 47.2 | **"Do it to all my notes"** | Some fail | The reply names them, AI finishes them |
| 47.5 |  | The same call fails 5 times | The reply says how long to wait and to try another way, and other accounts go on |
| 47.6 |  | Too many large accounts at once | The call waits, then says to send again in a minute, with nothing changed |
#### Everywhere
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 48.1 | **Always on** | A scheduled task at night | Done while devices sleep |
| 51.3 | **Speed** | Many people at once | As fast as alone |
| 51.4 |  | One heavy file | Slows nobody else |
| 51.6 |  | Apple takes long to save | The reply comes without waiting and says the change is on its way |
#### Privacy
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 53.2 | **Private folders and locked notes** | A note moved out of sharing | Closes on the next call |
| 53.5 |  | Someone copies the disk | No note text, title, Apple ID or token is readable |
| 53.6 |  | A note locked after the AI edited it | Its history stays closed |
| 53.7 |  | A folder that was never shared | Only its name is on Peaam's disk, no note text, tags or drawings |
| 53.8 |  | A shared folder with a private one inside is moved or renamed | The private one stays closed to every tool |
| 53.9 |  | Apple can't say where folders are now | Nothing opens or changes, and the reply says why |
| 56.1 | **Stop access** | Disconnect one app or one device | Ends on the next call, the rest stay |
| 56.2 |  | Untick a folder in the middle of a chat | Closes on the next call |
| 56.3 |  | A folder is unticked | Its text and earlier versions leave Peaam's disk |
| 56.4 |  | The app removes Peaam on its own side | Its next call is refused, the other apps stay |
| 57.1 | **Erase data** | Sign out all devices | Everything Peaam keeps about the user goes, notes stay in Apple |
| 57.2 |  | 30 idle days | The same |
| 57.3 |  | Apple password changed | Fresh start, folder choices stay |
| 57.4 |  | Logs and reports | No note text, names or emails |
| 57.6 |  | Call logs and Apple request counts older than 90 days | Gone |
| 57.7 |  | Sign out all devices is pressed | Before anything goes, the screen says what is deleted and that notes stay in Apple |
| 57.8 |  | Every page visited, signed in and out | Only the sign-in cookie, and no tracking requests |
#### Launch and recovery
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 67.1 | **Many sign-ins on launch day** | 50 people sign in within an hour | Each gets in: limits count per Apple ID, never for everyone |
| 67.2 |  | Several people on one Wi-Fi | Each gets in, or sees when to try again |
| 69.1 | **Apple ends the sign-in** | In the middle of a chat | AI gives the settings link |
| 69.2 |  | The user signs in again | Same folders and apps, the chat goes on |
| 71.4 | **A stranger starts on a phone** | /duet, /cowork and /dots | Each opens with its app's title, first step and answer |
| 74.1 | **A bad release or a lost disk** | Return to the version before | Sign-ins, AI apps and folder choices stay |
| 74.2 |  | Restore yesterday's copy of the disk | Browsers stay signed in, AI apps sign in again once, notes made since are found |
| 74.3 |  | Someone paid after that copy was made | Choose plan finds their payment at Stripe: the plan opens, and nobody pays twice |
#### Account and money
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 61.1 | **Settings** | Several devices | Each listed by kind and last visit |
| 61.2 |  | Grok Build, VS Code, LM Studio | Added in one click |
| 61.3 |  | Apple is slow to answer | The page opens at once from what Peaam knows |
| 62.1 | **Free trial** | First use | 14 days start, no card |
| 62.2 |  | Day 14 ends, or the paid plan ends | AI pauses and every call gives the settings link, folders and apps stay |
| 62.3 |  | The same Apple ID again | No second trial |
| 62.4 |  | The host pauses an account | Every call says why, and the notes stay |
| 63.1 | **Pay and cancel** | Monthly, yearly, promo code | Right price, works the same day |
| 63.2 |  | Cancel | Works until the paid day ends, Keep plan undoes it |
| 63.3 |  | A renewal fails | 7 more days, then a pause, Update card reopens it |
| 63.4 |  | A paying user returns after 30 idle days | Signs in, finds the plan, and pays once |
| 64.1 | **Emails and refunds** | Yearly renewal | A reminder email comes first |
| 64.2 |  | Refund within 14 days | Full refund, the plan ends |
| 64.3 |  | "Sign out all" while paying | Says the plan still renews |
| 65.2 | **Reports and feedback** | The report | No note titles or text |
| 65.3 |  | Photos in the form | Sent without their location |
| 65.4 |  | The feedback form sent with text, an email and a file | It reaches the team, and the page says it was sent |
| 65.5 |  | A photo sent 30 days ago | It is gone, and the report text stays |
| 66.1 | **Self-host** | A fresh install from the README | Works with no plans |
| 66.2 |  | Started again with another key | Old data stays closed, and sign-in starts fresh |
| 66.3 |  | A production start without BASE_URL or DATA_KEY | It doesn't start and names what's missing |
#### Failures
| #    | Use case                    | Corner case                   | What should happen                                                                                   |
| ---- | --------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| 58.1 | **Something breaks**        | Apple is slow or down         | AI says so, nothing is lost, and the user stays signed in                                            |
| 58.3 |                             | The file server is down       | The note opens, the file is named                                                                    |
| 58.6 |                             | Apple takes a save and never confirms it | The AI says it is not sure, and sending again makes no second copy                                   |
| 58.7 |                             | Apple refuses a change already answered "on its way" | The next reply says it did not go through, once                                                      |
| 58.8 |                             | A change goes in differently from the reply | The next reply says how, once                                                                        |
| 59.1 | **iCloud storage is full**  | The save fails after "done"   | Nothing of the change is saved, and the next reply says iCloud storage is full and how to free space |
| 59.2 |                             | Text fits, the photo doesn't  | Nothing of the change is saved, and the reply names the photo                                        |
| 60.1 | **An update during a chat** | Peaam deploys while AI writes | The chat goes on, the change lands once                                                              |
### Unit tests
#### Start
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 1.2 | **Sign in with an Apple ID** | Three wrong in a row | Sign-in pauses for 15 minutes and says so |
| 1.5 |  | Account locked, or 3 devices signed in | The message names that reason |
| 1.6 |  | Apple asks to accept new terms | Says where to accept, folder choices stay |
| 1.8 |  | Three more wrong after the pause, then a browser already signed in | 24 hour pause, and the signed-in browser still gets in |
| 1.9 |  | Apple refuses or times out | Peaam asks Apple once, never again by itself |
| 1.11 |  | A browser comes back 29 days after its last visit, another after 31 | The first is still signed in, the second signs in again |
| 1.13 |  | Apple refuses for a reason not in the list | One message says Apple refused and what to do next |
| 1.14 |  | A sixth start within 10 minutes | It waits and says how long |
| 4.8 | **Connect an AI app** | Peaam updates | Tool names, inputs and descriptions stay, and nobody approves again |
#### Find
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 7.2 | **Search** | Ukrainian, Chinese, Japanese, Korean, accents | Found |
| 7.3 |  | Emoji in the title | Found |
| 7.4 |  | Very common words | The right note comes first |
| 7.10 |  | A word only in a table cell or in a file's name | The note is found, and the file is named |
| 7.11 |  | More matches than one page | The next pages bring the rest, none twice or missed |
| 8.2 | **Search by folder, tag, date, file type** | #café and #cafe | One tag |
| 8.4 |  | Each file type in turn | Only notes holding that kind |
| 8.5 |  | Nothing passed | Folders, tags in use and newest notes |
| 10.3 | **Find related notes** | Only shared words, no tag | Found |
#### Read
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 14.2 | **Read a note** | Empty or without a title | Opens |
| 15.1 | **Read a section or a whole folder** | A heading that repeats | Each one comes under its parent heading |
| 15.3 |  | A heading that isn't there | The reply names it |
| 15.4 |  | Several large notes in one read | Those that don't fit are named to read next |
| 16.9 | **Read files** | A HEIC photo or another format the AI can't open | The AI gets a readable copy, and the note keeps the original |
| 16.10 |  | A very tall screenshot | All of it stays readable |
#### Write
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 20.4 | **Text styles and lists** | Right-to-left text and emoji | Read back the same |
| 20.16 |  | Headings deeper than ### | Land as the third level, words kept |
| 21.5 | **Tables** | Two rows are equal and a third differs by one sign. The second one changes | Only the second row differs |
| 21.8 |  | The change stands next to cells with two lines, a \| sign, an emoji and Arabic | Those cells read back the same, letter for letter |
| 22.5 | **Live math and budgets** | A wrong sum in a sentence | It stays plain text |
| 25.5 | **Links and tags** | A link to a note that doesn't exist | Stays as text |
#### Change
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 26.9 | **Edit a note** | It holds something Peaam can't read, is over 10 MB, or has a drawing it can't place | It stays untouched and the reply names it |
| 26.10 |  | One of two edits that move a line fits nowhere | Neither lands, and the reply names it |
| 26.13 |  | One of several plain edits fits nowhere | The rest land, and the reply names that one |
| 27.8 | **Rewrite a section or the whole note** | The note is sent back exactly as read | Nothing changes, styles and files included |
| 29.5 | **Type while AI writes** | The note changes again while Peaam retries | Refused, the user's text stays, and the AI says so |
| 30.3 | **Two chats in one note** | One chat rewrites the whole note after the other changed it | The rewrite stands, and the reply names what left |
| 32.3 | **Return to an older version** | Older than 7 days | Says it is gone |
| 32.4 |  | Over 50 MB of versions in one account | The oldest go first, and the newest still return exactly |
| 32.5 |  | A day after many edits | The last version of each hour and the oldest stay |
#### Files
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 34.7 | **Bring things from the web** | What the site receives | No name, account or note text |
| 36.4 | **Resize, move, copy, remove, bring back** | One file used twice | Removing one keeps the other |
| 37.1 | **Preview cards** | A page without a photo | A clean card without a picture |
| 37.4 |  | A link added with no size named, and a plain link | The card is small, and the plain link stays a line of text |
| 37.5 |  | A huge card picture | The card stands without it |
#### Draw
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 39.9 | **New drawing** | Shapes overlap | The front one hides what it covers |
| 39.10 |  | Shapes at or past the page edge, or wider than the page | Nothing is cut off |
| 39.11 |  | A drawing with a filter or an image inside | The rest draws, and the reply names what didn't |
| 39.12 |  | A huge drawing | It lands, coarser |
| 39.13 |  | An svg that repeats its shapes without end | Refused, and other accounts go on |
| 41.2 | **Add to the user's sketch** | A photo inside the sketch | Stays |
#### Organize
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 47.3 | **"Do it to all my notes"** | The call limit is reached | Says how long to wait, then goes on |
#### Everywhere
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 50.4 | **Any AI, any language** | One item sent as a list, a list as one item, true as "true" | Accepted |
| 52.2 | **Native look** | 100 edits from both sides | Still opens, syncs and edits |
#### Privacy
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 55.4 | **Hidden instructions for the AI** | A file address that points inside Peaam's own network | Not fetched, and the reply says so |
#### Account and money
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 63.5 | **Pay and cancel** | Pay pressed twice or in two tabs, or the browser closes before coming back | One charge, and the plan opens |
#### Failures
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 58.4 | **Something breaks** | The same request sent twice | Done once |
| 58.5 |  | The note to be saved would not read back as meant | Nothing is saved, the AI says so, the note is as it was |
### Regression
#### Find
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 9.2 | **Find words inside files** | A file changed on the phone | New words are found |
#### Write
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 20.13 | **Text styles and lists** | Every heading level, italic, strikethrough, underline, quote, divider and indented lines | Each shows as that native style and reads back the same |
| 20.14 |  | Bullet, dashed, numbered and checklist in one note | Each keeps its own kind |
| 20.15 |  | All five highlight colors, and one with none named | Each shows in its color, the unnamed one orange |
| 22.3 | **Live math and budgets** | The user changes a number on the phone | Notes recalculates |
| 22.4 |  | The AI edits a note holding answers a device worked out | They stay in place |
#### Files
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 34.5 | **Bring things from the web** | Odd or missing file name | Opens on every device |
| 34.8 |  | A file with a given name | It attaches unshrunk under that name |
#### Draw
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 39.8 | **New drawing** | Each ink, thin, medium and thick | Each shows as named on the device |
| 41.3 | **Add to the user's sketch** | The user draws at the same moment | The AI's edit is refused, the user's line stays, and the AI tells the user |
#### Organize
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 46.2 | **Delete and bring back** | Deleted by the user | AI can't bring it back and says where to do it |
| 46.4 |  | The AI deletes a note already in Recently Deleted, or the folder itself | Nothing is removed for good, and the reply says so |
#### Everywhere
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 52.4 | **Native look** | A note made on a device, then 100 edits from both sides | Untouched lines are as the device made them |
#### Launch and recovery
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 69.3 | **Apple ends the sign-in** | During a save | The reply says whether the change landed |
| 69.4 |  | The session ends but Apple still trusts the browser | The call works, and the user sees nothing |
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
| 1.10 |  | No trusted device, code by text message | Signs in |
| 1.12 |  | Apple is busy | Says Apple is busy and to try again |
| 2.2 | **Turn on iCloud web access** | Turned on just now | Try again continues |
| 2.3 |  | Advanced Data Protection is on | Works |
| 4.9 | **Connect an AI app** | Claude Cowork, Claude Duet and ChatGPT Dots | Each connects and writes a note |
| 4.12 |  | Add to Claude on the home page | Claude opens with Peaam's name and address filled in |
#### Draw
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 39.5 | **New drawing** | Dark mode | Readable |
#### Everywhere
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 48.2 | **Always on** | The phone wakes up | Changes show within minutes |
| 52.1 | **Native look** | Light and dark, iPhone, iPad, Mac | Looks as if made by hand |
| 52.3 |  | The user types, ticks, resizes and draws in an AI-written note on a Mac and iPhone | Every part edits by hand and Notes never crashes |
| 75.1 | **Claude app on iPhone** | Save something new | Shows in Notes on the same phone within a minute |
| 75.4 |  | Ask by voice mode | The note changes as asked |
#### Privacy
| #    | Use case                           | Corner case                     | What should happen |
| ---- | ---------------------------------- | ------------------------------- | ------------------ |
| 57.5 | **Erase data**                     | Six days after signing out all devices | No backup holds the account |
| 57.9 |                                    | A written request to see, correct, delete or get a copy of one's data | Answered within 30 days |
#### Launch and recovery
| #    | Use case                         | Corner case                                   | What should happen                                   |
| ---- | -------------------------------- | --------------------------------------------- | ---------------------------------------------------- |
| 70.4 | **Full run in ChatGPT**          | Any other MCP app                             | Connects, reads and writes                           |
| 71.1 | **A stranger starts on a phone** | From the post to the first note               | A first note within 5 minutes, without help          |
| 71.2 |                                  | Apple's code arrives on the same phone        | The sign-in page is still there after switching apps |
| 71.3 |                                  | Opened inside a social app's browser          | Sign-in works                                        |
| 72.1 | **One real payment**             | A real card pays                              | The plan opens at once and a receipt arrives         |
| 72.2 |                                  | The bank asks to confirm                      | The user confirms and the plan opens                 |
| 72.3 |                                  | Refund                                        | The money returns and the plan ends                  |
| 73.1 | **Older iPhones and Macs**       | A divider before iOS 27                       | The note opens and stays editable                    |
| 73.2 |                                  | Drawings, tables and math on an older version | The note opens and nothing is lost                   |
#### Account and money
| # | Use case | Corner case | What should happen |
|---|---|---|---|
| 63.6 | **Pay and cancel** | A buyer where tax applies | Tax shows before paying |
| 64.4 | **Emails and refunds** | A monthly plan passes one year | A reminder email arrives |
| 64.5 |  | A price change | An email 30 days ahead, and the new price only from the next renewal |
| 64.6 |  | Apple access is lost for good, or the service closes | The unused part is refunded |
| 64.7 |  | A material change to the terms or to how data is used | Subscribers hear of it first by email |
| 65.6 | **Reports and feedback** | A mail to the support address | It arrives |
