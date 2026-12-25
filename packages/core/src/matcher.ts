import { commonAliases, hasSpellingRule } from "./aliases.ts";
import { editDistance } from "./distance.ts";
import { normalize, numberForms, singulars, words } from "./normalize.ts";
import type { Answer, Tier } from "./types.ts";

/*
 * A clone of krillion.io's answer matcher, pinned down by live probes (research/notes/matcher-*.md).
 *
 *   exact canonical name (after normalize)            -> accept
 *   exact alias or last-word plural/singular          -> correction ("did you mean X?")
 *   within the typo budget of any of those            -> correction (spaces count as characters,
 *     so "toystory" is one edit from Toy Story)
 *     …but on daily prompts, a one-word guess of ≤10 characters that only reaches deep cuts
 *     -> "check your spelling", and a non-deep-cut in reach wins over a nearer deep cut
 *   otherwise                                         -> reject
 *
 * There are no rule-made partial names, St/Saint swaps, number words or dropped "and"s: krillion
 * gets all of those from aliases written per answer.
 */

/**
 * How a key was derived from an answer.
 * - canonical: the answer's own name
 * - alias:     a written alias (curated, krillion's, or from the shared table)
 * - variant:   the last word made plural or singular
 * - partial:   a person's unique first or last name (only with `partial`, not krillion behaviour)
 */
export type KeyKind = "canonical" | "alias" | "variant" | "partial";

export interface MatchOptions {
  /** Allow typos at all. */
  typos: boolean;
  /** Extra edits on top of krillion's budgets. */
  typoBonus: number;
  /** Count an adjacent letter swap as 1 edit instead of 2. */
  swapsAsOne: boolean;
  /** On daily prompts, answer near misses of deep cuts with "check your spelling" (krillion's daily). */
  spellingCheck: boolean;
  /** Match a person's unique first or last name on its own. */
  partial: boolean;
}

export type MatchPreset = "faithful" | "forgiving" | "strict";

export const PRESETS: Record<MatchPreset, MatchOptions> = {
  /** krillion's rules. */
  faithful: { typos: true, typoBonus: 0, swapsAsOne: false, spellingCheck: true, partial: false },
  /** One more typo everywhere, swaps cost 1, partial names, no spelling check. */
  forgiving: { typos: true, typoBonus: 1, swapsAsOne: true, spellingCheck: false, partial: true },
  /** No typos; exact names, aliases and plurals only. */
  strict: { typos: false, typoBonus: 0, swapsAsOne: false, spellingCheck: false, partial: false },
};

export type MatchResult =
  | { status: "accept"; answerIndex: number; answer: Answer; how: "exact" }
  | { status: "correction"; answerIndex: number; answer: Answer; how: KeyKind; distance: number }
  | { status: "spelling" }
  | { status: "reject" };

interface Key {
  text: string;
  /** Number of words in the text. */
  wordCount: number;
  /** The digits in the key, which a typo may never change. */
  digits: string;
  /** Which characters occur (hashed to 32 bits): an edit changes at most two, so it bounds the distance. */
  mask: number;
  answerIndex: number;
  kind: KeyKind;
}

export interface PreparedPrompt {
  answers: readonly Answer[];
  /** Normalized canonical name -> answer index. */
  exact: Map<string, number>;
  /** Exact hits that give a correction: alias and plural/singular texts. */
  near: Map<string, Key | Key[]>;
  /** Typo candidates, sorted by text length so a guess only scans keys of similar length. */
  keys: Key[];
  /** No typos (krillion's lexicon pack). */
  exactOnly: boolean;
  /** Daily prompts get krillion's deep-cut "check your spelling". */
  daily: boolean;
}

export interface PrepareOptions {
  /** krillion's lexicon pack: no typos, plurals only where they are real words. */
  exactOnly?: boolean;
  /** The prompt is (or was) a krillion daily. */
  daily?: boolean;
}

/** Prompts whose answers are people or characters, where a first or last name alone is a fair guess. */
const PEOPLE =
  /\b(characters?|actors?|actress(es)?|singers?|rappers?|presidents?|athletes?|musicians?|authors?|artists?|celebrit(y|ies)|politicians?|scientists?|footballers?|golfers?|boxers?|wrestlers?|comedians?|villains?|philosophers?|composers?|painters?|poets?|writers?|directors?|chefs?|someone|players?|person|people)\b/i;
const NOT_PEOPLE = /\b(games?|sports?|cities|city|countr(y|ies)|platforms?|pitch(es)?|filler)\b/i;
const NAME_PART_SKIP = new Set(["jr", "sr", "ii", "iii", "iv", "the", "and", "of", "von", "van", "der", "de", "da", "la", "le", "dr", "mr", "mrs", "ms", "sir", "st"]);
/** Words whose plural is not a word (lexicon only): adverbs, participles, adjectives. */
const NO_PLURAL = /(ly|ed|en|ght|ic|ish|ous|ful|less|ive|ick|ey|wise|ness|[^aeiou]y)$/;

export const isPeoplePrompt = (promptText: string) => PEOPLE.test(promptText) && !NOT_PEOPLE.test(promptText);

