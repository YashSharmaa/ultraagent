import Image from "next/image";

/**
 * The mascot, small, in the quiet places where a character warms a page (LND3): the plush U with
 * its dot, as `pnpm site:render` took it from the plush's own renderer and `pnpm brand:render` put
 * it in the kit. `rest` leans back content (a place kept on the waitlist); `wait` looks a little
 * aside (a page with nothing in it yet). A picture with no words: what it means is said beside it.
 */
export function WorldMascot({ pose }: { readonly pose: "rest" | "wait" }) {
  return (
    <Image
      alt=""
      className="world-mascot"
      height={320}
      src={`/brand/mascot-${pose}.webp`}
      unoptimized
      width={320}
    />
  );
}
