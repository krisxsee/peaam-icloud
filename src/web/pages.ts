import { COMMIT, COMMIT_URL, MCP_URL } from "../config";
import { version } from "../../package.json";
import { TRASH_FOLDER_RECORD_NAME } from "../apple/codec/encodeNoteRecord";
import { allowedFromGrants, DEFAULT_FOLDER, type AccountIndex } from "../core/index";
import type { ReconnectReason } from "../apple/client";
import { treeMark, type FolderNode } from "../core/scope";
import { LOCAL, type OAuthClient } from "../oauth";
import type { Access } from "../addon";
import type { Account, Grant } from "../store";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// Values and names follow the Figma file. Light only, like it.
const CSS = `
:root { --color-blue-50: #f0f8fe; --color-blue-500: #2f6bea; --color-blue-700: #475680; --color-blue-900: #17306b; --color-white-100: #fff; --color-pink-500: #e94695; --color-red-500: #d4254a;
  --space-4: 4px; --space-8: 8px; --space-12: 12px; --space-16: 16px; --space-24: 24px; --space-48: 48px; --radius-16: 16px; --radius-48: 48px; --radius-999: 999px;
  --snap: cubic-bezier(.2,.7,.2,1); --opacity-white-30: rgba(255,255,255,.3); --opacity-blue-900-3: rgba(23,48,107,.03); --glass-edge: inset .8px .8px #fff, inset -.8px -.8px #fff, inset 7px 7px 12px rgba(0,0,0,.023), inset -7px -7px 12px rgb(250,255,255); --glass: var(--glass-edge), 0 44px 100px var(--opacity-blue-900-3);
  --sf-pro: -apple-system, BlinkMacSystemFont, "SF Pro Display", system-ui, sans-serif; --settle: cubic-bezier(.22,1,.36,1);
  --text-page-title: 700 34px/1.125 var(--sf-pro); --text-title: 600 18px/normal var(--sf-pro);
  --text-body: 400 16px/1.5 var(--sf-pro); --text-button: 600 16px/20px var(--sf-pro); --text-button-small: 600 15px/20px var(--sf-pro); --text-caption: 400 15px/normal var(--sf-pro);
  font: var(--text-body); color: var(--color-blue-700); background: var(--color-blue-50); color-scheme: light; -webkit-text-size-adjust: 100%; -webkit-font-smoothing: antialiased; touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
/* On an HDR screen the light shines past white, which CSS colors can't name, so each is a one pixel HDR image. Safari draws those grey, so it keeps the plain ones. */
:root { --bright-blue: linear-gradient(color-mix(in srgb, var(--color-blue-500) 95%, var(--color-white-100)) 0 0); --bright-pink: linear-gradient(color-mix(in srgb, var(--color-pink-500) 95%, var(--color-white-100)) 0 0); --soft-white: linear-gradient(#fff, #fff); }
@media (dynamic-range: high) { @supports (dynamic-range-limit: no-limit) and (not (font: -apple-system-body)) { :root { --bright-white: url(data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABEAIAAADA54+dAAAABGNJQ1AJEAABTSMj/gAAAAhjTExJAE1wOABNcDjOLJQJAAAADElEQVR42mNYOxcEAQ2oA9+yPzNpAAAAAElFTkSuQmCC); --bright-blue: url(data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABEAIAAADA54+dAAAABGNJQ1AJEAABTSMj/gAAAAhjTExJADoLWgA6C1pbPX0fAAAAD0lEQVR42mMorK9qXLoOAAqLAz/lGUn0AAAAAElFTkSuQmCC); --bright-pink: url(data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABEAIAAADA54+dAAAABGNJQ1AJEAABTSMj/gAAAAhjTExJACodzgAqHc46NsB9AAAAD0lEQVR42mOY865kU/dzAA44BCMFy4zCAAAAAElFTkSuQmCC); --soft-white: url(data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABEAIAAADA54+dAAAABGNJQ1AJEAABTSMj/gAAAAhjTExJADSoeAA0qHh1X5qiAAAADElEQVR42mNYzAyCAAfGAfP62zBUAAAAAElFTkSuQmCC); } } }
html { scrollbar-gutter: stable both-edges; }
/* Pulling down would reload the page and lose the ticked folders or the code step. */
html:has(.tree, #code:not([hidden])) { overscroll-behavior-y: none; }
* { box-sizing: border-box; margin: 0; padding: 0; min-width: 0; }
body { position: relative; min-height: 100dvh; display: flex; flex-direction: column; align-items: center; gap: var(--space-48); padding: var(--space-24) var(--space-16); }
a { color: var(--color-blue-500); text-decoration: none; }
button { border: 0; background: none; font: inherit; color: inherit; cursor: pointer; }
:focus-visible:not(input) { outline: 2px solid var(--color-blue-500); outline-offset: 2px; }
[hidden] { display: none !important; }
svg { display: block; flex: none; }
/* The logo sits 2% left to look centered, since the swirl is lighter than the name. Sideways drags play it; vertical ones scroll. */
.logo { position: relative; translate: -2%; touch-action: pan-y; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
/* The moving logo lies exactly over the picture. */
.live { position: absolute; inset: 0; overflow: visible; pointer-events: none; font: 1000 64px var(--sf-pro); text-rendering: geometricPrecision; stroke-linecap: round; }
.live path { fill: none; }
main { flex: 1; width: 100%; display: flex; flex-direction: column; align-items: center; gap: var(--space-24); }
header { width: 100%; max-width: 640px; display: grid; justify-items: center; gap: var(--space-8); text-align: center; }
h1 { font: var(--text-page-title); letter-spacing: -.02em; color: var(--color-blue-900); text-wrap: balance; overflow-wrap: anywhere; }
header p { max-width: 560px; font: var(--text-body); text-wrap: balance; }
.card { position: relative; width: 100%; max-width: 480px; padding: var(--space-24); }
.glass { position: absolute; inset: 0; border-radius: var(--radius-48); background: var(--opacity-white-30); box-shadow: var(--glass); }
.content { position: relative; }
.content, .stack { display: grid; gap: var(--space-24); }
/* The footer sits at the bottom of the window, or below the content when that is longer, and always keeps its distance. */
footer { margin-top: auto; padding-top: var(--space-24); text-align: center; font: var(--text-caption); overflow-wrap: anywhere; }
/* A line that opens into its explanation. */
details, .note { width: 100%; max-width: 480px; text-align: center; font: var(--text-caption); }
summary { display: flex; align-items: center; justify-content: center; gap: var(--space-4); padding: var(--space-12); margin-block: -12px; font: var(--text-button-small); color: var(--color-blue-500); cursor: pointer; list-style: none; -webkit-user-select: none; user-select: none; } summary::-webkit-details-marker { display: none; }
summary > svg { transition: rotate .3s var(--snap); } [open] > summary > svg { rotate: 180deg; }
details::details-content { content-visibility: visible; visibility: hidden; display: grid; grid-template-rows: 0fr; opacity: 0; transition: grid-template-rows .3s var(--snap), opacity .2s, visibility .3s; }
details[open]::details-content { grid-template-rows: 1fr; visibility: visible; opacity: 1; }
details p, .note { line-height: 1.4; text-wrap: balance; } details p { min-height: 0; overflow: hidden; } details p::before { content: ""; display: block; height: var(--space-12); }
/* A settings row that opens into more rows. */
.group { max-width: none; text-align: left; } .group > summary { justify-content: flex-start; padding: 0; margin: 0; } .group > summary > svg { margin-right: calc(-1 * var(--space-4)); }
.group::details-content { opacity: 1; } .group .texts { color: var(--color-blue-700); } .group > div { min-height: 0; overflow: hidden; } .group .stack { padding-top: var(--space-24); }
footer a, .note a { color: inherit; } .note a { text-decoration: underline; } .note p + details { margin-top: var(--space-12); }
.button { display: flex; align-items: center; justify-content: center; gap: var(--space-12); width: 100%; padding: var(--space-16) var(--space-12); border-radius: var(--radius-999); font: var(--text-button); color: var(--color-blue-900); background: var(--opacity-white-30); box-shadow: var(--glass); }
/* Under the mouse a main button fades to a brighter fill, and on HDR screens its text to a brighter white. Both are backgrounds, so nothing covers the text. */
@property --fill { syntax: "<percentage>"; inherits: false; initial-value: 100%; }
.button.primary { --color: var(--color-blue-500); --shown: min(100%, (100% - var(--fill)) * 10000) 100%; color: var(--color-white-100); box-shadow: none;
  background: var(--bright-white, none) 0 0 / var(--shown), linear-gradient(color-mix(in srgb, var(--color) var(--fill), transparent) 0 0), var(--bright, var(--bright-blue)) 0 0 / var(--shown); -webkit-background-clip: text, border-box, border-box; background-clip: text, border-box, border-box; }
@media (dynamic-range: high) { @supports (dynamic-range-limit: no-limit) and (not (font: -apple-system-body)) { .button.primary { color: color-mix(in srgb, var(--color-white-100) var(--fill), transparent); } } }
.button.revoke { --color: var(--color-pink-500); --bright: var(--bright-pink); }
/* A glass button turns white under the mouse: a white copy fades in behind its text. */
.button { position: relative; isolation: isolate; }
.button:not(.primary, .switch *)::after { content: ""; position: absolute; z-index: -1; inset: 0; border-radius: inherit; background: var(--soft-white); box-shadow: 0 4px 16px rgba(23,48,107,.05); opacity: 0; transition: opacity .25s; }
.button.small { width: auto; padding: var(--space-12) var(--space-24); font: var(--text-button-small); }
.button, .link { transition: scale .3s var(--settle), --fill .25s; }
@media (hover: hover) {
  .button:hover { scale: 1.03; }
  .button.primary:hover:not(:disabled) { --fill: 0%; }
  .button:not(:disabled):hover::after { opacity: 1; }
  /* A link inside a sentence darkens. */
  a:not(.button, .link):hover { color: var(--color-blue-900); }
}
/* A link under the mouse turns bold over an unseen regular copy, which holds its place. */
[data-text] { position: relative; white-space: nowrap; } [data-text]::before { content: attr(data-text); visibility: hidden; }
[data-text] > span { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; transition: font-weight .1s ease-out; }
@media (hover: hover) { .link:hover [data-text] > span { font-weight: 800; } }
.button:active, .link:active { scale: .96; transition-duration: .05s; }
summary, .item label, .fold { transition: opacity .2s; } :is(:not(.group) > summary, .item label, .fold):active { opacity: .6; transition-duration: 0s; }
/* A long press leaves a button in place: no page preview, no text selection, no dragging away. */
.button, .link, .item label { -webkit-touch-callout: none; -webkit-user-select: none; user-select: none; -webkit-user-drag: none; }
.button:disabled { cursor: default; scale: none; }
/* Sign in and Verify wait for their fields; what the browser filled in counts. */
.button:disabled:not(.working), form:has(input:invalid:not(:autofill)) .primary { opacity: .3; }
form:has(input:invalid:not(:autofill)) .primary { pointer-events: none; }
.working::before { content: ""; width: 16px; height: 16px; border: 2px solid; border-right-color: transparent; border-radius: 50%; animation: spin .8s linear infinite; }
/* Without words for its work, a button shows the spinner in place of its text, so it keeps its size. */
.working:not([data-busy]) { -webkit-text-fill-color: transparent; } .working:not([data-busy])::before { position: absolute; inset: 0; margin: auto; }
@keyframes spin { to { rotate: 1turn; } }
.actions { display: grid; gap: var(--space-12); }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-12); }
.field { display: grid; gap: var(--space-8); font: var(--text-button-small); color: var(--color-blue-900); }
input { width: 100%; border: 0; outline: 0; background: var(--color-white-100); color: var(--color-blue-900); }
/* The white is painted as an inner shadow too, since browsers tint the background of fields they fill in. */
.field input { --ring: transparent; padding: var(--space-16) var(--space-24); border-radius: var(--radius-999); font: var(--text-body); box-shadow: inset 0 0 0 2px var(--ring), inset 0 0 0 99px var(--color-white-100); }
.field input:autofill { -webkit-text-fill-color: var(--color-blue-900); }
.field input::placeholder { color: var(--color-blue-700); opacity: .6; }
.field input:focus { --ring: var(--color-blue-500); }
.failed input[type=password] { --ring: var(--color-pink-500); } .failed .digits i { box-shadow: inset 0 0 0 2px var(--color-pink-500); }
/* One hidden field over six boxes that show its digits; the next empty box is ringed. */
.digits { position: relative; display: grid; grid-template-columns: repeat(3, 1fr) var(--space-16) repeat(3, 1fr); gap: var(--space-8); }
.digits i { display: grid; place-items: center; height: 64px; border-radius: var(--radius-16); background: var(--color-white-100); color: var(--color-blue-900); font: var(--text-title); }
.digits i:nth-child(4) { grid-column: 5; }
.digits input { position: absolute; inset: 0; background: none; font: var(--text-body); letter-spacing: -1ch; -webkit-text-fill-color: transparent; caret-color: transparent; }
.digits input::selection { background: none; }
form:not(.failed) .digits:focus-within :is(i:first-child:empty, i:not(:empty) + i:empty, i:nth-child(6):not(:empty)) { box-shadow: inset 0 0 0 2px var(--color-blue-500); }
.error { display: flex; gap: var(--space-8); font: var(--text-caption); color: var(--color-blue-900); padding-block: var(--space-8); margin-top: -16px; } .digits + .error { margin-top: -12px; }
.notice { display: grid; justify-items: center; gap: var(--space-12); padding-block: var(--space-8); text-align: center; font: var(--text-body); color: var(--color-blue-900); text-wrap: balance; } .notice.error { margin-top: 0; } .failed .notice:has(+ .notice.error) { display: none; }
.step { display: flex; align-items: center; gap: var(--space-16); font: var(--text-body); color: var(--color-blue-900); }
.step b { flex: none; display: grid; place-items: center; width: 36px; height: 36px; border-radius: 50%; background: var(--color-blue-900); color: var(--color-white-100); font: var(--text-button-small); }
.pill { display: flex; align-items: center; gap: var(--space-4); padding: var(--space-4); border-radius: var(--radius-999); background: var(--color-white-100); }
.pill code { flex: 1; margin-right: var(--space-8); padding-left: 20px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--text-body); color: var(--color-blue-900); user-select: all; }
.pill .button { box-shadow: none; }
.switch { position: relative; isolation: isolate; background: var(--opacity-blue-900-3); }
.switch::before { content: ""; position: absolute; z-index: -1; inset: var(--space-4) auto var(--space-4) var(--space-4); width: calc((100% - var(--space-4)) / var(--n, 3) - var(--space-4)); border-radius: var(--radius-999); background: var(--color-white-100); box-shadow: 0 44px 100px var(--opacity-blue-900-3); transition: translate .3s cubic-bezier(.25,.4,.25,1); }
.switch:has(:nth-child(2) > :checked)::before { translate: calc(100% + var(--space-4)); }
.switch:has(:nth-child(3) > :checked)::before { translate: calc(200% + var(--space-8)); }
.switch .button.small { flex: 1; height: 52px; padding-inline: 0; cursor: pointer; font-weight: 400; color: var(--color-blue-700); background: none; transition: font-weight .1s ease-out, color .3s cubic-bezier(.25,.4,.25,1), scale .3s cubic-bezier(.25,.4,.25,1); }
@media (hover: hover) { .switch .button.small:hover { scale: none; font-weight: 600; color: var(--color-blue-900); } }
.switch .button.small:has(:checked) { font-weight: 600; color: var(--color-blue-900); }
.switch .button:has(:focus-visible) { outline: 2px solid var(--color-blue-500); outline-offset: 2px; }
/* The chosen AI's note and steps show at once; only their height animates. */
[data-ai] { visibility: hidden; }
main:has([value=claude]:checked) [data-ai=claude], main:has([value=chatgpt]:checked) [data-ai=chatgpt], main:has([value=other]:checked) [data-ai=other] { --open: 1fr; order: -1; overflow: visible; visibility: visible; }
.apps { display: flex; gap: var(--space-8); } .apps .button.small { flex: 1; padding-inline: 0; }
.or { margin-block: var(--space-8); font: var(--text-caption); color: var(--color-blue-900); text-align: center; }
/* These links open computer apps, so phones and tablets leave them out. */
@media (pointer: coarse) { .or, .apps { display: none; } }
.plans, .panel { display: grid; }
.panels { display: grid; clip-path: inset(-4px -24px -24px round 0 0 var(--radius-48) var(--radius-48)); }
.panel { grid-template-rows: var(--open, 0fr); overflow: hidden; transition: grid-template-rows .3s cubic-bezier(.25,.4,.25,1); } .panel > * { min-height: 0; }
.row { display: flex; align-items: center; gap: var(--space-16); }
.row.dim { opacity: .5; }
.badge { flex: none; display: grid; place-items: center; width: 48px; height: 48px; border-radius: 50%; color: var(--color-blue-700); background: var(--opacity-white-30); box-shadow: var(--glass); }
.badge.ok { background: var(--color-blue-500); color: var(--color-white-100); box-shadow: none; }
.badge.danger { color: var(--color-red-500); }
.badge.bad { background: var(--color-pink-500); color: var(--color-white-100); box-shadow: none; }
.texts { flex: 1; display: grid; gap: var(--space-4); font: var(--text-caption); overflow-wrap: anywhere; }
.texts b { font: var(--text-title); color: var(--color-blue-900); }
.link { position: relative; font: var(--text-button-small); color: var(--color-blue-500); white-space: nowrap; }
.danger { color: var(--color-red-500); }
.link::after { content: ""; position: absolute; inset: -13px -8px; }
.item, .ghost { display: flex; align-items: center; gap: var(--space-12); min-height: 44px; }
.item label { flex: 1; display: flex; align-items: center; gap: var(--space-12); padding: var(--space-8) 0; font: var(--text-body); cursor: pointer; }
.item label:has(:checked, :indeterminate) { color: var(--color-blue-900); }
.trust { position: relative; display: flex; align-items: center; gap: var(--space-12); font: var(--text-body); color: var(--color-blue-900); cursor: pointer; } .trust svg { flex: none; }
.check, .switch input { position: absolute; opacity: 0; width: 0; height: 0; }
.check:focus-visible + .fico { outline: 2px solid var(--color-blue-500); outline-offset: 2px; border-radius: 6px; }
.fico .f { fill: var(--color-blue-700); stroke: var(--color-blue-700); } .fico .lid { fill: none; stroke: var(--color-blue-700); }
.fico .f, .fico .lid { opacity: .3; }
.fico .tick, .fico .dash { display: none; stroke: var(--color-white-100); }
:is(:checked, :indeterminate) + .fico :is(.f, .lid) { opacity: 1; stroke: var(--color-blue-500); } :is(:checked, :indeterminate) + .fico .f { fill: var(--color-blue-500); }
:checked:not(:indeterminate) + .fico .tick, :indeterminate + .fico .dash { display: block; }
.name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.count { font: var(--text-caption); }
.fold { position: relative; padding: 14px 0; } .fold::after { content: ""; position: absolute; inset: 0 -14px; }
.fold svg { rotate: -90deg; transition: rotate .3s var(--snap); } .fold[aria-expanded=true] svg { rotate: none; }
.node { position: relative; }
/* A branch animates its own height, so the rows below move with it and a second press reverses it. */
.children { display: grid; grid-template-rows: 1fr; padding-left: 40px; transition: grid-template-rows .3s var(--snap), opacity .2s, visibility .3s; } .children > div { min-height: 0; overflow: hidden; }
.item:has([aria-expanded=false]) + .children { grid-template-rows: 0fr; visibility: hidden; opacity: 0; }
.item:has([aria-expanded=false]) + .children .item { view-transition-name: none; }
/* While Apple's folders arrive, two faded ones breathe right under the list. */
.wait { margin-top: -24px; font: var(--text-caption); } .wait p { margin-top: var(--space-24); }
.ghost { animation: breathe 1.8s ease-in-out infinite; } .ghost + .ghost { animation-delay: .3s; }
.ghost i { width: 26px; height: 12px; border-radius: var(--radius-999); background: var(--color-blue-700); opacity: .2; } .ghost svg + i { width: 112px; margin-right: auto; } .ghost + .ghost svg + i { width: 76px; }
@keyframes breathe { 50% { opacity: .35; } }
@media (max-width: 480px) { .row { gap: var(--space-12); } .pill code { font-size: 14px; padding-left: var(--space-12); margin-right: var(--space-4); } .button.small { padding-inline: var(--space-16); } .switch .button.small { font-size: 14px; } }
/* The browser animates page changes: new contents show at once, the box glides to its new size. */
@view-transition { navigation: auto; }
header { view-transition-name: title; } .glass { view-transition-name: box; } .content { view-transition-name: content; }
:active-view-transition { -webkit-user-select: none; user-select: none; } ::view-transition { pointer-events: none; }
::view-transition-group(*) { animation-duration: .4s; animation-timing-function: cubic-bezier(.25,.4,.25,1); }
:root:not(.renewing)::view-transition-old(*) { display: none; } :root:not(.renewing)::view-transition-new(*) { animation: none; }
/* On refresh, rows already shown slide and only new ones fade in. */
.renewing .content { view-transition-name: none; } .renewing .item { view-transition-name: var(--row); } .renewing .wait { view-transition-name: wait; } .renewing .tree ~ :is(.button, .pair) { view-transition-name: answer; }
::view-transition-old(*), ::view-transition-new(*) { animation-duration: .3s; }
::view-transition-old(*):only-child { animation-duration: .1s; } ::view-transition-new(*):only-child { animation-delay: .12s; }
::view-transition-group(box) { border-radius: var(--radius-48); background: var(--opacity-white-30); box-shadow: var(--glass); }
::view-transition-image-pair(box) { display: none; }
::view-transition-group(content) { clip-path: inset(-32px -100px); }
@media (prefers-reduced-motion: reduce) { details::details-content { transition: none; } *, ::before { transition: none !important; } .ghost { animation: none; } .button:hover { scale: none; } ::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation: none !important; } }
`;

