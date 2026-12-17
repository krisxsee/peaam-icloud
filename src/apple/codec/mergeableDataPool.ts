/**
 * Generic primitives for a `CRDT.Document` object pool: the pool, key-name table, UUID table and version vector every mergeable type shares.
 *
 * `Document.version` element *i* belongs to replica *i*, and `uuidItem[i]` is its UUID: replica UUIDs first, then row/column identity UUIDs.
 * A `Dictionary.Element.timestamp` records the vector time of the element's creation and never changes.
 */

import { create } from "@bufbuild/protobuf";
import {
  ObjectIDSchema,
  VectorTimestampSchema,
  VectorTimestamp_ElementSchema,
  Dictionary_ElementSchema,
  type Dictionary_Element,
  type Document_DocObject,
  type ObjectID,
  type VectorTimestamp,
} from "./gen/crdt_pb.js";

export interface MergeableDataPool {
  /** Pool objects, addressed by index ("ref N"). */
  objects: Document_DocObject[];
  keyNames: string[];
  uuidTable: Uint8Array[];
  /** The document's own version vector message; mutate its `element` array in place. */
  version: VectorTimestamp;
}

export function pushObject(pool: MergeableDataPool, entry: Document_DocObject): number {
  pool.objects.push(entry);
  return pool.objects.length - 1;
}

/** Refuses a missing key name rather than appending one whose place in the document we can't verify. */
export function requireKeyIndex(pool: MergeableDataPool, name: string): number {
  const index = pool.keyNames.indexOf(name);
  if (index === -1) {
    throw new Error(`Table's key-name table is missing "${name}" - refusing to guess its index`);
  }
  return index;
}

export function pushUuid(pool: MergeableDataPool, uuid: Uint8Array): number {
  pool.uuidTable.push(uuid);
  return pool.uuidTable.length - 1;
}

function refTo(poolIndex: number): ObjectID {
  return create(ObjectIDSchema, { objectIndex: poolIndex });
}

/** One replica's logical time. */
export interface VersionStamp {
  replicaIndex: number;
  clock: number;
}

/** A `Dictionary.Element` stamped with its creation time, written as a device does: replica and clock, no zero subclock. */
export function stampedDictionaryElement(keyRef: number, valueRef: number, stamp: VersionStamp): Dictionary_Element {
  return create(Dictionary_ElementSchema, {
    key: refTo(keyRef),
    value: refTo(valueRef),
    timestamp: create(VectorTimestampSchema, {
      element: [create(VectorTimestamp_ElementSchema, { replicaIndex: BigInt(stamp.replicaIndex), clock: BigInt(stamp.clock) })],
    }),
  });
}
