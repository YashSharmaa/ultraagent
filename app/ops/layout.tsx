import type { Metadata } from "next";
import controlPlane from "@config/control-plane";

export const metadata: Metadata = {
  title: `${controlPlane.product.name} operator console`,
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default function OperatorLayout({ children }: LayoutProps<"/ops">) {
  return children;
}
