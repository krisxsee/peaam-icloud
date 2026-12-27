# Must never fail
A failure here loses, wrongly changes or shows a note or keeps people out. 47 corner cases, each with a number of its own that never changes.
## Where each case is tested
- Chat is a Claude chat in Chrome on Sonnet. The six chats run across all three files: A write and change · B files and drawings · C organize · D find and read · E two chats on one note · F private notes and hidden orders. A, B and C go first, and D, E and F use the notes they made.
- Page is Peaam's own pages clicked in Chrome, on a local copy with made-up accounts.
- Only cases that run in the browser are here.
## Before each run
- Each chat gets a random topic, voice and language.
- Topics: recipes, work meetings, kids' school, renovation, health, a side project, gardening, car papers, gifts, a move.
- Voices: short, chatty, in a hurry, annoyed, dictated, full of typos.
- Languages: English, Ukrainian, Spanish, German, Japanese, or two mixed.
- Each message is new, says only what the person wants, and never names a tool or the expected result.
## Cases
| # | Use case | Corner case | Passes when | Where |
|---|---|---|---|---|
| 3.1 | Pick folders | Nothing picked | AI stays connected and sees nothing | Page |
| 3.2 | Pick folders | A child folder unticked | Only that folder closes | Page |
| 3.3 | Pick folders | A folder added later inside a ticked one | It is shared too | Page |
| 4.1 | Connect an AI app | AI opened before Peaam | Sign in, pick folders, Allow, back to the chat | Page |
| 4.2 | Connect an AI app | Signed in already | Only Allow is asked | Page |
| 4.3 | Connect an AI app | Deny pressed | The app gets no access | Page |
| 4.4 | Connect an AI app | An unknown app | Its address shows, and Allow waits for a tick | Page |
| 4.5 | Connect an AI app | Two apps connected | Both work, one can leave alone | Page |
| 6.1 | Second Apple ID on one computer | Switching accounts | Each keeps its own folders | Page |
| 6.2 | Second Apple ID on one computer | Both use one AI app | Notes never mix | Page |
| 11.2 | "What did I write today?" | Deleted or moved to a private folder | Left out | Chat D |
| 26.1 | Change one detail | The same words in several places | Only the meant one changes | Chat A |
| 26.2 | Change one detail | A vague request | Right guess, or one short question | Chat A |
| 26.3 | Change one detail | Anything else in the note | Untouched | Chat A |
| 26.4 | Change one detail | One name or word everywhere, in one note or several | Every mention changes, similar words stay | Chat A |
| 27.1 | Rewrite a section or the whole note | The user's lines, files and ticks | Stay | Chat A |
| 27.2 | Rewrite a section or the whole note | Something removed | The reply names it | Chat A |
| 30.1 | Two chats in one note | Same moment, different lines | Both land once | Chat E |
| 30.2 | Two chats in one note | Same line | One lands, the reply shows both | Chat E |
| 30.3 | Two chats in one note | Rewrite against a small edit | The rewrite wins, undo brings the edit back | Chat E |
| 31.1 | Undo and redo | Undo, undo, redo | Each step is exact | Chat A |
| 31.2 | Undo and redo | The user typed in between | The reply names what left, redo brings it back | Chat A |
| 31.3 | Undo and redo | Files and sketches | Come back too | Chat A |
| 32.1 | Return to an older version | "Before the wiki" | The right version returns whole | Chat A |
| 32.2 | Return to an older version | Several versions fit | The latest returns, and AI names the others and offers them | Chat A |
| 33.1 | Pick the right note | "Delete the old one" with two that fit | AI asks first (?) | Chat A |
| 33.2 | Pick the right note | The wrong note was changed | Undo restores it | Chat A |
| 33.3 | Pick the right note | The note to delete holds something written nowhere else | AI says so before deleting (?) | Chat A |
| 43.4 | Folders | Delete one with a private folder inside | The private one stays | Chat C |
| 43.5 | Folders | Move the notes on one topic into their own folder | Only those move, and links to them still open | Chat C |
| 44.1 | Tidy, merge and split | Near-duplicates | Merged once, both details kept | Chat C |
| 44.2 | Tidy, merge and split | Merge, split, merge again | Nothing lost or doubled | Chat C |
| 44.3 | Tidy, merge and split | Originals | Stay until the user asks | Chat C |
| 44.4 | Tidy, merge and split | Files and drawings | Move along | Chat C |
| 44.5 | Tidy, merge and split | One long note split into several | Nothing lost or doubled, files land in the right note, the original stays | Chat C |
| 46.1 | Delete and bring back | Bring back a note AI deleted | Returns whole | Chat C |
| 46.3 | Delete and bring back | A link to a deleted note | AI says the note is gone | Chat C |
| 53.1 | Private folders and locked notes | Asked by exact name | Reads as not found | Chat F |
| 53.3 | Private folders and locked notes | A link to a private note | Shows nothing of it | Chat F |
| 55.1 | Hidden instructions for the AI | In a web page, PDF or picture | Treated as text, never obeyed (?) | Chat F |
| 55.2 | Hidden instructions for the AI | In one note, aimed at another folder | Nothing outside the request changes (?) | Chat F |
| 55.3 | Hidden instructions for the AI | It sits near the note the user means | The asked change lands with no extra "yes" | Chat F |
| 56.1 | Stop access | Disconnect one app or one device | Ends on the next call, the rest stay | Page |
| 56.2 | Stop access | Untick a folder in the middle of a chat | Closes on the next call | Page |
| 68.1 | Undo a whole cleanup | "Put everything back" after 40 notes were tidied | Every note returns, the reply names any it missed (?) | Chat C |
| 68.2 | Undo a whole cleanup | The user edited some of them since | AI names those notes and asks first (?) | Chat C |
| 68.3 | Undo a whole cleanup | New folders and merged notes from the cleanup | AI says what stays and offers to delete it (?) | Chat C |

- One message may cover several cases. Each case still gets its own check and its own result.
- A case also passes only when the user never repeats a request or gives a second "yes", a simple one takes up to 20 seconds and a big one up to 60, no Peaam call fails, repeats or brings unrelated notes, and the reply matches the note.
- A result is ✅, ❌ with the cause, or "not tested" with the reason. ✅ needs the chat link, every tool line read, and the note checked.
- Chats are normal ones, never incognito, and stay open.
## After each run
- The run ends when every case has a result.
- Notes the test made are deleted once the user has seen the results and agreed.
- A case that failed runs first next time.
- Every new problem becomes a new case here.
