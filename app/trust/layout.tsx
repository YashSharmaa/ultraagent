import { WorldFrame } from "@web/components/world/frame";

/** The trust pages are for reading, in soft daylight (face round, FCS8). */
export default function TrustLayout({ children }: LayoutProps<"/trust">) {
  return (
    <WorldFrame home="/trust" read>
      {children}
    </WorldFrame>
  );
}
