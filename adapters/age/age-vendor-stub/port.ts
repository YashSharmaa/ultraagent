/**
 * Where a vendor's estimate or check will go. Nothing here can say anyone is an adult, so a
 * market that asks for more than a self-declaration stays as restricted as it is until a real
 * one takes this place. It is here so that path is one that runs, and fails closed, today.
 */
import type { AgeAssurancePort } from "@core/ports/age";
import type { AdapterDeps } from "@core/ports/common";

export function createVendorStubPort(_deps: AdapterDeps): AgeAssurancePort {
  return {
    start: () => Promise.resolve({ kind: "unavailable" }),
    read: () => Promise.resolve({ status: "unavailable" }),
  };
}