const LOGO = await Bun.file(new URL("./logo.svg", import.meta.url)).text();

const ICONS = {
  apple: `<path transform="translate(1 -1)" d="M16.4 12.6c0-2.3 1.9-3.4 2-3.5-1.1-1.6-2.8-1.8-3.4-1.8-1.4-.1-2.8.8-3.5.8-.7 0-1.8-.8-3-.8-1.6 0-3 .9-3.8 2.3-1.6 2.8-.4 7 1.2 9.3.8 1.1 1.7 2.4 2.9 2.3 1.2 0 1.6-.7 3-.7s1.8.7 3 .7c1.3 0 2.1-1.1 2.8-2.3.9-1.3 1.3-2.6 1.3-2.6s-2.5-1-2.5-3.7zM14.1 5.8c.6-.8 1.1-1.9.9-3-.9 0-2 .6-2.7 1.4-.6.7-1.1 1.8-1 2.9 1.1.1 2.1-.5 2.8-1.3z" fill="currentColor"/>`,
  folder: `<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2h9A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" fill="currentColor"/>`,
  spark: `<path d="M12 5l1.8 5.2L19 12l-5.2 1.8L12 19l-1.8-5.2L5 12l5.2-1.8z" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>`,
  chev: `<path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`,
  newSpark: `<path d="M12 4.6l2 5.4 5.4 2-5.4 2-2 5.4-2-5.4-5.4-2 5.4-2z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>`,
  phone: `<path d="M8.5 2.5h7A1.8 1.8 0 0 1 17.3 4.3v15.4a1.8 1.8 0 0 1-1.8 1.8h-7a1.8 1.8 0 0 1-1.8-1.8V4.3a1.8 1.8 0 0 1 1.8-1.8z" fill="currentColor"/>`,
  tablet: `<path d="M6 3h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" fill="currentColor"/>`,
  computer: `<path d="M6 5h12a1.5 1.5 0 0 1 1.5 1.5V15h-15V6.5A1.5 1.5 0 0 1 6 5zM2.5 16.5h19a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z" fill="currentColor"/>`,
  trash: `<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 12.5h9.4L17.5 7M10.2 10.5v5.5M13.8 10.5v5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
  attention: `<path d="M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 7.5v5M12 16.2v.1" fill="none" stroke="var(--color-pink-500)" stroke-width="2" stroke-linecap="round"/>`,
  info: `<path d="M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 11v5M12 7.8v.1" fill="none" stroke="var(--color-blue-500)" stroke-width="2" stroke-linecap="round"/>`,
};
const bold = (text: string) => `<span data-text="${text}"><span>${text}</span></span>`;
const svg = (paths: string, size = 24) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
const icon = (name: keyof typeof ICONS, size = 24) => svg(ICONS[name], size);

/** One screen of the card: heading, content, an optional note below it and its own foot of the page. */
type Screen = { title: string; sub?: string; content: string; note?: string; foot?: string; id?: string; hidden?: boolean };

const screen = (s: Screen) => `<main${s.id ? ` id="${s.id}"` : ""}${s.hidden ? " hidden" : ""}>
<header><h1>${s.title}</h1>${s.sub ? `<p>${s.sub}</p>` : ""}</header>
<div class="card"><div class="glass"></div><div class="content">${s.content}</div></div>
${s.note ? `<div class="note">${s.note}</div>` : ""}
<footer>${s.foot ?? appFoot()}</footer>
</main>`;

// Each script's address carries its last change, so browsers cache it and never run an old one. A page shows once they ran.
const script = (name: string) => `<script defer blocking="render" src="/static/${name}?v=${Bun.file(new URL(`./static/${name}`, import.meta.url)).lastModified}"></script>`;

// Every app page names the running version and links its commit.
const TAG = `v${version}${COMMIT_URL ? ` · <a href="${esc(COMMIT_URL)}">${esc(COMMIT)}</a>` : ""}`;

const appFoot = (line = "Not affiliated with Apple") => `${line}<br>${TAG}`;

// A page is one or more screens, shown one at a time. The logo links home.
export function page(title: string, screens: Screen[], opts: { data?: Record<string, string>; head?: string } = {}): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#f0f8fe">
<title>${esc(title)} · Peaam</title>
<style>${CSS}</style>
${script("srp.js")}${script("app.js")}${script("logo.js")}${opts.head ?? ""}
</head>
<body${Object.entries(opts.data ?? {}).map(([k, v]) => ` data-${k}="${esc(v)}"`).join("")}>
<a class="logo" href="/" aria-label="Peaam home">${LOGO}</a>
${screens.map(screen).join("\n")}
</body>
</html>`;
}

