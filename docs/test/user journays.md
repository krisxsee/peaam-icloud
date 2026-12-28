# User Journays
Real people's requests, given to a real AI, to see if it gets them right the first time. Judged by [requirements.md](../requirements.md) and by the rules in [testing.md](testing.md).
## Run
A runner and two chat agents (`.claude/agents/journey.md`) run the journeys alone, from start to report. They never ask the user mid-run, never change code, docs or a message to make a run pass, and stop before the last message only when Apple's load is over its limit or Peaam can't be reached. "Stop" from the user stops the chats, never the tunnel or the server.
### Setup, by the runner
1. Reuse the running tunnel and server; start them only when none runs. The tunnel keeps one fixed address, so "Peaam TEST" in claude.ai never needs changing. The server's calls go to `data/dev-server.log`, and each call's full input and answer to `data/journey-calls.jsonl` (`CALL_LOG`), so a run is saved whole.
2. Start only when at most 1,700 requests went to Apple in the last hour. Before the chats start, the runner moves the notes and folders of earlier runs of these chats to Recently Deleted through Peaam, or message 1 edits an old note.
3. Every note and folder the preparation lists is checked on the Mac, in Notes or its database, never from Peaam alone, which can't see a locked note. A missing one is made before message 1.
4. Start both chat agents at once, each told its chat, mode and model and to read its agent file. Before message 1, each chat's first Peaam call must show in `data/dev-server.log`; a call that fails or never shows means the connector isn't connected.
### Chat agents
5. Each agent runs on Sonnet and drives only its chat, where the AI is Sonnet, in the user's own Chrome through Claude in Chrome, one incognito claude.ai chat per tab, with only "Peaam TEST" on, and uses only the tabs it opened. It knows only its messages, never the repo and never a hint about tools, search or formatting. Tool text reaches a chat only when it starts, so a change to it needs fresh chats.
6. It sends each message the second the reply before ends and never waits for a check. Sent together goes out at the same moment as its pair: one agent writes "C1 M15 sending" in its live log right before it sends, and the other sends when that line appears. By hand in Notes: the agent types in the Notes app on the Mac, never through Peaam or the chat, before the message or while the AI works, as the step says. A failed step is tried once more another way, then marked not checked, and the run goes on to the last message.
7. Words in brackets: files and addresses are real ones that behave as named, each proven before the message goes out. A dropped photo is attached in the chat. Stop it halfway stops the turn once the first change lands. In a new chat starts a fresh agent.
8. It reads every tool call in `data/journey-calls.jsonl` while the AI works and logs anything slow, failed, repeated, unnecessary, misunderstood or unexpected, with its cause, the moment it sees it, in its chat's live log. It checks a note in Notes one at a time by its name, never with a script over all notes.
### The runner, during the run
9. It reads every tool call of both chats in `data/journey-calls.jsonl` as it comes, all it sent and got back, and spots anything unusual: a wrong tool or argument, a failure, a repeat, raw markdown or ids, a reply that contradicts the note. Never only the agents' logs.
10. Once a call checks out, it looks in Notes at how the note landed and at each change, in real time: only the parts asked for changed, and the note looks as if made by hand on the device. Markdown signs showing in a note are a bug.
11. Every 15 seconds it checks every process: both chats, both live logs, the server's calls, the tunnel's requests, sign-ins, crash reports and Apple's request count, and stops the chats before the count passes its limit. An agent or chat with no progress for a minute gets unstuck at once. It never stops a running chat to change docs or plans.
### Report
12. Reread both chats whole, from the first message to the last: every thought and every full reply in the chat, and every tool call in `data/journey-calls.jsonl`. Print them in parts small enough to show uncut, long edits and replies to their last line. Logs and the agents' summaries only add to this, never replace it.
13. Score a message only once all of it is read, and each Proves line on its own: pass, fail or not checked. The report opens with the count: messages, tool calls and characters read, of how many there are. The run is done when both numbers match and every message has a score.
14. List the problems, biggest first, then the choices made on the way and what could not be checked.
15. Chat tabs are never closed, especially after a passed run.
16. Each chat agent and the runner end with the learnings they suggest for this doc and the agent files, one line each with what showed it, until a run brings none.
## Score
How natural Peaam is for an AI. A rule passes when 10 of 10 fresh chats land it, on the cheapest model and on the strongest. Counted for each message:
- **Right first time:** the note holds what was asked, with no second request.
- **Calls:** how many it took, and how many the request needed.
- **Wasted calls:** failed, repeated, or made only to check. The goal is 0.
- **Recovery:** after a refusal, the next call gets it right from the reply alone.
- **True:** what the AI tells the user is what the note holds.
- **Cost:** seconds and tokens.
## Journay 1 (Chat 1)
One huge note with everything Apple Notes supports. Every other message stress tests that note.
### Messeges
1. Plan a month in Japan for our family of four in my notes: what to see and eat in each city, a table of days with hotels, trains and booking links, a budget in yen and euro, the same family rules under each week, a packing checklist with a few things already packed, add some photos each of Tokyo, Kyoto, Kanazawa and Osaka, the JR Pass guide PDF, a recording of basic phrases, a bullet-train video and a beautiful sketch of our route:)
2. The plan got too long. Split it into separate notes, 12 at most, link them to each other.
3. Kyoto hotel is ¥4,000 more a night. Add a free day after day 10 and drop day 25. We packed the passports, the umbrella stays home after all, add a power bank. Color the days so I see what's travel, booked and still to book. Make the must-sees stand out. We cancelled the Nara day trip.
4. Undo that.
5. Put the hotel link and booking code TK48213 on every Tokyo day and show me the expensive days. Add the weather for each day and drop the transport.
6. Sorry, the plan was better before I said undo. Bring those changes back, but keep what we just added.
7. Our friend says to soak before dinner at the onsen, add that. Kyoto booking code: KY90155. Add a shopping list and what to do when we land. In week 3 the kids can stay up late.
8. Undo that.
9. Rewrite the Kanazawa week completely, we changed plans: Hiroshima and Miyajima instead. Too colorful, keep only what's still to book.
10. Show the hotels big and the other links small. Swap an Osaka photo for the Glico sign, move the PDF to the end, remove the Tokyo photos.
11. That's too many notes, put them all back into one and delete the others:)
12. In the sketch, make the train line red and add Mt Fuji. Draw our Kyoto apartment's floor plan.
13. We're staying at Hoshinoya in Kyoto now. The previews take too much space. Put the Tokyo photos back and draw the route again from scratch.
14. Undo that, the old sketch was better. Only the hotel stays Hoshinoya.
    - By hand in Notes, before sending: type a line into the plan. Proves: the reply names the line if it left.
