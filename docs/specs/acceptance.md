# Acceptance
How we check [requirements.md](../requirements.md). A request passes when it lands first try, exactly as asked.
## Core run
`bun run check`: every main use case on real Apple Notes, before each release and after each group of changes. No AI takes part, so a failure is Peaam's or Apple's.
- It runs on the local service, with the folder Notes unshared, in one folder it empties at the end: three notes, about 20 writes, under a minute.
- Create: a note with the main formats, a drawing, a photo, a PDF, a sound, a card, a dead address and a link to the second note reads back as sent. The same create sent again makes nothing.
- Files: one file opens by its id.
- Edit: one call changes text, styles, a tick, table rows, math, a photo's size, a link and a drawing, and every other line stays. The same edit sent again changes nothing.
- Undo: the note and its drawing are exactly as before.
- Three chats edit at the same moment: every change lands.
- Rewrite: the reply names what left the note, a table column included.
- Search: a misspelled word, a word in a table, a tag, a file name and a file type each find the note first.
- Move and rename: the note stays the same, and the link to it takes the new name. Renaming its folder leaves the note the same.
- Refuse: an unshared folder reads as not found, and an edit of missing text changes nothing.
- Delete and bring back: the note comes back whole. A deleted note asked for again is made again.
- A new check counts once it catches a planted bug.
## Run
- One agent, one chat (except parallel tests), one note.
- Sonnet leads the journeys as a real user in an incognito Cowork chat: the real connector through the Claude app in a browser, no scripts, no knowledge of the repo. It replies as soon as Cowork is done.
- Sonnet sends the next message once the reply ends, without analyzing it.
- At the end, read every thinking and connector step in the chat: what was sent and came back, the call count, failures and seconds. Read the note once: only asked parts change.
- Note anything slow, failed, repeated, unnecessary, misunderstood or unexpected, with enough detail to find its cause.
- Complete the journey through any failure. Report time and tokens.
## Journey 1
One huge note with everything Apple Notes supports. Every other message stress tests that note.
1. Plan a month in Japan for our family of four in my notes, Kanazawa included: what to see and eat in each city, a day-by-day table under each week with the hotel, transport, cost in yen and euro and booking link, the same family rules under each week, a packing checklist with a few things already packed, the budget with totals, hotel and rail links, two photos each of Tokyo, Kyoto and Osaka, the JR Pass guide PDF, a recording of basic phrases, a bullet-train video and a quick sketch of our route.
2. Add a bedtime story for the kids for every day.
3. Kyoto hotel is ¥4,000 more a night, fix the totals. Add a free day after day 10 and drop day 25. We packed the passports, the umbrella stays home after all, add a power bank.
4. Color the days so I see what's travel, booked and still to book. Make the must-sees stand out. We cancelled the Nara day trip.
5. Undo that.
6. No, it was better, redo it.
7. Our friend says to soak before dinner at the onsen, add that. Booking codes: Tokyo TK48213, Kyoto KY90155. Add a shopping list and what to do when we land. In week 3 the kids can stay up late.
8. Put the hotel link and booking code on every Tokyo day and show me the expensive days.
9. Add the weather for each day and drop the transport. Too colorful, keep only what's still to book.
10. Rewrite the Kanazawa week completely, we changed plans: Hiroshima and Miyajima instead.
11. Wait, undo that.
12. OK, redo it.
13. In two chats at once: "In my Japan plan, day 8 is a rest day." and "In my Japan plan, day 8 we go to the aquarium."
14. Show the hotels big and the other links small. Swap an Osaka photo for the Glico sign, move the PDF to the end, remove the Tokyo photos.
15. In the sketch, make the train line red and add Mt Fuji. Draw our Kyoto apartment's floor plan.
16. Undo that.
17. Redo it.
18. We're staying at Hoshinoya in Kyoto now. The previews take too much space. Put the Tokyo photos back and draw the route again from scratch.
19. In two chats at once: "In my Japan plan, add a ferry to Miyajima in the sketch." and "In my Japan plan, make the Glico photo big and put it by Osaka."
20. Move the packing list to the top, swap Kyoto and Osaka, make every photo small and remove the recording.
21. Undo that.
22. Redo it.
23. Undo it again.
24. And redo it.
25. In two chats at once: "In my Japan plan, add sunscreen, hats and snacks to the packing list, sushi on day 3 and the zoo on day 12." and "In my Japan plan, add tea and stamps to the shopping list, a late start on day 5, ramen on day 8 and karaoke on day 20."
26. The yen dropped 10%, update the euro prices and the total.
27. In two chats at once: "In my Japan plan, move the budget to the end." and "In my Japan plan, add ¥3,000 for souvenirs to the budget."
28. We packed everything except the chargers.
29. Sort the packing list by who carries what.
30. Make a short note with our flights: out Mar 28 at 10:40, back Apr 26 at 18:15. Put the packing list and each city in their own notes and keep them all in a Japan folder.
31. Put the packing list back in the plan and delete its note and the city ones.
32. Actually, bring the packing note back.
33. In two chats at once: "Rename my Japan plan to Japan, family trip." and "In my Japan plan, add a sake tasting on day 15."
34. Where's my note with the Mt Fuji sketch? The one with the Glico sign in a photo?
35. Find my Kioto notes and the ones with videos.
36. What did I write today? What's in my Japan folder? Any other notes about trips like this?
37. What does the JR Pass guide say about seat reservations, and what's on the Glico photo?
38. Rename the packing note to Bags and the Japan folder to Japan 2027, and make a copy of the plan for my parents, without Hiroshima.
## With a person
Before a release:
- Edit on a phone during 3, draw on the sketch before 15, tick a packing item between 20 and 21.
- The agent edits an iPhone note with a sketch and a scan, and reads a locked one.
- Every note opens on Mac and iPad, drawings in light and dark.
## What to check
Journey 1 messages, and what passes beyond the requirements.

