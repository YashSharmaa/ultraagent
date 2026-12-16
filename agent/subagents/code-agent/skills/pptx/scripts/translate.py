"""Translates a deck and keeps its layout: the Word skill's translate script, which reads a .pptx
the same way (decision MOF10). See its help for the two steps.

    python ~/.agents/skills/pptx/scripts/translate.py extract /workspace/in/deck.pptx --out /workspace/segments.json
    python ~/.agents/skills/pptx/scripts/translate.py apply /workspace/in/deck.pptx /workspace/translated.json \
        /workspace/out/deck-fr.pptx
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "docx" / "scripts"))

from translate import main  # noqa: E402  (the Word skill's script, by path)

if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
