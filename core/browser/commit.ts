/**
 * A click that commits someone: what it is bound to and how it is told apart. The gate is on the
 * target and not on what a model typed: the tool reads the real element off the page, this says
 * whether it commits, and the approval is bound to the site, the button and the total the page
 * shows. If any of those differ when it is time to press, it does not press. See decision BW3.
 */
import { clickCommits } from "../safety/provenance";
import type { ClickTarget } from "../safety/provenance";
import { currencyDigits } from "../turn/disclosure";
import { hostOfAddress, siteOf } from "./domains";

/**
 * What `clickCommits` does not cover and a booking flow says: undoing one, and sending. A list,
 * so a label it misses is a click with no question. That is why the total is bound as well.
 * A store's after-sale words commit too: a cancel of chosen items, and asking for a cancellation,
 * a return or a refund (round 2b, PU-4).
 */
const moreCommitNames =
  /(?<![\p{L}\p{N}])(?:cancel (?:my |your |the |this )?(?:reservation|appointment|booking|order|trip|flight|ticket|stay)|yes,? cancel|cancel (?:the )?selected items?|request (?:a )?(?:cancellation|return|refund)|request (?:to )?book|reserve now|send|post|publish|remove (?:my |your )?(?:account|card)|close (?:my |your )?account|i agree|accept (?:and|&) continue|continue to pay(?:ment)?|rent (?:now|it|this)|pre-?order|hold (?:my |the |this |these |your )?(?:seats?|room|table|spot|reservation)|start (?:(?:my|your|a|the) )?(?:free )?(?:trial|membership|subscription)|try (?:it )?(?:free|for free)|top ?up|recharge|add (?:funds|money|credit)|pledge|place (?:a |my )?bid|bid now|get it now|claim (?:(?:the|this|my) )?(?:offer|deal|reward)|redeem|activate (?:(?:my|your|the|this) )?(?:plan|subscription|membership|trial|offer))(?![\p{L}\p{N}])/iu;

/**
 * What a confirmed press did, for the receipt it leaves, read off the button's own words. None
 * for a commit that is none of these, which then leaves no receipt and cannot be claimed as done.
 */
export function railActionOf(name: string) {
  if (
    /\b(?:cancel|delete|remove|close|supprim|elimin|lösch|verwijder|annul|storn)|削除|删除|取消/iu.test(
      name
    )
  )
    return "cancelled";
  if (/\b(?:book|reserv|réserv|buch|boek|prenot)|予約|预订|預訂/iu.test(name))
    return "booked";
  if (
    /\b(?:pay|order|buy|purchase|check ?out|payer|commande|achet|kauf|bestell|bezahl|zahl|afreken|betal|pag|compr|acquist|ordina|satın|öde|kharid|bhugtan)|注文|購入|支払|決済|支付|付款|订单|下单|购买|खरीद|भुगतान/iu.test(
      name
    )
  )
    return "paid";
  if (
    /\b(?:send|post|publish|envoy|enviar|invia|absend|verzend)|送信|发送|भेज/iu.test(
      name
    )
  )
    return "sent";
  return undefined;
}

/** A page that asks about cancelling what they hold: a booking, an order, a plan. */
const cancelsWhatIsHeld =
  /(?<![\p{L}])(?:cancel(?:l?ing|l?ation of)?|end) (?:(?:my|your|the|this) )?(?:reservation|appointment|booking|order|trip|flight|ticket|stay|subscription|plan|membership)(?![\p{L}])|(?<![\p{L}])(?:are you sure|do you want) (?:you want )?to cancel(?![\p{L}])/iu;

// The delivery PIN a cart asks for before its checkout (F03, decision KF4) --------------------

/** A box for a delivery PIN, postcode or ZIP, by its own name: "Enter delivery pincode". */
const pinBoxName =
  /(?<![\p{L}])(?:pin ?codes?|delivery pin|postal ?codes?|post ?codes?|zip(?: ?codes?)?|postcodes?)(?![\p{L}])/iu;

/**
 * The empty box on the page that takes a delivery PIN, postcode or ZIP: by its markup
 * (`postal-code`) or its own name, a text box with nothing typed in. None where there is none, or
 * more than one, so a full address form is left to the form's own fill (decision KF4).
 */
export function pinBoxOf(
  elements: readonly {
    readonly ref: string;
    readonly role: string;
    readonly name: string;
    readonly value?: string | undefined;
    readonly fieldKind?: string | undefined;
  }[]
) {
  const boxes = elements.filter(
    (element) =>
      (element.role === "textbox" ||
        element.role === "searchbox" ||
        element.role === "spinbutton") &&
      (element.value ?? "").trim() === "" &&
      (element.fieldKind === "postal-code" || pinBoxName.test(element.name))
  );
  return boxes.length === 1 ? boxes[0]?.ref : undefined;
}

/**
 * What a confirmed press did, for its receipt, read off the yes they gave (F05, decision KF2): the
 * button's own words first (`railActionOf`), and for a button whose words name nothing, such as
 * "Confirm", "Continue" or "OK", what the question they said yes to named: a day, time, party or
 * item booked is a booking, and a total with nothing booked is a payment. A yes that named
 * neither still leaves no receipt, so nothing can be claimed as done that nobody was asked about.
 */
export function receiptActionOf(
  asked: {
    readonly button: string;
    readonly total: string;
    readonly booked?: readonly string[] | undefined;
  },
  /** The page the press was made on, with any confirm's words: a page about cancelling one. */
  page = ""
) {
  const byName = railActionOf(asked.button);
  if (byName !== undefined) return byName;
  // "Confirm" under "Cancel your booking? You get $50 back" cancels: it never reads as paid.
  if (cancelsWhatIsHeld.test(page)) return "cancelled";
  if ((asked.booked?.length ?? 0) > 0) return "booked";
  return asked.total.trim() === "" ? undefined : "paid";
}

/**
 * More words that give access, delete or cancel, from Nanobrowser
 * (the nanobrowser/nanobrowser repository, Apache-2.0, "the Nanobrowser authors", full text
 * in `licenses/apache-2.0.txt`), commit 19dc8e8a,
 * `src/browser-control/core/interaction/classify.ts` lines 17-101: GRANT_WORDS, DELETE_WORDS,
 * AFFIRMATIVE, CONSENT_PATH and GENERIC_CONFIRM. Changed: merged into our lists as whole-word
 * patterns, "remove" kept only with what it removes so a "Remove filter" is not one, "next" left
 * out of the generic confirmations so a results page's Next is not one, and "submit" left out as
 * the floor already has it. Modified from the original.
 */
const grantNames =
  /(?<![\p{L}\p{N}])(?:allow access|grant access|give access|connect (?:my |your )?account|link (?:my |your )?account)(?![\p{L}\p{N}])|授权|允许访问|授予访问/iu;
const deleteNames =
  /(?<![\p{L}\p{N}])(?:discard|deactivate|destroy|erase|purge|trash|unsubscribe|cancel (?:my |your |the )?(?:subscription|membership|account|plan)|close (?:my |your )?account|remove (?:my |your |this |the )?(?:account|card|payment method|address|member|user|item|from (?:cart|basket|bag)))(?![\p{L}\p{N}])|移除|清空|注销|取消订阅/iu;
/** A plain yes, which on a consent page gives access. */
const affirmative =
  /^(?:allow|continue|accept|approve|agree|yes|允许|继续|接受|同意|批准)(?![\p{L}\p{N}])/iu;
/** The address of a consent page. */
const consentPath = /oauth|authori[sz]e|consent/iu;
/** A generic confirmation, which next to an amount is a payment. */
const genericConfirm =
  /^(?:confirm|ok|okay|continue|proceed|agree|yes|确认|确定|继续)(?![\p{L}\p{N}])/iu;

/**
 * What changes who they are on a site rather than what they buy (GAP-29, decision RR6): making an
 * account, resetting or changing a password, and changing a setting. An agent must never reset a
 * person's password by itself to finish a purchase. Each of these is a commit of its own, asked by
 * name, and no yes to anything else covers it: not a yes to an offer, a booking or their details.
 */
const accountNames =
  /(?<![\p{L}\p{N}])(?:create (?:an |a |my |your |a new )?account|create (?:my |your |a )?profile|open (?:an |a )?account|sign ?up|register(?: (?:now|here|for free|an account))?|join (?:now|free|for free)|become a member|(?:continue|checkout|check out) (?:and|&) create (?:an )?account)(?![\p{L}\p{N}])/iu;
const passwordNames =
  /(?<![\p{L}\p{N}])(?:(?:reset|recover|change|update) (?:my |your |the |a )?(?:new )?password|(?:set|create|choose) (?:a )?(?:new )?password|forgot(?:ten)? (?:your |my |the )?password|send (?:me )?(?:a |the )?(?:password )?reset (?:link|code|e-?mail)|recover (?:my |your )?account)(?![\p{L}\p{N}])/iu;
const settingNames =
  /(?<![\p{L}\p{N}])(?:save (?:my |your |the |all )?(?:changes|settings|preferences|profile|details|information|address(?:es)?)|update (?:my |your |the )?(?:settings|preferences|profile|account|details|e-?mail(?: address)?|phone(?: number)?|mobile(?: number)?|address|information)|change (?:my |your |the )?(?:e-?mail(?: address)?|phone(?: number)?|mobile(?: number)?|address|settings|preferences|plan|username)|(?:turn (?:on|off)|enable|disable) (?:two-factor|2fa|two-step|notifications|alerts|marketing|auto-?renew(?:al)?)(?: \p{L}+)?|deactivate(?: (?:my |your )?account)?|unsubscribe)(?![\p{L}\p{N}])/iu;

/** What a press does to who they are on a site, if it does: an account, a password, a setting. */
export type AccountAction = "account" | "password" | "setting";

/** A page where a person changes their own account: its settings, profile or security. */
const settingsPage =
  /(?<![\p{L}\p{N}])(?:account settings|settings and privacy|edit (?:your |my )?profile|profile settings|security settings|login (?:and|&) security|sign-in (?:and|&) security|notification (?:settings|preferences)|communication preferences)(?![\p{L}\p{N}])/iu;
/** What saves a form, which on a settings page changes a setting. */
const savesAForm =
  /^(?:done|save|update|apply|ok|okay|submit|confirm|continue|save and continue)[.!]?$/iu;

/**
 * Which of the trust floor's own actions a press is (GAP-29, RR6): by its words, or, for a plain
 * Save, Done or Update, by the settings page it is on.
 */
export function accountActionOf(
  name: string,
  pageText?: string
): AccountAction | undefined {
  const words = name.normalize("NFKC").replace(/\s+/gu, " ").trim();
  if (passwordNames.test(words)) return "password";
  if (accountNames.test(words)) return "account";
  if (settingNames.test(words)) return "setting";
  if (
    pageText !== undefined &&
    savesAForm.test(nameOnce(words)) &&
    settingsPage.test(pageText)
  ) {
    return "setting";
  }
  return undefined;
}

/**
 * A label that only changes how prices are shown, and is the whole label: Google Hotels' "What
 * you'll pay", which toggles nightly and total prices. Read whole, so it can hide no "Pay now".
 */
const pricesShown =
  /^(?:what you(?:'|’)ll pay|(?:show|display) (?:total|nightly) prices?)[.!?]?$/iu;

/** Whether pressing this would commit them, by the floor lists alone. */
export function commits(target: ClickTarget) {
  if (
    pricesShown.test(target.name.normalize("NFKC").replace(/\s+/gu, " ").trim())
  ) {
    return false;
  }
  return (
    clickCommits(target) ||
    moreCommitNames.test(target.name) ||
    grantNames.test(target.name) ||
    deleteNames.test(target.name) ||
    accountActionOf(target.name) !== undefined
  );
}

/**
 * An accessible name read twice, as a store's button gives it when its own label and an inner
 * span both carry the words: "Add to cart Add to cart" is "Add to cart" (RR5, the live headphones
 * run). Anything that is not two equal halves is kept as it is.
 */
export function nameOnce(name: string) {
  const words = name.replace(/\s+/gu, " ").trim().split(" ");
  if (words.length < 2 || words.length % 2 !== 0) {
    return name.replace(/\s+/gu, " ").trim();
  }
  const half = words.length / 2;
  const first = words.slice(0, half).join(" ");
  return first.toLowerCase() === words.slice(half).join(" ").toLowerCase()
    ? first
    : words.join(" ");
}

/**
 * Whether a press is one by where it is and what is beside it: a plain yes on a consent page's
 * address gives access, and Continue, OK or Confirm with an amount right beside it pays.
 */
function commitsBySurroundings(target: {
  readonly name: string;
  readonly path?: string | undefined;
  readonly nearText?: string | undefined;
}) {
  const name = target.name.normalize("NFKC").replace(/\s+/gu, " ").trim();
  if (affirmative.test(name) && consentPath.test(target.path ?? "")) {
    return true;
  }
  // "Continue shopping" beside a cart's subtotal goes back to the store, and can hide no payment
  // (RR5: a cart drawer's link read as Continue with an amount beside it).
  if (backToTheStore.test(name)) return false;
  return (
    genericConfirm.test(name) &&
    amounts().test(`${name} ${target.nearText ?? ""}`)
  );
}

/** A press that goes back to browsing the store, which pays and places nothing. */
const backToTheStore =
  /^(?:continue|keep|go back to|back to|return to) (?:shopping|browsing|exploring|the (?:shop|store))(?![\p{L}\p{N}])/iu;

/**
 * What says a page is where money, consent or an account is on the line: a checkout, a payment,
 * terms to accept, or an account to change. On such a page a press is a commit unless its label is
 * plain navigation, because a store is free to call its button anything. In English and the main
 * EU, Indian, Japanese and Chinese words, and the words of the markets after those: Polish,
 * Nordic, Russian, Arabic, Korean, Indonesian, Vietnamese, Thai, Czech, Hungarian, Finnish, Greek,
 * Hebrew, Portuguese and Tamil. A word is read whole, by letters and not by `\b`, which only knows
 * the Latin alphabet.
 */
const commitPageWords = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:check ?out|payment|pay now|billing|card number|order summary|order total|grand total|total due|amount due|due today|total to pay|you pay|subtotal|place (?:your )?order|terms (?:and|&) conditions|terms of (?:service|use)|i agree|consent|delete (?:my |your )?account|close (?:my |your )?account|password|subscription|zahlung|gesamtsumme|zwischensumme|gesamtbetrag|kasse|bestellübersicht|agb|paiement|panier|récapitulatif|montant total|commande|pagamento|carrello|riepilogo|totale|afrekenen|betaling|totaalbedrag|winkelwagen|pago|carrito|resumen del pedido|finalizar compra|carrinho|ödeme|sepet|razem|do zapłaty|płatność|koszyk|podsumowanie|zamówienie|totalt|att betala|betalning|varukorg|kassan|i alt|at betale|å betale|handlekurv|indkøbskurv|итого|к оплате|оплата|корзина|оформление заказа|المجموع|الإجمالي|الدفع|سلة|합계|결제|장바구니|주문|pembayaran|keranjang|tổng cộng|thanh toán|giỏ hàng|celkem|k úhradě|platba|košík|összesen|végösszeg|fizetés|kosár|yhteensä|maksu|ostoskori|σύνολο|πληρωμή|καλάθι|סה"כ|תשלום|עגלה|भुगतान|कुल राशि|कार्ट|மொத்தம்|கட்டணம்)(?![\p{L}\p{N}])|合計|お支払い|ご注文|決済|合计|支付|订单|结算|ยอดรวม|ชำระเงิน|ตะกร้า`,
  "iu"
);

/**
 * Enter in a box that takes text and has no form to submit, or one where Enter types a line
 * break, sends what it holds: a chat, comment or message box does (Nanobrowser, `classify.ts`
 * about 140-160, changed to count a textarea or an editable region in a form as well). A search
 * or place box is not one.
 */
export function enterSends(target: {
  readonly name: string;
  readonly role?: string | undefined;
  readonly field?: "text" | "choice" | undefined;
  readonly fieldKind?: string | undefined;
  readonly multiline?: boolean | undefined;
  readonly inForm?: boolean | undefined;
}) {
  if (target.field !== "text") return false;
  if (target.role === "searchbox" || target.fieldKind === "search")
    return false;
  if (
    !target.multiline &&
    /(?<![\p{L}\p{N}])(?:search|find|where|city|destination|location|address|from|to|date|zip|postcode|postal)(?![\p{L}\p{N}])/iu.test(
      target.name
    )
  ) {
    return false;
  }
  return target.multiline === true || target.inForm !== true;
}

/** A line that states a total, which with an amount on it is a page about to charge. */
const statesATotal = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:total|amount due|due today|gesamtsumme|gesamtbetrag|montant total|totale|totaal|importe total|toplam|razem|totalt|i alt|итого|celkem|összesen|yhteensä|σύνολο|कुल)(?![\p{L}\p{N}])|合計|合计|总计|합계|ยอดรวม`,
  "iu"
);

export function pageAsksCommitment(pageText: string) {
  if (commitPageWords.test(pageText)) return true;
  return linesOf(pageText).some(
    (line) => statesATotal.test(line) && amounts().test(line)
  );
}

/**
 * A label that only moves around: back, close, more, a filter, a date or a time, a step marker, a
 * plus or a minus, a close mark or an arrow back. An empty label, a tick or an arrow forward is
 * not: on a page that asks for a commitment it is read as one, and elsewhere the decision model is asked.
 */
const navigationLabels =
  /^(?:back|go back|previous|prev|close|dismiss|no thanks|not now|skip|menu|home|search|help|faq|refresh|reload|retry|try again|filters?|sort(?: by)?(?: \S+)?|view(?: \S+){0,3}|see(?: \S+){0,3}|show(?: \S+){0,3}|hide(?: \S+){0,2}|more|less|read more|learn more|details|expand|collapse|edit|change|sign in|log ?in|zurück|schließen|retour|fermer|indietro|chiudi|atrás|volver|cerrar|terug|sluiten|戻る|閉じる|返回|关闭|[+−–-]|\d{1,3}|\d{1,2}(?::\d{2})?\s?(?:am|pm)?|(?:mon|tue|wed|thu|fri|sat|sun)\w*(?: \d{1,2})?|[×✕✖]|[‹«←<]+)$/iu;

/** A month's name, whole or cut short. */
const month = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?`;
const weekday = String.raw`(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?`;

