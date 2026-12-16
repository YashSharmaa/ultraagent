/**
 * The FFmpeg build may carry no GPL or nonfree part (decisions HX11, HX58): the
 * image ships the FFmpeg-Builds LGPL build, and this reads `ffmpeg -version`
 * from the built machine to prove it. `--enable-version3` makes it
 * LGPL-3.0-or-later.
 *
 * FFmpeg's own configure refuses its GPL and nonfree libraries without
 * `--enable-gpl` or `--enable-nonfree`, but it does not know every licence a
 * library carries: libzvbi holds GPL-2-only code, and FFmpeg-Builds' LGPL
 * builds enabled it until its commit 162691525a of 2026-11-07 ("Make zvbi
 * nonfree-only", issue #694). So the configure line is also read against every
 * library FFmpeg-Builds' own scripts keep out of its LGPL variants
 * (`[[ $VARIANT == lgpl* ]] && return -1`) or allow only in nonfree ones
 * (`[[ $VARIANT == nonfree* ]] || return -1`), as its scripts.d read on
 * 2026-12-07 (HX212).
 */
export const gplOrNonfreeLibraries: readonly string[] = [
  // scripts.d/50-avisynth.sh, LGPL variants off
  "--enable-avisynth",
  // scripts.d/50-davs2.sh, LGPL variants off
  "--enable-libdavs2",
  // scripts.d/50-dvd/40-libdvdread.sh and 50-libdvdnav.sh, LGPL variants off
  "--enable-libdvdread",
  "--enable-libdvdnav",
  // scripts.d/50-fdk-aac.sh, nonfree only
  "--enable-libfdk-aac",
  // scripts.d/50-frei0r.sh, LGPL variants off
  "--enable-frei0r",
  // scripts.d/50-rubberband.sh, LGPL variants off
  "--enable-librubberband",
  // scripts.d/50-vidstab.sh, LGPL variants off
  "--enable-libvidstab",
  // scripts.d/50-x264.sh and 50-x265.sh, LGPL variants off
  "--enable-libx264",
  "--enable-libx265",
  // scripts.d/50-xavs2.sh, LGPL variants off; libxavs is in FFmpeg's own GPL list
  "--enable-libxavs2",
  "--enable-libxavs",
  // scripts.d/50-xvid.sh, LGPL variants off
  "--enable-libxvid",
  // scripts.d/50-zvbi.sh, nonfree only since 2026-11-07 (GPL-2-only code)
  "--enable-libzvbi",
];

export interface FfmpegBuild {
  readonly version: string;
  readonly flags: readonly string[];
  readonly licence: string;
  readonly problems: readonly string[];
}

/** Every flag of the configure line that brings in a GPL or nonfree part. */
function configureProblems(flags: readonly string[]): string[] {
  return [
    ...(flags.includes("--enable-gpl")
      ? ["it was built with --enable-gpl"]
      : []),
    ...(flags.includes("--enable-nonfree")
      ? ["it was built with --enable-nonfree"]
      : []),
    ...flags
      .filter((flag) => gplOrNonfreeLibraries.includes(flag))
      .map((flag) => `it links a GPL or nonfree library (${flag})`),
  ];
}

export function readFfmpegVersion(text: string): FfmpegBuild {
  const lines = text.split("\n");
  const version = /^ffmpeg version (\S+)/u.exec(lines[0] ?? "")?.[1] ?? "";
  const configuration = lines.find((line) => line.startsWith("configuration:"));
  const flags = configuration
    ? configuration.slice("configuration:".length).trim().split(/\s+/u)
    : [];
  const problems = [
    ...(version ? [] : ["ffmpeg -version printed no version line"]),
    ...(configuration ? [] : ["ffmpeg -version printed no configuration line"]),
    ...configureProblems(flags),
  ];
  const licence = flags.includes("--enable-gpl")
    ? "GPL"
    : flags.includes("--enable-version3")
      ? "LGPL-3.0-or-later"
      : "LGPL-2.1-or-later";
  return { version, flags, licence, problems };
}
