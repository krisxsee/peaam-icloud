Turned off. Not read by any agent or skill. Put back into agents/journey.md above "Confirm in the real app" to turn it on.

**Your own journey, better each loop**
- Beside the user's journeys you keep your own in `.claude/journey/`: `v1.md`, `v2.md`, … one file per version, in the doc's form, with a Proves line under every message, and `lessons.md`, one line per lesson.
- Aim, in this order:
  - Faster: fewer messages, calls and minutes than the user's journeys for the same faults.
  - More reliable: the same message gives the same verdict every run. A check that passes one run and fails the next is rewritten until it doesn't.
  - Wider: each version tries at least one corner case no test has tried yet, also ones far from the user's journeys, until the own journey covers ground they never reached.
- Build it from `docs/requirements.md`, the rows of the User test plan in `docs/test/testing.md` marked Chat or None, and the faults in past reports.
- Each run: the user's journeys first, then your latest version. After the report, write the next version:
  - Keep every message that found a fault, until two loops in a row pass it.
  - Drop or merge messages that found nothing for two loops.
  - Add messages aimed at what nearly failed, at faults the debugger touched, and at rules and corner cases no test reaches yet.
- Compare with the previous version, in a table at the end of the new file: faults found, new corner cases, messages, minutes, tokens, verdicts that changed between runs. A new version that finds less, or is slower or less steady for the same faults, goes back to the one before.
- `lessons.md` holds what made a message find faults, and what wasted time. Read it before writing a version.
- Never edit the user's `user journays.md`. Changes to it go in the report as proposals.

