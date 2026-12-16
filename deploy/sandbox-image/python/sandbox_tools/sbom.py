"""Writes the image's SBOM and manifest at build time (decision HX11).

    python -m sandbox_tools.sbom --sbom <path> --manifest <path> --source-date-epoch <s>

The SBOM is CycloneDX 1.6 JSON and lists every component the image carries:

- each Debian package, with the licences its machine-readable copyright file
  names, joined with AND (every licence in the package covers some file);
- each Python distribution, with its declared licence (the License-Expression
  field first, then its classifiers and License field) and the licence files it
  ships, each with its sha256, so a reviewed reading can be pinned to the text;
- each native library a wheel vendors (an auditwheel `<name>.libs` folder);
- each npm package, the FFmpeg build with its configure line, the code agent's
  skills (with their tree hash) and our own tools.

It decides nothing. `tools/licence.ts` reads it on the build host and gates it
against `licence/allowlist.json`, and the build fails on any licence the list
does not name. Two builds of the same inputs write the same bytes.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
import uuid
from datetime import datetime, timezone
from importlib import metadata
from pathlib import Path

VENV_SITE = Path("/opt/sandbox/venv/lib/python3.13/site-packages")
NODE_MODULES = Path("/opt/sandbox/node/node_modules")
FFMPEG = Path("/opt/ffmpeg")
SKILLS = Path("/home/sandbox/.agents/skills")
TOOLS = Path("/opt/sandbox/python/sandbox_tools")
OFFICE = Path("/opt/sandbox/office")
DPKG_STATUS = Path("/var/lib/dpkg/status")

# Debian's short licence names, as DEP-5 copyright files write them, and their
# SPDX ids. A name not here becomes LicenseRef-debian-<name>, which the gate
# blocks until the allow-list classifies it.
DEBIAN_TO_SPDX = {
    "apache-2.0": "Apache-2.0",
    "artistic": "Artistic-1.0-Perl",
    "artistic-2.0": "Artistic-2.0",
    "bsd-2-clause": "BSD-2-Clause",
    "bsd-3-clause": "BSD-3-Clause",
    "bsd-4-clause": "BSD-4-Clause",
    "bsl-1.0": "BSL-1.0",
    "cc0-1.0": "CC0-1.0",
    "cc-by-3.0": "CC-BY-3.0",
    "cc-by-4.0": "CC-BY-4.0",
    "cc-by-sa-3.0": "CC-BY-SA-3.0",
    "cc-by-sa-4.0": "CC-BY-SA-4.0",
    "curl": "curl",
    "expat": "MIT",
    "ftl": "FTL",
    "gfdl-1.2+": "GFDL-1.2-or-later",
    "gfdl-1.3": "GFDL-1.3-only",
    "gfdl-1.3+": "GFDL-1.3-or-later",
    "gpl": "GPL-1.0-or-later",
    "gpl-1": "GPL-1.0-only",
    "gpl-1+": "GPL-1.0-or-later",
    "gpl-2": "GPL-2.0-only",
    "gpl-2+": "GPL-2.0-or-later",
    "gpl-2.0": "GPL-2.0-only",
    "gpl-2.0+": "GPL-2.0-or-later",
    "gpl-3": "GPL-3.0-only",
    "gpl-3+": "GPL-3.0-or-later",
    "gpl-3.0": "GPL-3.0-only",
    "gpl-3.0+": "GPL-3.0-or-later",
    "ijg": "IJG",
    "isc": "ISC",
    "lgpl": "LGPL-2.0-or-later",
    "lgpl-2": "LGPL-2.0-only",
    "lgpl-2+": "LGPL-2.0-or-later",
    "lgpl-2.0+": "LGPL-2.0-or-later",
    "lgpl-2.1": "LGPL-2.1-only",
    "lgpl-2.1+": "LGPL-2.1-or-later",
    "lgpl-3": "LGPL-3.0-only",
    "lgpl-3+": "LGPL-3.0-or-later",
    "lgpl-3.0+": "LGPL-3.0-or-later",
    "libpng": "Libpng",
    "libpng-2.0": "libpng-2.0",
    "mit": "MIT",
    "mpl-1.1": "MPL-1.1",
    "mpl-2.0": "MPL-2.0",
    "ofl-1.1": "OFL-1.1",
    "openssl": "OpenSSL",
    "psf-2": "PSF-2.0",
    "public-domain": "LicenseRef-public-domain",
    "python": "PSF-2.0",
    "sil-ofl-1.1": "OFL-1.1",
    "unicode-dfs-2016": "Unicode-DFS-2016",
    "unicode-3.0": "Unicode-3.0",
    "x11": "X11",
    "zlib": "Zlib",
    "0bsd": "0BSD",
    # Short names some packages write their own way
    "apache-2": "Apache-2.0",
    "bsd-2": "BSD-2-Clause",
    "bsd-3": "BSD-3-Clause",
    "bsd3": "BSD-3-Clause",
    "cc0": "CC0-1.0",
    "gpl3": "GPL-3.0-only",
    "mit-x11": "X11",
    "pd": "LicenseRef-public-domain",
    "unlicense": "Unlicense",
}

# Names a copyright file already writes as SPDX ids are kept as written.
SPDX_AS_WRITTEN = re.compile(
    r"^(?:A?GPL|LGPL|GFDL)-\d\.\d(?:-only|-or-later)$|^(?:MIT|ISC|Zlib|curl|FTL|IJG|X11|0BSD|MIT-0|PSF-2\.0|OFL-1\.1|MPL-[12]\.[01]|Apache-2\.0|BSD-[234]-Clause|CC0-1\.0|BSL-1\.0|Unicode-DFS-2016|Unicode-3\.0)$"
)

# Trove classifiers that name one licence exactly. "BSD License" is not here:
# it does not say which BSD, so a package with only that needs a reviewed
# reading in the allow-list.
CLASSIFIER_TO_SPDX = {
    "Apache Software License": "Apache-2.0",
    "Apache License 2.0": "Apache-2.0",
    "MIT License": "MIT",
    "MIT No Attribution License (MIT-0)": "MIT-0",
    "ISC License (ISCL)": "ISC",
    "Mozilla Public License 2.0 (MPL 2.0)": "MPL-2.0",
    "Python Software Foundation License": "PSF-2.0",
    "The Unlicense (Unlicense)": "Unlicense",
    "zlib/libpng License": "Zlib",
    "Historical Permission Notice and Disclaimer (HPND)": "HPND",
    "GNU Lesser General Public License v3 or later (LGPLv3+)": "LGPL-3.0-or-later",
    "GNU Lesser General Public License v2 or later (LGPLv2+)": "LGPL-2.0-or-later",
    "GNU General Public License v2 or later (GPLv2+)": "GPL-2.0-or-later",
    "GNU General Public License v3 (GPLv3)": "GPL-3.0-only",
    "GNU Affero General Public License v3": "AGPL-3.0-only",
    "GNU Affero General Public License v3 or later (AGPLv3+)": "AGPL-3.0-or-later",
    "Mozilla Public License 1.1 (MPL 1.1)": "MPL-1.1",
}

# A License field that is exactly one of these is taken as that SPDX id.
PLAIN_LICENCE = {
    "mit": "MIT",
    "mit license": "MIT",
    "apache 2.0": "Apache-2.0",
    "apache-2.0": "Apache-2.0",
    "apache license 2.0": "Apache-2.0",
    "apache license, version 2.0": "Apache-2.0",
    "bsd-2-clause": "BSD-2-Clause",
    "bsd-3-clause": "BSD-3-Clause",
    "3-clause bsd license": "BSD-3-Clause",
    "isc": "ISC",
    "mpl-2.0": "MPL-2.0",
    "psf-2.0": "PSF-2.0",
}

LICENCE_FILE = re.compile(r"(^|/)(licen[cs]e|copying|notice|copyright|authors)([.\-_][^/]*)?$", re.I)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def tree_sha256(root: Path) -> str:
    """The skills tree's hash, computed exactly as tools/skills.ts does on the host."""
    lines = []
    for path in sorted(root.rglob("*"), key=lambda p: p.relative_to(root).as_posix().encode()):
        relative = path.relative_to(root).as_posix()
        if path.name == ".DS_Store" or "__pycache__" in path.parts:
            continue
        if path.is_symlink():
            raise SystemExit(f"skills must hold no symbolic links: {relative}")
        if path.is_file():
            lines.append(f"{relative}\n{sha256_file(path)}\n")
    return hashlib.sha256("".join(lines).encode()).hexdigest()


