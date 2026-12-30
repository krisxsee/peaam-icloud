# Apple
Apple's unofficial web API and the rules Notes expects, each checked against real notes. Breaking one loses text or crashes a device.
## Sign-in
1. `idmsa.apple.com/appleauth/auth`: `/authorize/signin`, `/federate`, `/signin/init`, `/signin/complete`. The browser runs SRP, the service relays and holds the cookie jar in memory 30 minutes.
2. 2FA: `PUT /verify/trusteddevice/securitycode` shows a code on devices. `PUT /verify/phone` texts it when boot args say `hasTrustedDevices: false`. Apple can answer a typed code with 409: `securityCode.valid` in the body says whether it was right. `/2sv/trust` returns trust and session tokens.
3. `setup.icloud.com/setup/ws/1/accountLogin` with session token, `extended_login` and trust token. Connected only with `X-APPLE-WEBAUTH-TOKEN` set and `termsUpdateNeeded` false.

- Honor Apple's cookie deletions, or every later call fails.
- Sealed per account: jar, clientId, CloudKit host, trust and session tokens.
- Renewal repeats step 3. A refusal needs a fresh sign-in.
## New terms
- `accountLogin` answers 200 with `termsUpdateNeeded: true` and no `X-APPLE-WEBAUTH-TOKEN`. Reads then fail with 401 and `requestPCS` with 500.
- Signing in again leaves it so. The user accepts on iCloud.com, then checks again.
- Keep the Apple session and MCP tokens, so a live session skips 2FA.
## Web access
- `accountLogin` answers `dsInfo.isWebAccessAllowed: false` when Access iCloud Data on the Web is off. Notes stay closed until the user turns it on.
- A session that lost it reads as CloudKit 403 "private db access disabled", then `requestPCS` `isWebAccessAllowed: false`.
## ADP keys
`POST /setup/ws/1/requestPCS`, app name `notes3`. Ask only after CloudKit 403 "private db access disabled".