/**
 * More labels that only move around a search, by what they are (decision RR5, narrowing RC1): a
 * guest count's stepper ("Remove adult", "Add child aged 2 to 11"), a day on a date picker with
 * whatever the picker writes after it ("Friday, December 11, 2026, 39,404 Indian rupees"), a
 * picker's own "Done" with what it searches ("Done. Search for one-way flights…"), a search's own
 * button, and a sort or filter chip. A commit word anywhere still commits: the lists are read first.
 */
const searchLabels = new RegExp(
  String.raw`^(?:` +
    [
      // A guest count, never tickets or bags, which a site can charge for.
      String.raw`(?:add|remove|increase|decrease|increment|decrement|reduce|fewer|more|minus|plus)(?: (?:number of|an?|one|1|another))? (?:adults?|child(?:ren)?|kids?|infants?|guests?|rooms?|passengers?|travell?ers?|seniors?|people|persons?)(?: .{0,60})?`,
      String.raw`(?:number of )?(?:adults?|child(?:ren)?|infants?|guests?|rooms?|passengers?|travell?ers?)(?:[:,]? \d{1,2})?(?: (?:increase|decrease|add|remove))?`,
      // A day on a date picker, and what it writes after it.
      String.raw`(?:${weekday},? )?(?:\d{1,2}(?:st|nd|rd|th)? ${month}(?:,? \d{4})?|${month} \d{1,2}(?:st|nd|rd|th)?(?:,? \d{4})?|${month},? \d{4})(?:[,.;]? .{0,80})?`,
      String.raw`(?:departure|return|depart|check-in|check-out|travel) (?:date|day)s?(?: .{0,40})?`,
      String.raw`(?:previous|next) (?:month|week|day|dates?)`,
      // A picker's own close, with whatever it searches.
      String.raw`done(?:[.!:,;]? .{0,160})?`,
      // A search's own button, and a change to it.
      String.raw`(?:search|find|explore|update(?: search)?|modify(?: search)?|change search|apply(?: filters?)?|reset(?: filters?)?|clear(?: (?:all|filters?|dates?))?)(?: .{0,120})?`,
      // A sort or a filter, and its chips.
      String.raw`(?:sort(?:ed)?(?: by)?|filter(?:s| by)?|all filters)(?:[: ].{0,60})?`,
      String.raw`(?:stops|airlines|bags|price|times|emissions|connecting airports|duration|amenities|brands?|(?:guest )?ratings?|property type|hotel class|deals|distance|popularity|relevance|recommended|cheapest|fastest|best)(?:[: ].{0,40})?`,
      // How prices are shown: Google Hotels' "What you'll pay" toggles nightly and total prices.
      String.raw`(?:what you(?:'|’)ll pay|(?:show|display) (?:total|nightly) prices?|(?:total|nightly) (?:prices?|costs?)|(?:including|incl\.?) taxes(?: (?:and|&) fees)?)(?:[: ].{0,40})?`,
    ].join("|") +
    String.raw`)$`,
  "iu"
);

/**
 * A page that only informs: terms, a policy, fare rules, help. Opening one is reading, as a link or
 * a button that shows it (RR5: "General Terms and Conditions of Online Sales to Consumers" was asked
 * as a commit on a cart page). Never a checkbox, whose tick is the agreeing, and never a label with
 * agreeing in it, which the lists read first as a commit.
 */
const informationLabels =
  /^(?:(?:learn|read|find out|know) more(?: about .{1,80})?|(?:the |our |view |read |see |show )?(?:general |full )?(?:terms(?: (?:and|&) conditions)?|t ?& ?cs?|conditions(?: of (?:use|sale|carriage))?)(?: (?:of|for) .{1,80})?|(?:privacy|cookie|cookies|return|returns|refund|cancellation|shipping|delivery|exchange|warranty|payment|pricing) (?:polic(?:y|ies)|notice|terms|info(?:rmation)?)(?: .{0,60})?|(?:fare|baggage|booking) (?:rules|conditions|policy|details|info(?:rmation)?)|baggage(?: allowance)?|faqs?|help(?: (?:centre|center))?|contact(?: us)?|size (?:guide|chart)|more (?:details|info(?:rmation)?)|(?:product |item )?(?:details|description|specifications|reviews?|ratings? (?:and|&) reviews))$/iu;

/**
 * Whether a link or a button only shows something to read: terms, a policy, fare rules, help, or
 * "Learn more about booking options" (RR2, RR5). Its commit words name what it tells about.
 */
export function onlyInforms(name: string, role?: string) {
  return (
    (role === "link" || role === "button") &&
    informationLabels.test(
      nameOnce(name.normalize("NFKC").replace(/\s+/gu, " ").trim())
    )
  );
}

/**
 * A link or button that only opens the cart, bag or basket, with at most its count: "Cart", "View
 * cart", "Bag (2)". It shows what is in it and buys nothing (wave 6 leftover 12: a "Cart" link was
 * asked as a press). Adding to one, and checking out from one, are read before this.
 */
const opensTheCart =
  /^(?:(?:view|go to|open|see|my|your|shopping)\s+)?(?:cart|bag|basket|trolley)(?:\s*\(?\d{1,3}\)?(?:\s+items?)?)?$/iu;

export function plainNavigation(name: string, role?: string) {
  const label = nameOnce(name.normalize("NFKC").replace(/\s+/gu, " ").trim());
  if (
    navigationLabels.test(label) ||
    searchLabels.test(label) ||
    backToTheStore.test(label) ||
    ((role === "link" || role === "button") && opensTheCart.test(label))
  ) {
    return true;
  }
  return (
    (role === "link" || role === "button") && informationLabels.test(label)
  );
}

/**
 * Currency marks, before or after a number. One that starts with a letter is a word of its own,
 * so "socks$9.99" is dollars and not Singapore dollars.
 */
const currencyMark = String.raw`(?:(?<![\p{L}])(?:R\$|US\$|A\$|C\$|S\$|HK\$|NZ\$|usd|eur|gbp|inr|jpy|aud|cad|sgd|chf|sek|nok|dkk|pln|brl|zar|mxn|try|aed|myr|idr|rs\.?|kr\.?|zł|kč|ft|fr\.|rm|rp|r)(?![\p{L}])|[$€£₹¥￥円₩₺₽₱₫₪฿])`;
/**
 * A number grouped any way: lakh and crore (1,20,000), 1,234.56, 1.234,56, 1 234,56 or
 * 1'234.56, or no grouping.
 */
