import { z } from "zod";
import { formats } from "@core/ports/formats";

export const vaultItemKinds = [
  "login",
  "address",
  "contact",
  "phone",
  "identity",
  "token",
  // A site's sign-in kept when the person ticked "Keep me signed in" (decision BW14).
  "signin_session",
  // An authenticator app's setup key for one site: its codes are made on our server and go
  // straight into the page, never to a model (founder ruling N6, decision FN1).
  "totp",
] as const;

export const vaultItemKindSchema = z.enum(vaultItemKinds);

const vaultCreateItemKindSchema = vaultItemKindSchema.extract([
  "login",
  "address",
  "contact",
  "totp",
]);

const vaultItemSchema = z.object({
  account: z.string(),
  createdAt: z.string(),
  hasSecret: z.boolean(),
  id: z.string(),
  kind: vaultItemKindSchema,
  label: z.string(),
  updatedAt: z.string(),
});

const boundedValue = z.string().trim().min(1).max(20_000);
const optionalBoundedValue = z
  .string()
  .trim()
  .max(20_000)
  .optional()
  .transform((value) => (value?.length ? value : undefined));

export const loginIdentifierTypeSchema = z.enum(["email", "phone", "username"]);

export const loginOriginSchema = z.url().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) && url.origin === value;
}, "Enter a website origin such as https://www.ubereats.com.");

const loginIdentifierValueSchema = z
  .string()
  .trim()
  .min(1, "Enter the sign-in identifier.")
  .max(300);

export const loginIdentifierSchema = z
  .object({
    type: loginIdentifierTypeSchema,
    value: loginIdentifierValueSchema,
  })
  .superRefine((identifier, context) => {
    if (
      identifier.type === "email" &&
      !z.email().safeParse(identifier.value).success
    ) {
      context.addIssue({
        code: "custom",
        message: "Enter a valid email identifier.",
        path: ["value"],
      });
    }
  });

const loginAuthenticationSchema = z.discriminatedUnion("type", [
  z.object({
    password: z.string().min(1).max(20_000),
    type: z.literal("password"),
  }),
  z.object({ type: z.literal("email_otp") }),
  z.object({ type: z.literal("sms_otp") }),
]);

const loginVaultPayloadBaseSchema = z.object({
  authentication: loginAuthenticationSchema,
  identifier: loginIdentifierSchema,
  kind: z.literal("login"),
});

const legacyLoginVaultPayloadSchema = loginVaultPayloadBaseSchema
  .extend({
    version: z.literal(1),
  })
  .superRefine(validateLoginVaultPayload);

export const loginVaultPayloadSchema = loginVaultPayloadBaseSchema
  .extend({
    origin: loginOriginSchema,
    version: z.literal(2),
  })
  .superRefine(validateLoginVaultPayload);

const readableLoginVaultPayloadSchema = z.union([
  loginVaultPayloadSchema,
  legacyLoginVaultPayloadSchema,
]);

function validateLoginVaultPayload(
  payload: z.infer<typeof loginVaultPayloadBaseSchema>,
  context: z.RefinementCtx
) {
  if (
    payload.authentication.type === "email_otp" &&
    payload.identifier.type !== "email"
  ) {
    context.addIssue({
      code: "custom",
      message: "Email OTP requires an email identifier.",
      path: ["identifier", "type"],
    });
  }
  if (
    payload.authentication.type === "sms_otp" &&
    payload.identifier.type !== "phone"
  ) {
    context.addIssue({
      code: "custom",
      message: "SMS OTP requires a phone identifier.",
      path: ["identifier", "type"],
    });
  }
}

export const addressVaultPayloadSchema = z.object({
  city: boundedValue,
  countryCode: z
    .string()
    .trim()
    .min(2)
    .max(2)
    .transform((value) => value.toUpperCase()),
  kind: z.literal("address"),
  line1: boundedValue,
  line2: optionalBoundedValue,
  postalCode: boundedValue,
  recipientName: boundedValue,
  region: boundedValue,
  version: z.literal(1),
});

export const contactVaultPayloadSchema = z
  .object({
    dateOfBirth: formats.isoDate().optional(),
    email: optionalBoundedValue,
    fullName: optionalBoundedValue,
    kind: z.literal("contact"),
    phone: optionalBoundedValue,
    version: z.literal(1),
  })
  .superRefine((payload, context) => {
    if (payload.email && !z.email().safeParse(payload.email).success) {
      context.addIssue({
        code: "custom",
        message: "Enter a valid contact email.",
        path: ["email"],
      });
    }
  })
  .refine(
    (payload) =>
      [
        payload.dateOfBirth,
        payload.email,
        payload.fullName,
        payload.phone,
      ].some(Boolean),
    { message: "Enter at least one contact value." }
  );

/** The hashes an authenticator setup key may name (RFC 6238 section 1.2). SHA-1 is the default. */
const totpAlgorithms = ["SHA1", "SHA256", "SHA512"] as const;

/**
 * An authenticator's setup key as a site shows it: base32, in any case, with spaces or dashes
 * between groups and `=` padding allowed, read back as upper case with none of those. At least 16
 * characters (80 bits, what most sites give), at most 128.
 */
