/**
 * A daily check that plywood and terragucci pin the same chant
 * (scripts/same-chant.mjs), rendered into .github/workflows/same-chant.yml by
 * `just ci`. It runs on a schedule and by hand, never on a pull request: as a
 * required check it would block whichever repository moved its pin first.
 *
 * It is a workflow of its own so that a scheduled run reports no `package` or
 * `site` check on main's commit.
 */
import { ACTION_PINS, usesRef } from "@intentius/chant/action-pins";
import { Workflow, Job, Step } from "@intentius/chant-lexicon-github";

export const workflow = new Workflow({
  name: "same-chant",
  on: {
    schedule: [{ cron: "23 7 * * *" }],
    workflow_dispatch: {},
  },
  permissions: { contents: "read" },
});

export const sameChant = new Job({
  name: "same-chant",
  "runs-on": "ubuntu-latest",
  timeoutMinutes: 5,
  steps: [
    new Step({ name: "Checkout", uses: usesRef(ACTION_PINS.checkout7) }),
    new Step({ name: "Setup Node.js", uses: usesRef(ACTION_PINS.setupNode7), with: { "node-version": "24" } }),
    new Step({ name: "Compare the chant pins with terragucci's main", run: "node scripts/same-chant.mjs" }),
  ],
});
