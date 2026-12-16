# The code machine's image

The OCI image every code machine runs (decisions HX11 and HX50 to HX58; contract in `docs/architecture.md` section 24). Built here, gated here, pinned in `image.lock.json`, run by HX-A's runner under gVisor.

## What is in it

| Area         | What                                                                                                                             | Licence class                                |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Base         | Debian trixie slim, pinned by index digest, packages from the dated snapshot in `image.json`                                     | Debian main (aggregation)                    |
| Python 3.13  | 98 wheels from `requirements.lock`, each pinned with every sha256, wheels only, no pip left in the venv                          | see the SBOM                                 |
| Data         | pandas, numpy, scipy, DuckDB, Polars, pyarrow, scikit-learn, seaborn, matplotlib                                                 | BSD, MIT, Apache                             |
| Spreadsheets | openpyxl, xlsxwriter, IronCalc (recalculation), numbers-parser                                                                   | MIT, BSD, Apache or MIT                      |
| Documents    | python-docx, python-pptx, markitdown, mammoth, WeasyPrint, reportlab, lxml                                                       | MIT, BSD                                     |
| PDFs         | pypdf, pdfplumber, pypdfium2 (PDFium), qpdf                                                                                      | BSD, MIT, Apache                             |
| Pictures     | Pillow, scikit-image, rembg with onnxruntime; HEIC through libheif's `heif-dec` with the libde265 decoder only                   | MIT-CMU, BSD, MIT; LGPL (a separate program) |
| OCR          | Tesseract 5 with the fast models for English and eleven Indian scripts                                                           | Apache                                       |
| Media        | FFmpeg 9.1, the FFmpeg-Builds LGPL build (OpenH264, no x264, no libzvbi)                                                         | LGPL-3.0-or-later (a separate program)       |
| Node 20      | `pptxgenjs`, `docx`, `pdf-lib` from `node/package-lock.json`, `npm ci --ignore-scripts`                                          | MIT                                          |
| Fonts        | Noto (Latin and the Indian scripts), Liberation, Carlito, Caladea, DejaVu                                                        | OFL, Apache                                  |
| Ours         | `python/sandbox_tools` (`sandbox-recalc`, `-render`, `-convert`, `-media`, `-cutout`, `-ocr`, `-video`, `-selfcheck`), `rootfs/` | proprietary                                  |
| Adapted      | `office/`: Anthropic's Office skills' scripts, with every GPL or MPL helper swapped (`office/NOTICE.md`)                         | Apache-2.0                                   |
| Skills       | `agent/subagents/code-agent/skills`, baked at `/home/sandbox/.agents/skills`                                                     | Apache-2.0 and ours                          |

Never in it (`licence/allowlist.json`, `never`): Ghostscript, MuPDF and PyMuPDF, poppler, pandoc, pdftk, LibreOffice, ImageMagick, Debian's GPL FFmpeg, x264, x265, OpenCV's wheel, pillow-heif, EbookLib, html2text, HyperFormula. Each has its allowed alternative there.

Heavy optional assets are **bundles** (`bundles/bundles.json`), mounted read-only by the runner: the cut-out models (IS-Net, Apache-2.0, the default; BiRefNet lite and full, MIT). The office bundle (LibreOffice) is held for counsel.

## Build and check

```bash
deploy/sandbox-image/build.sh build  --platform linux/arm64     # Docker with Buildx, else Podman
deploy/sandbox-image/build.sh check  --platform linux/arm64     # self-check, SBOM, licences, FFmpeg, size; writes the lock
deploy/sandbox-image/build.sh repro  --platform linux/arm64     # two builds from nothing must give one image id
deploy/sandbox-image/build.sh bundle models --out <folder>      # fetch, verify, pack the models bundle
deploy/sandbox-image/build.sh lock                              # re-resolve requirements.in into requirements.lock
node deploy/sandbox-image/tools/cli.ts gate --sbom sbom/linux-arm64.cdx.json --stage beta   # what counsel's signature would unblock
```

- `check` runs the machine as the runner does: no network, read-only root, every capability dropped, not root, `bash -lc`. Set `SANDBOX_MODELS_VOLUME` (a volume made with `podman volume import <name> models.tar`) or `SANDBOX_BUNDLES` to include the cut-out check.
- Under Podman, build steps use chroot isolation: under gVisor, the local runner's default runtime, a step's writes stay in gVisor's own overlay and the layer commits empty. Only our own Dockerfile runs that way; the machine always runs under gVisor.
- FFmpeg's two pinned files come from FFmpeg-Builds, which removes a dated release after 14 days unless it is a month's last (kept two years). Keep your own copy, with their sha256 sums and the release they came from, in a folder outside git: `SANDBOX_FFMPEG_MIRROR=<that folder's full path>` builds from it with no download, its sha256 checked against `image.json` before the build and again inside it (HX211). A re-pin puts the new files there first.
- `check` fails an FFmpeg whose configure line, as `ffmpeg -version` prints it in the machine, has `--enable-gpl`, `--enable-nonfree`, or any library FFmpeg-Builds' own scripts keep out of its LGPL builds (`tools/ffmpeg.ts` lists them, libzvbi among them), and the image tests read each recorded SBOM's configure line through the same check (HX212). The build of 31 October 2026 (`autobuild-2026-10-31-12-59`) linked libzvbi, which carries GPL-2-only code, and is not to be pinned again.
- A passing `check` also tags the image `localhost/sandbox-image:lock-<arch>-<first 12 of its id>`, so the image the lock records keeps a name when a later build takes `:arm64`. Nobody prunes or removes images on the shared runner; a round removes only what it created, by name (HX211).
- `pnpm check` (vitest) re-runs the licence gate on the recorded SBOMs, checks the inputs against `image.lock.json`, and checks the policy over every input: change an input without rebuilding and it fails.

## Counsel's signature

`licence/allowlist.json` names every licence the image carries, in four classes. `allowed` is AGENTS.md's own list; `permissive` and `copyleft` (as aggregation, or a package named with why) pass only at `internal` until counsel signs this exact file; `never` blocks everywhere. Counsel makes an Ed25519 key (`openssl genpkey -algorithm ed25519 -out counsel.pem`), gives the public half for `licence/signers.json` in a reviewed change, and signs with `node deploy/sandbox-image/tools/cli.ts sign --key counsel.pem --signer <id>`. Any later edit to the list voids the signature.

## What waits

- **linux/amd64**: not built here (the local runner is arm64). The same `build.sh build && check` on an amd64 host records it.
- **On a runner droplet**: gVisor's overhead against `runc`, cold start, and the self-check on a droplet kernel.
- **On counsel**: the signature.
- **Later and measured** (AD11): a Jupyter kernel.
