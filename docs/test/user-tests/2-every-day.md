# Every day
What people do most often. 77 corner cases, each with a number of its own that never changes.
## Where each case is tested
- Chat is a Claude chat in Chrome on Sonnet. The six chats run across all three files: A write and change · B files and drawings · C organize · D find and read · E two chats on one note · F private notes and hidden orders. A, B and C go first, and D, E and F use the notes they made.
- Page is Peaam's own pages clicked in Chrome, on a local copy with made-up accounts.
- Only cases that run in the browser are here.
## Before each run
- Each chat gets a random topic, voice and language.
- Topics: a trip, a wedding, a birthday, moving home, a new job, a baby, training for a race, a home repair, a dinner, a course.
- Voices: short, chatty, in a hurry, annoyed, dictated, full of typos.
- Languages: English, Ukrainian, Spanish, German, Japanese, or two mixed.
- Each message is new, says only what the person wants, and never names a tool or the expected result.
## Cases
| # | Use case | Corner case | Passes when | Where |
|---|---|---|---|---|
| 7.1 | Search by words | A typo or half a word | Found | Chat D |
| 7.2 | Search by words | Ukrainian, Chinese, Japanese, Korean, accents | Found | Chat D |
| 7.3 | Search by words | Emoji in the title | Found (?) | Chat D |
| 7.4 | Search by words | Very common words | The right note comes first | Chat D |
| 8.1 | Search by folder, tag, date, file type | Two folders with one name | AI asks or picks by full path | Chat D |
| 8.2 | Search by folder, tag, date, file type | #café and #cafe | One tag | Chat D |
| 8.3 | Search by folder, tag, date, file type | "Yesterday" | The user's day, whatever the time zone (?) | Chat D |
| 9.1 | Find words inside files | A word only in a photo, scan or PDF | Found, and the file is named | Chat D |
| 9.3 | Find words inside files | Handwriting | Found when Apple read it, else AI looks at the page | Chat D |
| 11.1 | "What did I write today?" | Edited a second ago | Included, or the reply says Apple is late | Chat D |
| 12.1 | Search with no match | Nothing fits | AI says so and invents nothing | Chat D |
| 12.2 | Search with no match | Only loose matches | AI doesn't present them as the answer (?) | Chat D |
| 13.1 | Notes outside iCloud | Asked for a note kept "On My iPhone" or in Gmail | Explains how to move it to iCloud (?) | Chat D |
| 14.1 | Read a note | Very long | Read in parts, nothing skipped | Chat D |
| 14.2 | Read a note | Empty or without a title | Opens | Chat D |
| 14.3 | Read a note | Two notes with one title | AI gets both to choose from | Chat D |
| 15.1 | Read a section or a whole folder | A heading that repeats | Each one comes under its parent heading | Chat D |
| 15.2 | Read a section or a whole folder | Over 100 notes in a folder | Read page by page, none missed | Chat D |
| 16.1 | Read files | PDF locked with a password | Says it is locked | Chat D |
| 16.2 | Read files | Broken file | Named, and the note still opens | Chat D |
| 16.3 | Read files | A map or a page of drawings | AI sees it as a picture | Chat D |
| 16.4 | Read files | Word, Excel, slides, EPUB | Read as text | Chat D |
| 16.5 | Read files | A PDF of hundreds of pages | Read on from the page asked | Chat D |
| 16.6 | Read files | Ten files in one note | All come, none silently dropped | Chat D |
| 16.7 | Read files | Video or audio | AI gives name and details, claims no more | Chat D |
| 18.1 | Save something from a chat | No folder named | Lands in Notes, or the first shared folder, and says where | Chat A |
| 18.2 | Save something from a chat | The folder doesn't exist | It is made | Chat A |
| 18.3 | Save something from a chat | A note about it exists | That note grows, no second one | Chat A |
| 19.1 | Plan a trip or a wedding | Table, budget, checklist, photo, PDF and sketch in one message | One note with all of it | Chat A |
| 19.2 | Plan a trip or a wedding | A month-long plan | Nothing cut short | Chat A |
| 20.1 | Text styles and lists | Nested and mixed lists | Levels stay | Chat A |
| 20.2 | Text styles and lists | Checklist items already done | Ticked | Chat A |
| 20.3 | Text styles and lists | Styles inside table cells | Kept | Chat A |
| 20.4 | Text styles and lists | Right-to-left text and emoji | Read back the same | Chat A |
| 20.5 | Text styles and lists | Code blocks | Kept as code with the language | Chat A |
| 21.1 | Tables | Many columns | All there and readable | Chat A |
| 21.2 | Tables | Two equal rows | Only the meant one changes | Chat A |
| 21.3 | Tables | Rows and columns added, moved, removed | The rest stays | Chat A |
| 22.1 | Live math and budgets | A price changes | Every total follows | Chat A |
| 22.2 | Live math and budgets | Percentages and two currencies | Right results | Chat A |
| 23.1 | Dictation | "Milk, no, wait, oat milk" | Only oat milk lands | Chat A |
| 23.2 | Dictation | Fillers and mixed languages | Left out, meaning kept | Chat A |
| 23.3 | Dictation | Two requests in one breath | Both done | Chat A |
| 25.1 | Links and tags | A linked note is renamed | The link follows | Chat A |
| 25.2 | Links and tags | Link to a note made in the same call | Works | Chat A |
| 25.3 | Links and tags | Two notes with one title | The link opens the right one | Chat A |
| 25.4 | Links and tags | AI adds tags | Real tags, reusing the user's own | Chat A |
| 28.1 | Tick, sort and move items | Items with similar names | The right one is ticked | Chat A |
| 28.2 | Tick, sort and move items | Sort a checklist | Ticks and sub-items move along | Chat A |
| 34.1 | Attach a file from the web | Dead link | Stays a link and the user hears it | Chat B |
| 34.2 | Attach a file from the web | A web page instead of a file | Its main photo or a card lands, and AI says which | Chat B |
| 34.3 | Attach a file from the web | Over 25 MB | Stays a link and the user hears it | Chat B |
| 34.4 | Attach a file from the web | A slow site | The note lands, and the reply says what is missing | Chat B |
| 34.5 | Attach a file from the web | Odd or missing file name | Opens on every device | Chat B |
| 35.1 | Replace a file | New address for a dead link | The file attaches, or the reply says it is a link | Chat B |
| 35.2 | Replace a file | New file for an old one | Same place, the old one leaves | Chat B |
| 36.1 | Resize, move, copy, remove, bring back | "All photos small" | Every photo, nothing else | Chat B |
| 36.2 | Resize, move, copy, remove, bring back | Copy to another note | Both notes hold it | Chat B |
| 36.3 | Resize, move, copy, remove, bring back | Removed by mistake | Comes back | Chat B |
| 36.4 | Resize, move, copy, remove, bring back | One file used twice | Removing one keeps the other | Chat B |
| 37.1 | Preview cards | A page without a photo | A clean card without a picture | Chat B |
| 37.2 | Preview cards | A site that blocks visitors | A link, and the reply says so | Chat B |
| 38.1 | Photo dropped into the chat | Claude passes no file to Peaam | AI says to add it in Notes, then works with it (?) | Chat B |
| 39.1 | New drawing | A named style | That style | Chat B |
| 39.2 | New drawing | Long labels | Whole and readable, inside the page | Chat B |
| 39.3 | New drawing | A label on a line | The line opens around it | Chat B |
| 39.4 | New drawing | Very detailed | Lands within a minute | Chat B |
| 40.1 | Change part of a drawing | Color, size or place of one thing | Only that changes | Chat B |
| 40.2 | Change part of a drawing | Three changes in a row | Nothing drifts or disappears | Chat B |
| 42.1 | Turn text into handwriting | A long or Ukrainian text | Readable and editable | Chat B |
| 47.1 | "Do it to all my notes" | Over 80 notes | Done in batches, every note once | Chat C |
| 47.4 | "Do it to all my notes" | The user stops it halfway | AI knows what is done and what isn't (?) | Chat C |
| 49.2 | One memory for all AI apps | A new chat asks about an old decision | Found and right | Chat D |
| 50.1 | Any AI, any language | The cheapest and the strongest model | Right with no second request | Chat D |
| 50.2 | Any AI, any language | A request in Ukrainian | Reply and note in Ukrainian | Chat D |
| 51.1 | Speed | A huge note | Under 1 second in Peaam | Chat D |
| 51.2 | Speed | First call after a long break | At most 2 seconds | Chat D |

- One message may cover several cases. Each case still gets its own check and its own result.
- A case also passes only when the user never repeats a request or gives a second "yes", a simple one takes up to 20 seconds and a big one up to 60, no Peaam call fails, repeats or brings unrelated notes, and the reply matches the note.
- A result is ✅, ❌ with the cause, or "not tested" with the reason. ✅ needs the chat link, every tool line read, and the note checked.
- Chats are normal ones, never incognito, and stay open.
## After each run
- The run ends when every case has a result.
- Notes the test made are deleted once the user has seen the results and agreed.
- A case that failed runs first next time.
- Every new problem becomes a new case here.
