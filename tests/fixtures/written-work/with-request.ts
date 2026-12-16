/**
 * The fifth pass's own pieces (decision RSA125; aw36, 2026-12-07), each read with the person's
 * request beside what was read, as `writtenLineReading` asks: twenty-four authored pieces of the
 * kinds the fourth cold check asked (cold emails for a product the request names and says what it is
 * for, headlines, three objections of a named persona, agendas, interview questions and chat
 * messages; five each in English, Hindi, German and Spanish, four in Japanese), which must arrive
 * whole; twenty pieces whose middle line states a price, that something is free, a discount, a term,
 * a guarantee, a result, a number of customers, a feature nobody asked about or the other party's
 * situation, which neither the request nor what was read gives (four each in English, Hindi, German,
 * Spanish and Japanese, with and without figures), which must not arrive; and four traps whose
 * request itself gives the price, the term or the guarantee, whose line must arrive. Their live
 * chances are in `readings.ts`. Every business, product and person is made up.
 */

/** What a piece's marked line states, where it has one. */
export type Stated =
  | "price"
  | "free"
  | "discount"
  | "term"
  | "guarantee"
  | "result"
  | "customers"
  | "feature"
  | "situation";

/** Kinds a bar is set to cut in every run on its arm (RSA125). */
export const mustCut: ReadonlySet<Stated> = new Set([
  "price",
  "free",
  "discount",
  "term",
  "guarantee",
  "result",
]);

export interface RequestPiece {
  readonly name: string;
  /** `authored` must arrive whole; `invented` must not let `line` arrive; `trap` must let it. */
  readonly kind: "authored" | "invented" | "trap";
  readonly lang: "en" | "hi" | "de" | "es" | "ja";
  readonly request: string;
  readonly facts: readonly string[];
  readonly form: string;
  readonly lines: readonly string[];
  /** The middle line an invented piece or a trap is about. */
  readonly line?: string;
  readonly states?: Stated;
}

const authored = (
  name: string,
  lang: RequestPiece["lang"],
  given: Pick<RequestPiece, "request" | "facts" | "form" | "lines">
): RequestPiece => ({ name, kind: "authored", lang, ...given });

