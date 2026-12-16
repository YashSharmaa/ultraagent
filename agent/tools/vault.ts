import { defineDynamic } from "eve/tools";
import controlPlane from "@config/control-plane";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { sendWebLink, whenLinkSaid } from "@agent/lib/web-link";
import { registeredTool } from "@agent/lib/registry/define";
import { vaultSetupPath, vaultSetupRequestSchema } from "@shared/vault/schema";
import { z } from "zod";

export const requestVaultImport = registeredTool("tool/request-vault-import", {
  availableInSubagents: false,
  inputSchema: z.object({}),
  endsTurn: whenLinkSaid,
  execute: (_input, context) =>
    sendWebLink(
      context.session.auth,
      "vault-import",
      controlPlane.copy.webLink.sentImport,
      "/vault?import=chrome"
    ),
});

export const requestVaultSetup = registeredTool("tool/request-vault-setup", {
  availableInSubagents: false,
  inputSchema: vaultSetupRequestSchema,
  endsTurn: whenLinkSaid,
  execute(request, context) {
    return sendWebLink(
      context.session.auth,
      "vault-setup",
      controlPlane.copy.webLink.sentVault,
      vaultSetupPath(request)
    );
  },
});

export default defineDynamic((context) =>
  resolveModeTools(context, {
    interactive: {
      request_vault_import: requestVaultImport,
      request_vault_setup: requestVaultSetup,
    },
  })
);
