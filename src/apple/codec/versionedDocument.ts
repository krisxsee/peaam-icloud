// The wrapper around every mergeable payload: a note body's topotext.String or a table's CRDT.Document sits in its single Version.data.
import { fromBinary, isFieldSet, toBinary } from "@bufbuild/protobuf";
import { DocumentSchema, VersionSchema, type Document } from "./gen/versioned_document_pb.js";

const DATA_FIELD = VersionSchema.fields.find((f) => f.localName === "data")!;

export interface VersionedDocument {
  /** The decoded wrapper; `version[0].data` holds the original bytes until `encodeVersionedDocument` replaces them. */
  wrapper: Document;
  /** The serialized inner document. */
  data: Uint8Array;
}

/** Refuses anything but exactly one version: with more, which one wins is unknown. */
export function parseVersionedDocument(raw: Uint8Array): VersionedDocument {
  const wrapper = fromBinary(DocumentSchema, raw);
  const version = wrapper.version.length === 1 ? wrapper.version[0] : undefined;
  if (!version) {
    throw new Error(`Versioned document has ${wrapper.version.length} versions - only exactly one is understood`);
  }
  if (!isFieldSet(version, DATA_FIELD)) {
    throw new Error("Versioned document's version carries no data payload");
  }
  return { wrapper, data: version.data };
}

/** Swaps in new inner bytes, keeps every other wrapper field verbatim, and updates `doc` in place. */
export function encodeVersionedDocument(doc: VersionedDocument, data: Uint8Array): Uint8Array {
  const version = doc.wrapper.version[0];
  if (!version) {
    throw new Error("Versioned document lost its version entry - refusing to encode");
  }
  version.data = data;
  doc.data = data;
  return toBinary(DocumentSchema, doc.wrapper);
}
