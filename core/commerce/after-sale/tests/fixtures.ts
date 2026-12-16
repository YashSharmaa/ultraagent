/**
 * Made-up orders, one per store and country, and the order mails each store would send about it:
 * placed, shipped, delivered, cancelled, return started and refunded. Every id, number, name and
 * amount is invented; the wording is each kind's common wording, not any store's own template.
 */
import type { MailMessage } from "../../../ports/mail";
import type { CourierId } from "../../../ports/parcels";
import { originOfSite } from "../stores";
import type { AfterSaleCountry } from "../stores";

export interface MadeUpOrder {
  readonly store: string;
  readonly country: AfterSaleCountry;
  readonly sender: string;
  readonly orderId: string;
  readonly courier: CourierId;
  readonly courierName: string;
  readonly trackingNumber: string;
  readonly sign: string;
  readonly total: string;
  readonly totalMinor: number;
  readonly currency: string;
  /** For a Shopify store: its own order status page. */
  readonly statusPage?: string | undefined;
}

export const madeUpOrders: readonly MadeUpOrder[] = [
  {
    store: "amazon",
    country: "US",
    sender: "Amazon.com <auto-confirm@amazon.com>",
    orderId: "112-1234567-7654321",
    courier: "ups",
    courierName: "UPS",
    trackingNumber: "1Z999AA10123456784",
    sign: "$",
    total: "45.99",
    totalMinor: 4599,
    currency: "USD",
  },
  {
    store: "amazon",
    country: "AU",
    sender: "Amazon.com.au <order-update@amazon.com.au>",
    orderId: "250-7654321-1234567",
    courier: "auspost",
    courierName: "Australia Post",
    trackingNumber: "LX123456789AU",
    sign: "$",
    total: "59.00",
    totalMinor: 5900,
    currency: "AUD",
  },
  {
    store: "amazon",
    country: "IN",
    sender: "Amazon.in <shipment-tracking@amazon.in>",
    orderId: "404-1111111-2222222",
    courier: "delhivery",
    courierName: "Delhivery",
    trackingNumber: "1234567890123",
    sign: "₹",
    total: "1,299",
    totalMinor: 129_900,
    currency: "INR",
  },
  {
    store: "flipkart",
    country: "IN",
    sender: "Flipkart <no-reply@nct.flipkart.com>",
    orderId: "OD123456789012345678",
    courier: "bluedart",
    courierName: "Blue Dart",
    trackingNumber: "12345678901",
    sign: "Rs.",
    total: "2,499",
    totalMinor: 249_900,
    currency: "INR",
  },
  {
    store: "myntra",
    country: "IN",
    sender: "Myntra <updates@myntra.com>",
    orderId: "1234567-7654321-1111111",
    courier: "delhivery",
    courierName: "Delhivery",
    trackingNumber: "9876543210987",
    sign: "₹",
    total: "899",
    totalMinor: 89_900,
    currency: "INR",
  },
  {
    store: "meesho",
    country: "IN",
    sender: "Meesho <noreply@meesho.com>",
    orderId: "123456789012_1",
    courier: "delhivery",
    courierName: "Delhivery",
    trackingNumber: "1122334455667",
    sign: "₹",
    total: "349",
    totalMinor: 34_900,
    currency: "INR",
  },
  {
    store: "walmart",
    country: "US",
    sender: "Walmart.com <help@walmart.com>",
    orderId: "2000123-45678901",
    courier: "fedex",
    courierName: "FedEx",
    trackingNumber: "123456789012",
    sign: "$",
    total: "89.50",
    totalMinor: 8950,
    currency: "USD",
  },
  {
    store: "target",
    country: "US",
    sender: "Target <orders@oe.target.com>",
    orderId: "912345678901234",
    courier: "usps",
    courierName: "USPS",
    trackingNumber: "9400111899223197428490",
    sign: "$",
    total: "32.10",
    totalMinor: 3210,
    currency: "USD",
  },
  {
    store: "bestbuy",
    country: "US",
    sender: "Best Buy <BestBuyInfo@emailinfo.bestbuy.com>",
    orderId: "BBY01-806123456789",
    courier: "ups",
    courierName: "UPS",
    trackingNumber: "1Z999AA10198765432",
    sign: "$",
    total: "249.99",
    totalMinor: 24_999,
    currency: "USD",
  },
  {
    store: "ebay",
    country: "US",
    sender: "eBay <ebay@ebay.com>",
    orderId: "12-34567-89012",
    courier: "usps",
    courierName: "USPS",
    trackingNumber: "9205590164917312751089",
    sign: "US $",
    total: "18.75",
    totalMinor: 1875,
    currency: "USD",
  },
  {
    store: "ebay",
    country: "AU",
    sender: "eBay <ebay@ebay.com.au>",
    orderId: "23-45678-90123",
    courier: "auspost",
    courierName: "Australia Post",
    trackingNumber: "RR987654321AU",
    sign: "AU $",
    total: "42.00",
    totalMinor: 4200,
    currency: "AUD",
  },
  {
    store: "jbhifi",
    country: "AU",
    sender: "JB Hi-Fi <online@jbhifi.com.au>",
    orderId: "JB12345678",
    courier: "auspost",
    courierName: "Australia Post",
    trackingNumber: "CP123456789AU",
    sign: "$",
    total: "199.00",
    totalMinor: 19_900,
    currency: "AUD",
  },
  {
    store: "kmart-au",
    country: "AU",
    sender: "Kmart <orders@kmart.com.au>",
    orderId: "KM20261114",
    courier: "auspost",
    courierName: "Australia Post",
    trackingNumber: "LZ555666777AU",
    sign: "$",
    total: "25.00",
    totalMinor: 2500,
    currency: "AUD",
  },
  {
    store: "shopify",
    country: "US",
    sender: "Sample Goods <store@samplegoods.example>",
    orderId: "1001",
    courier: "dhl",
    courierName: "DHL",
    trackingNumber: "1234567890",
    sign: "$",
    total: "64.00",
    totalMinor: 6400,
    currency: "USD",
    statusPage: new URL(
      "/12345678/orders/0123456789abcdef0123456789abcdef",
      originOfSite("samplegoods.example")
    ).href,
  },
];

