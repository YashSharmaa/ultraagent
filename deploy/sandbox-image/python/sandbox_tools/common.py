"""What every tool shares: the closed list of outcomes and one JSON result.

A tool's result is for the model, so it may name the person's own files. The
outcome code and the exit status are for anything that counts results, so they
come only from this list (the telemetry contract's closed-list rule).
"""

from __future__ import annotations

import json
import sys
from typing import NoReturn

OUTCOMES = {
    "ok": 0,  # done, and nothing to report
    "errors_found": 0,  # done, and the result lists what is wrong in the file
    "unsupported": 3,  # a format, function or feature this machine cannot handle
    "too_large": 4,  # over a size, page, duration or pixel bound
    "unreadable": 5,  # the input is damaged, locked or not what its name says
    "refused": 6,  # the input asks for something unsafe, such as active content
    "failed": 1,  # anything else; the detail says what
    "timeout": 124,  # ran out of its own time limit
}


def finish(outcome: str, **fields: object) -> NoReturn:
    """Print the result as one JSON object and exit with the outcome's status."""
    if outcome not in OUTCOMES:
        raise ValueError(f"unknown outcome {outcome!r}")
    print(json.dumps({"outcome": outcome, **fields}, ensure_ascii=False, default=str))
    sys.exit(OUTCOMES[outcome])
