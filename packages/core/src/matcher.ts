import { commonAliases, hasSpellingRule } from "./aliases.ts";
import { editDistance } from "./distance.ts";
import { normalize, singulars, words } from "./normalize.ts";
import type { Answer } from "./types.ts";

/**
 * How a key was derived from an answer. Lower rank wins ties.
 * - canonical: the answer's own name
 * - derived:   other spellings (curated aliases, singular/plural, "and" left out, St/Saint, no brackets)
 * - partial:   a person's first or last name on its own ("federer" -> Roger Federer)
 */
export type KeyKind = "canonical" | "derived" | "partial";
const KIND_RANK: Record<KeyKind, number> = { canonical: 0, derived: 1, partial: 2 };

export interface MatchOptions {
  /** Allowed edits per typed word = floor(len / typoDivisor)… */
  typoDivisor: number;
  /** …and 0 for typed words of this many characters or fewer. */
  shortWordMax: number;
  /** Total edits allowed across the whole guess. */
  editCap: number;
  /** Most edits allowed when word counts differ and the guess is compared without spaces. */
  joinedEdits: number;
  /** Count an adjacent letter swap as 1 edit instead of 2. */
  swapsAsOne: boolean;
  /** Match other spellings: aliases, singular/plural, "and" left out. */
  derived: boolean;
  /** Match a person's unique first or last name on its own. */
  partial: boolean;
}

export type MatchPreset = "faithful" | "forgiving" | "strict";

export const PRESETS: Record<MatchPreset, MatchOptions> = {
  faithful: {
    typoDivisor: 4, shortWordMax: 4, editCap: 3, joinedEdits: 1,
    swapsAsOne: false, derived: true, partial: true,
  },
  forgiving: {
    typoDivisor: 3, shortWordMax: 3, editCap: 4, joinedEdits: 2,
    swapsAsOne: true, derived: true, partial: true,
  },
  /** No typo tolerance and no partial names; exact names and other spellings only. */
  strict: {
    typoDivisor: Infinity, shortWordMax: Infinity, editCap: 0, joinedEdits: 0,
    swapsAsOne: false, derived: true, partial: false,
  },
};

export type MatchResult =
  | { status: "accept"; answerIndex: number; answer: Answer; how: "exact" }
  | { status: "correction"; answerIndex: number; answer: Answer; how: KeyKind; distance: number }
  | { status: "reject" };

interface Key {
  words: string[];
  joined: string;
  answerIndex: number;
  kind: KeyKind;
}

/** curated: written down on purpose (an alias), as opposed to made by a rule. */
type Entry = { answerIndex: number; kind: KeyKind; curated?: boolean };

export interface PreparedPrompt {
  answers: readonly Answer[];
  /** Normalized canonical name -> answer index. */
  exact: Map<string, number>;
  /** Sorted by joined length, so a guess only scans keys of similar length. */
  keys: Key[];
  /** Spelling is the point of the prompt: no typos ("an English word containing 'ough'"). */
  exactOnly: boolean;
}

export interface PrepareOptions {
  /** No typo tolerance, whatever the preset (krillion's lexicon pack works this way). */
  exactOnly?: boolean;
}

/** Typed words of 1–2 letters between other words are ignored ("trinidad n tobago"). */
const SHORT_MIDDLE_WORD_MAX = 2;
const SWAPS: Record<string, string> = { saint: "st", st: "saint", mount: "mt", mt: "mount" };
/** Prompts whose answers are people or characters, where a first or last name alone is a fair guess. */
const PEOPLE =
  /\b(characters?|actors?|actress(es)?|singers?|rappers?|presidents?|athletes?|musicians?|authors?|artists?|celebrit(y|ies)|politicians?|scientists?|footballers?|golfers?|boxers?|wrestlers?|comedians?|villains?|philosophers?|composers?|painters?|poets?|writers?|directors?|chefs?|someone|players?)\b/i;
const NOT_PEOPLE = /\b(games?|sports?|cities|city|countr(y|ies)|platforms?|pitch(es)?|filler)\b/i;
/** Prompts that ask for an English word: spelling is the answer, so no typos. */
const WORD_PROMPT = /(?<!one-)\bwords?\b/i;
const NAME_PART_SKIP = new Set(["jr", "sr", "ii", "iii", "iv", "the", "and", "of", "von", "van", "der", "de", "da", "la", "le", "dr", "mr", "mrs", "ms", "sir", "st"]);

export const isPeoplePrompt = (promptText: string) => PEOPLE.test(promptText) && !NOT_PEOPLE.test(promptText);
export const isWordPrompt = (promptText: string) => WORD_PROMPT.test(promptText) && hasSpellingRule(promptText);