// One without text waits for an error.
const notice = (look: "info" | "attention", text = "") => `<div class="notice${text ? "" : " error"}"${text ? "" : ` role="alert" hidden`}>${icon(look, 32)}<p>${text}</p></div>`;
const step = (n: number, text: string) => `<div class="step"><b>${n}</b><span>${text}</span></div>`;
const errorLine = `<p class="error" role="alert" hidden>${icon("attention", 20)}<span></span></p>`;

export const expiredPage = () => page("Couldn't connect", [{ title: "Couldn't connect", content: `${notice("attention", "Go back to your AI app and connect Peaam again.")}<a class="button primary" href="/">Go home</a>` }]);

// Claude's official link: it opens the connector form filled in, and the user confirms it there.
const CLAUDE_LINK = `https://claude.ai/customize/connectors?${new URLSearchParams({ modal: "add-custom-connector", connectorName: "Peaam", connectorUrl: MCP_URL })}`;

// Links that open an app with Peaam filled in.
const CONFIG = encodeURIComponent(Buffer.from(JSON.stringify({ url: MCP_URL })).toString("base64"));
const APP_LINKS = {
  "Grok Build": `cursor://anysphere.cursor-deeplink/mcp/install?name=peaam&config=${CONFIG}`,
  "VS Code": `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: "peaam", type: "http", url: MCP_URL }))}`,
  "LM Studio": `lmstudio://add_mcp?name=peaam&config=${CONFIG}`,
};

