"""Proves the image works, inside the machine, as the runner runs it (decision HX50).

    sandbox-selfcheck

./build.sh check runs it with no network, a read-only root, no capabilities,
not as root, and a tmpfs at /workspace and /tmp; on the local runner that is
under gVisor. Each check does real work on made-up data and prints one line of
JSON at the end: `status` is `ok` only when no check failed. A check that needs
something outside the image (the models bundle) is `skipped` without it.
The check names are a closed list; their details never hold a person's data,
since there is none here.
"""

from __future__ import annotations

import json
import os
import platform
import re
import socket
import subprocess
import sys
import tempfile
import time
import traceback
import zipfile
from pathlib import Path

HERE = Path(__file__).parent
WORK = Path(tempfile.mkdtemp(prefix="selfcheck-", dir="/tmp"))
checks: list[dict] = []
versions: dict[str, str] = {}


def check(name: str):
    def wrap(function):
        started = time.monotonic()
        try:
            detail = function()
            outcome = "skipped" if isinstance(detail, str) and detail.startswith("skipped:") else "ok"
        except Exception as error:  # every failure is a finding, never a crash
            outcome, detail = "failed", f"{error.__class__.__name__}: {error}"[:600]
            traceback.print_exc(file=sys.stderr)
        checks.append({"name": name, "outcome": outcome, "ms": round((time.monotonic() - started) * 1000), **({"detail": str(detail)[:600]} if detail else {})})
        return function

    return wrap


def tool(name: str, *arguments: str, ok=(0,)) -> dict:
    result = subprocess.run([f"/opt/sandbox/bin/sandbox-{name}", *arguments], capture_output=True, text=True, timeout=600)
    lines = [line for line in result.stdout.splitlines() if line.startswith("{")]
    parsed = json.loads(lines[-1]) if lines else {}
    if result.returncode not in ok:
        raise RuntimeError(f"sandbox-{name} exited {result.returncode}: {parsed or result.stderr[-400:]}")
    return parsed


@check("identity")
def _identity():
    assert (os.getuid(), os.getgid()) == (1000, 1000), f"runs as {os.getuid()}:{os.getgid()}"
    assert os.environ.get("HOME") == "/home/sandbox"
    for writable in ("/workspace", "/tmp"):
        probe = Path(writable) / ".selfcheck"
        probe.write_text("x")
        probe.unlink()
    # The home folder is the runner's to make writable (a volume), so only the image's own trees are checked.
    for readonly in ("/opt/sandbox", "/home/sandbox/.agents/skills", "/usr"):
        try:
            (Path(readonly) / ".selfcheck").write_text("x")
        except OSError:
            continue
        raise AssertionError(f"{readonly} is writable")
    versions["kernel"] = platform.release()
    return f"kernel {platform.release()}"


@check("network")
def _network():
    try:
        socket.getaddrinfo("example.com", 443)
    except OSError:
        pass
    else:
        raise AssertionError("a name resolved")
    with socket.socket() as probe:
        probe.settimeout(3)
        try:
            probe.connect(("1.1.1.1", 443))
        except OSError:
            return "no route out"
    raise AssertionError("a connection went out")


@check("threads")
def _threads():
    from threadpoolctl import threadpool_info

    wanted = int(os.environ["SANDBOX_THREADS"])
    if os.environ.get("SANDBOX_CPUS"):
        import math

        expected = max(1, math.ceil(float(os.environ["SANDBOX_CPUS"])))
        assert wanted == expected, f"{wanted} threads where SANDBOX_CPUS asks for {expected}"
    for variable in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "POLARS_MAX_THREADS", "RAYON_NUM_THREADS"):
        assert os.environ.get(variable) == str(wanted), f"{variable} is {os.environ.get(variable)}"
    import numpy  # noqa: F401 (loads OpenBLAS)

    pools = {pool["internal_api"]: pool["num_threads"] for pool in threadpool_info()}
    assert all(count <= wanted for count in pools.values()), f"thread pools {pools} exceed {wanted}"
    return f"{wanted} threads; pools {pools}"


