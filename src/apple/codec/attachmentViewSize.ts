import { APPLE_EPOCH } from "./paperBundle.js";

export type ViewSize = "small" | "medium" | "large";

const SIZE_TO_VARINT: Record<ViewSize, number> = { large: 0, small: 2, medium: 4 };
const VARINT_TO_SIZE: Record<number, ViewSize> = { 0: "large", 2: "small", 4: "medium" };

// The size is field 1 inside field 2; the date in field 1 and anything else are skipped. Unreadable reads as Apple's default.
export function decodeViewSize(base64: string): ViewSize {
  const buf = Buffer.from(base64, "base64");
  for (let i = 0; i < buf.length; ) {
    const tag = buf[i++]!;
    if ((tag & 7) === 1) i += 8;
    else if ((tag & 7) === 0) while (buf[i++]! & 0x80);
    else if ((tag & 7) === 2) {
      const len = buf[i++]!;
      if (tag >> 3 === 2 && buf[i] === 0x08) return VARINT_TO_SIZE[buf[i + 1]!] ?? "large";
      i += len;
    } else break;
  }
  return "large";
}

export function encodeViewSize(size: ViewSize): string {
  const varint = SIZE_TO_VARINT[size];
  const now = (Date.now() - APPLE_EPOCH) / 1000;
  const buf = Buffer.alloc(13);
  buf[0] = 0x09; // field 1, wire type 1 (fixed64)
  buf.writeDoubleLE(now, 1);
  buf[9] = 0x12; // field 2, wire type 2 (LEN)
  buf[10] = 0x02; // length = 2
  buf[11] = 0x08; // nested field 1, wire type 0 (varint)
  buf[12] = varint;
  return buf.toString("base64");
}

export function userSpecificRecordName(ownerRecordName: string, attachmentId: string): string {
  return `Attachment_UserSpecific::${ownerRecordName}/Private::Notes::${ownerRecordName}::${attachmentId}`;
}