/** Typo budget for a typed string of n characters, spaces included. */
export function typoBudget(n: number): number {
  return n <= 4 ? 0 : n <= 7 ? 1 : n <= 11 ? 2 : 3;
}

/** Typo budget for one word of a phrase: by the longer word, with a bonus edit when a 6–7 letter word starts right. */
function wordBudget(typed: string, key: string): number {
  const n = Math.max(typed.length, key.length);
  if (n <= 4) return 0;
  if (n === 5) return 1;
  if (n <= 7) return typed.slice(0, 2) === key.slice(0, 2) ? 2 : 1;
  return n <= 11 ? 2 : 3;
}

const TIER_ORDER: Record<Tier, number> = { plankton: 0, tooclever: 1, schooler: 1, rare: 2, shrimpillion: 3, deepcut: 4 };
const digitsOf = (s: string) => (/[0-9]/.test(s) ? s.replace(/[^0-9]/g, "") : "");
function charMask(s: string): number {
  let m = 0;
  for (let i = 0; i < s.length; i++) m |= 1 << (s.charCodeAt(i) % 32);
  return m;
}
function popcount(x: number): number {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}
const replaceLast = (ws: string[], w: string) => [...ws.slice(0, -1), w];
function countWords(s: string): number {
  let n = 1;
  for (let i = s.indexOf(" "); i !== -1; i = s.indexOf(" ", i + 1)) n++;
  return n;
}
/** Most texts belong to one key, so the list is only made when a second one turns up. */
function addNear(near: Map<string, Key | Key[]>, key: Key): void {
  const cur = near.get(key.text);
  if (cur === undefined) near.set(key.text, key);
  else if (Array.isArray(cur)) cur.push(key);
  else near.set(key.text, [cur, key]);
}
function nearKeys(near: Map<string, Key | Key[]>, text: string): Key[] {
  const cur = near.get(text);
  return cur === undefined ? [] : Array.isArray(cur) ? cur : [cur];
}
/** Stable sort by text length; a counting sort, since a prompt can have a million keys. */
function sortByLength(keys: Key[]): Key[] {
  const byLength: Key[][] = [];
  for (const k of keys) (byLength[k.text.length] ??= []).push(k);
  const out: Key[] = [];
  for (const group of byLength) if (group) for (const k of group) out.push(k);
  return out;
}

/**
 * Build the lookup structures for one prompt. Do this once per prompt and cache it. It blocks the
 * server and some prompts have 100k answers and 260k aliases, so the inner loop avoids garbage.
 */
export function preparePrompt(promptText: string, answers: readonly Answer[], opts: PrepareOptions = {}): PreparedPrompt {
  const exactOnly = opts.exactOnly ?? false;
  const spellingRule = hasSpellingRule(promptText);
  const exact = new Map<string, number>();
  const near = new Map<string, Key | Key[]>();
  const keys: Key[] = [];
  /** Texts the current answer already has. */
  const seen = new Set<string>();

  const add = (text: string, wordCount: number, answerIndex: number, kind: KeyKind) => {
    if (seen.has(text)) return;
    seen.add(text);
    const key: Key = { text, wordCount, digits: digitsOf(text), mask: charMask(text), answerIndex, kind };
    if (kind !== "canonical") addNear(near, key);
    if (!exactOnly) keys.push(key);
  };
  const withForms = (text: string, answerIndex: number, kind: KeyKind) => {
    const wordCount = countWords(text);
    add(text, wordCount, answerIndex, kind);
    const at = text.lastIndexOf(" ") + 1;
    const head = text.slice(0, at), last = text.slice(at);
    if (exactOnly && NO_PLURAL.test(last)) return;
    for (const f of numberForms(last)) add(head + f, wordCount, answerIndex, kind === "canonical" ? "variant" : kind);
  };

  answers.forEach((answer, i) => {
    const canonical = normalize(answer.name);
    if (!canonical) return;
    if (!exact.has(canonical)) exact.set(canonical, i);
    seen.clear();
    withForms(canonical, i, "canonical");
    // Answers' own aliases always count; the shared table would dodge a spelling rule ("DPRK" is not 8 letters).
    const aliases = [...(answer.aliases ?? []), ...(spellingRule ? [] : commonAliases(answer.name))];
    for (const a of aliases) {
      const text = normalize(a);
      if (text) withForms(text, i, "alias");
    }
  });

  // Not krillion: a person's first or last name alone, when no other answer has that word.
  if (!exactOnly && isPeoplePrompt(promptText)) {
    const owners = new Map<string, Set<number>>();
    answers.forEach((answer, i) => {
      const ws = words(normalize(answer.name.replace(/\([^)]*\)/g, " ")));
      if (ws.length < 2) return;
      for (const w of ws) {
        if (w.length < 3 || /\d/.test(w) || NAME_PART_SKIP.has(w)) continue;
        owners.set(w, (owners.get(w) ?? new Set<number>()).add(i));
      }
    });
    for (const [w, set] of owners) {
      if (set.size === 1 && !exact.has(w)) {
        const i = [...set][0]!;
        addNear(near, { text: w, wordCount: 1, digits: "", mask: charMask(w), answerIndex: i, kind: "partial" });
      }
    }
  }

  return { answers, exact, near, keys: sortByLength(keys), exactOnly, daily: opts.daily ?? false };
}