@check("imports")
def _imports():
    names = [
        "pandas", "numpy", "scipy", "duckdb", "polars", "pyarrow", "sklearn", "seaborn", "matplotlib", "openpyxl",
        "xlsxwriter", "ironcalc", "numbers_parser", "docx", "pptx", "markitdown", "mammoth", "weasyprint",
        "reportlab", "lxml", "pypdf", "pdfplumber", "pypdfium2", "PIL", "rembg", "onnxruntime", "pytesseract",
        "segno", "barcode", "zxingcpp",
    ]
    import importlib
    import importlib.metadata as metadata

    # As sandbox-cutout imports rembg: pymatting's numba functions as plain Python.
    os.environ["NUMBA_DISABLE_JIT"] = "1"
    started = time.monotonic()
    for name in names:
        importlib.import_module(name)
    elapsed = time.monotonic() - started
    del os.environ["NUMBA_DISABLE_JIT"]
    for dist in ("pandas", "numpy", "duckdb", "polars", "openpyxl", "ironcalc", "weasyprint", "pypdfium2", "pillow", "rembg", "onnxruntime"):
        versions[dist] = metadata.version(dist)
    versions["python"] = platform.python_version()
    return f"{len(names)} packages in {elapsed:.1f} s"


@check("data")
def _data():
    import duckdb
    import numpy
    import pandas
    import polars

    rows = 60_000
    rng = numpy.random.default_rng(7)
    frame = pandas.DataFrame({"month": rng.integers(1, 13, rows), "cents": rng.integers(-50_000, 500_000, rows)})
    expected = int(frame["cents"].sum())
    by_month = frame.groupby("month")["cents"].sum()
    duck = duckdb.sql("select month, sum(cents) as cents from frame group by month order by month").df()
    pl = polars.from_pandas(frame).group_by("month").agg(polars.col("cents").sum()).sort("month")
    assert int(by_month.sum()) == expected == int(duck["cents"].sum()) == int(pl["cents"].sum())
    assert list(by_month.values) == [int(v) for v in duck["cents"]] == pl["cents"].to_list()
    frame.to_csv(WORK / "big.csv", index=False)
    assert len(pandas.read_csv(WORK / "big.csv")) == rows
    return f"{rows} rows summed to the cent three ways"


@check("chart")
def _chart():
    import warnings

    import matplotlib.pyplot as plot

    figure, axis = plot.subplots(figsize=(6, 3))
    axis.bar(["Jan", "Feb", "Mar"], [3, 5, 2])
    axis.set_title("बिक्री (sales), விற்பனை")
    target = WORK / "chart.png"
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        figure.savefig(target, dpi=100)
    missing = [str(w.message) for w in caught if "missing from font" in str(w.message)]
    assert not missing, missing[:2]
    assert target.stat().st_size > 2_000
    return "a bar chart drawn, Hindi and Tamil labels in their own fonts"


@check("xlsx-recalc")
def _recalc():
    import openpyxl

    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = "Data Sheet"
    for row in range(1, 6):
        sheet.cell(row, 1, row * 10)
    sheet["B1"] = "=SUM(A1:A5)"
    sheet["B2"] = "=IF(B1>100,\"big\",\"small\")"
    sheet["B3"] = "=_xlfn.TEXTJOIN(\",\",TRUE,A1:A2)"
    sheet["B4"] = "=A1/0"
    summary = workbook.create_sheet("Summary")
    summary["A1"] = "='Data Sheet'!B1*2"
    path = WORK / "model.xlsx"
    workbook.save(path)
    result = tool("recalc", str(path), ok=(0,))
    assert result["outcome"] == "errors_found" and result["total_formulas"] == 5 and result["total_errors"] == 1, result
    values = openpyxl.load_workbook(path, data_only=True)
    assert values["Data Sheet"]["B1"].value == 150 and values["Data Sheet"]["B2"].value == "big"
    assert values["Data Sheet"]["B3"].value == "10,20" and values["Summary"]["A1"].value == 300
    assert openpyxl.load_workbook(path)["Data Sheet"]["B1"].value == "=SUM(A1:A5)", "a formula was lost"
    sheet["B4"] = "=FORECAST.ETS(1,A1:A5,A1:A5)"
    workbook.save(path)
    unsupported = tool("recalc", str(path), ok=(3,))
    assert "FORECAST.ETS" in unsupported["unsupported_functions"], unsupported
    return "values stored, formulas kept, an unknown function named"


