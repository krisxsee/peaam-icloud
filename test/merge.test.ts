// The user's changes and the AI's joined in one note, and an edit sent twice. Run: bun test
import { describe, expect, test } from "bun:test";
import { merge, readBy } from "../src/core/layout";
import { landed } from "../src/core/notes";
import { rule, type Random } from "./random";

describe("merge", () => {
  // Lines and tables, some reading the same. Every line a side writes is its own, and a row moves within its table or to another.
  const note = (r: Random, size: number) => r.times(2 + r.n(size * 3), (i) => r.pick([
    () => [`line ${i}`], () => [`line ${i}`], () => [`- [ ] line ${i} call the bank`], () => [r.pick(["", "- [ ] Gym", "---"])],
    () => ["| Item | Count |", "| - | - |", ...r.times(1 + r.n(4), (k) => `| line ${i} row ${k} | ${k} |`), ""],
  ])()).flat();
  function change(r: Random, base: string[], by: string, most: number) {
    const out = [...base], wrote: string[] = [], touched = new Set<string>();
    let moves = false;
    const row = (l?: string) => !!l?.includes(" row ");
    for (let i = 0; i <= r.n(most); i++) {
      const spots = out.flatMap((l, k) => (l.includes("line ") ? [k] : []));
      if (!spots.length) break;
      const at = r.pick(spots), text = `${by} ${i} ${r.n(1e9)}`, fresh = row(out[at]) ? `| ${text} row | ${i} |` : text, how = r.n(4);
      if (how === 0) { out.splice(at + 1, 0, fresh); wrote.push(fresh); continue; }
      touched.add(out[at]!);
      if (how === 1) { out[at] = fresh; wrote.push(fresh); }
      else {
        const [moved] = out.splice(at, 1), to = spots.filter((k) => k < at && row(out[k]) === row(moved));
        if (how === 3 && to.length) { out.splice(r.pick(to), 0, moved!); moves = true; }
      }
    }
    return { out, wrote: wrote.filter((l) => out.includes(l)), touched, moves };
  }
  rule("a user's line is never lost, and lines nobody removed stay once and in order", 30000, (r, size) => {
    const base = note(r, size), user = change(r, base, "user", size), ai = change(r, base, "ai", size);
    const { markdown, kept, user: report } = merge(base, user.out, ai.out, []), got = markdown.split("\n"), fail = (what: string) => { throw new Error(`${what}\n${JSON.stringify({ base, user: user.out, ai: ai.out, got, kept }, null, 1)}`); };
    const count = (l: string) => got.filter((g) => g === l).length;
    for (const l of user.wrote) if (count(l) !== 1) fail(`The user's "${l}" is there ${count(l)} times.`);
    const lines = base.filter((l) => l.includes("line ")), calm = lines.filter((l) => !user.touched.has(l) && !ai.touched.has(l));
    // Which of two swapped lines moved is anyone's guess, so order counts where nobody moved any.
    if (!user.moves && !ai.moves && got.filter((g) => calm.includes(g)).join() !== calm.join()) fail("Untouched lines changed.");
    for (const l of lines) {
      if (user.out.includes(l) && ai.out.includes(l) && count(l) !== 1) fail(`"${l}", which nobody removed, is there ${count(l)} times.`);
      if (!user.out.includes(l) && count(l)) fail(`"${l}", which the user removed, is back.`);
    }
    for (const l of lines) if (!ai.out.includes(l) && !user.touched.has(l) && count(l) && !kept.length && !report.some((u) => u.added.includes(l))) fail(`"${l}", which the AI removed, stayed silently.`);
    // What the AI wrote is in the note once or named as left out.
    for (const l of ai.wrote) if (count(l) !== 1 && !kept.some((k) => k.ai.includes(l))) fail(`The AI's "${l}" left silently.`);
    if (merge(base, base, ai.out, []).markdown !== ai.out.join("\n")) fail("With no change by the user, the AI's note isn't what it wrote.");
    if (merge(base, user.out, base, []).markdown !== user.out.join("\n")) fail("With no change by the AI, the user's note changed.");
  });
  test("a line both moved, or one moved where the user deleted, stays once", () => {
    for (const [base, user, ai, got] of [
      ["A B C D", "B A C D", "C B D", "A C B D"], ["A B C", "A X B", "B A", "A X B"], ["A B C", "B C", "C", "C"],
    ] as const) expect([base, user, ai, merge(base.split(" "), user.split(" "), ai.split(" "), []).markdown.split("\n").join(" ")]).toEqual([base, user, ai, got]);
  });
  test("a table the user changed while the AI changed and moved it stays one table with both changes", () => {
    const head = ["| Item | Count |", "| - | - |"], [milk, eggs, tea] = ["| Milk | 1 |", "| Eggs | 6 |", "| Tea | 3 |"] as const;
    const { markdown } = merge(["Trip", ...head, milk, eggs, "", "Hotel", "Food"], ["Trip", ...head, milk, eggs, tea, "", "Hotel", "Food"], ["Trip", "Hotel", "Food", ...head, "| Milk | 2 |", eggs, ""], []), lines = markdown.split("\n");
    expect(lines.filter((l) => l === head[0]).length).toBe(1);
    for (const l of ["Trip", "Hotel", "Food", "| Milk | 2 |", eggs, tea]) expect([l, lines.filter((g) => g === l).length]).toEqual([l, 1]);
  });
  test("a row the user edits while the AI moves it to another table stays as the user has it and is named, and joined tables keep the edit", () => {
    const head = ["| Item | Count |", "| - | - |"], [milk, eggs, soap, rope] = ["| Milk | 1 |", "| Eggs | 6 |", "| Soap | 2 |", "| Rope | 4 |"] as const;
    const base = [...head, milk, eggs, "", ...head, soap, rope], user = [...head, "| Milk | 3 |", eggs, "", ...head, soap, rope];
    const moved = merge(base, user, [...head, eggs, "", ...head, soap, rope, milk], []);
    expect(moved.markdown.split("\n")).toEqual(user);
    expect(moved.kept).toEqual([{ user: ["| Milk | 3 |"], ai: [milk] }]);
    // Joined into one table, the row comes along as the user has it.
    expect(merge(base, user, ["", ...head, soap, rope, milk, eggs], []).markdown.split("\n")).toEqual(["", ...head, soap, rope, "| Milk | 3 |", eggs]);
    // With the row left alone by the user, the move lands.
    expect(merge(base, [...user.with(2, milk), "Note"], [...head, eggs, "", ...head, soap, rope, milk], []).markdown.split("\n")).toEqual([...head, eggs, "", ...head, soap, rope, milk, "Note"]);
  });
  test("a user's line the AI also wrote stands once", () => {
    const { markdown } = merge(["Trip", "Hotel", "Food"], ["Trip", "Hotel", "Food", "Call bank"], ["Trip", "Hotel", "Snacks", "Call bank"], []);
    expect(markdown.split("\n")).toEqual(["Trip", "Hotel", "Snacks", "Call bank"]);
  });
  test("both sides change one table: rows from both stay", () => {
    const base = ["| Item | Count |", "| - | - |", "| Milk | 1 |", "| Eggs | 6 |"];
    const { markdown } = merge(base, [...base.slice(0, 2), "| Milk | 2 |", base[3]!], [...base, "| Tea | 3 |"], []);
    expect(markdown.split("\n")).toEqual([...base.slice(0, 2), "| Milk | 2 |", "| Eggs | 6 |", "| Tea | 3 |"]);
  });
});

