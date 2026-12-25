# 🌀 Peaam
Cowork with Apple Notes. Think together with Claude, ChatGPT or any other favorite AI tool. Create, find and synthesize on the go. Open source and running at [peaam.com](https://peaam.com).

---

**Enjoying Peaam?** ⭐

<a href="https://buymeacoffee.com/krisxsee"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy me a coffee" height="48"></a>


## What you get
- **Work with your voice.** Just talk. Your notes get written, fixed and organized hands-free.
- **Rich notes.** Works with headings, checklists, tables, highlights, links, tags, drawings, math and code.
- **Any attachment.** Opens photos, scans and PDFs, or brings them in from the web.
- **Cloud based.** Works with iPhone, iPad and Mac, even while they sleep.
- **Deep search.** Finds words in notes, tables, file names and text inside images, scans or handwriting.
- **Control access.** Pick the folders AI works with. Update access any time.
- **Edit together.** Write in the same note as AI. Your changes stay.
- **Easy undo.** Brings back earlier versions of a note for 7 days.
- **Tidy folders.** Sorts notes into folders, merges and splits them, adds tags.
## Use cases
- **Tidy up.** Sort and clean up your messy notes, so many become a few clear ones.
- **Skip the copy-paste.** Ask AI to save the useful part of a chat straight to your notes, formatted and in the right place.
- **Year recap.** See what your year was about: the themes, the wins and the ideas you forgot.
- **Context you own.** A Notes folder you choose becomes the shared brain for all chats and AI apps.
- **Idea collider.** Bump your notes together to find hidden links and turn them into something new.
- **Personal wiki.** Turn scattered notes into a wiki, linked both ways, so every idea stays within reach.
- **Library.** Keep track of what you read, watch and play, with ratings and links to your notes.
- **Study buddy.** Learn with lessons in your notes, and quizzes to check you've got it.
- **Draw together.** Draw diagrams and doodles in your note, and turn your handwriting into notes and back.
- **Plan anything.** Plan a trip, a wedding or a move in chat, and keep the note up to date as you talk.
## Connect
Beta address: `https://peaam.com/mcp`
- **Claude** (any plan, Free allows one connector): on the web, Customize > Connectors > Add > Add custom connector. Then use it on any device.
- **ChatGPT** (web): [Plugins](https://chatgpt.com/plugins) > Add > Add custom MCP server, name it Peaam, paste the address > Create as a plugin > Continue to Peaam.
- **Grok Build, VS Code, LM Studio**: one-click buttons in Settings > Connect.
- **Any other AI app**: add the address as a remote MCP server.

Sign in with your Apple ID, pick folders, ask.

> [!IMPORTANT]
> Peaam needs iCloud web access. To turn it on: iPhone Settings > your name > iCloud > iCloud.com > Allow Data Access.

## Trust
Your notes stay in Apple. We keep only what's needed to work with your notes.
- Your Apple password never leaves your browser. A separate key made from it opens your stored data, can't sign in to Apple, and is never stored.
- Stored data is locked with your own key. Our key and disk alone open nothing.
- Works with Advanced Data Protection, approved on your device.
- Your AI reaches only the folders you share. Password-locked notes stay read-only.
- One account never sees another's data.
- For 7 days, an earlier version of a note can come back, exactly as it was. Deleted notes go to Recently Deleted.
- Sign out, or 30 idle days, deletes everything we hold.

> [!NOTE]
> Found a way to break one? Report it through [GitHub](https://github.com/krisxsee/peaam-icloud/security/advisories/new)

> [!WARNING]
> Apple's API is unofficial and may change. Apple Notes is a trademark of Apple Inc.
## Self-host
One process, one SQLite file on a persistent disk, behind HTTPS. Generate a key once with `openssl rand -base64 32` and keep it safe, outside the data disk: a new key cannot open stored data.

```bash
docker build -t peaam .
docker run -p 3000:3000 -v notes-data:/data -e BASE_URL=https://notes.example.com -e DATA_KEY=your-key peaam
```

Then connect `{BASE_URL}/mcp`. `GET /healthz` answers `ok`.

| Variable | Meaning |
| --- | --- |
| `BASE_URL` | Public HTTPS origin. Required in production. |
| `DATA_KEY` | 32 random bytes, base64. Mixed into every account's locks. Required in production. |
| `DATA_DIR` | Database folder. Default `data`, Docker uses `/data`. |
| `PORT` | Default 3000. |

Every push to main deploys the hosted service, so the [deploy runs](https://github.com/krisxsee/peaam-icloud/actions/workflows/deploy.yml) show which commit is live.
## Develop
Needs [Bun](https://bun.sh) 1.3 or later.

```bash
bun install
cp .env.example .env.local   # set BASE_URL
bun run dev
```

Claude and ChatGPT need a public HTTPS address: point a [cloudflared](https://github.com/cloudflare/cloudflared) tunnel at port 3000 and set it as `BASE_URL` in `.env.local`. Check types with `bun run typecheck`.
## Docs
[changelog](CHANGELOG.md), [contributing](CONTRIBUTING.md), [requirements](docs/requirements.md), [decisions](docs/decisions.md), [architecture](docs/specs/architecture.md), [MCP](docs/specs/mcp.md), [Apple](docs/specs/apple.md), [acceptance](docs/test/acceptance.md), [agent-native](docs/test/agent-native.md), [regression](docs/test/regression.md).
## License
AGPL-3.0. Use, change, self-host. A modified version offered as a service must publish its source. Contributions come under the [CLA](CLA.md).

Built on discoveries from [apple_cloud_notes_parser](https://github.com/threeplanetssoftware/apple_cloud_notes_parser), [icloud-md](https://github.com/coddingtonbear/icloud-md) and [Notes-Of-Fruit](https://github.com/ericmigi/Notes-Of-Fruit).