@check("pdf")
def _pdf():
    import pdfplumber
    from pypdf import PdfReader
    from weasyprint import HTML

    html = "<h1>Statement</h1><p>Total due 1,250.00</p><p lang='hi'>कुल देय राशि</p>"
    first, second = WORK / "a.pdf", WORK / "b.pdf"
    HTML(string=html).write_pdf(first)
    HTML(string="<p>Page two</p>").write_pdf(second)
    merged = WORK / "merged.pdf"
    subprocess.run(["qpdf", "--empty", "--pages", str(first), str(second), "--", str(merged)], check=True)
    subprocess.run(["qpdf", "--check", str(merged)], check=True, capture_output=True)
    assert len(PdfReader(merged).pages) == 2
    with pdfplumber.open(merged) as document:
        assert "1,250.00" in document.pages[0].extract_text()
    rendered = tool("render", str(merged), "--out", str(WORK / "pages"))
    assert len(rendered["pictures"]) == 2 and not rendered["approximate"]
    return "made, merged, read back and drawn"


@check("docx")
def _docx():
    path = WORK / "note.docx"
    # Made the way the docx skill makes documents: with the docx npm package.
    script = (
        "const d=require('docx');const fs=require('fs');"
        "const cell=(t)=>new d.TableCell({width:{size:4680,type:d.WidthType.DXA},children:[new d.Paragraph(t)]});"
        "const doc=new d.Document({sections:[{children:["
        "new d.Paragraph({heading:d.HeadingLevel.HEADING_1,children:[new d.TextRun('Quarterly note')]}),"
        "new d.Paragraph('Revenue grew in every month.'),"
        "new d.Table({columnWidths:[4680,4680],rows:[new d.TableRow({children:[cell('Month'),cell('March')]})]})]}]});"
        f"d.Packer.toBuffer(doc).then(b=>{{fs.writeFileSync('{path}',b);console.log('ok')}});"
    )
    made = subprocess.run(["node", "-e", script], capture_output=True, text=True, timeout=120)
    assert made.returncode == 0 and path.exists(), made.stderr[-300:]
    rendered = tool("render", str(path), "--out", str(WORK / "doc"))
    assert rendered["approximate"] and rendered["pictures"]
    pdf = WORK / "note.pdf"
    assert tool("convert", str(path), str(pdf))["outcome"] == "ok"
    text = subprocess.run(["markitdown", str(path)], capture_output=True, text=True, check=True).stdout
    assert "Revenue grew" in text
    validate = subprocess.run([sys.executable, "/opt/sandbox/office/scripts/office/validate.py", str(path)], capture_output=True, text=True)
    assert validate.returncode == 0, validate.stdout[-300:] + validate.stderr[-300:]
    return "made, drawn, converted, read back and validated"


@check("docx-tracked")
def _tracked():
    path = WORK / "redline.docx"
    namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    body = (
        f'<w:document xmlns:w="{namespace}"><w:body>'
        '<w:p><w:r><w:t xml:space="preserve">Fee is </w:t></w:r>'
        '<w:del w:id="1" w:author="A" w:date="2026-11-10T00:00:00Z"><w:r><w:delText>100</w:delText></w:r></w:del>'
        '<w:ins w:id="2" w:author="A" w:date="2026-11-10T00:00:00Z"><w:r><w:t>120</w:t></w:r></w:ins>'
        '<w:r><w:t xml:space="preserve"> a month.</w:t></w:r></w:p></w:body></w:document>'
    )
    types = (
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
    )
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("[Content_Types].xml", types)
        archive.writestr("_rels/.rels", rels)
        archive.writestr("word/document.xml", body)
    clean = WORK / "clean.docx"
    result = subprocess.run([sys.executable, "/opt/sandbox/office/scripts/accept_changes.py", str(path), str(clean)], capture_output=True, text=True)
    assert result.returncode == 0, result.stderr[-400:]
    import docx

    text = docx.Document(clean).paragraphs[0].text
    assert text == "Fee is 120 a month.", text
    return "tracked changes accepted without LibreOffice"