# ---------------------------------------------------------------------------
# Debian


def dpkg_packages() -> list[dict[str, str]]:
    packages, current = [], {}
    last_key = None
    for line in DPKG_STATUS.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            if current:
                packages.append(current)
            current, last_key = {}, None
            continue
        if line[0] in " \t":
            if last_key:
                current[last_key] += "\n" + line.strip()
            continue
        key, _, value = line.partition(":")
        current[key] = value.strip()
        last_key = key
    if current:
        packages.append(current)
    return [p for p in packages if p.get("Status", "").endswith(" installed")]


def spdx_id_from_debian(short: str) -> str:
    """One DEP-5 short name, with any "with <exception>", as an SPDX id."""
    base, _, exception = short.strip().partition(" with ")
    name = base.strip().lower()
    if SPDX_AS_WRITTEN.match(base.strip()):
        spdx = base.strip()
    elif name.startswith("public-domain"):
        spdx = "LicenseRef-public-domain"
    else:
        spdx = DEBIAN_TO_SPDX.get(name) or "LicenseRef-debian-" + re.sub(r"[^A-Za-z0-9.]+", "-", base.strip()).strip("-")
    if exception.strip():
        spdx += " WITH LicenseRef-debian-" + re.sub(r"[^A-Za-z0-9.]+", "-", exception.strip()).strip("-")
    return spdx


