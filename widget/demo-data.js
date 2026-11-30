// Fake data for the browser preview: open page.html?demo=1
window.DEMO_DATA = {
  jobs: [
    { title: "Checkout page redesign", file: "checkout-redesign.md", date: "2026-11-10", days: 0, where: "~/code/my-shop",
      status: "new layout works on desktop; mobile still to check", left: "mobile still to check" },
    { title: "Nightly backup script", file: "nightly-backup.md", date: "2026-11-05", days: 5, where: "~/code/scripts",
      status: "script written and tested by hand; schedule it and verify a restore", left: "schedule it and verify a restore" },
    { title: "Docs site migration", file: "docs-migration.md", date: "2026-10-28", days: 13, where: "~/code/docs",
      status: "pages moved; redirects missing", left: "redirects missing" },
  ],
  mine: ["Renew the domain", "Call the accountant"],
  done: [{ text: "Update the laptop", date: "2026-11-09" }],
  version: "1-1",
};