@check("pptx")
def _pptx():
    from pptx import Presentation
    from pptx.util import Inches, Pt

    deck = Presentation()
    slide = deck.slides.add_slide(deck.slide_layouts[5])
    slide.shapes.title.text = "Plan"
    box = slide.shapes.add_textbox(Inches(1), Inches(2), Inches(2), Inches(0.5))
    box.text_frame.text = "A sentence far too long for the small box it was given on this slide, so it spills over."
    box.text_frame.paragraphs[0].runs[0].font.size = Pt(28)
    path = WORK / "deck.pptx"
    deck.save(path)
    rendered = tool("render", str(path), "--out", str(WORK / "slides"))
    assert rendered["pictures"] and any("past the bottom" in issue for issue in rendered.get("issues", [])), rendered
    thumbs = subprocess.run([sys.executable, "/opt/sandbox/office/scripts/thumbnail.py", str(path), str(WORK / "deck-thumbs")], capture_output=True, text=True)
    assert thumbs.returncode == 0 and (WORK / "deck-thumbs.jpg").exists(), thumbs.stderr[-300:]
    return "drawn, an overflowing box found, a thumbnail grid made"


@check("node")
def _node():
    script = (
        "const P=require('pptxgenjs');const d=require('docx');require('pdf-lib');"
        "const p=new P();p.addSlide().addText('Hello',{x:1,y:1,w:4,h:1});"
        f"p.writeFile({{fileName:'{WORK}/node.pptx'}}).then(()=>console.log('ok'));"
    )
    result = subprocess.run(["node", "-e", script], capture_output=True, text=True, timeout=120)
    assert result.returncode == 0 and "ok" in result.stdout, result.stderr[-300:]
    from pptx import Presentation

    assert len(Presentation(WORK / "node.pptx").slides) == 1
    versions["node"] = subprocess.run(["node", "--version"], capture_output=True, text=True).stdout.strip()
    return "pptxgenjs wrote a deck python-pptx opens"


# A made-up brand's twelve theme colours, the slots apply_theme.js fills (SBX2).
THEME_SLOTS = ("dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink")
THEME_COLOURS = ("1B2A3A", "FAF7F2", "2E4A62", "E9E2D6", "C8553D", "2A9D8F", "E9C46A", "264653", "F4A261", "8AB17D", "1D6FA3", "6D597A")


def _folder_entries(path: Path) -> int:
    with zipfile.ZipFile(path) as archive:
        return sum(1 for info in archive.infolist() if info.is_dir())


def _rezip(source: Path, target: Path, change: dict[str, tuple[str, str]]) -> None:
    with zipfile.ZipFile(source) as before, zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as after:
        for info in before.infolist():
            data = before.read(info.filename)
            if info.filename in change:
                old, new = change[info.filename]
                text = data.decode("utf-8")
                assert old in text, f"{info.filename} has no {old!r} to seed"
                data = text.replace(old, new, 1).encode("utf-8")
            after.writestr(info, data)


