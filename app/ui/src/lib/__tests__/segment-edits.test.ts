import { describe, expect, it } from 'vitest';
import { vocabularyCandidate } from '../segmentEdits';

// Issue #1025: after a sentence is corrected by hand, the word it brought is offered for the
// vocabulary. Made-up words only.
describe('vocabularyCandidate', () => {
  it('offers the new name of a corrected sentence', () => {
    expect(vocabularyCandidate('Le devis de Brindyl arrive vendredi.', 'Le devis de Brindille arrive vendredi.', [])).toBe('Brindille');
  });

  it('prefers a name, an acronym or a word with a digit, else the longest new word', () => {
    expect(vocabularyCandidate('On livre la version.', 'On livre enfin la version KX9.', [])).toBe('KX9');
    expect(vocabularyCandidate('On livre la version.', 'On livre enfin la nouvelle version.', [])).toBe('nouvelle');
    expect(vocabularyCandidate('On parle de m s booking.', 'On parle de ms-booking.', [])).toBe('ms-booking');
  });

  it('offers nothing for a word already known, a removed word or punctuation', () => {
    expect(vocabularyCandidate('Le devis de Brindyl.', 'Le devis de Brindille.', ['brindille'])).toBeNull();
    expect(vocabularyCandidate('Le devis arrive bien vendredi.', 'Le devis arrive vendredi.', [])).toBeNull();
    expect(vocabularyCandidate('On valide', 'On valide.', [])).toBeNull();
    // Case and accents ignored: « été » is the same word as « ete ».
    expect(vocabularyCandidate('Livré cet ete.', 'Livré cet été.', [])).toBeNull();
  });
});