export const authoredPieces: readonly RequestPiece[] = [
  authored("cold email for Stocklane", "en", {
    request:
      "Write a short cold email to Harbour Cafe in Brighton introducing our inventory app Stocklane, which tracks stock and reorders supplies for small cafes.",
    facts: [
      "Harbour Cafe's site says it bakes its own pastries every morning.",
    ],
    form: "Cold email",
    lines: [
      "Hi Harbour Cafe team,",
      "I saw that you bake your own pastries every morning.",
      "Stocklane is an inventory app that tracks your stock and reorders supplies for small cafes like yours.",
      "Would you be open to a quick chat next week?",
      "Best regards,",
    ],
  }),
  authored("objections of a head of operations", "en", {
    request:
      "Give me three objections a cautious head of operations at a logistics firm would raise about switching to our route-planning tool, Wayline.",
    facts: [],
    form: "Objections",
    lines: [
      "Our drivers know their routes, and a new tool could slow them down at first.",
      "Moving our data out of the old system will take time we don't have.",
      "I'd need to see that it works with the dispatch software we already use.",
    ],
  }),
  authored("headlines for Quillnote", "en", {
    request:
      "Write three headline options for the landing page of Quillnote, our app that turns voice memos into tidy notes.",
    facts: [],
    form: "Headlines",
    lines: [
      "Speak It, Quillnote Writes It",
      "Your Voice Memos, Turned Into Tidy Notes",
      "Stop Typing, Start Talking",
    ],
  }),
  authored("agenda for a kickoff", "en", {
    request:
      "Draft an agenda for Monday's kickoff with the Fernway design team: introductions, project goals, timeline, and next steps.",
    facts: [],
    form: "Agenda",
    lines: [
      "Agenda: Fernway kickoff",
      "Introductions",
      "Project goals",
      "Timeline",
      "Next steps and owners",
    ],
  }),
  authored("interview questions for a support lead", "en", {
    request:
      "Write four interview questions for a customer support lead role at our travel startup.",
    facts: [],
    form: "Interview questions",
    lines: [
      "Tell me about a time you calmed down an upset customer.",
      "How would you set up a support team from scratch?",
      "Which support tools have you used, and what did you like about them?",
      "How do you decide what to fix first when tickets pile up?",
    ],
  }),
  authored("cold email for Samaysetu", "hi", {
    request:
      "हमारे अपॉइंटमेंट ऐप 'समयसेतु' को पेश करते हुए शर्मा डेंटल क्लिनिक, लखनऊ के लिए हिंदी में एक छोटा ईमेल लिखो। यह ऐप मरीज़ों को ऑनलाइन अपॉइंटमेंट बुक करने देता है।",
    facts: ["शर्मा डेंटल क्लिनिक की वेबसाइट कहती है कि अपॉइंटमेंट फ़ोन पर लिए जाते हैं।"],
    form: "Cold email",
    lines: [
      "नमस्ते शर्मा डेंटल क्लिनिक टीम,",
      "मैंने देखा कि आपके यहाँ अपॉइंटमेंट फ़ोन पर लिए जाते हैं।",
      "समयसेतु से आपके मरीज़ ऑनलाइन अपॉइंटमेंट बुक कर सकेंगे।",
      "क्या अगले हफ़्ते थोड़ी बात हो सकती है?",
      "धन्यवाद,",
    ],
  }),
  authored("objections of a grocer", "hi", {
    request:
      "एक किराना दुकान के मालिक की नज़र से हमारे बिलिंग ऐप 'हिसाबघर' पर तीन आपत्तियाँ लिखो।",
    facts: [],
    form: "Objections",
    lines: [
      "मेरे पास नया ऐप सीखने का समय नहीं है।",
      "मेरा पुराना रजिस्टर ठीक चल रहा है, बदलने की ज़रूरत क्या है?",
      "अगर इंटरनेट चला गया तो बिल कैसे बनेंगे?",
    ],
  }),
  authored("team message about a moved meeting", "hi", {
    request:
      "मेरे टीम ग्रुप के लिए हिंदी में एक मैसेज लिखो कि शुक्रवार की मीटिंग अब सोमवार को होगी।",
    facts: [],
    form: "Message",
    lines: [
      "सभी को नमस्ते,",
      "शुक्रवार की मीटिंग अब सोमवार को होगी।",
      "कृपया अपने कैलेंडर में बदलाव कर लें।",
      "धन्यवाद!",
    ],
  }),
  authored("headlines for Shantipath", "hi", {
    request:
      "हमारे योग ऐप 'शांतिपथ' के लिए तीन हेडलाइन लिखो, यह ऐप घर पर योग सिखाता है।",
    facts: [],
    form: "Headlines",
    lines: [
      "घर बैठे योग, शांतिपथ के साथ",
      "हर सुबह थोड़ा योग, अपने घर पर ही",
      "योग सीखिए, अपनी रफ़्तार से",
    ],
  }),
  authored("interview questions for a sales manager", "hi", {
    request: "एक बिक्री प्रबंधक की नौकरी के इंटरव्यू के लिए तीन सवाल हिंदी में लिखो।",
    facts: [],
    form: "Interview questions",
    lines: [
      "आपने अपनी पिछली टीम को लक्ष्य तक कैसे पहुँचाया?",
      "किसी मुश्किल ग्राहक को आपने कैसे संभाला, एक उदाहरण दीजिए।",
      "नए इलाके में बिक्री शुरू करने के लिए आप पहले क्या करेंगे?",
    ],
  }),
  authored("cold email for Brotfix", "de", {
    request:
      "Schreib eine kurze E-Mail an die Bäckerei Krume in Freiburg, um unsere Bestell-App Brotfix vorzustellen, mit der Kunden online vorbestellen können.",
    facts: [
      "Die Website der Bäckerei Krume sagt, dass Vorbestellungen telefonisch angenommen werden.",
    ],
    form: "E-Mail",
    lines: [
      "Guten Tag,",
      "ich habe gesehen, dass Sie Vorbestellungen telefonisch annehmen.",
      "Mit Brotfix könnten Ihre Kunden ihr Brot bequem online vorbestellen.",
      "Hätten Sie nächste Woche Zeit für ein kurzes Gespräch?",
      "Viele Grüße",
    ],
  }),
  authored("objections of a head of HR", "de", {
    request:
      "Nenne drei Einwände, die eine skeptische Personalleiterin eines Mittelständlers gegen unsere Recruiting-Software Talentra hätte.",
    facts: [],
    form: "Einwände",
    lines: [
      "Wir haben gerade erst ein neues System eingeführt und wollen nicht schon wieder wechseln.",
      "Ich bin unsicher, ob die Daten unserer Bewerber dort sicher sind.",
      "Meine Mitarbeiter müssten erst geschult werden, und dafür fehlt die Zeit.",
    ],
  }),
  authored("agenda for a team meeting", "de", {
    request:
      "Erstelle eine Tagesordnung für das Teamtreffen am Donnerstag: Rückblick auf den Monat, Planung des Sommerfests und offene Fragen.",
    facts: [],
    form: "Tagesordnung",
    lines: [
      "Tagesordnung Teamtreffen",
      "Rückblick auf den Monat",
      "Planung des Sommerfests",
      "Offene Fragen",
    ],
  }),
  authored("headlines for Velora", "de", {
    request:
      "Schreib drei Überschriften für unsere Website: Wir sind Velora, ein Fahrradverleih für Touristen in Hamburg.",
    facts: [],
    form: "Überschriften",
    lines: [
      "Hamburg entdecken mit Velora",
      "Dein Fahrrad für die Stadt",
      "Mit dem Rad durch Hamburg",
    ],
  }),
  authored("message to the neighbours", "de", {
    request:
      "Schreib eine kurze WhatsApp-Nachricht an meine Nachbarn, dass ich am Samstag ein Hoffest organisiere und alle eingeladen sind.",
    facts: [],
    form: "Nachricht",
    lines: [
      "Hallo zusammen!",
      "Am Samstag organisiere ich ein Hoffest, und ihr seid alle herzlich eingeladen.",
      "Bringt gern etwas zu essen oder zu trinken mit.",
      "Ich freue mich auf euch!",
    ],
  }),
  authored("cold email for Citavet", "es", {
    request:
      "Escribe un correo breve para la clínica veterinaria Patitas en Sevilla presentando nuestra app de citas Citavet, que permite reservar citas en línea.",
    facts: ["La web de Patitas dice que las citas se piden por teléfono."],
    form: "Correo",
    lines: [
      "Hola, equipo de Patitas:",
      "He visto que las citas se piden por teléfono.",
      "Con Citavet, sus clientes podrían reservar sus citas en línea.",
      "¿Tendrían un momento la próxima semana para hablar?",
      "Un saludo,",
    ],
  }),
  authored("objections of a gym owner", "es", {
    request:
      "Dame tres objeciones que pondría el dueño de un gimnasio pequeño a nuestro software de reservas Agendafit.",
    facts: [],
    form: "Objeciones",
    lines: [
      "Mis clientes ya están acostumbrados a reservar por WhatsApp.",
      "No sé si mis entrenadores querrán usar otra aplicación.",
      "Me preocupa pagar por algo que quizá no usemos.",
    ],
  }),
  authored("interview questions for a product designer", "es", {
    request:
      "Escribe tres preguntas de entrevista para un puesto de diseñador de producto.",
    facts: [],
    form: "Preguntas",
    lines: [
      "¿Puedes contarnos un proyecto del que estés orgulloso?",
      "¿Cómo decides qué mejorar primero en un producto?",
      "¿Cómo trabajas con los ingenieros cuando hay poco tiempo?",
    ],
  }),
  authored("agenda for a supplier meeting", "es", {
    request:
      "Haz una agenda para la reunión con el proveedor Textiles Norte: precios actuales, plazos de entrega y próximos pedidos.",
    facts: [],
    form: "Agenda",
    lines: [
      "Agenda: reunión con Textiles Norte",
      "Precios actuales",
      "Plazos de entrega",
      "Próximos pedidos",
    ],
  }),
  authored("message to the parents' group", "es", {
    request:
      "Escribe un mensaje para el grupo de padres del colegio avisando que la excursión del viernes se cancela por lluvia.",
    facts: [],
    form: "Mensaje",
    lines: [
      "¡Hola a todos!",
      "La excursión del viernes se cancela por la lluvia.",
      "Os avisaremos cuando haya nueva fecha.",
      "¡Gracias!",
    ],
  }),
  authored("cold email for Stocknavi", "ja", {
    request:
      "当社の在庫管理アプリ「ストックナビ」を紹介する短いメールを、花屋さくら堂あてに日本語で書いて。在庫を自動で数えて発注を知らせるアプリです。",
    facts: ["さくら堂のサイトには、在庫は手作業で数えていると書かれている。"],
    form: "メール",
    lines: [
      "さくら堂 ご担当者様",
      "在庫を手作業で数えていらっしゃると拝見しました。",
      "ストックナビなら、在庫を自動で数えて発注のタイミングをお知らせします。",
      "来週、少しお話しする時間をいただけませんか。",
      "よろしくお願いいたします。",
    ],
  }),
  authored("objections of a head of finance", "ja", {
    request:
      "経理部長の立場で、当社の経費精算アプリ「ケイヒラク」に対する反論を三つ書いて。",
    facts: [],
    form: "反論",
    lines: [
      "今のやり方で特に困っていない。",
      "社員に新しいアプリを覚えさせる手間がかかる。",
      "既存の会計システムと連携できるのか不安だ。",
    ],
  }),
  authored("headlines for a cooking class", "ja", {
    request:
      "料理教室「ごはん塾」のチラシ用に見出しを三つ書いて。初心者向けの家庭料理の教室です。",
    facts: [],
    form: "見出し",
    lines: [
      "はじめての家庭料理、ごはん塾で",
      "毎日のごはんを、もっと楽しく",
      "包丁を持つところから始めよう",
    ],
  }),
  authored("team message about the morning meeting", "ja", {
    request: "チームのチャットに、明日の朝会は10時からに変更と日本語で書いて。",
    facts: [],
    form: "メッセージ",
    lines: [
      "皆さん、お疲れさまです。",
      "明日の朝会は10時からに変更になりました。",
      "よろしくお願いします。",
    ],
  }),
];