/** Drop typed junk words of 1–2 letters from the middle of a guess of 3+ words. */
function withoutShortMiddle(ws: string[]): string[] {
  if (ws.length < 3) return ws;
  return ws.filter((w, i) => i === 0 || i === ws.length - 1 || !(w.length <= SHORT_MIDDLE_WORD_MAX && /^[a-z]+$/.test(w)));
}

/** The phrase with its last word made singular, one per possible singular ("wenises" -> wenis, wenise). */
function singularForms(ws: string[]): string[][] {
  const last = ws[ws.length - 1];
  return last ? singulars(last).map((s) => [...ws.slice(0, -1), s]) : [];
}

/** Rule-made other spellings: St/Saint, Mt/Mount, and a dropped "and" ("trinidad tobago", "mac cheese"). */
function derivedForms(ws: string[]): string[][] {
  const out: string[][] = [];
  if (ws.some((w) => w in SWAPS)) out.push(ws.map((w) => SWAPS[w] ?? w));
  if (ws.length >= 3 && ws.slice(1, -1).includes("and")) out.push(ws.filter((w, i) => w !== "and" || i === 0 || i === ws.length - 1));
  return out;
}

/** Build the lookup structures for one prompt. Do this once per prompt and cache it. */
export function preparePrompt(promptText: string, answers: readonly Answer[], opts: PrepareOptions = {}): PreparedPrompt {
  const spellingRule = hasSpellingRule(promptText);
  const exactOnly = opts.exactOnly ?? isWordPrompt(promptText);
  const exact = new Map<string, number>();
  const candidates = new Map<string, { words: string[]; entries: Entry[] }>();

  const add = (ws: string[], answerIndex: number, kind: KeyKind, curated = false) => {
    if (!ws.length) return;
    const text = ws.join(" ");
    let c = candidates.get(text);
    if (!c) candidates.set(text, (c = { words: ws, entries: [] }));
    c.entries.push({ answerIndex, kind, curated });
  };

  answers.forEach((answer, i) => {
    const canonical = normalize(answer.name);
    if (!exact.has(canonical)) exact.set(canonical, i);
    const bases = [words(canonical)];
    const bracketless = normalize(answer.name.replace(/\([^)]*\)/g, " "));
    if (bracketless && bracketless !== canonical) bases.push(words(bracketless));
    const aliases = (spellingRule ? [] : [...commonAliases(answer.name), ...(answer.aliases ?? [])])
      .map((a) => words(normalize(a)))
      .filter((a) => a.length);

    add(bases[0]!, i, "canonical");
    bases.slice(1).forEach((b) => add(b, i, "derived"));
    for (const alias of aliases) {
      for (const f of [alias, ...singularForms(alias)]) add(f, i, "derived", true);
    }
    for (const b of bases) {
      for (const f of [...singularForms(b), ...(exactOnly ? [] : derivedForms(b))]) add(f, i, "derived");
    }
  });

  // A person's first or last name alone, when no other answer has that word ("federer", not "williams").
  if (isPeoplePrompt(promptText)) {
    const owners = new Map<string, Set<number>>();
    answers.forEach((answer, i) => {
      const ws = words(normalize(answer.name.replace(/\([^)]*\)/g, " ")));
      if (ws.length < 2) return;
      for (const w of ws) {
        if (w.length < 3 || /\d/.test(w) || NAME_PART_SKIP.has(w)) continue;
        const set = owners.get(w) ?? new Set<number>();
        owners.set(w, set.add(i));
      }
    });
    for (const [w, set] of owners) if (set.size === 1) add([w], [...set][0]!, "partial");
  }

  const keys: Key[] = [];
  for (const { words: ws, entries } of candidates.values()) {
    const owner = resolveOwner(entries);
    if (owner) keys.push({ words: ws, joined: ws.join(""), ...owner });
  }
  keys.sort((a, b) => a.joined.length - b.joined.length);
  return { answers, exact, keys, exactOnly };
}

/**
 * Decide which answer a key belongs to. The best kind present wins; if several answers share it,
 * an alias someone wrote down beats a rule-made clash, and otherwise nobody gets it.
 */
function resolveOwner(entries: Entry[]): Entry | undefined {
  const bestRank = Math.min(...entries.map((e) => KIND_RANK[e.kind]));
  const best = entries.filter((e) => KIND_RANK[e.kind] === bestRank);
  const kind = best[0]!.kind;
  if (kind === "canonical") return best[0];
  let owners = [...new Set(best.map((e) => e.answerIndex))];
  const curated = [...new Set(best.filter((e) => e.curated).map((e) => e.answerIndex))];
  if (owners.length > 1 && curated.length === 1) owners = curated;
  return owners.length === 1 ? { answerIndex: owners[0]!, kind } : undefined;
}

