// The picture behind the image fixtures: a scene a model can describe in words a test can
// check, with a location and a sentinel planted in its metadata. Run by generate.sh.
import { join } from "node:path";
import sharp from "sharp";

const [, , work, out] = process.argv;

const scene = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200">
  <rect width="1600" height="1200" fill="#7ec8e3"/>
  <rect y="800" width="1600" height="400" fill="#3a7d44"/>
  <circle cx="1300" cy="220" r="120" fill="#ffd400"/>
  <rect x="300" y="520" width="520" height="340" fill="#c1121f"/>
  <polygon points="260,520 560,280 860,520" fill="#3d2b1f"/>
  <rect x="490" y="680" width="120" height="180" fill="#ffffff"/>
  <text x="800" y="1120" font-family="Helvetica" font-size="110" font-weight="700" fill="#ffffff" text-anchor="middle">RED BARN 42</text>
</svg>`;

const exif = {
  IFD0: {
    ImageDescription: "LOCATION-SENTINEL-37.7749",
    Make: "SentinelCamera",
    Orientation: "1",
  },
  IFD3: {
    GPSLatitudeRef: "N",
    GPSLatitude: "37/1 46/1 2964/100",
    GPSLongitudeRef: "W",
    GPSLongitude: "122/1 25/1 960/100",
  },
};

const pixels = await sharp(Buffer.from(scene)).png().toBuffer();
await sharp(pixels)
  .withExif(exif)
  .jpeg({ quality: 88 })
  .toFile(join(work, "scene-tagged.jpg"));
await sharp(pixels)
  .resize(800)
  .withExif(exif)
  .jpeg({ quality: 82 })
  .toFile(join(out, "photo-tagged.jpg"));
await sharp(pixels).resize(640).png().toFile(join(out, "photo.png"));
await sharp(pixels)
  .resize(640)
  .webp({ quality: 70 })
  .toFile(join(out, "photo.webp"));
await sharp(pixels).resize(320).gif().toFile(join(out, "photo.gif"));
await sharp(pixels).resize(320).tiff().toFile(join(out, "photo.tiff"));
await sharp(pixels)
  .resize(320)
  .avif({ quality: 50 })
  .toFile(join(out, "photo.avif"));