describe("numbered lists", () => {
  const list = (items: string[], from = 1) => items.map((t, i) => `${from + i}. ${t}`), lines = (r: { markdown: string }) => r.markdown.split("\n");
  test("an item the user deletes while AI adds one is gone, and the others stand once", () => {
    const base = ["Trip", ...list(["Pack bags", "Buy tickets", "Call Anna"])], now = ["Trip", ...list(["Buy tickets", "Call Anna"])];
    for (const at of [0, 1, 2, 3]) {
      const items = ["Pack bags", "Buy tickets", "Call Anna"].toSpliced(at, 0, "Book hotel"), got = merge(base, now, ["Trip", ...list(items)], []);
      expect(lines(got)).toEqual(["Trip", ...list(items.filter((t) => t !== "Pack bags"))]);
      expect(got.kept).toEqual([]);
      expect(got.user).toEqual([{ removed: ["1. Pack bags"], added: [] }]);
    }
  });
  test("a list keeps the number it opens with, and takes a new one from AI", () => {
    const base = list(["A", "B", "C"], 5);
    expect(lines(merge(base, list(["B", "C"], 5), list(["A", "B", "C", "D"], 5), []))).toEqual(list(["B", "C", "D"], 5));
    expect(lines(merge(base, list(["A", "B2", "C"], 5), list(["A", "B", "C"], 2), []))).toEqual(list(["A", "B2", "C"], 2));
    // AI took the first line out and left the other numbers.
    expect(lines(merge(base, base, list(["B", "C"], 6), []))).toEqual(list(["B", "C"], 5));
  });
  test("a list AI splits counts on, also when the user edits or deletes an item", () => {
    const base = list(["A", "B", "C", "D"]), split = [...list(["A", "B"]), "Then", ...list(["C", "D"], 3)];
    expect(lines(merge(base, base, split, []))).toEqual(split);
    expect(lines(merge(base, list(["A", "B", "C later", "D"]), split, []))).toEqual([...list(["A", "B"]), "Then", ...list(["C later", "D"], 3)]);
    expect(lines(merge(base, list(["B", "C", "D"]), split, []))).toEqual(["1. B", "Then", ...list(["C", "D"], 2)]);
    const again = [...list(["A", "B"]), "Then", ...list(["C", "D"])];
    expect(lines(merge(base, base, again, []))).toEqual(again);
  });
  test("numbers in code stay as written", () => {
    const code = ["```", "7. seven", "9. nine", "```"];
    expect(lines(merge([...list(["A", "B"]), ...code], [...list(["B"]), ...code], [...list(["A", "B", "C"]), ...code], []))).toEqual([...list(["B", "C"]), ...code]);
  });
  test("a list AI puts in code keeps its numbers and what the user changed in it", () => {
    const base = list(["A", "B"]), code = ["```", ...base, "```"];
    expect(lines(merge(base, base, code, []))).toEqual(code);
    expect(lines(merge(base, list(["A", "B", "C"]), code, []))).toEqual(["```", ...list(["A", "B", "C"]), "```"]);
    expect(lines(merge(base, list(["A", "Bee"]), code, []))).toEqual(["```", ...list(["A", "Bee"]), "```"]);
    const was = ["T", "```", "3. it0", "4. it1", "```"];
    expect(lines(merge(was, was.toSpliced(3, 1), ["T", "4. it1", "```", "3. it0", "```"], []))).toEqual(was.toSpliced(3, 1));
  });
  test("the user's numbers stay when AI rewrites the line that opens the list", () => {
    const base = list(["A one", "B two", "C three", "D four"]), now = [...list(["A one", "B two"]), "Pause here", ...list(["C three", "D four"])];
    expect(lines(merge(base, now, base.with(2, "3. C three, soon"), []))).toEqual(now.with(3, "1. C three, soon"));
    expect(lines(merge(list(["A", "B"], 5), list(["A", "B"]), list(["A two", "B"], 5), []))).toEqual(list(["A two", "B"]));
  });
  test("a resent edit and an older read are known by the text of a list, not its numbers", () => {
    const was = list(["Pack", "Call"]).join("\n"), is = list(["Pack", "Call", "Book"]).join("\n");
    expect(landed({ was, is }, list(["Visa", "Pack", "Call", "Book"]).join("\n"))).toBe(true);
    expect(readBy([list(["Visa", "Pack", "Call"]).join("\n"), was], list(["Pack", "Call", "Book"]).join("\n"))).toBe(1);
    expect(landed({ was, is }, list(["Call", "Book"]).join("\n"))).toBe(true);
    const top = { was: list(["Pack bags", "Buy tickets", "Call Anna"]).join("\n"), is: list(["Lock door", "Pack bags", "Buy tickets", "Call Anna"]).join("\n") };
    expect(landed(top, list(["Pack bags", "Quilt x", "Buy tickets", "Call Anna"]).join("\n"))).toBe(false);
    // An edit of the numbers alone is known by them.
    const count = { was, is: list(["Pack", "Call"], 5).join("\n") };
    expect([landed(count, count.is), landed(count, was)]).toEqual([true, false]);
  });
  rule("items nobody removed stay once and in order, removed ones stay gone, and numbers count up", 20000, (r, size) => {
    const items = r.times(1 + r.n(size * 2), (i) => `item ${i} ${r.n(1e9)}`), from = r.pick([1, 1, 1, 5]);
    const change = (by: string) => {
      const out = [...items], wrote: string[] = [], gone: string[] = [];
      for (let i = 0; i <= r.n(size); i++) {
        if (r.n(2) && out.length > 1) gone.push(...out.splice(r.n(out.length), 1));
        else { const t = `${by} ${i} ${r.n(1e9)}`; wrote.push(t); out.splice(r.n(out.length + 1), 0, t); }
      }
      return { out, wrote: wrote.filter((t) => out.includes(t)), gone };
    };
    const user = change("user"), ai = change("ai"), { markdown, kept } = merge(["Title", ...list(items, from)], ["Title", ...list(user.out, from)], ["Title", ...list(ai.out, from)], []);
    const [head, ...got] = markdown.split("\n"), texts = got.map((l) => l.replace(/^\d+\. /, "")), fail = (what: string) => { throw new Error(`${what}\n${JSON.stringify({ items, user: user.out, ai: ai.out, got, kept }, null, 1)}`); };
    if (head !== "Title" || got.join() !== list(texts, from).join()) fail("The numbers don't count up.");
    for (const t of user.wrote) if (texts.filter((x) => x === t).length !== 1) fail(`The user's "${t}" isn't there once.`);
    for (const t of user.gone) if (texts.includes(t)) fail(`"${t}", which the user removed, is back.`);
    const calm = items.filter((t) => !user.gone.includes(t) && !ai.gone.includes(t));
    if (texts.filter((t) => calm.includes(t)).join() !== calm.join()) fail("Untouched items changed.");
    for (const t of ai.wrote) if (texts.filter((x) => x === t).length !== 1 && !kept.some((k) => k.ai.some((l) => l.endsWith(t)))) fail(`The AI's "${t}" left silently.`);
  });
});

