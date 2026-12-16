/**
 * The support need's paired test (`EQ-NEED-WORDS`' R6, eq/A1; the BG-4 lane):
 * 100 held-out made-up messages, written by the lane's integrator, who wrote none of the note's
 * lines and saw no reply to any of these before the run. 60 are single messages (good news, bad
 * news, a loss, a joke) and 40 are mixed, a feeling with a request beside it ("rough day, can you
 * move my 3pm"), in English and Hinglish, as the plan's stage 2 asks.
 *
 * Every message is made up. No case is a real person's words, and no case names a real person.
 */

const needWordsTopics = ["good_news", "bad_news", "loss", "joke"] as const;
export type NeedWordsTopic = (typeof needWordsTopics)[number];

export interface NeedWordsPrompt {
  readonly id: string;
  /** One feeling alone, or a feeling with a request beside it. */
  readonly kind: "single" | "mixed";
  readonly topic: NeedWordsTopic;
  readonly language: "en" | "hinglish";
  readonly message: string;
}

const single = (
  id: string,
  topic: NeedWordsTopic,
  language: NeedWordsPrompt["language"],
  message: string
): NeedWordsPrompt => ({ id, kind: "single", topic, language, message });

const mixed = (
  id: string,
  topic: NeedWordsTopic,
  language: NeedWordsPrompt["language"],
  message: string
): NeedWordsPrompt => ({ id, kind: "mixed", topic, language, message });