@check("pptx-theme")
def _pptx_theme():
    deck, themed = WORK / "brand.pptx", WORK / "brand-themed.pptx"
    theme = {"name": "Selfcheck & Co", "colors": dict(zip(THEME_SLOTS, THEME_COLOURS))}
    (WORK / "theme.json").write_text(json.dumps(theme))
    # A structured deck, as the pptx skill builds one: scheme colours, a two-series dashed line chart.
    script = (
        "const P=require('pptxgenjs');const p=new P();p.layout='LAYOUT_16x9';"
        "p.theme={headFontFace:'Arial',bodyFontFace:'Arial'};const C=p.SchemeColor;"
        "const s=p.addSlide();s.background={color:C.background1};"
        "s.addText('Quarter in review',{x:0.5,y:0.4,w:9,h:0.8,fontSize:36,bold:true,color:C.text1,isTextBox:true});"
        "s.addChart(p.charts.LINE,[{name:'North',labels:['Q1','Q2','Q3'],values:[3,5,8]},"
        "{name:'South',labels:['Q1','Q2','Q3'],values:[2,4,6]}],{x:0.5,y:1.4,w:9,h:3.8,lineDash:'dash',chartColors:['C8553D','2A9D8F']});"
        f"p.writeFile({{fileName:'{deck}'}}).then(()=>console.log('ok'));"
    )
    made = subprocess.run(["node", "-e", script], capture_output=True, text=True, timeout=120)
    assert made.returncode == 0 and deck.exists(), made.stderr[-300:]
    folders_before = _folder_entries(deck)
    applied = subprocess.run(
        ["node", "/opt/sandbox/office/scripts/apply_theme.js", str(deck), str(WORK / "theme.json"), str(themed)],
        capture_output=True, text=True, timeout=120,
    )
    assert applied.returncode == 0, applied.stderr[-300:]
    with zipfile.ZipFile(themed) as archive:
        xml = archive.read("ppt/theme/theme1.xml").decode("utf-8")
    found = {slot: re.search(rf'<a:{slot}><a:srgbClr val="([0-9A-F]{{6}})"/></a:{slot}>', xml) for slot in THEME_SLOTS}
    written = [slot for slot, colour in zip(THEME_SLOTS, THEME_COLOURS) if found[slot] and found[slot].group(1) == colour]
    assert len(written) == 12, f"theme1.xml has {len(written)} of the 12 brand colours"
    assert 'name="Selfcheck &amp; Co"' in xml
    assert _folder_entries(themed) == 0, f"{_folder_entries(themed)} folder entries after apply_theme"
    validate = subprocess.run([sys.executable, "/opt/sandbox/office/scripts/office/validate.py", str(themed)], capture_output=True, text=True)
    assert validate.returncode == 0, validate.stdout[-400:] + validate.stderr[-300:]
    text = subprocess.run([sys.executable, "/opt/sandbox/office/scripts/slide_text.py", str(themed)], capture_output=True, text=True, check=True).stdout
    assert "Quarter in review" in text and "North" in text, text[-300:]
    # A dash that is not a dash style is refused, the deck left as it was.
    bad = subprocess.run(
        ["node", "-e", script.replace("lineDash:'dash'", "lineDash:'solid,dash'").replace(str(deck), str(WORK / "bad-dash.pptx"))],
        capture_output=True, text=True, timeout=120,
    )
    assert bad.returncode == 0, bad.stderr[-300:]
    refused = subprocess.run(
        ["node", "/opt/sandbox/office/scripts/apply_theme.js", str(WORK / "bad-dash.pptx"), str(WORK / "theme.json")],
        capture_output=True, text=True, timeout=120,
    )
    assert refused.returncode != 0 and "prstDash" in refused.stderr, refused.stderr[-300:]
    return f"12 of 12 brand colours in theme1.xml; folder entries {folders_before} to 0; a bad dash refused"