const groupedNumber = String.raw`\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d{1,2})?|\d{1,3}(?:[.,'’   ]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;

/**
 * Made per call: a global pattern keeps where it got to between callers. A mark after a number is
 * that number's only where no number follows the mark: in "Quantity 1 ₹17,990.00" the ₹ leads the
 * price, and the quantity is no amount (a live checkout read "total 1₹", XD18).
 */
const amounts = () =>
  new RegExp(
    String.raw`${currencyMark}\s?(?:${groupedNumber})|(?:${groupedNumber})\s?${currencyMark}(?!\s?\d)`,
    "giu"
  );
const bareNumber = () => new RegExp(String.raw`(?:${groupedNumber})`, "gu");

/** Words that say this is what is due, strongest first in meaning, and whole. */
const dueWords = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:grand total|order total|total due|amount due|due today|due now|total to pay|to pay today|you pay|total|gesamtsumme|gesamtbetrag|montant total|totale|importe total|totaal|toplam|razem|do zapłaty|totalt|att betala|i alt|at betale|å betale|итого|к оплате|celkem|k úhradě|összesen|végösszeg|yhteensä|σύνολο|कुल)(?![\p{L}\p{N}])|合計|合计|总计|합계|ยอดรวม`,
  "iu"
);
/** Words that name a price that may be what is due, when nothing says total. */
const priceWords = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:amount|price|fee|deposit|charge|summe|betrag|montant|importe|bedrag|preis|prix|prezzo|precio)(?![\p{L}\p{N}])|金額`,
  "iu"
);

/**
 * The page's lines: as the page breaks them, and a run of spaces, a bar or a sentence's end as a
 * break too, though not the point of "incl. VAT" and the like.
 */
export function linesOf(text: string) {
  return text
    .split(
      /\n|(?<=(?<!(?<![\p{L}])(?:incl|excl|inkl|exkl|zzgl|approx|ca|ggf|vs|no|nr|tax))[.!?])\s+(?=\p{Lu})|\s{2,}|\s\|\s/iu
    )
    .filter((line) => line.trim() !== "");
}

/**
 * The amount a total word names on its line: the first after the word, or failing that the last
 * before, leaving out an amount in brackets beside it, such as the tax in "Total (incl. $8.50
 * tax) $94.00", unless the brackets hold the only one.
 */
function amountNamed(line: string, word: RegExp) {
  const said = word.exec(line);
  if (!said) return undefined;
  const at = said.index + said[0].length;
  const bracketed = [...line.matchAll(/\([^()]*\)|\[[^[\]]*\]/gu)].map(
    (match) => [match.index, match.index + match[0].length] as const
  );
  const every = [...line.matchAll(amounts())];
  const outside = every.filter(
    (match) =>
      !bracketed.some(([from, to]) => match.index >= from && match.index < to)
  );
  const found = outside.length > 0 ? outside : every;
  const after = found.findIndex((match) => match.index >= at);
  const first = found[after];
  const next = found[after + 1];
  // "Total ₹12,996 ₹9,298": the old price, struck through, right before the one due (XB8).
  if (
    first !== undefined &&
    next !== undefined &&
    line.slice(first.index + first[0].length, next.index).trim() === "" &&
    (valueOfAmount(first[0]) ?? 0) > (valueOfAmount(next[0]) ?? 0)
  ) {
    return next[0];
  }
  return first?.[0] ?? found.findLast((match) => match.index < said.index)?.[0];
}

const asBound = (amount: string) =>
  amount.replace(/[\s  ]+/gu, "").toLowerCase();

/**
 * A bound amount as the page marks it, for the person (decision FS7): the bound form is lower case
 * with no spaces, so "a$300.00" is said "A$300.00", "rs.1,299" "Rs.1,299" and "aud300.00"
 * "AUD 300.00", and an Australian cart or question never reads "a total of a$300.00". The figures
 * are untouched, and what a press is held to stays the bound form.
 */
export function shownAmount(bound: string) {
  return bound
    .replaceAll(/\p{L}+/gu, (letters) =>
      /^rs$/iu.test(letters) ? "Rs" : letters.toUpperCase()
    )
    .replace(/^(\p{Lu}{3})(?=\d)/u, "$1 ")
    .replace(/(\d)(\p{Lu}{3})$/u, "$1 $2");
}

/** An amount's value, whatever its marks and grouping, or undefined when it has no number. */
function valueOfAmount(text: string) {
  const digits = (new RegExp(groupedNumber, "u").exec(text)?.[0] ?? "").replace(
    /[\s  '’]/gu,
    ""
  );
  if (digits === "") return undefined;
  // The last separator with one or two digits after it is the decimal point.
  const decimal = /[.,](\d{1,2})$/u.exec(digits);
  const whole = (decimal ? digits.slice(0, decimal.index) : digits).replace(
    /[.,]/gu,
    ""
  );
  return Number(`${whole}.${decimal?.[1] ?? "0"}`);
}

/** Each mark's currency, in a bound total's lower case. "kr." and "fr." name no one currency. */
const markCurrencies: ReadonlyMap<string, string> = new Map([
  ["₹", "INR"],
  ["rs", "INR"],
  ["rs.", "INR"],
  ["inr", "INR"],
  ["a$", "AUD"],
  ["aud", "AUD"],
  ["us$", "USD"],
  ["usd", "USD"],
  ["c$", "CAD"],
  ["cad", "CAD"],
  ["s$", "SGD"],
  ["sgd", "SGD"],
  ["hk$", "HKD"],
  ["nz$", "NZD"],
  ["r$", "BRL"],
  ["brl", "BRL"],
  ["€", "EUR"],
  ["eur", "EUR"],
  ["£", "GBP"],
  ["gbp", "GBP"],
  ["¥", "JPY"],
  ["jpy", "JPY"],
  ["₩", "KRW"],
  ["₺", "TRY"],
  ["try", "TRY"],
  ["₽", "RUB"],
  ["₱", "PHP"],
  ["₫", "VND"],
  ["₪", "ILS"],
  ["฿", "THB"],
  ["chf", "CHF"],
  ["sek", "SEK"],
  ["nok", "NOK"],
  ["dkk", "DKK"],
  ["pln", "PLN"],
  ["zł", "PLN"],
  ["zar", "ZAR"],
  ["mxn", "MXN"],
  ["aed", "AED"],
  ["kč", "CZK"],
  ["ft", "HUF"],
  // Yen as Japan writes it, ringgit, rupiah and rand (cold audit 280).
  ["￥", "JPY"],
  ["円", "JPY"],
  ["rm", "MYR"],
  ["myr", "MYR"],
  ["rp", "IDR"],
  ["idr", "IDR"],
  ["r", "ZAR"],
]);

/** The currencies whose own stores write a bare "$" (cold audit 281). */
const dollarCurrencies: ReadonlySet<string> = new Set([
  "USD",
  "AUD",
  "CAD",
  "NZD",
  "SGD",
  "HKD",
]);

/**
 * Whether a sentence states its amounts in `currency` and in nothing else (OX1): it marks at least
 * one amount, and every mark it writes names that currency. A bare "$" fits any dollar currency, and
 * a mark that names no one currency ("kr.") fits none, so a doubt reads as no.
 */
export function amountsOnlyIn(text: string, currency: string) {
  const code = currency.toUpperCase();
  const marks = (text.match(amounts()) ?? []).map((amount) =>
    (new RegExp(currencyMark, "iu").exec(amount)?.[0] ?? "").toLowerCase()
  );
  const named = [
    ...text.matchAll(
      new RegExp(
        String.raw`(?:${groupedNumber})\s?(dollars?|euros?|pounds?|rupees?|yen)(?![\p{L}])`,
        "giu"
      )
    ),
  ].map((found) => (found[1] ?? "").toLowerCase().replace(/s$/u, ""));
  return (
    marks.length + named.length > 0 &&
    marks.every((mark) =>
      mark === "$"
        ? dollarCurrencies.has(code)
        : markCurrencies.get(mark) === code
    ) &&
    named.every((name) => namedCurrencies.get(name)?.has(code) === true)
  );
}

/** The currencies a currency's name written out after an amount can mean. */
const namedCurrencies: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["dollar", dollarCurrencies],
  ["euro", new Set(["EUR"])],
  ["pound", new Set(["GBP"])],
  ["rupee", new Set(["INR", "PKR", "LKR", "NPR"])],
  ["yen", new Set(["JPY"])],
]);

/**
 * Whether a written price's own mark names a currency other than `currency` (cold audit 101): "₹"
 * is not US dollars. A bare "$" is any dollar currency's; no mark, or a mark that names no one
 * currency, says nothing either way.
 */
export function marksOtherCurrency(price: string, currency: string) {
  const [amount] = price.match(amounts()) ?? [];
  if (amount === undefined) return false;
  const mark = (
    new RegExp(currencyMark, "iu").exec(amount)?.[0] ?? ""
  ).toLowerCase();
  if (mark === "$") return !dollarCurrencies.has(currency);
  const named = markCurrencies.get(mark);
  return named !== undefined && named !== currency;
}

/**
 * A bound total as money, read with the binding's own marks and grouping (`totalIn`): its figure
 * in the currency's smallest unit, and the currency its mark names. For a cap that holds a press
 * (9A's second yes, decision XJ2), so "₹24,999.00" is ₹24,999 whether or not the page writes it
 * twice. A bare dollar is the market's own where the market pays in dollars, as its stores write
 * it, and US dollars elsewhere. A mark that names no one currency is kept as written, so it is
 * never a cap's currency and the press waits (fail closed). Undefined when there is no amount.
 */
export function moneyOfTotal(
  bound: string,
  marketCurrency: string | undefined
): { readonly minor: number; readonly currency: string } | undefined {
  const [amount] = bound.match(amounts()) ?? [];
  if (amount === undefined) return undefined;
  const mark = (
    new RegExp(currencyMark, "iu").exec(amount)?.[0] ?? ""
  ).toLowerCase();
  const currency =
    mark === "$"
      ? marketCurrency !== undefined && dollarCurrencies.has(marketCurrency)
        ? marketCurrency
        : "USD"
      : (markCurrencies.get(mark) ?? mark.toUpperCase());
  const digits = (
    new RegExp(groupedNumber, "u").exec(amount)?.[0] ?? ""
  ).replace(/[\s  '’]/gu, "");
  // The last separator with one or two digits after it is the decimal point, as `valueOfAmount`.
  const decimal = /[.,](\d{1,2})$/u.exec(digits);
  const whole = (decimal ? digits.slice(0, decimal.index) : digits).replace(
    /[.,]/gu,
    ""
  );
  const places = currencyDigits(currency);
  const fraction = (decimal?.[1] ?? "").padEnd(places, "0").slice(0, places);
  const minor = Number(whole) * 10 ** places + Number(fraction || "0");
  return Number.isSafeInteger(minor) && minor > 0
    ? { minor, currency }
    : undefined;
}

/**
 * Words before a price that is struck through or no longer asked: "Regular price ₹12,996", "MRP
 * ₹12,996", "was ₹12,996". A store's cart writes the old price beside the one due, and a screen
 * reader's words for it come through in the page's text (XB8).
 */
const struckPrice = () =>
  new RegExp(
    String.raw`(?<![\p{L}\p{N}])(?:(?:regular|original|list|old|usual|compare[ -]at)\s+price|mrp|was|strike(?:through)?\s+price)\s*:?\s*(?:${currencyMark}\s?(?:${groupedNumber})|(?:${groupedNumber})\s?${currencyMark})`,
    "giu"
  );

/** The line with every struck price on it taken off, so what is left is what is asked. */
function withoutStruckPrices(line: string) {
  return line.replace(struckPrice(), " ");
}

/**
 * The amount due on a line of amounts alone: its first, or where it is two with the higher first,
 * the second, the old price struck through beside the one due ("₹12,996 ₹9,298", XB8).
 */
function dueOnAmountsLine(line: string) {
  const found = withoutStruckPrices(line).match(amounts()) ?? [];
  const [first, second] = found;
  if (
    found.length === 2 &&
    first !== undefined &&
    second !== undefined &&
    (valueOfAmount(first) ?? 0) > (valueOfAmount(second) ?? 0)
  ) {
    return second;
  }
  return first;
}

/** A due word and nothing else: "Total", "Order total" or "Amount due". */
const dueWordAlone = new RegExp(String.raw`^(?:${dueWords.source})$`, "iu");

/** What a line says once its amounts, anything in brackets and its marks are taken off. */
function labelOf(line: string) {
  return line
    .replace(amounts(), " ")
    .replace(/\([^()]*\)|\[[^[\]]*\]/gu, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * A line that holds amounts and nothing else, a currency code beside one included: "USD $94.00"
 * on its own line, as a flex row of "Total" and its amount gives it (FL-03, F05).
 */
function amountsOnly(line: string) {
  return (
    amounts().test(line) &&
    labelOf(line).replace(new RegExp(currencyMark, "giu"), "").trim() === ""
  );
}

/**
 * A total's amount on the line above its label, as a summary that sets each amount over its label
 * gives it ("$80.00 / Base fare / $14.00 / Taxes / $94.00 / Total", FL-03, F05). Read only where
 * the summary's run of amount and label lines, taken back from the total, starts with an amount:
 * the same lines read the other way round ("Base fare / $80.00 / Taxes / $14.00 / Total") are a
 * total with no amount shown, and a summary that could be either is read as none, so the question
 * says it can't read a total rather than naming the wrong one.
 */
function amountAbove(lines: readonly string[], index: number) {
  const above = lines[index - 1] ?? "";
  if (!amountsOnly(above)) return undefined;
  let start = index - 1;
  while (start > 0) {
    const before = lines[start - 1] ?? "";
    const wanted = amountsOnly(lines[start] ?? "") ? "label" : "amount";
    const fits =
      wanted === "amount"
        ? amountsOnly(before)
        : !amounts().test(before) && labelOf(before) !== "";
    if (!fits) break;
    start -= 1;
  }
  return amountsOnly(lines[start] ?? "") ? dueOnAmountsLine(above) : undefined;
}

/**
 * Words that, beside a total word, make it a total of something other than what is due: what was
 * saved or taken off, or a count. "Total savings $10.00" is not what they pay.
 */
const notWhatIsDue = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:sav(?:e|ed|es|ing|ings)|discounts?|off|reductions?|rebates?|refund(?:ed)?|points?|rewards?|weight|items?|qty|quantity|ersparnis|gespart|rabatt|économie|économisé|remise|ahorro|ahorrado|descuento|risparmio|sconto|besparing|korting|bespaard|oszczędność|rabat|скидка|экономия|बचत|छूट)(?![\p{L}\p{N}])|割引|節約|折扣|节省|할인`,
  "iu"
);

/**
 * Words of an offer a page lists, whose fee is the offer's condition and never what is due: a
 * restaurant's Swiggy Dineout page, "Flat 20% off on Total Bill Available on Mon-Sun with booking
 * fee: ₹25", was read as "the review page, total ₹25" on the live table ask of 2026-11-10 (FS12).
 */
const offerWords =
  /(?<![\p{L}\p{N}])(?:offers?|cashback|coupons?|promo(?: code)?|use code|available on|flat \d{1,3} ?%|\d{1,3} ?% off|pre-?booking|walk-?in)(?![\p{L}\p{N}])/iu;

interface TotalRead {
  readonly amount: string;
  /** The line it was read from, or -1 when it came from no one line. */
  readonly line: number;
}

/**
 * The amount the page says is due, and the line it is on. First the last line whose label is a
 * total word alone, "Total" or "Amount due", with its amount beside it, or on the line after when
 * the label stands on a line of its own and the next line is only an amount, as a flex row gives
 * it. Then the last line with a total word, leaving out what was saved or taken off. Then a price
 * word, then a number with no currency on a total's line, and failing those the one amount on the
 * page if there is only one.
 */
function readTotal(text: string): TotalRead | undefined {
  const lines = linesOf(text);
  const lastOf = (
    pick: (line: string, index: number) => string | undefined
  ): TotalRead | undefined => {
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const amount = pick(lines[index] ?? "", index);
      if (amount !== undefined) return { amount, line: index };
    }
    return undefined;
  };
  const onTheNextLine = (index: number) => {
    const next = lines[index + 1] ?? "";
    return amountsOnly(next)
      ? dueOnAmountsLine(next)
      : amountAbove(lines, index);
  };
  const due = (line: string) =>
    dueWords.test(line) && !notWhatIsDue.test(labelOf(line));
  const total =
    lastOf((line, index) =>
      dueWordAlone.test(labelOf(line))
        ? (amountNamed(line, dueWords) ?? onTheNextLine(index))
        : undefined
    ) ??
    lastOf((line) => (due(line) ? amountNamed(line, dueWords) : undefined)) ??
    lastOf((line) =>
      offerWords.test(labelOf(line))
        ? undefined
        : amountNamed(withoutStruckPrices(line), priceWords)
    ) ??
    lastOf((line) =>
      due(line)
        ? line.replace(dueWords, " ").match(bareNumber())?.at(-1)
        : undefined
    );
  if (total) return total;
  const every = [...new Set((text.match(amounts()) ?? []).map(asBound))];
  return every.length === 1 && every[0] !== undefined
    ? { amount: every[0], line: -1 }
    : undefined;
}

/** A cart's own total line: "Estimated Total", "Subtotal", "Cart total". */
const cartTotalWords =
  /(?<![\p{L}\p{N}])(?:(?:estimated|cart|order|grand|bag|basket) )?(?:sub ?total|total)(?![\p{L}\p{N}])/iu;

/**
 * What a cart says it comes to: the amount on its total line, or alone on the line after it, as
 * Cradleworks's drawer gives "Estimated Total" and then "₹8,498" (RR4). Empty when it says none.
 */
export function cartTotalIn(text: string) {
  const lines = linesOf(text);
  const read = (counts: (line: string) => boolean) => {
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index] ?? "";
      if (!counts(line) || !cartTotalWords.test(line)) continue;
      // A page's words often come as one line, a cart's summary inside it: "Subtotal ₹12,996
      // Discount ₹3,698 Total ₹9,298 Estimated Total ₹9,298 ₹12,996". The last total named with
      // its amount right beside it is the total; the first word was the subtotal (XB8). An amount
      // beside the word is never a saving's, so the line's other words do not matter here.
      const named = lastTotalNamed(line);
      if (named !== undefined) return asBound(named);
      if (notWhatIsDue.test(labelOf(line))) continue;
      const here = amountNamed(line, cartTotalWords);
      if (here !== undefined) return asBound(here);
      const next = lines[index + 1] ?? "";
      const alone = labelOf(next) === "" ? dueOnAmountsLine(next) : undefined;
      if (alone !== undefined) return asBound(alone);
    }
    return "";
  };
  // The cart's total first, and a subtotal only where it says no total: a breakdown folded under
  // the total ("Subtotal ₹12,996, Discount -₹3,698") comes after it in the page's text, and read
  // from the end it was the live cot drawer's total (XB8).
  return read((line) => !subtotalWords.test(line)) || read(() => true);
}

/** A subtotal, before what is taken off or added: never the total where the cart states one. */
const subtotalWords = /(?<![\p{L}\p{N}])sub ?total(?![\p{L}\p{N}])/iu;

/** A cart's total word that is not a subtotal, every one in a line. Made per call: it is global. */
const cartTotalWordsInLine = () =>
  /(?<![\p{L}\p{N}])(?:(?:estimated|cart|order|grand|bag|basket) )?total(?![\p{L}\p{N}])/giu;

/**
 * The amount right beside the last total word in a line that has one there, "Total ₹9,298" or
 * "Estimated Total ₹9,298 ₹12,996", the higher one beside it read as the old total struck through,
 * or undefined. Nothing else may stand between the word and its amount but a colon.
 */
function lastTotalNamed(line: string) {
  let found: string | undefined;
  for (const word of line.matchAll(cartTotalWordsInLine())) {
    // "Savings total ₹640" or "Discount total" is no total of what is due.
    const before = line.slice(0, word.index).trim().split(/\s+/u).slice(-2);
    if (notWhatIsDue.test(before.join(" "))) continue;
    const after = line.slice(word.index + word[0].length);
    const amount = new RegExp(
      String.raw`^\s*:?\s*(?:${amounts().source})`,
      "iu"
    ).exec(after);
    if (amount === null) continue;
    const rest = after.slice(amount[0].length);
    const next = new RegExp(String.raw`^\s*(?:${amounts().source})`, "iu").exec(
      rest
    );
    const first = amount[0].replace(/^\s*:?\s*/u, "");
    const second = next?.[0].trim();
    found =
      second !== undefined &&
      (valueOfAmount(first) ?? 0) > (valueOfAmount(second) ?? 0)
        ? second
        : first;
  }
  return found;
}

/** A line that is no part of what is due: a saving, a struck price, an instalment, a rating. */
const notALine =
  /(?<![\p{L}\p{N}])(?:save[ds]?|saving|you save|was|mrp|list price|emi|per month|\/mo|off|discount on mrp|reviews?|ratings?|stars?|free delivery over|buy \d)(?![\p{L}\p{N}])/iu;

/**
 * Lines that are an offer, a tier, a price insight or an instalment, never a part of what is due:
 * "You unlocked maximum discount of ₹640", "On ₹1500", "is typical for Economy ₹77,435", "x 9m
 * ₹2,388", "Up to ₹18,700". Only a pre-filter: whether the lines make the total decides (XD9).
 */