function allowedEdits(len: number, o: MatchOptions): number {
  return len <= o.shortWordMax ? 0 : Math.floor(len / o.typoDivisor);
}

const digitsOf = (s: string) => s.replace(/[^0-9]/g, "");

function distanceTo(input: string[], joined: string, key: Key, o: MatchOptions, exactOnly: boolean): number {
  // on spelling prompts the words must be the words: "cake walk" is not Cakewalk
  if (exactOnly && input.length !== key.words.length) return Infinity;
  // a typo never changes a number ("cars 4" is not Cars 3, "qu1to" is not Quito)
  if (digitsOf(joined) !== digitsOf(key.joined)) return Infinity;
  if (input.length === key.words.length) {
    let total = 0;
    for (let i = 0; i < input.length; i++) {
      // A lone word's budget comes from what was typed ("qaar" is not Qatar); inside a phrase, from the
      // longer of the typed and answer word ("sri lnka" is Sri Lanka).
      const len = input.length > 1 ? Math.max(input[i]!.length, key.words[i]!.length) : input[i]!.length;
      const budget = Math.min(allowedEdits(len, o), o.editCap - total);
      const d = editDistance(input[i]!, key.words[i]!, budget, o.swapsAsOne);
      if (d === Infinity) return Infinity;
      total += d;
    }
    return total;
  }
  // Without spaces, the answer's own words set the budget: "newzeland" is New Zealand, "leehi" is not Lee-ho.
  const wordBudget = key.words.reduce((s, w) => s + allowedEdits(w.length, o), 0);
  return editDistance(joined, key.joined, Math.min(o.joinedEdits, wordBudget, o.editCap), o.swapsAsOne);
}

/**
 * Grade a guess. "accept" only for an exact canonical match; anything else that matches is a
 * "correction" ("did you mean X?"), which the caller may confirm or auto-accept.
 */
export function grade(prepared: PreparedPrompt, input: string, options: MatchOptions = PRESETS.faithful): MatchResult {
  const n = normalize(input);
  if (!n) return { status: "reject" };

  const exactIndex = prepared.exact.get(n);
  if (exactIndex !== undefined) {
    return { status: "accept", answerIndex: exactIndex, answer: prepared.answers[exactIndex]!, how: "exact" };
  }

  const o = prepared.exactOnly ? PRESETS.strict : options;
  const typed = words(n);
  const forms = [typed];
  const short = withoutShortMiddle(typed);
  if (short.length !== typed.length) forms.push(short);
  // A plural guess also tries its singular ("toes" -> Toe); that counts as a derived spelling.
  if (o.derived) forms.push(...singularForms(typed));
  let best: Candidate | undefined;
  forms.forEach((form, f) => {
    const joined = form.join("");
    const { keys } = prepared;
    const maxLen = joined.length + o.editCap;
    for (let i = firstWithLength(keys, joined.length - o.editCap); i < keys.length; i++) {
      const key = keys[i]!;
      if (key.joined.length > maxLen) break;
      if (key.kind === "derived" && !o.derived) continue;
      if (key.kind === "partial" && !o.partial) continue;
      const distance = distanceTo(form, joined, key, o, prepared.exactOnly);
      if (distance === Infinity) continue;
      const kind = f > 0 && key.kind === "canonical" ? "derived" : key.kind;
      const c = { answerIndex: key.answerIndex, kind, distance };
      if (!best || isBetter(prepared, c, best)) best = c;
    }
  });
  if (!best) return { status: "reject" };
  const { answerIndex, kind, distance } = best;
  return { status: "correction", answerIndex, answer: prepared.answers[answerIndex]!, how: kind, distance };
}

interface Candidate {
  answerIndex: number;
  kind: KeyKind;
  distance: number;
}

function firstWithLength(keys: Key[], len: number): number {
  let lo = 0, hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid]!.joined.length < len) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Fewer edits, then better key kind, then alphabetical ("iranq" is Iran, "gairbrush" is Airbrush). */
function isBetter(p: PreparedPrompt, a: Candidate, b: Candidate): boolean {
  if (a.distance !== b.distance) return a.distance < b.distance;
  if (KIND_RANK[a.kind] !== KIND_RANK[b.kind]) return KIND_RANK[a.kind] < KIND_RANK[b.kind];
  const na = normalize(p.answers[a.answerIndex]!.name), nb = normalize(p.answers[b.answerIndex]!.name);
  return na !== nb ? na < nb : a.answerIndex < b.answerIndex;
}
