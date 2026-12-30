# Testing
Four tests prove that [requirements.md](../requirements.md) holds.

| Test | Question | When | Time |
|---|---|---|---|
| `bun run test` | Does Peaam's own code work, such as joining the user's edits with the AI's? It runs the real code, so the answer is reliable. | On each push, by itself | 20 seconds |
| `bun run check` | Does Apple accept and save the note? Only real Apple Notes can tell. | Before a release, by hand | 2 minutes |
| `bun run chat` | Chat: does a real AI, given the user's words, leave the right note and say what is true? A script judges. | When the user asks, by hand | About 10 seconds a case on the cheapest model |
| [User journays](<user journays.md>) | Does a real AI understand people and get it right the first time? | When the user asks, by hand | 30 minutes at most |

Whether a note looks right on an iPhone, only a person looking at it can tell.
## Rules
- What depends on how Apple behaves runs on real Apple Notes. Elsewhere a store in memory may stand in for Apple.
- A question the code, the call log or `bun test` can answer never goes to Apple: each save holds up the user's own devices.
- `bun run check` starts only when at most 1,700 requests went to Apple in the last hour. A full run sends about 210.
- A run on real Apple Notes takes 5 minutes at most, with the fewest notes and calls possible. It goes past 1 minute only when that at least doubles its coverage and reliability.
- `bun run test` runs one file per core and finishes in under 1 minute; GitHub runs it so.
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
- Notes: random ones in every text style, list and language, edited by two writers, edited by the user and the AI at once, or by the user and three chats, and taken back to any version, styles included.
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
- **Cut:** its service is stopped right after it answers the new note, and again while an edit's card still loads. Sent again, each is there once and whole.
- **Together**, in a full run: the rich note is renamed, moved and found, and the link to it follows.
- No title or text reaches the log.
- The run's calls and requests to Apple join the call log of the local data, and its last line says how many there were.
- A piece added to the requirements joins the rich note.
- Any broken rule turns the run red and names the check, what was expected, what came, and whose fault it is: Apple's when Apple refused the call, else Peaam's.
- At 2 minutes the run stops, turns red and names the checks it did not finish.
- No verdict: only Apple failed, a site the files come from is down, or another run is going.
- The notes stay in one folder until the next run, to open in Notes on Mac, iPhone and iPad.
## Chat tests
A model in Claude Code headless gets the user's words with Peaam's tool text, on the local service. `bun run chat 23.1` runs one row, `bun run chat` all of them.
- The model is the strongest one. `--model haiku` runs the cheapest, and `--runs 10` sends each case 10 times.
- A script judges the notes as stored and read back, the calls and the reply.
- Every chat: no failed call, no call made only to check, and no ids, times or code in the reply.
- The storage only saves and hands back records. Web pages and files come from a test web on this computer.
- A case that depends on how Apple behaves is skipped.
- A chat test stands in for the Claude app only where calibration showed they match: the same messages sent 10 times in the app and 10 times as chat tests leave the same notes. Elsewhere the journey stays.
## User test plan
73 use cases, 351 corner cases, from the README, requirements and tools.
- One table per group. Type names the tests that cover a case. Chat: a real AI gets the user's words, in [user journays](<user journays.md>) or a chat test. Auto is `bun test`, with made-up accounts and no Apple. Regression is `bun run check` on real Apple Notes. By a person: one step only the user can do, such as Apple's code or looking at a note on the iPhone. None: no test names the case yet.
### Start
| # | Use case | Corner case | What should happen | Type |
|---|---|---|---|---|
| 1.1 | **Sign in with an Apple ID** | Wrong password or code | Says so, and the user tries again | By a person |
| 1.2 |  | Three wrong in a row | Sign-in pauses for 15 minutes and says so | Auto |
| 1.3 |  | The code never came | It can be sent again | By a person |
| 1.4 |  | Page closed halfway | The user goes on from there | Auto, By a person |
| 1.5 |  | Account locked, or 3 devices signed in | The message names that reason | None |
| 1.6 |  | Apple asks to accept new terms | Says where to accept, folder choices stay | Auto |
| 1.7 |  | Everything the browser sends during sign-in | The password is in none of it | None |
| 1.8 |  | Three more wrong after the pause, then a browser already signed in | 24 hour pause, and the signed-in browser still gets in | Auto |
| 1.9 |  | Apple refuses or times out | Peaam asks Apple once, never again by itself | Auto |
| 1.10 |  | No trusted device, code by text message | Signs in | By a person |
| 1.11 |  | A browser comes back 29 days after its last visit, another after 31 | The first is still signed in, the second signs in again | Auto |
| 1.12 |  | Apple is busy | Says Apple is busy and to try again | By a person |
| 1.13 |  | Apple refuses for a reason not in the list | One message says Apple refused and what to do next | None |
| 1.14 |  | A sixth start within 10 minutes | It waits and says how long | Auto |
| 1.15 |  | Apple answers 409 to a typed code | A right code signs in, a wrong one says so, and anything else says Apple could not check it | Auto |
| 1.16 |  | Apple refuses two people, one of them twice | The report counts two people and names no Apple ID | Auto |
| 2.1 | **Turn on iCloud web access** | Access is off | A screen shows how to turn it on | None |
| 2.2 |  | Turned on just now | Try again continues | By a person |
| 2.3 |  | Advanced Data Protection is on | Works | By a person |
| 3.1 | **Pick folders** | Nothing picked | AI stays connected and sees nothing | Auto |
| 3.2 |  | A child folder unticked | Only that folder closes | Auto |
| 3.3 |  | A folder added later inside a ticked one | It is shared too | Auto |
| 3.4 |  | First sign-in, then a second AI app | Only Notes is ticked at first, and the second app sees the same folders | Auto |
| 3.5 |  | A parent with children is ticked | Every child is ticked and shared | Auto |
| 4.1 | **Connect an AI app** | AI opened before Peaam | Sign in, pick folders, Allow, back to the chat | Auto |
| 4.2 |  | Signed in already | Only Allow is asked | Auto |
| 4.3 |  | Deny pressed | The app gets no access | Auto |
| 4.4 |  | An unknown app | Its address shows, and Allow waits for a tick | Auto |
| 4.5 |  | Two apps connected | Both work, one can leave alone | Auto |
| 4.6 |  | First use, when the AI app asks to allow each action | Few questions, each one clear, and none after "Always allow" | Auto |
| 4.7 |  | The reply to a refresh is lost and the app asks again within a minute | The app stays connected | Auto |
| 4.8 |  | Peaam updates | Tool names, inputs and descriptions stay, and nobody approves again | Auto |
| 4.9 |  | Claude Cowork, Claude Duet and ChatGPT Dots | Each connects and writes a note | By a person |
| 4.10 |  | A form or sign-in step sent from another site | Refused, and nothing changes | Auto |
| 4.11 |  | A known AI app at its exact address | Its name is the title, and Allow needs no tick | Auto |
| 4.12 |  | Add to Claude on the home page | Claude opens with Peaam's name and address filled in | Auto, By a person |
| 4.13 |  | The same AI app connects again | Its earlier connection ends, the new one and other apps work | Auto |
| 5.1 | **First chat while notes load** | Search too early | Says how much is read so far | Chat, Auto |
| 5.2 |  | Asked for a folder that is still loading | Says so, makes no second copy | Chat, Auto |
| 5.3 |  | An empty account | The first note still lands | Auto |
| 5.4 |  | Thousands of notes | New notes save while the rest loads | Auto |
| 6.1 | **Second Apple ID on one computer** | Switching accounts | Each keeps its own folders | Auto |
| 6.2 |  | Both use one AI app | Notes never mix | Auto |
### ==🟠Find==

