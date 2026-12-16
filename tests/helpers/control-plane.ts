/**
 * A small synthetic control plane and adapter declarations for testing decisions.
 * Real vendors and the real config are tested in tests/control-plane/.
 */
import { buildAdapterCatalog } from "@core/control-plane/decide";
import type { PolicyAdapter, PolicyWorld } from "@core/control-plane/decide";
import { defineControlPlane } from "@core/control-plane/define";
import type {
  ControlPlaneInput,
  DataHandlingInput,
  DataPolicy,
  LlmRouteTable,
  PortId,
} from "@core/control-plane/types";
import { dataHandlingSchema } from "@core/control-plane/types";
import { deployedTriageQuestions } from "@core/control-plane/question-digest";
import { policyVersionOf } from "@core/control-plane/version";

/** 2026-11-10, inside every test declaration's review window. */
export const testNow = Date.parse("2026-11-10T12:00:00Z");

const route = { model: "test-model" };
const routes: LlmRouteTable = {
  triage: route,
  reply: route,
  coordinator: route,
  deep: route,
  browserWorker: route,
  vision: route,
  transcribe: route,
  compaction: route,
  memory: route,
  judge: route,
};

export const permissivePolicy: DataPolicy = {
  allowProcessingIn: ["US", "GLOBAL"],
  allowAtRestIn: ["US"],
  allowMetadataIn: ["US", "GLOBAL"],
  requireNoTraining: true,
  requireZdrFor: [],
  minEnforcement: "none",
  namedExceptions: [
    "channel-platform",
    "public-web",
    "user-connector",
    "abuse-carveout",
  ],
};

const marketDefaults = {
  stack: "main",
  channels: { telegram: { enabled: true }, whatsapp: { enabled: false } },
  features: { vision: true, payments: false },
  dataPolicy: permissivePolicy,
  disclosure: "Hey, I'm {{name}}, an AI.",
  // A regime with nothing in it, so the ladder has no say unless a test gives it one.
  regimes: ["test-regime"],
  reviewBy: "2030-01-01",
} satisfies Partial<ControlPlaneInput["markets"][string]>;

export const betaSubject = "aaaaaaaaaaaaaaaa";

export function testPlaneInput(): ControlPlaneInput {
  // A fresh copy each time, so one test's edit cannot leak into another.
  return structuredClone({
    product: { name: "Test", agentHandle: "test" },
    copy: {
      decline: {
        off: "{{name}} is off here.",
        waitlist: "{{name}} has a waitlist here.",
        beta: "{{name}} is invite only here.",
        channel_off: "{{name}} is not on this app here.",
        unknown_country: "{{name}} does not know this country.",
        needs_evidence: "{{name}} needs your number.",
      },
      failure: {
        turn_failed: "{{name}} broke.",
        route_unavailable: "{{name}} cannot do that here.",
        empty_after_work: "{{name}} found nothing.",
      },
      overflowHint: "want the rest?",
      onboarding: {
        disclosure: "{{name}} is an AI.",
        consent: "{{name}} sends what you write to AI services. Okay?",
        consentButton: "Okay",
        consentReminder: "Tap the button first.",
        contact: "{{name}} needs your number.",
        contactButton: "Share",
        contactReminder: "{{name}} still needs your number.",
        welcome: "You're in.",
        welcomeBack: "Back again.",
        stopped: "{{name}} stopped.",
        help: "{{name}} helps.",
        groupNote: "{{name}} is an AI and works in direct chats only.",
      },
      botProfile: {
        description: "{{name}} is an AI agent.",
        about: "{{name}} is an AI.",
        commands: [{ command: "start", description: "Start" }],
      },
    },
    cell: { id: "test-1", atRest: "US", metadata: "US" },
    requiredPorts: ["llm", "channel"],
    gated: [{ effectClass: ["reversible", "irreversible"] }],
    stacks: {
      main: {
        llm: {
          adapters: ["llm-a", "llm-b"],
          routes: { "llm-a": routes, "llm-b": routes },
        },
        channel: { telegram: ["chat-a"], whatsapp: ["chat-b"] },
        search: ["search-a", "search-b"],
      },
    },
    regimes: { "test-regime": { status: "in_force", blocking: [] } },
    markets: {
      us: { ...marketDefaults, status: "live", countries: ["US"] },
      au: { ...marketDefaults, status: "live", countries: ["AU"] },
      ca: {
        ...marketDefaults,
        status: "beta",
        countries: ["CA"],
        beta: { allowlist: [betaSubject] },
      },
      nz: { ...marketDefaults, status: "waitlist", countries: ["NZ"] },
      eu: { ...marketDefaults, status: "off", countries: ["DE", "FR"] },
      dev: {
        ...marketDefaults,
        status: "live",
        devOnly: true,
        countries: [],
        channels: { simulator: { enabled: true } },
      },
    },
    rules: [],
    routeEvals: [
      // A triage pass speaks for the questions it was taken on (decision RT2).
      ...(["llm-a", "llm-b"] as const).map((adapter) => ({
        adapter,
        route: "triage" as const,
        model: "test-model",
        at: "2026-11-04",
        passed: 1,
        total: 1,
        questions: deployedTriageQuestions,
      })),
      ...(["llm-a", "llm-b"] as const).flatMap((adapter) =>
        (["reply", "coordinator", "deep", "judge", "memory"] as const).map(
          (evaluated) => ({
            adapter,
            route: evaluated,
            model: "test-model",
            at: "2026-11-04",
            passed: 1,
            total: 1,
          })
        )
      ),
    ],
  } satisfies ControlPlaneInput);
}

