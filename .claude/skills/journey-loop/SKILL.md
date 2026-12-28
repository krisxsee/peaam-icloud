---
name: journey-loop
description: Test, fix and retest Peaam with the journey and debugger agents until both journeys pass the bar. Only the user starts it.
disable-model-invocation: true
argument-hint: "[messages or chats to run] [--model sonnet|opus|…]"
---
Run the journey loop for peaam-icloud, in ~/Desktop/peaam-icloud. Asked for: "$ARGUMENTS". Empty means both of the user's journeys, on Sonnet.
Agents can't start agents, so this session runs the loop. Never deploy, push or commit in it.

**The bar: done when one whole run of both journeys has every message**
- Right first time, and true: the note holds what was asked, and the reply says what the note holds, with no ids, times or code.
- Agent-native: calls no more than the request needs, 0 wasted calls, no hint needed, no tool avoided, no workaround invented, and any refusal fixed by the next call from the reply alone.
- Native notes: each looks as if made by hand on the device, with no markdown signs showing, and only the parts asked for changed.
- Quick: no call over 10 seconds, no turn over 2 minutes.

**Loop**
1. Start one `journey` agent per chat at once, in parallel, with what was asked, the loop number and, from loop 2 on, `data/journey-fixes.md`. The tunnel stays open across loops, so the user signs in once; close it only at the end.
2. Reread both chats yourself in Chrome, from the first message to the last: every reply, every tool call opened with all it sent and got back. Log anything unusual the reports missed, then read `data/journey-report.md` and `data/journey-report-2.md` whole. Tell the user in one line: loop, messages sent of how many, messages under the bar, faults left. Never say a run started or ran until the report or `data/journey-live.md` shows a message sent.
3. Any message under the bar: start the `debugger` agent. Then go back to 1, retesting first the messages its hand-back names.
4. Once the retests pass, run both journeys whole. Done only when that run meets the bar.
5. Stop early, and say why, when a loop fixed nothing new, the same problem failed three loops, every fault left needs the user's decision, or Apple's load is over its limit.
6. End with one short message: loops run, faults fixed, faults left, proposals for the user, the files changed, and that nothing is committed.
