// A host's plug: an account it pauses and a report it files, here into a file.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

export default ({ dir }) => ({
  visit: async () => null,
  handle: async () => new Response("Not found", { status: 404 }),
  access: (user) => (user.email.startsWith("paused") ? { open: false, bad: true, icon: "", title: "Paused", sub: "", action: { label: "Open", path: "/settings", post: false }, waiting: "This account is paused.", refusal: "The host paused this account. Tell the user to open the settings page." } : null),
  report: async (user, report) => (appendFileSync(join(dir, "reports.jsonl"), `${JSON.stringify({ email: user.email, ...report })}\n`), "sent"),
});
