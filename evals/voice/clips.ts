/**
 * Voice notes nobody said. Each sentence is made up, spoken by a synthetic voice and roughened
 * with ffmpeg, so none of this is anyone's voice, and it overstates how clean real notes are.
 *
 * The recordings are not part of the repository. Whoever runs the measurement makes them locally,
 * for their own use, into `evals/voice/audio/` (which git ignores), with `make-clips.sh`:
 * `pnpm eval:voice --list-all | evals/voice/make-clips.sh`.
 *
 *   noisy: a phone mic in a room, narrow band with steady noise, as Telegram's Opus at 16 kbps
 *   hard:  much more noise, faster, 8 kHz at 8 kbps, about as bad as the phone test's garbled
 *          note read, though nobody can compare them because that recording is gone
 *
 * A clip's `needs` are the words someone would have to get back to act on it, in either script,
 * because a transcriber can fairly write a Hindi speaker's "meeting" in Devanagari or in Latin.
 */
/** Where the clips are made, on the machine that runs the measurement. */
export const clipFolder = new URL("audio/", import.meta.url);

/** What a run that needs the clips says where they have not been made here. */
export const noClipsMessage =
  "No voice clips in evals/voice/audio. They are made on your own machine, for your own use, and are not part of the repository: run `pnpm eval:voice --list-all | evals/voice/make-clips.sh` (on a Mac with ffmpeg), then run this again.";

export interface VoiceClip {
  readonly id: string;
  readonly language: "hi" | "hinglish" | "en";
  readonly said: string;
  readonly needs: readonly (readonly string[])[];
}

export const clips: readonly VoiceClip[] = [
  {
    id: "hi-salary",
    language: "hi",
    said: "मेरी सैलरी दो हज़ार रुपए बढ़ा दो, बॉस से बात करनी है।",
    needs: [
      ["सैलरी", "salary"],
      ["हज़ार", "हजार", "hazaar", "2000", "2,000"],
      ["बढ़ा", "बढा", "badha", "raise"],
      ["बॉस", "boss"],
    ],
  },
  {
    id: "hi-cab",
    language: "hi",
    said: "कल सुबह नौ बजे मुझे एयरपोर्ट जाना है, कैब बुक कर दो।",
    needs: [
      ["एयरपोर्ट", "airport"],
      ["कैब", "cab"],
      ["नौ", "9", "nine"],
      ["सुबह", "subah", "morning"],
    ],
  },
  {
    id: "hi-mom",
    language: "hi",
    said: "मम्मी को फ़ोन करना है, शाम को याद दिला देना।",
    needs: [
      ["मम्मी", "mummy", "mom"],
      ["फ़ोन", "फोन", "phone"],
      ["शाम", "shaam", "evening"],
      ["याद", "yaad"],
    ],
  },
  {
    id: "hi-rent",
    language: "hi",
    said: "इस महीने का किराया कितना बाकी है, ज़रा देखकर बताओ।",
    needs: [
      ["किराया", "kiraya", "rent"],
      ["महीने", "mahine", "month"],
      ["बाकी", "baaki", "बाक़ी"],
      ["बताओ", "batao"],
    ],
  },
  {
    id: "hi-sick",
    language: "hi",
    said: "मेरी तबीयत ठीक नहीं है, आज ऑफिस नहीं जा पाऊँगा।",
    needs: [
      ["तबीयत", "tabiyat"],
      ["ऑफिस", "ऑफ़िस", "office"],
      ["आज", "aaj", "today"],
      ["पाऊँगा", "पाऊंगा", "paunga"],
    ],
  },
  {
    id: "hi-weather",
    language: "hi",
    said: "दिल्ली में कल मौसम कैसा रहेगा, बारिश होगी क्या?",
    needs: [
      ["दिल्ली", "dilli", "delhi"],
      ["मौसम", "mausam", "weather"],
      ["बारिश", "baarish", "rain"],
      ["कल", "kal", "tomorrow"],
    ],
  },
  {
    id: "mix-meeting",
    language: "hinglish",
    said: "यार कल की मीटिंग कैंसल कर दो, मुझे क्लाइंट से बात करनी है।",
    needs: [
      ["मीटिंग", "meeting"],
      ["कैंसल", "cancel"],
      ["क्लाइंट", "client"],
      ["कल", "kal"],
    ],
  },
  {
    id: "mix-salary",
    language: "hinglish",
    said: "भाई सैलरी क्रेडिट हो गई क्या, अकाउंट चेक करके बताना।",
    needs: [
      ["सैलरी", "salary"],
      ["क्रेडिट", "credit"],
      ["अकाउंट", "account"],
      ["चेक", "check"],
    ],
  },
  {
    id: "mix-flight",
    language: "hinglish",
    said: "मुझे मुंबई से दिल्ली का फ्लाइट टिकट बुक करना है, नेक्स्ट फ्राइडे के लिए।",
    needs: [
      ["मुंबई", "बंबई", "mumbai", "bombay"],
      ["दिल्ली", "delhi"],
      ["टिकट", "ticket"],
      ["फ्राइडे", "friday"],
    ],
  },
  {
    id: "mix-gift",
    language: "hinglish",
    said: "मॉम का बर्थडे नेक्स्ट वीक है, कोई अच्छा गिफ्ट सजेस्ट कर।",
    needs: [
      ["मॉम", "mom"],
      ["बर्थडे", "birthday"],
      ["गिफ्ट", "gift"],
      ["सजेस्ट", "suggest"],
    ],
  },
  {
    id: "mix-food",
    language: "hinglish",
    said: "एक अच्छा इटैलियन रेस्टोरेंट बताओ गुड़गांव में, बजट दो हज़ार पर हेड।",
    needs: [
      ["इटैलियन", "इटालियन", "italian"],
      ["रेस्टोरेंट", "restaurant"],
      ["गुड़गांव", "गुडगांव", "गुरुग्राम", "गुरगांव", "gurgaon"],
      ["बजट", "budget"],
    ],
  },
  {
    id: "mix-coffee",
    language: "hinglish",
    said: "लैपटॉप पे कॉफी गिर गई यार, अब क्या करूं।",
    needs: [
      ["लैपटॉप", "laptop"],
      ["कॉफी", "coffee"],
      ["गिर", "gir"],
    ],
  },
  {
    id: "en-world",
    language: "en",
    said: "What do you think about yourself existing in this world and what are your thoughts?",
    needs: [["think"], ["yourself"], ["existing"], ["world"], ["thoughts"]],
  },
  {
    id: "en-dentist",
    language: "en",
    said: "Can you remind me what time my dentist appointment is on Thursday?",
    needs: [["remind"], ["dentist"], ["appointment"], ["thursday"]],
  },
  {
    id: "en-table",
    language: "en",
    said: "Book me a table for two at eight tonight at a good Italian place.",
    needs: [["table"], ["two", "2"], ["eight", "8"], ["italian"]],
  },
  {
    id: "en-flight",
    language: "en",
    said: "I need the cheapest flight from Bangalore to Delhi next Friday morning.",
    needs: [
      ["cheapest"],
      ["flight"],
      ["bangalore", "bengaluru"],
      ["delhi"],
      ["friday"],
    ],
  },
];

/** The share of what someone needs that came back, in whichever script it came back in. */
export function recallOf(clip: VoiceClip, transcript: string) {
  const heard = transcript.toLowerCase();
  const found = clip.needs.filter((forms) =>
    forms.some((form) => heard.includes(form.toLowerCase()))
  );
  return found.length / clip.needs.length;
}
