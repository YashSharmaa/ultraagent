/**
 * Legal limits as data: one file per regime, validated as this loads. Each obligation keeps its
 * source and the day it was read. These are research readings and not legal advice. A market lists its regimes in `config/markets.ts`.
 *
 * To say an obligation is met, edit its `met` in its file, which takes a reviewed deploy, or
 * record a person's sign-off with `pnpm ctl signoff`. See docs/architecture.md section 14.
 */
import {
  countryRowSchema,
  defineCountries,
  defineRegimes,
  regimeSchema,
} from "@core/control-plane/define";
import aeAdgmDp from "./ae-adgm-dp.json";
import aeChildDigitalSafety from "./ae-child-digital-safety.json";
import aeDifcDp from "./ae-difc-dp.json";
import aePdpl from "./ae-pdpl.json";
import aeTelemarketing from "./ae-telemarketing.json";
import arPdpa from "./ar-pdpa.json";
import auChildrensOnlinePrivacyCode from "./au-childrens-online-privacy-code.json";
import auEsafetyCodes from "./au-esafety-codes.json";
import auPrivacyAct from "./au-privacy-act.json";
import auPrivacyTort from "./au-privacy-tort.json";
import auSocialMediaMinimumAge from "./au-social-media-minimum-age.json";
import auSpamAct from "./au-spam-act.json";
import brConsumerMarketing from "./br-consumer-marketing.json";
import brEcaDigital from "./br-eca-digital.json";
import brLgpd from "./br-lgpd.json";
import brMarcoCivil from "./br-marco-civil.json";
import brPl2338 from "./br-pl-2338.json";
import caBillC34 from "./ca-bill-c34.json";
import caBillC36 from "./ca-bill-c36.json";
import caCasl from "./ca-casl.json";
import caCriminalCode3421 from "./ca-criminal-code-342-1.json";
import caPipeda from "./ca-pipeda.json";
import caQcLaw25 from "./ca-qc-law25.json";
import chFadp from "./ch-fadp.json";
import clLey21719 from "./cl-ley-21719.json";
import cnGenaiMeasures from "./cn-genai-measures.json";
import cnPipl from "./cn-pipl.json";
import coLey1581 from "./co-ley-1581.json";
import coLey2300 from "./co-ley-2300.json";
import egPdpl from "./eg-pdpl.json";
import euAiAct from "./eu-ai-act.json";
import euConsumerRights from "./eu-consumer-rights.json";
import euDma from "./eu-dma.json";
import euDsa from "./eu-dsa.json";
import euEprivacy from "./eu-eprivacy.json";
import euGdpr from "./eu-gdpr.json";
import euPackageTravel from "./eu-package-travel.json";
import euPsd2Sca from "./eu-psd2-sca.json";
import globalSanctions from "./global-sanctions.json";
import hkPdpo from "./hk-pdpo.json";
import hkUemo from "./hk-uemo.json";
import idPdpLaw from "./id-pdp-law.json";
import idPpTunas from "./id-pp-tunas.json";
import idPseRegistration from "./id-pse-registration.json";
import ilPpl from "./il-ppl.json";
import ilSpam from "./il-spam.json";
import inCertIn from "./in-cert-in.json";
import inDotSimBinding from "./in-dot-sim-binding.json";
import inDpdp from "./in-dpdp.json";
import inEcommerceRules from "./in-ecommerce-rules.json";
import inItActS43S66 from "./in-it-act-s43-s66.json";
import inItActS69a from "./in-it-act-s69a.json";
import inItRules from "./in-it-rules.json";
import inRailwaysActS143 from "./in-railways-act-s143.json";
import inRbiPayments from "./in-rbi-payments.json";
import inTraiTcccpr from "./in-trai-tcccpr.json";
import iso27001 from "./iso27001.json";
import iso27701 from "./iso27701.json";
import iso42001 from "./iso42001.json";
import jpAiPromotionAct from "./jp-ai-promotion-act.json";
import jpAppi from "./jp-appi.json";
import jpBankingActEdpsp from "./jp-banking-act-edpsp.json";
import jpTelecomBusinessAct from "./jp-telecom-business-act.json";
import jpUcaa from "./jp-ucaa.json";
import keDpa from "./ke-dpa.json";
import krAiBasicAct from "./kr-ai-basic-act.json";
import krNetworkAct from "./kr-network-act.json";
import krNetworkAct48 from "./kr-network-act-48.json";
import krPerformanceActMacro from "./kr-performance-act-macro.json";
import krPipa from "./kr-pipa.json";
import localLawUnreviewed from "./local-law-unreviewed.json";
import maLaw0908 from "./ma-law-09-08.json";
import mxConsumerMarketing from "./mx-consumer-marketing.json";
import mxLfpdppp from "./mx-lfpdppp.json";
import myOnlineSafetyAct from "./my-online-safety-act.json";
import myPdpa from "./my-pdpa.json";
import ngNdpa from "./ng-ndpa.json";
import nistAiRmf from "./nist-ai-rmf.json";
import nzPrivacyAct from "./nz-privacy-act.json";
import nzUemAct from "./nz-uem-act.json";
import pciDss from "./pci-dss.json";
import phDataPrivacyAct from "./ph-data-privacy-act.json";
import saPdpl from "./sa-pdpl.json";
import saPdplDraft2026 from "./sa-pdpl-draft-2026.json";
import sgAiGovernance from "./sg-ai-governance.json";
import sgDnc from "./sg-dnc.json";
import sgPdpa from "./sg-pdpa.json";
import sgSpamControlAct from "./sg-spam-control-act.json";
import soc2 from "./soc2.json";
import thPdpa from "./th-pdpa.json";
import trAdvertisingAi from "./tr-advertising-ai.json";
import trInternetLawAge from "./tr-internet-law-age.json";
import trIys from "./tr-iys.json";
import trKvkk from "./tr-kvkk.json";
import twAiBasicAct from "./tw-ai-basic-act.json";
import twPdpa from "./tw-pdpa.json";
import ukAtol from "./uk-atol.json";
import ukDmccConsumer from "./uk-dmcc-consumer.json";
import ukGdprDpa from "./uk-gdpr-dpa.json";
import ukOsa from "./uk-osa.json";
import ukPecr from "./uk-pecr.json";
import ukPsrs from "./uk-psrs.json";
import usCaCcpa from "./us-ca-ccpa.json";
import usCaSb1119 from "./us-ca-sb1119.json";
import usCaSb243 from "./us-ca-sb243.json";
import usCanSpam from "./us-can-spam.json";
import usCardNetworkRules from "./us-card-network-rules.json";
import usCfaa from "./us-cfaa.json";
import usCoHb1263 from "./us-co-hb1263.json";
import usCoppa from "./us-coppa.json";
import us18usc2258a from "./us-18usc2258a.json";
import usCtSb5 from "./us-ct-sb5.json";
import usDmca1201 from "./us-dmca-1201.json";
import usEftaRegE from "./us-efta-reg-e.json";
import usFtcAct5 from "./us-ftc-act-5.json";
import usFtcHbnr from "./us-ftc-hbnr.json";
import usGlba from "./us-glba.json";
import usGuardAct from "./us-guard-act.json";
import usHipaa from "./us-hipaa.json";
import usHipaaBoundary from "./us-hipaa-boundary.json";
import usIaSf2417 from "./us-ia-sf2417.json";
import usMeLd1727 from "./us-me-ld1727.json";
import usNyArt47 from "./us-ny-art47.json";
import usNyArt48 from "./us-ny-art48.json";
import usOfac from "./us-ofac.json";
import usRiS2195 from "./us-ri-s2195.json";
import usStateAiTherapyBars from "./us-state-ai-therapy-bars.json";
import usStateBreach from "./us-state-breach.json";
import usStateCompanionOther from "./us-state-companion-other.json";
import usStatePrivacy from "./us-state-privacy.json";
import usTcpa from "./us-tcpa.json";
import usTnSb1580 from "./us-tn-sb1580.json";
import usTravelSellers from "./us-travel-sellers.json";
import usUtAi from "./us-ut-ai.json";
import usWaHb2225 from "./us-wa-hb2225.json";
import usWaMhmda from "./us-wa-mhmda.json";
import usWiretapSca from "./us-wiretap-sca.json";
import vnAiLaw from "./vn-ai-law.json";
import vnCybersecurityLaw from "./vn-cybersecurity-law.json";
import vnDataLaw from "./vn-data-law.json";
import vnPdpl from "./vn-pdpl.json";
// Not a law: our own lock on the waitlist's notice, one sign-off per market (C3A2, ruling R3).
import waitlistNotice from "./waitlist-notice.json";
import zaCpaEcta from "./za-cpa-ecta.json";
import zaPopia from "./za-popia.json";
import countryRows from "./countries.json";
import { controlLibrary } from "./controls";

