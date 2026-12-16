import { registeredMemory } from "@agent/lib/registry/definitions";
import {
  ownedFileMemory,
  preserveProfileMemoryCancellation,
  resolveProfileMemoryScope,
} from "../lib/profile-memory";

// Its description is its seed's as deployed (`memory/profile`).
export default registeredMemory("memory/profile", {
  // Named, because the framework's default digests the folder this runs from, and a move would
  // leave everyone's memory behind. `db/migrations/0032_stable_stored_keys.sql` moved it here.
  namespace: "profile-memory-v1",
  provider: preserveProfileMemoryCancellation(ownedFileMemory()),
  scope: resolveProfileMemoryScope,
});
