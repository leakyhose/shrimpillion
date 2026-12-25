/**
 * Normalize text before comparing, the way krillion does: strip accents from letters that decompose
 * (é→e, ñ→n; ł ø æ ß stay as they are), lowercase, delete apostrophes, "&" -> "and", "+" -> "plus",
 * any other symbol -> space, collapse spaces, drop one leading "the/a/an". Digits stay digits.
 */
export function normalize(input: string): string {
  let s = /^[ -~]*$/.test(input) ? input.toLowerCase() : input.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
  s = s.replace(/['’ʻʼ‘]/g, "");
  s = s.replace(/&/g, " and ").replace(/\+/g, " plus ");
  s = s.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  s = s.replace(/^(the|a|an) (?=\S)/, "");
  return s;
}

export function words(normalized: string): string[] {
  return normalized ? normalized.split(" ") : [];
}

/**
 * Other forms of a last word that krillion treats as the same answer: its plural ("pansy" -> pansies,
 * "lotus" -> lotuses) and its singular ("comoros" -> comoro, "garlic chives" -> chive). Regular forms
 * only; irregular plurals (mice, cacti) come from written aliases.
 */
export function numberForms(word: string): string[] {
  if (!/\p{L}$/u.test(word)) return [];
  const out = new Set<string>();
  if (/[^aeiou]y$/.test(word)) out.add(word.slice(0, -1) + "ies");
  else out.add(word + "s");
  if (/(s|x|z|ch|sh)$/.test(word)) out.add(word + "es");
  if (word.length > 3 && word.endsWith("ies")) out.add(word.slice(0, -3) + "y");
  if (word.length > 3 && word.endsWith("es")) out.add(word.slice(0, -2));
  if (word.length > 2 && word.endsWith("s") && !word.endsWith("ss")) out.add(word.slice(0, -1));
  out.delete(word);
  return [...out];
}

/** Singulars a typed plural might stand for ("italys" -> italy, "spaines" -> spain, "pansies" -> pansy). */
export function singulars(word: string): string[] {
  if (word.length <= 2 || !word.endsWith("s") || word.endsWith("ss")) return [];
  const out = [word.slice(0, -1)];
  if (word.length > 3 && word.endsWith("es")) out.push(word.slice(0, -2));
  if (word.length > 4 && word.endsWith("ies")) out.push(word.slice(0, -3) + "y");
  return out;
}