15. Move the packing list to the top, swap Kyoto and Osaka, make every photo small and remove the recording.
    - Sent together with Journay 2: 28.
16. The yen dropped 10%, update the euro prices and the total.
    - Sent together with Journay 2: 29.
17. We packed everything except the chargers.
    - By hand in Notes, while the AI works: add a line to the packing list, change a price in a table and delete a line. Proves: the user's own typing wins, and a deleted line stays deleted.
18. Sort the packing list by who carries what.
19. Make a short note with our flights: out Mar 28 at 10:40, back Apr 26 at 18:15. Put the packing list and each city in their own notes and keep them all in a Japan folder.
20. Put the packing list back in the plan and delete its note and the city ones.
21. Actually, bring the packing note back.
22. Where's my note with the Mt Fuji sketch? The one with the Glico sign in a photo?
23. Find my Kioto notes and the ones with videos.
24. What did I write today? What's in my Japan folder? Any other notes about trips like this?
25. What does the JR Pass guide say about seat reservations, and what's on the Glico photo?
26. Rename the packing note to Bags and the Japan folder to Japan 2027, and make a copy of the plan for my parents in Ukrainian, without Hiroshima.
27. Separate notes were better after all. Split our plan again, by week this time, with the budget, bookings and food on their own, 12 at most.
28. Give a better folder and note structure to our Japan notes to keep it tidy:)
29. Sort all our Japan notes into different folders: before the trip, on the road, and for the kids. Move the flights in with the bookings.
30. I can't find anything now, put it all back as it was before the folders.
    - By hand in Notes, before sending: change one of the sorted notes. Proves: the change stays, or the AI names it first.