| Answer | Next |
| --- | --- |
| consent false | `derivedFromUserAction: true` once pushes the prompt, then poll with `false`. Consent lasts an hour. |
| consent true, "Cookies not available yet" | `derivedFromUserAction: true` once asks the device to upload. Keys arrive in seconds, no prompt. |
| success | Keys sit in the jar and outlive consent. |
| `isWebAccessAllowed: false` | The user turns on Access iCloud Data on the Web. |
| "Missing X-APPLE-WEBAUTH-TOKEN cookie" | Sign-in is incomplete. |
## CloudKit
Base `{ckdatabasews}/database/1/com.apple.notes/production/private/{op}`, zone `Notes`.
- `changes/zone`: the only source of folders and placement. Pages come in sequence, 1 to 2 seconds for each 100 or so changed records, so a break with many changes takes a minute to catch up. A rejected sync token is `BAD_REQUEST` inside HTTP 200: walk again.
- `records/query`: Note and Folder are not indexable. `SearchIndexes` with `indexName` "recents" lists notes with folders but hides empty folders.
- `records/lookup`: 200 per call, honors `desiredKeys`. Fetches note text.
- `records/modify`: atomic batch, `recordChangeTag` per update. `CONFLICT` means a stale tag, `ATOMIC_ERROR` another record in the batch refused, even with `atomic` off, and "try again" when every refused record has it, `TRY_AGAIN_LATER` a device syncing the record. Saves about 7 notes a second. `forceUpdate` saves over any tag. `parent` may point only at a record the batch leaves alone, so a new note goes first and its files in the next request. An update without `parent` keeps the link. A new record comes after the ones its fields point to, else `VALIDATING_REFERENCE_ERROR` refuses the batch.
- Assets: signed `cvws.icloud-content.com` URLs, no cookies.
- HTTP 421, 450 or 401 means a dead session: renew, keys, retry once.
- Client identity: `clientBuildNumber` and `clientMasteringNumber` from `data-cw-private-build-number` on www.icloud.com, `ckjsBuildVersion` and `ckjsVersion` from `/applications/notes3/current/en-us/index.html`. Records carry device id "2".
## Notes and folders
- Note: `TitleEncrypted` and `SnippetEncrypted` are base64 UTF-8. The title is the first line with text; a long one is cut at a word near 70 characters and ends with …. The snippet is the rest of that line, or else the next line, cut at 255 characters, and empty when nothing follows. Seen on Mac. `TextDataEncrypted` is gzip over `versioned_document.Document` wrapping `topotext.String`. `TextDataAsset` marks huge read-only notes.
- Note text ends with a newline, or a Mac adds one and saves the note.
- Recently Deleted: folder `TrashFolder-CloudKit`. Notes stay live and move out to restore.
- Quick Notes: `Note_UserSpecific.IsSystemPaper` 1, shown as folder `SystemPaper-CloudKit` from its `Folder_UserSpecific` record. The note's `Folder` stays Notes, so read both. The mark can arrive long after the note. Only devices move notes in or out.
- Folder: title, optional `ParentFolder`. A Mac shows five levels and lists deeper folders side by side. One deleted while a device still syncs it can come back empty.
- Folder order: `AccountData.MergeableDataEncrypted` for top folders, the parent's `Folder.MergeableDataEncrypted` for subfolders: ids with sort keys, smallest first. Unlisted folders sit above, by name.
## Text
- Highlight: `AttributeRun.emphasis` 1 purple, 2 pink, 3 orange, 4 mint, 5 blue.
- A plain line is indented with tabs at its start.
- Divider: an inline attachment `com.apple.notes.inlinetextattachment.dividerline` (iOS 27+), its `AltTextEncrypted` `---` and its token the type itself.
- Bold and italic: `fontHints` alone, 1 bold, 2 italic, with no font name. Omit it to clear, since 0 renders a heading thin.
- Devices style a line by its first character, so give each line one style.
- Devices give a run of plain lines, or of code lines, at one quote level and indent one paragraph id, its empty, file and table lines too, and every other line its own; a divider keeps an id apart from its line. A Mac regroups a note written otherwise on open, and that rewrite can bring back text a concurrent edit took out.
- Devices store no quote level of 0, and give a table's character the same writing direction as a file's.
- An embed is its placeholder character. Another record needs a new one.
## Attachments
- Named by the note's `attachmentIdentifier`. `Deleted` 1 removes, 0 restores.
- Tables carry `MergeableDataEncrypted`, and `SummaryEncrypted` lists the cells one per line, a note link as its title. Files point at a `Media` record holding the asset.
- A device writes `MinimumSupportedNotesVersion` 14 on a note, a table and a file. A Mac lowers it in its own copy to what the note uses, on an iPad's notes as on any other.
- A copied file reuses the stored asset through `assets/rereference`, with a `listIndex` per item of a list field. One request takes the files of many records, so a write sends one for all it copies, and one more for each time the same file repeats. Apple deletes an asset once its last reference goes.
- Image: `Width` and `Height` in pixels, else devices frame the wrong shape.
- Card size: `Attachment_UserSpecific` when set, else large, which a device leaves unset.
- Card: the page's picture as PNG up to 1024 wide in `PreviewImages` with the `Preview*` lists, its description in `SummaryEncrypted`, `MinimumSupportedNotesVersion` 14. `small_icons` in `MetadataData` is true when the page has an icon and no picture. A card without a picture gets none from a device later.
- Card of an Apple Maps address: no picture and no `MetadataData`. One of an App Store address: `small_icons` true.
- Tag: an `InlineAttachment` (`AltTextEncrypted` `#tag`, `TokenContentIdentifierEncrypted` upper case without accents) plus one account-wide `Hashtag` record (`StandardizedContentEncrypted` same, `DisplayTextEncrypted` without #, no parent). Without it the tag stays grey.
- Note link: an `InlineAttachment` with `TokenContentIdentifierEncrypted` `applenotes:note/<lowercase id>?ownerIdentifier=<zone owner>` and `AltTextEncrypted`.
- Math result: an `InlineAttachment` that stands for ` = 5`, stored as U+200E, U+2009, `=`, U+2009, `5`. It comes with `MinimumSupportedNotesVersion` 15 and the token `ICInlineAttachmentCalculateStateValidLTR`. One with no answer, like `10 / 0`, shows ` = ` and has the token `…InvalidLTR`. Seen on Mac.
- Tags and links in table cells point to `InlineAttachment` records outside the note's list, each naming its table in `ParentAttachment`.
- New table: one author in `version` and `ttTimestamp`, no tombstones, fresh row and column ids. Each cell run carries a paragraph `uuid`, `writingDirection` 1 and a `timestamp`.
## Merging
- Replica version map: `ReplicaIDToNotesVersionDataEncrypted` on every note and attachment a device writes, beside `ReplicaIDToUserIDEncrypted` on notes.
- The replica table, in notes and table cells, sorts by UUID bytes, and runs name replicas by rank. A writer joins at its sorted place and shifts later ranks up. Appending hands text to another device and crashes a merging Mac on every launch.
- A run whose only child is the next run, with continuing ids, same stamp and deletion state, must be joined.
- Devices omit a zero replica clock: keep it optional so records re-encode byte for byte.
- A Mac quits when a change to the note it shows lands among many other notes' changes: its section outline reads the text on another thread while the merge changes it, and it quits on every launch until those changes are in. Each change alone merges fine. 5 notes per `records/modify` keeps it open. Seen on macOS 15.
## Drawings
- `MinimumSupportedNotesVersion` follows the newest ink in `MetadataData`: 9 enhanced canvas only, 10 `hasNewInksKey`, 13 `hasNewInks2023Key`, 14 `hasNewInksSpring2024Key`, 15 `hasMathKey`. Fountain, monoline, crayon and watercolor are the 2023 inks.
- A text box names its font as `Helvetica`. Its words start 5 points inside the left and right. A line is 1.149 of the text size high with its baseline 0.92 of it down, and the box is its lines high plus 0.5. The canvas lays the words from the box's top; a thumbnail centers them in its height and sets them 2.5 points lower. With `resizeBehavior` 4 the box keeps its width, wraps, and aligns left, center and right in the drawing and its thumbnail. With 6 a thumbnail centers the words whatever the alignment.
- Canvas: its record id is 0x02 plus the attachment's id. With another id, a device starts an empty canvas and keeps only the text boxes.
- Root: the record `ff` names the drawing record in field 3, `default` or an id of its own.
- Photos, shapes and text boxes sit in the drawing's `subelements` list, back to front, each with a `frame`. Strokes sit in the canvas and paint over all of them. A photo's file is not in the database: `PaperAssets` on the attachment lists it.
- A shape: `frame`, `strokeColor`, `strokeWidth`, `type`, `opacity`, `fillColor`, and as needed `rotation`, `startLineEnd`, `endLineEnd`. A color of none is an empty field 9. `type` is 0 rectangle, 1 ellipse, 2 line, 3 path. A path holds codes (0 move, 1 line, 2 quadratic, 3 cubic, 4 close) and little-endian doubles as parts of the frame. A line holds three points as big-endian parts of the frame: its start, its middle on the curve and its end. Line ends: 1 to 3 filled arrowheads, 4 an open one. The canvas colors an arrowhead only on a type 2 line; on a path it shows in thumbnails alone.
- A path fills by the non-zero rule: a hole runs the other way round.
- A device saves its own copy over any attachment that has no `parent` link to its note. With the link it takes the new one.
- A device keeps a drawing file that arrives beside its own and merges them when the drawing opens, then saves the merged file.
- Only the drawing's listed children are on the page. An erased stroke keeps its record but leaves the list, or stays with retain count 0. A listed element can hold no stroke, and an edit keeps it as it is.
- A marker's ink also holds its color at 0.15 and 0.85, opaque, in fields 5 and 6.
- A stroke's field 4 is a mask of the channels stored per point, field 5 of those stored once, in field 6; field 7 holds the points. By bit, in bytes: place 8, time 4, width 4, aspect 2, edge 2, force 2, azimuth 2, altitude 2, opacity 2, second scale 4. A marker stores width 0 and keeps its size as the ink's weight.
- A record's keys come in any order: an ink's `ink` key may follow `inherited`.
- A marked PDF keeps its pages, with a `pdfPage` key, in the drawing's list.
- An ink record may carry a `transform`, six big-endian doubles a, b, c, d, x, y, which moves and scales the stored points and width. Ink may sit down a chain of inherited styles.
- Lists of strokes and text boxes: field 1 holds the elements in page order, each a value and a stamp, with a clock vector. Field 2 is the order as substrings of character ids (site, clock), chained start to end, where no timestamp means erased. Field 3 has one table entry per element. Sites index the record's uuid table.
- Erasing drops the element and its records, keeps its character without a timestamp, and takes one more clock in both the element and the timestamp vector. Without that clock a merge brings the element back.
- A changed value takes a new site and a counter one higher, and unchanged ones keep their stamp, so changes to two properties of one shape both stay. Adding takes a new site, clocks after the highest, and saves the chain in page order.
- Each row's version and the root list clocks per replica. A record's map pairs entries with keys through its key index list, which a device reorders on save.
- Stroke width: Notes paints a liner or pen stroke of stored width w as 2w - 4 points, so store half the wanted width plus 2.
- Thumbnails: devices show their own from `PreviewImages` and the `Preview*` lists over a newer `FallbackImage`. Empty the lists to clear them, since null on the asset list is refused with `missing upload receipt`.
