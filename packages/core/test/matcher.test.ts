import { existsSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { PRESETS, grade, hasSpellingRule, normalize, preparePrompt, singulars, type Answer } from "../src/index.ts";
import { DATA, runProbes, type ProbeOutcome } from "../scripts/eval-probes.ts";

const countries: Answer[] = [
  { name: "Iraq", tier: "shrimpillion" },
  { name: "Trinidad and Tobago", tier: "deepcut" },
  { name: "Saint Vincent and the Grenadines", tier: "deepcut" },
  { name: "Republic of the Congo", tier: "deepcut" },
  { name: "DR Congo", tier: "rare" },
  { name: "Guinea-Bissau", tier: "deepcut" },
  { name: "Costa Rica", tier: "schooler" },
  { name: "Iran", tier: "schooler" },
  { name: "Oman", tier: "rare" },
  { name: "Mercury (planet)", tier: "rare", aliases: ["Hermes"] },
];
const p = preparePrompt("Name a country with a coastline", countries);
const name = (input: string) => {
  const r = grade(p, input);
  return r.status === "reject" ? "reject" : `${r.status}:${r.answer.name}`;
};

describe("normalize", () => {
  it("strips accents, punctuation, leading articles and & ", () => {
    expect(normalize("  The Café-au-lait! ")).toBe("cafe au lait");
    expect(normalize("Trinidad & Tobago")).toBe("trinidad and tobago");
    expect(normalize("Dr. Brenner")).toBe("dr brenner");
    expect(normalize("Jack-o'-lantern")).toBe("jack o lantern");
    expect(normalize("Straße")).toBe("strasse");
    expect(normalize("11")).toBe("11");
  });
});

describe("grade (faithful)", () => {
  it("accepts exact names after normalization", () => {
    expect(name("trinidad & tobago")).toBe("accept:Trinidad and Tobago");
    expect(name("THE iraq")).toBe("accept:Iraq");
  });

  it("applies per-word typo budgets", () => {
    expect(name("omqn")).toBe("reject"); // 4 letters: no typos
    expect(name("omqan")).toBe("correction:Oman");
    expect(name("costa ricca")).toBe("correction:Costa Rica");
    expect(name("costa rqca")).toBe("reject");
  });

  it("inside a phrase, budgets each word by the longer of typed and answer word", () => {
    const veg = preparePrompt("Name a fruit or vegetable", [
      { name: "Bamby tomato", tier: "deepcut" },
      { name: "Belarusian baby tomato", tier: "deepcut" },
      { name: "Sri Lanka", tier: "rare" },
      { name: "Qatar", tier: "rare" },
    ]);
    const v = (input: string) => {
      const r = grade(veg, input);
      return r.status === "reject" ? "reject" : r.answer.name;
    };
    expect(v("baby tomato")).toBe("Bamby tomato"); // a whole name beats the end of another
    expect(v("sri lnka")).toBe("Sri Lanka");
    expect(v("qaar")).toBe("reject"); // a lone word still goes by what was typed
    expect(name("costa rca")).toBe("reject");
  });

  it("counts a swap as two edits", () => {
    expect(name("qraiq")).toBe("reject");
  });

  it("handles filler words and junk short words", () => {
    expect(name("trinidad tobago")).toBe("correction:Trinidad and Tobago");
    expect(name("trinidad n tobago")).toBe("correction:Trinidad and Tobago");
    expect(name("trinidad amd tobago")).toBe("reject");
    expect(name("saint vincent grenadines")).toBe("reject");
    expect(name("st vincent and the grenadines")).toBe("correction:Saint Vincent and the Grenadines");
    expect(name("republic congo")).toBe("reject"); // only "and" may go missing; other short forms need an alias
  });

  it("never fuzzes a number", () => {
    const films = preparePrompt("Name a Pixar feature film", [
      { name: "Toy Story 3", tier: "schooler" },
      { name: "Cars", tier: "schooler" },
    ]);
    const f = (input: string) => {
      const r = grade(films, input);
      return r.status === "reject" ? "reject" : r.answer.name;
    };
    expect(f("toy story3")).toBe("Toy Story 3");
    expect(f("toy story 4")).toBe("reject");
    expect(f("c4rs")).toBe("reject");
  });

  it("takes no typos, joins or splits on word prompts", () => {
    const lex = preparePrompt("Name an English word containing “ough”", [
      { name: "though", tier: "plankton" },
      { name: "walkthrough", tier: "schooler" },
    ]);
    expect(grade(lex, "thouhg").status).toBe("reject");
    expect(grade(lex, "walk through").status).toBe("reject");
    expect(grade(lex, "walkthroughs").status).toBe("correction");
  });

  it("compares without spaces when word counts differ", () => {
    expect(name("costarica")).toBe("correction:Costa Rica");
    expect(name("guineabissau")).toBe("correction:Guinea-Bissau");
    expect(name("guieabisau")).toBe("reject");
  });

  it("breaks typo ties alphabetically", () => {
    expect(name("iranq")).toBe("correction:Iran");
  });

  it("uses bracket-less names and curated aliases", () => {
    expect(name("mercury")).toBe("correction:Mercury (planet)");
    expect(name("hermes")).toBe("correction:Mercury (planet)");
  });

  it("folds singular and plural", () => {
    const parts = preparePrompt("Name a body part people have exactly two of", [
      { name: "Wenises", tier: "rare" },
      { name: "Ears", tier: "plankton" },
      { name: "Feet", tier: "plankton" },
      { name: "Nostril wings", tier: "deepcut" },
      { name: "Nostrils", tier: "schooler" },
      { name: "Kneecap", tier: "schooler" },
      { name: "Pelvis", tier: "rare" },
    ]);
    const part = (input: string) => {
      const r = grade(parts, input);
      return r.status === "reject" ? "reject" : `${r.status}:${r.answer.name}`;
    };
    expect(part("wenis")).toBe("correction:Wenises");
    expect(part("ear")).toBe("correction:Ears");
    expect(part("foot")).toBe("correction:Feet");
    expect(part("nostril")).toBe("correction:Nostrils");
    expect(part("kneecaps")).toBe("correction:Kneecap");
    for (const w of ["pelvis", "glass", "cactus", "bus"]) expect(singulars(w)).toEqual([]);
    expect(grade(parts, "ear", PRESETS.strict).status).toBe("correction");
  });

  it("knows well-known other names", () => {
    expect(name("dr congo")).toBe("accept:DR Congo");
    expect(name("drc")).toBe("correction:DR Congo");
    expect(name("congo")).toBe("correction:DR Congo");
    expect(name("republic of iraq")).toBe("correction:Iraq");
    expect(name("persia")).toBe("correction:Iran");
    expect(name("kingdom")).toBe("reject"); // only in "Kingdom of Iraq", which counts as a whole name only
  });

  it("gives no aliases on prompts with a spelling rule", () => {
    const long = preparePrompt("Name a country with 8 or more letters", [
      { name: "North Korea", tier: "plankton", aliases: ["Hermit Kingdom"] },
    ]);
    expect(grade(long, "dprk").status).toBe("reject"); // shared table alias, but only 4 letters
    expect(grade(long, "hermit kingdom").status).toBe("reject");
    expect(hasSpellingRule("Name an international airport (must say full name)")).toBe(true);
    expect(hasSpellingRule("Name a letter of the Greek alphabet")).toBe(false);
    expect(hasSpellingRule("Name a sovereign country whose flag contains both red and white")).toBe(false);
  });

  it("strict preset has no typos or partials", () => {
    expect(grade(p, "omqan", PRESETS.strict).status).toBe("reject");
    expect(grade(p, "trinidad tobago", PRESETS.strict).status).toBe("correction");
  });
});

describe("partial names", () => {
  const st = preparePrompt("Name a character from Stranger Things", [
    { name: "Will Byers", tier: "plankton" },
    { name: "Jonathan Byers", tier: "schooler" },
    { name: "Jim Hopper", tier: "plankton" },
    { name: "Sara Hopper", tier: "deepcut" },
    { name: "Terry Ives", tier: "rare" },
    { name: "Becky Ives", tier: "deepcut" },
    { name: "Dr. Brenner", tier: "schooler" },
  ]);
  const n = (input: string) => {
    const r = grade(st, input);
    return r.status === "reject" ? "reject" : r.answer.name;
  };
  it("matches a person's unique first or last name, not shared ones", () => {
    expect(n("will")).toBe("Will Byers");
    expect(n("hopper")).toBe("reject"); // Jim and Sara; krillion gets this from an alias
    expect(n("brenner")).toBe("Dr. Brenner");
    expect(n("byers")).toBe("reject");
    expect(n("ives")).toBe("reject");
    expect(n("doctor brenner")).toBe("reject");
  });
  it("only on prompts about people", () => {
    const places = preparePrompt("Name a country with a coastline", [{ name: "Papua New Guinea", tier: "deepcut" }]);
    expect(grade(places, "papua").status).toBe("reject");
  });
});

// Needs the raw data in research/, which is not part of the repo.
describe.skipIf(!existsSync(DATA))("probe log", () => {
  let results: ProbeOutcome[];
  beforeAll(() => {
    results = runProbes("faithful");
  });
  // St/Saint and joined-word typos: knowingly a little looser than krillion.
  const LOOSER = ["saint johns wort tea", "lo men"];
  it("accepts no probed reject beyond the known looser single words", () => {
    const rejects = results.filter((r) => r.expected === "reject");
    expect(rejects.filter((r) => !r.ok).map((r) => r.input).sort()).toEqual([...LOOSER].sort());
  });
  it("matches at least 287 of the 318 accepted guesses (the rest need per-prompt aliases)", () => {
    const matches = results.filter((r) => r.expected !== "reject");
    expect(matches.filter((r) => r.ok).length).toBeGreaterThanOrEqual(287);
  });
});