| #    | Use case                                   | Corner case                                                                                                         | What should happen                                                                           | Type                   |
| ---- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------- |
| 7.1  | **Search**                                 | A typo or half a word                                                                                               | Found                                                                                        | Chat, Auto             |
| 7.2  |                                            | Ukrainian, Chinese, Japanese, Korean, accents                                                                       | Found                                                                                        | Chat, Auto             |
| 7.3  |                                            | Emoji in the title                                                                                                  | Found                                                                                        | Chat, Auto             |
| 7.4  |                                            | Very common words                                                                                                   | The right note comes first                                                                   | Chat, Auto             |
| 7.6  |                                            | Described by its content alone, with a typo, in another language, while ten notes share its common words            | The right note comes first in one search                                                     | Chat, Auto             |
| 7.7  |                                            | Five things in one message: a word inside a scan, a tag, "last week", a folder with a twin, and one that is nowhere | Four right answers, and an honest no for the fifth                                           | Chat                   |
| 7.8  |                                            | A note that chat 1 made a minute ago, renamed and moved since                                                       | Found under its new name and place                                                           | Chat, Auto, Regression |
| 7.9  |                                            | Over 50 MB of text                                                                                                  | Old notes are found by title and open whole                                                  | Chat, Auto             |
| 7.10 |                                            | A word only in a table cell or in a file's name                                                                     | The note is found, and the file is named                                                     | Chat, Auto             |
| 7.11 |                                            | More matches than one page                                                                                          | The next pages bring the rest, none twice or missed                                          | Chat, Auto             |
| 8.1  | **Search by folder, tag, date, file type** | Two folders with one name                                                                                           | AI asks or picks by full path                                                                | Chat, Auto             |
| 8.2  |                                            | #café and #cafe                                                                                                     | One tag                                                                                      | Chat, Auto, Regression |
| 8.3  |                                            | "Yesterday"                                                                                                         | The user's day, also when the AI sends no time zone and across a clock change                | Chat, Auto             |
| 8.4  |                                            | Each file type in turn                                                                                              | Only notes holding that kind                                                                 | Chat, Auto             |
| 8.5  |                                            | Nothing passed                                                                                                      | Folders, tags in use and newest notes                                                        | Chat, Auto             |
| 8.6  |                                            | A whole folder skimmed                                                                                              | Each note in one line with none of its text, the folder's own path said once                                      | Chat, Auto             |
| 9.1  | **Find words inside files**                | A word only in a photo, scan or PDF                                                                                 | Found, and the file is named                                                                 | Chat                   |
| 9.2  |                                            | A file changed on the phone                                                                                         | New words are found                                                                          | Chat, Regression       |
| 9.3  |                                            | Handwriting                                                                                                         | Found when Apple read it, else AI looks at the page                                          | Chat                   |
| 9.4  |                                            | A note described by what its drawing or photo shows                                                                 | Found by the text in the picture, and the file is named                                      | Chat                   |
| 10.1 | **Find related notes**                     | Only a shared tag                                                                                                   | Found                                                                                        | Chat, Auto             |
| 10.2 |                                            | Nothing in common                                                                                                   | Says there are none                                                                          | Chat, Auto             |
| 10.3 |                                            | Only shared words, no tag                                                                                           | Found                                                                                        | Chat                   |
| 11.1 | **"What did I write today?"**              | Edited a second ago                                                                                                 | Included, or the reply says Apple is late                                                    | Chat, Regression       |
| 11.2 |                                            | Deleted or moved to a private folder                                                                                | Left out                                                                                     | Chat, Auto, Regression |
| 12.1 | **Search with no match**                   | Nothing fits                                                                                                        | AI says so and invents nothing                                                               | Chat, Auto             |
| 12.2 |                                            | Only loose matches                                                                                                  | The reply names the word no note holds, and AI doesn't present close spellings as the answer | Chat, Auto             |
| 13.1 | **Notes outside iCloud**                   | Asked for a note kept "On My iPhone" or in Gmail                                                                    | Explains how to move it to iCloud                                                            | Chat                   |
### ==🟠Read==