def spdx_from_debian(expression: str) -> str:
    """One DEP-5 License line ("GPL-2+ or Artistic", "LGPL-2.1+ with X exception").

    DEP-5 joins names with lower-case "or" and "and", and a comma joins looser
    than either: "GPL-1+ or Artistic, and BSD-3-clause" is "(GPL-1+ or
    Artistic) and BSD-3-clause". Each comma group is parenthesised, so SPDX's
    own precedence (AND before OR) cannot regroup it.
    """
    text = re.sub(r"\s*,\s*or\s+", " or ", expression.strip(), flags=re.I)
    groups = [g for g in re.split(r"\s*,\s*(?:and\s+)?", text, flags=re.I) if g.strip()]
    if not groups:
        return "NOASSERTION"
    rendered = []
    for group in groups:
        words = re.split(r"\s+(or|and)\s+", group.strip(), flags=re.I)
        tokens = [w.upper() if i % 2 else spdx_id_from_debian(w) for i, w in enumerate(words)]
        joined = " ".join(tokens)
        rendered.append(f"({joined})" if len(groups) > 1 and len(tokens) > 1 else joined)
    expr = " AND ".join(rendered)
    return f"({expr})" if " OR " in expr and len(groups) == 1 else expr


def debian_licences(package: str) -> tuple[str, str]:
    """The package's licences and where they were read: (expression, source)."""
    path = Path("/usr/share/doc") / package / "copyright"
    if not path.is_file():
        return "NOASSERTION", "no-copyright-file"
    text = path.read_text(encoding="utf-8", errors="replace")
    if not re.match(r"^Format:\s*\S+", text):
        return "NOASSERTION", "copyright-not-machine-readable"
    found: list[str] = []
    for line in text.splitlines():
        if line.startswith("License:"):
            spdx = spdx_from_debian(line[len("License:") :])
            if spdx != "NOASSERTION" and spdx not in found:
                found.append(spdx)
    if not found:
        return "NOASSERTION", "copyright-names-no-licence"
    return " AND ".join(sorted(found)), "debian-dep5"


def debian_components() -> list[dict]:
    components = []
    for pkg in dpkg_packages():
        name, version, arch = pkg["Package"], pkg.get("Version", ""), pkg.get("Architecture", "")
        expression, source = debian_licences(name)
        components.append(
            component(
                kind="debian-package",
                name=name,
                version=version,
                purl=f"pkg:deb/debian/{name}@{version}?arch={arch}",
                licence=expression,
                properties={
                    "sandbox:licence-source": source,
                    "sandbox:debian-source": pkg.get("Source", name).split(" ")[0],
                },
            )
        )
    return components


# ---------------------------------------------------------------------------
# Python


def python_licence(dist: metadata.Distribution) -> tuple[str, str]:
    meta = dist.metadata
    expression = (meta.get("License-Expression") or "").strip()
    if expression:
        return expression, "license-expression"
    classifiers = [
        c.split(" :: ")[-1] for c in meta.get_all("Classifier") or [] if c.startswith("License ::")
    ]
    exact = sorted({CLASSIFIER_TO_SPDX[c] for c in classifiers if c in CLASSIFIER_TO_SPDX})
    known = {c for c in classifiers if c in CLASSIFIER_TO_SPDX}
    # Several licence classifiers do not say AND or OR, and "BSD License" does
    # not say which BSD: both need a reviewed reading.
    if len(exact) == 1 and known == set(classifiers):
        return exact[0], "classifier"
    plain = PLAIN_LICENCE.get((meta.get("License") or "").strip().lower())
    if plain and not classifiers:
        return plain, "license-field"
    if plain and exact == [plain]:
        return plain, "license-field"
    return "NOASSERTION", "needs-review"


