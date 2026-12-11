"""Record ReadyCheck's demo video and the two deck screenshots, with no hands.

The script serves the app, drives headless Edge (or Chrome) over the Chrome DevTools
Protocol, clicks through the instant demo while it captures frames, and assembles an
H.264 MP4 with ffmpeg. The instant demo needs no AI model: it uses demo/bank.json.

    python tools/record_demo.py            # video and screenshots
    python tools/record_demo.py --video    # video only
    python tools/record_demo.py --shots    # screenshots only

Writes
    video/ReadyCheck_demo.mp4   60 s or less, 1920x1080, 30 fps, no audio
    deck/img/quiz.png           a topic in progress: evidence chart and feedback panel
    deck/img/report.png         the readiness report

Needs Python 3.10+, websocket-client, Edge or Chrome, and ffmpeg (on PATH, or set FFMPEG).
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

import websocket  # pip install websocket-client

ROOT = Path(__file__).resolve().parent.parent
VIDEO_DIR = ROOT / "video"
VIDEO = VIDEO_DIR / "ReadyCheck_demo.mp4"
SHOTS = ROOT / "deck" / "img"
APP_PORT = 8771
REPO_URL = "github.com/luefang2007/readycheck"
MAX_SECONDS = 60.0

# Video: a 1280x720 page rendered at 1.5x, so the MP4 is a sharp 1920x1080.
VIDEO_VIEW = (1280, 720, 1.5)
# Screenshots: a 1280x800 page rendered at 2x (2560x1600 PNG) so text stays crisp in the PDF.
SHOT_VIEW = (1280, 800, 2)

NAVY = "#14213d"


# ---------------------------------------------------------------- tools on this machine


def find_ffmpeg() -> str:
    env = os.environ.get("FFMPEG")
    if env and Path(env).exists():
        return env
    on_path = shutil.which("ffmpeg")
    if on_path:
        return on_path
    local = os.environ.get("LOCALAPPDATA")
    if local:  # winget installs ffmpeg without putting it on PATH for already-open shells
        hits = sorted(Path(local, "Microsoft", "WinGet", "Packages").glob("*FFmpeg*/*/bin/ffmpeg.exe"))
        if hits:
            return str(hits[-1])
    sys.exit("ffmpeg not found: put it on PATH or set FFMPEG to its full path.")


def find_browser() -> str:
    cands = [os.environ.get("BROWSER_EXE")]
    for base in (os.environ.get("PROGRAMFILES(X86)"), os.environ.get("PROGRAMFILES"), os.environ.get("LOCALAPPDATA")):
        if base:
            cands += [
                str(Path(base, "Microsoft", "Edge", "Application", "msedge.exe")),
                str(Path(base, "Google", "Chrome", "Application", "chrome.exe")),
            ]
    cands += [shutil.which(n) for n in ("msedge", "microsoft-edge", "google-chrome", "chromium", "chrome")]
    for c in cands:
        if c and Path(c).exists():
            return c
    sys.exit("No Edge or Chrome found: set BROWSER_EXE to the browser's full path.")


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def http_ok(url: str, timeout: float = 1.0) -> bool:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            return r.status == 200
    except OSError:
        return False


def wait_until(check, timeout: float, what: str, step: float = 0.1):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        v = check()
        if v:
            return v
        time.sleep(step)
    raise TimeoutError(f"timed out waiting for {what}")


# ---------------------------------------------------------------- the app server and the browser


def start_server(port: int):
    """Serve the app with tools/serve.py unless something already answers on the port."""
    url = f"http://127.0.0.1:{port}/index.html"
    if http_ok(url):
        return None
    proc = subprocess.Popen(
        [sys.executable, str(ROOT / "tools" / "serve.py"), str(port)],
        cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    wait_until(lambda: http_ok(url), 10, f"the app server on port {port}")
    return proc


class Browser:
    def __init__(self):
        self.port = free_port()
        self.profile = tempfile.mkdtemp(prefix="readycheck-cdp-")
        args = [
            find_browser(), "--headless=new", f"--remote-debugging-port={self.port}",
            "--remote-allow-origins=*", f"--user-data-dir={self.profile}", "--window-size=1280,720",
            "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--hide-scrollbars",
            "--mute-audio", "--disable-sync",
            # Software rendering: on Windows, headless screenshots take ~90 ms instead of ~800 ms.
            "--disable-gpu", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
            "--disable-background-timer-throttling",
            "--disable-features=Translate,msEdgeSidebarV2,CalculateNativeWinOcclusion", "about:blank",
        ]
        self.proc = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        base = f"http://127.0.0.1:{self.port}"
        wait_until(lambda: http_ok(f"{base}/json/version"), 20, "the browser's DevTools endpoint")

        def page_target():
            with urllib.request.urlopen(f"{base}/json/list", timeout=2) as r:
                return next((t for t in json.load(r) if t.get("type") == "page"), None)

        target = wait_until(page_target, 10, "a browser tab")
        self.cdp = CDP(target["webSocketDebuggerUrl"])

    def close(self):
        try:
            self.cdp.call("Browser.close")
        except Exception:
            pass
        try:
            self.proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.proc.kill()
        shutil.rmtree(self.profile, ignore_errors=True)


class CDP:
    """A minimal synchronous Chrome DevTools Protocol client: one command at a time."""

    def __init__(self, ws_url: str):
        self.ws = websocket.create_connection(ws_url, timeout=60, suppress_origin=True)
        self.next_id = 0

    def call(self, method: str, **params):
        self.next_id += 1
        mid = self.next_id
        self.ws.send(json.dumps({"id": mid, "method": method, "params": params}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == mid:
                if "error" in msg:
                    raise RuntimeError(f"{method}: {msg['error']}")
                return msg.get("result", {})

    def js(self, expr: str):
        r = self.call("Runtime.evaluate", expression=expr, awaitPromise=True, returnByValue=True)
        if "exceptionDetails" in r:
            d = r["exceptionDetails"]
            raise RuntimeError(f"page JS failed: {d.get('exception', {}).get('description') or d.get('text')}\n{expr[:300]}")
        return r["result"].get("value")

    def view(self, width: int, height: int, scale: float):
        self.call("Emulation.setDeviceMetricsOverride", width=width, height=height, deviceScaleFactor=scale, mobile=False)

    def goto(self, url: str):
        self.call("Page.navigate", url=url)
        time.sleep(0.2)
        wait_until(lambda: self.js("document.readyState") == "complete", 15, f"{url} to load")

    def png(self, fast: bool = False) -> bytes:
        return base64.b64decode(self.call("Page.captureScreenshot", format="png", optimizeForSpeed=fast)["data"])

    def seed_random(self, seed: int):
        """Replace Math.random in every new document with a seeded generator, so runs repeat exactly."""
        self.call("Page.enable")
        self.call(
            "Page.addScriptToEvaluateOnNewDocument",
            source=f"""(() => {{ let a = {seed} >>> 0; Math.random = () => {{
              a = (a + 0x6d2b79f5) | 0; let x = a; x = Math.imul(x ^ (x >>> 15), x | 1);
              x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; }}; }})();""",
        )


# ---------------------------------------------------------------- page helpers (run inside the page)

HELPERS = r"""
(() => {
  if (window.__rc) return;
  const rc = (window.__rc = {});
  // Question text -> text of the correct option, from the same bank the instant demo uses.
  rc.load = async () => {
    const bank = await (await fetch('demo/bank.json', { cache: 'no-store' })).json();
    rc.answers = {};
    for (const t of bank.topics) for (const q of t.questions) rc.answers[q.question] = q.options[q.answer];
    return Object.keys(rc.answers).length;
  };
  const optText = (b) => b.querySelector('span:last-child').textContent;
  // The option button to click: the correct one, or the first wrong one.
  rc.target = (right) => {
    const q = document.querySelector('.qtext');
    if (!q) return null;
    const correct = rc.answers[q.textContent];
    if (correct === undefined) throw new Error('question not in the bank: ' + q.textContent);
    const btns = [...document.querySelectorAll('button.opt')];
    const b = right ? btns.find((x) => optText(x) === correct) : btns.find((x) => optText(x) !== correct);
    if (!b) throw new Error('no matching option');
    return b;
  };
  rc.answer = (right) => (rc.target(right).click(), true);

  // Caption bar: fixed at the bottom of the frame.
  rc.caption = (text) => {
    let el = document.getElementById('rc-caption');
    if (!el) {
      el = document.createElement('div');
      el.id = 'rc-caption';
      el.style.cssText = `position:fixed;left:0;right:0;bottom:0;z-index:2147483000;background:%(navy)s;color:#fff;
        font:600 20px/28px "Segoe UI",Inter,system-ui,sans-serif;letter-spacing:.005em;padding:14px 32px;
        text-align:center`;
      // Content running under the bar fades into the page instead of being cut mid-line.
      el.innerHTML = '<div style="position:absolute;left:0;right:0;top:-24px;height:24px;pointer-events:none;' +
        'background:linear-gradient(to bottom, rgba(247,243,234,0), rgba(247,243,234,.92) 70%, #f7f3ea)"></div><span></span>';
      document.body.appendChild(el);
    }
    el.style.display = text ? 'block' : 'none';
    el.querySelector('span').textContent = text || '';
    document.body.style.paddingBottom = text ? '72px' : '';
    return el.getBoundingClientRect().height;
  };

  // A pointer, moved frame by frame from Python, and a ring that marks each click.
  rc.pos = [1010, 610];
  rc.cursorAt = (x, y) => {
    let c = document.getElementById('rc-cursor');
    if (!c) {
      c = document.createElement('div');
      c.id = 'rc-cursor';
      c.innerHTML = '<svg width="26" height="30" viewBox="0 0 26 30"><path d="M3 2 L3 24 L9 18.5 L13 28 L17 26.2 L13 17 L21 17 Z" fill="#14213d" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>';
      c.style.cssText = 'position:fixed;left:-3px;top:-2px;z-index:2147483001;pointer-events:none';
      document.body.appendChild(c);
    }
    rc.pos = [x, y];
    c.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    return true;
  };
  rc.cursorPos = () => rc.pos;
  rc.hideCursor = () => { document.getElementById('rc-cursor')?.remove(); return true; };
  // Where the pointer should land on an element: near the left of wide buttons, the middle of small ones.
  rc.pointFor = (el, fx = 0.22) => {
    const r = el.getBoundingClientRect();
    return [r.left + Math.min(r.width * fx, 150), r.top + r.height * 0.55];
  };
  rc.ripple = (x, y, t) => {
    let el = document.getElementById('rc-ripple');
    if (t >= 1) { el?.remove(); return true; }
    if (!el) {
      el = document.createElement('div');
      el.id = 'rc-ripple';
      el.style.cssText = 'position:fixed;z-index:2147483000;pointer-events:none;border-radius:50%;border:3px solid #3f72b8';
      document.body.appendChild(el);
    }
    const r = 7 + 26 * Math.sqrt(t);
    Object.assign(el.style, { left: `${x - r}px`, top: `${y - r}px`, width: `${2 * r}px`, height: `${2 * r}px`, opacity: String(0.85 * (1 - t)) });
    return true;
  };

  // Where to scroll so `sel` sits just under the sticky header, unless that pushes `keep` under the caption bar.
  rc.scrollTargetFor = (sel, keep) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const head = document.querySelector('header.top');
    const top = (head ? head.getBoundingClientRect().bottom : 0) + 14;
    let y = scrollY + el.getBoundingClientRect().top - top;
    const k = keep && document.querySelector(keep);
    if (k) {
      const cap = document.getElementById('rc-caption');
      const limit = innerHeight - (cap && cap.style.display !== 'none' ? cap.offsetHeight : 0) - 14;
      y = Math.max(y, scrollY + k.getBoundingClientRect().bottom - limit);
    }
    const max = document.documentElement.scrollHeight - innerHeight;
    return Math.max(0, Math.min(y, max));
  };
  rc.maxScroll = () => Math.max(0, document.documentElement.scrollHeight - innerHeight);
  // Push scroll position y down until no heading line is cut in half by the sticky header.
  rc.cleanScroll = (y, sels = ['.qmeta', '.evidence .ev-kicker', '.notesmap h2', '.notesmap h3']) => {
    const head = document.querySelector('header.top');
    const hb = head ? head.getBoundingClientRect().bottom : 0;
    let best = y;
    for (let pass = 0; pass < 3; pass++) {
      for (const sel of sels) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        const top = r.top + scrollY, bottom = r.bottom + scrollY;
        if (top - best < hb && bottom - best > hb) best = bottom - hb + 6;
      }
    }
    return Math.min(best, rc.maxScroll());
  };

  // End card: the whole frame, navy.
  rc.endCard = (title, tagline, url) => {
    rc.caption('');
    rc.hideCursor();
    const el = document.createElement('div');
    el.id = 'rc-end';
    el.style.cssText = `position:fixed;inset:0;z-index:2147483002;background:%(navy)s;color:#fff;display:grid;place-content:center;
      justify-items:center;text-align:center;gap:6px;font-family:"Segoe UI",Inter,system-ui,sans-serif`;
    el.innerHTML = `
      <div style="display:flex;align-items:center;gap:18px">
        <span style="width:64px;height:64px;border-radius:16px;background:#3f72b8;display:grid;place-items:center;font-size:36px;font-weight:700">✓</span>
        <span style="font:700 68px/1 'Iowan Old Style','Palatino Linotype',Georgia,serif;letter-spacing:-.01em">${title}</span>
      </div>
      <div style="font-size:30px;color:#bcd2ee;margin-top:18px">${tagline}</div>
      <div style="font-size:24px;margin-top:30px;padding:10px 22px;border:1px solid rgba(255,255,255,.28);border-radius:999px">${url}</div>`;
    document.body.appendChild(el);
    return true;
  };

  // Fallback for the proof scene when proof.html is not ready: the two numbers on paper.
  rc.statCard = (a, aText, b, bText) => {
    rc.hideCursor();
    const el = document.createElement('div');
    el.id = 'rc-stat';
    el.style.cssText = `position:fixed;inset:0;z-index:2147482990;background:#f7f3ea;color:%(navy)s;display:grid;
      grid-template-columns:1fr 1fr;gap:40px;align-content:center;padding:0 120px 60px;font-family:"Segoe UI",Inter,system-ui,sans-serif`;
    const box = (n, t, c) => `<div style="background:#fffdf8;border:1px solid #e4ddcf;border-radius:18px;padding:34px 36px">
      <div style="font:700 88px/1 'Iowan Old Style','Palatino Linotype',Georgia,serif;color:${c}">${n}</div>
      <div style="font-size:24px;margin-top:14px">${t}</div></div>`;
    el.innerHTML = box(a, aText, '#c4583a') + box(b, bText, '#1d3f7a');
    document.body.appendChild(el);
    return true;
  };

  // How far the page must scroll so `sel` ends above the caption bar (0 if it already does).
  rc.overflow = (sel, margin = 16) => {
    const el = document.querySelector(sel);
    if (!el) return 0;
    const cap = document.getElementById('rc-caption');
    const limit = innerHeight - (cap && cap.style.display !== 'none' ? cap.offsetHeight : 0) - margin;
    return Math.max(0, Math.ceil(el.getBoundingClientRect().bottom - limit));
  };
})();
true
""".replace("%(navy)s", NAVY)


class Page:
    """The app in one browser tab, with helpers for clicking and answering."""

    def __init__(self, cdp: CDP, base: str):
        self.cdp, self.base = cdp, base

    def open(self, path: str = ""):
        self.cdp.goto(self.base + path)
        self.cdp.js(HELPERS)

    def js(self, expr: str):
        return self.cdp.js(expr)

    def wait(self, cond: str, timeout: float = 10, what: str | None = None):
        return wait_until(lambda: self.js(f"!!({cond})"), timeout, what or cond)

    def boot(self):
        """Open the home page and wait for the local-model check, so the header pill is settled."""
        self.open("")
        self.js("window.__rc.load()")
        self.wait("document.querySelector('#engine.ok, #engine.off')", 8, "the engine check")
        self.wait("document.getElementById('sample')", 5)

    def click(self, sel: str):
        self.js(f"document.querySelector({json.dumps(sel)}).click(), true")

    def answer(self, right: bool):
        self.js(f"window.__rc.answer({'true' if right else 'false'})")

    def scroll_to(self, y: float):
        self.js(f"window.scrollTo(0, {y:.1f}), true")

    def scroll_y(self) -> float:
        return self.js("window.scrollY")


# ---------------------------------------------------------------- frame capture


class Recorder:
    """Collects frames, each with how long it stays on screen in the video.

    Video time is set by these durations, not by the wall clock, so the result is exact however
    slow a capture is. Everything that moves (pointer, scrolling) is stepped frame by frame from
    Python; the app itself has no CSS animation. Actions taken without a capture are off camera.
    """

    def __init__(self, cdp: CDP, outdir: Path):
        self.cdp, self.outdir = cdp, outdir
        self.frames: list[tuple[Path, float]] = []
        self.marks: list[tuple[float, str]] = []

    @property
    def seconds(self) -> float:
        return sum(d for _, d in self.frames)

    def mark(self, label: str):
        self.marks.append((self.seconds, label))

    def shot(self, duration: float):
        path = self.outdir / f"f{len(self.frames):05d}.png"
        path.write_bytes(self.cdp.png(fast=True))
        self.frames.append((path, duration))

    def still(self, seconds: float):
        """One capture shown for `seconds` (for frames where nothing moves)."""
        self.shot(seconds)

    def write_sequence(self, seq: Path, fps: int) -> int:
        """Lay the frames out as a constant-rate image sequence (hard links, so no copying).

        Each frame is repeated for its duration; rounding the running total keeps the length exact.
        """
        seq.mkdir(parents=True, exist_ok=True)
        t, n = 0.0, 0
        for f, d in self.frames:
            t += d
            while n < round(t * fps):
                dst = seq / f"{n:05d}.png"
                try:
                    os.link(f, dst)
                except OSError:
                    shutil.copyfile(f, dst)
                n += 1
        return n

    def suspicious(self) -> list[int]:
        """Indexes of frames that are one flat colour (a blank page). Needs Pillow; skipped without it."""
        try:
            from PIL import Image, ImageStat
        except ImportError:
            return []
        flat = []
        for i, (f, _) in enumerate(self.frames):
            with Image.open(f) as im:
                if ImageStat.Stat(im.convert("L").resize((96, 54))).stddev[0] < 3:
                    flat.append(i)
        return flat


# ---------------------------------------------------------------- what the student answers

# Per topic: the answers given in order; the last one repeats until the topic has a verdict.
PLAN = [
    [True, True, False, True],  # 1 Supply and demand: one early miss, still Ready (12 questions)
    [False],  # 2 Elasticity: two misses in a row -> Review
    [True],  # 3 Surplus and taxes: straight to Ready (8)
    [True, True, True, True, False, True],  # 4 Externalities: a late miss, still Ready (12)
]


def planned(topic: int, k: int) -> bool:
    seq = PLAN[topic]
    return seq[k] if k < len(seq) else seq[-1]


def has_verdict(p: Page) -> bool:
    return p.js("!!document.querySelector('.verdict-banner')")


def finish_topic(p: Page, topic: int, start: int = 0, cap: int = 25):
    """Answer the rest of a topic off camera, then move on (to the next topic or the report)."""
    for k in range(start, cap):
        p.answer(planned(topic, k))
        if has_verdict(p):
            break
        p.click("#next")
    else:
        raise RuntimeError(f"topic {topic + 1} reached no verdict")
    p.click("#next")


# ---------------------------------------------------------------- camera moves

MOTION_FPS = 30
ease_out = lambda t: 1 - (1 - t) ** 3
ease_in_out = lambda t: 4 * t**3 if t < 0.5 else 1 - (-2 * t + 2) ** 3 / 2


class Director:
    """Turns page actions into frames: stills for pauses, 30 fps steps for pointer and scroll motion."""

    def __init__(self, page: Page, rec: Recorder):
        self.p, self.rec = page, rec

    def hold(self, seconds: float):
        if seconds > 0.001:
            self.rec.still(seconds)

    def motion(self, seconds: float, step):
        n = max(1, round(seconds * MOTION_FPS))
        for i in range(1, n + 1):
            step(i / n)
            self.rec.shot(1 / MOTION_FPS)
        return n / MOTION_FPS

    def glide(self, el_expr: str, seconds: float = 0.3, fx: float = 0.22):
        x1, y1 = self.p.js(f"window.__rc.pointFor({el_expr}, {fx})")
        x0, y0 = self.p.js("window.__rc.cursorPos()")

        def step(t):
            e = ease_out(t)
            self.p.js(f"window.__rc.cursorAt({x0 + (x1 - x0) * e:.1f}, {y0 + (y1 - y0) * e:.1f})")

        return self.motion(seconds, step)

    def click(self, el_expr: str, then=None, ring: float = 0.3):
        """Click where the pointer is, run `then` (e.g. wait for the next screen), and draw the click ring."""
        x, y = self.p.js("window.__rc.cursorPos()")
        self.p.js(f"({el_expr}).click(), true")
        if then:
            then()
        spent = self.motion(ring, lambda t: self.p.js(f"window.__rc.ripple({x:.1f}, {y:.1f}, {t:.3f})"))
        self.p.js("window.__rc.ripple(0, 0, 1)")
        return spent

    def scroll_to(self, y: float, seconds: float):
        y0 = self.p.scroll_y()
        if abs(y - y0) < 1:
            return 0.0
        return self.motion(seconds, lambda t: self.p.scroll_to(y0 + (y - y0) * ease_in_out(t)))

    def reveal(self, seconds: float = 0.45):
        """After an answer, scroll so the verdict (or the feedback) clears the caption bar,
        and a little further if that would leave a heading cut in half under the sticky header."""
        sel = ".verdict-banner" if has_verdict(self.p) else ".feedback"
        over = self.p.js(f"window.__rc.overflow('{sel}')")
        if over <= 0:
            return 0.0
        y = self.p.js(f"window.__rc.cleanScroll({self.p.scroll_y() + over})")
        return self.scroll_to(y, seconds)

    def answer(self, right: bool, q_hold: float, fb_hold: float, glide: float = 0.3):
        target = f"window.__rc.target({'true' if right else 'false'})"
        self.hold(q_hold)
        self.glide(target, glide)
        spent = self.click(target)
        spent += self.reveal()
        self.hold(fb_hold - spent)

    def next(self):
        self.p.js("document.getElementById('next').click(), window.scrollTo(0, 0), true")


# ---------------------------------------------------------------- the video

PROOF_CAPTION = "A 5-question quiz says “ready” to a 60% student 34% of the time. ReadyCheck: under 5%."

# Topic 1 pacing (seconds): question on screen, pointer glide, feedback on screen.
# The first three are slow enough to read; the rest speed up while the evidence climbs.
T1_PACE = [(1.2, 0.35, 1.3), (0.9, 0.3, 1.15), (0.9, 0.3, 2.8)]  # the third is the miss: hold on its note line
T1_FAST = (0.3, 0.25, 0.75)


def proof_works(p: Page) -> bool:
    """Open proof.html if it exists and wait for its numbers and first chart; False if it does not render."""
    if not (ROOT / "proof.html").exists():
        return False
    try:
        p.open("proof.html")
        p.wait(
            "document.querySelector('#chart-ready svg') && [...document.querySelectorAll('[data-v]')]"
            ".every((e) => e.textContent.trim() && !e.textContent.includes('…'))",
            10, "proof.html to render",
        )
        time.sleep(0.4)  # let charts settle at their final width
        return True
    except (TimeoutError, RuntimeError) as e:
        print(f"  proof.html skipped: {e}")
        return False


CLASS_CAPTION = "For instructors: the same notes, marked by a simulated class"


def class_works(p: Page) -> bool:
    """Open class.html if it exists and wait for its 27 rows; False if it does not render."""
    if not (ROOT / "class.html").exists():
        return False
    try:
        p.open("class.html")
        p.wait("document.querySelectorAll('.crow').length >= 27 && !document.getElementById('c-lede').textContent.includes('Loading')",
               10, "class.html to render")
        time.sleep(0.3)
        return True
    except (TimeoutError, RuntimeError) as e:
        print(f"  class.html skipped: {e}")
        return False


SAMPLE_PDF = "demo/ECON101_notes_weeks4-7.pdf"
# Hand the PDF to the page's file input, as a drop would.
UPLOAD_JS = (
    "(async () => { const b = await (await fetch(" + json.dumps(SAMPLE_PDF) + ")).blob();"
    " const dt = new DataTransfer();"
    " dt.items.add(new File([b], " + json.dumps(SAMPLE_PDF.split("/")[-1]) + ", { type: 'application/pdf' }));"
    " const inp = document.getElementById('file'); inp.files = dt.files;"
    " inp.dispatchEvent(new Event('change', { bubbles: true })); })(), true"
)


def record_video(p: Page, rec: Recorder):
    d = Director(p, rec)
    p.boot()
    p.js("window.__rc.caption('Upload your slides or notes'), window.__rc.cursorAt(1010, 610)")

    # 1. Upload your notes (~5 s): drop the sample notes as a PDF; tools/serve.py reads it on the laptop.
    rec.mark("Upload your notes")
    d.hold(0.9)
    d.glide("document.getElementById('drop')", 0.45, fx=0.5)
    p.js(f"document.getElementById('drop').classList.add('over'), true")
    d.hold(0.35)
    t0 = time.monotonic()
    p.js(UPLOAD_JS)
    p.wait("document.getElementById('notes').value.length > 200 && /^Read /.test(document.querySelector('.upload .small')?.textContent || '')",
           10, "the PDF upload")
    spent = time.monotonic() - t0
    d.hold(max(0.6, 2.75 - min(spent, 1.0)))
    d.glide("document.getElementById('demo')", 0.4, fx=0.5)

    # 2. Every answer moves the evidence (~22 s)
    def to_quiz():
        p.wait("document.querySelector('.qtext')", what="the instant demo")
        p.js("window.__rc.caption('Every answer moves the evidence')")

    rec.mark("Every answer moves the evidence")
    spent = d.click("document.getElementById('demo')", then=to_quiz)
    for k in range(25):
        q_hold, glide, fb_hold = T1_PACE[k] if k < len(T1_PACE) else T1_FAST
        if k == 0:
            q_hold -= spent
        d.answer(planned(0, k), q_hold, fb_hold, glide)
        if has_verdict(p):
            break
        d.next()
    rec.mark("Ready verdict")
    d.hold(2.0)

    # 3. Two misses -> Review (~7 s)
    d.next()
    p.js("window.__rc.caption('Two misses → Review')")
    rec.mark("Two misses -> Review")
    d.answer(planned(1, 0), 1.0, 1.4, 0.35)
    if has_verdict(p):
        raise RuntimeError("topic 2 ended after one answer")
    d.next()
    d.answer(planned(1, 1), 0.8, 0.5, 0.3)
    if not has_verdict(p):
        raise RuntimeError("topic 2 did not reach a verdict after two misses")
    rec.mark("Review verdict")
    d.hold(2.3)

    # 4. Your readiness report (~10 s): topics 3 and 4 are answered off camera.
    p.click("#next")
    finish_topic(p, 2)
    finish_topic(p, 3)
    p.wait("[...document.querySelectorAll('h1')].some((h) => h.textContent.includes('readiness report'))", what="the report")
    p.js("window.scrollTo(0, 0), window.__rc.hideCursor(), window.__rc.caption('Your readiness report')")
    rec.mark("Your readiness report")
    d.hold(1.6)
    # Stop where the first two topic cards show their "Re-read these lines" lists.
    over = p.js("Math.max(window.__rc.overflow('.tcard:nth-child(1) .reread', 14),"
                " window.__rc.overflow('.tcard:nth-child(2) .reread', 14))")
    spent = d.scroll_to(min(over, p.js("window.__rc.maxScroll()")), 1.4) if over > 0 else 0.0
    d.hold(3.0 - spent)
    # End the report on the notes map: every note line, darkest where an answer was missed.
    y = p.js("window.__rc.scrollTargetFor('.notesmap', null)")
    if y is None:
        y = p.js("window.__rc.maxScroll()")
    d.scroll_to(y, 2.6)
    d.hold(2.4)

    # 4b. For instructors (~3 s): the same notes, marked by a simulated class; navy rows are the lines to teach again.
    if class_works(p):
        p.js(f"window.__rc.hideCursor(), window.__rc.caption({json.dumps(CLASS_CAPTION)})")
        rec.mark("For instructors")
        d.hold(0.9)
        y = p.js("window.__rc.scrollTargetFor('.crow.flag', null)")
        spent = d.scroll_to(max(0, (y or 0) - 160), 0.8)
        d.hold(2.0 - spent)

    # 5. Why trust it (~8 s)
    rec.mark("Why trust it")
    if proof_works(p):
        p.js(f"window.__rc.caption({json.dumps(PROOF_CAPTION)})")
        d.hold(2.6)
        y = p.js("window.__rc.scrollTargetFor('#f-ready', '#chart-ready')")
        if y is None:
            y = p.js("window.__rc.scrollTargetFor('#chart-ready', '#chart-ready')") or 0
        spent = d.scroll_to(y, 1.0)
        d.hold(5.0 - spent)
    else:
        p.js(
            "window.__rc.statCard('34%', 'A 5-question quiz (pass 4/5) says “ready” to a student who knows 60%.',"
            " 'under 5%', 'ReadyCheck says “Ready” to the same student.'),"
            f" window.__rc.caption({json.dumps(PROOF_CAPTION)})"
        )
        d.hold(8.0)

    # 6. End card (~3 s)
    rec.mark("End card")
    p.js(f"window.__rc.endCard('ReadyCheck', 'Know when you’re ready', {json.dumps(REPO_URL)})")
    d.hold(3.0)


def encode(rec: Recorder, ffmpeg: str, out: Path, workdir: Path, fps: int = 30):
    n = rec.write_sequence(workdir / "seq", fps)
    out.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-framerate", str(fps), "-i", str(workdir / "seq" / "%05d.png"),
        "-vf", "format=yuv420p,fade=t=in:st=0:d=0.3",
        "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-profile:v", "high", "-r", str(fps),
        "-movflags", "+faststart", "-an", str(out),
    ]
    subprocess.run(cmd, check=True)
    return n


def probe_seconds(ffmpeg: str, video: Path) -> float:
    """Duration from ffprobe next to ffmpeg, or from ffmpeg's own banner if ffprobe is missing."""
    ffprobe = Path(ffmpeg).with_name("ffprobe.exe" if ffmpeg.lower().endswith(".exe") else "ffprobe")
    if ffprobe.exists():
        r = subprocess.run([str(ffprobe), "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(video)],
                           capture_output=True, text=True, check=True)
        return float(r.stdout.strip())
    r = subprocess.run([ffmpeg, "-i", str(video)], capture_output=True, text=True)
    h, m, s = r.stderr.split("Duration: ")[1].split(",")[0].split(":")
    return int(h) * 3600 + int(m) * 60 + float(s)


def extract_checks(ffmpeg: str, video: Path, rec: Recorder, outdir: Path):
    """One frame from the middle of each scene, plus a few in-between, for a visual check."""
    outdir.mkdir(parents=True, exist_ok=True)
    ends = [t for t, _ in rec.marks[1:]] + [rec.seconds]
    times = []
    for (t, label), end in zip(rec.marks, ends):
        times.append(((t + end) / 2, label))
    at = dict((label, t) for t, label in rec.marks)
    times += [
        (at["Every answer moves the evidence"] + 0.4, "first question"),
        (at["Every answer moves the evidence"] + 4.0, "topic 1 mid"),
        (at["Why trust it"] - 0.3, "report end"),
        (rec.seconds - 0.1, "last frame"),
    ]
    for t, label in times:
        name = f"t{t:05.1f}s_{''.join(c if c.isalnum() else '_' for c in label)}.png"
        subprocess.run([ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-ss", f"{t:.2f}", "-i", str(video),
                        "-frames:v", "1", str(outdir / name)], check=True)
    print(f"  check frames in {outdir}")


# ---------------------------------------------------------------- the deck screenshots


def take_screenshots(p: Page, cdp: CDP):
    SHOTS.mkdir(parents=True, exist_ok=True)
    cdp.view(*SHOT_VIEW)
    p.boot()
    p.click("#demo")
    p.wait("document.querySelector('.qtext')", what="the instant demo")
    # quiz.png: topic 1 right after its miss (answer 3), with the note line under the explanation.
    for k in range(3):
        if k:
            p.click("#next")
        p.answer(planned(0, k))
    # The deck shows the top of this shot: lift the quiz to just under the header so the note line fits.
    p.scroll_to(p.js("(() => { const h = document.querySelector('header.top'), q = document.querySelector('.quiz');"
                     " return h && q ? Math.max(0, Math.round(q.getBoundingClientRect().top + scrollY - h.offsetHeight - 8)) : 0; })()"))
    time.sleep(0.2)
    (SHOTS / "quiz.png").write_bytes(cdp.png())
    print(f"  wrote {SHOTS / 'quiz.png'}")
    # report.png: the same student to the end, then the top of the report.
    p.scroll_to(0)
    p.click("#next")
    finish_topic(p, 0, start=3)
    for topic in (1, 2, 3):
        finish_topic(p, topic)
    p.wait("[...document.querySelectorAll('h1')].some((h) => h.textContent.includes('readiness report'))", what="the report")
    p.scroll_to(0)
    # The notes map (every line of the notes, darkest where an answer was missed) just under the sticky header;
    # without one, the summary row.
    p.scroll_to(p.js("(() => { const h = document.querySelector('header.top'),"
                     " s = document.querySelector('.notesmap') || document.querySelector('.summary');"
                     " return h && s ? Math.max(0, Math.min(Math.round(s.getBoundingClientRect().top + scrollY - h.offsetHeight - 4),"
                     " document.documentElement.scrollHeight - innerHeight)) : 0; })()"))
    time.sleep(0.2)
    (SHOTS / "report.png").write_bytes(cdp.png())
    print(f"  wrote {SHOTS / 'report.png'}")


# ---------------------------------------------------------------- main


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--video", action="store_true", help="record the video only")
    ap.add_argument("--shots", action="store_true", help="take the deck screenshots only")
    ap.add_argument("--port", type=int, default=APP_PORT, help=f"port for the app server (default {APP_PORT})")
    ap.add_argument("--seed", type=int, default=11, help="seed for the demo's question and option order")
    ap.add_argument("--check", type=Path, help="also save a few frames of the finished video to this folder")
    ap.add_argument("--keep-frames", action="store_true", help="keep the captured frames")
    args = ap.parse_args()
    do_video = args.video or not args.shots
    do_shots = args.shots or not args.video
    ffmpeg = find_ffmpeg() if do_video else None

    server = start_server(args.port)
    browser = Browser()
    frames = Path(tempfile.mkdtemp(prefix="readycheck-frames-"))
    try:
        cdp = browser.cdp
        cdp.seed_random(args.seed)
        page = Page(cdp, f"http://localhost:{args.port}/")
        if do_video:
            print("Recording the demo…")
            cdp.view(*VIDEO_VIEW)
            rec = Recorder(cdp, frames)
            t0 = time.monotonic()
            record_video(page, rec)
            print(f"  {len(rec.frames)} frames, {rec.seconds:.1f} s of video, captured in {time.monotonic() - t0:.0f} s")
            for t, label in rec.marks:
                print(f"    {t:5.1f} s  {label}")
            if rec.seconds > MAX_SECONDS:
                raise SystemExit(f"The video would run {rec.seconds:.1f} s, over the {MAX_SECONDS:.0f} s limit.")
            blank = rec.suspicious()
            if blank:
                print(f"  WARNING: {len(blank)} frames look blank (first: #{blank[0]}); rerun with --keep-frames to inspect")
            n = encode(rec, ffmpeg, VIDEO, frames)
            secs = probe_seconds(ffmpeg, VIDEO)
            print(f"  wrote {VIDEO} ({n} frames at 30 fps, {secs:.2f} s, {VIDEO.stat().st_size / 1e6:.1f} MB)")
            if args.check:
                extract_checks(ffmpeg, VIDEO, rec, args.check)
        if do_shots:
            print("Taking the deck screenshots…")
            take_screenshots(page, cdp)
    finally:
        browser.close()
        if server:
            server.terminate()
        if args.keep_frames:
            print(f"  frames kept in {frames}")
        else:
            shutil.rmtree(frames, ignore_errors=True)


if __name__ == "__main__":
    main()
