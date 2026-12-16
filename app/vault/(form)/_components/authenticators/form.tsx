"use client";

import { useMutation } from "@tanstack/react-query";
import { type SubmitEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { z } from "zod";
import { Button } from "@web/components/ui/button";
import { DialogFooter } from "@web/components/ui/dialog";
import { FieldGroup } from "@web/components/ui/field";
import {
  loginOriginSchema,
  parseOtpauthAddress,
  serializeTotpVaultPayload,
  totpSecretSchema,
} from "@shared/vault/schema";
import { useTRPC } from "@web/trpc/client";
import { FormField } from "../field";

/**
 * What the site showed when they turned on an authenticator app: its setup key, or the
 * `otpauth://` address its QR code carries (decision FN1). Either is read here and sealed with
 * the rest of the vault; a code is made from it on the server only, and it is never shown again.
 */
const authenticatorFormSchema = z
  .object({
    key: z.string().trim().min(1, "Paste the setup key the site shows."),
    nickname: z
      .string()
      .trim()
      .min(1, "Enter a name for this authenticator.")
      .max(120),
    origin: z
      .string()
      .trim()
      .transform(normalizeOrigin)
      .pipe(loginOriginSchema),
  })
  .superRefine((form, context) => {
    if (form.key.toLowerCase().startsWith("otpauth://")) {
      if (!parseOtpauthAddress(form.key)) {
        context.addIssue({
          code: "custom",
          message: "That address is not a time-based authenticator setup.",
          path: ["key"],
        });
      }
      return;
    }
    const key = totpSecretSchema.safeParse(form.key);
    if (!key.success) {
      context.addIssue({
        code: "custom",
        message: key.error.issues[0]?.message ?? "Enter the whole setup key.",
        path: ["key"],
      });
    }
  });

export function AuthenticatorForm({
  initialLabel = "",
  initialOrigin = "",
  onSaved,
}: {
  readonly initialLabel?: string;
  readonly initialOrigin?: string;
  readonly onSaved: () => void;
}) {
  const router = useRouter();
  const trpc = useTRPC();
  const create = useMutation(
    trpc.vault.create.mutationOptions({
      onSuccess: () => {
        router.refresh();
        onSaved();
      },
    })
  );
  const [attempted, setAttempted] = useState(false);
  const [form, setForm] = useState({
    key: "",
    nickname: initialLabel,
    origin: initialOrigin,
  });
  const result = authenticatorFormSchema.safeParse(form);
  const errors =
    attempted && !result.success
      ? z.flattenError(result.error).fieldErrors
      : {};

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAttempted(true);
    if (!result.success) return;
    const fromAddress = parseOtpauthAddress(result.data.key);
    create.mutate({
      account: "",
      kind: "totp",
      label: result.data.nickname,
      secret: serializeTotpVaultPayload({
        ...(fromAddress ?? { secret: result.data.key }),
        kind: "totp",
        origin: result.data.origin,
        version: 1,
      }),
    });
  };

  return (
    <form noValidate onSubmit={submit}>
      <FieldGroup>
        <FormField
          error={errors.nickname?.[0]}
          id="vault-authenticator-label"
          label="Name"
          onChange={(nickname) => {
            setForm((current) => ({ ...current, nickname }));
          }}
          placeholder="GitHub"
          value={form.nickname}
        />
        <FormField
          autoComplete="url"
          error={errors.origin?.[0]}
          id="vault-authenticator-origin"
          inputMode="url"
          label="Website"
          onChange={(origin) => {
            setForm((current) => ({ ...current, origin }));
          }}
          placeholder="https://github.com"
          type="url"
          value={form.origin}
        />
        <FormField
          autoCapitalize="off"
          autoComplete="off"
          description="When the site offers an authenticator app, choose to enter the key by hand, and paste it here, or the otpauth:// link its QR code holds. Codes are made on our server and typed into that site only."
          error={errors.key?.[0]}
          id="vault-authenticator-key"
          label="Setup key"
          onChange={(key) => {
            setForm((current) => ({ ...current, key }));
          }}
          spellCheck={false}
          type="password"
          value={form.key}
        />
      </FieldGroup>
      <DialogFooter>
        <Button disabled={create.isPending} type="submit">
          Save authenticator
        </Button>
      </DialogFooter>
    </form>
  );
}

function normalizeOrigin(value: string) {
  const candidate = value.includes("://") ? value : `https://${value}`;
  try {
    return new URL(candidate).origin;
  } catch {
    return value;
  }
}
