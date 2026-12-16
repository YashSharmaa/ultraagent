import { WorldFrame } from "@web/components/world/frame";

/** A status email's leave link, in soft daylight (face round, FCS8). */
export default function StatusLeaveLayout({
  children,
}: LayoutProps<"/status/leave">) {
  return <WorldFrame home="/status">{children}</WorldFrame>;
}