export const totpSecretSchema = z
  .string()
  .transform((value) => value.replaceAll(/[\s=-]+/gu, "").toUpperCase())
  .pipe(
    z
      .string()
      .min(16, "Enter the whole setup key the site shows.")
      .max(128)
      .regex(
        /^[A-Z2-7]+$/u,
        "A setup key has only the letters A to Z and the digits 2 to 7."
      )
  );

/**
 * An authenticator app's entry for one site (founder ruling N6, decision FN1). Its codes are
 * worked out on our server from this and typed straight into that site's code field: the model
 * never sees the key or a code, and nothing here is shown again once saved.
 */
export const totpVaultPayloadSchema = z.object({
  kind: z.literal("totp"),
  version: z.literal(1),
  origin: loginOriginSchema,
  secret: totpSecretSchema,
  algorithm: z.enum(totpAlgorithms).default("SHA1"),
  digits: z.union([z.literal(6), z.literal(7), z.literal(8)]).default(6),
  period: z.number().int().min(15).max(120).default(30),
  issuer: optionalBoundedValue.pipe(z.string().max(100).optional()),
  accountName: optionalBoundedValue.pipe(z.string().max(200).optional()),
});

/**
 * What an `otpauth://totp/...` address a site's QR code carries says, as the payload's own
 * fields, or undefined for anything else (an `hotp` counter, or no secret). Key URI format:
 * https://github.com/google/google-authenticator/wiki/Key-Uri-Format
 */
export function parseOtpauthAddress(address: string) {
  const parsed = URL.parse(address.trim());
  if (parsed?.protocol !== "otpauth:" || parsed.host.toLowerCase() !== "totp") {
    return undefined;
  }
  const secret = totpSecretSchema.safeParse(
    parsed.searchParams.get("secret") ?? ""
  );
  if (!secret.success) return undefined;
  const label = decodeURIComponent(parsed.pathname.replace(/^\/+/u, ""));
  const [labelIssuer, labelAccount] = label.includes(":")
    ? [label.slice(0, label.indexOf(":")), label.slice(label.indexOf(":") + 1)]
    : [undefined, label];
  const algorithm = z
    .enum(totpAlgorithms)
    .safeParse(parsed.searchParams.get("algorithm")?.toUpperCase());
  const asked = Number(parsed.searchParams.get("digits") ?? "6");
  const digits: 6 | 7 | 8 = asked === 7 ? 7 : asked === 8 ? 8 : 6;
  const period = Number(parsed.searchParams.get("period") ?? "30");
  return {
    secret: secret.data,
    algorithm: algorithm.success ? algorithm.data : "SHA1",
    digits,
    period:
      Number.isInteger(period) && period >= 15 && period <= 120 ? period : 30,
    issuer: nonEmpty(
      (parsed.searchParams.get("issuer") ?? labelIssuer)?.trim().slice(0, 100)
    ),
    accountName: nonEmpty(labelAccount.trim().slice(0, 200)),
  };
}

/** A value with words in it, or undefined. */
function nonEmpty(value: string | undefined) {
  return value === undefined || value === "" ? undefined : value;
}

export const loginVaultPayloadStringSchema = serializedPayloadSchema(
  loginVaultPayloadSchema,
  "Enter complete login details."
);
export const addressVaultPayloadStringSchema = serializedPayloadSchema(
  addressVaultPayloadSchema,
  "Enter a complete address."
);
export const contactVaultPayloadStringSchema = serializedPayloadSchema(
  contactVaultPayloadSchema,
  "Enter at least one contact value."
);
const totpVaultPayloadStringSchema = serializedPayloadSchema(
  totpVaultPayloadSchema,
  "Enter the site and its whole setup key."
);

export const vaultCreateItemSchema = z
  .object({
    account: z.string().trim().max(200).default(""),
    kind: vaultCreateItemKindSchema,
    label: z.string().trim().min(1).max(120),
    secret: z.string().min(1).max(20_000),
  })
  .superRefine((input, context) => {
    const secretSchema = {
      address: addressVaultPayloadStringSchema,
      contact: contactVaultPayloadStringSchema,
      login: loginVaultPayloadStringSchema,
      totp: totpVaultPayloadStringSchema,
    }[input.kind];
    if (!secretSchema.safeParse(input.secret).success) {
      context.addIssue({
        code: "custom",
        message: `Complete the ${input.kind} details before saving.`,
        path: ["secret"],
      });
    }
  });

export const vaultImportItemsSchema = z
  .array(
    vaultCreateItemSchema.refine((item) => item.kind === "login", {
      message: "Bulk imports support login credentials only.",
    })
  )
  .min(1)
  .max(3_000);

