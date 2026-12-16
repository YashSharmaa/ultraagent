/**
 * Where someone probably is, going by their number. Nothing here is known: a number says where
 * it was issued, and people move and travel. So what this gives is stored as assumed, a model
 * is told so, and anything they say takes its place.
 */
import { parsePhoneNumberFromString } from "libphonenumber-js/min";

/**
 * Countries with one civil time for nearly everyone, from tzdata's `zone.tab` (2026f): those
 * listing one zone or several on one offset, and those where a second zone holds a few islands
 * or a sliver of people, such as Spain's Canaries. Wrong by an hour for those few, and they can
 * say so. Left out on purpose: AQ, AU, CA, CD, FM, GL, ID, KI, MX, PF, RU, UM and US.
 */
const oneZoneCountries: ReadonlyMap<string, string> = new Map(
  `
AD Europe/Andorra AE Asia/Dubai AF Asia/Kabul AG America/Antigua AI America/Anguilla
AL Europe/Tirane AM Asia/Yerevan AO Africa/Luanda AR America/Argentina/Buenos_Aires
AS Pacific/Pago_Pago AT Europe/Vienna AW America/Aruba AX Europe/Mariehamn AZ Asia/Baku
BA Europe/Sarajevo BB America/Barbados BD Asia/Dhaka BE Europe/Brussels
BF Africa/Ouagadougou BG Europe/Sofia BH Asia/Bahrain BI Africa/Bujumbura
BJ Africa/Porto-Novo BL America/St_Barthelemy BM Atlantic/Bermuda BN Asia/Brunei
BO America/La_Paz BQ America/Kralendijk BS America/Nassau BT Asia/Thimphu BW Africa/Gaborone
BY Europe/Minsk BZ America/Belize CC Indian/Cocos CF Africa/Bangui CG Africa/Brazzaville
CH Europe/Zurich CI Africa/Abidjan CK Pacific/Rarotonga CL America/Santiago CM Africa/Douala
CN Asia/Shanghai CO America/Bogota CR America/Costa_Rica CU America/Havana
CV Atlantic/Cape_Verde CW America/Curacao CX Indian/Christmas CY Asia/Nicosia
CZ Europe/Prague DE Europe/Berlin DJ Africa/Djibouti DK Europe/Copenhagen
DM America/Dominica DO America/Santo_Domingo DZ Africa/Algiers EC America/Guayaquil
EE Europe/Tallinn EG Africa/Cairo EH Africa/El_Aaiun ER Africa/Asmara ES Europe/Madrid
ET Africa/Addis_Ababa FI Europe/Helsinki FJ Pacific/Fiji FK Atlantic/Stanley
FO Atlantic/Faroe FR Europe/Paris GA Africa/Libreville GB Europe/London GD America/Grenada
GE Asia/Tbilisi GF America/Cayenne GG Europe/Guernsey GH Africa/Accra GI Europe/Gibraltar
GM Africa/Banjul GN Africa/Conakry GP America/Guadeloupe GQ Africa/Malabo GR Europe/Athens
GS Atlantic/South_Georgia GT America/Guatemala GU Pacific/Guam GW Africa/Bissau
GY America/Guyana HK Asia/Hong_Kong HN America/Tegucigalpa HR Europe/Zagreb
HT America/Port-au-Prince HU Europe/Budapest IE Europe/Dublin IL Asia/Jerusalem
IM Europe/Isle_of_Man IN Asia/Kolkata IO Indian/Chagos IQ Asia/Baghdad IR Asia/Tehran
IS Atlantic/Reykjavik IT Europe/Rome JE Europe/Jersey JM America/Jamaica JO Asia/Amman
JP Asia/Tokyo KE Africa/Nairobi KG Asia/Bishkek KH Asia/Phnom_Penh KM Indian/Comoro
KN America/St_Kitts KP Asia/Pyongyang KR Asia/Seoul KW Asia/Kuwait KY America/Cayman
KZ Asia/Almaty LA Asia/Vientiane LB Asia/Beirut LC America/St_Lucia LI Europe/Vaduz
LK Asia/Colombo LR Africa/Monrovia LS Africa/Maseru LT Europe/Vilnius LU Europe/Luxembourg
LV Europe/Riga LY Africa/Tripoli MA Africa/Casablanca MC Europe/Monaco MD Europe/Chisinau
ME Europe/Podgorica MF America/Marigot MG Indian/Antananarivo MH Pacific/Majuro
MK Europe/Skopje ML Africa/Bamako MM Asia/Yangon MN Asia/Ulaanbaatar MO Asia/Macau
MP Pacific/Saipan MQ America/Martinique MR Africa/Nouakchott MS America/Montserrat
MT Europe/Malta MU Indian/Mauritius MV Indian/Maldives MW Africa/Blantyre
MY Asia/Kuala_Lumpur MZ Africa/Maputo NA Africa/Windhoek NC Pacific/Noumea NE Africa/Niamey
NF Pacific/Norfolk NG Africa/Lagos NI America/Managua NL Europe/Amsterdam NO Europe/Oslo
NP Asia/Kathmandu NR Pacific/Nauru NU Pacific/Niue NZ Pacific/Auckland OM Asia/Muscat
PA America/Panama PE America/Lima PG Pacific/Port_Moresby PH Asia/Manila PK Asia/Karachi
PL Europe/Warsaw PM America/Miquelon PN Pacific/Pitcairn PR America/Puerto_Rico PS Asia/Gaza
PT Europe/Lisbon PW Pacific/Palau PY America/Asuncion QA Asia/Qatar RE Indian/Reunion
RO Europe/Bucharest RS Europe/Belgrade RW Africa/Kigali SA Asia/Riyadh
SB Pacific/Guadalcanal SC Indian/Mahe SD Africa/Khartoum SE Europe/Stockholm
SG Asia/Singapore SH Atlantic/St_Helena SI Europe/Ljubljana SJ Arctic/Longyearbyen
SK Europe/Bratislava SL Africa/Freetown SM Europe/San_Marino SN Africa/Dakar
SO Africa/Mogadishu SR America/Paramaribo SS Africa/Juba ST Africa/Sao_Tome
SV America/El_Salvador SX America/Lower_Princes SY Asia/Damascus SZ Africa/Mbabane
TC America/Grand_Turk TD Africa/Ndjamena TF Indian/Kerguelen TG Africa/Lome TH Asia/Bangkok
TJ Asia/Dushanbe TK Pacific/Fakaofo TL Asia/Dili TM Asia/Ashgabat TN Africa/Tunis
TO Pacific/Tongatapu TR Europe/Istanbul TT America/Port_of_Spain TV Pacific/Funafuti
TW Asia/Taipei TZ Africa/Dar_es_Salaam UA Europe/Kyiv UG Africa/Kampala
UY America/Montevideo UZ Asia/Tashkent VA Europe/Vatican VC America/St_Vincent
VE America/Caracas VG America/Tortola VI America/St_Thomas VN Asia/Ho_Chi_Minh
VU Pacific/Efate WF Pacific/Wallis WS Pacific/Apia YE Asia/Aden YT Indian/Mayotte
ZA Africa/Johannesburg ZM Africa/Lusaka ZW Africa/Harare
`
    .trim()
    .split("\n")
    .flatMap((line) => {
      const parts = line.split(" ");
      return parts.flatMap((part, index): [string, string][] =>
        index % 2 === 0 ? [[part, parts[index + 1] ?? ""]] : []
      );
    })
);

