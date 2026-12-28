// Notes and their math, written and read back by Peaam's own code, over a store in memory for Apple's records. Whether Apple takes them is for test/apple.ts. Run: bun test
import { describe, expect, test } from "bun:test";
import { applyTextEdit, type NoteDocument } from "../src/apple/codec/noteDocument";
import { rule } from "./random";
import { OTHER, words, line, note, everything, MESS, context, pack, unpack, open, read, write, save, own, fresh, times, served, useApple } from "./icloud";

useApple();

describe("notes", () => {
  rule("a note reads back as written, and after each edit by either writer only what was asked differs (20.4, 27.8)", 40, async (r, size) => {
    const { call, make, raw, store, text, reads, written, used } = fresh(), food = await used("Food\nRamen");
    let want = everything(r, size, food);
    const reference = await make(want), id = reference.slice(5);
    expect(await text(reference)).toBe(want);
    for (let i = 0; i < 4; i++) {
      const old = r.pick(own(want));
      if (r.n(2)) {
        const next = r.pick([line(r), `${old} more`, `${old}\n${line(r)}`, `${line(r)}\n${old}`]);
        // A new line beside a table, code or a list would join it, so it takes the old line's place only at its own kind.
        const to = /^(\||\d)/.test(old) || /\n/.test(next) ? `${old} more` : next;
        expect((await call("edit", { reference, edits: [{ old, new: to }] })).failed).toBe(false);
        want = want.replace(old, () => to);
      } else {
        // The user types a digit on a device, at the end of a line's number.
        const word = /Line \d+/.exec(old)![0], doc = unpack(raw(id));
        applyTextEdit(doc, doc.text.replace(word, `${word}0`), { replicaId: OTHER });
        if (old.startsWith("|")) continue;
        store(id, pack(doc));
        want = want.replace(word, `${word}0`);
      }
      expect(await text(reference)).toBe(want);
    }
    const before = written(), chat = await reads(reference);
    expect((await call("edit", { reference: chat.reference, markdown: chat.seen })).failed).toBe(false);
    expect([await text(reference), written()]).toEqual([want, before]);
  });
  rule("any earlier version comes back exactly, styles and files too, and so does the one it replaced (31.3)", 20, async (r, size) => {
    const site = served({ "https://peaam.com/list.txt": { name: "List.txt" } });
    try {
      const { call, make, raw, store, text } = fresh(), reference = await make(`${note(r, size)}\n![List.txt](https://peaam.com/list.txt)`), id = reference.slice(5), versions = new Map<string, string>();
      for (let i = 0; i < 2 + r.n(4); i++) {
        if (i && !r.n(3)) { const doc = unpack(raw(id)); applyTextEdit(doc, doc.text.replace("Trip", `Trip ${i}`), { replicaId: OTHER }); store(id, pack(doc)); }
        const was = await text(reference), file = /^!\[List\.txt\].*$/m.exec(was)?.[0];
        const edit = file && !r.n(3) ? { old: file, new: "No list" } : { old: r.pick(own(was)) ?? "# Trip", new: "" };
        const done = await call("edit", { reference, edits: [edit.new ? edit : { old: edit.old, new: `${edit.old}\n${line(r)}` }] });
        expect(done.failed).toBe(false);
        const [at, undo] = times(done.text);
        versions.set(undo!, was).set(at!, await text(reference));
      }
      for (let i = 0; i < 3; i++) {
        const [at, want] = r.pick([...versions]), left = await text(reference), back = await call("edit", { reference, restore: at });
        expect([at, await text(reference)]).toEqual([at, want]);
        const undo = times(back.text)[1];
        if (want === left) continue;
        await call("edit", { reference, restore: undo });
        expect(await text(reference)).toBe(left);
      }
    } finally { site.mockRestore(); }
  });
  rule("the user and the AI change one note at once: the user's lines all stay, and the AI's are in or named (29.1, 29.2, 29.3)", 40, async (r, size) => {
    // One line between two that stay, which both writers change in every case.
    const shared = "Line 0 both", { call, make, raw, store, text, reads } = fresh(), reference = await make(`${note(r, size)}\n### Both\nAbove\n${shared}\nBelow`), id = reference.slice(5), { reference: chat, seen: base } = await reads(reference);
    const change = (by: string) => {
      const lines = base.split("\n"), wrote: string[] = [], gone: string[] = [], at = new Map<string, string>(), mine = new Set<string>();
      for (let i = 0; i < 1 + r.n(size); i++) {
        // A writer touches each line once.
        const made = `${by} Line ${r.n(1e9)}`, places = lines.flatMap((l, k) => (l.includes("Line ") && l !== shared && !mine.has(l) ? [k] : [])), k = places.length ? r.pick(places) : 0, old = lines[k]!;
        if (!k || !r.n(3)) { lines.splice(k + 1, 0, made); wrote.push(made); mine.add(made); }
        else if (/^- \[[ x]\] /.test(old) && r.n(2)) { lines[k] = old.replace(/\[([ x])\]/, (_, done) => (done === "x" ? "[ ]" : "[x]")); wrote.push(lines[k]!); mine.add(lines[k]!); }
        else if (r.n(2)) { lines[k] = `${made} ${words(r, 2)}`; wrote.push(lines[k]!); at.set(old, lines[k]!); mine.add(lines[k]!); }
        else { lines.splice(k, 1); gone.push(old); }
      }
      const both = `${by} Line ${r.n(1e9)} both`;
      lines[lines.indexOf(shared)] = both;
      wrote.push(both);
      at.set(shared, both);
      return { text: lines.join("\n"), wrote: wrote.filter((l) => lines.includes(l)), gone, at };
    };
    const user = change("User"), ai = change("AI");
    store(id, (await save(raw(id), open(raw(id)).markdown, user.text, OTHER)).bytes);
    const reply = await call("edit", { reference: chat, markdown: ai.text });
    expect(reply.failed).toBe(false);
    const got = (await text(reference)).split("\n"), times_ = (l: string) => got.filter((g) => g === l).length, named = (l: string) => reply.text.includes(/(User|AI) Line \d+|Line \d+/.exec(l)![0]);
    for (const l of user.wrote) expect([l, times_(l)]).toEqual([l, 1]);
    for (const l of user.gone) expect([l, got.includes(l)]).toEqual([l, false]);
    for (const l of ai.wrote) if (times_(l) !== 1) expect([l, "named", named(l)]).toEqual([l, "named", true]);
    const theirsBoth = user.at.get(shared)!, mineBoth = ai.at.get(shared)!;
    expect([times_(theirsBoth), times_(mineBoth), named(theirsBoth), named(mineBoth)]).toEqual([1, 0, true, true]);
    // Both changed one line, with the lines beside it left alone: the user's stands, and the reply shows both.
    const lines = base.split("\n"), alone = (text: string, old: string, now: string) => { const k = lines.indexOf(old); return `\n${text}\n`.includes(`\n${[lines[k - 1], now, lines[k + 1]].filter((l) => l !== undefined).join("\n")}\n`); };
    for (const [old, theirs] of user.at) { const mine = ai.at.get(old); if (mine && alone(user.text, old, theirs) && alone(ai.text, old, mine)) expect([theirs, times_(mine), named(theirs), mine, named(mine)]).toEqual([theirs, 0, true, mine, true]); }
  });
  rule("broken markdown loses no word, and an edit beside it leaves it as it was", 150, async (r, size) => {
    const mess = r.times(size * 3, (i) => (r.n(4) ? r.pick(MESS) : `kept${i}x `)).join(r.pick(["", "", " "]));
    const { call, text } = fresh(), made = await call("create", { folder: "Ideas", markdown: `Title\nLine 1\n${mess}` });
    expect([mess, made.failed && made.text]).toEqual([mess, false]);
    const reference = `note:${/note:([0-9A-F-]{36})/.exec(made.text)![1]}`, seen = await text(reference);
    // A code fence's language is left out, as Notes code has none.
    const sent = mess.replace(/^([ \t>]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?(?:`{3,}(?=[^`\n]*$)|~{3,})[ \t]*)\S*(?=[ \t]*$|[ \t]+(?:\{|[\w-]+=))/gm, "$1");
    for (const [word] of sent.matchAll(/kept\d+x/g)) if (!seen.includes(word) && !made.text.includes(word)) throw new Error(`${word} is lost:\n${mess}\nreads\n${seen}`);
    expect((await call("edit", { reference, edits: [{ old: "Line 1", new: "Line 1\nLine 2" }] })).failed).toBe(false);
    expect([mess, await text(reference)]).toEqual([mess, seen.replace("Line 1", "Line 1\nLine 2")]);
  });
  test("inline code lands as plain words, and a # or [[ in it makes no tag or link", async () => {
    const asked: string[] = [], ctx = context({ tagsReady: true, link: async (raw) => (asked.push(raw), null) }), bytes = await write("Trip\nRun `npm test`, not **`#build`** or <code>[[Home]]</code>", ctx);
    expect(read(bytes)).toBe("Trip\nRun npm test, not **#build** or [[Home]]");
    expect(asked).toEqual([]);
    expect(unpack(bytes).attributeRuns.some((run) => run.font || run.emphasis || run.attachmentInfo)).toBe(false);
  });
  test("a reply says when inline code landed plain, in a line, an edit or a table, and only then", async () => {
    const { call, make, records } = fresh(), said = async (tool: string, args: object) => { const { text } = await call(tool, args); return [/inline code/i.test(text), /reads as sent/i.test(text)]; };
    const made = async (markdown: string) => said("create", { folder: "Ideas", markdown });
    expect(await made("# Setup\nRun `npm test` first")).toEqual([true, false]);
    expect(await made("# Setup\n| Step | Run |\n|---|---|\n| One | `npm test` |")).toEqual([true, false]);
    expect(await made("# Setup\nRun npm test first\n```\nnpm test\n```")).toEqual([false, true]);
    const reference = await make("# Trip\nRun `one`\nTwo\nThree");
    expect(await made("# Setup\nSee\n| Tag |\n|---|\n| `#build` |")).toEqual([true, false]);
    expect((await call("search", {})).text).not.toMatch(/Tags in use:.*#build/);
    expect(await said("edit", { reference, edits: [{ old: "Two", new: "Two `2`" }] })).toEqual([true, false]);
    expect(await said("edit", { reference, edits: [{ old: "Three", new: "Four" }] })).toEqual([false, true]);
    expect(records("com.apple.notes.inlinetextattachment.hashtag")).toEqual([]);
  });
  test("three dashes on their own line are Apple's divider, also one a device made", async () => {
    const { call, make, device, raw, text, embed, records } = fresh(), written = "Trip\n---\nDay 1\n```\n---\n```", reference = await make(written);
    expect(await text(reference)).toBe(`# ${written}`);
    const b64 = (t: string) => ({ value: Buffer.from(t).toString("base64") }), divider = "com.apple.notes.inlinetextattachment.dividerline";
    expect(records(divider).map((r) => [r.fields.AltTextEncrypted.value, r.fields.TokenContentIdentifierEncrypted.value])).toEqual([[b64("---").value, b64(divider).value]]);
    const id = device("Walk\n\uFFFC\nDay 2");
    embed(id, unpack(raw(id)), [{ uti: divider, fields: { AltTextEncrypted: b64("---"), TokenContentIdentifierEncrypted: b64(divider) } }]);
    const made = await text(`note:${id}`);
    expect(made).toContain("\n---\nDay 2");
    expect((await call("edit", { reference: `note:${id}`, edits: [{ old: "Day 2", new: "Day 3" }] })).failed).toBe(false);
    expect(await text(`note:${id}`)).toBe(made.replace("Day 2", "Day 3"));
    expect([records(divider).length, unpack(raw(id)).text.includes("\uFFFC")]).toEqual([2, true]);
  });
  test("text a user typed that looks like markdown stays as typed", async () => {
    const { call, device, raw, text, reads, written } = fresh(), typed = "Trip\nHotel\n```\n[[see you]]\n**not bold**\n# not a heading\n- [ ] not a box\n| not | a table |\nFood", id = device(typed), { reference, seen: was } = await reads(`note:${id}`);
    const before = written();
    expect((await call("edit", { reference, markdown: was })).failed).toBe(false);
    expect([unpack(raw(id)).text.trimEnd(), written()]).toEqual([typed, before]);
    expect((await call("edit", { reference, edits: [{ old: "Hotel", new: "Hotel, 2 nights" }] })).failed).toBe(false);
    expect(unpack(raw(id)).text.trimEnd()).toBe(typed.replace("Hotel", "Hotel, 2 nights"));
    expect(await text(reference)).toBe(was.replace("Hotel", "Hotel, 2 nights"));
  });
});