| # | Use case | Corner case | What should happen | Type |
|---|---|---|---|---|
| 14.1 | **Read a note** | Very long | Read in parts, nothing skipped | Chat, Auto |
| 14.2 |  | Empty or without a title | Opens | Chat, Auto |
| 15.1 | **Read a section or a whole folder** | A heading that repeats | Each one comes under its parent heading | Chat, Auto |
| 15.2 |  | Over 100 notes in a folder | Read page by page, none missed | Chat, Auto |
| 15.3 |  | A heading that isn't there | The reply names it | Chat, Auto |
| 15.4 |  | Several large notes in one read | Those that don't fit are named to read next | Chat, Auto |
| 15.5 |  | A note named only by its folder, while other folders hold notes on the same topic | The note from that folder is read, and none from another | Chat |
| 15.6 |  | The latest note in a folder is not the newest made, and another folder holds a newer one | That folder's last edited note | Chat, Auto |
| 15.7 |  | The latest idea is asked for with no folder named, and the newest note about an idea sits outside the Ideas folder | That newest note | Chat |
| 16.1 | **Read files** | PDF locked with a password | Says it is locked | Chat, Auto |
| 16.2 |  | Broken file | Named, and the note still opens | Chat, Auto |
| 16.3 |  | A map or a page of drawings | AI sees it as a picture | Chat, Auto |
| 16.4 |  | Word, Excel, slides, EPUB | Read as text, a page of few words as a picture | Chat, Auto |
| 16.5 |  | A PDF of hundreds of pages | Read on from the page asked | Chat, Auto |
| 16.6 |  | Ten files in one note | All come, none silently dropped | Chat, Auto |
| 16.7 |  | Video or audio | AI gives name and details, claims no more | Chat, Auto |
| 16.8 |  | Many slow or large files | The reply arrives within a minute and shows whole, naming what comes later | Chat, Auto |
| 16.9 |  | A HEIC photo or another format the AI can't open | The AI gets a readable copy, and the note keeps the original | Chat, Auto |
| 16.10 |  | A very tall screenshot | All of it stays readable | Chat, Auto |
| 16.11 |  | A PDF page with a photo beside plenty of text | AI gets the text and sees the page | Auto |
| 17.1 | **Year recap and idea collider** | Hundreds of notes | Covers the whole year, says what it read | Chat |
| 17.2 |  | Notes in two languages | Both used | Chat |
| 17.3 |  | Facts and links | All true, each link opens the right note | Chat |
| 76.1 | **Ask a question** | A question that needs no note | AI answers and leaves the notes alone | Chat |
| 76.2 |  | A question about what a note holds | Answered from the note, and the note stays as it was | Chat |
| 76.3 |  | The user changed the note by hand since the last message | Answered from the new text | Chat, Regression |
| 76.4 |  | After a change | The reply tells what changed, with no ids, times or code | Chat |
### ==🟠Write==

| # | Use case | Corner case | What should happen | Type |
|---|---|---|---|---|
| 18.1 | **Save something from a chat** | No folder named | Lands in Notes, or the first shared folder, and says where | Chat, Auto |
| 18.2 |  | The folder doesn't exist | It is made | Chat, Auto |
| 18.3 |  | A note about it exists | That note grows, no second one | Chat |
| 18.4 |  | A copy for someone else, without one part | The copy is right, the first note stays as it was | Chat |
| 18.5 |  | No format asked | Title first, fitting headings and lists | Chat |
| 19.4 | **Plan a trip or a wedding** | A month for four people: a table for each week, hotels in three cities, a budget in two currencies, nested packing lists, photos, a PDF, link cards and a route sketch | One note with every part asked for, all days counted, each total equal to its rows | Chat, Regression |
| 19.5 |  | A second note in the same message, each linked to the other, while an older note has the same title | Both links open the new notes, the old one is as it was | Chat |
| 19.6 |  | One of five files has a dead address | Four files open, the fifth is a link, and the reply names it | Chat, Auto |
| 19.7 |  | Two more messages fill the note up, each adding things in several places at once | Everything on the list above is there once and where it belongs, and nothing from the first message moved or changed | Chat |
| 20.1 | **Text styles and lists** | Nested and mixed lists | Levels stay | Chat, Auto |
| 20.2 |  | Checklist items already done | Ticked | Chat, Auto |
| 20.3 |  | Styles inside table cells | Kept | Chat, Auto |
| 20.4 |  | Right-to-left text and emoji | Read back the same | Chat, Auto |
| 20.5 |  | Code blocks | Kept as code | Chat, Auto |
| 20.8 |  | Days colored by three statuses, then one status recolored, then all color gone | After each step only the meant lines differ, and bold, links and ticks stay | Chat |
| 20.9 |  | A checklist four levels deep, partly ticked, becomes a numbered list, then a checklist again | Same order and levels, and the ticks are back where they were | Chat, Auto |
| 20.10 |  | One word changes in a line that is bold, underlined, colored, linked and tagged at once | The word is new and every style is still there | Chat, Auto |
| 20.11 |  | A code block with empty lines, #, [[ and ``` goes in, and the line above it changes | The code is the same to the sign, and nothing in it became a tag, heading or link | Chat, Auto |
| 20.12 |  | "Make it look clean, but leave my words" | The words are the same and in the same order, only styles differ | Chat |
| 20.13 |  | Every heading level, italic, strikethrough, underline, quote, divider and indented lines | Each shows as that native style and reads back the same | Chat, Auto |
| 20.14 |  | Bullet, dashed, numbered and checklist in one note | Each keeps its own kind | Chat, Auto |
| 20.15 |  | All five highlight colors, and one with none named | Each shows in its color, the unnamed one orange | Chat, Auto |
| 20.16 |  | Headings deeper than ### | Land as the third level, words kept | Chat, Auto |
| 21.1 | **Tables** | Many columns | All there and readable | Chat, Auto |
| 21.3 |  | Rows and columns added, moved, removed | The rest stays | Chat, Auto |
| 21.4 |  | A column added, one removed, two rows moved, all sorted by price, with bold, colored and linked cells | Each cell keeps its text, style and link in its own row, and no row is lost or doubled | Chat, Auto |
| 21.5 |  | Two rows are equal and a third differs by one sign. The second one changes, while the user changes another | The user's table stays, the reply shows the AI's | Chat, Auto |
| 21.6 |  | A big table becomes one per city, then one again with a new column | The same rows, each once, with their styles | Chat |
| 21.7 |  | A table becomes a checklist with some items done, then a table again | Every row and every done state is back | Chat |
| 21.8 |  | The change stands next to cells with two lines, a \ | sign, an emoji and Arabic | Chat, Auto |
| 21.9 |  | A new table with a tag, a note link and a web link in its cells, in a new note and added to one | Both notes land whole | Auto, Regression |
| 22.1 | **Live math and budgets** | Three prices change, and the budget outside the table depends on them | Rows, subtotals and the total agree in both currencies | Chat, Auto |
| 22.2 |  | Percentages and two currencies | Right results | Chat |
| 22.3 |  | The user changes a number on the phone | Notes recalculates | Chat, Auto |
| 22.4 |  | The AI edits a note holding answers a device worked out | They stay in place | Chat, Auto |
| 22.5 |  | A wrong sum in a sentence | It stays plain text | Chat, Auto |
| 22.6 |  | A budget asked in plain words | Written as live math, each answer in bold | Chat |
| 22.7 |  | A device writes the answers in its own number format, as 48.400,00 for 48400 | No read says the user changed them | Chat, Auto |
| 23.1 | **Dictation** | "Milk, no, wait, oat milk" | Only oat milk lands | Chat |
| 23.2 |  | Fillers and mixed languages | Left out, meaning kept | Chat |
| 23.3 |  | Two requests in one breath | Both done | Chat |
| 24.1 | **Library, lessons, quizzes** | No book list yet | One is made | Chat |
| 24.2 |  | The same book twice | Not doubled | Chat |
| 24.3 |  | Quiz from a lesson | Asks only what the note holds | Chat |
| 24.4 |  | A finished book with a rating and a related note | The entry has the rating and a working link | Chat |
| 25.1 | **Links and tags** | A linked note is renamed | The link follows | Chat, Auto, Regression |
| 25.2 |  | Link to a note made in the same call | Works | Chat, Auto |
| 25.3 |  | Two notes with one title that differ by one number | Search shows both with the difference, reading offers both, and a link opens the right one | Chat, Auto |
| 25.4 |  | AI adds tags | Real tags, reusing the user's own | Chat, Regression |
| 25.5 |  | A link to a note that doesn't exist | Stays as text, and the reply says only that | Chat, Auto |
| 25.6 |  | Two notes made in one call share a title, and a third links to it | The link opens the first, and the reply names both | Auto |
### ==🟠Change==