const AI = { claude: "Claude", chatgpt: "ChatGPT", other: "Other" };

/** Where settings adds an AI. `apps` is how many are connected. */
export function connectPage(ai: string | undefined, apps: number): string {
  const on = ai && Object.hasOwn(AI, ai) ? ai : "claude";
  const address = `<div class="pill"><code>${esc(MCP_URL)}</code><button type="button" class="button small primary" data-click="copy">Copy</button></div>`;
  return page("Connect", [{
    title: "Connect Peaam",
    note: `<div class="plans"><div class="panel" data-ai="claude"><p>Free allows one custom connector.</p></div></div>`,
    content: `<div class="pill switch" role="radiogroup" aria-label="Your AI">${Object.entries(AI).map(([id, name]) => `<label class="button small"><input type="radio" name="ai" value="${id}" ${id === on ? "checked" : ""}>${name}</label>`).join("")}</div>
<div class="panels"><div class="panel" data-ai="claude"><div class="stack">${step(1, "Open Claude and press <strong>Continue</strong>")}
${step(2, "Press <strong>Connect</strong>, then <strong>Allow</strong>")}
<a class="button primary" href="${esc(CLAUDE_LINK)}" target="_blank" rel="noopener noreferrer">Open Claude</a></div></div>
<div class="panel" data-ai="chatgpt"><div class="stack">${address}
${step(1, "Press <strong>Add → Add custom MCP server</strong>")}
${step(2, "Name it <strong>Peaam</strong> and paste the address")}
${step(3, "Tick <strong>I understand</strong>, press <strong>Create as a plugin</strong>")}
${step(4, "Press <strong>Continue to Peaam</strong>")}
<a class="button primary" href="https://chatgpt.com/plugins" target="_blank" rel="noopener noreferrer">Open ChatGPT</a></div></div>
<div class="panel" data-ai="other"><div class="stack">${address}
${step(1, "Open <strong>MCP</strong> or <strong>Connectors</strong> in your app's settings")}
${step(2, "Add a <strong>remote server</strong> and paste the address")}
${step(3, "Sign in when your browser opens")}
<p class="or">Or add it in one click</p>
<div class="apps">${Object.entries(APP_LINKS).map(([name, link]) => `<a class="button small" href="${esc(link)}">${name}</a>`).join("")}</div></div></div></div>`,
  }], { data: { apps: String(apps) } });
}

