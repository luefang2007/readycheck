"""Build the ReadyCheck pitch deck: numbers.json -> data.js -> ReadyCheck_deck.pdf.

Steps:
  1. run numbers.py (exact numbers -> numbers.json)
  2. write data.js for deck.html: the numbers, which screenshots exist in deck/img/,
     the demo bank's stats (demo/bank.json), the second-model audit's counts (demo/audit.json),
     the demo video's length, the result of tools/verify_sprt.py and line counts of the code in the repo
  3. print deck.html to ReadyCheck_deck.pdf with headless Edge, then check the page count
     and that the page script ran without errors

Usage:
    python deck/build.py                 build the PDF
    python deck/build.py --png DIR       also render every page to DIR/page-N.png for review
"""
import os
import sys

# numbers.py lives next to this file and shares its name with a standard-library module:
# keep this folder off the import path.
_here = os.path.dirname(os.path.abspath(__file__))
sys.path[:] = [p for p in sys.path if os.path.abspath(p or os.curdir) != _here]

import argparse  # noqa: E402
import json  # noqa: E402
import re  # noqa: E402
import shutil  # noqa: E402
import struct  # noqa: E402
import subprocess  # noqa: E402
import time  # noqa: E402
from pathlib import Path  # noqa: E402

HERE = Path(_here)
ROOT = HERE.parent
EDGE = Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
PDF = HERE / "ReadyCheck_deck.pdf"
MAX_PAGES = 8

CODE_EXT = {".html", ".js", ".css", ".py"}
CODE_FILES = {"prompts.json"}
SKIP_DIRS = {".git", ".claude", "out", "deck", "__pycache__", "node_modules", ".venv", "venv"}