const fromCodes = (zone: string, codes: string) =>
  codes
    .trim()
    .split(/\s+/u)
    .map((code): [string, string] => [code, zone]);

/**
 * US and Canadian area codes, each to the zone most of its people live in. A few cross a line:
 * 850 in Florida, 208 in Idaho, 605 in South Dakota and 807 in Ontario among them. Those get
 * the bigger side. Overlays get the zone of the code they overlay, and a number that is not
 * tied to a place (toll free, 5XX, 6XX in Canada) and Canada's 867, which spans the whole north,
 * are not here at all.
 */
const northAmericanAreas: ReadonlyMap<string, string> = new Map([
  ...fromCodes(
    "America/New_York",
    `
    203 475 860 959 302 202 771 239 305 321 324 352 386 407 561 645 656 689 727 728 754 772 786
    813 863 904 941 954 229 404 470 478 678 706 762 770 912 943 260 317 463 574 765 812 930 502
    606 859 207 227 240 301 410 443 667 339 351 413 508 617 774 781 857 978 231 248 269 313 517
    586 616 679 734 810 906 947 989 603 201 551 609 640 732 848 856 862 908 973 212 315 329 332
    347 363 465 516 518 585 607 624 631 646 680 716 718 838 845 914 917 929 934 252 336 472 704
    743 828 910 919 980 984 216 220 234 283 326 330 380 419 436 440 513 567 614 740 937 215 223
    267 272 412 445 484 570 582 610 717 724 814 835 878 401 803 821 839 843 854 864 423 729 865
    802 276 434 540 571 686 703 757 804 826 948 304 681
    `
  ),
  ...fromCodes(
    "America/Chicago",
    `
    205 251 256 334 483 659 938 327 479 501 870 217 224 309 312 331 447 464 618 630 708 730 773
    779 815 847 861 872 219 319 515 563 641 712 316 620 785 913 270 364 225 318 337 457 504 985
    218 320 507 612 651 763 924 952 228 601 662 769 235 314 417 557 573 636 660 816 975 308 402
    531 701 405 539 572 580 918 605 615 629 731 901 931 210 214 254 281 325 346 361 409 430 432
    469 512 682 713 726 737 806 817 830 832 903 936 940 945 956 972 979 262 274 353 414 534 608
    715 920 448 850
    `
  ),
  ...fromCodes(
    "America/Denver",
    "303 719 720 748 970 983 208 986 406 505 575 385 435 801 307 915"
  ),
  ...fromCodes("America/Phoenix", "480 520 602 623 928"),
  ...fromCodes(
    "America/Los_Angeles",
    `
    209 213 279 310 323 341 350 357 369 408 415 424 442 510 530 559 562 619 626 628 650 657 661
    669 707 714 738 747 760 805 818 820 831 837 840 858 909 916 925 949 951 702 725 775 458 503
    541 971 206 253 360 425 509 564
    `
  ),
  ...fromCodes("America/Anchorage", "907"),
  ...fromCodes("Pacific/Honolulu", "808"),
  ...fromCodes("America/Vancouver", "236 250 257 604 672 778"),
  ...fromCodes("America/Edmonton", "368 403 587 780 825"),
  ...fromCodes("America/Regina", "306 474 639"),
  ...fromCodes("America/Winnipeg", "204 431 584"),
  ...fromCodes(
    "America/Toronto",
    `
    226 249 289 343 365 382 416 437 519 548 613 647 683 705 742 753 807 905 942 263 273 354 367
    418 438 450 468 514 579 581 819 873
    `
  ),
  ...fromCodes("America/Moncton", "428 506"),
  ...fromCodes("America/Halifax", "782 902"),
  ...fromCodes("America/St_Johns", "709 879"),
]);

