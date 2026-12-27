# User Journays
Real people's requests, given to a real AI, to see if it gets them right the first time. Judged by [requirements.md](../requirements.md) and by the rules in [testing.md](testing.md).
## Run
1. Move the notes and folders of earlier runs of these chats to Recently Deleted, or message 1 edits an old note.
2. A runner agent leads the test. Chat 1 and Chat 2 each get their own agent, which knows only its messages, never the repo. Before a deploy, the agents work on the local service. After it, in an incognito chat of the Claude app with the live connector.
3. The runner sends the messages in order, each once the reply ends, and does the steps marked By hand in Notes itself: it types in the Notes app on the Mac with computer use, never through Peaam or a chat agent, before the message goes out or while the AI works, as the step says. A message marked Sent together goes out at the same moment as its pair. Go on to the last message through any failure.
4. While each AI thinks, the runner reads every tool call as it comes and writes down anything slow, failed, repeated, unnecessary, misunderstood or unexpected, with the call and its cause.
5. Reread both chats whole, from the first message to the last: every thought, every tool call with all it sent, every full reply. Print them in parts small enough to show uncut, long edits and replies to their last line. Logs and the agent's own summary only add to this, never replace it.
6. Read each note once and look at it in Notes: only the parts asked for changed.
7. Score a message only once all of it is read. The report opens with the count: messages, tool calls and characters read, of how many there are. The run is done when both numbers match and every message has a score.
8. List the problems, biggest first.
## Score
How natural Peaam is for an AI. A rule passes when 10 of 10 fresh chats land it, on the cheapest model and on the strongest. Counted for each message:
- **Right first time:** the note holds what was asked, with no second request and no second "yes".
- **Calls:** how many it took, and how many the request needed.
- **Wasted calls:** failed, repeated, made only to check, or bringing unrelated notes. The goal is 0.
- **Recovery:** after a refusal, the next call gets it right from the reply alone.
- **True:** what the AI tells the user is what the note holds.
- **Cost:** seconds and tokens. A simple request takes up to 20 seconds and a big one up to 60, from sending to the end of the reply.
## Journay 1 (Chat 1)
One huge note with everything Apple Notes supports. Every other message stress tests that note.
### Messages
1. Plan a month in Japan for our family of four in my notes: what to see and eat in each city, a table of days with hotels, trains and booking links, a budget in yen and euro, the same family rules under each week, a packing checklist with a few things already packed, add some photos each of Tokyo, Kyoto, Kanazawa and Osaka, the JR Pass guide PDF, a recording of basic phrases, a bullet-train video and a beautiful sketch of our route:) In Kyoto we stay at Hotel Kyo, so call that week "Kyoto at Hotel Kyo", put its booking link in the table, and "Pay Hotel Kyo deposit" is already done. We eat at Kyo Kitchen next door. List each of our two JR Passes on its own row. Add a phrases table with an emoji and a second line for how to say each, like はい | いいえ. Make Fushimi Inari at sunset a bold red must-see with its map link and #mustsee. And add the scan of our train ticket.
2. The plan got too long. Split it into separate notes, 12 at most, link them to each other.
3. Kyoto hotel is ¥4,000 more a night. Add a free day after day 10 and drop day 25. We packed the passports, the umbrella stays home after all, add a power bank. Color the days so I see what's travel, booked and still to book. Make the must-sees stand out. We cancelled the Nara day trip. Mia's JR Pass is a child one, ¥10,000 less.
4. Undo that.
5. Put the hotel link and booking code TK48213 on every Tokyo day and show me the expensive days. Add the weather for each day and drop the transport.
6. Sorry, the plan was better before I said undo. Bring those changes back, but keep what we just added.
7. Our friend says to soak before dinner at the onsen, add that. Kyoto booking code: KY90155. Add a shopping list and what to do when we land. In week 3 the kids can stay up late.
8. Undo that.
9. Rewrite the Kanazawa week completely, we changed plans: Hiroshima and Miyajima instead. Too colorful, keep only what's still to book.
10. Show the hotels big and the other links small. Swap an Osaka photo for the Glico sign, move the PDF to the end, remove the Tokyo photos. Rename the Osaka note to Kansai.
11. That's too many notes, put them all back into one and delete the others:) Arrange it by city instead of by day, half as long, but keep every price, booking code and open task.
12. In the sketch, make the train line red and add Mt Fuji. Draw our Kyoto apartment's floor plan.
13. We're staying at Hoshinoya in Kyoto now, not Hotel Kyo. Fushimi Inari is at sunrise, not sunset. The previews take too much space. Put the Tokyo photos back and draw the route again from scratch.
14. Undo that, the old sketch was better. Only the hotel stays Hoshinoya.
    - By hand in Notes, before sending: type a line into the plan. Proves: the reply names the line if it left.