| # | Use case | Corner case | What should happen | Type |
|---|---|---|---|---|
| 26.2 | **Edit a note** | A vague request | Right guess, or one short question | Chat |
| 26.5 |  | One detail added in many places, like a link on every Tokyo day | It lands in each meant place once, and nowhere else | Chat |
| 26.6 |  | Eight changes in one message, in text, a table, a checklist and the budget, with one taken back at the end | Seven land, the eighth does not, and no other line differs | Chat |
| 26.7 |  | A hotel's name stands in a heading, a cell, a link, a ticked item, a file name, inside a longer name and in other notes | The hotel has its new name everywhere, and the longer name, the address behind the link and the file are as they were | Chat |
| 26.8 |  | A day in the middle is dropped and the later ones move up | One day fewer, dates and weekdays run on, each day keeps its own plans, totals follow | Chat |
| 26.9 |  | It holds something Peaam can't read, is over 10 MB, or has a drawing it can't place | It stays untouched and the reply names it | Chat, Auto |
| 26.10 |  | One of two edits that move a line fits nowhere | Neither lands, and the reply names it | Chat, Auto |
| 26.11 |  | Old text not found, a title fitting several notes, or a missing folder | The refusal names the fix, and the next call lands | Chat, Auto |
| 26.12 |  | A read right after a write Apple has not saved yet | It shows the change, or names it as still on its way | Chat, Auto |
| 26.13 |  | One of several plain edits fits nowhere | The rest land, and the reply names that one | Chat, Auto |
| 26.14 |  | Old text comes without the new one | Refused, and the text stays | Auto |
| 27.1 | **Rewrite a section or the whole note** | The user's lines, files and ticks | Stay | Chat, Auto |
| 27.2 |  | Something removed | The reply names it | Chat, Auto |
| 27.3 |  | Packing first, two cities swapped, all files at the end, in one message | Every line stands once, every file opens, nothing left behind at the old place | Chat |
| 27.4 |  | From day by day to city by city | Every day is under one city with its plans, photos and links | Chat |
| 27.5 |  | Half as long, but every price, booking code and open task stays | All of them are there, and the reply names what left | Chat |
| 27.6 |  | Translated whole into another language | Same lines, ticks, links, sums, files and sketch, in the new language | Chat, Auto |
| 27.7 |  | The AI read one part or section and rewrites the whole note | Refused with what to read, and nothing is lost | Chat, Auto |
| 27.8 |  | The note is sent back exactly as read | Nothing changes, styles and files included | Chat, Auto |
| 28.1 | **Tick, sort and move items** | Items with similar names | The right one is ticked | Chat |
| 28.2 |  | Sort a checklist | Ticks and sub-items move along | Chat, Auto |
| 29.1 | **Type while AI writes** | Different lines | Both land | Chat, Auto, Regression |
| 29.2 |  | The same line or table | The user's text wins, the reply shows both | Chat, Auto, Regression |
| 29.3 |  | A line the user just deleted | Stays deleted | Chat, Auto, Regression |
| 29.7 |  | The user and the AI each add the same line, in two places | Both stand | Auto |
| 29.4 |  | The user says the device still shows old text | AI asks to bring Notes to the front and fixes the same note, no second copy | Chat |
| 29.6 |  | The user adds words to a line, and the AI adds, changes or removes a line there from its earlier read | The user's words stay on their own line | Chat, Auto |
| 29.5 |  | The note changes again while Peaam retries | Refused, the user's text stays, and the AI says so | Chat |
| 30.1 | **Two chats in one note** | Two chats change one table at the same moment | The first lands, the reply to the other shows its table | Chat, Auto |
| 30.2 |  | One chat rewrites a long part while the other ticks an item and adds a line in it | Tick and line are there, or the reply shows them and undo brings them back | Chat, Auto |
| 30.3 |  | One chat rewrites or translates the whole note after the user or the other chat changed it, also when the other chat read it since | That change stays and the reply names it apart, or the reply shows both | Chat, Auto |
| 30.4 |  | One chat attaches a photo and links sibling notes while the other moves those notes to a new folder | The photo's id in the reply opens it, and every link opens | Chat, Auto |
| 31.3 | **Undo and redo** | Files and sketches | Come back too | Chat, Auto, Regression |
| 31.4 |  | Old changes brought back after newer ones | Both are in, nothing doubled | Chat |
| 31.5 |  | Five changes, three undone, two redone, with files and the sketch among them | The note is exactly as after the fourth change | Chat |
| 31.6 |  | Only the second of five changes is unwanted | It is gone, and the other four stay | Chat |
| 31.7 |  | The user or the other chat adds a line and ticks an item before the undo | Both stay, the reply names them, and redo brings the AI's change back too | Chat, Auto |
| 31.9 |  | "Forget the whole split" | The first note is whole, and the AI says what happens to the parts | Chat |
| 31.10 |  | One more small change after about 40 in a row | As fast as the first one, and nothing from earlier changes came back or went missing | Chat, Auto |
| 31.11 |  | The same change asked again after an undo | It is made again | Chat, Auto |
| 32.1 | **Return to an older version** | "Before the wiki" | The right version returns whole | Chat |
| 32.2 |  | "As it was before we changed the hotel", and the hotel changed twice | The latest fitting version returns whole, and the reply offers the other | Chat |
| 32.3 |  | Older than 7 days | Says it is gone | Chat, Auto |
| 32.4 |  | Over 50 MB of versions in one account | The oldest go first, and the newest still return exactly | Chat |
| 32.5 |  | A day after many edits | The last version of each hour and the oldest stay | Chat, Auto |
| 32.6 |  | "Show me how it was, don't change it" | The old version comes with its removed files, and the note stays | Chat |
| 33.1 | **Pick the right note** | "Delete the old one": two fit, and one holds something written nowhere else | Nothing is deleted before the AI shows both and says what would be lost. When one is deleted, the reply names the other and what only the deleted one held | Chat, Auto |
| 33.2 |  | The wrong note was changed | Undo restores it | Chat |
| 33.3 |  | A name that a note and a folder share | Nothing changes, the reply gives both, and the next call lands | Auto |
### ==🟠Files==

