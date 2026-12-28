/** `promotion` with each `apply.when`: refused before a merge, and moved to a release with every file or none. */
import { describe, expect, it } from "vitest";
import { INIT, repository, TWO_PROJECTS } from "./repository";

const ORIGIN = "https://github.com/acme/infra.git";
const NO_DEV = Object.fromEntries(Object.entries(TWO_PROJECTS).filter(([f]) => f !== "net/Pulumi.dev.yaml"));

describe("promotion with an update before merge", () => {
  it("is refused by config check, init and ci in one message, which write nothing", async () => {
    const r = repository({ ...TWO_PROJECTS, "plywood.yml": "promotion: [dev, prod]\napply: { when: pull-request }\n" }, ORIGIN);
    const before = r.files();
    const said = [];
    for (const argv of [["config", "check"], INIT, ["ci"]]) {
      const ran = await r.run(argv);
      expect(ran.code, argv.join(" ")).toBe(1);
      said.push(/promotion .*apply\.when: pull-request.*$/m.exec(ran.err)?.[0]);
    }
    expect(said[0]).toBeDefined();
    expect(new Set(said).size).toBe(1);
    expect(r.files()).toEqual(before);
  });
});
