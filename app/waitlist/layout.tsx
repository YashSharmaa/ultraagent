import { WorldFrame } from "@web/components/world/frame";

/** The waitlist, in soft daylight (face round, FCS8). Its mark goes to the public record. */
export default function WaitlistLayout({ children }: LayoutProps<"/waitlist">) {
  return <WorldFrame home="/trust">{children}</WorldFrame>;
}