// Apple's new terms, the same screen during sign-in and later.
const termsScreen = (action: "finishLogin" | "checkTerms", hidden = false): Screen => ({
  id: "terms", hidden, title: "Apple has new terms",
  content: `${notice("info", "Apple pauses access to your notes until you accept its new terms on iCloud.com. If this screen stays, Apple still shows them as open.")}
${errorLine}
<div class="actions"><a class="button primary" href="https://www.icloud.com/" target="_blank" rel="noopener noreferrer">Open iCloud.com</a><button type="button" class="button" data-click="${action}" data-busy="Checking">I've accepted the terms</button></div>`,
});

export const termsPage = (next: string | null) => page("Apple terms", [termsScreen("checkTerms")], { data: { next: next ?? "/settings" } });

// Web access off keeps Apple from handing over notes: the same screen during sign-in and later. An error replaces the notice.
const webScreen = (action: "finishLogin" | "checkWeb", hidden = false): Screen => ({
  id: "web", hidden, title: "Turn on web access",
  content: `${notice("info", "Peaam needs iCloud web access to reach your notes.")}
${notice("attention")}
${step(1, "In iPhone Settings, tap your name &gt; iCloud")}
${step(2, "Turn on Access iCloud Data on the Web. On iOS 26.4 or later: iCloud.com &gt; Allow Data Access")}
${step(3, "Come back here and tap Try again")}
<button type="button" class="button primary" data-click="${action}" data-busy="Checking">Try again</button>`,
});

