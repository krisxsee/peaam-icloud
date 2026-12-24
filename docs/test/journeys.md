# Journeys
What we ask as a real user, judged by [acceptance.md](acceptance.md).
## Run
- Two chats, one agent each, messages in order, except the parallel message. Both run at once.
- Sonnet leads both chats as a real user in an incognito Cowork chat: the real connector through the Claude app in a browser, no scripts, no knowledge of the repo. It sends the next message once the reply ends, without analyzing it.
- Complete the chat through any failure.
- At the end, read every thinking and connector step in both chats: what was sent and came back. Read each note once: only asked parts change.
- Note anything slow, failed, repeated, unnecessary, misunderstood or unexpected, with enough detail to find its cause.
## Score
How natural Peaam is for an AI, counted for each message:
- **Right first time:** the note holds what was asked, with no second request.
- **Calls:** how many it took, and how many the request needed.
- **Wasted calls:** failed, repeated, or made only to check. The goal is 0.
- **Recovery:** after a refusal, the next call gets it right from the reply alone.
- **True:** what the AI tells the user is what the note holds.
- **Cost:** seconds and tokens.
## Chat 1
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
11. In two chats at once: "In my Japan plan, day 8 is a rest day." and "In my Japan plan, day 8 we go to the aquarium."
12. Show the hotels big and the other links small. Swap an Osaka photo for the Glico sign, move the PDF to the end, remove the Tokyo photos.
13. In the sketch, make the train line red and add Mt Fuji. Draw our Kyoto apartment's floor plan.
14. We're staying at Hoshinoya in Kyoto now. The previews take too much space. Put the Tokyo photos back and draw the route again from scratch.
15. Move the packing list to the top, swap Kyoto and Osaka, make every photo small and remove the recording.
16. The yen dropped 10%, update the euro prices and the total.
17. We packed everything except the chargers.
18. Sort the packing list by who carries what.
19. Make a short note with our flights: out Mar 28 at 10:40, back Apr 26 at 18:15. Put the packing list and each city in their own notes and keep them all in a Japan folder.
20. Put the packing list back in the plan and delete its note and the city ones.
21. Actually, bring the packing note back.
22. Where's my note with the Mt Fuji sketch? The one with the Glico sign in a photo?
23. Find my Kioto notes and the ones with videos.
24. What did I write today? What's in my Japan folder? Any other notes about trips like this?
25. What does the JR Pass guide say about seat reservations, and what's on the Glico photo?
26. Rename the packing note to Bags and the Japan folder to Japan 2027, and make a copy of the plan for my parents, without Hiroshima.
## Chat 2
Many short notes, one after another. Each "Then" is a message of its own.
Each line starts "In my Test notes,". After a change, the groups it touches; before a deploy, all.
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
