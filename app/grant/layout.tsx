import { WorldFrame } from "@web/components/world/frame";

/** A one-time link's page, in soft daylight (face round, FCS8). Its mark links nowhere. */
export default function GrantLayout({ children }: LayoutProps<"/grant">) {
  return <WorldFrame>{children}</WorldFrame>;
}