export const webAccessPage = (next: string | null) => page("Web access", [webScreen("checkWeb")], { data: { next: next ?? "/settings" } });

export function signInPage(next: string, prefillEmail?: string, agree?: string): string {
  return page("Sign in", [
    { id: "signin", title: "Sign in to iCloud", note: `${agree ? `<p>${agree}</p>` : ""}<details><summary>How your sign-in stays private${icon("chev", 20)}</summary><p>We don't see your password. Your browser sends Apple a proof that you know it. This is called a zero-knowledge proof.</p></details>`, content: `<form class="stack" data-submit="startSignIn" novalidate>
<label class="field">Apple ID<input id="email" type="email" autocomplete="username" enterkeyhint="next" placeholder="you@icloud.com" value="${esc(prefillEmail ?? "")}" required></label>
<label class="field">Password<input id="password" type="password" autocomplete="current-password" enterkeyhint="go" placeholder="Your Apple password" required></label>
${errorLine}
<button type="submit" class="button primary" data-busy="Signing in">Sign in</button>
</form>` },
    { id: "code", hidden: true, title: "Enter the code", note: `<span id="code-sent">It shows on your Apple device.</span>`, content: `<form class="stack" data-submit="submitCode" novalidate>
<div class="digits">${"<i></i>".repeat(6)}<input type="text" inputmode="numeric" autocomplete="one-time-code" aria-label="Six-digit code" required pattern="[0-9]{6}" title="Six digits" data-input="digits"></div>
${errorLine}
<button type="submit" class="button primary" data-busy="Verifying">Verify</button>
</form>` },
    termsScreen("finishLogin", true),
    webScreen("finishLogin", true),
  ], { data: { next } });
}

const countDeep = (n: FolderNode): number => n.noteCount + n.children.reduce((s, c) => s + countDeep(c), 0);

// Ticking a folder ticks everything under it; any child can then be unticked. Quick Notes comes first, as in Apple
// Notes. Folders with children fold, open when something inside is shared.
function treeHtml(nodes: FolderNode[], checked: Set<string>): string {
  const hasChecked = (n: FolderNode): boolean => checked.has(n.id) || n.children.some(hasChecked);
  return nodes
    .map((n) => `<div class="node">
<div class="item" style="--row: f${Bun.hash(n.id).toString(36)}"><label><input type="checkbox" class="check" name="folder" value="${esc(n.id)}" ${checked.has(n.id) ? "checked" : ""} data-change="tick">${n.id === TRASH_FOLDER_RECORD_NAME ? TRASH_CHECK : FOLDER_CHECK}<span class="name">${esc(n.title)}</span></label>${n.children.length ? `<button type="button" class="fold" aria-label="Folders in ${esc(n.title)}" aria-expanded="${n.children.some(hasChecked)}" data-click="fold">${icon("chev", 16)}</button>` : ""}<span class="count">${countDeep(n)}</span></div>
${n.children.length ? `<div class="children"><div>${treeHtml(n.children, checked)}</div></div>` : ""}
</div>`)
    .join("");
}