def python_components() -> list[dict]:
    components = []
    for dist in sorted(metadata.distributions(path=[str(VENV_SITE)]), key=lambda d: d.metadata["Name"].lower()):
        name = re.sub(r"[-_.]+", "-", dist.metadata["Name"]).lower()
        version = dist.version
        licence, source = python_licence(dist)
        licence_files = []
        vendored = []
        for file in dist.files or []:
            posix = file.as_posix()
            located = Path(str(dist.locate_file(file)))
            if ".dist-info/" in posix and LICENCE_FILE.search(posix) and located.is_file():
                licence_files.append(f"{posix.split('.dist-info/', 1)[1]}={sha256_file(located)}")
            first = posix.split("/", 1)[0]
            if first.endswith(".libs") and ".so" in posix:
                vendored.append(posix.split("/", 1)[1])
        components.append(
            component(
                kind="python-package",
                name=name,
                version=version,
                purl=f"pkg:pypi/{name}@{version}",
                licence=licence,
                properties={
                    "sandbox:licence-source": source,
                    "sandbox:licence-files": ";".join(sorted(licence_files)),
                    "sandbox:declared-license": " ".join((dist.metadata.get("License") or "").split())[:200],
                    "sandbox:classifiers": ";".join(
                        sorted(c.split(" :: ")[-1] for c in dist.metadata.get_all("Classifier") or [] if c.startswith("License ::"))
                    ),
                },
            )
        )
        for library in sorted(vendored):
            stem = re.sub(r"-[0-9a-f]{8}(?=\.so)", "", Path(library).name)
            components.append(
                component(
                    kind="vendored-library",
                    name=stem,
                    version="",
                    purl=f"pkg:generic/{stem}?vendored-by={name}",
                    licence="NOASSERTION",
                    properties={"sandbox:vendored-by": f"{name}@{version}", "sandbox:file": library},
                )
            )
    return components


# ---------------------------------------------------------------------------
# npm, FFmpeg, skills, our tools


def npm_package_dirs() -> list[Path]:
    """Every installed package: a folder in a node_modules folder (or in a scope
    folder there) that holds a package.json, nested node_modules included."""
    found = []
    for modules in [NODE_MODULES, *sorted(p for p in NODE_MODULES.rglob("node_modules") if p.is_dir())]:
        for entry in sorted(modules.iterdir()):
            if entry.name.startswith(".") or not entry.is_dir():
                continue
            candidates = sorted(entry.iterdir()) if entry.name.startswith("@") else [entry]
            found.extend(c for c in candidates if (c / "package.json").is_file())
    return found


def npm_components() -> list[dict]:
    components = []
    for folder in npm_package_dirs():
        data = json.loads((folder / "package.json").read_text(encoding="utf-8"))
        name = data.get("name") or folder.name
        parts = folder.relative_to(NODE_MODULES).parts
        licence = data.get("license")
        if isinstance(licence, dict):
            licence = licence.get("type")
        components.append(
            component(
                kind="npm-package",
                name=name,
                version=data.get("version", ""),
                purl=f"pkg:npm/{name.replace('@', '%40')}@{data.get('version', '')}"
                + ("" if len(parts) <= (2 if name.startswith("@") else 1) else "?nested=" + "/".join(parts)),
                licence=str(licence) if licence else "NOASSERTION",
                properties={"sandbox:path": "node_modules/" + "/".join(parts)},
            )
        )
    return components


def ffmpeg_component() -> dict:
    result = subprocess.run(
        [str(FFMPEG / "bin/ffmpeg"), "-hide_banner", "-version"],
        capture_output=True,
        text=True,
        check=True,
    )
    version_line = result.stdout.splitlines()[0]
    configuration = next(
        (line.split(":", 1)[1].strip() for line in result.stdout.splitlines() if line.startswith("configuration:")),
        "",
    )
    flags = configuration.split()
    if "--enable-gpl" in flags:
        licence = "GPL-3.0-or-later" if "--enable-version3" in flags else "GPL-2.0-or-later"
    else:
        licence = "LGPL-3.0-or-later" if "--enable-version3" in flags else "LGPL-2.1-or-later"
    if "--enable-nonfree" in flags:
        licence = "LicenseRef-ffmpeg-nonfree"
    version = version_line.split()[2] if len(version_line.split()) > 2 else ""
    return component(
        kind="binary",
        name="ffmpeg",
        version=version,
        purl=f"pkg:generic/ffmpeg@{version}",
        licence=licence,
        properties={
            "sandbox:ffmpeg-configuration": configuration,
            "sandbox:licence-files": f"LICENSE.txt={sha256_file(FFMPEG / 'LICENSE.txt')}",
        },
    )