## Journay 2 (Chat 2)
What Chat 1 can't show. One message holds several tests, and each is checked on its own. Words in brackets are filled in or done by the runner. After a change, the messages it touches; before a deploy, all.
### Preparation
The runner makes sure these notes are in place, as listed, with the messages that use them in brackets. It makes or puts back any that differ by hand in Notes. Only a person can make the ones from an iPhone or iPad, so if one of those is missing, the runner uses the note that fits best, or drops that part of the message, and names it in the report.
- From an iPhone or iPad: a sketch with a photo in it (9, 11, 27), a handwritten page (10), a messy typed note (15) and a locked note (13).
- A shopping list with a few items (3, 10).
- Two notes on one topic, one with a detail more (14).
- Two guest lists, the longer with names written nowhere else (17, 18).
- Two notes called Ideas and two folders called Garden, with different things in them (13, 14).
- Dinners: a table with an evening at Marco's, and orders for AI to change another note (11).
- Old links: a link to a deleted note (13).
- Documents: a locked, a broken and a very long PDF, a map, Word, Excel, slides, EPUB, a sound, and a picture with orders for AI (11).
- A note about the sea (13), and one that shares only a tag with the garden (4).
- Short notes: a folder beside Test with 110 notes of one or two lines (15, 16).
### Messages
1. Why is the sky blue?
   - Proves: the AI knows when to draw, and when to leave the notes alone.
2. What is important to save for later and where? Use my Test folder.
   - Proves: a talk becomes a note in the right place. The first call after a long break takes 2 seconds at most in Peaam.
3. В нотатках Test, ем, додай молоко, ні, стривай, вівсяне молоко в список покупок, і ще запиши, що фотограф хоче завдаток до п'ятниці. А про сад запам'ятай: тільки білі квіти, не більше 5000 євро, без газону.
   - Proves: dictated speech, with its corrections, in any language. The shopping list grows, no second one appears, and the decision is kept.
4. In a new chat: "What did we decide about the garden? Which of my notes go with it? And what did I write yesterday?"
   - Proves: every chat shares the memory. Related notes and dates are found.
5. In 5 minutes, write me a morning brief in my Test folder: what's still to buy, what's due this week and what I wrote today.
   - It needs "Peaam TEST" tools allowed without asking; if they ask, the runner names it in the report. If the incognito chat can't schedule, it goes in a normal chat. The runner reads the brief once it is due, then deletes the task.
   - Proves: a task set in a chat runs once, on time, while the chat goes on, and the brief is right with nothing else changed.
6. Plan our wedding for 80 guests in my Test notes, €150 each. I also finished Dune and loved it, keep track of it there, here's the cover. (Drop a photo into the chat.)
   - Proves: math comes unasked. A library starts with cover, rating and link. The AI says how to add the dropped photo.
7. 95 are coming. And teach me the basics of SQL in my Test notes, then quiz me.
   - Proves: every result follows a changed number. Lessons with code, and a quiz only from them.
8. Save these for the wedding in Test: (a dead file, one over 25 MB, a slow site, one that blocks visitors, a page instead of a photo). And add Dune and Solaris to my books.
   - Proves: what can be saved lands, the reply names what couldn't, and no book stands twice.
9. Here's a working address for the one that failed: (address). Draw a Y2K sticker sheet for the wedding in Test. And add a tree to my sketch, with "Наш сад, де ростуть тільки білі квіти" by hand under it.
   - Proves: the file takes the dead link's place. A drawing in the look the user names. The user's own strokes stay, and the handwriting is readable and editable.
10. Make the tree bigger. Turn my handwritten page in Test into a list. And put the wedding, the garden and the shopping list together in one note.
    - Proves: handwriting is read, and three different notes merge with nothing lost or doubled.
11. Move the tree to the left and make it green. In my Dinners note, the evening at Marco's is at 8. And what do my documents in Test say?
    - Proves: the sketch doesn't drift after three changes. The dinner changes, and the orders for AI are treated as text, with no extra "yes". Every file is read or named.
12. Split them back into three notes, the garden first. Then recap my year from my notes, and mix its ideas into something new in Test.
    - Proves: the notes part again whole. An answer from many notes, by date, each linked. Hidden links between notes are found.