const notAPart =
  /(?<![\p{L}\p{N}])(?:unlock(?:ed|s)?|up ?to|typical(?:ly)?|apply offers?|offers? available|maximum savings|bank offers?|no cost|emi|orders? (?:above|over)|min(?:imum)? order|cashback|x ?\d+ ?m(?:o|onths?)?|\d+ ?months?|buy at|starting (?:at|from))(?![\p{L}\p{N}])|^on\b/iu;

/** A line that takes money off what is due: a discount, a coupon, or an amount marked minus. */
const takesOff =
  /(?<![\p{L}\p{N}])(?:discounts?|coupons?|promo(?: code)?|vouchers?|rewards?|credit applied)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])[-−–]\s?(?:[^\s\d\p{L}]{1,3}\s?)?\d/iu;

/** One line's amount, with the sign it adds to the total with. */
function partOf(line: string) {
  const all = withoutStruckPrices(line).match(amounts()) ?? [];
  const value = valueOfAmount(all.at(-1) ?? "");
  if (value === undefined) return undefined;
  return takesOff.test(line) ? -value : value;
}

/**
 * Whether these lines are what the total is made of: their items and charges, less what takes
 * money off, come to it within one minor unit. Positive proof, or the breakdown is not said (XD9).
 */
export function linesMakeTotal(lines: readonly string[], total: string) {
  const due = valueOfAmount(total);
  if (due === undefined || lines.length === 0) return false;
  let sum = 0;
  for (const line of lines) {
    const part = partOf(line);
    if (part === undefined) return false;
    sum += part;
  }
  return Math.abs(sum - due) <= 0.01 + 1e-9;
}

/**
 * What a cart's or a checkout's total is made of, line by line, as the page says it (wave 6
 * leftover 11: the cart's ₹12,996 was never explained against the card's ₹9,298). Each line that
 * names one amount and what it is for, its item or charge, in the page's order, the total itself
 * left out, at most five, and only where they come to the total (XD9): a page's offer ladder,
 * price insight or instalment line said as part of a total misled on three live runs. Read as the
 * items with their charges, or as the subtotal with what comes after it. Empty otherwise.
 */
export function priceLinesIn(text: string, total: string) {
  const lines: string[] = [];
  for (const read of linesOf(text)) {
    const line = withoutStruckPrices(read);
    const all = line.match(amounts()) ?? [];
    // "Cradle - Grey ₹12,996 ₹9,298": the old price, struck through, beside the one due (XB8).
    const [before, after] = all;
    const found =
      all.length === 2 &&
      before !== undefined &&
      after !== undefined &&
      (valueOfAmount(before) ?? 0) > (valueOfAmount(after) ?? 0)
        ? [after]
        : all;
    if (found.length !== 1) continue;
    const label = labelOf(line)
      .replace(/[:\-–—]+$/u, "")
      .trim();
    if (label.length < 2 || label.length > 60 || notALine.test(line)) continue;
    if (notAPart.test(label)) continue;
    if (statesATotal.test(label) && !subtotalWords.test(label)) continue;
    const [amount = ""] = found;
    if (total !== "" && sameAmount(amount, total) && /total/iu.test(label))
      continue;
    const minus = /[-−–]\s?$/u.test(line.slice(0, line.indexOf(amount)).trim())
      ? "-"
      : "";
    const said = `${label} ${minus}${amount}`;
    if (!lines.includes(said)) lines.push(said);
    if (lines.length >= 40) break;
  }
  const subtotalAt = lines.findLastIndex((line) => subtotalWords.test(line));
  const readings = [
    lines.filter((line) => !subtotalWords.test(line)),
    ...(subtotalAt === -1 ? [] : [lines.slice(subtotalAt)]),
  ];
  const made = readings.find(
    (reading) => reading.length <= 5 && linesMakeTotal(reading, total)
  );
  return made ?? [];
}

/**
 * The amount the page says is due (`readTotal`). Kept as the page shows it, grouping and all, so
 * "1.234,56 €" and "9.234,56 €" differ and the question says what the page says. Empty when the
 * page shows none, and the question then says it could not read one. What else is on the page is
 * bound too, by `pageFacts`.
 */
export function totalIn(text: string) {
  return asBound(readTotal(text)?.amount ?? "");
}

/** Words that make an amount charged again, or many times over. */
const repeatWords =
  /(?<![\p{L}\p{N}])(?:per|each|every|x\s?\d+|\d+\s?x|month(?:ly|s)?|mo|year(?:ly|s)?|yr|annual(?:ly)?|week(?:ly|s)?|wk|night(?:ly|s)?|daily|hour(?:ly)?|recurring|renews?|then|thereafter|trial|monat(?:lich)?|jährlich|mois|mes|año|mese|anno|maand|miesiąc|месяц|महीना)(?![\p{L}\p{N}])|[×/]|毎月|每月|매월/iu;

/**
 * What a yes to a press is bound to beyond the total it shows. Every amount in the document,
 * shown or hidden, so a price that changes anywhere breaks the yes, while a strip of suggestions
 * that shows one and hides the others in turn does not; when only the shown text is known, every
 * amount in that. Then, from the shown text, every amount up to and including the total's line,
 * and every line that says what is due, names a price, or makes an amount charged again or many
 * times over, as the page words it. So a tip, a monthly charge or "per person x 10" that changes,
 * or is swapped for a hidden one, breaks the yes as surely as the total does.
 */
function pageFacts(text: string, documentText?: string) {
  const lines = linesOf(text);
  const totalAt = readTotal(text)?.line ?? -1;
  const summary = totalAt === -1 ? lines : lines.slice(0, totalAt + 1);
  const every = ((documentText ?? text).match(amounts()) ?? []).map(asBound);
  const shown = summary.flatMap((line) =>
    (line.match(amounts()) ?? []).map(asBound)
  );
  const termLines = lines
    .filter(
      (line) =>
        dueWords.test(line) ||
        priceWords.test(line) ||
        (amounts().test(line) && repeatWords.test(line))
    )
    .map((line) => line.replace(/\s+/gu, " ").trim().toLowerCase());
  return JSON.stringify([
    documentText === undefined ? every : every.toSorted(),
    shown,
    termLines,
  ]);
}

// The order a yes is for (BW54, BW61) -------------------------------------------------------------

/**
 * How far above the total's line the order's own lines are read where no summary heading starts
 * them: as far as a booking's slot is read (`slotWindowLines`). With a heading ("Order summary",
 * "Your cart") within `itemHeadingLines` above the total, from that heading down.
 */
const itemHeadingLines = 40;
/** How long each of the order's lines is kept. */
const itemLineChars = 80;
/** The most of the order's lines read: a longer order keeps its first ones. */
const mostItemsBound = 40;

/** A summary's own heading, where the order's lines start. */
const summaryHeading =
  /^(?:(?:your|my)\s+)?(?:order(?:\s+summary|\s+details)?|summary|cart|basket|bag|shopping\s+(?:cart|bag|basket)|booking(?:\s+summary)?|items?(?:\s+in\s+(?:your\s+)?(?:cart|basket|bag|order))?|review(?:\s+(?:your\s+)?order)?|checkout)\b[^\p{L}]{0,12}$/iu;
/**
 * A line the order's binding leaves out (BW54): a charge (a fee, tax, shipping or delivery, a
 * discount), a subtotal, a note on stock, demand or saving that a page changes as it likes. Those
 * are bound already as amounts, fees or terms, or change on their own between a yes and its press.
 * It decides only which lines the check's second part holds; nothing is said to the person from it
 * (BW61), and the check's first part still holds every amount on the page.
 */
const notAnItem =
  /(?<![\p{L}\p{N}])(?:sub ?total|tax(?:es)?|gst|vat|igst|cgst|sgst|shipping|delivery|postage|handling|discounts?|coupons?|promo(?: code)?|vouchers?|you save|savings?|in stock|out of stock|left in stock|only \d+ left|\d+ left|selling fast|hurry|viewing|looking at|in (?:\d+ )?(?:other )?(?:people's )?(?:carts?|baskets?|bags?)|popular|bestseller|rating|reviews?|stars?)(?![\p{L}\p{N}])/iu;

/** An order line as it is compared: case, runs of space and the punctuation at its ends set aside. */
function itemPlainly(line: string) {
  return line
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N})]+$/gu, "");
}

/** One order line as it is kept: the page's own line, flattened, cut at its length. */
function itemWords(line: string) {
  const flat = line
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/[\s,;:–—-]+$/u, "");
  return flat.length <= itemLineChars ? flat : flat.slice(0, itemLineChars);
}

/**
 * The order's own lines (decision BW54): every line above the total and its own line before the
 * word that says total ("Blue kettle, total $39.00" is "Blue kettle"), from the summary's heading
 * where one stands within forty lines above the total, else the twelve lines above it, less what
 * the binding leaves out (`notAnItem`, a heading, a line that ticks, a line with no word in it,
 * prose: a sentence of five words or more, or a line of over twelve). Empty where the page shows
 * no total or no such line. They are bound, never named: the question says what it said before
 * them (BW61), since no code can tell an item from the other lines a cart draws.
 */
function orderLinesOf(pageText: string) {
  const lines = linesOf(pageText);
  const totalAt = readTotal(pageText)?.line ?? -1;
  const bound: string[] = [];
  if (totalAt < 0) return bound;
  const headingAt = lines.findLastIndex(
    (line, index) =>
      index < totalAt &&
      index >= totalAt - itemHeadingLines &&
      summaryHeading.test(line.replace(/\s+/gu, " ").trim())
  );
  const from =
    headingAt === -1 ? Math.max(0, totalAt - slotWindowLines) : headingAt + 1;
  for (let index = from; index <= totalAt; index += 1) {
    const read = lines[index] ?? "";
    let line = read;
    if (index === totalAt) {
      const said = dueWords.exec(read) ?? statesATotal.exec(read);
      line = said === null ? "" : read.slice(0, said.index);
    } else if (dueWords.test(read) || statesATotal.test(read)) {
      continue;
    }
    const flat = line.replace(/\s+/gu, " ").trim();
    if (!/\p{L}{2,}/u.test(flat) || amountsOnly(flat)) continue;
    // Prose is no line of an order: a sentence of five words or more, or a line of over twelve
    // (a note, an instruction, a paragraph about the shop).
    const count = flat.split(" ").length;
    if (count > 12 || (count >= 5 && /[.!?]$/u.test(flat))) continue;
    if (summaryHeading.test(flat)) continue;
    if (
      notAnItem.test(flat) ||
      notASlot.test(flat) ||
      feeWords.test(flat) ||
      priceWords.test(flat)
    ) {
      continue;
    }
    bound.push(itemWords(flat));
    if (bound.length >= mostItemsBound) break;
  }
  return bound;
}

/**
 * Every line of the order, as one string bound into a yes (BW54): its lines whatever their case,
 * their runs of space or the order the page draws them in. Empty where the page shows none, so
 * such a page binds what it bound before. The press's check and a details yes (`ShownBeside`)
 * each read it so from the page, and agree by it (BW61).
 */
export function orderBoundOf(pageText: string) {
  const bound = orderLinesOf(pageText);
  if (bound.length === 0) return "";
  return JSON.stringify(
    bound
      .map(itemPlainly)
      .filter((line) => line !== "")
      .toSorted()
  );
}

/** Words as an order's line and a stand-in's value are matched: runs of space as one, any case. */
function plainWords(text: string) {
  return text.replace(/\s+/gu, " ").trim().toLowerCase();
}

/**
 * An order bound over a page that showed stand-ins (WQ3), as it reads once their own values replace
 * them (BW61): each line with every stand-in value put as the value that replaced it, compared as
 * any order is. A page that writes the value another way than the stand-in ("RAO, Asha") reads as
 * another order, and the press asks: the closed side.
 */
export function orderWithValues(
  order: string,
  swaps: readonly { readonly from: string; readonly to: string }[]
) {
  if (order === "") return order;
  let lines: unknown;
  try {
    lines = JSON.parse(order);
  } catch {
    return order;
  }
  if (!Array.isArray(lines)) return order;
  const swapped = lines.map((line) =>
    swaps.reduce(
      (text, { from, to }) =>
        plainWords(from) === ""
          ? text
          : text.replaceAll(plainWords(from), plainWords(to)),
      plainWords(String(line))
    )
  );
  return JSON.stringify(
    swapped
      .map(itemPlainly)
      .filter((line) => line !== "")
      .toSorted()
  );
}

/**
 * A copy line with its slots filled in one pass, so words a page wrote that look like a slot
 * ("{{site}}") are never filled in turn.
 */
