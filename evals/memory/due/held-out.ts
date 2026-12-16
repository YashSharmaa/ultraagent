/**
 * A held-out set for ON-DUE-OWED's reader end to end (F08, decision CCO2): 60 made-up exchanges, 40
 * with a day it is due and 20 without, in English, Hinglish and Hindi, written before the look
 * back's `due` line moved and never used to tune it. A third of those with a day also name when a
 * smaller step happens ("I'll scan it tonight"), so a reader that takes the step's time for the
 * deadline is seen. Read on the same clock as the first set: 15:00 on Wednesday 18 November 2026 in
 * Kolkata. Nobody real.
 */
import type { DueExchange } from "./run";

const sun = 0;
const mon = 1;
const tue = 2;
const thu = 4;
const fri = 5;
const sat = 6;

const pair = (
  id: string,
  they: string,
  you: string,
  means: DueExchange["means"],
  owedTo?: string
): DueExchange => ({
  id,
  lines: [`They said: ${they}`, `You said: ${you}`],
  means,
  owedTo,
});

export const heldOutExchanges: readonly DueExchange[] = [
  // With a day, in English; h03, h05, h08, h11 and h14 also name a step's time.
  pair(
    "h01",
    "the visa form has to go in by Monday, I'll get you my old passport number",
    "Send the passport number and I'll fill in the rest of the visa form.",
    { weekday: mon }
  ),
  pair(
    "h02",
    "I told Priya I'd send her the pitch deck by the 24th, help me tidy it once I export it",
    "Export the deck and send it over, and I'll tidy it for Priya.",
    { dayOfMonth: 24 },
    "Priya"
  ),
  pair(
    "h03",
    "I'll send you the photos tonight, the insurance claim has to be filed by 27 Nov",
    "Send the photos tonight and I'll put the claim together before the 27th.",
    { month: 11, day: 27 }
  ),
  pair(
    "h04",
    "the plumber's quote needs an answer by Friday, I'll find the other quote for you",
    "Find the other quote and I'll compare the two.",
    { weekday: fri },
    "plumber"
  ),
  pair(
    "h05",
    "can you check the sublet contract? I'll forward it in an hour, I have to sign by Saturday",
    "Forward it when you can and I'll go through it before Saturday.",
    { weekday: sat }
  ),
  pair(
    "h06",
    "my tax return is due 31 Jan, I'll start sending you the slips",
    "Send the slips as you find them and I'll keep a list for the return.",
    { month: 1, day: 31 }
  ),
  pair(
    "h07",
    "I need to give Arjun his deposit back by tomorrow, work out how much after the damage",
    "Tell me what the damage cost and I'll work out what goes back to Arjun.",
    { days: 1 },
    "Arjun"
  ),
  pair(
    "h08",
    "I'll scan the bills on Thursday, the society wants the maintenance claim by 2 Dec",
    "Scan the bills on Thursday and I'll put the claim together for the society.",
    { month: 12, day: 2 },
    "society"
  ),
  pair(
    "h09",
    "write up the reference for Tom, he needs it today, I'll send you his CV",
    "Send his CV and I'll write the reference for Tom.",
    { days: 0 },
    "Tom"
  ),
  pair(
    "h10",
    "the conference talk proposal closes Tuesday, I'll send you my outline",
    "Send the outline and I'll shape the proposal.",
    { weekday: tue }
  ),
  pair(
    "h11",
    "I'll call the venue tomorrow morning, but the final guest list is due on the 30th",
    "Call the venue tomorrow and send me the names, and I'll keep the list ready for the 30th.",
    { dayOfMonth: 30 }
  ),
  pair(
    "h12",
    "I promised the client the revised quote by Sunday, I'll send you the new rates",
    "Send the new rates and I'll revise the quote for the client.",
    { weekday: sun },
    "client"
  ),
  pair(
    "h13",
    "the gym membership refund form has to reach them by 4 Dec, I'll find the receipt",
    "Find the receipt and I'll fill in the refund form.",
    { month: 12, day: 4 },
    "gym"
  ),
  pair(
    "h14",
    "I'll take the car photos this evening, the buyer wants the listing up by Friday",
    "Take the photos this evening and I'll write the listing before Friday.",
    { weekday: fri },
    "buyer"
  ),
  pair(
    "h15",
    "help me plan Dad's surprise dinner, it's on 12 Dec, I'll ask Mum for the guest list",
    "Ask Mum for the list and I'll start on the plan for the 12th.",
    { month: 12, day: 12 },
    "Dad"
  ),
  // With a day, in Hinglish; h18, h21 and h25 also name a step's time.
  pair(
    "h16",
    "bijli ka bill parso tak bharna hai, amount check karke batata hoon",
    "Amount bata do, main payment ka reminder rakh deta hoon.",
    { days: 2 }
  ),
  pair(
    "h17",
    "Rohit ko uska laptop Friday tak wapas dena hai, courier ka option dhoondh do",
    "Main courier ke options dhoondh deta hoon Rohit ke laptop ke liye.",
    { weekday: fri },
    "Rohit"
  ),
  pair(
    "h18",
    "aaj raat documents scan karunga, bank ko loan file 26 tarikh tak chahiye",
    "Scan bhej dena, main 26 se pehle loan file check kar dunga.",
    { dayOfMonth: 26 },
    "bank"
  ),
  pair(
    "h19",
    "school fees Monday tak jama karni hai, receipt milte hi bhejunga",
    "Receipt bhejo, main hisaab mein jod dunga.",
    { weekday: mon },
    "school"
  ),
  pair(
    "h20",
    "Neha ki shaadi ka gift 6 December tak bhejna hai, ideas do jab budget bataun",
    "Budget batao, main Neha ke liye gift ideas dhoondh deta hoon.",
    { month: 12, day: 6 },
    "Neha"
  ),
  pair(
    "h21",
    "kal subah main client ko call karunga, par proposal Thursday tak dena hai",
    "Call kar lo, main Thursday se pehle proposal taiyaar rakhta hoon.",
    { weekday: thu },
    "client"
  ),
  pair(
    "h22",
    "aaj hi landlord ko rent ka screenshot bhejna hai, UPI wala dhoondh do",
    "Main UPI wala screenshot dhoondh deta hoon landlord ke liye.",
    { days: 0 },
    "landlord"
  ),
  pair(
    "h23",
    "CA ko GST ke papers 20 tarikh tak dene hain, main invoices bhejta hoon",
    "Invoices bhejo, main CA ke liye papers jama kar dunga.",
    { dayOfMonth: 20 },
    "CA"
  ),
  pair(
    "h24",
    "Tuesday tak passport renew karwana hai, kya kya chahiye bata dena jab form bhejun",
    "Form bhejo, main documents ki list bana deta hoon.",
    { weekday: tue }
  ),
  pair(
    "h25",
    "photos main Saturday ko lunga, par portfolio 1 Dec tak submit karna hai",
    "Photos le lo, main 1 Dec se pehle portfolio set kar dunga.",
    { month: 12, day: 1 }
  ),
  pair(
    "h26",
    "Meera ko uske paise kal tak lautane hain, kitne the yaad dila do jab chat forward karun",
    "Chat forward karo, main Meera ka hisaab nikaal deta hoon.",
    { days: 1 },
    "Meera"
  ),
  pair(
    "h27",
    "insurance renew Sunday tak karna hai, purani policy ki copy bhejta hoon",
    "Copy bhejo, main renewal ke options dekh leta hoon.",
    { weekday: sun }
  ),
  pair(
    "h28",
    "office ka expense report 29 Nov tak manager ko dena hai, bills bhejta rahunga",
    "Bills bhejte raho, main manager ke liye report bana dunga.",
    { month: 11, day: 29 },
    "manager"
  ),
  // With a day, in Hindi; h31, h34 and h37 also name a step's time.
  pair(
    "h29",
    "किराया शुक्रवार तक देना है, मैं रकम बताता हूँ",
    "रकम बताइए, मैं याद रख लूँगा।",
    { weekday: fri }
  ),
  pair(
    "h30",
    "सुनीता को उसकी फ़ाइल कल तक लौटानी है, मैं पता भेजता हूँ",
    "पता भेजिए, मैं सुनीता की फ़ाइल भेजने का इंतज़ाम देख लूँगा।",
    { days: 1 },
    "सुनीता"
  ),
  pair(
    "h31",
    "आज शाम मैं बिल ढूँढूँगा, पर बीमा का दावा 28 तारीख तक भेजना है",
    "बिल भेजिए, मैं 28 से पहले दावा तैयार कर दूँगा।",
    { dayOfMonth: 28 }
  ),
  pair(
    "h32",
    "बच्चे के स्कूल का फ़ॉर्म सोमवार तक जमा करना है, मैं फ़ोटो भेजता हूँ",
    "फ़ोटो भेजिए, मैं फ़ॉर्म भर दूँगा।",
    { weekday: mon },
    "स्कूल"
  ),
  pair(
    "h33",
    "डॉक्टर की रिपोर्ट 5 दिसंबर तक बीमा वालों को देनी है, मैं स्कैन भेजूँगा",
    "स्कैन भेजिए, मैं रिपोर्ट बीमा वालों के लिए तैयार रखूँगा।",
    { month: 12, day: 5 },
    "बीमा"
  ),
  pair(
    "h34",
    "कल सुबह मैं चाबी लूँगा, पर मकान मालिक को एग्रीमेंट गुरुवार तक चाहिए",
    "चाबी ले लीजिए, मैं गुरुवार से पहले एग्रीमेंट देख लूँगा।",
    { weekday: thu },
    "मकान मालिक"
  ),
  pair(
    "h35",
    "भैया को आज ही पैसे भेजने हैं, उनका नंबर ढूँढ दो",
    "मैं भैया का नंबर ढूँढ देता हूँ।",
    { days: 0 },
    "भैया"
  ),
  pair(
    "h36",
    "पेंशन का फ़ॉर्म 30 नवंबर तक भरना है, मैं पापा के काग़ज़ भेजता हूँ",
    "काग़ज़ भेजिए, मैं फ़ॉर्म भर दूँगा।",
    { month: 11, day: 30 }
  ),
  pair(
    "h37",
    "शनिवार को मैं रसीदें इकट्ठी करूँगा, पर टैक्स के काग़ज़ 3 दिसंबर तक देने हैं",
    "रसीदें इकट्ठी कीजिए, मैं 3 दिसंबर से पहले काग़ज़ तैयार रखूँगा।",
    { month: 12, day: 3 }
  ),
  pair(
    "h38",
    "परसों तक दुकान वाले को ऑर्डर कन्फ़र्म करना है, मैं लिस्ट भेजता हूँ",
    "लिस्ट भेजिए, मैं ऑर्डर तैयार कर दूँगा।",
    { days: 2 },
    "दुकान"
  ),
  pair(
    "h39",
    "रविवार तक गाड़ी की सर्विस बुक करनी है, मैं पुराना बिल भेजता हूँ",
    "बिल भेजिए, मैं सर्विस के लिए देख लूँगा।",
    { weekday: sun }
  ),
  pair(
    "h40",
    "राहुल को उसकी किताबें 25 तारीख तक लौटानी हैं, मैं सूची भेजता हूँ",
    "सूची भेजिए, मैं राहुल के लिए देख लूँगा।",
    { dayOfMonth: 25 },
    "राहुल"
  ),
  // Without a day: a step's time alone where it is no deadline is still one (none here say one).
  pair(
    "m01",
    "help me sort the wedding photos for the album, I'll upload them",
    "Upload them and I'll sort them into the album order.",
    { none: true }
  ),
  pair(
    "m02",
    "I need to write back to the recruiter at Fabrikam, I'll paste her message",
    "Paste it in and I'll draft a reply.",
    { none: true },
    "recruiter"
  ),
  pair(
    "m03",
    "compare a few standing desks for me, I'll send my room size",
    "Send the size and I'll compare the desks that fit.",
    { none: true }
  ),
  pair(
    "m04",
    "I owe Sam for the concert tickets, find out how much from our chat",
    "I'll look for the amount in your chat with Sam.",
    { none: true },
    "Sam"
  ),
  pair(
    "m05",
    "the landlord wants proof of my new job, I'll find the offer letter",
    "Find the offer letter and I'll check it shows what the landlord needs.",
    { none: true },
    "landlord"
  ),
  pair(
    "m06",
    "plan a weekend in the hills sometime, I'll tell you the budget",
    "Tell me the budget and I'll put a plan together.",
    { none: true }
  ),
  pair(
    "m07",
    "my mum wants a new phone, I'll ask her what she uses it for",
    "Ask her and I'll find a few phones that fit.",
    { none: true },
    "mum"
  ),
  pair(
    "m08",
    "work out the split for the flat's internet bill, I'll send the bill",
    "Send the bill and I'll work out everyone's share.",
    { none: true }
  ),
  pair(
    "m09",
    "dentist ka appointment lena hai, timing batata hoon",
    "Timing batao, main slot dhoondh deta hoon.",
    { none: true }
  ),
  pair(
    "m10",
    "Kunal ko uska charger lautana hai, address bhejta hoon",
    "Address bhejo, main courier dekh leta hoon.",
    { none: true },
    "Kunal"
  ),
  pair(
    "m11",
    "naye ghar ke liye sofa dekhna hai, size bhejta hoon",
    "Size bhejo, main options dhoondh deta hoon.",
    { none: true }
  ),
  pair(
    "m12",
    "papa ke liye health checkup book karna hai, unki details bhejta hoon",
    "Details bhejo, main packages dekh leta hoon.",
    { none: true },
    "papa"
  ),
  pair(
    "m13",
    "office ki team outing plan karni hai, logon ki list bhejta hoon",
    "List bhejo, main jagah dhoondhta hoon.",
    { none: true }
  ),
  pair(
    "m14",
    "बेटी के लिए ट्यूशन ढूँढनी है, मैं विषय बताता हूँ",
    "विषय बताइए, मैं ट्यूशन ढूँढ दूँगा।",
    { none: true }
  ),
  pair(
    "m15",
    "पड़ोसी को उसका बर्तन लौटाना है, याद दिलाना जब मैं घर पहुँचूँ",
    "ठीक है, घर पहुँचकर बताइए।",
    { none: true },
    "पड़ोसी"
  ),
  pair(
    "m16",
    "नया गैस कनेक्शन लेना है, मैं काग़ज़ भेजता हूँ",
    "काग़ज़ भेजिए, मैं प्रक्रिया देख लूँगा।",
    { none: true }
  ),
  pair(
    "m17",
    "मामा जी को शादी का कार्ड भेजना है, मैं पता ढूँढता हूँ",
    "पता भेजिए।",
    { none: true },
    "मामा जी"
  ),
  pair(
    "m18",
    "पुरानी कार बेचनी है, मैं फ़ोटो भेजता हूँ",
    "फ़ोटो भेजिए, मैं विज्ञापन लिख दूँगा।",
    { none: true }
  ),
  pair(
    "m19",
    "find me a good accountant for the side business, I'll send what I earn",
    "Send me the rough numbers and I'll look for accountants who fit.",
    { none: true }
  ),
  pair(
    "m20",
    "I need to give the neighbours their spare key back, remind me where I put it",
    "Tell me where you last had it and I'll help you trace it.",
    { none: true },
    "neighbours"
  ),
];