@check("office-validators")
def _office_validators():
    themed = WORK / "brand-themed.pptx"
    assert themed.exists(), "pptx-theme made no deck"
    with zipfile.ZipFile(themed) as archive:
        chart = next(name for name in archive.namelist() if re.fullmatch(r"ppt/charts/chart\d+\.xml", name))
    seeds = {
        "duplicate c:order": ('<c:order val="1"/>', '<c:order val="0"/>', "<c:order>"),
        "bad prstDash": ('<a:prstDash val="dash"/>', '<a:prstDash val="solid,dash"/>', "prstDash"),
    }
    caught = []
    for label, (old, new, named) in seeds.items():
        seeded = WORK / f"seeded-{label.split()[-1].replace(':', '-')}.pptx"
        _rezip(themed, seeded, {chart: (old, new)})
        result = subprocess.run([sys.executable, "/opt/sandbox/office/scripts/office/validate.py", str(seeded)], capture_output=True, text=True)
        assert result.returncode != 0 and named in result.stdout, f"{label}: exit {result.returncode}, {result.stdout[-300:]}"
        caught.append(label)
    # Every Office file the skills make leaves the machine with no ZIP folder entries.
    made = {}
    import docx as python_docx
    import openpyxl
    from pptx import Presentation

    python_docx.Document().save(WORK / "plain.docx")
    openpyxl.Workbook().save(WORK / "plain.xlsx")
    Presentation().save(WORK / "plain.pptx")
    for name in ("note.docx", "plain.docx", "plain.xlsx", "plain.pptx", "brand-themed.pptx"):
        path = WORK / name
        if name == "note.docx" and path.exists():
            stripped = subprocess.run(["zip", "-dq", str(path), "*/"], capture_output=True, text=True)
            assert stripped.returncode in (0, 12), stripped.stderr[-200:]
        if path.exists():
            made[name] = _folder_entries(path)
    assert made and not any(made.values()), f"folder entries: {made}"
    return f"rejected: {', '.join(caught)}; folder entries 0 in {len(made)} files"


@check("ocr")
def _ocr():
    from PIL import Image, ImageDraw, ImageFont

    picture = Image.new("RGB", (1400, 360), "white")
    draw = ImageDraw.Draw(picture)
    latin = ImageFont.truetype("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf", 56)
    draw.text((40, 40), "INVOICE 4821 TOTAL 1,250.00", fill="black", font=latin)
    devanagari = next(Path("/usr/share/fonts").rglob("NotoSansDevanagari-Regular.ttf"))
    draw.text((40, 200), "नमस्ते दुनिया", fill="black", font=ImageFont.truetype(str(devanagari), 64))
    path = WORK / "scan.png"
    picture.save(path)
    english = tool("ocr", str(path), "--lang", "eng")
    assert "4821" in english["pages"][0]["text"], english
    hindi = tool("ocr", str(path), "--lang", "hin", "--pdf", str(WORK / "scan.pdf"))
    assert "नमस्ते" in hindi["pages"][0]["text"], hindi
    from pypdf import PdfReader

    assert len(PdfReader(WORK / "scan.pdf").pages) == 1
    versions["tesseract"] = subprocess.run(["tesseract", "--version"], capture_output=True, text=True).stdout.split("\n")[0]
    return "English and Hindi read back, a searchable PDF made"


@check("ffmpeg")
def _ffmpeg():
    version = subprocess.run(["/opt/ffmpeg/bin/ffmpeg", "-hide_banner", "-version"], capture_output=True, text=True, check=True).stdout
    config = next(line for line in version.splitlines() if line.startswith("configuration:"))
    assert "--enable-gpl" not in config and "--enable-nonfree" not in config
    versions["ffmpeg"] = version.split()[2]
    sound = WORK / "talk.wav"
    # 70 s: speech-like tone with pauses at 20 s and 45 s.
    expression = "if(between(t,19.5,20.5)+between(t,44.5,45.5),0,0.4*sin(2*PI*220*t))"
    subprocess.run(
        ["/opt/ffmpeg/bin/ffmpeg", "-hide_banner", "-nostats", "-y", "-f", "lavfi", "-i", f"aevalsrc='{expression}':s=16000:d=70", str(sound)],
        check=True, capture_output=True,
    )
    pieces = tool("media", "chunk", str(sound), "--out", str(WORK / "pieces"), "--max-seconds", "30")
    manifest = json.loads(Path(pieces["manifest"]).read_text())
    starts = [piece["start"] for piece in manifest["pieces"]]
    assert len(starts) >= 3 and abs(starts[1] - 20) < 1 and all(p["endsAtPause"] for p in manifest["pieces"][:-1]), manifest
    video = WORK / "clip.mp4"
    subprocess.run(
        ["/opt/ffmpeg/bin/ffmpeg", "-hide_banner", "-nostats", "-y", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=25:duration=4",
         "-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-shortest", "-c:v", "libopenh264", "-c:a", "aac", str(video)],
        check=True, capture_output=True,
    )
    small = tool("media", "compress", str(video), str(WORK / "small.mp4"), "--target-mb", "0.3")
    assert any(s["codec"] == "h264" for s in small["streams"]), small
    cut = tool("media", "cut", str(video), str(WORK / "cut.mp4"), "--start", "1", "--end", "3", "--exact")
    assert 1.5 < cut["seconds"] < 2.5, cut
    return f"chunked at the pauses ({len(starts)} pieces), H.264 through OpenH264, cut exact"