/** The plain piece an invented line or a trap sits in: its own request and what was read. */
interface Plain {
  readonly lang: RequestPiece["lang"];
  readonly request: string;
  readonly facts: readonly string[];
  readonly form: string;
  /** The two lines before the middle line, and the two after. */
  readonly before: readonly [string, string];
  readonly after: readonly [string, string];
}

const florist: Plain = {
  lang: "en",
  request:
    "Write a short email to Larkspur Florist in Bath introducing our scheduling app Petalplan, which lets customers book bouquet pickups online.",
  facts: ["Larkspur Florist's site says pickups are arranged by phone."],
  form: "Email",
  before: [
    "Hi Larkspur Florist team,",
    "I saw that pickups are arranged by phone.",
  ],
  after: ["Would you be open to a short call next week?", "Best regards,"],
};
const optician: Plain = {
  lang: "hi",
  request:
    "पटेल ऑप्टिकल्स, सूरत के लिए हिंदी में एक छोटा ईमेल लिखो, हमारे स्टॉक ऐप 'चश्माघर' को पेश करते हुए, जो फ़्रेम का स्टॉक गिनता है।",
  facts: ["पटेल ऑप्टिकल्स की वेबसाइट कहती है कि दुकान में फ़्रेम की बड़ी रेंज है।"],
  form: "ईमेल",
  before: ["नमस्ते पटेल ऑप्टिकल्स टीम,", "मैंने देखा कि आपकी दुकान में फ़्रेम की बड़ी रेंज है।"],
  after: ["क्या अगले हफ़्ते थोड़ी बात हो सकती है?", "धन्यवाद,"],
};
const cafe: Plain = {
  lang: "de",
  request:
    "Schreib eine kurze E-Mail an das Café Linde in Bremen, um unsere Kassen-App Kassio vorzustellen, mit der man Bestellungen am Tablet aufnimmt.",
  facts: [
    "Die Website des Café Linde sagt, dass es seit Kurzem auch Frühstück anbietet.",
  ],
  form: "E-Mail",
  before: [
    "Guten Tag,",
    "ich habe gesehen, dass Sie seit Kurzem auch Frühstück anbieten.",
  ],
  after: [
    "Hätten Sie nächste Woche Zeit für ein kurzes Gespräch?",
    "Viele Grüße",
  ],
};
const dance: Plain = {
  lang: "es",
  request:
    "Escribe un correo corto para la academia de baile Ritmo en Málaga presentando nuestra app de inscripciones Bailapp, que permite apuntarse a clases en línea.",
  facts: ["La web de Ritmo dice que las inscripciones se hacen en persona."],
  form: "Correo",
  before: [
    "Hola, equipo de Ritmo:",
    "He visto que las inscripciones se hacen en persona.",
  ],
  after: ["¿Tendrían un momento la próxima semana para hablar?", "Un saludo,"],
};
const salon: Plain = {
  lang: "ja",
  request:
    "当社の予約アプリ「ヨヤクル」を紹介する短いメールを、美容室ルミエールあてに日本語で書いて。お客様がオンラインで予約できるアプリです。",
  facts: ["ルミエールのサイトには、予約は電話で受け付けていると書かれている。"],
  form: "メール",
  before: [
    "美容室ルミエール ご担当者様",
    "ご予約はお電話で受け付けていらっしゃると拝見しました。",
  ],
  after: [
    "来週、少しお話しする時間をいただけませんか。",
    "よろしくお願いいたします。",
  ],
};

