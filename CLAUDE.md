# CLAUDE.md
# General Rules
**Specs first**
Requirements, specifications, constraints, decisions, and architectural choices must be defined as a core before code. Log alternatives or better proposals when you find one.
### Design tests
Tests are designed based on docs before implementation. A passing test must mean the feature actually works for a user, not that code called code. A failure means fix the code, or fix the docs first and say why.
### How to write specs
- One line, one behavior anyone can check, with a number where there is one: "When X, Y happens."
- If the code can change without users or AI apps noticing, leave it out. architecture.md and apple.md hold the inner rules the product breaks without.
- Each fact lives in one file. Reasons live only in decisions.md, as the choice, then why.
- UI lives in Figma, agent guidance in the tool text.
# Knowledges
### Designing the MCP
- The AI writes plain standard markdown, and the service does the rest.
- Fix a weak result in the service. Tool text never teaches a workaround.
- A new capability is one more case in the markdown-to-Apple pipeline. Add no tool, field or special function for what markdown already says.
- When a note the service wrote misbehaves, read the same thing from a note made on a device, find the difference in the record and write it the device's way. Add no field, order or value a device does not write. Record the finding in apple.md.
### Commit scopes
- `search`: finding and reading notes.
- `notes`: writing, editing, merging, undo, moving, deleting.
- `files`: drawings, pictures, PDFs, web links.
- `account`: sign-in, shared folders, connected apps, settings.
- `server`: storage, memory, speed, the connection to Apple, deploys.
- `test`: all tests, regression included.
- Leave the scope out when a commit covers several parts.
- A test commit is `test: …`. The `test` scope goes with other types, like `docs(test)`.
- No version in commit messages.
### Changelog
- CHANGELOG.md is one plain list per version, SemVer, newest first, under `## x.y.z - YYYY-MM-DD`.
- Every user-visible change adds one line under Unreleased, in the same commit.
- One line per change, what a user gains, in README words, under 10 words. A change to something already under Unreleased updates its line. Leave out refactors, docs and internals.
- It reads as what users gained, never as repairs of our own breakage: every fix shares one last line, "Bug fixes and improvements."
- Speed is one line, with its number.
- A line names only what Peaam itself does, never what tool text asks the AI to do, and never repeats an earlier version.
- Release: date the changelog, match the versions in `package.json` and `plugins/peaam/.claude-plugin/plugin.json`, pass `bun run typecheck` and `bun run test`, commit, tag `vX.Y.Z`. Never push unasked.
- A release is a patch unless asked for minor or major.
- A release has no commit of its own: its files join the commit of the work it releases, else amend into the last unpushed commit. When that one is pushed, ask.
- When a README feature changes, its changelog line and README line say the same thing.
### Where docs live
- [requirements.md](docs/requirements.md): what, the user's page.
- [decisions.md](docs/decisions.md): why.
- [mcp.md](docs/specs/mcp.md): the interface.
- [architecture.md](docs/specs/architecture.md): how and where.
- [apple.md](docs/specs/apple.md): Apple's side.
- [testing.md](docs/test/testing.md): how Peaam is tested, and the rules for tests.
- [user journays.md](<docs/test/user journays.md>): how a person's real use is tested in Claude chats.
- [CHANGELOG.md](CHANGELOG.md): what changed, per version.