// The folder is the checkbox: faded when off, a check when on, a dash when only part of its contents is shared.
const FOLDER_CHECK = `<svg class="fico" width="28" height="28" viewBox="0 0 24 24" aria-hidden="true"><path class="f" d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2h9A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" stroke-width="1.5" stroke-linejoin="round"/><path class="tick" d="M8.5 13l2.3 2.3L15.5 10.5" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path class="dash" d="M8.5 13.5h7" fill="none" stroke-width="2" stroke-linecap="round"/></svg>`;
// Recently Deleted's checkbox is a bin.
const TRASH_CHECK = `<svg class="fico" width="28" height="28" viewBox="0 0 24 24" aria-hidden="true"><path class="lid" d="M4 7h16M9.5 7V5.5A1.5 1.5 0 0 1 11 4h2a1.5 1.5 0 0 1 1.5 1.5V7" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path class="f" d="M6 7h12l-.9 12.6A1.5 1.5 0 0 1 15.6 21H8.4a1.5 1.5 0 0 1-1.5-1.4z" stroke-width="1.5" stroke-linejoin="round"/><path class="tick" d="M9.2 14l2 2 3.8-4" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path class="dash" d="M9.2 14h5.6" fill="none" stroke-width="2" stroke-linecap="round"/></svg>`;

const BOX_CHECK = `<svg class="fico" width="28" height="28" viewBox="0 0 24 24" aria-hidden="true"><rect class="f" x="4" y="4" width="16" height="16" rx="4" stroke-width="1.5"/><path class="tick" d="M8.3 12.3l2.6 2.6 4.8-5.3" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

// The stored grants back to a tick set; first visit ticks Notes, revoked access starts empty.
const checkedFrom = (p: PickerInput): Set<string> => (p.grants.length || p.revoked ? allowedFromGrants(p.grants, p.index) : new Set([DEFAULT_FOLDER]));

type PickerInput = { index: AccountIndex; tree: FolderNode[]; grants: Grant[]; revoked: boolean; building: boolean };

const CHOOSE = "Choose what AI can see.";
const pickerHtml = (p: PickerInput) => `<div class="tree">${treeHtml(p.tree, checkedFrom(p))}</div>
${p.building ? `<div class="wait" id="folders-wait">${`<div class="ghost" aria-hidden="true">${FOLDER_CHECK}<i></i><i></i></div>`.repeat(2)}<p>Finding your folders. It might take a few minutes the first time.</p></div>` : ""}`;

export const foldersPage = (p: PickerInput) => page("Pick folders", [{
  title: "Pick folders", note: CHOOSE,
  content: `<form class="stack" method="post" action="/folders">${pickerHtml(p)}<button type="submit" class="button primary" id="share" data-verb="Share" data-revoke disabled>Share</button></form>`,
}], { data: { mark: treeMark(p.index) } });

// The exact address where each main AI app receives access; * is an id. Anywhere else but this computer gets a warning.
const KNOWN_APPS = [
  "https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback",
  "https://chatgpt.com/connector/oauth/*", "https://chatgpt.com/connector_platform_oauth_redirect",
  "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-*",
  "https://www.perplexity.ai/rest/connections/oauth_callback", "https://enterprise.perplexity.ai/rest/connections/oauth_callback",
  "https://callback.mistral.ai/v1/integrations_auth/oauth2_callback", "https://grok.com/connectors-oauth-exchange-code/", "https://www.cursor.com/agents/mcp/oauth/callback",
];
export const isKnown = (to: URL) => LOCAL.includes(to.hostname) || KNOWN_APPS.includes(to.href.replace(/(?<=\/connector\/oauth\/|\/user_bound_custom-mcp-)[\w-]+$/, "*"));

export function consentPage(p: PickerInput & { client: OAuthClient; redirect: URL; query: Record<string, string> }): string {
  // The tick is the user's own, never one the app's link brings along.
  const hidden = Object.entries(p.query).filter(([k]) => k !== "trusted").map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join("");
  const known = isKnown(p.redirect);
  return page("Allow access", [{
    // An app picks its own name, so an unknown one goes by its address.
    title: `Allow ${esc(known ? p.client.client_name : p.redirect.hostname)}?`, note: CHOOSE, foot: appFoot(`Access goes to ${esc(p.redirect.hostname)}`),
    content: `<form class="stack" method="post" action="/oauth/authorize">
