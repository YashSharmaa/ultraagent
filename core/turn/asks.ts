/**
 * Whether a message asks for an answer, read from its words alone, in code, with no model. A job
 * follows our replies back to the request they were about for as long as each one asked them
 * something (`bodiesBeforeTask` in `db/services/messaging.ts`), so a miss here loses the host the
 * person typed, and a false yes only carries their own earlier words a little further. It leans
 * towards yes.
 *
 * Read as a question: any question mark a launch language writes, including Greek's, which is a
 * semicolon once normalised, and a sentence that opens on asking for something ("Tell me which
 * country", "Let me know your dates", "batao kaun sa"), in the languages replies go out in most.
 * "Let me know if you need anything" is a pleasantry, and asks nothing.
 */

/** Question marks: Latin, full width, Spanish, Arabic, Armenian, Ethiopic. */
const questionMark = /[?？¿؟⸮՞፧]/u;

/** A Greek question ends in ";" (U+037E, a semicolon once normalised), elsewhere a semicolon. */
const greekQuestion = /\p{Script=Greek}[^;]*;(?:\s|$)/u;

/** The end of a word in any script, where `\b` reads only ASCII. */
const end = String.raw`(?=$|[\s,.:;!'"”’)])`;

/** Openers that ask for an answer, each read at the start of a sentence. */
const openers = [
  // English.
  String.raw`(?:please\s+|so\s+|and\s+|also\s+|just\s+)?(?:tell me|let me know(?!\s+(?:if|whenever|anytime|any time)\b)|send (?:me )?(?:the|your)|share (?:the|your)|confirm (?:the|your|which|whether|if)|choose|pick (?:one|a|an|the|which)|reply with|which|what|where|when|who|whom|whose|how (?:many|much|long|far|soon|old|often|about)|do you|did you|are you|is it|would you|could you|can you|shall i|should i|want me to)`,
  // Hinglish and Hindi.
  String.raw`(?:batao|bataiye|bataye|bataen|bata do|bata dijiye|kaun sa|kaunsa|kaun si|kaunsi|kitna|kitne|kitni|kab|kahan|kya aap|kya tum|बताइए|बताइये|बताओ|बताएं|बताएँ|कौन|कितन[ाीे]|कब|कहाँ|कहां|क्या आप|क्या तुम)`,
  // Spanish, French, German, Italian, Portuguese.
  String.raw`(?:dime|d[ií]game|ind[ií]came|conf[ií]rmame|cu[aá]l(?:es)?|qu[eé]|cu[aá]ndo|d[oó]nde|cu[aá]nto|c[oó]mo|dites-moi|dis-moi|indiquez|pr[eé]cisez|confirmez|quel(?:le)?s?|quand|o[uù]|combien|comment|sag mir|sagen sie mir|nenne|nennen sie|welche[rs]?|wann|wo|wie viel|wieviel|wie|dimmi|mi dica|indicami|qual[ei]?|quando|dove|quanto|come|diga|me diga|quais|onde)`,
] as const;

const asksFirst = new RegExp(
  String.raw`^[^\p{L}\p{N}]*(?:${openers.join("|")})${end}`,
  "iu"
);

/** Hindi puts the verb last: "country batao", "अपना शहर बताइए". Read anywhere in the sentence. */
const asksInHindi =
  /(?:^|[\s,])(?:batao|bataiye|bataye|bataen|bata do|bata dijiye|बताइए|बताइये|बताओ|बताएं|बताएँ|बता दो|बता दीजिए)(?=$|[\s,.!।])/iu;

/** Sentences, split where one ends, so an opener after "Got it." is read where it starts. */
function sentencesOf(text: string) {
  return text.split(/(?<=[.!。！।\n])\s*|\s+[—–-]\s+/u);
}

/** Whether this message asks the one it is sent to for an answer. */
export function asksSomething(body: string): boolean {
  const text = body.normalize("NFC");
  if (questionMark.test(text) || greekQuestion.test(text)) return true;
  if (asksInHindi.test(text)) return true;
  return sentencesOf(text).some((sentence) => asksFirst.test(sentence));
}
