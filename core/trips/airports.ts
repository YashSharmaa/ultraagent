/**
 * Airports the trip copilot knows by their IATA code: the name a person uses for it, where it is
 * and the clock it keeps (decision TR2). A ticket's times are the airport's own wall clock, so a
 * leg's moment comes from this zone, and a leave-by time from this point (TR7). A code not listed
 * here is still a flight's airport: its times are then read on the person's own clock, and no
 * leave-by is worked out for it. Public facts about places, nothing of any person's. Pure.
 */

export interface Airport {
  readonly code: string;
  /** The city, as people say it: "Sydney", "Bengaluru". */
  readonly city: string;
  /** ISO 3166-1 alpha-2. */
  readonly country: string;
  readonly latitude: number;
  readonly longitude: number;
  /** IANA zone. */
  readonly zone: string;
  /** Other names the city goes by, which a ticket may print instead of its code. */
  readonly also?: readonly string[] | undefined;
}

type Row = readonly [
  code: string,
  city: string,
  country: string,
  latitude: number,
  longitude: number,
  zone: string,
  also?: readonly string[],
];

const india = "Asia/Kolkata";
const sydney = "Australia/Sydney";
const brisbane = "Australia/Brisbane";
const newYork = "America/New_York";
const chicago = "America/Chicago";
const losAngeles = "America/Los_Angeles";