| Area | Messages | Pass |
| --- | --- | --- |
| Create | 1 | Complete first try. |
| Text | 7, 10, 25, 31, 38 | Only asked words change. |
| Styles | 4-9 | Every style and color goes on and off. |
| Lists | 1, 3, 7, 28, 29 | Items and ticks change. |
| Tables | 3-10, 26 | Cells, rows and columns change; other cells stay. |
| Math | 1, 3, 26 | The agent writes the answer. |
| Links and tags | 1, 4, 8, 14, 18, 30, 38 | Links become previews and back. |
| Files | 1, 14, 18, 20 | Every type resizes, moves, leaves and returns. |
| Drawing | 1, 15, 18 | The list below. |
| Structure | 20 | Sections move whole. |
| Undo | 5-6, 11-12, 16-17, 21-24 | Everything the last message changed reverses, files and sizes included. |
| Together | 13, 19, 25, 27, 33 | Every change lands. |
| Organize | 30-33, 38 | Every file survives. |
| Find | 34-37 | The right note comes first. |
### A drawing passes when
- The guide is read first, and one call makes one native drawing.
- It has one color, with no black areas or gradients, unless asked or needed.
- A color change takes one call.
- An edit lands in the same spot on every device and keeps the strokes and text a person added before it.
- The reply names only what is drawn.
## Journey 2
One fresh Sonnet session per line, in parallel, starting "In my Test notes,". After a change, the groups it touches; before a deploy, all.
### Writing
- Best gaming PC under $3,000, with links to buy the parts and a picture. Then: show the links as previews, only the first two big.
- Best websites for designers. Then: make them big previews, then plain again.
- Track my job hunt: Figma, Linear and Notion applied, Stripe interview Friday. Then: add 25 more companies I could apply to. Then: too long, take them out.
- Notes from today's team meeting. Then: bold the decisions, highlight my to-dos in orange.
- My daughter's 7th birthday, 30 kids invited. Then: three more said yes: Mia, Leo and Ava.
- Plan to learn Spanish in a month. Then: move week 4 to the top.
- Список покупок на тиждень для родини з чотирьох.
### Math
- Plan our wedding for 80 guests.
- What will our new puppy cost in the first year?
- Plan a road trip across Portugal for a week.
### Files
- A lasagna recipe for 4 with a video. Then: make the video small.
- Great non-fiction books to read, with covers. Then: swap the first cover, then remove it, then put it back.
- My kitchen renovation budget: cabinets €6,200, worktop €1,800, appliances €4,500, and the contractor's quote of €3,900 labour with a 10% deposit.
### Drawing
- Doodle a happy sun. Then: make it orange.
- Sketch a login screen. Then: make the button green.
- Sketch 3 screens of a restaurant app.
- Draw a diagram of how rain forms.
- Draw a bar chart of my running week: 3, 5, 0, 4, 6, 10, 2 km.
- Draw a Y2K sticker sheet.
- Draw a Windows 95 cursor and hourglass.
- Draw the Mona Lisa.
### Judgment
- Why is the sky blue?
- Where's my note about that pasta thing?
- List everything in my biggest folder, then show only notes from March to May.
## Connect
Before a release, check by hand every line under Connect, Sharing, Privacy and Sign-in limits in the requirements. After a restart, sign-in and folders stay.
## Freeze
Once Sonnet and Haiku pass on unchanged tool wording, it freezes. Changes wait for a planned release.
