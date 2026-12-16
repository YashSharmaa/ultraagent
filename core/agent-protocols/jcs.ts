/**
 * The JSON Canonicalization Scheme (RFC 8785), which the A2A agent card's signature is taken over
 * (A2A 1.0, section 8.4.1): no whitespace, every object's members sorted by their names' UTF-16
 * code units, strings as ECMAScript's `JSON.stringify` writes them, and numbers in ECMAScript's own
 * shortest form. A number that is not finite has no JSON form, so it fails rather than becomes null.
 * Pure. It lives beside the agent-peers port, whose adapter verifies other agents' cards with it.
 */
export { canonicalJson } from "../ports/agent-peers";