describe("math", () => {
  test("math the AI writes is stored as written, for Notes to work out (22.1, 22.3)", async () => {
    const math = "price = 40\nprice * 2 = 80\ntotal = price + 10\n12 + 30 =\nLunch: 4 × 15 = 60 and a tip\n**7 + 8 = 15**", { make, raw, text } = fresh(), reference = await make(`# Budget\n${math}`);
    const doc = unpack(raw(reference.slice(5)));
    expect([doc.text.trimEnd(), doc.attributeRuns.filter((run) => run.attachmentInfo)]).toEqual([`Budget\n${math.replace(/\*\*/g, "")}`, []]);
    expect(await text(reference)).toBe(`# Budget\n${math}`);
  });

  // A device's answer, as the Apple notes spec stores it.
  const answer = (value: string) => ({ uti: "com.apple.notes.inlinetextattachment.calculateresult", fields: { MinimumSupportedNotesVersion: { value: 15 }, AltTextEncrypted: { value: Buffer.from(`\u200E\u2009=\u2009${value}`).toString("base64") }, TokenContentIdentifierEncrypted: { value: Buffer.from("ICInlineAttachmentCalculateStateValidLTR").toString("base64") } } });
  const answers = (doc: NoteDocument) => doc.attributeRuns.flatMap((run) => (run.attachmentInfo ? [run.attachmentInfo.attachmentIdentifier] : []));

  test("a device's answers stay when the AI changes their line or another, and read with ordinary spaces (22.1, 22.4)", async () => {
    const { call, device, raw, text, embed, records } = fresh(), id = device("Title\nprice = 40\ntotal = price * 2\uFFFC\n4 × 15\uFFFC and a tip"), reference = `note:${id}`;
    embed(id, unpack(raw(id)), [answer("80"), answer("60")]);
    expect(await text(reference)).toBe("Title\nprice = 40\ntotal = price * 2 = 80\n4 × 15 = 60 and a tip");
    const was = answers(unpack(raw(id)));
    expect((await call("edit", { reference, edits: [{ old: "price = 40", new: "price = 50" }, { old: "and a tip", new: "and a big tip" }] })).failed).toBe(false);
    expect(await text(reference)).toBe("Title\nprice = 50\ntotal = price * 2 = 80\n4 × 15 = 60 and a big tip");
    expect([answers(unpack(raw(id))), records("com.apple.notes.inlinetextattachment.calculateresult").map((r) => r.fields.Deleted?.value ?? 0)]).toEqual([was, [0, 0]]);
  });

  test("an answer styled on a device reads without stray marks, and its style survives an edit", async () => {
    for (const [mark, style] of [["**", "bold"], ["*", "italic"], ["~~", "strikethrough"]] as const) for (const kind of ["### ", "## ", "- ", ""]) {
      const { call, device, raw, store, text, embed } = fresh(), id = device("x"), reference = `note:${id}`;
      store(id, await write(`Title\nfees = 12 * 80\n${kind}fees ${mark}X${mark}`));
      const doc = unpack(raw(id));
      doc.text = doc.text.replace("X", "\uFFFC");
      embed(id, doc, [answer("960")]);
      const shown = async () => (await text(reference)).split("\n")[2]!, was = await shown(), styled = () => !!open(raw(id)).format[2]!.spans.at(-1)?.[style];
      // The style reads as its mark, or as its tag where markdown would misread it, around the value.
      const tag = style[0], marked = new RegExp(`(${mark.replace(/\*/g, "\\*")}|<${tag}>)\\s*= 960\\s*(${mark.replace(/\*/g, "\\*")}|</${tag}>)`);
      expect([kind, was, marked.test(was), styled()]).toEqual([kind, was, true, true]);
      const ids = answers(unpack(raw(id)));
      expect((await call("edit", { reference, edits: [{ old: was, new: was.replace("fees", "all fees") }] })).failed).toBe(false);
      expect([await shown(), answers(unpack(raw(id))), styled()]).toEqual([was.replace("fees", "all fees"), ids, true]);
    }
  });
});
