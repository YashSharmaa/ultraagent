"""Recalculate a workbook's formulas and store their values: `python recalc.py output.xlsx [timeout_seconds]`.

Ours (decision HX52), in place of Anthropic's recalc.py, which drove LibreOffice
(MPL, waiting on counsel). It runs sandbox-recalc (IronCalc), which prints the
same JSON shape: status, total_formulas, total_errors, error_summary and
locations_truncated, plus unsupported_functions and kept_external.
"""

import os
import sys

os.execv("/opt/sandbox/bin/sandbox-recalc", ["sandbox-recalc", *sys.argv[1:]])