def skills_component() -> dict:
    return component(
        kind="skills",
        name="code-agent-skills",
        version="",
        purl="pkg:generic/code-agent-skills",
        licence="Apache-2.0 AND LicenseRef-proprietary",
        properties={"sandbox:tree-sha256": tree_sha256(SKILLS)},
    )


def tools_components() -> list[dict]:
    return [
        component(
            kind="ours",
            name="sandbox-tools",
            version="",
            purl="pkg:generic/sandbox-tools",
            licence="LicenseRef-proprietary",
            properties={"sandbox:tree-sha256": tree_sha256(TOOLS)},
        ),
        component(
            kind="adapted",
            name="sandbox-tools-office",
            version="",
            purl="pkg:generic/sandbox-tools-office",
            licence="Apache-2.0",
            properties={
                "sandbox:adapted-from": "anthropics/skills@1780c5e5a552fd4d1c9d6a7b0cab26b0c2bef064",
                "sandbox:tree-sha256": tree_sha256(OFFICE),
            },
        ),
    ]


# ---------------------------------------------------------------------------


def component(*, kind: str, name: str, version: str, purl: str, licence: str, properties: dict[str, str]) -> dict:
    entry: dict = {
        "type": "application" if kind in {"binary", "ours", "adapted"} else ("data" if kind == "skills" else "library"),
        "bom-ref": purl,
        "name": name,
        "version": version,
        "purl": purl,
        "licenses": [{"expression": licence}],
        "properties": [{"name": "sandbox:kind", "value": kind}]
        + [{"name": key, "value": value} for key, value in sorted(properties.items()) if value],
    }
    if not version:
        del entry["version"]
    return entry


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").strip().split("\n")[0] or None)
    parser.add_argument("--sbom", required=True, type=Path)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--source-date-epoch", required=True, type=int)
    args = parser.parse_args(argv)

    components = (
        debian_components()
        + python_components()
        + npm_components()
        + [ffmpeg_component(), skills_component()]
        + tools_components()
    )
    components.sort(key=lambda c: c["bom-ref"])
    refs = [c["bom-ref"] for c in components]
    if len(refs) != len(set(refs)):
        duplicates = sorted({r for r in refs if refs.count(r) > 1})
        print(f"duplicate components: {duplicates}", file=sys.stderr)
        return 1
    timestamp = datetime.fromtimestamp(args.source_date_epoch, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    serial = uuid.uuid5(uuid.NAMESPACE_URL, "sandbox-image:" + hashlib.sha256(json.dumps(components, sort_keys=True).encode()).hexdigest())
    sbom = {
        "bomFormat": "CycloneDX",
        "specVersion": "1.6",
        "serialNumber": f"urn:uuid:{serial}",
        "version": 1,
        "metadata": {
            "timestamp": timestamp,
            "component": {"type": "container", "bom-ref": "sandbox-image", "name": "sandbox-image"},
            "tools": {"components": [{"type": "application", "name": "sandbox_tools.sbom"}]},
        },
        "components": components,
    }
    args.sbom.write_text(json.dumps(sbom, indent=1, sort_keys=True) + "\n", encoding="utf-8")

    kinds: dict[str, int] = {}
    for c in components:
        kind = next(p["value"] for p in c["properties"] if p["name"] == "sandbox:kind")
        kinds[kind] = kinds.get(kind, 0) + 1
    manifest = {
        "schema": 1,
        "sbomSha256": sha256_file(args.sbom),
        "components": dict(sorted(kinds.items())),
        "skillsTreeSha256": tree_sha256(SKILLS),
        "toolsTreeSha256": tree_sha256(TOOLS),
        "officeTreeSha256": tree_sha256(OFFICE),
        "python": sys.version.split()[0],
        "ffmpeg": next(c for c in components if c["name"] == "ffmpeg").get("version", ""),
        "paths": {
            "workspace": "/workspace",
            "skills": str(SKILLS),
            "bundles": "/opt/sandbox/bundles",
            "tools": "/opt/sandbox/bin",
        },
    }
    args.manifest.write_text(json.dumps(manifest, indent=1, sort_keys=True) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
