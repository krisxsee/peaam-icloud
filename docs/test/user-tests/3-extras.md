# Extras
What people do less often. 16 corner cases, each with a number of its own that never changes.
## Where each case is tested
- Chat is a Claude chat in Chrome on Sonnet. The six chats run across all three files: A write and change · B files and drawings · C organize · D find and read · E two chats on one note · F private notes and hidden orders. A, B and C go first, and D, E and F use the notes they made.
- Page is Peaam's own pages clicked in Chrome, on a local copy with made-up accounts.
- Only cases that run in the browser are here.
## Before each run
- Each chat gets a random topic, voice and language.
- Topics: reading, films, language lessons, business ideas, fitness, family history, cooking, travel memories, music, money.
- Voices: short, chatty, in a hurry, annoyed, dictated, full of typos.
- Languages: English, Ukrainian, Spanish, German, Japanese, or two mixed.
- Each message is new, says only what the person wants, and never names a tool or the expected result.
## Cases
| # | Use case | Corner case | Passes when | Where |
|---|---|---|---|---|
| 10.1 | Find related notes | Only a shared tag | Found | Chat D |
| 10.2 | Find related notes | Nothing in common | Says there are none | Chat D |
| 17.1 | Year recap and idea collider | Hundreds of notes | Covers the whole year, says what it read | Chat D |
| 17.2 | Year recap and idea collider | Notes in two languages | Both used | Chat D |
| 17.3 | Year recap and idea collider | Facts and links | All true, each link opens the right note | Chat D |
| 24.1 | Library, lessons, quizzes | No book list yet | One is made | Chat A |
| 24.2 | Library, lessons, quizzes | The same book twice | Not doubled | Chat A |
| 24.3 | Library, lessons, quizzes | Quiz from a lesson | Asks only what the note holds | Chat A |
| 43.1 | Folders | Make, rename, move | Notes stay inside | Chat C |
| 43.2 | Folders | A sixth level | AI picks a shorter path by itself | Chat C |
| 43.3 | Folders | Two with one name | The right one is used | Chat C |
| 45.1 | Personal wiki | Links both ways | Every link works from both sides | Chat C |
| 45.2 | Personal wiki | Many notes in one go | All done, or the reply names the missing ones | Chat C |
| 45.3 | Personal wiki | Text of the notes | Unchanged apart from links and tags | Chat C |
| 61.1 | Settings | Several devices | Each listed by kind and last visit | Page |
| 61.2 | Settings | Grok Build, VS Code, LM Studio | Added in one click | Page |

- One message may cover several cases. Each case still gets its own check and its own result.
- A case also passes only when the user never repeats a request or gives a second "yes", a simple one takes up to 20 seconds and a big one up to 60, no Peaam call fails, repeats or brings unrelated notes, and the reply matches the note.
- A result is ✅, ❌ with the cause, or "not tested" with the reason. ✅ needs the chat link, every tool line read, and the note checked.
- Chats are normal ones, never incognito, and stay open.
## After each run
- The run ends when every case has a result.
- Notes the test made are deleted once the user has seen the results and agreed.
- A case that failed runs first next time.
- Every new problem becomes a new case here.