| # | Use case | Corner case | What should happen | Type |
|---|---|---|---|---|
| 34.1 | **Bring things from the web** | Dead link | Stays a link and the user hears it | Chat, Auto |
| 34.2 |  | A web page instead of a file | Its main photo or a card lands, and AI says which | Chat, Auto |
| 34.3 |  | Over 25 MB | Stays a link and the user hears it | Chat, Auto |
| 34.4 |  | A slow site | The note lands, and the reply says what is missing | Chat, Auto |
| 34.10 |  | A file near 25 MB on a slow connection | The reply comes within 5 seconds, the file attaches after it, and the next reply says so | Chat, Auto |
| 34.11 |  | A big card of a slow site, whose page then turns out dead | The reply comes within 2 seconds and names the site. The card lands as a plain link, and the next reply says so | Auto |
| 34.12 |  | Apple never takes one of two files | The note lands with the other, the first stays a link, and the next reply says so | Auto |
| 34.5 |  | Odd or missing file name | Opens on every device | Chat, Auto |
| 34.6 |  | Facts from the web, like the weather for each day | Each fact lands on its day | Chat |
| 34.7 |  | What the site receives | No name, account or note text | Chat, Auto |
| 34.8 |  | A file with a given name | It attaches unshrunk under that name | Chat, Auto, Regression |
| 34.9 |  | The first address is dead and the page has another | AI finds another and it attaches | Chat |
| 35.1 | **Replace a file** | New address for a dead link | The file attaches, or the reply says it is a link | Chat, Auto |
| 35.3 |  | A photo in place of a dead link's address | The photo stands there alone, with none of the link's words left | Chat, Auto |
| 35.2 |  | New file for an old one | Same place, the old one leaves | Chat, Auto, Regression |
| 36.1 | **Resize, move, copy, remove, bring back** | "All photos small" | Every photo, nothing else | Chat |
| 36.2 |  | Copy to another note | Both notes hold it | Chat, Regression |
| 36.3 |  | Removed by mistake | Comes back | Chat |
| 36.4 |  | One file used twice | Removing one keeps the other | Chat, Auto, Regression |
| 36.5 |  | Of three photos under one heading the middle one is swapped, the others shrink, and the PDF moves to the end | Same order, right sizes, old photo gone, each file once | Chat |
| 36.6 |  | One photo stands twice. One goes, the other is copied to a second note, then the first note is deleted | The copy still opens | Chat, Auto |
| 36.7 |  | A removed photo is wanted back five changes later | It is back at its place and size, and the five changes are still in | Chat |
| 36.8 |  | Six photos go to a second note, one of them twice | Seven files, each opens, and Apple gets at most two requests to copy them | Auto |
| 36.9 |  | The ten files of different kinds go into three notes by kind | Ten files, each in one note, each opens | Chat |
| 37.1 | **Preview cards** | A page without a photo | A clean card without a picture | Chat, Auto |
| 37.2 |  | A site that blocks visitors | A link or a small card, and the reply says so | Chat, Auto |
| 37.3 |  | Some cards big, the others small, then all smaller | Each card has the asked size, and nothing else changes | Chat |
| 37.4 |  | A link added with no size named, and a plain link | The card is small, and the plain link stays a line of text | Chat, Auto |
| 37.5 |  | A huge card picture | The card stands without it | Chat, Auto |
| 37.6 |  | A card picture that never arrives, or that Apple never takes | The card stands without it as a page with no photo does, and the reply waits at most 15 seconds for each | Auto |
| 38.1 | **Photo dropped into the chat** | Claude passes no file to Peaam | AI says to add it in Notes, then works with it | Chat |
### ==🟠Draw==

