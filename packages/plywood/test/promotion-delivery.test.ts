/** `promotion` with each `apply.when`: refused before a merge, and moved to a release with every file or none. */
import { afterEach, describe, expect, it } from "vitest";
import { chantProduct, setChantProductForTests } from "../src/chant-product";
import { INIT, repository, TWO_PROJECTS } from "./repository";

const ORIGIN = "https://github.com/acme/infra.git";

afterEach(() => setChantProductForTests("reset"));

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

describe("plywood ci that cannot finish", () => {
  it("writes no file when the committed waves are not promotion's, and names plywood init, which fixes it", async () => {
    const r = repository(TWO_PROJECTS, ORIGIN);
    expect((await r.run([...INIT, "--preset", "merge"])).code).toBe(0);
    r.write("plywood.yml", "promotion: [dev, prod]\n");
    const before = r.files();
    const ran = await r.run(["ci"]);
    expect(ran.code).toBe(1);
    expect(ran.err).toMatch(/run 'plywood init'/);
    expect(r.files()).toEqual(before);
    expect((await r.run(INIT)).code).toBe(0);
    const again = await r.run(["ci"]);
    expect(again.code, again.err).toBe(0);
  }, 60_000);

  it("leaves every file as it was when a later generator fails, new files and removed ones included", async () => {
    const r = repository(TWO_PROJECTS, ORIGIN);
    expect((await r.run([...INIT, "--preset", "merge"])).code).toBe(0);
    r.write("plywood.yml", "promotion: [dev, prod]\nreview: { key_secret: REVIEW_KEY }\n");
    expect((await r.run(INIT)).code).toBe(0);
    // A file `plywood ci` removes under promotion.
    r.write(".github/workflows/pulumi-up.yml", "# generated. Regenerate with: chant run --generate github --spec .chant/op-waves/pulumi-up.spec.json\njobs: {}\n");
    r.write(".github/workflows/plywood.yml", "name: old\n");
    const before = r.files();
    const real = await chantProduct();
    setChantProductForTests({ ...real, runChantInProcess: async (argv, words, options) => (argv.some((a) => a.includes("plywood-review")) ? 3 : real.runChantInProcess(argv, words, options)) });
    const ran = await r.run(["ci"]);
    expect(ran.code).toBe(3);
    expect(ran.err).toMatch(/every file is as it was/);
    expect(r.files()).toEqual(before);
  }, 60_000);
});
