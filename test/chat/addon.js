// The host's plug as the hosted copy has it: a plan that can lapse and a report that is filed, here into a file.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

export default ({ dir }) => ({
  visit: async () => null,
  handle: async () => new Response("Not found", { status: 404 }),
  access: (user) => (user.email.startsWith("lapsed") ? { open: false, bad: true, icon: "", title: "Plan ended", sub: "", action: { label: "Renew", path: "/plan", post: false }, waiting: "Your plan has ended.", refusal: "The plan has ended. Ask the user to renew it at https://peaam.com/settings." } : null),
  report: async (user, report) => (appendFileSync(join(dir, "reports.jsonl"), `${JSON.stringify({ email: user.email, ...report })}\n`), "sent"),
});