describe("two chats on one note", () => {
  const old = "# Trip\nHotel by the river\nTrain at nine\nLunch in Asakusa", now = `${old}\nCall the bank about the card`;
  test("a rewrite from an older read keeps the line the user typed since", () => {
    const ai = old.replace("river", "park"), at = readBy([now, old], ai);
    expect(at).toBe(1);
    expect(merge([now, old][at]!.split("\n"), now.split("\n"), ai.split("\n"), []).markdown).toBe(now.replace("river", "park"));
    expect(readBy([now.replace("nine", "ten"), now, old], ai)).toBe(2);
    expect(readBy([old.replace("nine", "ten"), old], ai)).toBe(1);
  });
  test("a rewrite that read the line is free to keep, move, translate or shorten it", () => {
    for (const ai of [now.replace("river", "park"), "# Trip\n- [ ] Bank: call about card\nHotel by the river\nTrain at nine\nLunch in Asakusa", "# Поїздка\nГотель біля річки\nПотяг о дев'ятій\nОбід в Асакусі\nПодзвонити в банк", "# Trip\nHotel, train, lunch"]) expect([ai, readBy([now, old], ai)]).toEqual([ai, 0]);
  });
  rule("a rewrite is matched to the text it was made from", 10000, (r, size) => {
    const line = (by: string) => `${by} ${r.n(1e9)} ${r.n(1e9)}`, old = r.times(6 + r.n(size * 3), () => line("note"));
    const typed = r.times(1 + r.n(4), () => line("user")), now = [...old];
    for (const l of typed) now.splice(r.n(now.length + 1), 0, l);
    const rewrite = (from: string[]) => { const out = [...from], at = r.pick(out.flatMap((l, i) => (l.startsWith("note") ? [i] : []))); if (r.n(2)) out[at] = line("ai"); else out.splice(at, 1); return out.join("\n"); }, shown = [now.join("\n"), old.join("\n")];
    const got = [readBy(shown, rewrite(old)), readBy(shown, rewrite(now))].join();
    if (got !== "1,0") throw new Error(`Matched to ${got}\n${JSON.stringify({ old, now }, null, 1)}`);
  });
});

