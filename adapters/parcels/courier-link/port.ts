/**
 * Each courier's own tracking page for one parcel, for the person to open with one tap. Nothing is
 * sent from here and nothing is read: a link proves nothing about where the parcel is, so its
 * reading says `unknown` and carries only the link.
 */
import { PortError } from "@core/ports/common";
import { courierIds } from "@core/ports/parcels";
import type { CourierId, ParcelsPort } from "@core/ports/parcels";

const pages: Readonly<Record<CourierId, (number: string) => string>> = {
  usps: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`,
  ups: (n) => `https://www.ups.com/track?tracknum=${n}`,
  fedex: (n) => `https://www.fedex.com/fedextrack/?trknbr=${n}`,
  dhl: (n) =>
    `https://www.dhl.com/global-en/home/tracking/tracking-express.html?submit=1&tracking-id=${n}`,
  auspost: (n) => `https://auspost.com.au/mypost/track/details/${n}`,
  delhivery: (n) => `https://www.delhivery.com/track-v2/package/${n}`,
  bluedart: (n) =>
    `https://www.bluedart.com/web/guest/trackdartresultthirdparty?trackFor=0&trackNo=${n}`,
};

/** Only letters and digits reach a link: a number is never a way to change the address. */
const safeNumber = /^[A-Z0-9]{6,40}$/u;

export function courierPage(carrier: CourierId, trackingNumber: string) {
  const number = trackingNumber.replace(/[\s-]+/gu, "").toUpperCase();
  if (!safeNumber.test(number)) {
    throw new PortError("parcels.bad_number", "That is not a tracking number.");
  }
  return pages[carrier](encodeURIComponent(number));
}

export function createCourierLinkPort(): ParcelsPort {
  return {
    carriers: courierIds,
    reads: "link",
    track: (query) =>
      Promise.resolve({
        carrier: query.carrier,
        trackingNumber: query.trackingNumber,
        stage: "unknown",
        events: [],
        source: "courier-link",
        link: courierPage(query.carrier, query.trackingNumber),
      }),
  };
}
