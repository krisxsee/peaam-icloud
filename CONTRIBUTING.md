# Contributing
## Report a bug
- Open an [issue](https://github.com/krisxsee/peaam-icloud/issues/new): what you asked your AI, what happened, what you expected.
- Keep note content, passwords and personal data out of it.
- Send security flaws through a [private report](https://github.com/krisxsee/peaam-icloud/security/advisories/new).
## Propose a change
- For anything bigger than a small fix, open an issue first, so we agree on it before you build.
- Update [requirements](docs/requirements.md) or the spec your change touches in the same pull request.
## Pull requests
- One topic per pull request, from a branch in your fork.
- Run `bun run typecheck` and `bun test` before you push.
- Commit messages are all lowercase, `type(scope): what was done in 1-7 words`. Types: feat, fix, refactor, perf, docs, test, build, ci, revert, chore.
- A change users notice adds one line to [CHANGELOG.md](CHANGELOG.md) under Unreleased.
- [CLAUDE.md](CLAUDE.md) holds the rules for specs, tools, test design and the changelog.
## License and CLA
- Peaam is AGPL-3.0, and its maintainer also runs a hosted version.
- Before your first pull request merges, accept the [Contributor License Agreement](CLA.md) by writing in the pull request: `I have read CLA.md and agree to it.`
- You keep the copyright to your work. The CLA lets the maintainer ship it in Peaam under any license, the hosted version included.
