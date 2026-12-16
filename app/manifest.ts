import type { MetadataRoute } from "next";
import controlPlane from "@config/control-plane";
import { siteCopy } from "@config/copy";
import { worldColours } from "@core/brand/page";
import { fillName } from "@core/turn/entry";

/**
 * What a phone reads to put the app's page on its home screen (FCS42): the name from config, the
 * landing page's line, and the icons `pnpm brand:render` makes from the master mark, one of them
 * with the mark inside the circle a maskable icon may be cut to. It opens in the browser, as a
 * bookmark does: there is no app to install, people use the product by messaging it.
 */
export default function manifest(): MetadataRoute.Manifest {
  const name = controlPlane.product.name;
  return {
    name,
    short_name: name,
    description: fillName(controlPlane, siteCopy.description),
    start_url: "/",
    display: "browser",
    background_color: worldColours.light.ground,
    theme_color: worldColours.light.ground,
    icons: [
      { src: "/brand/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/brand/icon-512.png", sizes: "512x512", type: "image/png" },
      {
        src: "/brand/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