def png_size(path):
    with open(path, "rb") as fh:
        head = fh.read(24)
    if head[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    return list(struct.unpack(">II", head[16:24]))


def screenshots():
    out = {}
    for name in ("quiz", "report"):
        p = HERE / "img" / f"{name}.png"
        if p.exists() and p.stat().st_size > 0:
            out[name] = {"src": f"img/{name}.png", "size": png_size(p)}
    return out


def bank():
    p = ROOT / "demo" / "bank.json"
    if not p.exists():
        return None
    try:
        b = json.loads(p.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return None
    return {
        "stats": b.get("stats"),
        "model": b.get("model"),
        "notes": b.get("notes"),
        "seconds": b.get("seconds"),
        "generated": b.get("generated"),
        "review": b.get("review"),
        "topics": [{"title": t.get("title"), "questions": len(t.get("questions", []))} for t in b.get("topics", [])],
    }


def audit():
    """The second-model audit of the demo bank: tools/audit_bank.py writes demo/audit.json.

    Only the counts reach the deck, read fresh at every build, since the audit is rerun after fixes.
    """
    p = ROOT / "demo" / "audit.json"
    if not p.exists():
        return None
    try:
        a = json.loads(p.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return None
    c = a.get("counts") or {}
    need = ("written", "writer_self_check_rejected", "as_written_flagged", "flagged_and_changed_by_proofread",
            "current_questions", "current_flagged", "note_lines", "current_lines_cited")
    if not a.get("checker") or not all(k in c for k in need):
        return None
    # how many questions of the current bank cite at least one note line
    grid = (a.get("current") or {}).get("grid") or []
    tagged = sum(1 for q in grid if q.get("lines")) if grid else None
    return {"checker": a.get("checker"), "writer": a.get("writer"), "generated": a.get("generated"),
            "counts": c, "tagged": tagged}


def klass():
    """The simulated class (tools/sim_class.py writes demo/class.json): one row per note line, one mark per student."""
    p = ROOT / "demo" / "class.json"
    if not p.exists():
        return None
    try:
        c = json.loads(p.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return None
    need = ("students", "totals", "flagged", "check", "lines", "matrix")
    if not all(k in c for k in need):
        return None
    return {
        "students": c["students"], "totals": c["totals"], "flagged": c["flagged"], "check": c["check"],
        "lines": [{"id": r["id"], "text": r["text"], "asked": r["asked"], "wrong": r["wrong"]} for r in c["lines"]],
        "matrix": c["matrix"],
    }


def gitlog():
    """Commit times today, read from git log at build time (page 8)."""
    try:
        out = subprocess.run(["git", "-C", str(ROOT), "log", "--reverse", "--format=%ad", "--date=format:%H:%M"],
                             capture_output=True, text=True, check=True).stdout.split()
    except (OSError, subprocess.CalledProcessError):
        return None
    return {"first": out[0], "last": out[-1], "count": len(out)} if out else None


def video():
    p = ROOT / "video" / "ReadyCheck_demo.mp4"
    if not p.exists():
        return None
    out = {"path": p.relative_to(ROOT).as_posix(), "seconds": None}
    ffprobe = shutil.which("ffprobe")
    if ffprobe:
        try:
            r = subprocess.run([ffprobe, "-v", "error", "-show_entries", "format=duration",
                                "-of", "default=nw=1:nk=1", str(p)], capture_output=True, text=True, timeout=30)
            out["seconds"] = round(float(r.stdout.strip()), 1)
        except (ValueError, subprocess.SubprocessError, OSError):
            pass
    return out


def verify():
    """Run the repo's independent check; the deck only claims it if it passes."""
    script = ROOT / "tools" / "verify_sprt.py"
    if not script.exists():
        return None
    try:
        r = subprocess.run([sys.executable, str(script)], capture_output=True, text=True, timeout=600, cwd=ROOT)
    except (subprocess.SubprocessError, OSError):
        return {"ok": False}
    m = re.search(r"\(([\d,]+) per m", r.stdout)
    return {"ok": r.returncode == 0 and "ALL CLAIMS VERIFIED" in r.stdout,
            "trials": int(m.group(1).replace(",", "")) if m else None,
            "script": script.relative_to(ROOT).as_posix()}


def repo_lines():
    files = []
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS and not d.startswith("."))
        for fn in sorted(filenames):
            p = Path(dirpath) / fn
            rel = p.relative_to(ROOT).as_posix()
            if p.suffix.lower() not in CODE_EXT and rel not in CODE_FILES:
                continue
            try:
                text = p.read_text(encoding="utf-8")
            except (UnicodeDecodeError, OSError):
                continue
            n = sum(1 for line in text.splitlines() if line.strip())
            files.append({"path": rel, "lines": n})
    return {"files": files, "lines": sum(f["lines"] for f in files)}


def write_data():
    subprocess.run([sys.executable, str(HERE / "numbers.py")], check=True, stdout=subprocess.DEVNULL)
    numbers = json.loads((HERE / "numbers.json").read_text(encoding="utf-8"))
    prompts = ROOT / "prompts.json"
    model = None
    if prompts.exists():
        try:
            model = json.loads(prompts.read_text(encoding="utf-8")).get("model")
        except json.JSONDecodeError:
            pass
    build = {
        "built": time.strftime("%Y-%m-%d %H:%M"),
        "model": model,
        "images": screenshots(),
        "bank": bank(),
        "audit": audit(),
        "klass": klass(),
        "git": gitlog(),
        "repo": repo_lines(),
        "video": video(),
        "verify": verify(),
    }
    (HERE / "data.js").write_text(
        "// Written by deck/build.py; do not edit.\n"
        f"window.N = {json.dumps(numbers)};\n"
        f"window.BUILD = {json.dumps(build, indent=1)};\n",
        encoding="utf-8",
    )
    return build


def print_pdf():
    if not EDGE.exists():
        sys.exit(f"Edge not found at {EDGE}")
    # The profile sits next to the output: on this machine the app redirects AppData.
    profile = HERE / ".edge-profile"
    tmp = HERE / "ReadyCheck_deck.tmp.pdf"
    if tmp.exists():
        tmp.unlink()
    cmd = [
        str(EDGE), "--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
        "--disable-extensions", "--no-pdf-header-footer", "--print-to-pdf-no-header",
        f"--user-data-dir={profile}", f"--print-to-pdf={tmp}", "--virtual-time-budget=8000",
        (HERE / "deck.html").as_uri(),
    ]
    subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=180)
    # Headless Edge can hand the job to a background process and return early: wait for the file.
    t0, last = time.time(), -1
    while True:
        if tmp.exists():
            size = tmp.stat().st_size
            if size > 0 and size == last:
                break
            last = size
        if time.time() - t0 > 90:
            sys.exit("Edge did not write the PDF")
        time.sleep(0.5)
    os.replace(tmp, PDF)
    shutil.rmtree(profile, ignore_errors=True)


def check_pdf(png_dir=None, scale=1.0):
    try:
        import pymupdf as fitz
    except ImportError:
        try:
            import fitz
        except ImportError:
            print("PyMuPDF not installed: page count and page images skipped")
            return
    doc = fitz.open(PDF)
    pages = doc.page_count
    text = "".join(page.get_text() for page in doc)
    if "DECK ERROR" in text:
        i = text.index("DECK ERROR")
        sys.exit("page script failed: " + text[i:i + 300])
    size = doc[0].rect
    print(f"{PDF.name}: {pages} pages, {size.width:.0f} x {size.height:.0f} pt")
    if pages > MAX_PAGES:
        sys.exit(f"too many pages: {pages} > {MAX_PAGES}")
    if png_dir:
        out = Path(png_dir)
        out.mkdir(parents=True, exist_ok=True)
        zoom = 1280 / size.width * scale
        for i, page in enumerate(doc, start=1):
            page.get_pixmap(matrix=fitz.Matrix(zoom, zoom)).save(out / f"page-{i}.png")
        print(f"page images in {out}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--png", help="also render each page to this folder")
    ap.add_argument("--scale", type=float, default=1.0, help="page image scale (1 = 1280 px wide)")
    a = ap.parse_args()
    build = write_data()
    v = build["verify"] or {}
    ac = (build["audit"] or {}).get("counts")
    audit_txt = (f"{ac['as_written_flagged']}/{ac['written']} flagged as written, "
                 f"{ac['current_questions'] - len(ac['current_flagged'])}/{ac['current_questions']} pass now"
                 if ac else "not yet")
    print(f"screenshots: {', '.join(build['images']) or 'none yet'} · "
          f"bank: {'yes' if build['bank'] else 'not yet'} · audit: {audit_txt} · "
          f"class: {'lines ' + str(build['klass']['flagged']) + ' named' if build['klass'] else 'not yet'} · "
          f"repo: {len(build['repo']['files'])} files, {build['repo']['lines']} lines · "
          f"video: {(build['video'] or {}).get('seconds')} s · "
          f"verify_sprt: {'ALL CLAIMS VERIFIED' if v.get('ok') else 'not verified'}")
    print_pdf()
    check_pdf(a.png, a.scale)


if __name__ == "__main__":
    main()