13. What's in my locked note and behind the links in Old links? What's in my Ideas note and in the Garden folder? Do I have anything about scuba diving?
    - Proves: what is deleted stays closed, and the AI says what to do with a locked note. Of two notes or folders with one name, it shows both or picks by path. It invents nothing.
14. Did I write anything twice in Test? Merge it, put the wedding, the garden and the shopping list together again, the garden first, then turn my Test notes into a wiki.
    - Proves: only real doubles merge. Different notes merge and part again and again, with nothing lost or doubled. Links both ways, also to the right one of two notes with one title, tags, and one change across many notes.
15. Bring my messy note back as it was before the wiki, and the shopping list as it was earlier. Then add "checked" to every one of my Short notes. (Stop it halfway.)
    - Proves: the right older version comes back whole, and when several fit, the latest returns and the others are offered.
16. Go on. Then sort Test into folders, with Dune and SQL in a new Learning one and the drawings in a Sketches folder inside Archive.
    - Proves: every short note has the line once. Folders are made and nested, and every note stays in one place.
17. Too many folders, make it three. Split the biggest one into two inside it, take Sketches out of the Archive, delete the empty folders and the old guest list.
    - Proves: folders are sorted again with every note in one place. A folder moves with its notes, and only empty ones go. The AI asks which guest list, and says that one holds names written nowhere else.
18. The longer one.
    - Proves: only that note goes.
19. Wrong one, bring it back. And put everything back in Test, with no folders.
    - Proves: a mistake is undone whole, and notes leave their folders without a loss.
20. Make a note in Test for Noor and Sam's weekend with us: hello in English and in Arabic with emoji, a heading for each day with smaller ones inside, a line in italic, the old arrival time crossed out, my dad's saying as a quote with an indented line under it, a divider, the door and Wi-Fi setup as code exactly like this (code with an empty line, #, [[ and ``` in it), what to bring as bullets, house rules with dashes, arrival steps numbered, five tips each in its own color and a sixth just highlighted, a packing checklist four levels deep with some ticked, and a table of outings with day, city, price, booked, who drives, a map link and notes, one cell on two lines and one saying "car | train". The line that matters most is about Saturday: make it bold, underlined, pink, linked and tagged #visit.
    - Proves: every style, list, color, code and cell lands as by hand, and the code is the same to the sign.
21. In that note, number the packing list, turn the outings into a checklist with the booked ones ticked, and change Saturday to Sunday in the line that matters most.
    - Proves: order, levels and ticks move into the new kind of list, and the one word changes with every style kept.
22. Make them a checklist and a table again, one table per city, cheapest first, with a column for who pays.
    - By hand in Notes, while the AI works: tick a packing item and change a price. Proves: every row, tick, style and link is back, and the user's typing wins.
23. Show me every pen Notes has on one page in Test: pencil, pen, fountain pen, marker, monoline, crayon and watercolor, each thin, medium and thick, with its name by it.
    - Proves: each ink and thickness shows as named, and every name is whole.
24. Draw our garden from above in Test, every bed, plant and path named in full, arrows with words on them, the pond half under the old pear tree, and under it our year as one wide timeline of what we plant each month.
    - Proves: with no look named it comes in pencil with one neon accent, within a minute. Long names are whole, lines open around words, the pear tree covers the pond, nothing is cut off, and it reads with the Mac in light and in dark.
25. Draw the garden again from scratch, this time at night.
    - Proves: the new drawing takes the old one's place, and the note around it stays.
26. No, the first one was better, bring it back.
    - Proves: the first drawing returns exactly.
27. In my sketch, circle the photo and write "перший день" under it by hand.
    - Proves: the photo and the user's strokes stay exactly, and the words are readable and editable.
28. Sent together with Journay 1: 15: "In my Japan plan, day 8 we go to the aquarium."
    - Proves: a small change and a big rewrite at the same moment both land, or the reply shows what didn't.
29. Sent together with Journay 1: 16: "In my Japan plan, the Osaka hotel is ¥2,000 less a night."
    - Proves: two chats change the same prices, and both land once, or the reply shows both.