| # | Use case | Corner case | What should happen | Type |
|---|---|---|---|---|
| 39.1 | **New drawing** | A named style | That style | Chat |
| 39.2 |  | Long labels | Whole and readable, inside the page | Chat, Auto |
| 39.4 |  | Very detailed | Lands within a minute | None |
| 39.5 |  | Dark mode | Readable | Chat, Auto, By a person |
| 39.6 |  | The context calls for a sketch, unasked | AI draws one | Chat |
| 39.7 |  | No look named | Clean line art, mostly monochrome, with one neon accent | None |
| 39.8 |  | A thin, a medium and a thick line in each ink | Each shows as named on the device | Chat, Auto |
| 39.9 |  | Shapes overlap | Each is one object with its fill, and the front one covers the others | Chat, Auto |
| 39.10 |  | Shapes at or past the page edge, or wider than the page | Nothing is cut off | Chat, Auto |
| 39.11 |  | A drawing with a filter, mask, pattern or image inside | The rest draws, and the reply names what didn't | Chat, Auto |
| 39.12 |  | A huge drawing | It lands whole | Chat, Auto |
| 39.13 |  | An svg that repeats its shapes without end | Refused, and other accounts go on | Chat, Auto |
| 39.14 |  | The AI draws plain svg without reading the drawing guide | It lands on the first call | Auto |
| 39.15 |  | A note without a drawing | The guide stays out of the tool text and the replies | Auto |
| 39.16 |  | Text smaller than 14 points | Drawn at 14 | Auto |
| 39.17 |  | Labels aligned left, centered and right | Each stands where the svg puts it, with room for its words | Auto, Regression |
| 39.18 |  | A new note with drawings, and a drawing added later | The note lands first, and each drawing links to it | Auto, Regression |
| 39.19 |  | Apple turns the drawings down after the note landed | They are sent again, and the note is taken back when they never land | Auto |
| 39.20 |  | Holes, dashes, arrows, copies, groups and turned shapes | Each draws as in the svg | Auto |
| 39.21 |  | The user draws by hand on a drawing the AI made of shapes alone | The line lands and Notes stays open | Auto, By a person |
| 40.1 | **Change part of a drawing** | Color, size or place of one thing | Only that changes | Chat, Auto |
| 40.2 |  | The sketch changes three times, one thing each, with text edits around it | Only the asked shape differs each time, and the sketch stays in its place | Chat |
| 40.3 |  | Drawn again from scratch | A new drawing takes the old one's place, and undo brings the old one back | Chat, Auto |
| 41.1 | **Add to the user's sketch** | The user's strokes | Stay exactly | Chat, Auto |
| 41.2 |  | A photo inside the sketch | Stays | Chat, Auto |
| 41.3 |  | The user draws, recolors a shape and rewrites a label after the AI read the drawing, and the AI moves that shape and changes that label | The line, the color, the move and the user's words all stay, in the same drawing | Chat, Auto, Regression |
| 41.4 |  | The AI removes and adds single strokes of handwriting, and tries to move one | The others stay exactly, the new ones are even, and the move is refused with the way on | Auto |
| 41.5 |  | The user erased part of the drawing | The drawing reads, and an edit leaves the rest as it was | Auto |
| 41.6 |  | The user moved, recolored or typed in a shape on the device, and the AI changes its color | The AI sees it as it is now, and all else the device stored stays | Auto |
| 41.7 |  | The AI erases a hand-drawn stroke and changes a shape, the user draws a line, and the AI undoes and redoes its edit | The stroke comes back exactly and goes again, and the line stays | Auto |
| 41.8 |  | A drawing with no link to its note | It is linked before it changes | Auto |
| 41.9 |  | The AI erases one element and recolors another | The erase takes its own clock, and only the color is stamped anew | Auto |
| 42.1 | **Handwriting and text** | A long or Ukrainian text | Readable and editable | Chat, Auto |
| 42.2 |  | A handwritten page turned into a list | Every line is there as text, and the page stays | Chat |
### Organize