${known ? "" : `<label class="trust"><input type="checkbox" class="check" name="trusted" required>${BOX_CHECK}<span>I started this myself, in an app I trust.</span></label>`}
${pickerHtml(p)}
<div class="pair"><button type="submit" name="decision" value="deny" class="button" formnovalidate>Deny</button><button type="submit" name="decision" value="allow" class="button primary" id="share" data-verb="Allow" disabled>Allow</button></div>
${hidden}</form>`,
  }], { data: { mark: treeMark(p.index) } });
}

type SettingsInput = {
  account: Account;
  grants: Grant[];
  shared: Set<string>;
  tree: FolderNode[];
  lastCall: number | null;
  /** Apps holding a live login, each with where its access goes. */
  apps: { id: string; name: string; host: string }[];
  building: boolean;
  /** What Apple needs from the user before Notes work again, if anything. */
  needs: Exclude<ReconnectReason, "terms" | "web"> | null;
  /** The user revoked all folders. */
  revoked: boolean;
  next: string | null;
  mark: string;
  /** The host's own row, when it adds one. */
  access: Access | null;
  devices: { id: string; device: string | null; visited: number; here: boolean }[];
  /** The group to show open: `devices` or `ai`. */
  open?: string;
};

const ago = (ms: number) => {
  const m = Math.round((Date.now() - ms) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(ms).toLocaleDateString();
};

type Row = { icon: string; state?: "ok" | "bad" | "danger"; title: string; sub: string; action?: string; dim?: boolean; id?: string };
const row = (r: Row, tag = "div") => `<${tag} class="row${r.dim ? " dim" : ""}"><div class="badge ${r.state ?? ""}">${svg(r.icon)}</div><div class="texts"><b>${esc(r.title)}</b><span${r.id ? ` id="${r.id}" role="status"` : ""}>${esc(r.sub)}</span></div>${r.action ?? ""}</${tag}>`;
const group = (r: Row, rows: string[], open: boolean) => `<details class="group"${open ? " open" : ""}>${row({ ...r, action: icon("chev", 20) }, "summary")}<div><div class="stack">${rows.join("\n")}</div></div></details>`;
const post = (path: string, name: string, value: string, label: string) => `<form method="post" action="${path}"><input type="hidden" name="${name}" value="${esc(value)}"><button type="submit" class="link">${bold(label)}</button></form>`;
const DEVICE_ICONS: Record<string, string> = { iPhone: ICONS.phone, Android: ICONS.phone, iPad: ICONS.tablet };

const accessAction = ({ bad, action: { label, path, post } }: Access) => {
  const look = bad ? "button small primary" : "link", text = bad ? label : bold(label);
  return post ? `<form method="post" action="${path}"><button type="submit" class="${look}">${text}</button></form>` : `<a class="${look}" href="${path}">${text}</a>`;
};

export function settingsPage(input: SettingsInput): string {
  const { account, needs, revoked, apps, lastCall, access } = input;
  const paused = access && !access.open ? access.waiting : "";
  const count = (nodes: FolderNode[]): number => nodes.reduce((sum, n) => sum + (input.shared.has(n.id) ? n.noteCount : 0) + count(n.children), 0);
  const notes = count(input.tree);
  const folders = revoked ? "Access revoked" : !input.grants.length ? "Nothing shared yet" : `${input.grants.length} folder${input.grants.length === 1 ? "" : "s"}, ${input.building ? "finding your notes" : `${notes} note${notes === 1 ? "" : "s"}`}`;

  const apple = { icon: ICONS.apple, title: "Account & devices" } as const;
  const ai = { icon: ICONS.spark, title: "Connect AI" } as const;
  const devices = [
    ...input.devices.map((d) => row({ icon: DEVICE_ICONS[d.device ?? ""] ?? ICONS.computer, title: d.device ?? "Browser", sub: d.here ? "This device" : `Used ${ago(d.visited)}`, action: post("/logout", "device", d.id, "Disconnect") })),
    row({ icon: ICONS.trash, state: "danger", title: "All devices", sub: "Erases all Peaam data", action: `<button type="button" class="link danger" data-click="show" data-show="erase">${bold("Sign out")}</button>` }),
  ];
  const rows = [
    needs === "signin" ? row({ ...apple, state: "bad", sub: "Apple sign-in expired", action: `<a class="button small primary" href="/?next=%2Fsettings">Reconnect</a>` })
      : needs === "device" ? row({ ...apple, state: "bad", sub: "Needs approval on your device", id: "pcs", action: `<button type="button" class="button small primary" data-click="armPcs" data-busy="Approve">Approve</button>` })
      : group({ ...apple, state: "ok", sub: account.apple_id }, devices, input.open === "devices"),
    // Devices stay listed while Apple needs the user.
    ...(needs ? devices : []),
    ...(access ? [row({ ...access, state: access.bad ? "bad" : "ok", action: accessAction(access) })] : []),
    row({ icon: ICONS.folder, state: needs || input.building ? undefined : revoked ? "bad" : "ok", title: "Shared folders", sub: folders, dim: !!needs, action: needs ? "" : `<a class="link" href="/folders">${bold("Edit")}</a>` }),
    apps.length && !needs && !paused
      ? group({ ...ai, state: lastCall ? "ok" : undefined, sub: lastCall ? `Last used ${ago(lastCall)}` : "Connected. Try: “Find my notes about travel.”" }, [
        ...apps.map((a) => row({ icon: ICONS.spark, title: a.name, sub: a.name === a.host ? "" : a.host, action: post("/disconnect", "client", a.id, "Disconnect") })),
        row({ icon: ICONS.newSpark, title: "Connect more", sub: "Add another AI", action: `<a class="link" href="/connect">${bold("Connect")}</a>` }),
      ], input.open === "ai")
      : row({ ...ai, dim: !!needs, sub: needs ? "Waiting for your Apple account" : paused || "Not connected yet", action: needs || paused ? "" : `<a class="button small primary" href="/connect">Connect</a>` }),
    ...(apps.length && (needs || paused) ? apps.map((a) => row({ icon: ICONS.spark, title: a.name, sub: a.name === a.host ? "" : a.host, action: post("/disconnect", "client", a.id, "Disconnect") })) : []),
  ];

  // The title changes only when something is broken; each row tells its own state.
  const title = needs && access?.bad ? "Two things need you" : needs || access?.bad ? "One thing needs you" : "Settings";
  return page("Settings", [
    { id: "settings", title, content: rows.join("\n") },
    { id: "erase", hidden: true, title: "Sign out all devices?", note: `Ends AI access and erases your folder choices and 7 days of undo. Your Apple notes stay as is. Signing in again takes a few minutes.${access?.leaving ? ` ${esc(access.leaving)}` : ""}`, content: `${row({ ...apple, title: "Apple account", state: "ok", sub: account.apple_id })}
<form class="pair" method="post" action="/erase"><button type="button" class="button" data-click="show" data-show="settings">Stay</button><button type="submit" class="button primary revoke">Sign out</button></form>` },
  ], { data: { next: input.next ?? "/settings", mark: input.mark, ...(needs ? {} : { apps: String(apps.length), unused: String(!lastCall) }) } });
}
