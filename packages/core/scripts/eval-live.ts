// Replays live krillion probes (research/data/probes/*.jsonl, not in the repo) through our matcher.
// Each probe was graded by krillion.io itself; this reports where we disagree.
// Usage: npm run eval:matcher [-- --verbose] [--curated] [--tag typo] [--file fixtures-typos.jsonl]
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PRESETS, grade, preparePrompt, type Answer, type PreparedPrompt, type Tier } from "../src/index.ts";

export const DATA = fileURLToPath(new URL("../../../research/data/", import.meta.url));

type Kind = "accept" | "correction" | "spelling" | "reject";
interface RawAnswer { answer: string; tier: string; aliases?: string[] | null; quip?: string | null }
export interface LiveProbe {
  target: string; version: string; round: string; guess: string; preview: boolean;
  kind?: string; resp?: { answer?: string; correction?: string };
  expect?: { kind: Kind; answer?: string };
  tag?: string;
}
export interface LiveOutcome { probe: LiveProbe; expected: string; got: string; ok: boolean }

const tierOf = (t: string) => (t === "krillion" ? "shrimpillion" : t) as Tier;
const toAnswers = (raw: RawAnswer[], extra: Record<string, string[]> = {}): Answer[] =>
  raw.map((a) => {
    const aliases = [...(a.aliases ?? []), ...(extra[a.answer] ?? [])];
    return { name: a.answer, tier: tierOf(a.tier), ...(aliases.length && { aliases }) };
  });

/** Our hand-written aliases (research/data/aliases.json), keyed by bank prompt id: movies:1 r2 is "movies01-2". */
let curated: Record<string, Record<string, string[]>> | undefined;
let curatedPath = `${DATA}aliases.json`;
/** Read curated aliases from another file (a trial merge) instead of research/data/aliases.json. */
export function useAliasesFile(path: string) { curatedPath = path; curated = undefined; }
function curatedFor(target: string, round: string): Record<string, string[]> {
  curated ??= existsSync(curatedPath) ? JSON.parse(readFileSync(curatedPath, "utf8")) : {};
  if (target === "daily") return {};
  const [kind, n] = target.split(":");
  const set = kind === "unlimited" ? `u${n!.padStart(3, "0")}` : `${kind}${n!.padStart(2, "0")}`;
  return curated![`${set}-${round.slice(1)}`] ?? {};
}

function loadSheet(target: string, version: string, round: string): { text: string; answers: RawAnswer[] } | undefined {
  if (target === "daily") {
    const f = `${DATA}official/daily-capture/${version}/answers.json`;
    if (!existsSync(f)) return undefined;
    const p = (JSON.parse(readFileSync(f, "utf8")) as { prompts: Record<string, { prompt: string; answers: RawAnswer[] }> }).prompts[round];
    return p && { text: p.prompt, answers: p.answers };
  }
  const [kind, n] = target.split(":");
  const f = `${DATA}probes/sheets/${kind}_${n}.json`;
  if (!existsSync(f)) return undefined;
  const r = (JSON.parse(readFileSync(f, "utf8")) as { rounds: { round: string; text: string; answers: RawAnswer[] }[] }).rounds
    .find((x) => x.round === round);
  return r && { text: r.text, answers: r.answers };
}

/** What krillion answered, as "kind:answer". */
function expectedOf(p: LiveProbe): string {
  if (p.expect) return p.expect.answer ? `${p.expect.kind}:${p.expect.answer}` : p.expect.kind;
  const answer = p.resp?.answer ?? p.resp?.correction;
  return answer ? `${p.kind}:${answer}` : p.kind!;
}

export function runLive(files: string[], filter?: (p: LiveProbe) => boolean, useCurated = false): LiveOutcome[] {
  const prepared = new Map<string, PreparedPrompt | null>();
  const out: LiveOutcome[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const probe = JSON.parse(line) as LiveProbe;
      if (probe.kind === "error" || (filter && !filter(probe))) continue;
      const id = `${probe.target}|${probe.version}|${probe.round}|${probe.guess}|${probe.preview}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const key = `${probe.target}|${probe.version}|${probe.round}`;
      if (!prepared.has(key)) {
        const s = loadSheet(probe.target, probe.version, probe.round);
        prepared.set(key, s ? preparePrompt(s.text, toAnswers(s.answers, useCurated ? curatedFor(probe.target, probe.round) : {}), {
          exactOnly: probe.target.startsWith("lexicon"), daily: probe.target === "daily",
        }) : null);
      }
      const p = prepared.get(key);
      if (!p) continue;
      const r = grade(p, probe.guess, PRESETS.faithful);
      const got =
        r.status === "reject" || r.status === "spelling" ? r.status
        : r.status === "accept" || !probe.preview ? `accept:${r.answer.name}`
        : `correction:${r.answer.name}`;
      const expected = expectedOf(probe);
      out.push({ probe, expected, got, ok: got === expected });
    }
  }
  return out;
}

export function liveFiles(): string[] {
  const dir = `${DATA}probes/`;
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort().map((f) => dir + f) : [];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const file = opt("--file");
  const tag = opt("--tag");
  const files = file ? [`${DATA}probes/${file}`] : [`${DATA}probes/krillion-probes.jsonl`];
  // --curated: add our hand-written aliases, as the game does (pack sheets hide krillion's own)
  // --aliases <path>: read them from another file instead (implies --curated)
  const aliasesPath = opt("--aliases");
  if (aliasesPath) {
    if (!existsSync(aliasesPath)) throw new Error(`no aliases file at ${aliasesPath}`);
    useAliasesFile(aliasesPath);
  }
  const results = runLive(files, tag ? (p) => (p.tag ?? "").startsWith(tag) : undefined, args.includes("--curated") || !!aliasesPath);
  const byKind = new Map<string, { n: number; ok: number }>();
  for (const r of results) {
    const k = r.expected.split(":")[0]!;
    const s = byKind.get(k) ?? { n: 0, ok: 0 };
    s.n++; if (r.ok) s.ok++;
    byKind.set(k, s);
  }
  const ok = results.filter((r) => r.ok).length;
  console.log(`live probes: ${ok}/${results.length} agree (${((100 * ok) / Math.max(1, results.length)).toFixed(1)}%)`);
  for (const [k, s] of byKind) console.log(`  krillion ${k.padEnd(10)} ${s.ok}/${s.n}`);
  const bad = results.filter((r) => !r.ok);
  for (const r of args.includes("--verbose") ? bad : bad.slice(0, 40)) {
    console.log(`  ${r.probe.target} ${r.probe.round} ${JSON.stringify(r.probe.guess).padEnd(30)} krillion ${r.expected.padEnd(36)} ours ${r.got}`);
  }
  if (!args.includes("--verbose") && bad.length > 40) console.log(`  … ${bad.length - 40} more (--verbose)`);
}
