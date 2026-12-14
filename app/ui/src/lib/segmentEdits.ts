// A sentence corrected by hand (issue #1025): the word worth adding to the vocabulary
// (Settings → Audio), so that the speech model gets it right next time.

/** Words of a sentence: letters and digits, with inner apostrophes and hyphens (« Brindille », « ms-booking »). */
function words(text: string): string[] {
  return text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? [];
}

const fold = (w: string) => w.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * The word the correction brought, to offer for the vocabulary: one of `corrected` that `original`
 * does not have and the vocabulary does not hold yet (case and accents ignored), at least 2
 * characters. A name, an acronym or a word with a digit comes first, else the longest; `null` when
 * there is none (a word removed, punctuation changed…).
 */
export function vocabularyCandidate(original: string, corrected: string, vocabulary: string[]): string | null {
  const known = new Set([...words(original), ...vocabulary.map((v) => v.trim())].map(fold));
  const seen = new Set<string>();
  const added = words(corrected).filter((w) => {
    const k = fold(w);
    if (w.length < 2 || known.has(k) || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const special = added.find((w) => /[\p{Lu}\p{N}]/u.test(w));
  if (special) return special;
  return added.reduce<string | null>((best, w) => (best === null || w.length > best.length ? w : best), null);
}
