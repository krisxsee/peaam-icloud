import { gunzipSync, gzipSync, inflateSync } from "node:zlib";
import { fromBinary } from "@bufbuild/protobuf";
import { StringSchema } from "./gen/topotext_pb.js";
import { parseVersionedDocument } from "./versionedDocument.js";

// The most bytes a note may unpack to: a small file can hold a thousand times its size.
const UNPACKED = { maxOutputLength: 10 * 1024 * 1024 };

/** A note's full `topotext.String`: visible text plus attribute runs. */
export function decodeNoteString(compressedProtobuf: Buffer) {
  const raw = decompressNoteDocument(compressedProtobuf);
  const { data } = parseVersionedDocument(raw);
  return fromBinary(StringSchema, data);
}

// The container depends on which client last wrote the note, so both gzip and zlib arrive.
export function decompressNoteDocument(buf: Buffer): Buffer {
  const isGzip = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
  if (isGzip) {
    return gunzipSync(buf, UNPACKED);
  }
  return inflateSync(buf, UNPACKED);
}

// Devices write gzip, so we do too.
export function compressNoteDocument(raw: Uint8Array): Buffer {
  return gzipSync(raw);
}
