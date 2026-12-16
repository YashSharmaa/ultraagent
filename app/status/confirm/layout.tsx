import { WorldFrame } from "@web/components/world/frame";

/** A status email's confirm link, in soft daylight (face round, FCS8). */
export default function StatusConfirmLayout({
  children,
}: LayoutProps<"/status/confirm">) {
  return <WorldFrame home="/status">{children}</WorldFrame>;
}
