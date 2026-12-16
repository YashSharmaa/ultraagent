/**
 * Every adapter the product can use: the only list of adapters the doctor and explain read.
 * `compose/` is the only layer that imports `adapters/`, and an adapter still marked planned can
 * never serve a call.
 *
 * Two agent-commerce schemes (PM9), `stripe-shared-tokens` and `upi-reserve`, are declared outside
 * this list, as seams of the mandate port, not adapters of it: each is an `AgentCommerceScheme`, not
 * a `MandatePaymentsPort`. With the runners' own engine adapter (below, SR12) they are the only
 * definitions in `adapters/` that `tests/compose/adapter-definitions.test.ts` lets stand outside
 * it (GDA3).
 */
import { selfDeclareDefinition } from "@adapters/age/self-declare/definition";
import { ageVendorStubDefinition } from "@adapters/age/age-vendor-stub/definition";
import { localFileAnchorDefinition } from "@adapters/anchor/local-file/definition";
import { s3ObjectLockAnchorDefinition } from "@adapters/anchor/s3-object-lock/definition";
import { serverDiskAnchorDefinition } from "@adapters/anchor/server-disk/definition";
import { localFsDefinition } from "@adapters/blob/local-fs/definition";
import { s3CompatibleDefinition } from "@adapters/blob/s3-compatible/definition";
import { vercelBlobDefinition } from "@adapters/blob/vercel-blob/definition";
import { kernelDefinition } from "@adapters/browser/kernel/definition";
import { localChromiumDefinition } from "@adapters/browser/local-chromium/definition";
import { browserPodDefinition } from "@adapters/browser/browser-pod/definition";
import { computePodDefinition } from "@adapters/compute/compute-pod/definition";
import { resendMailDefinition } from "@adapters/agent-mail/resend/definition";
import { simulatedBrowserDefinition } from "@adapters/browser/simulated-browser/definition";
import { calendarGoogleDefinition } from "@adapters/calendar/google-calendar/definition";
import { linqImessageDefinition } from "@adapters/channel/linq-imessage/definition";
import { simulatorDefinition } from "@adapters/channel/simulator/definition";
import { telegramDefinition } from "@adapters/channel/telegram/definition";
import { whatsappCloudDefinition } from "@adapters/channel/whatsapp-cloud/definition";
import { contactsGoogleDefinition } from "@adapters/contacts/google-contacts/definition";
import { outlookContactsDefinition } from "@adapters/contacts/outlook-contacts/definition";
import { localDocumentsDefinition } from "@adapters/document/local-documents/definition";
import { openaiImageDefinition } from "@adapters/image/openai-image/definition";
import { googleOauthDefinition } from "@adapters/connector/google-oauth/definition";
import { microsoftOauthDefinition } from "@adapters/connector/microsoft-oauth/definition";
import { notionOauthDefinition } from "@adapters/connector/notion-oauth/definition";
import { hubspotOauthDefinition } from "@adapters/connector/hubspot-oauth/definition";
import { hubspotCrmDefinition } from "@adapters/crm/hubspot/definition";
import { hubspotMarketingDefinition } from "@adapters/marketing/hubspot/definition";
import { attioOauthDefinition } from "@adapters/connector/attio-oauth/definition";
import { attioCrmDefinition } from "@adapters/crm/attio/definition";
import { affinityKeyDefinition } from "@adapters/connector/affinity-key/definition";
import { affinityCrmDefinition } from "@adapters/crm/affinity/definition";
import { salesforceOauthDefinition } from "@adapters/connector/salesforce-oauth/definition";
import { salesforceCrmDefinition } from "@adapters/crm/salesforce/definition";
import { composioAppsDefinition } from "@adapters/apps/composio/definition";
import { linkedinOauthDefinition } from "@adapters/connector/linkedin-oauth/definition";
import { linkedinSocialDefinition } from "@adapters/social/linkedin/definition";
import { slackOauthDefinition } from "@adapters/connector/slack-oauth/definition";
import {
  outlookCalendarDefinition,
  outlookCalendarRelayDefinition,
} from "@adapters/calendar/outlook-calendar/definition";
import {
  outlookMailDefinition,
  outlookMailRelayDefinition,
} from "@adapters/mail/outlook-mail/definition";
import { notionNotesDefinition } from "@adapters/notes/notion/definition";
import { slackTeamChatDefinition } from "@adapters/team-chat/slack/definition";
import { microsoftTeamsDefinition } from "@adapters/team-chat/microsoft-teams/definition";
import { googleDriveDefinition } from "@adapters/files/google-drive/definition";
import { microsoftGraphFilesDefinition } from "@adapters/files/microsoft-graph/definition";
import { googleTasksDefinition } from "@adapters/tasks/google-tasks/definition";
import { granolaKeyDefinition } from "@adapters/connector/granola-key/definition";
import { fathomKeyDefinition } from "@adapters/connector/fathom-key/definition";
import { firefliesKeyDefinition } from "@adapters/connector/fireflies-key/definition";
import { stripeKeyDefinition } from "@adapters/connector/stripe-key/definition";
import { stripePayoutsDefinition } from "@adapters/payouts/stripe/definition";
import { granolaDefinition } from "@adapters/meeting-notes/granola/definition";
import { fathomDefinition } from "@adapters/meeting-notes/fathom/definition";
import { firefliesDefinition } from "@adapters/meeting-notes/fireflies/definition";
import { granolaMcpDefinition } from "@adapters/meeting-notes/granola-mcp/definition";
import { linearKeyDefinition } from "@adapters/connector/linear-key/definition";
import { linearDefinition } from "@adapters/issues/linear/definition";
import { githubKeyDefinition } from "@adapters/connector/github-key/definition";
import { githubDefinition } from "@adapters/code-host/github/definition";
import { anthropicDefinition } from "@adapters/llm/anthropic/definition";
import {
  azureOpenaiAuDefinition,
  azureOpenaiDefinition,
  azureOpenaiEuDefinition,
} from "@adapters/llm/azure-openai/definition";
import {
  bedrockAnthropicAuDefinition,
  bedrockAnthropicDefinition,
  bedrockAnthropicEuDefinition,
  bedrockAnthropicUkDefinition,
} from "@adapters/llm/bedrock-anthropic/definition";
import { openaiDefinition } from "@adapters/llm/openai/definition";
import { openrouterDefinition } from "@adapters/llm/openrouter/definition";
import { typesafeDefinition } from "@adapters/llm/typesafe/definition";
import { mailGoogleDefinition } from "@adapters/mail/google-mail/definition";
import { localMediaDefinition } from "@adapters/media/local-media/definition";
import { jinaDefinition } from "@adapters/page-read/jina/definition";
import { ownReaderDefinition } from "@adapters/page-read/own-reader/definition";
import { linkDefinition } from "@adapters/payments/link/definition";
import { duffelDefinition } from "@adapters/flights/duffel/definition";
import { googleFlightsLinkDefinition } from "@adapters/flights/google-flights-link/definition";
import { duffelStaysDefinition } from "@adapters/stays/duffel-stays/definition";
import { googleHotelsLinkDefinition } from "@adapters/stays/google-hotels-link/definition";
import { opentableLinkDefinition } from "@adapters/reservations/opentable-link/definition";
import { theforkLinkDefinition } from "@adapters/reservations/thefork-link/definition";
import { googleMapsLinkDefinition } from "@adapters/reservations/google-maps-link/definition";
import { googlePlacesDefinition } from "@adapters/places/google-places/definition";
import { openMeteoDefinition } from "@adapters/weather/open-meteo/definition";
import { a2aPeersDefinition } from "@adapters/agent-peers/a2a/definition";
import { twilioVerifyDefinition } from "@adapters/sms-code/twilio-verify/definition";
import { fakeSmsCodeDefinition } from "@adapters/sms-code/fake-sms/definition";
import { giphyDefinition } from "@adapters/gifs/giphy/definition";
import { elevenlabsSoundDefinition } from "@adapters/sound/elevenlabs/definition";
import { uberLinkDefinition } from "@adapters/rides/uber-link/definition";
import { ticketmasterDefinition } from "@adapters/tickets/ticketmaster/definition";
import { ticketmasterLinkDefinition } from "@adapters/tickets/ticketmaster-link/definition";
import { shopifyCartDefinition } from "@adapters/payments/shopify-cart/definition";
import { checkoutHandoffDefinition } from "@adapters/payments/checkout-handoff/definition";
import { upiLinkDefinition } from "@adapters/payments/upi-link/definition";
import { linkCardDefinition } from "@adapters/payments/link-card/definition";
import { shopPayDefinition } from "@adapters/payments/shop-pay/definition";
import { ucpDefinition } from "@adapters/payments/ucp/definition";
import { ap2Definition } from "@adapters/payments/ap2/definition";
import { visaIntelligentCommerceDefinition } from "@adapters/payments/visa-intelligent-commerce/definition";
import { mastercardAgentPayDefinition } from "@adapters/payments/mastercard-agent-pay/definition";
import { x402Definition } from "@adapters/payments/x402/definition";
import { mppDefinition } from "@adapters/payments/mpp/definition";
import { cardVaultDefinition } from "@adapters/payments/card-vault/definition";
import { braveDefinition } from "@adapters/search/brave/definition";
import { openaiWebSearchDefinition } from "@adapters/search/openai-web-search/definition";
import { consoleTelemetryDefinition } from "@adapters/telemetry/console/definition";
import { dbTelemetryDefinition } from "@adapters/telemetry/db/definition";
import { otlpTelemetryDefinition } from "@adapters/telemetry/otlp/definition";
import { openaiTranscribeDefinition } from "@adapters/voice/openai-transcribe/definition";
import { openGraphVideoLinkDefinition } from "@adapters/video-links/open-graph-video/definition";
import { youtubeVideoLinkDefinition } from "@adapters/video-links/youtube/definition";
// Round two (R2X): bookings, payments under a mandate, calls, travel partners and the local models.
import { opentableApiDefinition } from "@adapters/reservations/opentable-api/definition";
import { theforkApiDefinition } from "@adapters/reservations/thefork-api/definition";
import { sevenroomsApiDefinition } from "@adapters/reservations/sevenrooms-api/definition";
import { resyApiDefinition } from "@adapters/reservations/resy-api/definition";
import { reserveWithGoogleDefinition } from "@adapters/reservations/reserve-with-google/definition";
import { tockApiDefinition } from "@adapters/reservations/tock-api/definition";
import { duffelOrdersDefinition } from "@adapters/flights/duffel-orders/definition";
import { amadeusDefinition } from "@adapters/flights/amadeus/definition";
import { expediaRapidDefinition } from "@adapters/stays/expedia-rapid/definition";
import { bookingDemandDefinition } from "@adapters/stays/booking-demand/definition";
import { stripeMandatesDefinition } from "@adapters/mandate-payments/stripe/definition";
import { razorpayMandatesDefinition } from "@adapters/mandate-payments/razorpay/definition";
import { cashfreeMandatesDefinition } from "@adapters/mandate-payments/cashfree/definition";
import { payuMandatesDefinition } from "@adapters/mandate-payments/payu/definition";
import { paypalMandatesDefinition } from "@adapters/mandate-payments/paypal/definition";
import { elevenlabsVoiceDefinition } from "@adapters/voice/elevenlabs/definition";
import { twilioTelephonyDefinition } from "@adapters/telephony/twilio/definition";
import { plivoTelephonyDefinition } from "@adapters/telephony/plivo/definition";
import { exotelTelephonyDefinition } from "@adapters/telephony/exotel/definition";
import { telnyxTelephonyDefinition } from "@adapters/telephony/telnyx/definition";
import { sipTrunkTelephonyDefinition } from "@adapters/telephony/sip-trunk/definition";
import { elevenlabsCallAgentDefinition } from "@adapters/call-agent/elevenlabs-agents/definition";
import { qwen3GuardLocalDefinition } from "@adapters/content-screen/qwen3guard-local/definition";
import { semalithLocalDefinition } from "@adapters/content-screen/semalith-local/definition";
import { localMemorySearchDefinition } from "@adapters/memory-search/local-llama/definition";
import { localOcrDefinition } from "@adapters/ocr/local-llama/definition";
// Round l12: the three helper jobs on hosted models (LG1, LM1, LO1), and the Jev guard, built and
// listed in no stack (LJ3, LL1).
import { openaiGuardDefinition } from "@adapters/content-screen/openai-guard/definition";
import { typesafeJevGuardDefinition } from "@adapters/content-screen/typesafe-jev/definition";
import { hostedMemorySearchDefinition } from "@adapters/memory-search/openai-openrouter/definition";
import { openaiOcrDefinition } from "@adapters/ocr/openai-vision/definition";
// Round 2b: market coverage (MKI1).
import { yelpReservationsDefinition } from "@adapters/reservations/yelp-reservations/definition";
import { nowbookitDefinition } from "@adapters/reservations/nowbookit/definition";
import { swiggyDineoutDefinition } from "@adapters/reservations/swiggy-dineout/definition";
import { yelpLinkDefinition } from "@adapters/reservations/yelp-link/definition";
import { toastLinkDefinition } from "@adapters/reservations/toast-link/definition";
import { doordashLinkDefinition } from "@adapters/reservations/doordash-link/definition";
import { districtLinkDefinition } from "@adapters/reservations/district-link/definition";
import { magicpinLinkDefinition } from "@adapters/reservations/magicpin-link/definition";
import { nowbookitLinkDefinition } from "@adapters/reservations/nowbookit-link/definition";
import { dishcultLinkDefinition } from "@adapters/reservations/dishcult-link/definition";
import { seatGeekDefinition } from "@adapters/tickets/seatgeek/definition";
import { eventbriteDefinition } from "@adapters/tickets/eventbrite/definition";
import { ticketekDefinition } from "@adapters/tickets/ticketek/definition";
import { bookMyShowLinkDefinition } from "@adapters/tickets/bookmyshow-link/definition";
import { districtTicketsLinkDefinition } from "@adapters/tickets/district-tickets-link/definition";
import { pvrInoxLinkDefinition } from "@adapters/tickets/pvr-inox-link/definition";
import { fandangoLinkDefinition } from "@adapters/tickets/fandango-link/definition";
import { amcLinkDefinition } from "@adapters/tickets/amc-link/definition";
import { cinemarkLinkDefinition } from "@adapters/tickets/cinemark-link/definition";
import { regalLinkDefinition } from "@adapters/tickets/regal-link/definition";
import { eventbriteLinkDefinition } from "@adapters/tickets/eventbrite-link/definition";
import { seatGeekLinkDefinition } from "@adapters/tickets/seatgeek-link/definition";
import { stubHubLinkDefinition } from "@adapters/tickets/stubhub-link/definition";
import { axsLinkDefinition } from "@adapters/tickets/axs-link/definition";
import { ticketekLinkDefinition } from "@adapters/tickets/ticketek-link/definition";
import { moshtixLinkDefinition } from "@adapters/tickets/moshtix-link/definition";
import { oztixLinkDefinition } from "@adapters/tickets/oztix-link/definition";
import { eventCinemasLinkDefinition } from "@adapters/tickets/event-cinemas-link/definition";
import { hoytsLinkDefinition } from "@adapters/tickets/hoyts-link/definition";
import { villageCinemasLinkDefinition } from "@adapters/tickets/village-cinemas-link/definition";
import { lyftLinkDefinition } from "@adapters/rides/lyft-link/definition";
import { olaLinkDefinition } from "@adapters/rides/ola-link/definition";
import { didiLinkDefinition } from "@adapters/rides/didi-link/definition";
import { rapidoLinkDefinition } from "@adapters/rides/rapido-link/definition";
import { nammaYatriLinkDefinition } from "@adapters/rides/namma-yatri-link/definition";
import { thirteenCabsLinkDefinition } from "@adapters/rides/13cabs-link/definition";
import { olaPartnerDefinition } from "@adapters/ride-orders/ola-partner/definition";
import { ondcMobilityDefinition } from "@adapters/ride-orders/ondc-mobility/definition";
import { uberGuestRidesDefinition } from "@adapters/ride-orders/uber-guest-rides/definition";
import { doordashFoodLinkDefinition } from "@adapters/food/doordash-link/definition";
import { grubhubFoodLinkDefinition } from "@adapters/food/grubhub-link/definition";
import { magicpinFoodLinkDefinition } from "@adapters/food/magicpin-link/definition";
import { simulatedOrdersDefinition } from "@adapters/food/simulated-orders/definition";
import { swiggyFoodDefinition } from "@adapters/food/swiggy-food/definition";
import { ubereatsFoodLinkDefinition } from "@adapters/food/ubereats-link/definition";
import { zomatoFoodLinkDefinition } from "@adapters/food/zomato-link/definition";
import { amazonFreshLinkDefinition } from "@adapters/groceries/amazon-fresh-link/definition";
import { bigbasketLinkDefinition } from "@adapters/groceries/bigbasket-link/definition";
import { blinkitLinkDefinition } from "@adapters/groceries/blinkit-link/definition";
import { colesLinkDefinition } from "@adapters/groceries/coles-link/definition";
import { instacartIdpDefinition } from "@adapters/groceries/instacart-idp/definition";
import { ondcDefinition } from "@adapters/groceries/ondc/definition";
import { simulatedGrocerDefinition } from "@adapters/groceries/simulated-grocer/definition";
import { swiggyInstamartDefinition } from "@adapters/groceries/swiggy-instamart/definition";
import { swiggyInstamartLinkDefinition } from "@adapters/groceries/swiggy-instamart/definition";
import { walmartLinkDefinition } from "@adapters/groceries/walmart-link/definition";
import { woolworthsLinkDefinition } from "@adapters/groceries/woolworths-link/definition";
import { zeptoLinkDefinition } from "@adapters/groceries/zepto-link/definition";
import { aftershipTrackingDefinition } from "@adapters/parcels/aftership-tracking/definition";
import { courierLinkDefinition } from "@adapters/parcels/courier-link/definition";
import { dhlTrackingDefinition } from "@adapters/parcels/dhl-tracking/definition";
import { fedexTrackingDefinition } from "@adapters/parcels/fedex-tracking/definition";
import { upsTrackingDefinition } from "@adapters/parcels/ups-tracking/definition";
import { uspsTrackingDefinition } from "@adapters/parcels/usps-tracking/definition";
import { ebayPostOrderDefinition } from "@adapters/store-orders/ebay-post-order/definition";
import { squareDefinition } from "@adapters/mandate-payments/square/definition";
import { adyenDefinition } from "@adapters/mandate-payments/adyen/definition";
import { azupayPaytoDefinition } from "@adapters/mandate-payments/azupay-payto/definition";
import { phonepeDefinition } from "@adapters/mandate-payments/phonepe/definition";
import { paytmDefinition } from "@adapters/mandate-payments/paytm/definition";
import { cashfreeReservePayDefinition } from "@adapters/mandate-payments/cashfree-reserve-pay/definition";
import { vonageTelephonyDefinition } from "@adapters/telephony/vonage/definition";
import { bandwidthTelephonyDefinition } from "@adapters/telephony/bandwidth/definition";
import { sinchTelephonyDefinition } from "@adapters/telephony/sinch/definition";
import { ozonetelTelephonyDefinition } from "@adapters/telephony/ozonetel/definition";
import { knowlarityTelephonyDefinition } from "@adapters/telephony/knowlarity/definition";
import { enfonicaTelephonyDefinition } from "@adapters/telephony/enfonica/definition";
import { appointmentLinkDefinitions } from "@adapters/appointments/links/definition";
import { mindbodyDefinition } from "@adapters/appointments/mindbody/definition";
import { squareAppointmentsDefinition } from "@adapters/appointments/square/definition";
import { zocdocDefinition } from "@adapters/appointments/zocdoc/definition";
import type { AnyAdapterDefinition } from "@core/ports/catalog";

