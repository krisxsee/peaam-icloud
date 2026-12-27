# CLAUDE.md
Follow every rule and principle when responding.
# General Rules
**Specs first**
Requirements, specifications, constraints, decisions, and architectural choices must be defined as a core before code. Log alternatives or better proposals when you find one.
### Design tests
Acceptance, stress, and unit tests are designed based on docs before implementation. A passing test must mean the feature actually works for a user, not that code called code. A failure means fix the code, or fix the docs first and say why.
### Docs and comments style
Prefer one liners. Plain logic, everyday language. Cut every word. Affirmative phrasing over negative statements. Active voice over passive. No clichéd figures of speech. No em dashes, no blank lines around headers. No preamble, no narration, no code, and no jargon.
- State the fact, then stop. Cut any ending that explains, reassures or sells: "Stored data is encrypted.", without "Our key and disk alone open nothing."
- Keep a reason only when the reader would act differently without it.
- Write only what the code does. Check it before you write it.
- This holds for docs, changelogs, comments and page text.
### How to write specs
- Describe the product as it is now, as if written today. History lives in git.
- One line, one behavior anyone can check, with a number where there is one: "When X, Y happens."
- If the code can change without users or AI apps noticing, leave it out. architecture.md and apple.md hold the inner rules the product breaks without.
- Each fact lives in one file. Reasons live only in decisions.md, as the choice, then why.
- UI lives in Figma, agent guidance in the tool text.
- Change a line in place before adding one. Delete what stops being true.
# Code Principles
### Excellence is not negotiable. Quality over speed. Follow YAGNI principles
### Quality
No half solutions. Finish everything until it's 100% functional. Fix the root cause, not the symptom. No band-aids. Follow through until completely done and verified working.
### Precision
Dissolve complexity without significant value. Fewest dependencies, abstractions, conditions and hardcodes. Match existing patterns. Fit the architecture, don't fight it. Reuse before creating. Deletion before addition. Clear intent over clever code.
### Standards
Instant performance. Fewest passes over the same work. Prefer platform-native solutions over custom implementations. Never leave placeholders or incomplete implementations behind. Verify, then commit; no broken code in commit.
### Commit style
All lowercase. type: what was done in 1-7 words. Types: feat, fix, refactor, perf, docs, chore. One line only, nothing else.
# Knowledges
### Regression testing
- A run takes 1 minute at most.
- The fewest notes and calls possible.
- As reliable as possible, and covering the product well.
- No fake Apple.
### Testing the MCP
Test only on the deployed service, and only when the user asks for a test. Never ask the user to sign in, open a session or check anything.
- Haiku and Sonnet do every test as the `notes-user` agent, which holds only Apple Notes and the web, never the codebase. They get only a folder and plain, brief messages as a user would write them, with no hint about tools, search or formatting. A hint hides the fault the test should find. Your own hand-written calls prove nothing.
- Judge only by requirements.md, mcp.md and what the Notes app shows. Anything else about Apple Notes is a guess: ask the user, never state it.
- Judge by rereading each whole chat with every tool call and reply, as docs/test/agent-native.md "Run" says; the agent's summary can overstate. `data/dev-mcp.log.jsonl` adds times and errors. Check each note in the Notes app with background app tools only. Never take over the screen.
- Dev server not running: `bun run dev`. `.mcp.json` runs `.claude/mcp-proxy.ts`; code changes apply on the next call, with no sign-in or restart. New tool wording reaches agents only in a new session, never through a reconnect, so test new wording from a fresh session.
- No scripts, unit tests or curl on internal modules (`AppleClient`, store, core, codec) to check how an AI uses the tools: scripts know the syntax that agents must guess. `bun test` checks Peaam's own code on them, without Apple.
- Each agent works in one folder, Test/haiku or Test/sonnet, and leaves its notes there. Notes outside them are read-only.
- Test once, when the change is finished, as docs/test/agent-native.md "Run" says.
- Chat 1 and Chat 2 in docs/test/agent-native.md set the messages. The first note must read well as it lands; fix a flaw there in the service, never with another message.
- A copy proves only copying. Send many items in one call rather than one call each.
### Git
All lowercase. type: what was done in 1-7 words. Types: feat, fix, refactor, perf, docs, chore. One line only, nothing else.
### Changelog
- CHANGELOG.md follows Keep a Changelog 2.0.0 and SemVer: newest first, `## x.y.z - YYYY-MM-DD`.
- Every user-visible change adds one line under Unreleased, in the same commit.
- Group lines under Added, Changed, Deprecated, Removed, Fixed, Security, in that order.
- One line per change, what a user notices, in README words. Leave out refactors, docs and internals.
- Release: date the changelog, match the versions, commit, tag `vX.Y.Z`. No version in commit messages.
- Bump means a minor version, (0.0.1), unless specified. After 0.9.9 goes 1.0.0.
- When a README feature changes, its changelog line and README line say the same thing.
### Where docs live
- [requirements.md](docs/requirements.md): what, the user's page.
- [decisions.md](docs/decisions.md): why.
- [mcp.md](docs/specs/mcp.md): the interface.
- [architecture.md](docs/specs/architecture.md): how and where.
- [apple.md](docs/specs/apple.md): Apple's side.
- [acceptance.md](docs/test/acceptance.md): what a user sees pass.
- [agent-native.md](docs/test/agent-native.md): what a user asks, and how well AI does it.
- [regression.md](docs/test/regression.md): what must keep working.
- [CHANGELOG.md](CHANGELOG.md): what changed, per version.
