import type { Metadata } from "next";
import controlPlane from "@config/control-plane";
import { siteCopy } from "@config/copy";
import { fillName } from "@core/turn/entry";
import { publicWebOrigin } from "@shared/environment/origin";
import "./globals.css";

const name = controlPlane.product.name;
const description = fillName(controlPlane, siteCopy.description);

/**
 * The app's tab and home-screen icons are its file conventions (`icon.svg`, `favicon.ico`,
 * `apple-icon.png`) and its manifest is `manifest.ts`, all made from the one master mark by
 * `pnpm brand:render` (FCS41). A pasted link to one of its pages shows the share picture made with
 * the mark (FCS43), found from this deployment's own public address, so a tunnel or a cell's own
 * host shows a picture it serves (cold audit 254). Where none is set, no picture is named at all,
 * never one on a fixed address.
 */
export function generateMetadata(): Metadata {
  const origin = publicWebOrigin();
  if (origin === undefined) return shared;
  return {
    ...shared,
    metadataBase: new URL(origin),
    openGraph: {
      ...shared.openGraph,
      images: [
        { url: "/brand/share.jpg", width: 1200, height: 630, alt: name },
      ],
    },
    twitter: { card: "summary_large_image" },
  };
}

const shared = {
  title: name,
  description,
  openGraph: {
    type: "website",
    siteName: name,
    title: name,
    description,
  },
  twitter: { card: "summary" },
} satisfies Metadata;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