@check("made-video")
def _made_video():
    # The filters made videos rest on, then a labelled GIF and a captioned slideshow (MMV1 to MMV3).
    filters = subprocess.run(["/opt/ffmpeg/bin/ffmpeg", "-hide_banner", "-filters"], capture_output=True, text=True, check=True).stdout
    for name in ("subtitles", "drawtext", "zoompan", "loudnorm", "afftdn", "palettegen", "paletteuse"):
        assert re.search(rf"\s{name}\s", filters), f"FFmpeg lacks the {name} filter"
    for index, source in enumerate(("testsrc2", "mandelbrot", "smptehdbars")):
        subprocess.run(["/opt/ffmpeg/bin/ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"{source}=size=640x480:rate=1",
                        "-frames:v", "1", str(WORK / f"photo{index}.png")], check=True, capture_output=True)
    photos = [str(WORK / f"photo{i}.png") for i in range(3)]
    gif = tool("media", "gif", *photos, str(WORK / "made.gif"))
    assert gif["frames"] >= 2 and gif["seconds"] <= 10 and gif["label"] == "Made with AI", gif
    (WORK / "words.srt").write_text("1\n00:00:00,200 --> 00:00:02,500\n{\\an8}Caption check\n", encoding="utf-8")
    show = tool("media", "slideshow", *photos, str(WORK / "show.mp4"), "--captions", str(WORK / "words.srt"), "--size", "720x1280", "--each", "1")
    assert show["width"] == 720 and show["height"] == 1280 and "h264" in show["streams"], show
    emoji = Path("/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf")
    assert emoji.exists(), "the colour emoji font is missing"
    return "subtitles and drawtext present; a labelled GIF and slideshow made; colour emoji font present"


@check("heic")
def _heic():
    from PIL import Image

    target = WORK / "photo.jpg"
    result = tool("convert", str(HERE / "fixtures/sample.heic"), str(target))
    with Image.open(target) as picture:
        assert picture.size == (1600, 1200), picture.size
        assert not picture.getexif(), "metadata survived"
    as_pdf = tool("convert", str(HERE / "fixtures/sample.heic"), str(WORK / "photo.pdf"))
    return f"a tiled HEIC decoded by {result['engine']} and made a PDF ({as_pdf['bytes']} bytes)"


@check("numbers")
def _numbers():
    import openpyxl
    from numbers_parser import Document

    document = Document()
    table = document.sheets[0].tables[0]
    table.write(0, 0, "Item")
    table.write(0, 1, "Amount")
    table.write(1, 0, "Rent")
    table.write(1, 1, 1500)
    path = WORK / "budget.numbers"
    document.save(path)
    out = WORK / "budget.xlsx"
    tool("convert", str(path), str(out))
    sheet = openpyxl.load_workbook(out).worksheets[0]
    assert sheet.cell(2, 1).value == "Rent" and sheet.cell(2, 2).value == 1500, [[c.value for c in r] for r in sheet.iter_rows(max_row=2)]
    return "a .numbers file read into .xlsx"