const at = (day: string) => `${day}T09:30:00Z`;

/** The six mails a store sends about one order, oldest first. */
export function mailsOf(order: MadeUpOrder): MailMessage[] {
  const money = `${order.sign}${order.total}`;
  const label = order.store === "shopify" ? `#${order.orderId}` : order.orderId;
  const status = order.statusPage
    ? `\nView your order: ${order.statusPage}`
    : "";
  const mail = (
    id: string,
    day: string,
    subject: string,
    body: string
  ): MailMessage => ({
    id: `${order.store}-${order.country}-${id}`,
    threadId: `t-${id}`,
    from: order.sender,
    to: "buyer@example.com",
    subject,
    date: at(day),
    messageId: `<${id}@example.invalid>`,
    snippet: "",
    labels: [],
    body: `${body}${status}`,
    attachments: [],
  });
  return [
    mail(
      "placed",
      "2026-11-01",
      `Your order ${label}`,
      [
        "Thank you for your order.",
        `Order number: ${label}`,
        "Item: Sample Kettle 1.7L",
        `Order total: ${money}`,
        "Includes a 1-year manufacturer warranty.",
      ].join("\n")
    ),
    mail(
      "shipped",
      "2026-11-02",
      `Your order ${label} has shipped`,
      [
        `Good news: your order has shipped with ${order.courierName}.`,
        `Tracking number: ${order.trackingNumber}`,
        "Arriving November 6, 2026",
        `Order #${order.orderId}`,
      ].join("\n")
    ),
    mail(
      "delivered",
      "2026-11-05",
      "Your package was delivered",
      [
        `Order ${label} was delivered today.`,
        "Eligible for return until December 5, 2026.",
        `Return shipping fee: ${order.sign}0.00 for most items.`,
      ].join("\n")
    ),
    mail(
      "cancelled",
      "2026-11-06",
      `Order ${label} cancelled`,
      [`Your order ${label} has been cancelled.`].join("\n")
    ),
    mail(
      "return",
      "2026-11-07",
      "Return request received",
      [
        `Your return request has been created for order ${label}.`,
        "Return ID: R-55501",
        "Drop-off code: shown in the app",
      ].join("\n")
    ),
    mail(
      "refund",
      "2026-11-12",
      "Refund issued",
      [`Your refund of ${money} has been issued for order ${label}.`].join("\n")
    ),
  ];
}