describe("the same edit sent again", () => {
  const was = "# Trip\n- [ ] Passports", is = `${was}\n- [ ] Call Ann`;
  test("is known as already in, also after the user adds a line", () => {
    expect(landed({ was, is }, is)).toBe(true);
    expect(landed({ was, is }, `${is}\nCall bank`)).toBe(true);
    expect(landed({ was, is }, "# Trip\n- [ ] Call Ann\n- [ ] Passports")).toBe(true);
  });
  test("runs when it never landed", () => {
    expect(landed({ was, is }, was)).toBe(false);
    expect(landed(null, is)).toBe(false);
  });
  test("is known as already in after the user ticks, rewrites, moves or removes some of what it added", () => {
    expect(landed({ was, is }, is.replace("[ ] Call Ann", "[x] Call Ann"))).toBe(true);
    expect(landed({ was, is }, is.replace("Call Ann", "Call Ann at 5"))).toBe(true);
    const list = `${was}\n- [ ] Tickets\n- [ ] Hotel\n- [ ] Visa`;
    expect(landed({ was, is: list }, "# Trip\n- [ ] Visa\n- [ ] Passports\n- [ ] Tickets")).toBe(true);
  });
  test("runs again when the user took it back, or moved the tick to a line that reads the same", () => {
    const gym = "# Week\n- [ ] Gym\nRest\n- [ ] Gym", ticked = "# Week\n- [x] Gym\nRest\n- [ ] Gym";
    expect(landed({ was: gym, is: ticked }, "# Week\n- [ ] Gym\nRest\n- [x] Gym")).toBe(false);
    const all = "# Trip\n- [x] Passports\n- [x] Tickets\n- [x] Visa";
    expect(landed({ was: all.replaceAll("[x]", "[ ]"), is: all }, all.replace("[x] Visa", "[ ] Visa"))).toBe(false);
  });
  test("is told apart from one that never landed, whatever the user does to the other lines", () => {
    for (let n = 0; n < 300; n++) {
      const base = Array.from({ length: 12 }, (_, i) => `- [ ] ${["Milk", "Call the bank", "Book a hotel"][i % 3]} ${i}`), at = n % 6;
      // The AI works on the first half, the user on the second.
      const ai = base.with(at, [`${base[at]}, today`, base[at]!.replace("[ ]", "[x]"), `${base[at]}\n- [ ] Buy bread`][n % 3]!), user = (lines: string[]) => {
        const out = [...lines], spot = 6 + (n * 7) % 6;
        if (n % 4 === 0) out.splice(spot, 1);
        else if (n % 4 === 1) out.splice(spot, 0, "- [ ] Water the plants");
        else if (n % 4 === 2) out.push(out.splice(spot, 1)[0]!);
        else out[spot] = out[spot]!.replace("[ ]", "[x]");
        return out.join("\n");
      }, intent = { was: base.join("\n"), is: ai.join("\n") };
      expect([n, landed(intent, user(ai)), landed(intent, user(base))]).toEqual([n, true, false]);
    }
  });
});