/**
 * Brazil's two digit codes. Moving a number between them is not allowed, so they say more than
 * an American area code does. Most of the country is on one time and these are the rest.
 */
const brazilianAreas: ReadonlyMap<string, string> = new Map([
  ...fromCodes("America/Rio_Branco", "68"),
  ...fromCodes("America/Manaus", "92 97 95 69 65 66 67"),
]);

/**
 * The zones on `oneZoneCountries` whose country is its one city, a fact of geography and no reading
 * of words (EVA7): a city-state or territory where the zone's city is where everyone is. Nothing in
 * tzdata or here says how many large cities a country has, so this short list says it.
 */
const cityStateZones: ReadonlySet<string> = new Set([
  "Asia/Singapore",
  "Asia/Hong_Kong",
  "Asia/Macau",
  "Europe/Monaco",
  "Europe/Gibraltar",
  "Europe/Vatican",
  "Europe/San_Marino",
]);

const countryWideZones: ReadonlySet<string> = new Set(
  [...oneZoneCountries.values()].filter((zone) => !cityStateZones.has(zone))
);

/**
 * Whether a zone is the one civil time of a country of more than one city (`oneZoneCountries`, less
 * the city-states): its city says nothing of where in that country someone is. Asia/Kolkata is all
 * of India, so its city is no one's own (KX14), and a forecast for it answered "will it rain today?"
 * in Goa with Kolkata's (BU-9, EVA4). Asia/Singapore is Singapore, and answers for it (EVA7).
 */
export function zoneCoversACountry(zone: string | undefined) {
  return zone !== undefined && countryWideZones.has(zone);
}

export function assumedZone(person: {
  readonly phoneE164?: string | null | undefined;
  readonly country?: string | null | undefined;
}): string | undefined {
  const parsed = person.phoneE164
    ? parsePhoneNumberFromString(person.phoneE164)
    : undefined;
  const country = parsed?.country ?? person.country ?? undefined;
  if (country === undefined) return undefined;
  const national = parsed?.nationalNumber;
  if (country === "US" || country === "CA") {
    return national ? northAmericanAreas.get(national.slice(0, 3)) : undefined;
  }
  if (country === "BR") {
    if (!national) return undefined;
    return brazilianAreas.get(national.slice(0, 2)) ?? "America/Sao_Paulo";
  }
  return oneZoneCountries.get(country);
}
