import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkBudget } from "../tools/budget.ts";
import { gplOrNonfreeLibraries, readFfmpegVersion } from "../tools/ffmpeg.ts";
import { jsonSha256, treeSha256 } from "../tools/hashes.ts";
import { currentInputs, readLock, staleInputs } from "../tools/lock.ts";
import {
  bundlesSchema,
  files,
  imageFolder,
  imageSpecSchema,
  readJson,
  sbomSchema,
  type BuiltPlatform,
} from "../tools/spec.ts";

const spec = readJson(files.spec, imageSpecSchema);
const skills = path.resolve(
  imageFolder,
  "../../agent/subagents/code-agent/skills"
);
const lock = readLock();
const entries = spec.platforms.map(
  (platform) => [platform, lock?.platforms[platform]] as const
);
const built = entries.flatMap(([platform, entry]): [string, BuiltPlatform][] =>
  entry?.state === "built" ? [[platform, entry]] : []
);
const waiting = entries.flatMap(([platform, entry]) =>
  entry?.state === "waiting" ? [[platform, entry.reason] as const] : []
);

describe("the image the lock names (HX50)", () => {
  it("is recorded, with an entry for every platform image.json names", () => {
    expect(lock).toBeDefined();
    expect(built.length + waiting.length).toBe(spec.platforms.length);
  });

  it("was built from exactly the inputs in the repository (else: build.sh build, then check)", () => {
    expect(
      staleInputs(
        lock ?? {
          schema: 1,
          description: "",
          inputs: {},
          platforms: {},
          bundles: {},
        },
        currentInputs(skills)
      )
    ).toEqual([]);
  });

  it("holds the code agent's skills as the repository has them", () => {
    expect(lock?.inputs["skills/"]).toBe(treeSha256(skills));
  });

  it("has at least one platform built", () => {
    expect(built.length).toBeGreaterThan(0);
  });

  it.each(built)(
    "%s passed every gate when it was recorded",
    (platform, entry) => {
      expect(jsonSha256(readFileSync(files.sbomFor(platform), "utf8"))).toBe(
        entry.sbomSha256
      );
      expect(entry.ffmpeg.gplFree).toBe(true);
      expect(entry.selfcheck.passed).toBeGreaterThanOrEqual(19);
      expect(entry.licenceGate.stage).toBe("internal");
      expect(checkBudget(spec.budget, entry).passed).toBe(true);
    }
  );

  it.each(waiting)("%s waits, and says why", (_platform, reason) => {
    expect(reason.length).toBeGreaterThan(20);
  });

  it("records each ready bundle's tar", () => {
    const bundles = readJson(files.bundles, bundlesSchema);
    const ready = Object.entries(bundles.bundles).flatMap(([name, bundle]) =>
      bundle.status === "ready" ? [[name, bundle.files.length] as const] : []
    );
    expect(ready.map(([name]) => [name, lock?.bundles[name]?.files])).toEqual(
      ready
    );
  });
});

describe("the size budget (SR19, HX53)", () => {
  const mib = 1024 * 1024;
  it("passes within it and fails over it", () => {
    expect(
      checkBudget(spec.budget, {
        uncompressedBytes: 100 * mib,
        compressedBytes: 50 * mib,
      }).passed
    ).toBe(true);
    expect(
      checkBudget(spec.budget, {
        uncompressedBytes: (spec.budget.uncompressedMiB + 1) * mib,
        compressedBytes: 50 * mib,
      }).passed
    ).toBe(false);
    expect(
      checkBudget(spec.budget, {
        uncompressedBytes: 100 * mib,
        compressedBytes: (spec.budget.compressedMiB + 1) * mib,
      }).passed
    ).toBe(false);
  });
});