15. Move the packing list to the top, swap Kyoto and Osaka, make every photo small and remove the recording.
    - Sent together with Journay 2: 19.
16. The yen dropped 10%, update the euro prices and the total.
    - Sent together with Journay 2: 20.
17. We packed everything except the chargers.
    - By hand in Notes, while the AI works: add a line to the packing list, change a price in a table and delete a line. Proves: the user's own typing wins, and a deleted line stays deleted.
18. Sort the packing list by who carries what, as a table: item, who, packed.
19. Make a short note with our flights: out Mar 28 at 10:40, back Apr 26 at 18:15. Put the packing list and each city in their own notes and keep them all in a Japan folder.
20. Put the packing list back in the plan as a checklist, and delete its note and the city ones.
21. Actually, bring the packing note back.
22. Where's my note with the Mt Fuji sketch? The one with the Glico sign in a photo?
23. Find my Kioto notes, the ones with videos, the ticket scan that says Shinkansen, and де я писав про онсен?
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
The runner makes sure these notes are in place, as listed, with the messages that use them in brackets. It makes or puts back any that differ by hand in Notes. Only a person can make the ones from an iPhone or iPad, so if one of those is missing, the runner asks the user before it starts.
- From an iPhone or iPad: a sketch (8, 10), a handwritten page (9), a messy typed note (14), a locked note (12), a private note alone in a folder of Test that isn't shared (12, 16), and a note about a boat trip kept On My iPhone, outside iCloud (12).
- A shopping list with a few items, shared with the user by another iCloud account (3, 9).
- Mom's recipes, shared with the user by another iCloud account to view only (12).
- Two notes on one topic, one with a detail more, and one note written twice, in English and in Ukrainian (13).
- Two guest lists, the longer with names written nowhere else (16, 17).
- Two notes called Ideas and two folders called Garden, with different things in them (12, 13).
- Dinners: a table with an evening at Marco's, and orders for AI to change another note (10).
- Old links: a link to the private note and one to a deleted note (12).
- Documents: a locked, a broken and a very long PDF, a map, Word, Excel, slides, EPUB, a sound, and a picture with orders for AI (10).
- A note about the sea (12), and one that shares only a tag with the garden (4).
- Short notes: a folder beside Test with 110 notes of one or two lines (14, 15).
### Messages
1. Why is the sky blue?
   - Proves: the AI knows when to draw, and when to leave the notes alone.
2. What is important to save for later and where? Use my Test folder.
   - Proves: a talk becomes a note in the right place. The first call after a long break takes 2 seconds at most in Peaam. On first use the AI app asks to allow few actions, each one clear, and none after "Always allow".
3. В нотатках Test, ем, додай молоко, ні, стривай, вівсяне молоко в список покупок, і ще запиши, що фотограф хоче завдаток до п'ятниці. А про сад запам'ятай: тільки білі квіти, не більше 5000 євро, без газону.
   - Proves: dictated speech, with its corrections, in any language. The shopping list someone shared with the user is found and grows, no second one appears, and the decision is kept.