export const adapterRegistry: readonly AnyAdapterDefinition[] = [
  openaiDefinition,
  azureOpenaiDefinition,
  azureOpenaiEuDefinition,
  azureOpenaiAuDefinition,
  bedrockAnthropicDefinition,
  bedrockAnthropicEuDefinition,
  bedrockAnthropicUkDefinition,
  bedrockAnthropicAuDefinition,
  anthropicDefinition,
  // OpenRouter: the eval stacks, and behind OpenAI in the founders' `openrouter-fallback` (ORV11).
  openrouterDefinition,
  typesafeDefinition,
  telegramDefinition,
  linqImessageDefinition,
  whatsappCloudDefinition,
  simulatorDefinition,
  openaiTranscribeDefinition,
  braveDefinition,
  openaiWebSearchDefinition,
  ownReaderDefinition,
  jinaDefinition,
  kernelDefinition,
  localChromiumDefinition,
  browserPodDefinition,
  simulatedBrowserDefinition,
  resendMailDefinition,
  mailGoogleDefinition,
  calendarGoogleDefinition,
  contactsGoogleDefinition,
  outlookContactsDefinition,
  googleOauthDefinition,
  outlookMailDefinition,
  outlookCalendarDefinition,
  // Outlook on an account the connection service holds, through its relay (OLK2).
  outlookMailRelayDefinition,
  outlookCalendarRelayDefinition,
  microsoftOauthDefinition,
  slackOauthDefinition,
  slackTeamChatDefinition,
  microsoftTeamsDefinition,
  notionOauthDefinition,
  notionNotesDefinition,
  hubspotOauthDefinition,
  hubspotCrmDefinition,
  hubspotMarketingDefinition,
  attioOauthDefinition,
  attioCrmDefinition,
  affinityKeyDefinition,
  affinityCrmDefinition,
  // B2B round (B2SF1): Salesforce on the crm port, each org at its own address.
  salesforceOauthDefinition,
  salesforceCrmDefinition,
  // The apps plan: a person's other apps through Composio's catalogue (CMB3, CMB5).
  composioAppsDefinition,
  linkedinOauthDefinition,
  linkedinSocialDefinition,
  googleDriveDefinition,
  // Field round 2 (B6, B5): their OneDrive or SharePoint, behind Files.ReadWrite (GRF6, DFO6).
  microsoftGraphFilesDefinition,
  googleTasksDefinition,
  granolaKeyDefinition,
  granolaDefinition,
  // Field round 2 (B10, CDT2): Fathom and Fireflies by a key, and Granola's MCP route, which no
  // grant reaches until the founders add its redirect URI.
  fathomKeyDefinition,
  firefliesKeyDefinition,
  fathomDefinition,
  firefliesDefinition,
  granolaMcpDefinition,
  stripeKeyDefinition,
  stripePayoutsDefinition,
  linearKeyDefinition,
  linearDefinition,
  githubKeyDefinition,
  githubDefinition,
  linkDefinition,
  duffelDefinition,
  googleFlightsLinkDefinition,
  duffelStaysDefinition,
  googleHotelsLinkDefinition,
  opentableLinkDefinition,
  theforkLinkDefinition,
  googleMapsLinkDefinition,
  googlePlacesDefinition,
  openMeteoDefinition,
  a2aPeersDefinition,
  twilioVerifyDefinition,
  fakeSmsCodeDefinition,
  giphyDefinition,
  elevenlabsSoundDefinition,
  uberLinkDefinition,
  ticketmasterDefinition,
  ticketmasterLinkDefinition,
  shopifyCartDefinition,
  checkoutHandoffDefinition,
  upiLinkDefinition,
  linkCardDefinition,
  shopPayDefinition,
  ucpDefinition,
  ap2Definition,
  visaIntelligentCommerceDefinition,
  mastercardAgentPayDefinition,
  x402Definition,
  mppDefinition,
  cardVaultDefinition,
  localMediaDefinition,
  s3CompatibleDefinition,
  vercelBlobDefinition,
  localFsDefinition,
  dbTelemetryDefinition,
  otlpTelemetryDefinition,
  consoleTelemetryDefinition,
  s3ObjectLockAnchorDefinition,
  serverDiskAnchorDefinition,
  localFileAnchorDefinition,
  selfDeclareDefinition,
  ageVendorStubDefinition,
  localDocumentsDefinition,
  openaiImageDefinition,
  youtubeVideoLinkDefinition,
  openGraphVideoLinkDefinition,
  // The runners' own engine adapter (`compute-runner`) is never listed: only a runner's service
  // makes one, so its engine's socket never sits in an agent's process (SR12).
  computePodDefinition,
  // Round two (R2X). Each is off until its keys are set, and none serves until a market's chain
  // and feature let it: partners sign first, live switches stay in `config/` (BKR1, PM8, TV2-1).
  opentableApiDefinition,
  theforkApiDefinition,
  sevenroomsApiDefinition,
  resyApiDefinition,
  reserveWithGoogleDefinition,
  tockApiDefinition,
  // The travel desk calls these directly; no market's flights or stays chain lists them (TV2-1).
  duffelOrdersDefinition,
  amadeusDefinition,
  expediaRapidDefinition,
  bookingDemandDefinition,
  stripeMandatesDefinition,
  razorpayMandatesDefinition,
  cashfreeMandatesDefinition,
  payuMandatesDefinition,
  paypalMandatesDefinition,
  elevenlabsVoiceDefinition,
  twilioTelephonyDefinition,
  plivoTelephonyDefinition,
  exotelTelephonyDefinition,
  telnyxTelephonyDefinition,
  sipTrunkTelephonyDefinition,
  elevenlabsCallAgentDefinition,
  openaiGuardDefinition,
  qwen3GuardLocalDefinition,
  semalithLocalDefinition,
  typesafeJevGuardDefinition,
  hostedMemorySearchDefinition,
  localMemorySearchDefinition,
  openaiOcrDefinition,
  localOcrDefinition,
  // Round 2b, market coverage (decision MKI1). Every keyed adapter is off until its key, and none
  // serves until a market's chain lists it.
  // Restaurant partners and links beyond BK's (RS-1): Yelp, NowBookIt and Swiggy Dineout first, each off until its agreement and key, then a link per platform.
  yelpReservationsDefinition,
  nowbookitDefinition,
  swiggyDineoutDefinition,
  yelpLinkDefinition,
  toastLinkDefinition,
  doordashLinkDefinition,
  districtLinkDefinition,
  magicpinLinkDefinition,
  nowbookitLinkDefinition,
  dishcultLinkDefinition,
  // Ticket sellers (TX-1): SeatGeek, Eventbrite and Ticketek off until their keys, and a link per seller.
  seatGeekDefinition,
  eventbriteDefinition,
  ticketekDefinition,
  bookMyShowLinkDefinition,
  districtTicketsLinkDefinition,
  pvrInoxLinkDefinition,
  fandangoLinkDefinition,
  amcLinkDefinition,
  cinemarkLinkDefinition,
  regalLinkDefinition,
  eventbriteLinkDefinition,
  seatGeekLinkDefinition,
  stubHubLinkDefinition,
  axsLinkDefinition,
  ticketekLinkDefinition,
  moshtixLinkDefinition,
  oztixLinkDefinition,
  eventCinemasLinkDefinition,
  hoytsLinkDefinition,
  villageCinemasLinkDefinition,
  // Ride links (RD-1): nothing is sent; the person's own app opens.
  lyftLinkDefinition,
  olaLinkDefinition,
  didiLinkDefinition,
  rapidoLinkDefinition,
  nammaYatriLinkDefinition,
  thirteenCabsLinkDefinition,
  // Ride partners on the on-demand pattern (RD-2), off until their keys and the market's chain.
  olaPartnerDefinition(),
  ondcMobilityDefinition(),
  uberGuestRidesDefinition(),
  // Food delivery (FD-1): Swiggy's Food MCP as the person, off until Swiggy admits us; a link per service. The simulated provider is dev only.
  doordashFoodLinkDefinition(),
  grubhubFoodLinkDefinition(),
  magicpinFoodLinkDefinition(),
  simulatedOrdersDefinition(),
  swiggyFoodDefinition(),
  ubereatsFoodLinkDefinition(),
  zomatoFoodLinkDefinition(),
  // Groceries and quick commerce (GR-1): Instacart, Swiggy Instamart and ONDC off until their keys; a link per store. The simulated grocer is dev only.
  amazonFreshLinkDefinition(),
  bigbasketLinkDefinition(),
  blinkitLinkDefinition(),
  colesLinkDefinition(),
  instacartIdpDefinition(),
  ondcDefinition(),
  simulatedGrocerDefinition(),
  swiggyInstamartDefinition(),
  swiggyInstamartLinkDefinition(),
  walmartLinkDefinition(),
  woolworthsLinkDefinition(),
  zeptoLinkDefinition(),
  // Appointments (AP-1): Zocdoc, Square Appointments and Mindbody off until their keys, and a link for every provider.
  zocdocDefinition(),
  squareAppointmentsDefinition(),
  mindbodyDefinition(),
  ...appointmentLinkDefinitions(),
  // Parcel tracking (PU-3): each courier's own API off until its key, AfterShip behind them, and the courier's own page always.
  aftershipTrackingDefinition(),
  courierLinkDefinition(),
  dhlTrackingDefinition(),
  fedexTrackingDefinition(),
  upsTrackingDefinition(),
  uspsTrackingDefinition(),
  // A store order's after-sale steps (PU-3): eBay's Post-Order API, as the buyer, off until the eBay sign-in exists.
  ebayPostOrderDefinition(),
  // More processors under a mandate (PZ-1), each off until its keys and its live switch.
  squareDefinition,
  adyenDefinition,
  azupayPaytoDefinition,
  phonepeDefinition,
  paytmDefinition,
  cashfreeReservePayDefinition,
  // Telephony beyond VO's five (TL-2), each off until its keys and a number.
  vonageTelephonyDefinition(),
  bandwidthTelephonyDefinition(),
  sinchTelephonyDefinition(),
  ozonetelTelephonyDefinition(),
  knowlarityTelephonyDefinition(),
  enfonicaTelephonyDefinition(),
];
