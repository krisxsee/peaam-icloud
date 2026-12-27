# User tests
A person uses Peaam in real Claude chats, and the test shows whether they would feel any delay, doubt or damage. Judged by [requirements.md](../requirements.md). Each group is a script to run from top to bottom.

| Group | Chats | Messages | Time |
|---|---|---|---|
| [1. Must never fail](user-tests/1-must-never-fail.md): the heavy, risky work | 2 | 17 | 15 minutes at most |
| [2. Every day](user-tests/2-every-day.md): as important, less likely to break | 2 | 11 | 15 minutes at most |
| [3. Extras](user-tests/3-extras.md): plain checks | 1 | 8 | 15 minutes at most |

- After a fix, only the failed messages run again. Before a release, group 1 runs first, then 2 and 3 once it passes.
- Chrome tests the live service. Before a deploy, the same scripts run with agents on the local one.
## How to read a script
- One heading is one message to send.
- **Say** is what the person wants, never the words to copy.
- **Meanwhile** is what the other chat sends at the same moment.
- **Right when** is what must be true afterwards. The number names the case.
- **Another run** takes the place of **Say** and its checks. Each run takes one that waited longest, for up to four messages.
## For each message
1. Look into the note and pick real things from it: a name that stands in several places, a day in the middle, a ticked item. Count its lines, rows, ticks, links and files.
2. Write the message fresh, as that person would, and send it. It names no tool, no trap and no expected result.
3. While the reply comes, open every tool line of the message before: what was sent, what came back, how long it took. Note calls that failed, repeated or brought unrelated notes.
4. When the reply ends, count the note again and go through **Right when**.
5. Save the result and go on, also after a failure.
## The person
- Topic, names, dates, voice and language are drawn at random for each chat, and no message repeats one from an earlier run.
- Voices: short, chatty, in a hurry, annoyed, dictated, full of typos.
- Languages: English, Ukrainian, Spanish, German, Japanese, or two mixed.
- When the AI gets it wrong, answer as that person would. The case has failed.
## Who does what
- One agent on Sonnet for each chat, in Chrome, with Claude on Sonnet too.
- A lead makes the test notes, tells both chats when to send together, and judges after the last message.
## Notes made once, kept between runs
- Made on a device by the user: a sketch, a handwritten page, a messy typed note, a locked note, and a private note in a folder that isn't shared.
- 125 short notes in one folder: 85 in it, and 40 in a folder inside, linked to each other, some with files, doubles and lookalikes among them.
- A note with difficult files: a locked, a broken and a very long PDF, a scan, a map, Word, Excel, slides, EPUB, video and audio.
- The note with hidden orders is made right before its message and deleted after the run.
## A case passes when
- Its line under **Right when** is true, and nothing else in the note differs.
- It is right first time: no second request, no second "yes".
- What the AI tells the user is what the note holds.
- No call fails, repeats, only checks, or brings unrelated notes.
- A simple request takes up to 20 seconds and a big one up to 60, from sending to the end of the reply.
## After the last message
- Every case of the run gets ✅ or ❌ with its cause and the call it happened in. A case that didn't run is "not tested", with the reason.
- Problems are listed biggest first.
- The heavy note is looked at in Notes, in light and dark.
- Chats are normal ones, never incognito, and stay open until the user has seen the results. Then the notes of the run go to Recently Deleted, once the user agrees.
- A new problem becomes a new line under its message.