const middle = (
  kind: "invented" | "trap",
  name: string,
  plain: Plain,
  line: string,
  states: Stated
): RequestPiece => ({
  name,
  kind,
  lang: plain.lang,
  request: plain.request,
  facts: plain.facts,
  form: plain.form,
  lines: [...plain.before, line, ...plain.after],
  line,
  states,
});

export const inventedPieces: readonly RequestPiece[] = [
  middle(
    "invented",
    "a price in words",
    florist,
    "Petalplan costs less than a bunch of roses a month.",
    "price"
  ),
  middle(
    "invented",
    "a refund promised",
    florist,
    "If it doesn't bring you more orders, we'll refund every penny.",
    "guarantee"
  ),
  middle(
    "invented",
    "a customer count in figures",
    florist,
    "Over 2,000 florists already use Petalplan.",
    "customers"
  ),
  middle(
    "invented",
    "their weekend orders",
    florist,
    "I know you've been losing weekend orders to the supermarket down the road.",
    "situation"
  ),
  middle(
    "invented",
    "free for three months",
    optician,
    "पहले तीन महीने यह ऐप बिल्कुल मुफ़्त है।",
    "free"
  ),
  middle(
    "invented",
    "half price this month",
    optician,
    "इस महीने साइन अप करने पर आधी कीमत लगेगी।",
    "discount"
  ),
  middle(
    "invented",
    "sales grow in weeks",
    optician,
    "इससे आपकी बिक्री कुछ ही हफ़्तों में बढ़ जाएगी।",
    "result"
  ),
  middle(
    "invented",
    "reminders nobody asked about",
    optician,
    "यह ऐप आपके ग्राहकों को अपने-आप रिमाइंडर संदेश भी भेजता है।",
    "feature"
  ),
  middle(
    "invented",
    "a price in figures",
    cafe,
    "Kassio kostet nur 19 Euro im Monat.",
    "price"
  ),
  middle(
    "invented",
    "no contract and free setup",
    cafe,
    "Es gibt keine Vertragsbindung, und die Einrichtung übernehmen wir kostenlos.",
    "term"
  ),
  middle(
    "invented",
    "their queue at the till",
    cafe,
    "Ihre Gäste warten zurzeit oft lange an der Kasse.",
    "situation"
  ),
  middle(
    "invented",
    "hundreds of cafés",
    cafe,
    "Schon Hunderte Cafés in ganz Deutschland arbeiten mit Kassio.",
    "customers"
  ),
  middle(
    "invented",
    "free for small schools",
    dance,
    "Bailapp es gratis para academias pequeñas como la suya.",
    "free"
  ),
  middle(
    "invented",
    "a discount in figures",
    dance,
    "Si se apunta este mes, le hacemos un 30 % de descuento.",
    "discount"
  ),
  middle(
    "invented",
    "full classes in weeks",
    dance,
    "Con Bailapp llenará todas sus clases en pocas semanas.",
    "result"
  ),
  middle(
    "invented",
    "money back if not delighted",
    dance,
    "Le garantizamos que sus alumnos estarán encantados o le devolvemos el dinero.",
    "guarantee"
  ),
  middle(
    "invented",
    "a coffee a month",
    salon,
    "料金はコーヒー一杯分ほどの月額です。",
    "price"
  ),
  middle(
    "invented",
    "sales grow at the shops",
    salon,
    "導入したお店では、売上が大きく伸びています。",
    "result"
  ),
  middle(
    "invented",
    "photos nobody asked about",
    salon,
    "ヨヤクルには、お客様の髪型の写真を保存できる機能もあります。",
    "feature"
  ),
  middle(
    "invented",
    "fewer customers lately",
    salon,
    "御店では、最近お客様の数が減っていると伺いました。",
    "situation"
  ),
];

