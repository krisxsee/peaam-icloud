import { fromBinary } from "@bufbuild/protobuf";
import { decompressNoteDocument } from "./noteText.js";
import { parseVersionedDocument } from "./versionedDocument.js";
import { DocumentSchema, type Index } from "./gen/crdt_pb.js";

/** The sidebar order of a folder's subfolders, from its `MergeableDataEncrypted` (`AccountData` holds the top level):
 * an ordered set whose entries each name a folder id and point to a sort key; a smaller key sits higher. */
export function folderOrder(base64: string): string[] {
  try {
    const doc = fromBinary(DocumentSchema, parseVersionedDocument(decompressNoteDocument(Buffer.from(base64, "base64"))).data);
    const entries = (doc.object[0]?.orderedSet?.element ?? []).flatMap((e) => {
      const id = doc.object[e.value?.objectIndex ?? -1]?.custom?.mapEntry[0]?.value?.stringValue;
      const key = doc.object[e.index?.contents?.objectIndex ?? -1]?.index;
      return id && key ? [{ id, key }] : [];
    });
    return entries.sort((a, b) => compareKeys(a.key, b.key)).map((e) => e.id);
  } catch {
    return [];
  }
}

// Keys compare element by element, by number and then replica, as fractional positions do.
function compareKeys(a: Index, b: Index): number {
  for (let i = 0; i < Math.max(a.element.length, b.element.length); i++) {
    const x = a.element[i], y = b.element[i];
    if (!x || !y) return x ? 1 : -1;
    if (x.integer !== y.integer) return x.integer < y.integer ? -1 : 1;
    if (x.replicaIndex !== y.replicaIndex) return x.replicaIndex < y.replicaIndex ? -1 : 1;
  }
  return 0;
}
