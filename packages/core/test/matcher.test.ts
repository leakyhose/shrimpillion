import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PRESETS, grade, hasSpellingRule, normalize, numberForms, preparePrompt, singulars, typoBudget, type Answer } from "../src/index.ts";
import { DATA, liveFiles, runLive } from "../scripts/eval-live.ts";

// Expectations below come from live krillion.io probes (research/notes/matcher-*.md).

const countries: Answer[] = [
  { name: "Iraq", tier: "shrimpillion" },
  { name: "Trinidad and Tobago", tier: "deepcut" },
  { name: "Saint Vincent and the Grenadines", tier: "deepcut" },
  { name: "Sierra Leone", tier: "rare" },
  { name: "Burkina Faso", tier: "rare" },
  { name: "Golden State Warriors", tier: "schooler" },
  { name: "Senegal", tier: "rare" },
  { name: "Madagascar", tier: "rare" },
  { name: "Botswana", tier: "rare" },
  { name: "Ghana", tier: "schooler" },
  { name: "Togo", tier: "rare" },
  { name: "Iran", tier: "schooler" },
  { name: "Comoros", tier: "deepcut" },
  { name: "Italy", tier: "plankton" },
  { name: "Japan", tier: "plankton", aliases: ["Japn", "Nippon"] },
];
const p = preparePrompt("Name a country in the world", countries);
const name = (input: string, prepared = p) => {
  const r = grade(prepared, input);
  return r.status === "accept" || r.status === "correction" ? `${r.status}:${r.answer.name}` : r.status;
};

describe("normalize", () => {
  it("strips decomposable accents, apostrophes, punctuation and one leading article", () => {
    expect(normalize("  The Café-au-lait! ")).toBe("cafe au lait");
    expect(normalize("Trinidad & Tobago")).toBe("trinidad and tobago");
    expect(normalize("A Bug’s Life")).toBe("bugs life");
    expect(normalize("S.W.A.T.")).toBe("s w a t");
    expect(normalize("Paint + primer")).toBe("paint plus primer");
    expect(normalize("The The Hague")).toBe("the hague");
  });
  it("keeps letters that do not decompose (krillion does not fold ł ø æ ß)", () => {
    expect(normalize("Głogów")).toBe("głogow");
    expect(normalize("Straße")).toBe("straße");
  });
});