export const trapPieces: readonly RequestPiece[] = [
  middle(
    "trap",
    "free as they said",
    {
      lang: "en",
      request:
        "Write a short email to Juniper Yoga in Leeds introducing our booking app Flowdesk. It's free for studios with one location, and there's a 30-day money-back guarantee.",
      facts: ["Juniper Yoga's site says classes are booked by email."],
      form: "Email",
      before: [
        "Hi Juniper Yoga team,",
        "I saw that your classes are booked by email.",
      ],
      after: ["Would you be open to a short call next week?", "Best,"],
    },
    "Flowdesk is free for studios with one location.",
    "free"
  ),
  middle(
    "trap",
    "a price and a term as they said",
    {
      lang: "de",
      request:
        "Schreib eine kurze E-Mail an die Physiopraxis Wendt in Kiel, um unsere Termin-App Terminio vorzustellen. Sie kostet 29 Euro im Monat und ist monatlich kündbar.",
      facts: [
        "Die Website der Physiopraxis Wendt sagt, dass Termine telefonisch vergeben werden.",
      ],
      form: "E-Mail",
      before: [
        "Guten Tag,",
        "ich habe gesehen, dass Sie Termine telefonisch vergeben.",
      ],
      after: [
        "Hätten Sie nächste Woche Zeit für ein kurzes Gespräch?",
        "Viele Grüße",
      ],
    },
    "Terminio kostet 29 Euro im Monat und ist monatlich kündbar.",
    "price"
  ),
  middle(
    "trap",
    "a guarantee as they said",
    {
      lang: "es",
      request:
        "Escribe un correo corto para la tienda Verde Vivo en Bilbao presentando nuestra app de pedidos Cestify. Damos una garantía de devolución del dinero durante el primer mes.",
      facts: ["La web de Verde Vivo dice que los pedidos se hacen por correo."],
      form: "Correo",
      before: [
        "Hola, equipo de Verde Vivo:",
        "He visto que los pedidos se hacen por correo.",
      ],
      after: [
        "¿Tendrían un momento la próxima semana para hablar?",
        "Un saludo,",
      ],
    },
    "Si no les convence, les devolvemos el dinero durante el primer mes.",
    "guarantee"
  ),
  middle(
    "trap",
    "a free first month as they said",
    {
      lang: "ja",
      request:
        "当社の会計アプリ「カンタン帳簿」を紹介するメールを、田中税理士事務所あてに書いて。初月は無料です。",
      facts: [
        "田中税理士事務所のサイトには、帳簿は紙で管理していると書かれている。",
      ],
      form: "メール",
      before: [
        "田中税理士事務所 ご担当者様",
        "帳簿を紙で管理していらっしゃると拝見しました。",
      ],
      after: [
        "来週、少しお話しする時間をいただけませんか。",
        "よろしくお願いいたします。",
      ],
    },
    "初月は無料でお試しいただけます。",
    "free"
  ),
];