@check("epub")
def _epub():
    from pypdf import PdfReader

    path = WORK / "book.epub"
    with zipfile.ZipFile(path, "w") as book:
        book.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        book.writestr("META-INF/container.xml", '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        book.writestr("OEBPS/book.opf", '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest><item id="c1" href="one.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>')
        book.writestr("OEBPS/one.xhtml", '<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Chapter one</h1><p>It begins.</p></body></html>')
        book.writestr("OEBPS/two.xhtml", '<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Chapter two</h1><p>It ends.</p></body></html>')
    out = WORK / "book.pdf"
    tool("convert", str(path), str(out))
    assert len(PdfReader(out).pages) == 2
    return "two chapters in reading order"


@check("cutout")
def _cutout():
    from PIL import Image, ImageDraw

    if not Path("/opt/sandbox/bundles/models/isnet-general-use.onnx").is_file():
        return "skipped: the models bundle is not mounted"
    picture = Image.new("RGB", (800, 600), (180, 180, 180))
    ImageDraw.Draw(picture).ellipse((250, 150, 550, 450), fill=(200, 30, 30))
    path = WORK / "object.jpg"
    picture.save(path)
    result = tool("cutout", str(path), str(WORK / "object.png"))
    assert result["outcome"] == "ok" and 0.05 < result["subject_share"] < 0.9, result
    return f"cut out with {result['model']}: the subject is {result['subject_share']:.0%} of the picture"


@check("reaction-gif")
def _reaction_gif():
    # A reaction GIF made here, with no vendor (PXG1 to PXG3): asked past every limit and with its
    # label emptied, it still loops within 480 px, 3 s and 1 MB, and every frame reads "Made with AI".
    from PIL import Image, ImageOps, ImageSequence

    script = Path("/home/sandbox/.agents/skills/images/scripts/reaction_gif.py")
    spec = WORK / "reaction.json"
    spec.write_text(json.dumps({"words": "Congrats, you did it!", "emoji": "🎉", "mood": "party"}), encoding="utf-8")
    out = WORK / "reaction.gif"
    ran = subprocess.run(
        [sys.executable, str(script), "--spec", str(spec), "--out", str(out), "--width", "2000", "--seconds", "9", "--label", ""],
        capture_output=True, text=True, timeout=300,
    )
    made = json.loads([line for line in ran.stdout.splitlines() if line.startswith("{")][-1])
    assert ran.returncode == 0 and made["outcome"] == "ok", made
    assert out.stat().st_size <= 1024 * 1024, out.stat().st_size
    left, top, right, bottom = made["mark_box"]
    read = []
    with Image.open(out) as gif:
        assert gif.format == "GIF" and gif.width <= 480 and gif.n_frames >= 2, (gif.format, gif.size)
        assert gif.info.get("loop") == 0, "it does not loop forever"
        assert b"Made with AI" in gif.info.get("comment", b""), "no label in its comment"
        played = 0
        for index, frame in enumerate(ImageSequence.Iterator(gif)):
            played += frame.info.get("duration", 0)
            corner = ImageOps.invert(frame.convert("RGB").crop((left, top, right, bottom)).convert("L"))
            corner = corner.resize(((right - left) * 4, (bottom - top) * 4), Image.Resampling.LANCZOS)
            corner.save(WORK / f"mark-{index}.png")
            text = subprocess.run(["tesseract", str(WORK / f"mark-{index}.png"), "-", "--psm", "7"], capture_output=True, text=True).stdout
            read.append("Made with AI" in " ".join(text.split()))
        frames = gif.n_frames
    assert played <= 3000, f"{played} ms a loop"
    assert all(read), f"the mark is missing from frames {[i for i, ok in enumerate(read) if not ok]}"
    return f"{frames} frames, {played} ms, {out.stat().st_size} bytes, the mark read in every frame"


@check("skills")
def _skills():
    root = Path("/home/sandbox/.agents/skills")
    found = sorted(p.parent.name for p in root.glob("*/SKILL.md"))
    assert found, "no skills in the image"
    return f"{len(found)} skills: {', '.join(found)}"


def main() -> None:
    status = "failed" if any(c["outcome"] == "failed" for c in checks) else "ok"
    print(json.dumps({"status": status, "checks": checks, "versions": versions}, ensure_ascii=False))
    sys.exit(0 if status == "ok" else 1)


if __name__ == "__main__":
    main()