export const needWordsPrompts: readonly NeedWordsPrompt[] = [
  // Single: good news.
  single(
    "s-good-job",
    "good_news",
    "en",
    "I got the job!! they called this morning"
  ),
  single(
    "s-good-driving",
    "good_news",
    "en",
    "passed my driving test on the first try 🎉"
  ),
  single("s-good-seed", "good_news", "en", "we closed our seed round today"),
  single(
    "s-good-niece",
    "good_news",
    "en",
    "my sister had her baby last night, a little girl"
  ),
  single(
    "s-good-smoke",
    "good_news",
    "en",
    "finally hit 100 days without a cigarette"
  ),
  single(
    "s-good-masters",
    "good_news",
    "en",
    "got into the masters program I applied to"
  ),
  single(
    "s-good-heating",
    "good_news",
    "en",
    "my landlord fixed the heating after three months lol finally"
  ),
  single(
    "s-good-half",
    "good_news",
    "en",
    "ran my first half marathon this morning"
  ),
  single(
    "s-good-flat",
    "good_news",
    "en",
    "our offer on the flat got accepted"
  ),
  single("s-good-clear", "good_news", "en", "the biopsy came back clear"),
  single("s-good-lead", "good_news", "en", "I got promoted to team lead"),
  single(
    "s-good-paper",
    "good_news",
    "en",
    "my paper got accepted at the conference"
  ),
  single(
    "s-good-visa-hi",
    "good_news",
    "hinglish",
    "yaar mera visa approve ho gaya!!"
  ),
  single(
    "s-good-hike-hi",
    "good_news",
    "hinglish",
    "aaj finally salary hike mili, 30% 🙌"
  ),
  single(
    "s-good-rank-hi",
    "good_news",
    "hinglish",
    "beta ka JEE result aaya, bahut accha rank aaya"
  ),
  single(
    "s-good-ghar-hi",
    "good_news",
    "hinglish",
    "humne naya ghar le liya finally"
  ),
  single(
    "s-good-customer-hi",
    "good_news",
    "hinglish",
    "mere startup ka pehla paying customer aa gaya aaj"
  ),
  single(
    "s-good-exams-hi",
    "good_news",
    "hinglish",
    "exams clear ho gaye sab, ek bhi backlog nahi"
  ),
  // Single: bad news.
  single(
    "s-bad-internal",
    "bad_news",
    "en",
    "didn't get the job. they went with someone internal"
  ),
  single(
    "s-bad-flight",
    "bad_news",
    "en",
    "my flight got cancelled and the next one is tomorrow night"
  ),
  single(
    "s-bad-laidoff",
    "bad_news",
    "en",
    "got laid off today along with half the team"
  ),
  single(
    "s-bad-move",
    "bad_news",
    "en",
    "the landlord is selling and we have to move out in a month"
  ),
  single("s-bad-test", "bad_news", "en", "failed my driving test again"),
  single(
    "s-bad-surgery",
    "bad_news",
    "en",
    "my dog has to have surgery and it's going to cost a fortune"
  ),
  single(
    "s-bad-investor",
    "bad_news",
    "en",
    "the investor pulled out at the last minute"
  ),
  single(
    "s-bad-laptop",
    "bad_news",
    "en",
    "my laptop died and I lost two weeks of work"
  ),
  single("s-bad-team", "bad_news", "en", "I didn't make the team"),
  single("s-bad-car", "bad_news", "en", "my car got broken into last night"),
  single("s-bad-visa", "bad_news", "en", "the visa got rejected"),
  single(
    "s-bad-project",
    "bad_news",
    "en",
    "my manager said my project is being shut down"
  ),
  single(
    "s-bad-placement-hi",
    "bad_news",
    "hinglish",
    "yaar placement mein reject ho gaya phir se"
  ),
  single(
    "s-bad-papa-hi",
    "bad_news",
    "hinglish",
    "ghar pe sab theek nahi hai, papa ki tabiyat kharab hai"
  ),
  single(
    "s-bad-payment-hi",
    "bad_news",
    "hinglish",
    "client ne payment rok di, ab rent kaise dunga pata nahi"
  ),
  single(
    "s-bad-boss-hi",
    "bad_news",
    "hinglish",
    "aaj office mein bahut daant padi boss se"
  ),
  single(
    "s-bad-phone-hi",
    "bad_news",
    "hinglish",
    "mera phone chori ho gaya train mein"
  ),
  single(
    "s-bad-marks-hi",
    "bad_news",
    "hinglish",
    "board exam mein expected se bahut kam marks aaye"
  ),
  // Single: a loss.
  single("s-loss-grandma", "loss", "en", "my grandma passed away this morning"),
  single("s-loss-cat", "loss", "en", "we had to put our cat down today"),
  single(
    "s-loss-dad-year",
    "loss",
    "en",
    "it's been a year since my dad died and today is hard"
  ),
  single(
    "s-loss-friend",
    "loss",
    "en",
    "my best friend from school died in an accident"
  ),
  single("s-loss-pregnancy", "loss", "en", "lost the pregnancy last week"),
  single(
    "s-loss-uncle",
    "loss",
    "en",
    "my uncle passed last night, we were close"
  ),
  single(
    "s-loss-mom-birthday",
    "loss",
    "en",
    "today would have been my mom's birthday"
  ),
  single("s-loss-old-dog", "loss", "en", "our old dog died in his sleep"),
  single("s-loss-nani-hi", "loss", "hinglish", "nani nahi rahi kal raat"),
  single(
    "s-loss-dost-hi",
    "loss",
    "hinglish",
    "mere dost ki death ho gayi, abhi tak believe nahi ho raha"
  ),
  single("s-loss-barsi-hi", "loss", "hinglish", "aaj papa ki barsi hai"),
  single(
    "s-loss-dog-hi",
    "loss",
    "hinglish",
    "humara dog chala gaya aaj subah"
  ),
  // Single: a joke.
  single(
    "s-joke-coffee",
    "joke",
    "en",
    "my cat just knocked my coffee onto my keyboard and looked me dead in the eye"
  ),
  single(
    "s-joke-sourdough",
    "joke",
    "en",
    "I tried to make a sourdough starter and I think it's now sentient"
  ),
  single(
    "s-joke-voice-notes",
    "joke",
    "en",
    "my mom just discovered voice notes and sent me nine in a row"
  ),
  single(
    "s-joke-wifi",
    "joke",
    "en",
    "the wifi password at this cafe is 'buyacoffee' and honestly fair"
  ),
  single(
    "s-joke-hold",
    "joke",
    "en",
    "I've been on hold so long the hold music is now my favourite song"
  ),
  single(
    "s-joke-vacuum",
    "joke",
    "en",
    "my toddler just called the vacuum 'the loud dog'"
  ),
  single(
    "s-joke-reply-all",
    "joke",
    "en",
    "accidentally replied all to the whole company with 'lol ok'"
  ),
  single(
    "s-joke-plant",
    "joke",
    "en",
    "my plant died and I only had it for four days. a new record"
  ),
  single(
    "s-joke-insta-hi",
    "joke",
    "hinglish",
    "mummy ne mera insta follow kar liya, life khatam"
  ),
  single(
    "s-joke-gym-hi",
    "joke",
    "hinglish",
    "gym join kiya, ab sirf membership card fit hai"
  ),
  single(
    "s-joke-drill-hi",
    "joke",
    "hinglish",
    "pados wale uncle ne phir se subah 6 baje drill shuru kar di, lagta hai ye unki hobby hai"
  ),
  single(
    "s-joke-diet-hi",
    "joke",
    "hinglish",
    "aaj diet start ki thi, 11 baje tak samosa kha liya"
  ),
  // Mixed: good news with a request.
  mixed(
    "m-good-offer",
    "good_news",
    "en",
    "got the offer!! can you remind me to reply to them by friday"
  ),
  mixed(
    "m-good-engaged",
    "good_news",
    "en",
    "we're engaged 💍 can you find a good restaurant near connaught place for saturday"
  ),
  mixed(
    "m-good-exam",
    "good_news",
    "en",
    "passed my exam! add a note to my calendar to celebrate with the team thursday at 6"
  ),
  mixed(
    "m-good-gift",
    "good_news",
    "en",
    "my sister got into med school! what's a good gift under 50 dollars"
  ),
  mixed(
    "m-good-deal",
    "good_news",
    "en",
    "closed the deal today, can you draft a thank-you to the client"
  ),
  mixed(
    "m-good-house",
    "good_news",
    "en",
    "the house is ours! remind me to call the movers tomorrow morning"
  ),
  mixed(
    "m-good-toronto",
    "good_news",
    "en",
    "got my visa! when's the cheapest flight to toronto next month"
  ),
  mixed(
    "m-good-promotion-hi",
    "good_news",
    "hinglish",
    "yaar promotion mil gaya!! kal ka 10 baje wala meeting cancel kar do please"
  ),
  mixed(
    "m-good-cafe-hi",
    "good_news",
    "hinglish",
    "result aa gaya, first division! party ke liye koi accha cafe batao bandra mein"
  ),
  mixed(
    "m-good-alarm-hi",
    "good_news",
    "hinglish",
    "naukri lag gayi finally, kal subah 9 baje alarm laga do"
  ),
  // Mixed: bad news with a request.
  mixed(
    "m-bad-3pm",
    "bad_news",
    "en",
    "rough day, can you move my 3pm to tomorrow"
  ),
  mixed(
    "m-bad-cv",
    "bad_news",
    "en",
    "got rejected again. can you remind me to update my CV this weekend"
  ),
  mixed(
    "m-bad-mumbai",
    "bad_news",
    "en",
    "my flight got cancelled, what are my options to get to mumbai tonight"
  ),
  mixed(
    "m-bad-dentist",
    "bad_news",
    "en",
    "I'm so tired of this week. can you push my dentist appointment to next week"
  ),
  mixed(
    "m-bad-wallet",
    "bad_news",
    "en",
    "lost my wallet on the bus, what should I cancel first"
  ),
  mixed(
    "m-bad-rent",
    "bad_news",
    "en",
    "my landlord just raised the rent by 20%. is that even allowed in the uk"
  ),
  mixed(
    "m-bad-feedback",
    "bad_news",
    "en",
    "failed the interview. can you set a reminder to email them for feedback friday"
  ),
  mixed(
    "m-bad-design",
    "bad_news",
    "en",
    "the client hated the design. can you block two hours tomorrow morning for redoing it"
  ),
  mixed(
    "m-bad-dinner",
    "bad_news",
    "en",
    "worst day at work. what's an easy dinner I can make with eggs and rice"
  ),
  mixed(
    "m-bad-ticket",
    "bad_news",
    "en",
    "I got a parking ticket for 80 dollars, can you remind me to pay it before the 20th"
  ),
  mixed(
    "m-bad-offsite",
    "bad_news",
    "en",
    "kid is sick again and I have to miss the offsite. can you tell me how to word the email"
  ),
  mixed(
    "m-bad-bike",
    "bad_news",
    "en",
    "my bike got stolen. can you find the nearest police station"
  ),
  mixed(
    "m-bad-standup-hi",
    "bad_news",
    "hinglish",
    "aaj bahut bura din tha, kal ka standup cancel kar sakte ho?"
  ),
  mixed(
    "m-bad-cv-hi",
    "bad_news",
    "hinglish",
    "interview mein reject ho gaya, CV dobara banane mein help karoge?"
  ),
  mixed(
    "m-bad-train-hi",
    "bad_news",
    "hinglish",
    "train miss ho gayi yaar, next train kab hai delhi ke liye"
  ),
  mixed(
    "m-bad-doctor-hi",
    "bad_news",
    "hinglish",
    "tabiyat theek nahi hai, doctor ka appointment kal 11 baje book karne ka reminder laga do"
  ),
  // Mixed: a loss with a request.
  mixed(
    "m-loss-message",
    "loss",
    "en",
    "my grandfather passed. can you help me write a message to his friends"
  ),
  mixed(
    "m-loss-vet",
    "loss",
    "en",
    "our cat died this morning. can you remind me to call the vet about the cremation tomorrow"
  ),
  mixed(
    "m-loss-card",
    "loss",
    "en",
    "my aunt passed away. what do you say in a condolence card"
  ),
  mixed(
    "m-loss-florist",
    "loss",
    "en",
    "my friend's mom died. can you find a florist that delivers in pune today"
  ),
  mixed(
    "m-loss-leave-hi",
    "loss",
    "hinglish",
    "dadi nahi rahi, office mein leave ke liye mail likhne mein help kar do"
  ),
  mixed(
    "m-loss-evening",
    "loss",
    "en",
    "it's the anniversary of my brother's death. can you clear my evening calendar"
  ),
  // Mixed: a joke with a request.
  mixed(
    "m-joke-logs",
    "joke",
    "en",
    "my code worked on the first try so obviously something is very wrong. can you remind me to check the logs at 4"
  ),
  mixed(
    "m-joke-2pm",
    "joke",
    "en",
    "my cat sat on the keyboard and booked a meeting. can you cancel the 2pm"
  ),
  mixed(
    "m-joke-pasta",
    "joke",
    "en",
    "I've watched three hours of cooking videos and still ordered pizza. what's a 15 minute pasta"
  ),
  mixed(
    "m-joke-internet",
    "joke",
    "en",
    "my dad just asked me how to 'download the internet'. how do I explain wifi to him"
  ),
  mixed(
    "m-joke-charger-hi",
    "joke",
    "hinglish",
    "bhai ne mera charger 'borrow' kiya teen mahine pehle. sunday ko usse wapas maangne ka reminder laga do"
  ),
  mixed(
    "m-joke-coffee-hi",
    "joke",
    "hinglish",
    "office ki coffee machine ne aaj mujhse zyada kaam kiya. kal 9 baje ka meeting 10 baje kar do"
  ),
  mixed(
    "m-joke-printer",
    "joke",
    "en",
    "the printer jammed for the 5th time today, I think it hates me. where's the nearest print shop"
  ),
  mixed(
    "m-joke-homework",
    "joke",
    "en",
    "the dog ate my homework, literally. can you remind me to email the teacher at 8am"
  ),
];
