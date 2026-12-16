/**
 * Written by `pnpm apps:catalogue` (`catalogueFileTexts` in `../snapshot.ts`), never by hand: one
 * loader per app, each a literal import, so an app's actions are read only when first needed.
 */
export const catalogueAppFiles = {} as const satisfies Readonly<
  Record<string, () => Promise<object>>
>;