const rows: readonly Row[] = [
  // India
  ["DEL", "Delhi", "IN", 28.5562, 77.1, india, ["New Delhi"]],
  ["BOM", "Mumbai", "IN", 19.0896, 72.8656, india, ["Bombay"]],
  ["BLR", "Bengaluru", "IN", 13.1986, 77.7066, india, ["Bangalore"]],
  ["MAA", "Chennai", "IN", 12.9941, 80.1709, india, ["Madras"]],
  ["CCU", "Kolkata", "IN", 22.6547, 88.4467, india, ["Calcutta"]],
  ["HYD", "Hyderabad", "IN", 17.2403, 78.4294, india],
  ["COK", "Kochi", "IN", 10.152, 76.4019, india, ["Cochin"]],
  ["GOI", "Goa", "IN", 15.3808, 73.8314, india, ["Dabolim"]],
  ["GOX", "Goa (Mopa)", "IN", 15.7442, 73.8606, india, ["Mopa"]],
  ["PNQ", "Pune", "IN", 18.5821, 73.9197, india],
  ["AMD", "Ahmedabad", "IN", 23.0772, 72.6347, india],
  ["JAI", "Jaipur", "IN", 26.8242, 75.8122, india],
  ["LKO", "Lucknow", "IN", 26.7606, 80.8893, india],
  ["TRV", "Thiruvananthapuram", "IN", 8.4821, 76.9201, india, ["Trivandrum"]],
  ["IXC", "Chandigarh", "IN", 30.6735, 76.7885, india],
  ["ATQ", "Amritsar", "IN", 31.7096, 74.7973, india],
  ["GAU", "Guwahati", "IN", 26.1061, 91.5859, india],
  ["PAT", "Patna", "IN", 25.5913, 85.088, india],
  ["BBI", "Bhubaneswar", "IN", 20.2444, 85.8178, india],
  ["IXB", "Bagdogra", "IN", 26.6812, 88.3286, india],
  ["SXR", "Srinagar", "IN", 33.9871, 74.7742, india],
  ["VNS", "Varanasi", "IN", 25.4524, 82.8593, india],
  ["NAG", "Nagpur", "IN", 21.0922, 79.0472, india],
  ["IDR", "Indore", "IN", 22.7218, 75.8011, india],
  ["CJB", "Coimbatore", "IN", 11.03, 77.0434, india],
  ["IXE", "Mangaluru", "IN", 12.9613, 74.8901, india, ["Mangalore"]],
  ["VTZ", "Visakhapatnam", "IN", 17.7212, 83.2245, india, ["Vizag"]],
  ["UDR", "Udaipur", "IN", 24.6177, 73.8961, india],
  ["IXZ", "Port Blair", "IN", 11.6412, 92.7297, india],
  ["DED", "Dehradun", "IN", 30.1897, 78.1803, india],
  ["RPR", "Raipur", "IN", 21.1804, 81.7388, india],
  ["BDQ", "Vadodara", "IN", 22.3362, 73.2263, india, ["Baroda"]],
  ["STV", "Surat", "IN", 21.1141, 72.7418, india],
  ["IXR", "Ranchi", "IN", 23.3143, 85.3217, india],
  ["IXM", "Madurai", "IN", 9.8345, 78.0934, india],
  ["TRZ", "Tiruchirappalli", "IN", 10.7654, 78.7097, india, ["Trichy"]],
  ["CCJ", "Kozhikode", "IN", 11.1368, 75.9553, india, ["Calicut"]],
  ["IXJ", "Jammu", "IN", 32.6891, 74.8374, india],
  ["IXL", "Leh", "IN", 34.1359, 77.5465, india],
  // Australia and New Zealand
  ["SYD", "Sydney", "AU", -33.9399, 151.1753, sydney],
  ["MEL", "Melbourne", "AU", -37.669, 144.841, "Australia/Melbourne"],
  ["BNE", "Brisbane", "AU", -27.3842, 153.1175, brisbane],
  ["PER", "Perth", "AU", -31.9403, 115.9669, "Australia/Perth"],
  ["ADL", "Adelaide", "AU", -34.945, 138.5306, "Australia/Adelaide"],
  ["CBR", "Canberra", "AU", -35.3069, 149.195, sydney],
  ["OOL", "Gold Coast", "AU", -28.1644, 153.5047, brisbane],
  ["CNS", "Cairns", "AU", -16.8858, 145.7553, brisbane],
  ["HBA", "Hobart", "AU", -42.8361, 147.5103, "Australia/Hobart"],
  ["DRW", "Darwin", "AU", -12.4147, 130.877, "Australia/Darwin"],
  ["AVV", "Avalon", "AU", -38.0394, 144.4694, "Australia/Melbourne"],
  ["NTL", "Newcastle", "AU", -32.795, 151.8344, sydney],
  ["TSV", "Townsville", "AU", -19.2525, 146.7653, brisbane],
  ["MCY", "Sunshine Coast", "AU", -26.6033, 153.0911, brisbane],
  ["LST", "Launceston", "AU", -41.5453, 147.2142, "Australia/Hobart"],
  ["ASP", "Alice Springs", "AU", -23.8067, 133.9022, "Australia/Darwin"],
  ["BME", "Broome", "AU", -17.9447, 122.2322, "Australia/Perth"],
  ["MKY", "Mackay", "AU", -21.1717, 149.1797, brisbane],
  ["BNK", "Ballina", "AU", -28.8339, 153.5622, sydney],
  ["CFS", "Coffs Harbour", "AU", -30.3206, 153.1164, sydney],
  ["AKL", "Auckland", "NZ", -37.0082, 174.785, "Pacific/Auckland"],
  ["WLG", "Wellington", "NZ", -41.3272, 174.8053, "Pacific/Auckland"],
  ["CHC", "Christchurch", "NZ", -43.4894, 172.5322, "Pacific/Auckland"],
  ["ZQN", "Queenstown", "NZ", -45.0211, 168.7392, "Pacific/Auckland"],
  // The United States and Canada
  ["JFK", "New York", "US", 40.6413, -73.7781, newYork],
  ["EWR", "Newark", "US", 40.6895, -74.1745, newYork],
  ["LGA", "New York LaGuardia", "US", 40.7769, -73.874, newYork, ["LaGuardia"]],
  ["BOS", "Boston", "US", 42.3656, -71.0096, newYork],
  ["IAD", "Washington Dulles", "US", 38.9531, -77.4565, newYork, ["Dulles"]],
  ["DCA", "Washington", "US", 38.8512, -77.0402, newYork],
  ["PHL", "Philadelphia", "US", 39.8744, -75.2424, newYork],
  ["ATL", "Atlanta", "US", 33.6407, -84.4277, newYork],
  ["CLT", "Charlotte", "US", 35.2144, -80.9473, newYork],
  ["MIA", "Miami", "US", 25.7959, -80.287, newYork],
  ["MCO", "Orlando", "US", 28.4312, -81.3081, newYork],
  ["DTW", "Detroit", "US", 42.2162, -83.3554, "America/Detroit"],
  ["ORD", "Chicago", "US", 41.9742, -87.9073, chicago, ["O'Hare"]],
  ["MSP", "Minneapolis", "US", 44.8848, -93.2223, chicago],
  ["DFW", "Dallas", "US", 32.8998, -97.0403, chicago, ["Dallas Fort Worth"]],
  ["IAH", "Houston", "US", 29.9902, -95.3368, chicago],
  ["AUS", "Austin", "US", 30.1975, -97.6664, chicago],
  ["DEN", "Denver", "US", 39.8561, -104.6737, "America/Denver"],
  ["SLC", "Salt Lake City", "US", 40.7899, -111.9791, "America/Denver"],
  ["PHX", "Phoenix", "US", 33.4352, -112.0101, "America/Phoenix"],
  ["LAS", "Las Vegas", "US", 36.084, -115.1537, losAngeles],
  ["LAX", "Los Angeles", "US", 33.9416, -118.4085, losAngeles],
  ["SAN", "San Diego", "US", 32.7338, -117.1933, losAngeles],
  ["SFO", "San Francisco", "US", 37.6213, -122.379, losAngeles],
  ["SJC", "San Jose", "US", 37.3639, -121.9289, losAngeles],
  ["SEA", "Seattle", "US", 47.4502, -122.3088, losAngeles],
  ["PDX", "Portland", "US", 45.5898, -122.5951, losAngeles],
  ["HNL", "Honolulu", "US", 21.3245, -157.9251, "Pacific/Honolulu"],
  ["YYZ", "Toronto", "CA", 43.6777, -79.6248, "America/Toronto"],
  ["YUL", "Montreal", "CA", 45.4706, -73.7408, "America/Toronto"],
  ["YVR", "Vancouver", "CA", 49.1967, -123.1815, "America/Vancouver"],
  ["YYC", "Calgary", "CA", 51.1215, -114.0076, "America/Edmonton"],
  // Europe
  ["LHR", "London", "GB", 51.47, -0.4543, "Europe/London", ["Heathrow"]],
  [
    "LGW",
    "London Gatwick",
    "GB",
    51.1537,
    -0.1821,
    "Europe/London",
    ["Gatwick"],
  ],
  ["MAN", "Manchester", "GB", 53.3537, -2.275, "Europe/London"],
  ["DUB", "Dublin", "IE", 53.4264, -6.2499, "Europe/Dublin"],
  ["CDG", "Paris", "FR", 49.0097, 2.5479, "Europe/Paris"],
  ["AMS", "Amsterdam", "NL", 52.3105, 4.7683, "Europe/Amsterdam"],
  ["FRA", "Frankfurt", "DE", 50.0379, 8.5622, "Europe/Berlin"],
  ["MUC", "Munich", "DE", 48.3537, 11.775, "Europe/Berlin"],
  ["ZRH", "Zurich", "CH", 47.4582, 8.5555, "Europe/Zurich"],
  ["MAD", "Madrid", "ES", 40.4983, -3.5676, "Europe/Madrid"],
  ["BCN", "Barcelona", "ES", 41.2974, 2.0833, "Europe/Madrid"],
  ["FCO", "Rome", "IT", 41.8003, 12.2389, "Europe/Rome"],
  ["IST", "Istanbul", "TR", 41.2753, 28.7519, "Europe/Istanbul"],
  // The Gulf and Asia
  ["DXB", "Dubai", "AE", 25.2532, 55.3657, "Asia/Dubai"],
  ["AUH", "Abu Dhabi", "AE", 24.433, 54.6511, "Asia/Dubai"],
  ["DOH", "Doha", "QA", 25.2731, 51.6081, "Asia/Qatar"],
  ["SIN", "Singapore", "SG", 1.3644, 103.9915, "Asia/Singapore", ["Changi"]],
  ["KUL", "Kuala Lumpur", "MY", 2.7456, 101.7099, "Asia/Kuala_Lumpur"],
  ["BKK", "Bangkok", "TH", 13.69, 100.7501, "Asia/Bangkok"],
  ["HKG", "Hong Kong", "HK", 22.308, 113.9185, "Asia/Hong_Kong"],
  ["NRT", "Tokyo Narita", "JP", 35.772, 140.3929, "Asia/Tokyo", ["Narita"]],
  ["HND", "Tokyo", "JP", 35.5494, 139.7798, "Asia/Tokyo", ["Haneda"]],
  ["ICN", "Seoul", "KR", 37.4602, 126.4407, "Asia/Seoul", ["Incheon"]],
  ["TPE", "Taipei", "TW", 25.0797, 121.2342, "Asia/Taipei"],
  ["PVG", "Shanghai", "CN", 31.1443, 121.8083, "Asia/Shanghai"],
  ["PEK", "Beijing", "CN", 40.0799, 116.6031, "Asia/Shanghai"],
  ["MNL", "Manila", "PH", 14.5086, 121.0194, "Asia/Manila"],
  ["CGK", "Jakarta", "ID", -6.1256, 106.6559, "Asia/Jakarta"],
  ["DPS", "Bali", "ID", -8.7482, 115.1675, "Asia/Makassar", ["Denpasar"]],
  ["CMB", "Colombo", "LK", 7.1808, 79.8841, "Asia/Colombo"],
  ["KTM", "Kathmandu", "NP", 27.6966, 85.3591, "Asia/Kathmandu"],
  ["MLE", "Male", "MV", 4.1918, 73.529, "Indian/Maldives", ["Malé"]],
  ["DAC", "Dhaka", "BD", 23.8433, 90.3978, "Asia/Dhaka"],
];