const { regimes, controls, ladder } = defineRegimes(
  [
    aeAdgmDp,
    aeChildDigitalSafety,
    aeDifcDp,
    aePdpl,
    aeTelemarketing,
    arPdpa,
    auChildrensOnlinePrivacyCode,
    auEsafetyCodes,
    auPrivacyAct,
    auPrivacyTort,
    auSocialMediaMinimumAge,
    auSpamAct,
    brConsumerMarketing,
    brEcaDigital,
    brLgpd,
    brMarcoCivil,
    brPl2338,
    caBillC34,
    caBillC36,
    caCasl,
    caCriminalCode3421,
    caPipeda,
    caQcLaw25,
    chFadp,
    clLey21719,
    cnGenaiMeasures,
    cnPipl,
    coLey1581,
    coLey2300,
    egPdpl,
    euAiAct,
    euConsumerRights,
    euDma,
    euDsa,
    euEprivacy,
    euGdpr,
    euPackageTravel,
    euPsd2Sca,
    globalSanctions,
    hkPdpo,
    hkUemo,
    idPdpLaw,
    idPpTunas,
    idPseRegistration,
    ilPpl,
    ilSpam,
    inCertIn,
    inDotSimBinding,
    inDpdp,
    inEcommerceRules,
    inItActS43S66,
    inItActS69a,
    inItRules,
    inRailwaysActS143,
    inRbiPayments,
    inTraiTcccpr,
    iso27001,
    iso27701,
    iso42001,
    jpAiPromotionAct,
    jpAppi,
    jpBankingActEdpsp,
    jpTelecomBusinessAct,
    jpUcaa,
    keDpa,
    krAiBasicAct,
    krNetworkAct,
    krNetworkAct48,
    krPerformanceActMacro,
    krPipa,
    localLawUnreviewed,
    maLaw0908,
    mxConsumerMarketing,
    mxLfpdppp,
    myOnlineSafetyAct,
    myPdpa,
    ngNdpa,
    nistAiRmf,
    nzPrivacyAct,
    nzUemAct,
    pciDss,
    phDataPrivacyAct,
    saPdpl,
    saPdplDraft2026,
    sgAiGovernance,
    sgDnc,
    sgPdpa,
    sgSpamControlAct,
    soc2,
    thPdpa,
    trAdvertisingAi,
    trInternetLawAge,
    trIys,
    trKvkk,
    twAiBasicAct,
    twPdpa,
    ukAtol,
    ukDmccConsumer,
    ukGdprDpa,
    ukOsa,
    ukPecr,
    ukPsrs,
    usCaCcpa,
    usCaSb1119,
    usCaSb243,
    usCanSpam,
    usCardNetworkRules,
    usCfaa,
    usCoHb1263,
    usCoppa,
    us18usc2258a,
    usCtSb5,
    usDmca1201,
    usEftaRegE,
    usFtcAct5,
    usFtcHbnr,
    usGlba,
    usGuardAct,
    usHipaa,
    usHipaaBoundary,
    usIaSf2417,
    usMeLd1727,
    usNyArt47,
    usNyArt48,
    usOfac,
    usRiS2195,
    usStateAiTherapyBars,
    usStateBreach,
    usStateCompanionOther,
    usStatePrivacy,
    usTcpa,
    usTnSb1580,
    usTravelSellers,
    usUtAi,
    usWaHb2225,
    usWaMhmda,
    usWiretapSca,
    vnAiLaw,
    vnCybersecurityLaw,
    vnDataLaw,
    vnPdpl,
    zaCpaEcta,
    zaPopia,
    waitlistNotice,
  ].map((file) => regimeSchema.parse(file)),
  controlLibrary
);

/** Every regime, with its prose and sources, for `pnpm ctl` and the tests. */
export const regimeTable = regimes;

/** The controls a regime can name, and what proves each one. */
export const complianceControls = controls;

/** What the gate reads on every decision, without the prose. */
export const regimeLadder = ladder;

/** Every ISO 3166-1 code, with its status, wave and regimes. */
export const countryTable = defineCountries(
  countryRows.map((row) => countryRowSchema.parse(row)),
  regimes
);
