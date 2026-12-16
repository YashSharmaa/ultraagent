"""Cuts the subject out of a photo (decision HX54).

    sandbox-cutout <photo> <output.png> [--model fast|fine|finest] [--background transparent|white|#rrggbb] [--max-side 2048]

rembg with weights from the models bundle, mounted read-only at
/opt/sandbox/bundles/models, never in the image and never fetched (the machine
has no network). Without the bundle it says so and writes nothing.

- `fast` (the default): IS-Net, Apache-2.0. About 2 s and 1.3 GiB on 2 CPUs.
- `fine`: BiRefNet lite, MIT. Better at hair and fine edges, about 9 s, and
  about 7 GiB, since its input is fixed at 1,024 by 1,024 (measured under gVisor
  on the local runner). It refuses on a machine with less than 8 GiB.
- `finest`: BiRefNet, MIT. Slower again, and the same memory or more.

The photo is turned upright and its metadata dropped.
"""

from __future__ import annotations

import argparse
import os
from pathlib import Path

from .common import finish

MODELS = Path(os.environ.get("U2NET_HOME", "/opt/sandbox/bundles/models"))
SESSIONS = {"fast": "isnet-general-use", "fine": "birefnet-general-lite", "finest": "birefnet-general"}
NEEDS_GIB = {"fast": 2, "fine": 8, "finest": 8}


def machine_gib() -> float:
    """The machine's memory: what the runner says, else the cgroup's limit, else the kernel's total."""
    if os.environ.get("SANDBOX_MEMORY_MB", "").isdigit():
        return int(os.environ["SANDBOX_MEMORY_MB"]) / 1024
    try:
        limit = Path("/sys/fs/cgroup/memory.max").read_text().strip()
        if limit.isdigit():
            return int(limit) / 2**30
    except OSError:
        pass
    for line in Path("/proc/meminfo").read_text().splitlines():
        if line.startswith("MemTotal:"):
            return int(line.split()[1]) / 2**20
    return 0.0


def main() -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "").strip().split("\n")[0] or None)
    parser.add_argument("photo", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--model", choices=sorted(SESSIONS), default="fast")
    parser.add_argument("--background", default="transparent")
    parser.add_argument("--max-side", type=int, default=2048)
    args = parser.parse_args()
    session_name = SESSIONS[args.model]
    if not (MODELS / f"{session_name}.onnx").is_file():
        finish("unsupported", error=f"the models bundle is not on this machine ({session_name}.onnx under {MODELS}), so no cut-out can be made")
    if not args.photo.is_file():
        finish("unreadable", error=f"no such file: {args.photo}")
    have = machine_gib()
    if have and have < NEEDS_GIB[args.model]:
        finish("too_large", error=f"the {args.model} model needs about {NEEDS_GIB[args.model]} GiB and this machine has {have:.1f}; use --model fast")

    # rembg imports pymatting, whose numba functions compile eagerly: about 24 s
    # on a fresh machine under gVisor (measured, HX54). They serve only alpha
    # matting, which this never calls, so they load as plain Python.
    os.environ.setdefault("NUMBA_DISABLE_JIT", "1")

    import onnxruntime
    from PIL import Image, ImageColor, ImageOps
    from rembg import new_session, remove

    options = onnxruntime.SessionOptions()
    options.intra_op_num_threads = int(os.environ.get("SANDBOX_THREADS", "1"))
    options.inter_op_num_threads = 1
    # The arena keeps every peak allocation for the session's life; off, the
    # peak is the model's own working set.
    options.enable_cpu_mem_arena = False
    options.enable_mem_pattern = False
    session = new_session(session_name, providers=["CPUExecutionProvider"], sess_opts=options)
    with Image.open(args.photo) as source:
        photo = ImageOps.exif_transpose(source).convert("RGB")
    photo.thumbnail((args.max_side, args.max_side), Image.LANCZOS)
    cut = remove(photo, session=session)
    alpha = cut.getchannel("A")
    share = sum(alpha.histogram()[128:]) / (cut.width * cut.height)
    if args.background != "transparent":
        try:
            colour = ImageColor.getrgb(args.background)
        except ValueError:
            finish("refused", error=f"not a colour: {args.background}")
        backdrop = Image.new("RGB", cut.size, colour[:3])
        backdrop.paste(cut, mask=alpha)
        cut = backdrop
    args.output.parent.mkdir(parents=True, exist_ok=True)
    cut.save(args.output)
    finish("ok", output=str(args.output), model=session_name, pixels=[cut.width, cut.height], subject_share=round(share, 3))


if __name__ == "__main__":
    main()