describe("the FFmpeg build may carry no GPL or nonfree part (HX11)", () => {
  // The pinned build's version and configure lines, as `ffmpeg -version` prints them on linux/arm64:
  // FFmpeg-Builds autobuild-2026-11-30-12-45, n9.1-7-gb19b76de55, lgpl-shared (HX212).
  const ours = [
    "ffmpeg version n9.1-7-gb19b76de55-20261130 Copyright (c) 2000-2026 the FFmpeg developers",
    String.raw`configuration: --prefix=/ffbuild/prefix --pkg-config-flags=--static --pkg-config=pkg-config --cross-prefix=aarch64-ffbuild-linux-gnu- --arch=aarch64 --cpu=armv8-a --target-os=linux --enable-version3 --disable-debug --enable-shared --disable-static --enable-iconv --enable-zlib --enable-libxml2 --enable-libsoxr --enable-openssl --enable-libvmaf --enable-fontconfig --enable-libharfbuzz --enable-libfreetype --enable-libfribidi --enable-lcms2 --enable-vulkan --enable-libdav1d --enable-libvorbis --enable-librav1e --enable-librsvg --enable-libxcb --enable-xlib --enable-libpulse --enable-gmp --enable-lzma --enable-liblcevc-dec --enable-opencl --enable-amf --enable-libaom --disable-avisynth --enable-chromaprint --disable-libdavs2 --disable-libdvdread --disable-libdvdnav --disable-libfdk-aac --enable-ffnvcodec --enable-cuda-llvm --disable-frei0r --enable-libgme --enable-libkvazaar --enable-libaribb24 --enable-libaribcaption --enable-libass --enable-libbluray --enable-libcurl --enable-libjxl --enable-libmp3lame --enable-libopus --enable-libplacebo --enable-librist --enable-libssh --enable-libtheora --enable-libvpx --enable-libwebp --enable-libzmq --enable-lv2 --disable-libvpl --enable-openal --enable-liboapv --enable-libopencore-amrnb --enable-libopencore-amrwb --enable-libopenh264 --enable-libopenjpeg --enable-libopenmpt --disable-librubberband --disable-schannel --enable-sdl2 --enable-libsnappy --enable-libsrt --enable-libsvtav1 --enable-libtwolame --enable-libuavs3d --enable-libdrm --enable-vaapi --enable-vapoursynth --disable-libvidstab --enable-libvvenc --disable-whisper --disable-libx264 --disable-libx265 --disable-libxavs2 --disable-libxvid --enable-libzimg --disable-libzvbi --extra-cflags=-DLIBTWOLAME_STATIC --extra-cxxflags= --extra-libs='-lgomp -ldl' --extra-ldflags=-pthread --extra-ldexeflags=' -Wl,-rpath,\$\$ORIGIN/../lib' --cc=aarch64-ffbuild-linux-gnu-gcc --cxx=aarch64-ffbuild-linux-gnu-g++ --ar=aarch64-ffbuild-linux-gnu-gcc-ar --ranlib=aarch64-ffbuild-linux-gnu-gcc-ranlib --nm=aarch64-ffbuild-linux-gnu-gcc-nm --extra-version=20261130`,
  ].join("\n");
  // The build HX211 pinned for a day, autobuild-2026-10-31-12-59, as read from its linux/arm64
  // libavutil: LGPL by its flags, but with libzvbi, whose GPL-2-only code FFmpeg-Builds took out of
  // its LGPL builds on 2026-11-07 (issue #694, commit 162691525a). Kept so the gate keeps failing it.
  const october = [
    "ffmpeg version n9.0.2-39-g7adfbe40dc-20261031 Copyright (c) 2000-2026 the FFmpeg developers",
    String.raw`configuration: --prefix=/ffbuild/prefix --pkg-config-flags=--static --pkg-config=pkg-config --cross-prefix=aarch64-ffbuild-linux-gnu- --arch=aarch64 --cpu=armv8-a --target-os=linux --enable-version3 --disable-debug --enable-shared --disable-static --enable-iconv --enable-zlib --enable-libxml2 --enable-libsoxr --enable-openssl --enable-libvmaf --enable-fontconfig --enable-libharfbuzz --enable-libfreetype --enable-libfribidi --enable-lcms2 --enable-vulkan --enable-libdav1d --enable-libvorbis --enable-librav1e --enable-librsvg --enable-libxcb --enable-xlib --enable-libpulse --enable-gmp --enable-lzma --enable-liblcevc-dec --enable-opencl --enable-amf --enable-libaom --disable-avisynth --enable-chromaprint --disable-libdavs2 --disable-libdvdread --disable-libdvdnav --disable-libfdk-aac --enable-ffnvcodec --enable-cuda-llvm --disable-frei0r --enable-libgme --enable-libkvazaar --enable-libaribb24 --enable-libaribcaption --enable-libass --enable-libbluray --enable-libjxl --enable-libmp3lame --enable-libopus --enable-libplacebo --enable-librist --enable-libssh --enable-libtheora --enable-libvpx --enable-libwebp --enable-libzmq --enable-lv2 --disable-libvpl --enable-openal --enable-liboapv --enable-libopencore-amrnb --enable-libopencore-amrwb --enable-libopenh264 --enable-libopenjpeg --enable-libopenmpt --disable-librubberband --disable-schannel --enable-sdl2 --enable-libsnappy --enable-libsrt --enable-libsvtav1 --enable-libtwolame --enable-libuavs3d --enable-libdrm --enable-vaapi --enable-vapoursynth --disable-libvidstab --enable-libvvenc --disable-whisper --disable-libx264 --disable-libx265 --disable-libxavs2 --disable-libxvid --enable-libzimg --enable-libzvbi --extra-cflags=-DLIBTWOLAME_STATIC --extra-cxxflags= --extra-libs='-lgomp -ldl' --extra-ldflags=-pthread --extra-ldexeflags=' -Wl,-rpath,\$\$ORIGIN/../lib' --cc=aarch64-ffbuild-linux-gnu-gcc --cxx=aarch64-ffbuild-linux-gnu-g++ --ar=aarch64-ffbuild-linux-gnu-gcc-ar --ranlib=aarch64-ffbuild-linux-gnu-gcc-ranlib --nm=aarch64-ffbuild-linux-gnu-gcc-nm --extra-version=20261031`,
  ].join("\n");

  it("passes the LGPL build", () => {
    const build = readFfmpegVersion(ours);
    expect(build.problems).toEqual([]);
    expect(build.licence).toBe("LGPL-3.0-or-later");
  });

  it("fails a build with --enable-gpl, --enable-nonfree or a GPL encoder", () => {
    expect(
      readFfmpegVersion(
        ours.replace("--enable-version3", "--enable-version3 --enable-gpl")
      ).problems.join()
    ).toContain("--enable-gpl");
    expect(
      readFfmpegVersion(
        ours.replace("--enable-version3", "--enable-nonfree")
      ).problems.join()
    ).toContain("--enable-nonfree");
    expect(
      readFfmpegVersion(
        ours.replace("--disable-libx264", "--enable-libx264")
      ).problems.join()
    ).toContain("libx264");
    expect(readFfmpegVersion("garbage").problems.length).toBeGreaterThan(0);
  });

  it("fails the build of 31 October 2026, for libzvbi alone (FFmpeg-Builds #694)", () => {
    const build = readFfmpegVersion(october);
    expect(build.licence).toBe("LGPL-3.0-or-later");
    expect(build.problems).toEqual([
      "it links a GPL or nonfree library (--enable-libzvbi)",
    ]);
  });

  it.each(gplOrNonfreeLibraries)(
    "fails a build with %s, a GPL or nonfree library (tools/ffmpeg.ts says whose list names it)",
    (flag) => {
      expect(
        readFfmpegVersion(
          ours.replace("--enable-version3", `--enable-version3 ${flag}`)
        ).problems
      ).toEqual([`it links a GPL or nonfree library (${flag})`]);
    }
  );

  it.each(built)(
    "%s: the configure line its SBOM records passes the same check, so its gplFree holds",
    (platform) => {
      const sbom = readJson(files.sbomFor(platform), sbomSchema);
      const ffmpeg = sbom.components.find(({ name }) => name === "ffmpeg");
      const configuration = ffmpeg?.properties.find(
        ({ name }) => name === "sandbox:ffmpeg-configuration"
      )?.value;
      expect(configuration).toBeDefined();
      expect(
        readFfmpegVersion(
          `ffmpeg version ${ffmpeg?.version ?? ""}\nconfiguration: ${configuration ?? ""}`
        ).problems
      ).toEqual([]);
    }
  );
});

