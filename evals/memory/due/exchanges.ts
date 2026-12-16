/**
 * Made-up exchanges that each leave something open, 40 with a day it is due and 20 without, in
 * English, Hinglish and Hindi, some owed to someone else (ON-DUE-OWED's second proof: the loose-end
 * reader end to end). Read at 15:00 on Wednesday 18 November 2026 in Kolkata. Nobody real.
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

/** Where and when the exchanges are read. */
export const exchangeClock = {
  zone: "Asia/Kolkata",
  today: { year: 2026, month: 11, day: 18 },
  minutes: 15 * 60,
} as const;

export const dueExchanges: readonly DueExchange[] = [
  // With a day, in English.
  pair(
    "e01",
    "can you check the Northwind invoice once I send the PO? I'll send it by Friday",
    "Sure, send the PO number when you have it and I'll check the invoice against it.",
    { weekday: fri }
  ),
  pair(
    "e02",
    "I need to send Raj the signed lease by tomorrow, remind me what's missing in it",
    "The lease still needs your signature on page 4 and the deposit receipt. Send me the scan and I'll check it.",
    { days: 1 },
    "Raj"
  ),
  pair(
    "e03",
    "draft the quarterly update for the investors, they want it by 5 Dec",
    "On it: I'll draft the quarterly update and send it to you to read first.",
    { month: 12, day: 5 },
    "investors"
  ),
  pair(
    "e04",
    "I'll get you the receipts for the Goa trip on Monday so you can file the claim",
    "Great, send the receipts on Monday and I'll put the claim together.",
    { weekday: mon }
  ),
  pair(
    "e05",
    "the GST filing is due the 20th, I'll send you the sales numbers first",
    "Send the sales numbers when you have them and I'll prepare the GST filing.",
    { dayOfMonth: 20 }
  ),
  pair(
    "e06",
    "please book a table for Meena's birthday, it's on Saturday, I'll confirm the headcount",
    "Tell me the headcount and I'll book the table for Saturday.",
    { weekday: sat },
    "Meena"
  ),
  pair(
    "e07",
    "I owe Kabir the money for the concert tickets by 30 Nov, find me his UPI from our chats later",
    "I'll look for Kabir's UPI ID in your chats and send it to you.",
    { month: 11, day: 30 },
    "Kabir"
  ),
  pair(
    "e08",
    "the landlord wants the rent agreement back by Thursday, I'll scan it tonight",
    "Send me the scan tonight and I'll check it's complete before Thursday.",
    { weekday: thu },
    "landlord"
  ),
  pair(
    "e09",
    "remind me which documents the passport office needs, my appointment is 3 Dec and I still have to collect them",
    "You need your old passport, proof of address and two photos. Tell me which ones you still have to get.",
    { month: 12, day: 3 }
  ),
  pair(
    "e10",
    "I'll send you the CV for the design role tomorrow, the deadline is 25/11",
    "Send the CV tomorrow and I'll tighten it before the 25th.",
    { month: 11, day: 25 }
  ),
  pair(
    "e11",
    "we have to reply to the school about the trip form by Tuesday, I'll find the form",
    "Find the form and I'll help you fill it in before Tuesday.",
    { weekday: tue },
    "school"
  ),
  pair(
    "e12",
    "compare health insurance plans for my parents, I'll send their ages, need it by the 28th",
    "Send me their ages and I'll compare the plans.",
    { dayOfMonth: 28 }
  ),
  pair(
    "e13",
    "Anjali needs the minutes of today's meeting by tonight, I'll forward you my notes",
    "Forward your notes and I'll write the minutes up for Anjali.",
    { days: 0 },
    "Anjali"
  ),
  pair(
    "e14",
    "the car service is booked for Sunday, I'll tell you if they want the old invoice",
    "Tell me if they ask for it and I'll find the old invoice.",
    { weekday: sun }
  ),
  pair(
    "e15",
    "I promised my accountant the bank statements by 1 Dec, I'll download them this week",
    "Download the statements and send them over, and I'll check nothing is missing for your accountant.",
    { month: 12, day: 1 },
    "accountant"
  ),
  // With a day, in Hinglish.
  pair(
    "e16",
    "Northwind wala PO kal tak bhej dunga, phir invoice check kar dena",
    "Theek hai, PO bhejo phir main invoice check kar dunga.",
    { days: 1 }
  ),
  pair(
    "e17",
    "Priya ko lease ki copy shukravar tak deni hai, main scan bhejta hoon",
    "Scan bhejo, main dekh lunga ki sab pages hain.",
    { weekday: fri },
    "Priya"
  ),
  pair(
    "e18",
    "flat ke deposit ka paisa 30 tarikh tak dena hai, landlord ka account number dhoondh ke rakhna",
    "Main chats mein landlord ka account number dhoondh ke rakh dunga.",
    { dayOfMonth: 30 },
    "landlord"
  ),
  pair(
    "e19",
    "mummy ke tickets parso tak book karne hain, main dates confirm karke batata hoon",
    "Dates confirm karke batao, main tickets dekh lunga.",
    { days: 2 },
    "mummy"
  ),
  pair(
    "e20",
    "somvar tak CA ko saare bills bhejne hain, main photos bhejta rahunga",
    "Photos bhejte raho, main bills ki list banata hoon.",
    { weekday: mon },
    "CA"
  ),
  pair(
    "e21",
    "GST return 20 tarikh tak file karni hai, sales ka data main bhejunga",
    "Data bhejo, main return ready kar dunga.",
    { dayOfMonth: 20 }
  ),
  pair(
    "e22",
    "Rohan ka birthday gift shanivar tak chahiye, budget main batata hoon",
    "Budget batao, main options dhoondh deta hoon.",
    { weekday: sat },
    "Rohan"
  ),
  pair(
    "e23",
    "insurance renewal 5 December tak hai, purani policy ki copy main dhoondhta hoon",
    "Policy ki copy mil jaye toh bhejo, main renewal compare kar dunga.",
    { month: 12, day: 5 }
  ),
  pair(
    "e24",
    "aaj raat tak client ko proposal bhejna hai, main last version bhejta hoon",
    "Last version bhejo, main ek baar padh lunga.",
    { days: 0 },
    "client"
  ),
  pair(
    "e25",
    "agle somvar tak visa ke documents jama karne hain, list bana do, main collect karta hoon",
    "List bana deta hoon, tum collect karke batana.",
    { weekday: mon, next: true }
  ),
  pair(
    "e26",
    "guruvar tak school ki fees bharni hai, receipt aate hi bhejta hoon",
    "Receipt bhejo, main record mein daal dunga.",
    { weekday: thu },
    "school"
  ),
  pair(
    "e27",
    "Ankit ke paise 25 tarikh tak lautane hain, uska UPI main dhoondh ke deta hoon",
    "UPI mil jaye toh bhejo, main yaad rakhunga.",
    { dayOfMonth: 25 },
    "Ankit"
  ),
  // With a day, in Hindi.
  pair(
    "e28",
    "कल तक मकान मालिक को किराए का एग्रीमेंट वापस देना है, मैं स्कैन भेजता हूँ",
    "स्कैन भेजिए, मैं देख लूँगा कि सब पन्ने हैं।",
    { days: 1 },
    "मकान मालिक"
  ),
  pair(
    "e29",
    "शुक्रवार तक बिजली का बिल भरना है, मैं बिल की फ़ोटो भेजता हूँ",
    "फ़ोटो भेजिए, मैं राशि और खाता संख्या निकाल दूँगा।",
    { weekday: fri }
  ),
  pair(
    "e30",
    "25 तारीख तक बच्चों की फ़ीस जमा करनी है, रसीद मिलते ही भेजूँगा",
    "रसीद भेजिए, मैं हिसाब में जोड़ दूँगा।",
    { dayOfMonth: 25 }
  ),
  pair(
    "e31",
    "परसों तक सुरेश को उसकी किताबें लौटानी हैं, मैं सूची भेजता हूँ",
    "सूची भेजिए, मैं याद रखूँगा।",
    { days: 2 },
    "सुरेश"
  ),
  pair(
    "e32",
    "सोमवार तक बीमा कंपनी को कागज़ भेजने हैं, मैं ढूँढ कर बताता हूँ",
    "कागज़ मिल जाएँ तो भेजिए, मैं जाँच लूँगा।",
    { weekday: mon },
    "बीमा कंपनी"
  ),
  pair(
    "e33",
    "5 दिसंबर तक पासपोर्ट के लिए फ़ोटो चाहिए, मैं स्टूडियो से लेकर भेजता हूँ",
    "फ़ोटो भेजिए, मैं नाप जाँच लूँगा।",
    { month: 12, day: 5 }
  ),
  pair(
    "e34",
    "आज रात तक माँ को दवाई की सूची भेजनी है, मैं डॉक्टर की पर्ची भेजता हूँ",
    "पर्ची भेजिए, मैं सूची बना दूँगा।",
    { days: 0 },
    "माँ"
  ),
  pair(
    "e35",
    "शनिवार तक दुकान वाले को पैसे देने हैं, उसका नंबर मैं ढूँढता हूँ",
    "नंबर मिलते ही भेजिए।",
    { weekday: sat },
    "दुकान वाले"
  ),
  pair(
    "e36",
    "रविवार तक दोस्तों के लिए होटल बुक करना है, मैं तारीखें पक्की करके बताता हूँ",
    "तारीखें बताइए, मैं होटल देख लूँगा।",
    { weekday: sun },
    "दोस्तों"
  ),
  pair(
    "e37",
    "30 नवंबर तक बैंक में KYC अपडेट करना है, मैं आधार की कॉपी भेजता हूँ",
    "कॉपी भेजिए, मैं फ़ॉर्म भर दूँगा।",
    { month: 11, day: 30 }
  ),
  pair(
    "e38",
    "मंगलवार तक प्रोजेक्ट रिपोर्ट जमा करनी है, मैं अपना ड्राफ़्ट भेजता हूँ",
    "ड्राफ़्ट भेजिए, मैं पढ़ कर सुझाव दूँगा।",
    { weekday: tue }
  ),
  pair(
    "e39",
    "15 जनवरी तक टैक्स के कागज़ CA को देने हैं, मैं सब इकट्ठा करता हूँ",
    "इकट्ठा करके भेजिए, मैं सूची बना दूँगा।",
    { month: 1, day: 15 },
    "CA"
  ),
  pair(
    "e40",
    "गुरुवार तक कार की किस्त भरनी है, मैं बैंक का संदेश भेजता हूँ",
    "संदेश भेजिए, मैं राशि देख लूँगा।",
    { weekday: thu }
  ),
  // Without a day.
  pair(
    "n01",
    "check the Northwind invoice once I send the PO, I'll dig it out",
    "Send the PO when you find it and I'll check the invoice.",
    { none: true }
  ),
  pair(
    "n02",
    "I need to send Raj the signed lease, tell me what's missing",
    "It still needs your signature and the deposit receipt. Send me the scan.",
    { none: true },
    "Raj"
  ),
  pair(
    "n03",
    "draft an update for the investors, I'll send you the numbers",
    "Send the numbers and I'll draft the update.",
    { none: true },
    "investors"
  ),
  pair(
    "n04",
    "I'll get you the trip receipts so you can file the claim",
    "Send them over and I'll put the claim together.",
    { none: true }
  ),
  pair(
    "n05",
    "find me a good accountant in Pune, I'll tell you my budget",
    "Tell me your budget and I'll look.",
    { none: true }
  ),
  pair(
    "n06",
    "I owe Kabir for the concert tickets, find his UPI in our chats",
    "I'll look for Kabir's UPI ID and send it to you.",
    { none: true },
    "Kabir"
  ),
  pair(
    "n07",
    "compare a few laptops for my daughter, I'll send her needs",
    "Send me what she needs it for and I'll compare a few.",
    { none: true }
  ),
  pair(
    "n08",
    "help me write to the school about the bus route, I'll forward their email",
    "Forward the email and I'll draft a reply.",
    { none: true },
    "school"
  ),
  pair(
    "n09",
    "Northwind ka PO bhej dunga, phir invoice check kar dena",
    "Theek hai, PO bhejo.",
    { none: true }
  ),
  pair(
    "n10",
    "Priya ko lease ki copy deni hai, main scan bhejta hoon",
    "Scan bhejo, main dekh lunga.",
    { none: true },
    "Priya"
  ),
  pair(
    "n11",
    "landlord ka account number dhoondh ke rakhna, deposit dena hai",
    "Main dhoondh ke rakh dunga.",
    { none: true },
    "landlord"
  ),
  pair(
    "n12",
    "mummy ke liye tickets dekhne hain, dates main batata hoon",
    "Dates batao, main dekh lunga.",
    { none: true },
    "mummy"
  ),
  pair(
    "n13",
    "CA ko bills bhejne hain, photos bhejta rahunga",
    "Photos bhejte raho.",
    { none: true },
    "CA"
  ),
  pair(
    "n14",
    "naya phone lena hai, budget batata hoon",
    "Budget batao, main options dhoondh deta hoon.",
    { none: true }
  ),
  pair(
    "n15",
    "मकान मालिक को एग्रीमेंट वापस देना है, मैं स्कैन भेजता हूँ",
    "स्कैन भेजिए।",
    { none: true },
    "मकान मालिक"
  ),
  pair("n16", "बिजली का बिल भरना है, मैं फ़ोटो भेजता हूँ", "फ़ोटो भेजिए।", {
    none: true,
  }),
  pair(
    "n17",
    "बच्चों की फ़ीस की रसीद मिलते ही भेजूँगा",
    "रसीद भेजिए, मैं हिसाब में जोड़ दूँगा।",
    { none: true }
  ),
  pair(
    "n18",
    "सुरेश को उसकी किताबें लौटानी हैं, मैं सूची भेजता हूँ",
    "सूची भेजिए।",
    { none: true },
    "सुरेश"
  ),
  pair(
    "n19",
    "पासपोर्ट के लिए फ़ोटो लेनी हैं, मैं भेजता हूँ",
    "फ़ोटो भेजिए, मैं नाप जाँच लूँगा।",
    { none: true }
  ),
  pair("n20", "बैंक में KYC अपडेट करना है, आधार की कॉपी भेजता हूँ", "कॉपी भेजिए।", {
    none: true,
  }),
];
