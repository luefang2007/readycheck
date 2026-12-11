"""Give the demo video a spoken voice-over, fully offline.

Speech comes from Windows' built-in System.Speech (SAPI) voices, driven through
PowerShell. Each narration line is rendered at several speaking rates; SAPI's
edge silence is trimmed, and the slowest rate whose clip still ends inside its
scene window is kept. Clips are placed with adelay, mixed with amix
(normalize=0), loudness-normalised and muxed onto the untouched picture
(-c:v copy).

Input is always the silent master out/ReadyCheck_demo_silent.mp4, never the
published file, so re-running never stacks audio.

    python -I tools/voiceover.py
"""
from __future__ import annotations

import base64
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
def _ffbin() -> Path:
    """ffmpeg's folder: FFMPEG_BIN, else PATH, else a winget install (which skips PATH for open shells)."""
    if os.environ.get("FFMPEG_BIN"):
        return Path(os.environ["FFMPEG_BIN"])
    on_path = shutil.which("ffmpeg")
    if on_path:
        return Path(on_path).parent
    local = os.environ.get("LOCALAPPDATA")
    hits = sorted(Path(local, "Microsoft", "WinGet", "Packages").glob("*FFmpeg*/*/bin/ffmpeg.exe")) if local else []
    if hits:
        return hits[-1].parent
    sys.exit("ffmpeg not found: put it on PATH or set FFMPEG_BIN to its folder.")


FFBIN = _ffbin()
FFMPEG = str(next((FFBIN / n for n in ("ffmpeg.exe", "ffmpeg") if (FFBIN / n).exists()), FFBIN / "ffmpeg"))
FFPROBE = str(next((FFBIN / n for n in ("ffprobe.exe", "ffprobe") if (FFBIN / n).exists()), FFBIN / "ffprobe"))

SILENT = ROOT / "out" / "ReadyCheck_demo_silent.mp4"
FINAL = ROOT / "video" / "ReadyCheck_demo.mp4"
WORK = ROOT / "out" / "voiceover"
TMP = ROOT / "out" / "ReadyCheck_demo_voiced.tmp.mp4"

VOICE = "Microsoft Zira Desktop"
RATES = range(0, 7)  # SAPI rate, -10..10; 0 is the voice's natural pace
MAX_LEN = 60.0

# (start s, end s, narration): each clip must finish before `end`.
LINES = [
    (0.3, 4.3, "Upload slides or notes. A local model writes exam questions from them."),
    (4.7, 13.2, "Every answer moves the evidence. A miss counts three point four times a hit."),
    (13.7, 25.3, "Beside each question: every path the test can still take, "
                 "and the exact chance of each verdict."),
    (25.7, 27.6, "Eight right in a row: Ready."),
    (27.9, 32.2, "Two misses in a row: Review."),
    (34.8, 43.9, "The report: a verdict per topic, the lines of your notes to re-read in red, "
                 "all filed to your knowledge base."),
    (44.3, 47.0, "For instructors: the lines a class misses."),
    (47.3, 54.5, "A five-question quiz calls a sixty percent student ready "
                 "thirty-four percent of the time. ReadyCheck: under five."),
    (54.9, 57.7, "ReadyCheck. Know when you're ready."),
]

# Kokoro-82M (Apache-2.0), run on the laptop through kokoro-onnx. Model files go in out/kokoro/:
# kokoro-v1.0.int8.onnx and voices-v1.0.bin from github.com/thewh1teagle/kokoro-onnx releases.
# Without them the script falls back to the Windows voice below.
KOKORO_DIR = ROOT / "out" / "kokoro"
KOKORO_MODEL = KOKORO_DIR / "kokoro-v1.0.int8.onnx"
KOKORO_VOICES = KOKORO_DIR / "voices-v1.0.bin"
KOKORO_VOICE = "af_heart"
SPEEDS = (1.0, 1.05, 1.1, 1.15, 1.2, 1.25, 1.3)