interface Candidate {
  answerIndex: number;
  kind: KeyKind;
  distance: number;
}

/** Edits from a typed guess to a key, or Infinity when over krillion's budget. */
function distanceTo(g: string, gDigits: string, gw: string[], key: Key, o: MatchOptions): number {
  if (gDigits !== key.digits) return Infinity;
  const total = typoBudget(g.length) + o.typoBonus;
  if (gw.length === key.wordCount && gw.length >= 2) {
    // a phrase: every word within its own budget, and the sum within the whole guess's budget
    const kw = words(key.text);
    let sum = 0;
    for (let i = 0; i < gw.length; i++) {
      const t = gw[i]!, k = kw[i]!;
      const d = editDistance(t, k, Math.min(wordBudget(t, k) + o.typoBonus, total - sum), o.swapsAsOne);
      if (d === Infinity) return Infinity;
      sum += d;
    }
    return sum;
  }
  // one word, or different word counts: the whole string, spaces included
  return editDistance(g, key.text, total, o.swapsAsOne);
}

/**
 * Grade a guess. "accept" only for an exact canonical name; anything else that matches is a
 * "correction" ("did you mean X?"), which the caller may confirm or auto-accept. "spelling" means
 * the guess is a near miss of only deep cuts on a daily prompt: the player should check their spelling.
 */
export function grade(prepared: PreparedPrompt, input: string, options: MatchOptions = PRESETS.faithful): MatchResult {
  const g = normalize(input);
  if (!g) return { status: "reject" };
  const { answers } = prepared;

  const exactIndex = prepared.exact.get(g);
  if (exactIndex !== undefined) return { status: "accept", answerIndex: exactIndex, answer: answers[exactIndex]!, how: "exact" };

  const pick = (cands: Candidate[]): MatchResult => {
    const best = cands.reduce((a, b) => (isBetter(prepared, b, a) ? b : a));
    return { status: "correction", answerIndex: best.answerIndex, answer: answers[best.answerIndex]!, how: best.kind, distance: best.distance };
  };
  const fromKeys = (ks: Key[], distance = 0): Candidate[] =>
    ks.filter((k) => k.kind !== "partial" || options.partial).map((k) => ({ answerIndex: k.answerIndex, kind: k.kind, distance }));

  // Exact hits on other forms: aliases and plurals, or a typed plural of a name.
  const gw = words(g);
  const hits = fromKeys(nearKeys(prepared.near, g));
  if (!prepared.exactOnly) {
    for (const s of singulars(gw[gw.length - 1]!)) {
      const form = replaceLast(gw, s).join(" ");
      const i = prepared.exact.get(form);
      if (i !== undefined) hits.push({ answerIndex: i, kind: "variant", distance: 0 });
      hits.push(...fromKeys(nearKeys(prepared.near, form)));
    }
  }
  if (hits.length) return pick(hits);
  if (prepared.exactOnly || !options.typos) return { status: "reject" };

  // Typos.
  const maxEdits = typoBudget(g.length) + options.typoBonus;
  if (maxEdits <= 0) return { status: "reject" };
  const cands: Candidate[] = [];
  const { keys } = prepared;
  const gDigits = digitsOf(g), gMask = charMask(g);
  for (let i = firstWithLength(keys, g.length - maxEdits); i < keys.length; i++) {
    const key = keys[i]!;
    if (key.text.length > g.length + maxEdits) break;
    if (popcount(gMask ^ key.mask) > 2 * maxEdits) continue;
    const distance = distanceTo(g, gDigits, gw, key, options);
    if (distance !== Infinity) cands.push({ answerIndex: key.answerIndex, kind: key.kind, distance });
  }
  if (!cands.length) return { status: "reject" };

  // krillion's daily: a one-word near miss that only reaches deep cuts is a "check your spelling";
  // any other answer in reach wins, even from farther away.
  if (prepared.daily && options.spellingCheck && gw.length === 1 && g.length <= 10) {
    const common = cands.filter((c) => answers[c.answerIndex]!.tier !== "deepcut");
    if (!common.length) return { status: "spelling" };
    return pick(common);
  }
  return pick(cands);
}

function firstWithLength(keys: Key[], len: number): number {
  let lo = 0, hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid]!.text.length < len) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Fewer edits, then the more common tier, then alphabetical ("rganda" is Rwanda, not Uganda). */
function isBetter(p: PreparedPrompt, a: Candidate, b: Candidate): boolean {
  if (a.distance !== b.distance) return a.distance < b.distance;
  const ta = TIER_ORDER[p.answers[a.answerIndex]!.tier], tb = TIER_ORDER[p.answers[b.answerIndex]!.tier];
  if (ta !== tb) return ta < tb;
  const na = normalize(p.answers[a.answerIndex]!.name), nb = normalize(p.answers[b.answerIndex]!.name);
  return na !== nb ? na < nb : a.answerIndex < b.answerIndex;
}
