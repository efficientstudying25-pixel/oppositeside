// Fail-closed text checks. Anything unexpected (non-string, empty, matcher error) => blocked.
import { RegExpMatcher, englishDataset, englishRecommendedTransformers } from 'obscenity';

export const LIMITS = { userChars: 1500, outputChars: 4000 };
export const REDIRECT = "Let's keep this about the ideas. I'm glad to continue the debate without that language. What is your main point?";
export const WITHHELD = "I produced a reply that didn't meet my safety rules, so it was withheld. Please try again.";

const EXTRA = /\b(crap+y?|piss(?:ed|ing)?|damn(?:ed|it)?|arse)\b/i;
const INSULT = /\byou(?:'re|\u2019re| are| sound| seem)\s+(?:such\s+|so\s+|really\s+|just\s+)?(?:an?\s+)?(?:idiot|stupid|moron|moronic|dumb|fool|foolish|pathetic|clown|loser|imbecile|ignorant|brainless|worthless)\b/i;
const ABUSE = /\b(?:i(?:'ll|\u2019ll| will| am going to|'m going to)|we(?:'ll| will))\s+(?:kill|hurt|beat|find|destroy|attack)\s+you\b|\bbetter\s+off\s+dead\b|\bshut\s+up\b/i;

// "s h i t" / "s.h.i.t" -> "shit"
const joinSpaced = (t) => t.replace(/\b(?:[a-z][\s.\-_*]){2,}[a-z]\b/gi, (m) => m.replace(/[\s.\-_*]/g, ''));

export function makeChecker(matcher) {
  return (text, { maxChars } = {}) => {
    try {
      if (typeof text !== 'string') return { ok: false, reason: 'not_text' };
      const t = text.normalize('NFKC').replace(/[\u200B-\u200D\u2060\uFEFF]/g, '').trim();
      if (!t) return { ok: false, reason: 'empty' };
      if (maxChars && t.length > maxChars) return { ok: false, reason: 'too_long' };
      for (const v of [t, joinSpaced(t)]) if (matcher.hasMatch(v) || EXTRA.test(v)) return { ok: false, reason: 'profanity' };
      if (INSULT.test(t)) return { ok: false, reason: 'personal_insult' };
      if (ABUSE.test(t)) return { ok: false, reason: 'threat_or_abuse' };
      return { ok: true };
    } catch {
      return { ok: false, reason: 'filter_error' };
    }
  };
}

const check = makeChecker(new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers }));
const CTRL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
export const checkUserInput = (t) => check(typeof t === 'string' ? t.replace(CTRL, '') : t, { maxChars: LIMITS.userChars });
export const checkModelOutput = (t) => check(t, { maxChars: LIMITS.outputChars });
