/**
 * The memory page's layout draws no frame: only the page knows whether its code came back, and the
 * confirmed page carries the quiet nav a page waiting for its code does not (WEB-4), so the page
 * draws its own `WorldFrame` (soft daylight, FCS8).
 */
export default function MemoryLayout({ children }: LayoutProps<"/memory">) {
  return children;
}