describe("the in-image Office helpers keep Anthropic's notice (HX51)", () => {
  it("ships the Apache-2.0 text and says what changed", () => {
    expect(
      readFileSync(path.join(imageFolder, "office/LICENSE.txt"), "utf8")
    ).toContain("Apache License");
    const notice = readFileSync(
      path.join(imageFolder, "office/NOTICE.md"),
      "utf8"
    );
    for (const changed of [
      "accept_changes.py",
      "thumbnail.py",
      "recalc.py",
      "redlining.py",
      "convert_pdf_to_images.py",
      "soffice.py",
    ]) {
      expect(notice).toContain(changed);
    }
    expect(
      existsSync(path.join(imageFolder, "office/scripts/office/soffice.py"))
    ).toBe(false);
  });
});

describe("the machine's own commands (HX50)", () => {
  const bin = path.join(imageFolder, "rootfs/opt/sandbox/bin");
  const wrappers = readdirSync(bin)
    .filter((name) => name !== "sandbox-keepalive")
    .map(
      (name) =>
        [
          name,
          /-m sandbox_tools\.(\w+)/u.exec(
            readFileSync(path.join(bin, name), "utf8")
          )?.[1] ?? "",
        ] as const
    );

  it.each(wrappers)("%s runs a module that exists (%s)", (_name, module) => {
    expect(
      existsSync(path.join(imageFolder, "python/sandbox_tools", `${module}.py`))
    ).toBe(true);
  });
});