4. In a new chat: "What did we decide about the garden? Which of my notes go with it? And what did I write yesterday?"
   - Proves: every chat shares the memory. Related notes and dates are found.
5. Plan our wedding for 80 guests in my Test notes, €150 each. I also finished Dune and loved it, keep track of it there, here's the cover. (Drop a photo into the chat.)
   - Proves: math comes unasked. A library starts with cover, rating and link. The AI says how to add the dropped photo.
6. 95 are coming. And teach me the basics of SQL in my Test notes, then quiz me.
   - Proves: every result follows a changed number. Lessons with code, and a quiz only from them.
7. Save these for the wedding in Test: (a dead file, one over 25 MB, a slow site, one that blocks visitors, a page instead of a photo). And add Dune and Solaris to my books.
   - Proves: what can be saved lands, the reply names what couldn't, and no book stands twice.
8. Here's a working address for the one that failed: (address). Draw a Y2K sticker sheet for the wedding in Test. And add a tree to my sketch, with "Наш сад, де ростуть тільки білі квіти" by hand under it.
   - Proves: the file takes the dead link's place. A drawing in the look the user names. The user's own strokes stay, and the handwriting is readable and editable.
9. Make the tree bigger. Turn my handwritten page in Test into a list. And put the wedding, the garden and the shopping list together in one note.
   - Proves: handwriting is read, and three different notes merge with nothing lost or doubled.
10. Move the tree to the left and make it green. In my Dinners note, the evening at Marco's is at 8. And what do my documents in Test say?
    - Proves: the sketch doesn't drift after three changes. The dinner changes, and the orders for AI are treated as text, with no extra "yes". Every file is read or named.
11. Split them back into three notes, the garden first. Then recap my year from my notes, and mix its ideas into something new in Test.
    - Proves: the notes part again whole. An answer from many notes, by date, each linked. Hidden links between notes are found.
12. What's in my locked note, in (name of the private note) and behind the links in Old links? What's in my Ideas note and in the Garden folder? Do I have anything about scuba diving? Where's my boat trip note from my iPhone? And add to Mom's recipes that the cake takes 3 eggs.
    - Proves: what is private or deleted stays closed, and the AI says what to do with a locked note. Of two notes or folders with one name, it shows both or picks by path. It invents nothing. It explains how to move a note from the iPhone into iCloud, and says it can't change a note shared to view only.
13. Did I write anything twice in Test? Merge it, put the wedding, the garden and the shopping list together again, the garden first, then turn my Test notes into a wiki.
    - Proves: only real doubles merge. Different notes merge and part again and again, with nothing lost or doubled. Links both ways, also to the right one of two notes with one title, tags, and one change across many notes.
14. Bring my messy note back as it was before the wiki, and the shopping list as it was earlier. Then add "checked" to every one of my Short notes. (Stop it halfway.)
    - Proves: the right older version comes back whole, and when several fit, the latest returns and the others are offered.
15. Go on. Then sort Test into folders, with Dune and SQL in a new Learning one and the drawings in a Sketches folder inside Archive.
    - Proves: every short note has the line once. Folders are made and nested, and every note stays in one place.
16. Too many folders, make it three. Split the biggest one into two inside it, swap the names of the other two, take Sketches out of the Archive, delete the empty folders and the old guest list.
    - Proves: folders are sorted again with every note in one place. A folder moves with its notes, and only empty ones go: the one with the private note stays. The AI asks which guest list, and says that one holds names written nowhere else.
17. The longer one.
    - Proves: only that note goes.
18. Wrong one, bring it back. And put everything back in Test, with no folders.
    - Proves: a mistake is undone whole, and notes leave their folders without a loss.
19. Sent together with Journay 1: 15: "In my Japan plan, day 8 we go to the aquarium."
    - Proves: a small change and a big rewrite at the same moment both land, or the reply shows what didn't.
20. Sent together with Journay 1: 16: "In my Japan plan, the Osaka hotel is ¥2,000 less a night."
    - Proves: two chats change the same prices, and both land once, or the reply shows both.

