import { eq } from "drizzle-orm";
import { keepOutRulesSchema, type KeepOutRule } from "@core/safety/keep-out";
import type { AccessScope } from "@shared/identity/access-scope";
import {
  emptyUserProfile,
  parseUserProfile,
  userProfilePatchSchema,
  type UserProfile,
  type UserProfilePatch,
} from "@shared/user-profile/schema";
import { db } from "@db";
import { userProfiles } from "../schema/workspaces";
import { ensureScope } from "./scope";

const selection = {
  addressLine1: userProfiles.addressLine1,
  addressLine2: userProfiles.addressLine2,
  city: userProfiles.city,
  countryCode: userProfiles.countryCode,
  dateOfBirth: userProfiles.dateOfBirth,
  email: userProfiles.email,
  firstName: userProfiles.firstName,
  lastName: userProfiles.lastName,
  phone: userProfiles.phone,
  postalCode: userProfiles.postalCode,
  region: userProfiles.region,
};

export async function readUserProfile(scope: AccessScope) {
  const rows = await db
    .select(selection)
    .from(userProfiles)
    .where(eq(userProfiles.workspaceId, scope.workspaceId))
    .limit(1);
  return parseUserProfile(rows[0] ?? emptyUserProfile);
}

export async function replaceUserProfile(
  scope: AccessScope,
  input: UserProfile
) {
  await ensureScope(scope);
  const profile = parseUserProfile(input);
  await writeUserProfile(scope, profile);
  return profile;
}

export async function patchUserProfile(
  scope: AccessScope,
  input: UserProfilePatch
) {
  const patch = userProfilePatchSchema.parse(input);
  const profile = parseUserProfile({
    ...(await readUserProfile(scope)),
    ...patch,
  });
  await ensureScope(scope);
  await writeUserProfile(scope, profile);
  return profile;
}

async function writeUserProfile(scope: AccessScope, profile: UserProfile) {
  const updatedAt = new Date();
  await db
    .insert(userProfiles)
    .values({ ...profile, updatedAt, workspaceId: scope.workspaceId })
    .onConflictDoUpdate({
      target: userProfiles.workspaceId,
      set: { ...profile, updatedAt },
    });
}

/**
 * The kinds of detail they asked to keep out of anything sent for them (AE40), as stored: kinds
 * and when they were said, never a value. No row, or an empty column, is none: they ruled nothing
 * out. A column that is there but no longer reads as rules throws (SAF59, amending "a row that
 * cannot be read as rules is none"): it is unread, never absent, so the last fence holds the send
 * (`KeptOutUnreadError`, SAF33) and what they say next is not written over it.
 */
export async function readKeepOut(scope: AccessScope): Promise<KeepOutRule[]> {
  const rows = await db
    .select({ keepOut: userProfiles.keepOut })
    .from(userProfiles)
    .where(eq(userProfiles.workspaceId, scope.workspaceId))
    .limit(1);
  const kept = rows[0]?.keepOut;
  if (kept === undefined || kept === null) return [];
  return keepOutRulesSchema.parse(kept);
}

/** Their rules as they now stand; an empty list clears the column. */
export async function writeKeepOut(
  scope: AccessScope,
  rules: readonly KeepOutRule[]
) {
  const keepOut = rules.length === 0 ? null : keepOutRulesSchema.parse(rules);
  const updatedAt = new Date();
  await ensureScope(scope);
  await db
    .insert(userProfiles)
    .values({ workspaceId: scope.workspaceId, keepOut, updatedAt })
    .onConflictDoUpdate({
      target: userProfiles.workspaceId,
      set: { keepOut, updatedAt },
    });
}