const byCode: ReadonlyMap<string, Airport> = new Map(
  rows.map(([code, city, country, latitude, longitude, zone, also]) => [
    code,
    { code, city, country, latitude, longitude, zone, also },
  ])
);

/** The airport a code names, where it is one we know. */
export function airportOf(code: string): Airport | undefined {
  return byCode.get(code.trim().toUpperCase());
}

/** Every name a known airport goes by, its code first, for grounding a ticket's words (TR2). */
export function namesOf(code: string): readonly string[] {
  const airport = airportOf(code);
  if (!airport) return [code];
  return [airport.code, airport.city, ...(airport.also ?? [])];
}

/** "Sydney (SYD)", or the code alone where the airport is not one we know. */
export function airportWords(code: string) {
  const airport = airportOf(code);
  return airport ? `${airport.city} (${airport.code})` : code;
}

/** The city, or the code: for a title, "Trip to Melbourne". */
export function cityOf(code: string) {
  return airportOf(code)?.city ?? code;
}

/** Whether a flight between these two leaves its country, for how early to be at the airport. */
export function crossesBorder(from: string, to: string) {
  const one = airportOf(from)?.country;
  const other = airportOf(to)?.country;
  // Unknown is read as abroad, so the time to be there errs early.
  return one === undefined || other === undefined || one !== other;
}
