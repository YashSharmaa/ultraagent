import type { BrandAllowance } from "./brand.ts";

/**
 * Everything that may still contain the old name, and nothing does. The licence and the
 * third-party notices are legal text, kept as written by `legalFiles` in `brand.ts`. A line
 * added here has to say what it is and which workstream removes it, and this may only shrink.
 */
export const brandAllowlist: readonly BrandAllowance[] = [];
