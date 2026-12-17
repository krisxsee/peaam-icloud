import { randomBytes } from "node:crypto";
import { encodeTableDocument, gridFromTableDocument, parseTableDocument, roundTrippedTable, EMPTY_CELL, type FormattedCell, type TableDocument } from "./decodeTableRecord.js";
import { gridsEqual } from "./markdownTable.js";
import { applyTableEdit } from "./tableEdit.js";

// An empty 1x1 table as a device first saves it: one author, no history. Every new table grows from it: columns, then rows, then content, each step through the round-trip gate.
const SEED_1X1 = "H4sIAAAAAAAAE7VTTWjUQBROZrfp7LRqGGrFwYupPyW1a1zFgwehZltdbLeSpN48pNnpmiWbLMmk2oMXBUFRRGqlKgUPnuyhoOhBFMGTiAfx5+ZdTwpePHhYyf65NhG9OIdM5nvfe9/3JnmQw48R5ESOrCEkoDTkRB5z5ESlCEUiQw7vknYorTWa8GgvIkAeA4UnAkxhoAhEgGkMFEgE2IOBgshADiMRASU6AdJS6qARN9VBs9oezBGxcYqsNfZhngwiCDmxXq/XN4kc6byT/gqCgAgQYCDyv50Aucqf5y/xKECn0DhOfX3+NKFuhPBipNzYh8GflGQAeTwAOSwev7H/ys0DR/VbF9+8eHjt01vc7KMXAyXd7qML6+301u0u9b/cbfgyfX8FHdv4IDP/7tXK8veWkwwGSs86dxGWSXSXJv0ItbhA6SOjlRHIk91QwEPSdlUzzFmHqp4TVt287VOL2Z47SeeY4Wl2+TSToF2iLrPZgtRnUcdpMgMpMzNTyBfcEj0rCZaveWcCKWP57eig5SfVldIBdebkLZZXzZq1mkOzqpY3skW9GFZnqZ8Q0Jlvu2V5cywQycuD62BVM8KaQ+XhGK7Rsh0w6k+FDrNPmk5IJ6kZMHnoH5gxdVUzfErlrYlw0SvFM4p63mRmMkzlfb9g12M0yBZU1fHCkr7gWrZbnp6tUIuNWcyet9nC+Dx1WXeH7ZQJM2BRhk6d5m3rLCouxZmGMRaWbE+jlueXousd+TsnO+Gb5WokvTOJbPimG1i+XWM6bdK6vmWT1vrV4oGC2gjkxFXh9dL7pfzi7euL9w7fJR9y4uXPaffjnakfq9aFvr27jjzJiWsvv7nLB9W1Z+VJNHDuEcnFRjgXG5tD2xBBseo4GjMA+Z/JuikEOwUAAA==";

export function buildTableDocument(grid: readonly FormattedCell[][], replicaId: Uint8Array): Buffer {
  const cols = grid[0]?.length ?? 0;
  const emptyRow = (): FormattedCell[] => Array.from({ length: cols }, () => EMPTY_CELL);
  const steps: (readonly FormattedCell[][])[] = [];
  if (cols > 1) steps.push([emptyRow()]);
  if (grid.length > 1) steps.push(Array.from({ length: grid.length }, emptyRow));
  steps.push(grid);
  let doc = seedFor(replicaId);
  let encoded!: Buffer;
  for (const target of steps) {
    applyTableEdit(doc, target, replicaId);
    encoded = encodeTableDocument(doc);
    const next = roundTrippedTable(encoded);
    if (!next) throw new Error("New table failed its round-trip gate.");
    doc = next;
  }
  if (!gridsEqual(gridFromTableDocument(doc), grid)) throw new Error("New table did not decode to the requested cells.");
  return encoded;
}

// The seed as the writer's own: its author becomes the writer, its row and column ids new, as a device mints them.
function seedFor(replicaId: Uint8Array): TableDocument {
  const doc = parseTableDocument(Buffer.from(SEED_1X1, "base64"));
  const ids = doc.document.uuidItem;
  const fresh = new Map(ids.map((id, i) => [Buffer.from(id).toString("hex"), i === 0 ? replicaId : new Uint8Array(randomBytes(16))]));
  const renew = (id: Uint8Array) => id.set(fresh.get(Buffer.from(id).toString("hex")) ?? id);
  for (const id of ids) renew(id);
  for (const clock of doc.document.ttTimestamp?.clock ?? []) renew(clock.replicaUUID);
  for (const o of doc.objects) for (const a of o.tsOrderedSet?.array?.array?.attachments ?? []) renew(a.contents);
  return doc;
}