export const vaultSetupRequestSchema = z.union([
  z
    .object({
      identifierType: loginIdentifierTypeSchema,
      kind: z.literal("login"),
      label: z.string().trim().min(1).max(120),
      origin: loginOriginSchema,
      target: z.literal("vault"),
    })
    .strict(),
  // An authenticator is for one site, named by its exact origin, as a login is (FN1).
  z
    .object({
      kind: z.literal("totp"),
      label: z.string().trim().min(1).max(120).optional(),
      origin: loginOriginSchema,
      target: z.literal("vault"),
    })
    .strict(),
  z
    .object({
      kind: vaultCreateItemKindSchema.exclude(["login", "totp"]),
      label: z.string().trim().min(1).max(120).optional(),
      target: z.literal("vault"),
    })
    .strict(),
]);

export type VaultCreateItem = z.infer<typeof vaultCreateItemSchema>;
export type VaultImportItems = z.infer<typeof vaultImportItemsSchema>;
export type VaultItem = z.infer<typeof vaultItemSchema>;
export type VaultItemKind = z.infer<typeof vaultItemKindSchema>;
export type VaultSetupRequest = z.infer<typeof vaultSetupRequestSchema>;

export function serializeLoginVaultPayload(
  input: z.input<typeof loginVaultPayloadSchema>
) {
  return JSON.stringify(loginVaultPayloadSchema.parse(input));
}

export function serializeAddressVaultPayload(
  input: z.input<typeof addressVaultPayloadSchema>
) {
  return JSON.stringify(addressVaultPayloadSchema.parse(input));
}

export function serializeContactVaultPayload(
  input: z.input<typeof contactVaultPayloadSchema>
) {
  return JSON.stringify(contactVaultPayloadSchema.parse(input));
}

export function parseLoginVaultPayload(value: string) {
  return parseSerializedPayload(readableLoginVaultPayloadSchema, value);
}

export function parseAddressVaultPayload(value: string) {
  return parseSerializedPayload(addressVaultPayloadSchema, value);
}

export function parseContactVaultPayload(value: string) {
  return parseSerializedPayload(contactVaultPayloadSchema, value);
}

export function serializeTotpVaultPayload(
  input: z.input<typeof totpVaultPayloadSchema>
) {
  return JSON.stringify(totpVaultPayloadSchema.parse(input));
}

export function parseTotpVaultPayload(value: string) {
  return parseSerializedPayload(totpVaultPayloadSchema, value);
}

/** What the vault shows for an authenticator: its site, and never the key. */
export function totpAccountHint(origin: string) {
  return `${new URL(origin).hostname} · authenticator codes`;
}

export function loginAccountHint(
  identifier: z.infer<typeof loginIdentifierSchema>,
  origin?: string
) {
  const identifierHint = (() => {
    switch (identifier.type) {
      case "email": {
        const [localPart, domain] = identifier.value.split("@", 2);
        if (!localPart || !domain) return "Saved email";
        return `${localPart.slice(0, 1)}•••@${domain}`;
      }
      case "phone":
        return `Phone · •••• ${lastCharacters(identifier.value, 4)}`;
      case "username":
        return `Username · ${identifier.value.slice(0, 2)}•••`;
    }
    throw new Error("Unsupported login identifier type.");
  })();
  return origin
    ? `${new URL(origin).hostname} · ${identifierHint}`
    : identifierHint;
}

export function parseVaultSetupSearchParams(
  query: Record<string, string | readonly string[] | undefined>
) {
  const identifierType = firstQueryValue(query.identifier_type);
  const origin = firstQueryValue(query.origin);
  const input = {
    kind: firstQueryValue(query.kind),
    label: firstQueryValue(query.label),
    target: firstQueryValue(query.setup),
  };

  return vaultSetupRequestSchema.safeParse(
    identifierType === undefined && origin === undefined
      ? input
      : input.kind === "totp"
        ? { ...input, origin }
        : { ...input, identifierType, origin }
  );
}

/**
 * The vault's setup page and its query, with no origin: the link a person gets is made where a
 * phone can open it (`sendWebLink`, decision LK6).
 */
export function vaultSetupPath(request: VaultSetupRequest) {
  const query = new URLSearchParams();
  query.set("setup", request.target);
  query.set("kind", request.kind);
  if (request.kind === "login") {
    query.set("identifier_type", request.identifierType);
    query.set("origin", request.origin);
  }
  if (request.kind === "totp") query.set("origin", request.origin);
  // The label goes last: a messaging client that runs following text into the
  // link only corrupts the editable nickname instead of a validated field.
  if (request.label) query.set("label", request.label);
  return `/vault?${query.toString()}`;
}

function lastCharacters(value: string, count: number) {
  return value.replaceAll(/\D/gu, "").slice(-count);
}

function firstQueryValue(value: string | readonly string[] | undefined) {
  const parsed = z.union([z.string(), z.array(z.string())]).safeParse(value);
  if (!parsed.success) return undefined;
  return Array.isArray(parsed.data) ? parsed.data[0] : parsed.data;
}

function serializedPayloadSchema(schema: z.ZodType, message: string) {
  return z.string().superRefine((value, context) => {
    if (!parseSerializedPayload(schema, value)) {
      context.addIssue({ code: "custom", message });
    }
  });
}

function parseSerializedPayload<T>(schema: z.ZodType<T>, value: string) {
  try {
    return schema.safeParse(JSON.parse(value)).data;
  } catch {
    return undefined;
  }
}
