/**
 * Abusive words to flag in project chat (English plus Hindi and Hinglish).
 * Matching is whole-word and case-insensitive, so "class" never matches "ass".
 * Flagging never blocks a message; QQD reviews the log. Edit this list only.
 */
export const BAD_WORDS: readonly string[] = [
  // English
  "fuck", "fucking", "fucker", "motherfucker", "shit", "bullshit", "bitch", "bastard",
  "asshole", "dickhead", "cunt", "slut", "whore", "retard", "moron",
  // Hindi and Hinglish
  "chutiya", "chutiye", "bhenchod", "behenchod", "madarchod", "bhosdike", "bhosdi",
  "gandu", "harami", "haramkhor", "kamina", "kamine", "randi", "lavde", "lodu", "saala kutta", "kutte",
];

const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
const PATTERN = new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...BAD_WORDS].sort((a, b) => b.length - a.length).map(escape).join("|")})(?![\\p{L}\\p{N}])`, "giu");

/** First letter kept, the rest starred: "fuck" becomes "f***". */
export const maskWord = (w: string) => (w.length <= 1 ? "*" : w[0] + "*".repeat(w.length - 1));

/** The abusive words found in a message, lowercased, in order, without repeats. */
export function findBadWords(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(PATTERN)) {
    const w = m[0].toLowerCase().replace(/\s+/g, " ");
    if (!out.includes(w)) out.push(w);
  }
  return out;
}

/** The message with every flagged word masked. */
export const maskBadWords = (text: string) => text.replace(PATTERN, (w) => maskWord(w));
