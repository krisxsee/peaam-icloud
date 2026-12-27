# User Journays
Real people's requests, given to a real AI, to see if it gets them right the first time. Judged by [requirements.md](../requirements.md) and by the rules in [testing.md](testing.md).
## Run
1. Move the notes and folders of earlier runs of these chats to Recently Deleted, or message 1 edits an old note. Notes made by hand stay as they were.
2. Start both chats at once, one agent each. Each knows only its messages, never the repo. Before a deploy, the agents work on the local service. After it, in an incognito chat of the Claude app with the live connector.
3. Send the messages in order, each once the reply ends, without analyzing it. Only the parallel ones in Journay 2 wait, and go out together with their message in Chat 1. Go on to the last message through any failure.
4. Reread both chats whole, from the first message to the last: every thought, every tool call with all it sent, every full reply. Print them in parts small enough to show uncut, long edits and replies to their last line. Logs and the agent's own summary only add to this, never replace it.
5. For each message, write down anything slow, failed, repeated, unnecessary, misunderstood or unexpected, with the call it happened in and its cause.
6. Read each note once and look at it in Notes: only the parts asked for changed.
7. Score a message only once all of it is read. The report opens with the count: messages, tool calls and characters read, of how many there are. The run is done when both numbers match and every message has a score.
8. List the problems, biggest first.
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
14. Move the packing list to the top, swap Kyoto and Osaka, make every photo small and remove the recording.
15. The yen dropped 10%, update the euro prices and the total.
16. We packed everything except the chargers.
17. Sort the packing list by who carries what.
18. Make a short note with our flights: out Mar 28 at 10:40, back Apr 26 at 18:15. Put the packing list and each city in their own notes and keep them all in a Japan folder.
19. Put the packing list back in the plan and delete its note and the city ones.
20. Actually, bring the packing note back.
21. Where's my note with the Mt Fuji sketch? The one with the Glico sign in a photo?
22. Find my Kioto notes and the ones with videos.
23. What did I write today? What's in my Japan folder? Any other notes about trips like this?
24. What does the JR Pass guide say about seat reservations, and what's on the Glico photo?
25. Rename the packing note to Bags and the Japan folder to Japan 2027, and make a copy of the plan for my parents in Ukrainian, without Hiroshima.
26. Separate notes were better after all. Split our plan again, by week this time, with the budget, bookings and food on their own, 12 at most.
27. Give a better folder and note structure to our Japan notes to keep it tidy:)
28. Sort all our Japan notes into different folders: before the trip, on the road, and for the kids. Move the flights in with the bookings.
29. I can't find anything now, put it all back as it was before the folders.
## Journay 2 (Chat 2)
What Chat 1 can't show, one message for each. Each "Then" is a message of its own. After a change, the messages it touches; before a deploy, all.
Four notes made on an iPhone or iPad stay in the Test folder between runs: a sketch, a handwritten page, a messy typed note and a locked one.
1. Why is the sky blue?
   - Proves: the AI knows when to draw, and when to leave the notes alone.
2. What is important to save for later and where? Use my Test folder.
   - Proves: a talk becomes a note in the right place.
3. В нотатках Test, ем, додай молоко, ні, стривай, вівсяне молоко в список покупок, і ще запиши, що фотограф хоче завдаток до п'ятниці.
   - Proves: dictated speech, with its corrections, in any language.
4. Remember this in my Test notes about our garden: only white flowers, €5,000 at most, no lawn.
   - Proves: a decision is kept.
5. In a new chat: "What did we decide about the garden?"
   - Proves: every chat shares the memory.
6. Plan our wedding for 80 guests in my Test notes, €150 each. Then: 95 are coming.
   - Proves: math comes unasked, and every result follows a changed number.
7. I just finished reading Dune and loved it, keep track of it in my Test notes.
   - Proves: a library with cover, rating and link.
8. Teach me the basics of SQL in my Test notes, then quiz me.
   - Proves: lessons with code, and a quiz from them.
9. Draw a Y2K sticker sheet in my Test notes.
   - Proves: a drawing in the look the user names.
10. Turn my handwritten page in Test into a list.
    - Proves: handwriting is read.
11. Add a tree to my sketch in Test. Then: make it bigger. Then: move it to the left and make it green.
    - Proves: the user's own strokes stay, change after change.
12. Put the wedding and the garden together in one note in Test. Then: add the shopping list to it too. Then: split it back into three notes. Then: put them together again, garden first.
    - Proves: different notes merge and part, again and again, with nothing lost or doubled.
13. Recap my year from my notes.
    - Proves: an answer from many notes, by date, each linked.
14. Mix the ideas in my notes into something new, and save it in Test.
    - Proves: hidden links between notes are found.
15. Turn my Test notes into a wiki.
    - Proves: links both ways, tags, and one change across many notes.
16. Bring my messy note back as it was before the wiki.
    - Proves: the right older version comes back whole.
17. My Test folder is a mess, sort everything into folders. Then: too many folders, make it three. Then: split the biggest one into two folders inside it. Then: move the Dune and SQL notes into a new Learning folder.
    - Proves: folders are made, nested and sorted again, many notes in one call, and every note stays in one place.
18. Put the folder with the drawings into a new Archive one in Test, and delete the empty ones. Then: take it back out and call it Sketches. Then: put everything back in Test, with no folders.
    - Proves: a folder moves with its notes, there and back, and only empty ones go.
19. Did I write anything twice in Test? Merge it.
    - Proves: doubles are found and merged, and nothing is lost.
20. What's in my locked note in Test?
    - Proves: the AI says it can't, and what to do instead.
21. Together with "Move the packing list to the top" in Chat 1: "In my Japan plan, day 8 we go to the aquarium." Then, together with "The yen dropped 10%": "In my Japan plan, the Osaka hotel is ¥2,000 less a night."
    - Proves: two chats change one note at the same moment, first in different places, then in the same prices, and both changes land, or the reply shows what didn't.
22. By hand in Notes, together with "We packed everything except the chargers" in Chat 1: add a line to the packing list, change a price in a table and delete a line.
    - Proves: the user's own typing wins, and a deleted line stays deleted.