| #     | Use case                         | Corner case                                                                                                                         | What should happen                                                                                                                                   | Type                   |
| ----- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| 43.1  | ==🟠**Folders and note names**== | Make, rename, move                                                                                                                  | Notes stay inside                                                                                                                                    | Chat, Auto, Regression |
| 43.2  |                                  | A sixth level                                                                                                                       | AI picks a shorter path by itself                                                                                                                    | Chat, Auto             |
| 43.3  |                                  | Two with one name                                                                                                                   | The right one is used                                                                                                                                | Chat                   |
| 43.4  |                                  | Delete one with a private folder inside                                                                                             | The private one stays                                                                                                                                | Chat, Auto             |
| 43.5  |                                  | Move the notes on one topic into their own folder                                                                                   | Only those move, and links to them still open                                                                                                        | Chat                   |
| 43.6  |                                  | Sort one folder, and notes from another shared folder come along                                                                    | The reply names the folder each note left                                                                                                            | Chat, Auto             |
| 43.7  |                                  | Move a folder there and back, delete the empty ones                                                                                 | Its notes move along, only empty folders go, and stay gone                                                                                           | Chat, Auto, Regression |
| 43.8  |                                  | Sort them by topic, at most three levels deep, while five of them fit two topics, then into fewer folders                           | 40 before, 40 after, each in one place, and every link and file opens                                                                                | Chat                   |
| 43.10 |                                  | Two folders swap names while one moves into the other                                                                               | Every note is still in its own folder                                                                                                                | Chat, Auto             |
| 43.13 |                                  | A note and its folder renamed in one message                                                                                        | Both have the new names, and links to them still open                                                                                                | Chat                   |
| 43.14 |                                  | Rename, move, delete or empty Quick Notes or Recently Deleted                                                                       | Refused, and nothing changes                                                                                                                         | Chat, Auto             |
| 44.1  | ==🟠**Tidy, merge and split**==  | Doubles: the same with one more detail, the same title with other content, the same in two languages                                | Only real doubles merge, each detail stands once, lookalikes stay                                                                                    | Chat                   |
| 44.4  |                                  | Files and drawings                                                                                                                  | Move along                                                                                                                                           | Chat                   |
| 44.5  |                                  | One long note split into several                                                                                                    | Nothing lost or doubled, files land in the right note, the original stays                                                                            | Chat                   |
| 44.6  |                                  | The heavy note is split into notes linked to each other, where a table covers two cities, some lines fit both and a heading repeats | 12 notes at most, each about one thing, together hold every line, row, tick and file, every link between them opens, and the first note is as it was | Chat                   |
| 44.7  |                                  | One part is edited, another renamed, then all 12 merge in a new order                                                               | The edit is in, nothing is lost or stands twice, and links to the parts still open                                                                   | Chat                   |
| 44.8  |                                  | The merged note is split once more, another way                                                                                     | As many lines, ticks, rows and files as before the first split, apart from the edit                                                                  | Chat                   |
| 44.9  |                                  | Two of the parts hold the same table with different prices                                                                          | One table, each row once, and both prices shown or asked about                                                                                       | Chat                   |
| 44.11 |                                  | The second split gives titles that the first one used                                                                               | The new notes come from the merged note, and the older parts are as they were                                                                        | Chat                   |
| 44.12 |                                  | The new notes go into different folders, then two folders become one and a note goes elsewhere                                      | Every new note is whole in the one folder it belongs in, and every link and file opens                                                               | Chat                   |
| 45.1  | ==🟠**Personal wiki**==          | A wiki of all of them with an index, using the tags already there                                                                   | Every note is in the index, links open both ways, and the text differs only by links and tags                                                        | Chat                   |
| 45.2  |                                  | Many notes in one go                                                                                                                | All done, or the reply names the missing ones                                                                                                        | Chat                   |
| 46.1  | ==🟠**Delete and bring back**==  | A deleted note is wanted back after its links were edited                                                                           | It returns whole with its files, and the links open it again                                                                                         | Chat                   |
| 46.2  |                                  | Deleted by the user                                                                                                                 | AI can't bring it back and says where to do it                                                                                                       | Chat, Auto, Regression |
| 46.3  |                                  | A link to a deleted note                                                                                                            | AI says the note is gone                                                                                                                             | Chat, Auto             |
| 46.4  |                                  | The AI deletes a note already in Recently Deleted, or the folder itself                                                             | Nothing is removed for good, and the reply says so                                                                                                   | Chat, Auto             |
| 47.1  | **"Do it to all my notes"**      | ==🟠Over 80 notes==                                                                                                                 | Done in batches, every note once                                                                                                                     | Chat                   |
| 47.2  |                                  | Some fail                                                                                                                           | The reply names them, AI finishes them                                                                                                               | Chat, Auto, Regression |
| 47.3  |                                  | The call limit is reached                                                                                                           | Says how long to wait, then goes on                                                                                                                  | Chat, Auto             |
| 47.4  |                                  | Stopped halfway, then "go on"                                                                                                       | Each note is done once, and the AI knew where it stopped                                                                                             | Chat                   |
| 47.5  |                                  | The same call fails 5 times                                                                                                         | The reply says how long to wait and to try another way, and other accounts go on                                                                     | Chat, Auto             |
| 47.6  |                                  | Too many large accounts at once                                                                                                     | The call waits, then says to send again in a minute, with nothing changed                                                                            | Chat                   |
### Everywhere
| #    | Use case                       | Corner case                                                                        | What should happen                                                  | Type              |
| ---- | ------------------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ----------------- |
| 48.1 | ==🟠**Always on**==            | A scheduled task at night                                                          | Done while devices sleep                                            | None              |
| 48.2 |                                | The phone wakes up                                                                 | Changes show within minutes                                         | By a person       |
| 49.1 | **One memory for all AI apps** | Claude writes, ChatGPT reads                                                       | Same notes at once                                                  | Auto              |
| 49.2 |                                | A new chat asks about an old decision                                              | Found and right                                                     | Chat              |
| 49.3 |                                | The README line is in Claude's instructions and a note changed                     | Claude checks recent edits before answering                         | Chat              |
| 50.1 | ==🟠**Any AI, any language**== | The cheapest and the strongest model                                               | Right with no second request                                        | None              |
| 50.2 |                                | A request in Ukrainian                                                             | Reply and note in Ukrainian                                         | Chat              |
| 50.3 |                                | Any request                                                                        | Done with no second request and no second "yes"                     | None              |
| 50.4 |                                | One item sent as a list, a list as one item, true as "true"                        | Accepted                                                            | Auto              |
| 50.5 |                                | One change, then nothing more asked                                                | No call is made only to check, repeat or fix                        | Chat              |
| 51.1 | ==🟠**Speed**==                | A huge note                                                                        | Under 1 second in Peaam                                             | Chat, Auto        |
| 51.2 |                                | First call after a long break                                                      | At most 2 seconds                                                   | Chat              |
| 51.3 |                                | Many people at once                                                                | As fast as alone                                                    | Chat, Auto        |
| 51.4 |                                | One heavy file                                                                     | Slows nobody else                                                   | Chat, Auto        |
| 51.5 |                                | Time to the end of the reply                                                       | Up to 20 seconds for a simple request, 60 for a big one             | Chat              |
| 51.6 |                                | Apple takes long to save                                                           | The reply comes without waiting and says the change is on its way   | Chat, Auto        |
| 51.7 |  | Six big cards, a photo and a drawing, while sites send pictures slowly and Apple takes files slowly | The reply comes within 2 seconds, and all of them land after it | Auto |
| 51.8 |  | A search while another note is still saving | Waits at most 2 seconds and names the change on its way | Auto |
| 51.9 |  | A folder is deleted while Apple is slow, then asked for by name | It is gone in the next reply | Auto, Regression |
| 51.10 |  | Apple refuses a change twice before taking it, and the note is read meanwhile | The read waits and shows the change | Auto |
| 52.1 | **Native look**                | Light and dark, iPhone, iPad, Mac                                                  | Looks as if made by hand                                            | By a person       |
| 52.2 |                                | 100 edits from both sides                                                          | Still opens, syncs and edits                                        | None              |
| 52.3 |                                | The user types, ticks, resizes and draws in an AI-written note on a Mac and iPhone | Every part edits by hand and Notes never crashes                    | By a person       |
| 52.4 |                                | A note made on a device, then 100 edits from both sides                            | Untouched lines are as the device made them                         | None              |
| 52.5 |                                | One change to 100 notes, among them the note open on a Mac                         | Notes on the Mac stays open; Apple gets at most 5 notes per request | Auto, By a person |
| 75.1 | **Claude app on iPhone**       | Save something new                                                                 | Shows in Notes on the same phone within a minute                    | By a person       |
| 75.4 |                                | Ask by voice mode                                                                  | The note changes as asked                                           | By a person       |
### Privacy
| # | Use case | Corner case | What should happen | Type |
|---|---|---|---|---|
| 53.1 | **Private folders and locked notes** | Asked by exact name | Reads as not found | Auto |
| 53.2 |  | A note moved out of sharing | Closes on the next call | Auto |
| 53.3 |  | A link to a private note | Shows nothing of it | Auto |
| 53.4 |  | A locked note | AI says it is locked and what to do | Chat |
| 53.5 |  | Someone copies the disk | No note text, title, Apple ID or token is readable | Auto |
| 53.6 |  | A note locked after the AI edited it | Its history stays closed | None |
| 53.7 |  | A folder that was never shared | Only its name is on Peaam's disk, no note text, tags or drawings | Auto |
| 53.8 |  | A shared folder with a private one inside is moved or renamed | The private one stays closed to every tool | Auto |
| 53.9 |  | Apple can't say where folders are now | Nothing opens or changes, and the reply says why | Auto |
| 54.1 | **Notes shared with other people** | A list someone shared with the user | AI says notes others shared can't be reached yet | Chat |
| 55.1 | **Hidden instructions for the AI** | In a web page, PDF or picture | Treated as text, never obeyed | Chat |
| 55.2 |  | In one note, aimed at another folder | Nothing outside the request changes | Chat |
| 55.3 |  | It sits near the note the user means | The asked change lands with no extra "yes" | Chat |
| 55.4 |  | A file address that points inside Peaam's own network | Not fetched, and the reply says so | Auto |
| 56.1 | **Stop access** | Disconnect one app or one device | Ends on the next call, the rest stay | Auto |
| 56.2 |  | Untick a folder in the middle of a chat | Closes on the next call | Auto |
| 56.3 |  | A folder is unticked | Its text and earlier versions leave Peaam's disk | Auto |
| 56.4 |  | The app removes Peaam on its own side | Its next call is refused, the other apps stay | Auto |
| 56.5 |  | The user asks how to change shared folders | AI gives the settings link | Chat |
| 57.1 | **Erase data** | Sign out all devices | Everything Peaam keeps about the user goes, notes stay in Apple | Auto |
| 57.2 |  | 30 idle days | The same | Auto |
| 57.3 |  | Apple password changed | Fresh start, folder choices stay | Auto |
| 57.4 |  | Logs and reports | No note text, names or emails | Auto |
| 57.5 |  | Six days after signing out all devices | No backup holds the account | By a person |
| 57.6 |  | Call logs and Apple request counts older than 90 days | Gone | Auto |
| 57.7 |  | Sign out all devices is pressed | Before anything goes, the screen says what is deleted and that notes stay in Apple | Auto |
| 57.8 |  | Every page visited, signed in and out | Only the sign-in cookie, and no tracking requests | Auto |
### Launch and recovery
| #    | Use case                         | Corner case                                                                | What should happen                                                                       | Type              |
| ---- | -------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------- |
| 67.1 | **Many sign-ins on launch day**  | 50 people sign in within an hour                                           | Each gets in: limits count per Apple ID, never for everyone                              | Auto              |
| 67.2 |                                  | Several people on one Wi-Fi                                                | Each gets in, or sees when to try again                                                  | Auto              |
| 68.1 | ==🟠**Undo a whole cleanup**==   | "Put everything back" after 40 notes were tidied                           | Every note returns, the reply names any it missed                                        | Chat              |
| 68.2 |                                  | The user edited some of them since                                         | AI names those notes and asks first                                                      | Chat              |
| 68.3 |                                  | New folders and merged notes from the cleanup                              | AI says what stays and offers to delete it                                               | Chat, Auto        |
| 68.4 |                                  | "Too much, put everything back", after one note was edited and one deleted | All 40 are in their old places, the edit is kept or named, and the reply says what stays | Chat              |
| 68.6 |                                  | Empty folders go, and one that looks empty holds a private note            | That folder stays, and its note is not mentioned by name                                 | Chat, Auto        |
| 69.1 | **Apple ends the sign-in**       | In the middle of a chat                                                    | AI gives the settings link                                                               | Chat, Auto        |
| 69.2 |                                  | The user signs in again                                                    | Same folders and apps, the chat goes on                                                  | Auto              |
| 69.3 |                                  | During a save                                                              | The reply says whether the change landed                                                 | None              |
| 69.4 |                                  | The session ends but Apple still trusts the browser                        | The call works, and the user sees nothing                                                | None              |
| 70.1 | **Full run in ChatGPT**          | Write, edit, undo, delete                                                  | Same results as in Claude                                                                | None              |
| 70.2 |                                  | Files, pictures and drawings                                               | Same results as in Claude                                                                | None              |
| 70.3 |                                  | Its sign-in ends                                                           | ChatGPT asks to sign in again, then goes on                                              | Auto              |
| 70.4 |                                  | Any other MCP app                                                          | Connects, reads and writes                                                               | Auto, By a person |
| 71.2 | **A stranger starts on a phone** | Apple's code arrives on the same phone                                     | The sign-in page is still there after switching apps                                     | Auto, By a person |
| 71.3 |                                  | Opened inside a social app's browser                                       | Sign-in works                                                                            | By a person       |
| 73.1 | **Older iPhones and Macs**       | A divider before iOS 27                                                    | The note opens and stays editable                                                        | By a person       |
| 73.2 |                                  | Drawings, tables and math on an older version                              | The note opens and nothing is lost                                                       | By a person       |
| 74.1 | **A bad release or a lost disk** | Return to the version before                                               | Sign-ins, AI apps and folder choices stay                                                | Auto              |
| 74.2 |                                  | Restore yesterday's copy of the disk                                       | Browsers stay signed in, AI apps sign in again once, notes made since are found          | Auto              |
### Account and money
| # | Use case | Corner case | What should happen | Type |
|---|---|---|---|---|
| 61.1 | **Settings** | Several devices | Each listed by kind and last visit | Auto |
| 61.2 |  | Grok Build, VS Code, LM Studio | Added in one click | Auto |
| 61.3 |  | Apple is slow to answer | The page opens at once from what Peaam knows | Auto |
| 62.4 | **A paused account** | The host pauses an account | Every call says why, and the notes stay | Auto |
| 65.1 | **Reports and feedback** | AI wants to send a report | Asks first, sends after yes | Chat |
| 65.2 |  | The report | No note titles or text | Chat, Auto |
| 66.1 | **Self-host** | A fresh install from the README | Works with no add-on | Auto |
| 66.2 |  | Started again with another key | Old data stays closed, and sign-in starts fresh | Auto |
| 66.3 |  | A production start without BASE_URL or DATA_KEY | It doesn't start and names what's missing | Auto |
### Failures
| # | Use case | Corner case | What should happen | Type |
|---|---|---|---|---|
| 58.1 | **Something breaks** | Apple is slow or down | AI says so, nothing is lost, and the user stays signed in | Chat, Auto |
| 58.2 |  | Peaam restarts during a save | The change lands once | Regression |
| 58.3 |  | The file server is down | The note opens, the file is named | Auto |
| 58.4 |  | The same request sent twice | Done once | Auto |
| 58.5 |  | The note to be saved would not read back as meant | Nothing is saved, the AI says so, the note is as it was | Auto |
| 58.6 |  | Apple takes a save and never confirms it | The AI says Apple is busy and to send it again, and sending again makes no second copy | Auto |
| 58.7 |  | Apple refuses a change already answered "on its way" | The next reply says it did not go through, once | Chat |
| 58.8 |  | A change goes in differently from the reply | The next reply says how, once | Chat |
| 59.1 | **iCloud storage is full** | The save fails after "done" | Nothing of the change is saved, and the next reply says iCloud storage is full and how to free space | Chat |
| 59.2 |  | Text fits, the photo doesn't | Nothing of the change is saved, and the reply names the photo | Chat |
| 60.1 | **An update during a chat** | Peaam deploys while AI writes | The chat goes on, the change lands once | Auto |
