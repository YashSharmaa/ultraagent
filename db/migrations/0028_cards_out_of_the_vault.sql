ALTER TABLE "control_plane_override_audit" DROP CONSTRAINT "control_plane_override_audit_action_check";--> statement-breakpoint
ALTER TABLE "vault_items" DROP CONSTRAINT "vault_items_kind_check";--> statement-breakpoint
-- The hosted product stores no cards, so what was stored goes, sealed value first. Decision 21.
DELETE FROM "encrypted_secrets" WHERE "namespace" = 'vault' AND ("workspace_id", "id") IN (SELECT "workspace_id", "id" FROM "vault_items" WHERE "kind" = 'payment');--> statement-breakpoint
DELETE FROM "vault_items" WHERE "kind" = 'payment';--> statement-breakpoint
ALTER TABLE "control_plane_override_audit" ADD CONSTRAINT "control_plane_override_audit_action_check" CHECK ("control_plane_override_audit"."action" IN ('set', 'unset', 'signoff', 'signoff_revoked', 'incident_opened', 'incident_notified', 'incident_closed'));--> statement-breakpoint
ALTER TABLE "vault_items" ADD CONSTRAINT "vault_items_kind_check" CHECK ("vault_items"."kind" IN ('login', 'address', 'contact', 'phone', 'identity', 'token'));