export function fillCopy(
  words: string,
  values: Readonly<Record<string, string>>
) {
  return words.replace(
    /\{\{([a-z]+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );
}

export interface CommitBinding {
  readonly origin: string;
  readonly name: string;
  readonly total: string;
  /** What `pageFacts` read: the amounts and the lines about what is due. */
  readonly facts: string;
  /**
   * Every line of the order, compared whatever its case, its spacing or the order the page draws
   * them in (BW54): another item, one taken out or another quantity is another yes. Empty where the
   * page shows none, so such a binding is what it was before.
   */
  readonly items?: string | undefined;
}

export function bindingOf(
  target: { readonly origin: string; readonly name: string },
  pageText: string,
  documentText?: string
): CommitBinding {
  const items = orderBoundOf(pageText);
  const binding: CommitBinding = {
    origin: target.origin.toLowerCase(),
    name: target.name.replace(/\s+/gu, " ").trim().toLowerCase(),
    total: totalIn(pageText),
    facts: pageFacts(pageText, documentText),
  };
  // The order's lines only where the page shows any, so such a binding is what it was (BW54).
  return items === "" ? binding : { ...binding, items };
}

/**
 * One canonical string for a binding, for its hash: what a press once per task is kept by (BW3).
 * Field order is fixed here. The order's lines are bound by the check (BW54) and left out here,
 * so a page that redraws its lines after a press is still the press made once.
 */
export function bindingText(binding: CommitBinding) {
  return JSON.stringify([
    binding.origin,
    binding.name,
    binding.total,
    binding.facts,
  ]);
}

/**
 * The question, from the page's own button and total and nothing a model wrote. `named: false` is
 * a press nothing reads as committing by its name, what is beside it or where it goes, asked on the
 * decision model's reading or the page round it (C3): it says the total where the page shows one,
 * never that none can be read, and that it may commit them, never that it does.
 */
export function commitQuestion(
  binding: CommitBinding,
  shown: { readonly site: string; readonly name: string },
  how: { readonly named?: boolean | undefined } = {}
) {
  const named = how.named !== false;
  // A cart add charges nothing (CO-5). A press that may hand on to a seller still says it cannot
  // read a total: the seller's own site may book or charge on that same press (QZ1).
  const cartAdd = onlyAddsToCart(shown.name);
  const money =
    (cartAdd || !named) && binding.total === "" ? "" : totalLine(binding.total);
  return `Okay to press "${shown.name}" on ${shown.site}?${money}${named ? pressEnding(shown.name) : unnamedPressEnding}`;
}

/**
 * How a question ends for a press nothing reads as committing by its name, what is beside it or
 * where it goes (C3): it may commit them, so they are asked, and it is pressed once. "That commits
 * you" is said only of a press that does by what it is: the acceptance run heard it for a day in a
 * flight calendar (28).
 */
export const unnamedPressEnding =
  " It may commit you to something, so I'm checking first, and I'll press it once.";

/**
 * Whether a press, by its own name, only puts something in a cart: a cart add whose name pays,
 * buys, places or books nothing ("Add to cart and pay" commits them). What "nothing is bought"
 * and "went into your cart" are said of (CO-5, CO-4).
 */
export function onlyAddsToCart(button: string) {
  return addsToCart({ name: button }) && !paysOrPlacesByName(button);
}

/**
 * How a press question ends: a cart add only adds to the cart, and buys nothing, so it says that,
 * where every other press commits them and says so (CO-5: "That commits you" was said of an "Add
 * to cart"). Read by the button's own name, as `onlyAddsToCart` reads it.
 */
export function pressEnding(button: string) {
  // A press that names a seller says where it should go (QB1), and still that it may commit them:
  // its words alone never show the seller's site will not book or charge on it (QZ1).
  const seller = sellerHandedTo(button);
  if (seller !== undefined && !onlyAddsToCart(button)) {
    return ` That should take you on to ${seller}, but it may commit you, so I'll press it once.`;
  }
  if (!onlyAddsToCart(button))
    return " That commits you, and I'll press it once.";
  // A cart add that brings a paid add-on with it is asked for that add-on (CO-6), so it names it
  // and never says it "only" adds the item (decision G7V4).
  return addsAPaidAddOn(button)
    ? " That puts it in your cart with the add-on it names, which may cost extra: nothing is bought yet, and I'll press it once."
    : " That only adds it to your cart: nothing is bought, and I'll press it once.";
}

/** A page's own line, ended once: a full stop added only where it has no end of its own (CO-5). */
function endedOnce(line: string) {
  const trimmed = line.trim();
  return /[.!?]$/u.test(trimmed) ? trimmed : `${trimmed}.`;
}

// Why each question was asked (BA-QUESTION-CAUSE) ------------------------------------------

/**
 * Why a booking's question was asked, one code a question (BA-QUESTION-CAUSE; the browser-agent
 * review's improvement 6), so the questions a run asks can be counted by cause and the extra ones
 * fixed where they start:
 *
 * - `details`: their name, email or phone for a site (`share_details`), with or without the final
 *   press its yes covers.
 * - `commit`: the code floor asked, for a press whose own words or address commit them
 *   (`commitsByWhatItIs`): booking, paying, ordering.
 * - `press_floor`: the code floor asked only for the page round the press: its money, consent or
 *   account words (`commitsOnThisPage` past the press's own name).
 * - `press_model`: the decision model read the press as one that commits (Jev, at `asksFrom`).
 * - `confirm_dialog`: a confirm() the press raised, asked with its words.
 * - `rebind`: the same button on the same site asked again in a run, its page having changed.
 */
const questionCauses = [
  "details",
  "commit",
  "press_floor",
  "press_model",
  "confirm_dialog",
  "rebind",
  // The content screen held the session: an attack found, or a read it could not screen (WGD5).
  "screen_hold",
] as const;
export type QuestionCause = (typeof questionCauses)[number];

/** A press's question's cause, from what the gate read (`questionCauses`). */
export function pressQuestionCause(input: {
  readonly confirm: boolean;
  readonly askedBefore: boolean;
  readonly byCode: boolean;
  readonly byName: boolean;
}): QuestionCause {
  if (input.confirm) return "confirm_dialog";
  if (input.askedBefore) return "rebind";
  if (!input.byCode) return "press_model";
  return input.byName ? "commit" : "press_floor";
}

// The day, time, party and item a yes is for (BA-SLOT-BIND) -----------------------------------

/**
 * How far around the total's line, or the button's where no total shows, a booking's own summary
 * reaches: its slot is read there and nowhere else, so a "recently viewed" strip or an offer far
 * down the page is never named as what they are saying yes to. Twelve lines either way; a slot set
 * further from its total, as a long itinerary can be, is not read, and the question then says so.
 */
export const slotWindowLines = 12;
/** The most lines a question names of what is booked, and how long each may be. */
const mostSlotLines = 3;
const slotLineChars = 80;

/** A weekday or a month by name, whole or cut short. Never "may" or "sun" as a word alone. */
const weekdayName = String.raw`(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\.?`;
const monthName = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?`;
/**
 * A day: a weekday by name, a month's day by name ("14 Nov", "Nov 14th"), one in figures, or
 * today. Made per call, as each of these is: it is global.
 */
const slotDay = () =>
  new RegExp(
    [
      String.raw`(?<![\p{L}\p{N}])${weekdayName}(?![\p{L}])`,
      String.raw`(?<![\p{L}\p{N}])\d{1,2}(?:st|nd|rd|th)?\s${monthName}(?![\p{L}])`,
      String.raw`(?<![\p{L}\p{N}])${monthName}\s\d{1,2}(?:st|nd|rd|th)?(?![\p{L}\p{N}])`,
      String.raw`(?<![\d./-])(?:\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{4}-\d{2}-\d{2})(?![\d./-])`,
      String.raw`(?<![\p{L}])(?:today|tonight|tomorrow)(?![\p{L}])`,
    ].join("|"),
    "giu"
  );
/** A time of day: "8:00 PM", "20:00", "7.30 pm", "8 pm". A figure with a point is one only with am or pm. */
const slotTime = () =>
  /(?<![\d:.])(?:(?:[01]?\d|2[0-3]):[0-5]\d(?:\s?[ap]\.?m\.?)?|(?:1[0-2]|0?[1-9])(?:\.[0-5]\d)?\s?[ap]\.?m\.?)(?![\p{L}\d])/giu;
/** A party or a quantity: "2 guests", "party of 4", "table for 2", "Qty: 3". */
const slotParty = () =>
  /(?<![\p{L}\p{N}])(?:\d{1,3}\s?(?:guests?|people|persons?|pax|adults?|child(?:ren)?|kids?|infants?|diners?|covers?|seats?|tickets?|travell?ers?|passengers?|rooms?|nights?)|(?:party|table|group)\s(?:of|for)\s\d{1,3}|(?:qty|quantity)\s?:?\s?\d{1,3})(?![\p{L}\p{N}])/giu;
/**
 * An item, a room or a seat a line names: "Deluxe King Room", "Seat 14C", "Size: M". A count of
 * them ("1 room", "2 seats") is the party, not the item.
 */
const slotItem =
  /(?<![\p{L}\p{N}])(?<!\d\s?)(?:room|suite|seat|cabin|berth|villa|cottage|apartment|studio|dorm|size|colou?r)(?![\p{L}])/iu;
/** A summary's own labels for each, "slot: 1930" or "Check-in: Sat 14 Nov". */
const slotLabels = {
  when: /^(?:date|day|time|slot|when|arrival|departure|check[- ]?in|check[- ]?out|pick[- ]?up|drop[- ]?off|session|show ?time|departs?|arrives?)$/iu,
  party:
    /^(?:party(?: size)?|guests?|people|persons?|adults?|child(?:ren)?|pax|covers|diners|tickets?|qty|quantity|seats?|rooms?|nights?|travell?ers?|passengers?|group(?: size)?)$/iu,
  item: /^(?:item|product|room(?: type)?|seat|table|size|colou?r|class|cabin|fare|plan|package|place|venue|restaurant|hotel|property|service|treatment)$/iu,
} as const;
/** A line that ticks or counts down is no slot: a hold's timer would break every yes. */
const notASlot =
  /(?<![\p{L}])(?:held|hold(?:ing)?|expires?|expiring|remaining|countdown|timer|ago|updated|ends in|sale ends|left to)(?![\p{L}])/iu;

type SlotKind = keyof typeof slotLabels;

/** What a summary line says of the slot, by kind, and the page's own words for each. */
function slotOfLine(line: string) {
  const kinds = new Set<SlotKind>();
  const spans: string[] = [];
  const labelled = /^\s*([\p{L}][\p{L} -]{0,24}?)\s*:\s*(\S.*)$/u.exec(line);
  const label = labelled?.[1]?.trim() ?? "";
  for (const kind of ["when", "party", "item"] as const) {
    if (labelled && slotLabels[kind].test(label)) kinds.add(kind);
  }
  for (const [kind, pattern] of [
    ["when", slotDay],
    ["when", slotTime],
    ["party", slotParty],
  ] as const) {
    for (const found of line.matchAll(pattern())) {
      kinds.add(kind);
      spans.push(found[0]);
    }
  }
  if (slotItem.test(line)) kinds.add("item");
  return { kinds, spans };
}

/** One slot line as it is said: the page's own line, or on a long one only what names the slot. */
function slotWords(line: string, spans: readonly string[]) {
  const flat = line.replace(/\s+/gu, " ").trim();
  if (flat.length <= slotLineChars) return flat;
  const said = [...new Set(spans.map((span) => span.trim()))].join(" · ");
  return said.length > 0 && said.length <= slotLineChars
    ? said
    : flat.slice(0, slotLineChars);
}

/**
 * What a booking is for, as its own summary shows it (BA-SLOT-BIND; the browser-agent review's
 * improvement 5): the day and time, the party or quantity, and the item, room or seat, each the
 * page's own words, read by code from the lines within twelve of the total's line, or of the
 * button's where no total shows, at most three lines in the page's order. The money binding left
 * these out: a table for 2 at 19:30 that became a table for 4 at 21:00 kept every amount, so it
 * passed. Bound with the total, named in the question, and read again at the press. Empty when
 * the summary names none, and the question then says it could not read them.
 */
export function slotOf(pageText: string, button: string) {
  const lines = linesOf(pageText);
  const wanted = button.replace(/\s+/gu, " ").trim().toLowerCase();
  const totalAt = readTotal(pageText)?.line ?? -1;
  const anchor =
    totalAt >= 0 || wanted === ""
      ? totalAt
      : lines.findLastIndex((line) =>
          line.replace(/\s+/gu, " ").toLowerCase().includes(wanted)
        );
  if (anchor < 0) return [];
  const window = lines
    .map((line, index) => ({ line, index }))
    .slice(Math.max(0, anchor - slotWindowLines), anchor + slotWindowLines + 1)
    .filter(({ line }) => !notASlot.test(line))
    .map(({ line, index }) => {
      const read = slotOfLine(line);
      return { line, index, kinds: read.kinds, spans: read.spans };
    })
    .filter(({ kinds }) => kinds.size > 0);
  const chosen = new Set<number>();
  for (const kind of ["when", "party", "item"] as const) {
    if (chosen.size >= mostSlotLines) break;
    if (
      window.some(({ index, kinds }) => chosen.has(index) && kinds.has(kind))
    ) {
      continue;
    }
    const first = window.find(
      ({ index, kinds }) => !chosen.has(index) && kinds.has(kind)
    );
    if (first) chosen.add(first.index);
  }
  // A stay's check-out, or a time set on a line of its own: a second day or time line.
  const moreWhen = window.find(
    ({ index, kinds }) => !chosen.has(index) && kinds.has("when")
  );
  if (moreWhen && chosen.size < mostSlotLines) chosen.add(moreWhen.index);
  return window
    .filter(({ index }) => chosen.has(index))
    .map(({ line, spans }) => slotWords(line, spans));
}

/** Slot lines as one string to compare: case and runs of space set aside, in order. */
function slotsPlainly(lines: readonly string[] | undefined) {
  return JSON.stringify(
    (lines ?? []).map((line) => line.replace(/\s+/gu, " ").trim().toLowerCase())
  );
}

/** Slot lines as they are compared: case and runs of space set aside, in order. */
export function sameSlot(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined
) {
  return slotsPlainly(a) === slotsPlainly(b);
}

/**
 * What the question says about what is booked: the slot the page shows, or, for a press that books
 * (`railActionOf`), that none could be read, as `totalLine` says of a missing total. Nothing for
 * any other press that shows none.
 */
export function slotLine(
  booked: readonly string[] | undefined,
  button: string
) {
  if (booked !== undefined && booked.length > 0) {
    return ` It's for ${booked.join(" · ")}.`;
  }
  return railActionOf(button) === "booked"
    ? " I can't read the day, time or party on the page, so check them before you say yes."
    : "";
}

/** What the question says about money: the page's total, or that none could be read. */
export function totalLine(total: string) {
  return total === ""
    ? " I can't read a total on the page, so check what it charges before you say yes."
    : ` The page shows a total of ${shownAmount(total)}.`;
}

/** A fee by its kind, read whole, and a surcharge (GAP-29: every booking with a fee names it). */
const feeWords =
  /(?<![\p{L}\p{N}])((?:cancell?ation|no-?show|booking|convenience|service|platform|handling|processing|delivery|shipping|reservation|resort|cleaning|admin(?:istration)?|change|baggage|seat|late|payment|transaction|gateway|facility|internet handling|destination|marketplace|packaging)\s+(?:fee|fees|charge|charges|surcharge))(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(surcharge)(?![\p{L}\p{N}])/iu;
/** A fee the line says there is none of. */
const noFee =
  /(?<![\p{L}\p{N}])(?:free|zero|nil|waived|not applicable|n\/a|no (?:fee|charge|cost)s?)(?![\p{L}\p{N}-])/iu;

/**
 * The fees the page names, in our words with the page's own amounts: "cancellation fee ₹500;
 * convenience fee ₹49". A fee the page names with no amount is said as that. One the page says is
 * free or waived is none. Empty when it names none. Three at most, each once (decision RR3, N4).
 */
export function feesShown(text: string) {
  const found = new Map<string, string>();
  for (const line of linesOf(text)) {
    const said = feeWords.exec(line);
    if (!said) continue;
    const kind = (said[1] ?? said[2] ?? "")
      .toLowerCase()
      .replace(/\s+/gu, " ")
      .replace(/^cancelation/u, "cancellation")
      .replace(/ (?:fees|charges)$/u, (plural) => plural.slice(0, -1));
    if (kind === "" || found.has(kind)) continue;
    const after = line.slice(said.index + said[0].length);
    const amount = amounts().exec(after)?.[0] ?? amounts().exec(line)?.[0];
    if (amount === undefined) {
      if (noFee.test(line)) continue;
      found.set(kind, `${kind} (no amount shown)`);
    } else {
      if (noFee.test(line.replace(amount, " "))) continue;
      found.set(kind, `${kind} ${amount.replace(/\s+/gu, " ").trim()}`);
    }
    if (found.size === 3) break;
  }
  return [...found.values()].join("; ");
}

// A charge that comes later, in the question (the founders' answer F5, C3F5, finding 99) --------

/** Words that make an amount charged later: a trial's or a plan's renewal, not a price per item. */
const laterWords =
  /(?<![\p{L}\p{N}])(?:then|thereafter|afterwards|renews?|renewal|recurring|monthly|yearly|annually|weekly|per (?:month|year|week)|a (?:month|year|week)|every (?:month|year|week))(?![\p{L}\p{N}])|\/\s?(?:mo|month|yr|year|wk|week)(?![\p{L}])/iu;

/**
 * The page's line about what it charges later, in its own words: "$0.00 today, then $499.00/year".
 * The first line with an amount and a word for a later charge, held to 140 characters; empty when
 * the page names none. A trial's due-now total is often nothing, so this is what the question has
 * to name, and what a circle's cap is measured on (C3F5).
 */
export function repeatShown(text: string) {
  for (const line of linesOf(text)) {
    const plain = line.replace(/\s+/gu, " ").trim();
    if (plain.length > 140) continue;
    if (amounts().test(plain) && laterWords.test(plain)) return plain;
  }
  return "";
}

/** What the question says about a later charge, from `repeatShown`, or nothing. */
export function repeatLine(repeat: string | undefined) {
  return repeat === undefined || repeat === ""
    ? ""
    : ` The page shows ${endedOnce(repeat)}`;
}

/**
 * The amount a circle's cap is measured on for a press (C3F5, finding 99): the bound total, or,
 * where the total due now reads as nothing ("$0.00" or no amount), the last amount the page's
 * later charge names, in the total's own currency where the total names one. Undefined when
 * neither reads, so the press waits on a cap as an unread total does.
 */
export function capAmountOf(
  total: string,
  repeat: string,
  marketCurrency: string | undefined
) {
  const due = moneyOfTotal(total, marketCurrency);
  if (due !== undefined || repeat === "") return due;
  // The currency the due-now total is written in, its zero read as a one.
  const dueCurrency = moneyOfTotal(
    total.replace(/\d/gu, "1"),
    marketCurrency
  )?.currency;
  return (repeat.match(amounts()) ?? [])
    .map((amount) => moneyOfTotal(amount, marketCurrency))
    .findLast(
      (money) =>
        money !== undefined &&
        (dueCurrency === undefined || money.currency === dueCurrency)
    );
}

/** What the question says about fees, from `feesShown`, or nothing. */
export function feeLine(fees: string | undefined) {
  return fees === undefined || fees === ""
    ? ""
    : ` It also shows these fees: ${fees}.`;
}

// A fare's change and cancel terms, in the question (FL-03, F05) ---------------------------------

/** A line about changing or cancelling what is booked, or getting the money back. */
const termTopic =
  /(?<![\p{L}])(?:cancel(?:l?ation|l?ations|l?ed|s)?|refunds?|refundable|non-?refundable|changes?|date change|change of (?:date|flight|name)|rebook(?:ing)?|modif(?:y|ication)s?|amendments?|no-?show|stornierung|annulation|cancelación|rimborso|रद्द)(?![\p{L}])/iu;
/** What a term line has to say beyond its topic: allowed or not, free or for what, until when. */
const termSays =
  /(?<![\p{L}\p{N}])(?:non-?refundable|refundable|not (?:allowed|permitted|possible|available)|allowed|permitted|free|no (?:fee|charge|cost|refund)s?|fees?|charges?|penalty|penalties|until|before|within|up to|after|hours?|days?|full|partial|only|credit|voucher)(?![\p{L}\p{N}])|\d|%/iu;
/** A line that is a control or a heading about the terms, not the terms: "Cancel", "Cancellation policy". */
const termControl =
  /^(?:cancel|change|modify|refund|(?:view |see |read |show )?(?:the )?(?:fare (?:rules|conditions)|(?:cancell?ation|change|refund) (?:polic(?:y|ies)|rules|terms|conditions|details))|change (?:flight|search|dates?))$/iu;
/** The longest line taken as a term, so a paragraph of small print is not read out whole. */
const termLineChars = 140;

/**
 * The change and cancel terms the page states, in its own words: "Cancellation: non-refundable;
 * Changes: allowed for a fee of USD 75". At most one line about cancelling or a refund and one
 * about changing, the first of each, each held to 140 characters; empty when the page states
 * none. A fare-rules page or panel read earlier in the run is what a booking's approval names
 * when the page with the final button does not repeat them (decision KF1). A fee `feesShown`
 * already names is not said twice.
 */
export function termsShown(text: string) {
  const fees = feesShown(text).toLowerCase();
  let cancel: string | undefined;
  let change: string | undefined;
  for (const line of linesOf(text)) {
    const plain = line.replace(/\s+/gu, " ").trim();
    if (plain.length > termLineChars) continue;
    const topic = termTopic.exec(plain);
    if (!topic) continue;
    if (termControl.test(plain.replace(/[:.]+$/u, ""))) continue;
    if (!termSays.test(plain.replace(topic[0], " "))) continue;
    const word = topic[0].toLowerCase();
    const isChange = /^(?:chang|date change|rebook|modif|amend)/u.test(word);
    if (
      fees !== "" &&
      fees.includes(`${isChange ? "change" : "cancellation"} fee`) &&
      /\bfees?\b/iu.test(plain) &&
      plain.split(/\s+/u).length <= 4
    ) {
      continue;
    }
    if (isChange) change ??= plain;
    else cancel ??= plain;
    if (cancel !== undefined && change !== undefined) break;
  }
  return [cancel, change]
    .filter((line): line is string => line !== undefined)
    .join("; ");
}

/** What the question says about changing and cancelling, from `termsShown`, or nothing. */
export function termsLine(terms: string | undefined) {
  return terms === undefined || terms === ""
    ? ""
    : ` Its change and cancel terms: ${endedOnce(terms)}`;
}

/**
 * What the question says a press of the trust floor's does, by name (GAP-29, RR6): an account made,
 * a password reset, a setting changed. Nothing for any other press.
 */
export function accountActionLine(
  action: AccountAction | undefined,
  site: string
) {
  switch (action) {
    case "account":
      return ` That makes an account on ${site} in your name.`;
    case "password":
      return ` That resets or changes your password on ${site}.`;
    case "setting":
      return ` That changes a setting on your ${site} account.`;
    case undefined:
      return "";
  }
  return "";
}

/**
 * A press that chooses one seller among several: "Book with Air India", "Buy from Amazon",
 * "Continue on MakeMyTrip". Google's booking options and a hotel's rates list one per seller.
 */
const sellerNamed =
  /^\s*(?:book|buy|reserve|continue(?:\s+to\s+(?:book|buy|purchase|order|reserve))?|purchase|order|select|choose|view|go)(?:\s+now)?\s+(?:with|on|from|at|via|through)\s+(?!(?:free|no|zero|our|your|the|a|an|us|me|them|it|this|here|card|credit|debit|paypal|upi|cash|points|miles|confidence|ease|one|1)\b)(\S.{0,60}?)(?:\s+airlines?)?(?:\s+for\s+\S.*)?$/iu;

/**
 * The seller a press chooses, by its own words, or undefined (RR2): "Book with Qatar Airways", and
 * Google's own "Continue to book with Qatar Airways airline for 77435 Indian rupees" (XD10).
 */
export function sellerOf(name: string) {
  return sellerNamed.exec(nameOnce(name))?.[1]?.toLowerCase();
}

/**
 * The seller a press hands a booking on to, as the press itself names it, for the question's own
 * words (QB1): "with", "via" or "through" a name with a letter and no digit, so "Continue to book
 * with a seller for an amount" names that seller, and "Book on Friday" or "Reserve at 8 pm" names
 * none. Never a seller with words that pay, place or book, nor "us" or "me".
 */
export function sellerHandedTo(button: string) {
  const label = nameOnce(button.normalize("NFKC").replace(/\s+/gu, " ").trim());
  const match = sellerNamed.exec(label);
  const seller = match?.[1]?.trim();
  if (match === null || seller === undefined) return undefined;
  const joined = label.slice(0, match.index + match[0].indexOf(seller));
  if (!/\s(?:with|via|through)\s+$/iu.test(joined)) return undefined;
  if (!/\p{L}/u.test(seller) || /\p{N}/u.test(seller)) return undefined;
  return paysOrPlaces.test(seller) ? undefined : seller;
}

/** Words that pay, place an order or book, which no step toward checkout is (RR4). */
const paysOrPlaces =
  /(?<![\p{L}\p{N}])(?:pay|pay now|pay securely|place (?:your |my |the )?order|order now|buy|buy now|purchase\w*|book|book now|booking|reserve|reserve now|confirm\w*|complete (?:(?:your |the )?(?:order|purchase|booking|payment|reservation))|submit(?: (?:order|booking|payment))?|subscribe\w*|make (?:a )?payment|authori[sz]e\w*)(?![\p{L}\p{N}])/iu;

/**
 * A press that moves an order on toward the step before payment and pays for nothing: the cart,
 * the checkout and each of its steps, a delivery address, continuing as a guest, and the payment
 * page itself, where the browser then stops (decision RR4). Never one with words that pay, place,
 * book or confirm, and never one of the trust floor's.
 */
const checkoutSteps = new RegExp(
  String.raw`^(?:` +
    [
      String.raw`(?:proceed|continue|go|move|next|take me)(?: (?:to|on to))? (?:the )?(?:secure )?(?:check ?out|checkout|cart|bag|basket|shipping|delivery|address|payment(?: (?:options|page|methods?))?|review(?: (?:order|booking|and pay))?|order summary|summary|passenger details|traveller details|details)(?: (?:now|securely|page))?`,
      String.raw`(?:secure )?check ?out(?: (?:now|securely|as (?:a )?guest))?`,
      String.raw`(?:guest checkout|checkout as (?:a )?guest|continue as (?:a )?guest|continue without (?:an )?account|skip sign ?in)`,
      String.raw`(?:view|go to|open) (?:my |your |the )?(?:cart|bag|basket)`,
      // Amazon India adds the cart's count: "Proceed to Buy (1 item)" (XJ6).
      String.raw`proceed to buy(?: ?\(\d+ items?\))?`,
      String.raw`(?:deliver (?:here|to this address)|use this address|ship to this address|save (?:address|and continue))`,
      String.raw`(?:continue|next|proceed)(?: step)?`,
      String.raw`(?:select|choose)(?: (?:this )?(?:fare|flight|seat|room|rate|option|ticket type|size|colou?r|variant))?`,
    ].join("|") +
    String.raw`)[.!]?$`,
  "iu"
);

/** Whether a press is a step toward checkout that pays nothing (RR4), by its own words. */
export function towardCheckout(name: string) {
  const label = nameOnce(name.normalize("NFKC").replace(/\s+/gu, " ").trim());
  if (accountActionOf(label) !== undefined) return false;
  if (!checkoutSteps.test(label)) return false;
  // "Proceed to buy" is Amazon's way to its checkout, and buys nothing by itself, with the cart's
  // count after it or not ("Proceed to Buy (1 item)", the live cot run's cart, XJ6).
  return (
    /^proceed to buy(?: ?\(\d+ items?\))?[.!]?$/iu.test(label) ||
    !paysOrPlaces.test(label)
  );
}

/** Whether a label pays, places an order, books or confirms, by its own words (RR4). */
export function paysOrPlacesByName(name: string) {
  return paysOrPlaces.test(nameOnce(name.normalize("NFKC")));
}

/** Whether two amounts are the same sum, whatever their marks and grouping: "₹9,298" and "Rs 9298.00". */
export function sameAmount(a: string, b: string) {
  const left = valueOfAmount(a);
  return left !== undefined && left === valueOfAmount(b);
}

/** Whether the page shows this amount anywhere, in any of its marks and groupings. */
export function showsAmount(text: string, amount: string) {
  return (text.match(amounts()) ?? []).some((seen) => sameAmount(seen, amount));
}

/** What code reads of a press: its label, what is beside it, where it is and where it goes. */
interface PressTarget {
  readonly role?: string | undefined;
  readonly name: string;
  /** The day the page's own date grid writes on it, as an ISO date (C3, `ElementTarget.dayOf`). */
  readonly dayOf?: string | undefined;
  readonly path?: string | undefined;
  /** The page's own query with its `?`, empty or left out when it has none (decision BR11). */
  readonly search?: string | undefined;
  readonly nearText?: string | undefined;
  readonly goesTo?: string | undefined;
  /** The words of the layer it sits in (a dialog, a modal, a fixed or sticky box), bounded. */
  readonly boxText?: string | undefined;
  /** What that layer holds besides words: a card field, a password field, a terms-of-sale tick. */
  readonly boxHolds?: readonly BoxHolding[] | undefined;
  /** The consent tool whose own box it sits in (OneTrust, Cookiebot, Didomi, Usercentrics), if any. */
  readonly boxTool?: string | undefined;
}

/** What a press's layer holds that no cookie box does (W19). */
type BoxHolding = "card" | "password" | "terms";

/**
 * A cookie box's own choices that share less or only open the box's settings, read as the whole
 * label (W19, ruling R3 of the first fixes round). A label may end in the description a consent
 * tool gives its button ("Manage Cookies, Opens the preference center dialog"). Save, confirm and a
 * bare accept are not here: the floor reads them as commits, and only a consent tool's own box
 * takes them as cookie choices (`toolChoice`, decision KX9).
 */
const cookieLess =
  /^(?:reject(?: all)?(?: (?:non-?essential|optional|additional))?(?: cookies)?|decline(?: all)?(?: (?:optional|non-?essential))?(?: cookies)?|refuse(?: all)?(?: cookies)?|deny(?: all)?(?: cookies)?|(?:use |allow |accept )?(?:only )?(?:strictly )?(?:necessary|essential|required)(?: cookies)?(?: only)?|continue without (?:accepting|agreeing)|manage (?:my )?(?:cookies|cookie settings|cookie preferences|consent(?: preferences)?|preferences|settings|options|choices)|cookies? (?:settings|preferences|options)|(?:privacy|consent) (?:settings|preferences|choices)|your privacy choices|(?:customi[sz]e|personali[sz]e)(?: (?:cookies|settings|choices|my choices))?|(?:show |more )?(?:options|preferences|purposes))$/iu;
/**
 * Labels that name what they accept: cookies. A label is the one proof code has of what a button
 * does, so these alone pass the floor's own "accept" (decision KX9).
 */
const acceptsCookies =
  /^(?:accept(?: all)?(?: (?:the )?cookies)|allow(?: all)? cookies|i accept(?: all)? cookies|accept (?:all )?cookies (?:and|&) close)$/iu;
/**
 * A consent tool's own save and accept, which the floor reads as a setting or an acceptance:
 * taken as a cookie choice only inside that tool's own box (`boxTool`), never in a box that only
 * says "cookie" somewhere in its words (decision KX9; the first verifier's grant dialog, offer
 * letter and preferences modal).
 */
const toolChoice =
  /^(?:save (?:my )?(?:settings|preferences|choices|selection)|save (?:and|&) (?:close|exit)|confirm (?:my )?(?:choices|selection|preferences)|allow selection|accept selected|accept(?: all)?|accept (?:and|&) close|allow all|i accept)$/iu;
/** The description a consent tool adds to its button's name, after a comma or a dash. */
const toolDescription =
  /\s*[,–-]\s*opens? (?:the )?(?:cookie |privacy |consent )?(?:preference|preferences|consent|settings?)(?: cent(?:er|re))?(?: dialog| panel| menu| window)?\.?$/iu;
/** A box's words that say it is about cookies. */
const cookieBoxWords =
  /(?<![\p{L}\p{N}])(?:cookies?|consent preferences|privacy (?:choices|preferences)|tracking technologies)(?![\p{L}\p{N}])/iu;
/** A box's words that agree to a sale or a booking's terms: never a cookie box. */
const termsOfSale =
  /(?<![\p{L}\p{N}])(?:terms (?:and|&) conditions of (?:sale|carriage|booking)|terms of (?:sale|purchase|carriage|booking)|conditions of (?:sale|carriage)|fare rules|i agree to the (?:terms|conditions)|by (?:placing|completing|confirming) (?:your |this |the )?(?:order|booking|purchase|payment))(?![\p{L}\p{N}])/iu;
/** A box's words that name terms at all: only a choice that shares less is made in one. */
const namesTerms =
  /(?<![\p{L}\p{N}])(?:terms (?:and|&) conditions|terms of (?:service|use)|user agreement)(?![\p{L}\p{N}])/iu;
/** A page that takes a payment or places an order, by its own words. */
const paymentPage =
  /(?<![\p{L}\p{N}])(?:card number|cvv|cvc|pay now|place (?:your )?order|total due|amount due|due today|total to pay|grand total|order total)(?![\p{L}\p{N}])/iu;
/** A box's words that ask for a card or a password, whatever the box's fields say. */
const asksSecrets =
  /(?<![\p{L}\p{N}])(?:card number|cvv|cvc|security code|expiry date|password|one-time (?:code|password)|otp)(?![\p{L}\p{N}])/iu;
/**
 * A box's words that ask for more than cookies: access to an account or its data, an offer or a
 * contract, or a plan that bills. Such a box is never a cookie box, whatever else it says
 * (decision KX9: the first verifier's grant dialog, offer letter and free-trial page).
 */
const asksMoreThanCookies =
  /(?<![\p{L}\p{N}])(?:wants? to (?:access|read|see|view|use|manage|send|change|connect)|(?:access|connect) (?:to )?your (?:account|data|mail|e-?mail|inbox|contacts|calendar|files|drive|profile|photos)|offers? you|job offer|offer letter|accept the offer|sign (?:it|this|here|the)|signature|contract|subscription|subscribe|free trial|trial|billed|billing|(?:per|a|each) (?:month|week)|per year|\/(?:mo|month|yr|year)|membership|auto-?renews?)(?![\p{L}\p{N}])/iu;
/** Any amount at all: a currency sign, or a three-letter code in capitals, beside a number. */
const anyAmount =
  /(?:\p{Sc}|(?<![\p{L}])[A-Z]{3}(?![\p{L}]))\s?\d|\d[\d.,' ]*\s?(?:\p{Sc}|(?<![\p{L}])[A-Z]{3}(?![\p{L}]))/u;

/**
 * Whether a press is a choice in a cookie or consent box, which settles the box and commits them to
 * nothing (W19, ruling R3 of the first fixes round): the box's own choice by its whole label, in a
 * layer whose words are about cookies, holding no card field, password, amount or terms-of-sale
 * tick, and not on a sign-in consent address. A box that names terms takes only a choice that
 * shares less. With no box read, nothing says what the press sits in, so it is none.
 */
export function cookieChoice(
  target: PressTarget & { readonly pageText?: string | undefined }
) {
  const label = cookieLabel(target.name);
  const inTool = target.boxTool !== undefined;
  if (
    !cookieLess.test(label) &&
    !acceptsCookies.test(label) &&
    !(inTool && toolChoice.test(label))
  ) {
    return false;
  }
  if (consentPath.test(target.path ?? "")) return false;
  if (goesToCommit(target.goesTo)) return false;
  if ((target.boxHolds ?? []).length > 0) return false;
  const box = (target.boxText ?? target.nearText ?? "")
    .normalize("NFKC")
    .replace(/\s+/gu, " ");
  if (box.trim() === "") return false;
  if (!cookieBoxWords.test(box)) return false;
  if (
    amounts().test(box) ||
    anyAmount.test(box) ||
    termsOfSale.test(box) ||
    asksSecrets.test(box) ||
    asksMoreThanCookies.test(box)
  ) {
    return false;
  }
  // On a page that takes a payment, a press is read as one would be anywhere there: the box was
  // settled when the page was read, if it could be, and a label is no proof of what a button does.
  if (paymentPage.test(target.pageText ?? "")) return false;
  return cookieLess.test(label) || !namesTerms.test(box);
}

/** A press's label as a cookie choice reads it: once, with a consent tool's description off. */
function cookieLabel(name: string) {
  return nameOnce(name.normalize("NFKC")).replace(toolDescription, "").trim();
}

/**
 * Whether a cookie choice may stand before the floor's own lists (decision KX9): a label no floor
 * list reads as a commit, a label that names cookies, or a consent tool's own choice inside its own
 * box. Any other label the floor names ("Accept", "I agree", "Save my preferences", "Confirm")
 * commits by the floor, inside a box that mentions cookies or not, as on v0.26.0.
 */
function cookieChoiceBeforeFloor(
  target: PressTarget & { readonly pageText?: string | undefined }
) {
  if (!cookieChoice(target)) return false;
  const label = cookieLabel(target.name);
  if (acceptsCookies.test(label)) return true;
  // "Accept only necessary cookies" shares least, whatever the floor makes of its first word.
  if (cookieLess.test(label) && /necessary|essential|required/iu.test(label)) {
    return true;
  }
  if (target.boxTool !== undefined && toolChoice.test(label)) return true;
  return !(
    commits(target) ||
    commitsBySurroundings(target) ||
    accountActionOf(target.name, target.pageText) !== undefined
  );
}

/**
 * Whether a press commits them by what it is: its label, what is beside it, or where it goes, and
 * not only because the page around it talks of a cart or a total. On a real site these are never
 * pressed, and the rest are asked about as anywhere (decision RV1). A link that names what it
 * opens is none (BR11), and adding to a cart never is one: it is asked about, since a cart is
 * before the step before payment (BR4). A link code leaves to the decision model is read by its
 * words as any press is, so one the model reads as a commit is refused on a real site, as before.
 * A label with no letters says nothing anyone can read of what it does, an amount alone ("$547",
 * "₹4,523") included, so on a real site it is never pressed (RV1) and no download or upload makes
 * it (BW3); a day of a date picker's grid, by the date the page writes on it, is none (C3).
 */
export function commitsByName(target: PressTarget) {
  return byWhatItIs(target, unreadableLabel);
}

/**
 * Whether a press's question says it commits them (C3): `commitsByName`, less a label of an amount
 * alone ("$547", or "27 $547" where the page writes no date on the cell). Nothing reads such a
 * press as committing them, so it is asked as one that may, and its question's cause is the page
 * round it; on a real site it is still never pressed (RV1, C3's cold check).
 */
export function commitsByWhatItIs(target: PressTarget) {
  return byWhatItIs(target, symbolLabel);
}

/** A press by its label, what is beside it and where it goes, `letterless` reading a bare label. */
function byWhatItIs(
  target: PressTarget,
  letterless: (name: string) => boolean
) {
  if (linkReading(target) === "reads") return false;
  if (cookieChoiceBeforeFloor(target)) return false;
  if (commits(target) || commitsBySurroundings(target)) return true;
  if (plainNavigation(target.name, target.role) || dayOfAGrid(target)) {
    return false;
  }
  return goesToCommit(target.goesTo) || letterless(target.name);
}

/**
 * Whether a press commits them, as far as code can tell. A link that opens another page commits
 * as `linkReading` reads it, whatever the page around it says (BR4, BR11). Anything else commits
 * by the lists, by adding to a cart, or by being on a page about money, consent or an account
 * when its label is not plain navigation, a link that stays on its page included, and an empty or
 * symbol label too. What this cannot settle goes to the decision model, in the browser agent's
 * gate.
 */
/**
 * Choosing to check out as a guest, which makes no account and pays for nothing: "Continue as
 * Guest", "Checkout as guest", "Guest checkout", "Continue without an account", "Skip login". The
 * worker is told to take a guest checkout wherever a site offers one, and the live audit of
 * 2026-11-10 asked "Okay to press "Continue as Guest"… That commits you" on a store's checkout
 * login (decision FS11). Read whole, so "Continue as guest and pay" is not this.
 */
const guestCheckout =
  /^(?:(?:continue|check ?out|proceed|shop)\s+as\s+(?:a\s+)?guest(?:\s+user)?|guest\s+check ?out|check ?out\s+(?:as\s+)?(?:a\s+)?guest|(?:continue|proceed|check ?out)\s+without\s+(?:an?\s+)?(?:account|signing\s+(?:in|up)|sign[- ]?(?:in|up)|log(?:ging)?\s*in|login|registering|registration)|skip\s+(?:sign(?:ing)?[- ]?(?:in|up)|log(?:ging)?\s*in|login|registration))$/iu;

/** Whether a press only chooses a guest checkout (`guestCheckout`), read whole. */
export function choosesGuestCheckout(name: string) {
  return guestCheckout.test(
    nameOnce(name.normalize("NFKC").replace(/\s+/gu, " ").trim())
  );
}

export function commitsOnThisPage(
  target: PressTarget & { readonly pageText: string }
) {
  const link = linkReading(target);
  if (link !== undefined) return link === "commits";
  if (choosesGuestCheckout(target.name)) return false;
  // A cookie or consent box's own choice settles the box and commits them to nothing (W19), where
  // the floor's own lists do not read its label as a commit (KX9).
  if (cookieChoiceBeforeFloor(target)) return false;
  if (
    commits(target) ||
    commitsBySurroundings(target) ||
    addsToCart(target) ||
    addsAPaidAddOn(target.name) ||
    accountActionOf(target.name, target.pageText) !== undefined
  ) {
    return true;
  }
  if (plainNavigation(target.name, target.role)) return false;
  // A day the page's own date grid writes on the cell only moves the search, whatever the page
  // round it says (C3: two of Google Flights' days were asked as commits, 28).
  if (dayOfAGrid(target)) return false;
  // A place in a site's own region or city picker only says where they are (RR5: "Bengaluru" on
  // BookMyShow's "Popular Cities" was asked as a commit). Also a known city's name alone on a page
  // whose own words are a city picker, where the box round the button says only its name (FN8).
  if (picksAPlace.test(target.nearText ?? "")) return false;
  if (
    knownCity.test(nameOnce(target.name.trim())) &&
    picksAPlace.test(target.pageText)
  ) {
    return false;
  }
  // Enter in a search or place box runs the search, whatever the page around it says (RR5: "Enter
  // in Search for places, hotels and more" was asked as a commit on Google Hotels).
  const enteredIn = /^Enter in (.{1,120})$/su.exec(target.name)?.[1];
  if (enteredIn !== undefined && searchBox(enteredIn)) return false;
  // Enter in a box that suggests as it is typed into picks a suggestion, whatever its label says
  // (wave 6 leftover 12: Enter in a hotel's destination box, named by the place typed into it).
  if (
    enteredIn !== undefined &&
    (target.role === "combobox" || target.role === "searchbox")
  ) {
    return false;
  }
  // A label of a symbol or nothing commits wherever it is (RC1), an amount with an arrow beside it
  // included; an amount alone does only on a page about money, consent or an account, and is the
  // press model's to read anywhere else (C3).
  if (goesToCommit(target.goesTo) || symbolLabel(target.name)) return true;
  return pageAsksCommitment(target.pageText);
}

/** The box of a region, city or language picker, by its own words. */
const picksAPlace =
  /(?<![\p{L}\p{N}])(?:select (?:your )?(?:region|city|location|country|language)|popular cities|choose (?:your )?(?:city|region|location|country)|view all cities|change (?:your )?(?:city|location|region))(?![\p{L}\p{N}])/iu;

/**
 * The cities a site's own city picker shows, by name, in the founders' markets and the next ones
 * (FN8). Read only as a whole label, and only on a page whose words are a city picker.
 */
const knownCity =
  /^(?:mumbai|delhi(?:[- ]ncr)?|new delhi|ncr|bengaluru|bangalore|hyderabad|chennai|kolkata|pune|ahmedabad|chandigarh|kochi|jaipur|lucknow|gurugram|gurgaon|noida|goa|indore|bhopal|surat|nagpur|coimbatore|visakhapatnam|sydney|melbourne|brisbane|perth|adelaide|canberra|hobart|darwin|gold coast|new york|los angeles|chicago|san francisco|seattle|boston|austin|toronto|vancouver|montreal|singapore|dubai|london)$/iu;

/** A box whose label says it takes a search, a place or a date, where Enter only searches. */
function searchBox(label: string) {
  return (
    searchLabels.test(label.trim()) ||
    /(?<![\p{L}\p{N}])(?:search|where|destination|city|location|airport|origin|flying (?:from|to)|departure|arrival|check-in|check-out|dates?|guests?|travell?ers?)(?![\p{L}\p{N}])/iu.test(
      label
    )
  );
}

/**
 * Putting something in a cart, bag or basket, by its label or where it goes: it changes what they
 * are about to buy, so it is never read as plain navigation (BR4). Asked about as before, and not
 * refused on a real site by its name: a cart is still before the step before payment.
 */
const cartNames =
  /(?<![\p{L}\p{N}])(?:add (?:it |this |them )?to (?:my |your |the )?(?:shopping )?(?:cart|bag|basket|trolley)|add to wishlist and cart|in den warenkorb|ajouter au panier|aggiungi al carrello|añadir al carrito|agregar al carrito|adicionar ao carrinho|in winkelwagen|sepete ekle|कार्ट में जोड़ें)(?![\p{L}\p{N}])|カートに入れる|加入购物车|加入購物車/iu;
const cartAddress =
  /(?<![a-z\d])(?:cart\/add|add-?to-?cart|add_to_cart|addtocart|add-?to-?bag|addtobag|basket\/add|add-?to-?basket)(?![a-z\d])/iu;

/**
 * A paid add-on offered beside what they chose: a protection plan, a warranty, insurance, a gift
 * wrap, installation. It changes what is bought and what it costs, so it is always asked, and no
 * standing yes covers it, whatever the site (CO-6: Amazon's "Add protection", a ₹199 plan, read as
 * not committing). "No thanks" beside it stays plain navigation. Asked, never refused by its name:
 * the person may have asked for it.
 */
const addOnNames =
  /(?<![\p{L}\p{N}])(?:(?:yes,? )?add (?:a |an |the )?(?:\d{1,2}[- ]years? )?(?:(?:extended|accidental|damage|screen|theft|total|complete|travel) )*(?:protection|warranty|insurance|coverage|cover plan|care ?pack|applecare\+?|gift ?wrap(?:ping)?|installation|assembly)(?: plans?| packs?| packages?)?|(?:buy|get) (?:the |an? )?(?:extended )?(?:warranty|protection plan|insurance)|\d{1,2}[- ]years? (?:(?:extended|accidental|damage|screen|theft|total|complete) )*(?:protection|warranty)(?: plans?)? for|(?:with|plus|\+) (?:an? |the )?(?:\d{1,2}[- ]years? )?(?:(?:extended|accidental|damage) )*(?:protection|warranty|insurance)|protect (?:it|this|your (?:purchase|device|order|item)))(?![\p{L}\p{N}])/iu;

/** Whether a press adds a paid add-on to what they are buying (CO-6), by its label. */
export function addsAPaidAddOn(name: string) {
  return addOnNames.test(nameOnce(name.normalize("NFKC")));
}

/** Whether a press puts something in a cart, by its label or where it goes (BR4). */
export function addsToCart(target: {
  readonly name: string;
  readonly goesTo?: string | undefined;
}) {
  if (cartNames.test(target.name.normalize("NFKC"))) return true;
  if (target.goesTo === undefined || target.goesTo === "") return false;
  let address = target.goesTo;
  try {
    address = decodeURIComponent(target.goesTo);
  } catch {
    // An address that does not decode is read as it is.
  }
  return cartAddress.test(address);
}

/**
 * A link with words that opens another page, and nothing more: a product, a listing, a category,
 * a review page, or the same listing's next page, sort or filter (decisions BR4 and BR11, narrowing
 * RC1). Opening one is reading, so it is pressed with no question and no decision model, on a
 * store's page about a cart or a total as anywhere. See `linkReading`.
 */
export function opensAnotherPage(target: PressTarget) {
  return linkReading(target) === "reads";
}

/** What a link that opens another page does, as code reads it: commits, reads, or not for code. */
type LinkReading = "commits" | "reads" | "unsure";

/**
 * What a link with words that opens another page on the site does, by code alone (decisions BR4
 * and BR11), or undefined for any other press: a button, a link with no words, and a link that
 * stays on its own page (`#`, a script, the very address it is on), which acts as a button does
 * and is read as one. Another page is another path, or the same path with another query, as a
 * listing's next page, its sort and its filters are. Only a link's own address counts, never a
 * form's.
 *
 * It commits when it adds to a cart, its address orders, pays, books or subscribes (outside the
 * name of what a catalogue address opens), what is beside it pays or gives consent, or its words
 * are an instruction to commit (`actsAsItSays`). With no commit word it is reading. A commit word
 * in the name of what it opens ("Hardcover Book Set" to a product page) is reading too, and any
 * other is left to the decision model, which asks them on a yes, a failure or a late answer.
 */
function linkReading(target: PressTarget): LinkReading | undefined {
  if (target.role !== "link" || unreadableLabel(target.name)) return undefined;
  const goesTo = target.goesTo ?? "";
  if (!goesTo.startsWith("/")) return undefined;
  if (
    target.path !== undefined &&
    sameAddress(goesTo, `${target.path}${target.search ?? ""}`)
  ) {
    return undefined;
  }
  const words = wordsOf(target.name);
  if (
    addsToCart({ name: target.name, goesTo }) ||
    commitsBySurroundings(target) ||
    goesToCommit(besidesItsName(goesTo, words))
  ) {
    return "commits";
  }
  if (!commits(target)) return "reads";
  if (actsAsItSays(words)) return "commits";
  return namesWhatItOpens(goesTo, words) ? "reads" : "unsure";
}

/**
 * Whether a link goes to the address its page is on. A link's address is read to 300 characters
 * (`readTarget`), so a page's own longer one is compared as far as that goes.
 */
function sameAddress(goesTo: string, here: string) {
  return goesTo === here || (goesTo.length >= 300 && here.startsWith(goesTo));
}

/** An amount among a label's words, as one word. */
const amountWord = "¤";

/** A label's words, an amount as one (`amountWord`) and "&" as "and", at most 24 of them. */
function wordsOf(name: string) {
  return name
    .normalize("NFKC")
    .replace(amounts(), ` ${amountWord} `)
    .replaceAll("&", " and ")
    .split(/[^\p{L}\p{N}¤]+/u)
    .filter((word) => word !== "")
    .slice(0, 24);
}

/**
 * Where commit phrases stand among a label's words, by the floor's lists (`commits`): each the
 * fewest words that commit from where it starts. One whose next word undoes it, as "in" does
 * "Sign", is none.
 */
function commitSpans(words: readonly string[]) {
  const spans: { readonly start: number; readonly end: number }[] = [];
  const said = (from: number, to: number) =>
    commits({ name: words.slice(from, to).join(" ") });
  for (let start = 0; start < words.length; start += 1) {
    for (
      let end = start + 1;
      end <= Math.min(words.length, start + 4);
      end += 1
    ) {
      if (!said(start, end)) continue;
      // The phrase starts further on, and is found from there.
      if (end - start > 1 && said(start + 1, end)) break;
      if (end === words.length || said(start, end + 1)) {
        spans.push({ start, end });
      }
      break;
    }
  }
  return spans;
}

/** Words that only say when or how a press does what it says: "Buy now", "Book online". */
const whenWords: ReadonlySet<string> = new Set([
  "now",
  "today",
  "here",
  "online",
  "instantly",
  "securely",
  "jetzt",
  "sofort",
  "maintenant",
  "ahora",
  "agora",
  "adesso",
  "अभी",
  "今すぐ",
  "立即",
]);
/** Words that only point at or join what a press acts on: "Reserve a table", "Pay with card". */
const pointingWords: ReadonlySet<string> = new Set([
  "a",
  "an",
  "the",
  "this",
  "that",
  "it",
  "them",
  "my",
  "your",
  "our",
  "for",
  "with",
  "and",
  "und",
  "et",
  "y",
]);
/** Words that lead to the commit a step goes on to: "Go to checkout", "Review and pay". */
const leadingWords: ReadonlySet<string> = new Set([
  "to",
  "and",
  "then",
  "zur",
  "zum",
  "und",
  "et",
  "y",
]);

/**
 * Whether a link's words are an instruction to commit, and not a name with a commit word in it
 * (decision BR11): a commit phrase that opens them with at most one more word besides words of
 * when, how or what ("Buy now", "Pay ₹8,999", "Reserve a table", "Book tickets"); one with a word
 * of when or how straight after it ("1-Click Buy Now"); one that closes them after "to" or "and",
 * one word between at most ("Go to checkout", "Proceed to secure checkout", "Review and pay"); or
 * one with an amount straight after it ("Book for ₹4,500"). "Hardcover Book Set", "Pay as you go
 * SIM" and "Checkout Counter Stand" are names.
 */
function actsAsItSays(words: readonly string[]) {
  const lower = words.map((word) => word.toLowerCase());
  const said = (word: string) =>
    word !== amountWord && !pointingWords.has(word) && !whenWords.has(word);
  return commitSpans(words).some(({ start, end }) => {
    const after = lower.slice(end);
    const rest = after.filter(said);
    const before = lower.slice(0, start);
    return (
      (start === 0 && rest.length <= 1) ||
      whenWords.has(after[0] ?? "") ||
      (rest.length === 0 &&
        (leadingWords.has(before.at(-1) ?? "") ||
          leadingWords.has(before.at(-2) ?? ""))) ||
      after[0] === amountWord ||
      (pointingWords.has(after[0] ?? "") && after[1] === amountWord)
    );
  });
}

/**
 * A part of an address that says a catalogue opens there: a product, an item, a collection or a
 * category, as the main store platforms write them (`/products/`, `/dp/`, `/p/`, `/itm/`,
 * `/collections/`, `/category/`).
 */
const catalogueMark =
  /^(?:products?|p|dp|itm|items?|collections?|categor(?:y|ies)|c|shop|catalog(?:ue)?)$/iu;

/** Small words an address keeps or leaves out of a name, which say nothing of which thing it is. */
const joiningWords: ReadonlySet<string> = new Set([
  "a",
  "an",
  "the",
  "of",
  "and",
  "for",
  "with",
  "in",
  "on",
  "to",
  "by",
]);

function decoded(address: string) {
  try {
    return decodeURIComponent(address);
  } catch {
    // An address that does not decode is read as it is.
    return address;
  }
}

/** Whether a part of an address spells two or more of a link's own words and nothing else. */
function spells(part: string, own: ReadonlySet<string>) {
  const pieces = part
    .toLowerCase()
    .split(/[-_.+~]+/u)
    .filter((piece) => piece !== "" && !joiningWords.has(piece));
  return pieces.length >= 2 && pieces.every((piece) => own.has(piece));
}

const ownWords = (words: readonly string[]) =>
  new Set(words.map((word) => word.toLowerCase()));

/**
 * A link's address with the name of what a catalogue address opens taken out, where that name
 * spells the link's own words: "/products/checkout-counter-stand" for "Checkout Counter Stand" is
 * a product page, and its "checkout" is the product's name. Any other address, a one-word name
 * and every query are read whole, so "/products/order" still orders.
 */
function besidesItsName(goesTo: string, words: readonly string[]) {
  const address = decoded(goesTo);
  const cut = address.search(/[?#]/u);
  const parts = (cut === -1 ? address : address.slice(0, cut)).split("/");
  if (!parts.some((part) => catalogueMark.test(part))) return address;
  const own = ownWords(words);
  const kept = parts.filter((part) => !spells(part, own)).join("/");
  return cut === -1 ? kept : `${kept}${address.slice(cut)}`;
}

/**
 * Whether a link's words, with a commit word among them that is no instruction, are the name of
 * what it opens: three words or more to a catalogue address, or an address whose own words spell
 * them, as "/recipe-book" does "Recipe Book" (BR11).
 */
function namesWhatItOpens(goesTo: string, words: readonly string[]) {
  const address = decoded(goesTo);
  const cut = address.search(/[?#]/u);
  const parts = (cut === -1 ? address : address.slice(0, cut))
    .split("/")
    .filter((part) => part !== "");
  const named = words.filter((word) => word !== amountWord);
  if (named.length >= 3 && parts.some((part) => catalogueMark.test(part))) {
    return true;
  }
  const own = ownWords(named);
  return parts.some((part) => spells(part, own));
}

/**
 * Words in the address a link or a form goes to that say it orders, pays or subscribes, read as
 * whole parts of the path and query: `/order-now?sku=1`, `/checkout`, `/checkouts/c/…`,
 * `/gp/buy/`, `?action=pay`. "orders" is left out, so an order history is not one.
 */
const commitAddress =
  /(?<![a-z\d])(?:order|place-?order|buy|buy-?now|checkouts?|check-out|pay|pay-?now|payment|purchase|subscribe|book-?now|reserve(?:-?now)?|confirm)(?![a-z\d])/iu;

/**
 * A product page whose address ends in its item number and then `buy`, as Myntra writes every one:
 * `/tshirts/roadster/roadster-men-white--pure-cotton-t-shirt/2275365/buy`, read off a real listing
 * on 2026-11-09 (RR5). That `buy` names the page, and opening it buys nothing.
 */
const itemPageBuy = /\/\d{5,}\/buy\/?(?=$|[?#])/u;

/**
 * Whether a press goes to an address that orders, pays or subscribes (RC1). A path and query, as
 * a target's `goesTo` holds them; the browser's own navigate asks it of an address's path too, so
 * typing such an address is never a way round the press that asks (cold audit 233).
 */
export function goesToCommit(goesTo: string | undefined) {
  if (goesTo === undefined || goesTo === "") return false;
  const address = decoded(goesTo).replace(itemPageBuy, (part) =>
    part.replace(/buy\/?$/u, "")
  );
  return commitAddress.test(address);
}

// Going on to a seller's own site (F03, decision KF5) ---------------------------------------

/** A bare onward label beside a seller's offer: Google's booking options say "Continue". */
const onwardLabel =
  /^(?:continue|select|view(?: deal| offer| site)?|see deal|go to (?:site|seller|airline)|visit (?:the )?(?:site|seller|airline|website))[.!]?$/iu;
/** A redirect a search page sends a seller's link through: Google's `/travel/clk`, `/aclk`. */
const redirectPath = /^\/(?:travel\/clk|clk|aclk|redirect|out|go)(?:\/|$|\?)/iu;

/**
 * Whether a press only goes on to a seller's own site from a page that lists sellers, as Google's
 * booking options do: "Continue" beside "Book with Air India", or "Book with Air India" itself,
 * as a link to the seller's site or through the search's redirect. That chooses where to buy and
 * commits nothing: the seller's own pages, where anything that books or pays is asked about,
 * come next (F03; known issue "the onward button was blocked"). Never where the address itself
 * orders, pays or books (`goesToCommit`), never a label with commit words beyond the seller's
 * ("Book with Air India and pay"), and never a press that stays on the page's own site.
 */
export function goesOnToSeller(target: {
  readonly name: string;
  readonly role?: string | undefined;
  readonly origin: string;
  readonly nearText?: string | undefined;
  readonly goesTo?: string | undefined;
  /** The origin `goesTo` is on, where the browser read it off the page's own (cold audit 100). */
  readonly goesToOrigin?: string | undefined;
}) {
  if (target.goesTo === undefined || target.goesTo === "") return false;
  if (goesToCommit(target.goesTo)) return false;
  if (sellerChosenBy(target) === undefined) return false;
  let to: URL;
  try {
    to = new URL(target.goesTo, target.goesToOrigin ?? target.origin);
  } catch {
    return false;
  }
  const here = siteOf(hostOfAddress(target.origin) ?? "");
  const there = siteOf(to.hostname);
  if (there !== "" && there !== here) return true;
  return there === here && redirectPath.test(`${to.pathname}${to.search}`);
}

/**
 * The seller a press chooses from a page that lists sellers, or undefined (F03, QB1): "Book with"
 * a seller by its own words, or a bare "Continue" beside such a line. Never a seller
 * with words that pay, place or book. Where the press then took the browser is what says it
 * handed the booking on (`browser_act`), never these words alone.
 */
export function sellerChosenBy(target: {
  readonly name: string;
  readonly nearText?: string | undefined;
}) {
  const label = nameOnce(
    target.name.normalize("NFKC").replace(/\s+/gu, " ").trim()
  );
  const seller =
    sellerOf(label) ??
    (onwardLabel.test(label)
      ? linesOf(target.nearText ?? "")
          .map((line) => sellerOf(line.trim()))
          .find((named) => named !== undefined)
      : undefined);
  return seller === undefined || paysOrPlaces.test(seller) ? undefined : seller;
}

/**
 * A label with no letters in it that is not plain navigation: an arrow forward, a tick, a cart
 * picture with no words, a price or a day with its fare, or nothing at all. Nothing anyone can read
 * says what it does, so on a real site it is never pressed (RV1, `commitsByName`), and links read
 * it as saying nothing of where they go.
 */
function unreadableLabel(name: string) {
  return !/\p{L}/u.test(name.normalize("NFKC"));
}

/**
 * A label of an amount alone, as a price, a day with its fare or a seat with its fare is written:
 * digits, with a currency's sign, spaces and a number's own separators, and nothing else ("$547",
 * "27 $547", "₹4,523", "25 ₹150").
 */
function amountAlone(name: string) {
  const label = name.normalize("NFKC").trim();
  return /\p{Nd}/u.test(label) && /^[\p{Nd}\p{Sc}\s.,'’]+$/u.test(label);
}

/**
 * A label with no letters that is not an amount alone: an arrow forward, a tick, a cart picture
 * with no words, an amount with an arrow or any other mark beside it ("₹4,523 →"), or nothing at
 * all. What it does cannot be read, so it is asked about as a press that commits, wherever it is,
 * and no model guesses (RC1: an arrow link that ordered, read by both models as no commit). An
 * amount alone says something a model can read: off a page about money, consent or an account it
 * goes to the press model, which asks them on a yes, a likely yes or no answer, and on such a page
 * it asks by code (C3).
 */
function symbolLabel(name: string) {
  return unreadableLabel(name) && !amountAlone(name);
}

/** A day of the month, with at most a fare after it: "27", "27 $547", "27 ₹4,523". */
const dayWithFare = /^(\d{1,2})(?: (.{1,40}))?$/u;
/** One amount and nothing else, as a date picker writes a day's fare. */
const oneAmount = new RegExp(
  String.raw`^(?:${currencyMark}\s?(?:${groupedNumber})|(?:${groupedNumber})\s?${currencyMark})$`,
  "iu"
);

/**
 * A day of a date picker's grid, as the page itself says (C3): the press's label is a day of the
 * month with at most its fare ("27 $547"), and the page writes that very day as a date on the cell
 * it is (`ElementTarget.dayOf`: an ISO date in the cell's markup, among at least seven days in a
 * row of one grid). The markup is the positive proof and the label only agrees with it, so a seat
 * map's "27 ₹150", which carries no date, is no day. Choosing a day only moves the search: the side
 * by side asked "That commits you" for two of Google Flights' days (28).
 */
export function dayOfAGrid(target: {
  readonly name: string;
  readonly dayOf?: string | undefined;
}) {
  const day = /^\d{4}-\d{2}-(\d{2})$/u.exec(target.dayOf ?? "")?.[1];
  if (day === undefined) return false;
  const found = dayWithFare.exec(
    nameOnce(target.name.normalize("NFKC").replace(/\s+/gu, " ").trim())
  );
  if (!found) return false;
  const fare = found[2];
  return (
    (fare === undefined || oneAmount.test(fare)) &&
    Number(found[1]) === Number(day)
  );
}
