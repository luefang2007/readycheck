"""Serve ReadyCheck locally with correct MIME types (Windows can map .js to text/plain).

Two local endpoints, both on 127.0.0.1 only:
  POST /extract  raw file bytes (header X-Filename) -> {"text", "pages"}: PDF (PyMuPDF), Word, PowerPoint, text
  POST /kb       {"id", "markdown"} -> writes kb/<id>.md, the knowledge-base copy of a finished check
"""
import functools
import html
import http.server
import io
import json
import re
import sys
import zipfile
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parent.parent
KB = ROOT / "kb"
MAX_BYTES = 40 * 1024 * 1024


def _xml_text(xml, para_tag, text_tag):
    """Text runs from Office XML, one line per paragraph."""
    out = []
    for para in re.findall(rf"<{para_tag}[ >].*?</{para_tag}>", xml, flags=re.S):
        runs = re.findall(rf"<{text_tag}(?: [^>]*)?>(.*?)</{text_tag}>", para, flags=re.S)
        line = html.unescape("".join(runs)).strip()
        if line:
            out.append(line)
    return out


def extract(name, data):
    ext = Path(name).suffix.lower()
    if ext in (".txt", ".md", ".markdown", ".csv"):
        return data.decode("utf-8", errors="replace"), None
    if ext == ".pdf":
        import pymupdf  # PyMuPDF; pip install pymupdf

        with pymupdf.open(stream=data, filetype="pdf") as doc:
            return "\n\n".join(page.get_text() for page in doc), doc.page_count
    if ext == ".docx":
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            return "\n".join(_xml_text(z.read("word/document.xml").decode("utf-8"), "w:p", "w:t")), None
    if ext == ".pptx":
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            slides = sorted(
                (n for n in z.namelist() if re.fullmatch(r"ppt/slides/slide\d+\.xml", n)),
                key=lambda n: int(re.search(r"(\d+)", n.rsplit("/", 1)[1]).group(1)),
            )
            parts = [f"## Slide {i}\n" + "\n".join(_xml_text(z.read(n).decode("utf-8"), "a:p", "a:t")) for i, n in enumerate(slides, 1)]
            return "\n\n".join(parts), len(slides)
    raise ValueError(f"cannot read {ext or 'this'} files: use PDF, Word (.docx), PowerPoint (.pptx), text or Markdown")
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8770


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".json": "application/json",
        ".css": "text/css",
        ".svg": "image/svg+xml",
        ".md": "text/plain; charset=utf-8",
    }

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _json(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > MAX_BYTES:
            return self._json(413, {"error": "file is empty or larger than 40 MB"})
        data = self.rfile.read(n)
        path = self.path.split("?", 1)[0]
        try:
            if path.endswith("/extract"):
                name = unquote(self.headers.get("X-Filename") or "notes.txt")
                text, pages = extract(name, data)
                text = text.replace("\xa0", " ")  # PDFs often extract spaces as no-break spaces
                text = re.sub(r"[ \t]+\n", "\n", text)
                text = re.sub(r"\n{3,}", "\n\n", text).strip()
                return self._json(200, {"text": text, "pages": pages, "chars": len(text)})
            if path.endswith("/kb"):
                req = json.loads(data.decode("utf-8"))
                entry_id = re.sub(r"[^0-9A-Za-z_-]", "", str(req.get("id", "")))[:40]
                if not entry_id or not isinstance(req.get("markdown"), str):
                    return self._json(400, {"error": "need id and markdown"})
                KB.mkdir(exist_ok=True)
                (KB / f"{entry_id}.md").write_text(req["markdown"], encoding="utf-8")
                return self._json(201, {"file": f"kb/{entry_id}.md"})
        except Exception as e:  # report the reason to the page; the server keeps running
            return self._json(422, {"error": str(e)})
        return self._json(404, {"error": "unknown endpoint"})


if __name__ == "__main__":
    handler = functools.partial(Handler, directory=str(ROOT))
    with http.server.ThreadingHTTPServer(("127.0.0.1", PORT), handler) as httpd:
        print(f"ReadyCheck on http://localhost:{PORT}", flush=True)
        httpd.serve_forever()