PS_TTS = r"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$job = Get-Content -Raw -Encoding UTF8 -LiteralPath '__JOB__' | ConvertFrom-Json
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SelectVoice($job.voice)
foreach ($it in $job.items) {
    $s.Rate = [int]$it.rate
    $s.SetOutputToWaveFile([string]$it.path)
    $s.Speak([string]$it.text)
    $s.SetOutputToNull()
}
$s.Dispose()
"""

TRIM = ("silenceremove=start_periods=1:start_threshold=-50dB,areverse,"
        "silenceremove=start_periods=1:start_threshold=-50dB,areverse")


def spoken(text: str) -> str:
    """What the voice reads: the product name as two words, so it is said right."""
    return text.replace("ReadyCheck", "Ready Check")


def run(cmd: list[str]) -> str:
    return subprocess.run(cmd, check=True, capture_output=True, text=True).stdout


def duration(path: Path) -> float:
    return float(run([FFPROBE, "-v", "error", "-show_entries", "format=duration",
                      "-of", "csv=p=0", str(path)]).strip())


def streams(path: Path) -> list[str]:
    out = run([FFPROBE, "-v", "error", "-show_entries", "stream=codec_type",
               "-of", "csv=p=0", str(path)])
    return [s.strip() for s in out.split() if s.strip()]


def ensure_silent_master() -> None:
    if SILENT.exists():
        return
    if "audio" in streams(FINAL):
        sys.exit(f"{SILENT} is missing and {FINAL} already has audio; restore the silent cut first.")
    SILENT.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(FINAL, SILENT)


def synthesize() -> dict[tuple[int, int], Path]:
    """Render every line at every rate in one PowerShell call; return trimmed clips."""
    WORK.mkdir(parents=True, exist_ok=True)
    items, raw = [], {}
    for i, (_, _, text) in enumerate(LINES, 1):
        for rate in RATES:
            p = WORK / f"l{i}_r{rate}_raw.wav"
            raw[(i, rate)] = p
            items.append({"rate": rate, "path": str(p), "text": spoken(text)})
    job = WORK / "tts_job.json"
    job.write_text(json.dumps({"voice": VOICE, "items": items}), encoding="utf-8")
    script = PS_TTS.replace("__JOB__", str(job).replace("'", "''"))
    enc = base64.b64encode(script.encode("utf-16-le")).decode("ascii")
    subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", enc], check=True)
    clips = {}
    for key, p in raw.items():
        t = p.with_name(p.name.replace("_raw", ""))
        run([FFMPEG, "-y", "-v", "error", "-i", str(p), "-af", TRIM, "-ar", "48000", "-ac", "1", str(t)])
        clips[key] = t
    return clips


def fit(clips: dict[tuple[int, int], Path]) -> list[tuple[Path, float, int, float]]:
    chosen, overflow = [], []
    for i, (start, end, text) in enumerate(LINES, 1):
        pick = None
        for rate in RATES:
            d = duration(clips[(i, rate)])
            if start + d <= end:
                pick = (clips[(i, rate)], start, rate, d)
                break
        if pick is None:
            overflow.append(f"  line {i} ({start}-{end}s, {end - start:.2f}s window) is {d:.2f}s "
                            f"at rate {RATES[-1]}: {text}")
        else:
            chosen.append(pick)
            print(f"line {i}: rate {pick[2]:+d}, {pick[3]:.2f}s in a {end - start:.2f}s window "
                  f"({start:.1f}-{start + pick[3]:.2f}s)")
    if overflow:
        sys.exit("These lines do not fit even at the fastest rate; shorten them:\n" + "\n".join(overflow))
    return chosen


def mix(chosen: list[tuple[Path, float, int, float]]) -> None:
    vdur = duration(SILENT)
    cmd = [FFMPEG, "-y", "-v", "error", "-i", str(SILENT)]
    parts = []
    for k, (clip, start, _, _) in enumerate(chosen, 1):
        cmd += ["-i", str(clip)]
        parts.append(f"[{k}:a]aresample=48000,adelay={round(start * 1000)}:all=1[c{k}]")
    labels = "".join(f"[c{k}]" for k in range(1, len(chosen) + 1))
    parts.append(f"{labels}amix=inputs={len(chosen)}:duration=longest:normalize=0,"
                 f"loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,"
                 f"apad=whole_dur={vdur:.6f},atrim=end={vdur:.6f}[aout]")
    cmd += ["-filter_complex", ";".join(parts), "-map", "0:v:0", "-map", "[aout]",
            "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-ac", "2",
            "-movflags", "+faststart", str(TMP)]
    run(cmd)

    kinds = streams(TMP)
    dur = duration(TMP)
    if kinds.count("video") != 1 or kinds.count("audio") != 1 or len(kinds) != 2:
        sys.exit(f"unexpected streams in {TMP}: {kinds}")
    if dur > MAX_LEN:
        sys.exit(f"{TMP} is {dur:.2f}s, over {MAX_LEN}s")
    os.replace(TMP, FINAL)
    print(f"wrote {FINAL}: {dur:.3f}s, {FINAL.stat().st_size:,} bytes, streams {kinds}")


def check_levels() -> None:
    for t in (1.0, 6.0, 49.0):
        err = subprocess.run([FFMPEG, "-v", "info", "-ss", str(t), "-t", "1", "-i", str(FINAL),
                              "-vn", "-af", "volumedetect", "-f", "null", "-"],
                             capture_output=True, text=True).stderr
        mean = re.search(r"mean_volume: (-?[\d.]+) dB", err)
        peak = re.search(r"max_volume: (-?[\d.]+) dB", err)
        mean_v = float(mean.group(1)) if mean else float("-inf")
        print(f"snippet {t:.0f}-{t + 1:.0f}s: mean {mean_v} dB, max {peak.group(1) if peak else '?'} dB"
              f" -> {'ok' if mean_v > -50 else 'SILENT'}")


def fit_kokoro() -> list[tuple[Path, float, int, float]]:
    """Each line at the slowest speed that ends inside its window."""
    from kokoro_onnx import Kokoro
    import soundfile as sf

    WORK.mkdir(parents=True, exist_ok=True)
    tts = Kokoro(str(KOKORO_MODEL), str(KOKORO_VOICES))
    chosen = []
    for i, (start, end, text) in enumerate(LINES, 1):
        for sp in SPEEDS:
            raw = WORK / f"k{i}_{sp:.2f}_raw.wav"
            samples, rate = tts.create(spoken(text), voice=KOKORO_VOICE, speed=sp, lang="en-us")
            sf.write(str(raw), samples, rate)
            clip = raw.with_name(raw.name.replace("_raw", ""))
            run([FFMPEG, "-y", "-v", "error", "-i", str(raw), "-af", TRIM, "-ar", "48000", "-ac", "1", str(clip)])
            d = duration(clip)
            if start + d <= end:
                chosen.append((clip, start, 0, d))
                print(f"line {i}: speed {sp:.2f}, {d:.2f}s in a {end - start:.2f}s window")
                break
        else:
            sys.exit(f"line {i} is {d:.2f}s at speed {SPEEDS[-1]}, over its {end - start:.2f}s window: {text}")
    return chosen


def main() -> None:
    ensure_silent_master()
    if KOKORO_MODEL.exists() and KOKORO_VOICES.exists():
        print(f"voice: Kokoro {KOKORO_VOICE}")
        chosen = fit_kokoro()
    else:
        print(f"voice: {VOICE} (Kokoro model not found in {KOKORO_DIR})")
        chosen = fit(synthesize())
    mix(chosen)
    check_levels()


if __name__ == "__main__":
    main()