export function testPlane(edit?: (input: ControlPlaneInput) => void) {
  const input = testPlaneInput();
  edit?.(input);
  return defineControlPlane(input);
}

/** A declaration that satisfies a permissive market, ready to be made worse. */
export function testHandling<P extends PortId>(
  adapterId: string,
  port: P,
  edit?: Partial<DataHandlingInput>
): DataHandlingInput & { readonly port: P } {
  const us = {
    geo: "US",
    scope: "country",
    enforcement: "endpoint-bound",
  } as const;
  return {
    adapterId,
    vendor: {
      kind: "third-party",
      name: "Vendor",
      legalEntity: "Vendor Inc",
      parentJurisdiction: "US",
    },
    processing: us,
    atRest: us,
    metadata: us,
    tlsTermination: us,
    humanAccess: us,
    training: { usesContentByDefault: false, disabledBy: "not-applicable" },
    retention: {
      defaultContentDays: 0,
      zdr: { available: true, activeForUs: true, carveOuts: [] },
      metadataDays: 0,
    },
    dpa: {
      url: "https://vendor.example/dpa",
      signed: true,
      transferMechanisms: ["SCC"],
    },
    subProcessors: {
      listUrl: "https://vendor.example/subs",
      noticeDays: 30,
      lastReviewed: "2026-11-04",
    },
    namedExceptions: [],
    features: { vision: {} },
    evidence: [
      {
        claim: "Test evidence",
        url: "https://vendor.example/doc",
        sourceType: "FP",
        retrieved: "2026-11-04",
      },
    ],
    reviewBy: "2027-02-02",
    ...edit,
    port,
  };
}

/** A built adapter as the engine sees it. It has no `create`: policy never calls it. */
export function testAdapter(
  adapterId: string,
  port: PortId,
  edit?: Partial<DataHandlingInput>,
  options?: {
    readonly status?: "built" | "planned";
    readonly devOnly?: boolean;
    readonly requiredEnv?: readonly string[];
  }
): PolicyAdapter {
  const requiredEnv = options?.requiredEnv ?? [];
  return {
    id: adapterId,
    port,
    status: options?.status ?? "built",
    devOnly: options?.devOnly ?? false,
    handling: dataHandlingSchema.parse(testHandling(adapterId, port, edit)),
    requiredEnv,
    optionalEnv: [],
    routesFrom: adapterId,
    availability(env) {
      const missingEnv = requiredEnv.filter((name) => !env[name]);
      return missingEnv.length === 0
        ? { available: true }
        : { available: false, reason: "missing_env", missingEnv };
    },
  };
}

export const testAdapters: readonly PolicyAdapter[] = [
  testAdapter("llm-a", "llm"),
  testAdapter("llm-b", "llm"),
  testAdapter("chat-a", "channel"),
  testAdapter("chat-b", "channel"),
  testAdapter("search-a", "search"),
  testAdapter("search-b", "search"),
];

export function testWorld(
  plane: PolicyWorld["plane"] = testPlane(),
  adapters: readonly PolicyAdapter[] = testAdapters,
  edit?: Partial<
    Pick<PolicyWorld, "now" | "production" | "envFor" | "signoffs">
  >
): PolicyWorld {
  return {
    plane,
    policyVersion: policyVersionOf(
      plane,
      adapters.map((adapter) => adapter.handling)
    ),
    catalog: buildAdapterCatalog(adapters),
    now: testNow,
    production: true,
    ...edit,
  };
}