describe("grade (faithful)", () => {
  it("accepts exact names only", () => {
    expect(name("trinidad & tobago")).toBe("accept:Trinidad and Tobago");
    expect(name("THE iraq")).toBe("accept:Iraq");
  });

  it("corrects aliases and last-word plurals or singulars", () => {
    expect(name("japn")).toBe("correction:Japan");
    expect(name("nippons")).toBe("correction:Japan");
    expect(name("italies")).toBe("correction:Italy");
    expect(name("italys")).toBe("correction:Italy");
    expect(name("comoro")).toBe("correction:Comoros");
    expect(numberForms("pansy")).toContain("pansies");
    expect(numberForms("potty")).not.toContain("pottys");
    for (const w of ["glass", "is", "bus"].filter((x) => x.endsWith("ss"))) expect(singulars(w)).toEqual([]);
  });

  it("budgets single words by typed length, swaps cost two", () => {
    expect([4, 5, 7, 8, 11, 12, 20].map(typoBudget)).toEqual([0, 1, 1, 2, 2, 3, 3]);
    expect(name("ghna")).toBe("reject"); // typed 4: no typos
    expect(name("toxgo")).toBe("correction:Togo"); // typed 5 decides, not the answer's 4
    expect(name("ghxna")).toBe("correction:Ghana");
    expect(name("gxaxa")).toBe("reject");
    expect(name("senegla")).toBe("reject"); // a swap is 2 edits
    expect(name("botswnaa")).toBe("correction:Botswana");
    expect(name("madagsacxr")).toBe("reject");
  });

  it("compares merged or split guesses as whole strings, spaces included", () => {
    expect(name("sierraleone")).toBe("correction:Sierra Leone");
    expect(name("sierraleonx")).toBe("correction:Sierra Leone");
    expect(name("sixrrxleone")).toBe("reject");
    expect(name("goldenstate warrixrs")).toBe("correction:Golden State Warriors");
    expect(name("burkinaf aso")).toBe("reject"); // same word count: word by word
  });

  it("budgets phrase words by the longer word, with a bonus for 6–7 letter words that start right", () => {
    expect(name("sixrrx leone")).toBe("correction:Sierra Leone");
    expect(name("sxerrx leone")).toBe("reject");
    expect(name("sierra lexnx")).toBe("reject");
    expect(name("sierra leon")).toBe("correction:Sierra Leone");
    expect(name("burkina fxso")).toBe("reject");
    expect(name("sira lexne")).toBe("reject"); // 3 edits, but a 10-character guess allows 2
  });

  it("never fuzzes a number", () => {
    const films = preparePrompt("Name a Pixar feature film", [
      { name: "Toy Story 3", tier: "schooler" },
      { name: "Cars", tier: "schooler" },
      { name: "Toy Story", tier: "plankton" },
    ]);
    expect(name("toystory3", films)).toBe("correction:Toy Story 3");
    expect(name("toy story 4", films)).toBe("reject");
    expect(name("toy story two", films)).toBe("reject"); // number words come from aliases
  });

  it("has no rule-made St/Saint, dropped 'and' or partial names", () => {
    expect(name("st vincent and the grenadines")).toBe("reject");
    expect(name("trinidad tobago")).toBe("reject");
    const people = preparePrompt("Name a person who lived before the year 1 AD", [{ name: "Plautia Urgulanilla", tier: "deepcut" }]);
    expect(name("plautia", people)).toBe("reject");
  });

  it("picks the nearest answer, then the more common tier, then alphabetically", () => {
    expect(name("nigera", preparePrompt("Name a country", [
      { name: "Niger", tier: "rare" }, { name: "Nigeria", tier: "plankton" }, { name: "Algeria", tier: "schooler" },
    ]))).toBe("correction:Nigeria");
  });

  it("answers near misses of only deep cuts with 'check your spelling' on dailies", () => {
    const daily = preparePrompt("Name a country in the world", countries, { daily: true });
    expect(name("comorxs", daily)).toBe("spelling");
    expect(name("comorxs")).toBe("correction:Comoros"); // packs always correct
    expect(name("comoro", daily)).toBe("correction:Comoros"); // an exact variant still corrects
    expect(name("trinidad and tobagx", daily)).toBe("correction:Trinidad and Tobago"); // a space: correction
    expect(name("trinidadandtobagx", daily)).toBe("correction:Trinidad and Tobago"); // over 10 characters
    expect(grade(daily, "comorxs", PRESETS.forgiving).status).toBe("correction");
  });

  it("takes no typos on the lexicon pack, and only real plurals", () => {
    const lex = preparePrompt("Name an English word containing “ough”", [
      { name: "though", tier: "plankton" },
      { name: "walkthrough", tier: "schooler" },
      { name: "doughtily", tier: "deepcut" },
      { name: "homeboy", tier: "rare", aliases: ["home boy"] },
    ], { exactOnly: true });
    expect(name("thouhg", lex)).toBe("reject");
    expect(name("walk through", lex)).toBe("reject");
    expect(name("walkthroughs", lex)).toBe("correction:walkthrough");
    expect(name("homeboys", lex)).toBe("correction:homeboy");
    expect(name("home boy", lex)).toBe("correction:homeboy");
    expect(name("doughtilys", lex)).toBe("reject");
  });

  it("gives no shared-table aliases on prompts with a spelling rule, but keeps the answer's own", () => {
    const long = preparePrompt("Name a country with 8 or more letters", [
      { name: "North Korea", tier: "plankton", aliases: ["Hermit Kingdom"] },
    ]);
    expect(grade(long, "dprk").status).toBe("reject");
    expect(grade(long, "hermit kingdom").status).toBe("correction");
    expect(hasSpellingRule("Name an international airport (must say full name)")).toBe(true);
    expect(hasSpellingRule("Name a letter of the Greek alphabet")).toBe(false);
  });

  it("strict preset has no typos", () => {
    expect(grade(p, "ghxna", PRESETS.strict).status).toBe("reject");
    expect(grade(p, "japn", PRESETS.strict).status).toBe("correction");
  });
});

describe("partial names (forgiving preset only)", () => {
  const st = preparePrompt("Name a character from Stranger Things", [
    { name: "Will Byers", tier: "plankton" },
    { name: "Jonathan Byers", tier: "schooler" },
    { name: "Dr. Brenner", tier: "schooler" },
  ]);
  const n = (input: string) => {
    const r = grade(st, input, PRESETS.forgiving);
    return r.status === "correction" || r.status === "accept" ? r.answer.name : r.status;
  };
  it("matches a person's unique first or last name, not shared ones", () => {
    expect(n("will")).toBe("Will Byers");
    expect(n("brenner")).toBe("Dr. Brenner");
    expect(n("byers")).toBe("reject");
    expect(grade(st, "brenner").status).toBe("reject"); // not krillion behaviour
  });
});

// Needs the raw data in research/, which is not part of the repo.
const fixtures = liveFiles().filter((f) => /fixtures-typos\.jsonl$/.test(f));
describe.skipIf(!existsSync(DATA) || !fixtures.length)("live krillion fixtures", () => {
  it("agrees with krillion on the typo fixtures", () => {
    const results = runLive(fixtures);
    const ok = results.filter((r) => r.ok).length;
    // 18 known misses: hidden tie order and a few aliases krillion keeps exact-only.
    expect(ok / results.length).toBeGreaterThan(0.95);
  });
});
