/** The Notes zone of the private database: every note, folder and attachment lives in it. */
export const NOTES_ZONE = { zoneName: "Notes" };

/** A reference to another record in the zone, as Apple's clients write it. */
export const recordRef = (recordName: string) => ({ recordName, action: "VALIDATE", zoneID: NOTES_ZONE });

export interface CloudKitFieldValue {
  value: unknown;
  type: string;
}

/** CloudKit's own write stamp, apart from the note's CreationDate and ModificationDate fields. */
interface CloudKitRecordStamp {
  /** ms epoch. */
  timestamp: number;
  deviceID?: string | undefined;
}

export interface CloudKitRecord {
  recordName: string;
  recordType: string;
  fields: Record<string, CloudKitFieldValue>;
  recordChangeTag?: string | undefined;
  deleted?: boolean | undefined;
  /** For notes, the containing folder; echoed back on updates. */
  parentRecordName?: string | undefined;
  /** The link as Apple returns it. */
  parent?: { recordName: string } | undefined;
  created?: CloudKitRecordStamp | undefined;
  modified?: CloudKitRecordStamp | undefined;
}

export interface RecordUpdate {
  recordName: string;
  /** A table write updates a Note and an Attachment record in one atomic call. */
  recordType: string;
  /** Optimistic-concurrency token: a stale tag makes the write fail. */
  recordChangeTag: string;
  /** Saves the fields sent over any tag. */
  force?: boolean;
  fields: Record<string, { value: unknown }>;
  parentRecordName?: string | undefined;
}

export interface RecordDelete {
  recordName: string;
  recordType: string;
  recordChangeTag: string;
  delete: true;
}
