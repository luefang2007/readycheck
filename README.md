# ReadyCheck

**Know when you're ready — in the fewest questions.**

Paste your notes. ReadyCheck writes exam-style questions from them with a local open model, quizzes you one topic at a time, and stops each topic as soon as the evidence is clear: **Ready** or **Review this**. Each verdict comes with a stated error rate.

Built in one day at NY HACKS | TETR (2026-12-11) for the theme *Built for Students*.

**See it:** [56-second demo video](video/ReadyCheck_demo.mp4) · [pitch deck (PDF)](deck/ReadyCheck_deck.pdf) · run the app locally in one command (below).

## The problem

Students can't tell what they really know before an exam. Re-reading feels like learning, and a short practice quiz is too noisy to trust. A student who knows only 60% of a topic still scores 4/5 or better on a 5-question quiz **33.7%** of the time. So students over-study what they already know and walk into the exam with blind spots.

Practice testing itself is one of the best-supported study techniques (Roediger & Karpicke, 2006; Dunlosky et al., 2013). What is missing is knowing when you have tested enough.

## How it works

1. **Notes in.** Upload lecture slides (.pptx), a PDF, a Word file (.docx), text or Markdown, or paste the notes. `tools/serve.py` turns the file into text on the laptop: PyMuPDF for PDF, the document XML for Word and PowerPoint. Nothing is uploaded anywhere.
2. **Notes → topics.** A local model (`qwen3.8:27b` through Ollama) lists the 3–5 topics an exam on the notes would test.
3. **Topics → questions.** The model writes multiple-choice questions five at a time, using only the notes. Questions keep being written in the background while you answer, and the options are shuffled. Several checks guard question quality:
   - **Self-check.** The writer model re-answers each question without the key, and disagreements are dropped. On the demo bank this rejected 0 of 80, even with shuffled options, so it is not the real gate.
   - **Second-model audit (demo bank).** In `tools/audit_bank.py`, a model from a different family (gemma4:31b) reviews every question blind.
     - On the 80 questions as written it flagged 9:
       - 5 failed the answer check, including both questions that had two correct options and 1 of the 2 wrong answer keys;
       - 4 were off-topic.
     - It cannot see duplicates or badly worded stems, so the bank was also proofread (`demo/review_log.md`).
     - The current bank passes 79 of 80. The one flag (T3Q16) is the checker's mistake: its best answer is the key.
   - **Source lines.** Every demo question is tied to the line of the notes it tests (`demo/sources.json`). Each line is asked once before any line repeats, and the report lists the lines to re-read.
   - **Flag button.** "This question looks wrong — don't count it" removes an answer from the evidence. Live mode has only the self-check and this button.
4. **Answers → evidence.** Each topic is a sequential probability ratio test (Wald, 1945):

   | | evidence |
   |---|---|
   | right answer | +0.41 |
   | wrong answer | −1.39 |
   | **Ready** line | +2.89 (8 right in a row from the start) |
   | **Review** line | −2.25 (2 wrong in a row from the start) |
   | **Borderline** | no verdict after 20 questions |

   - Each verdict rules something out.
     - **Ready** rules out mastery of 60% or less: a student at or below 60% gets Ready at most 3.6% of the time.
     - **Review** rules out mastery of 90% or more: a student at or above 90% gets Review at most 6.1% of the time.
     - Design targets: α = 0.05 (false Ready), β = 0.10 (false Review). Between 60% and 90% either verdict can happen; see the table below.
   - A wrong answer counts 3.4 times a right one, because a student who really knows 90% rarely misses.
   - **Live forecast.** Beside every question, the evidence chart draws every move the test can still make. Each strand's tone is its exact probability, given your answers so far (Laplace's rule: the next answer is right with chance (right + 1) / (asked + 2)). The panel prints the exact chance of ending Ready, Review or Borderline and the expected number of questions left.
5. **Technical report.** Each topic gets:
   - its verdict and guarantee;
   - a Bayesian estimate of your accuracy with a 90% credible interval, and the same estimate corrected for guessing;
   - the likelihood ratio of your answers;
   - the exact chance this test gives each verdict at your level;
   - the lines of your notes to re-read.

   A line-by-line map shows which parts of your notes held up. A chart places every topic on the test's operating curve, and a method appendix gives every constant. The report prints to PDF and exports its data as JSON. `tools/verify_report_stats.py`, written independently by a different model, reproduces the report's numbers: 48 of 48 forecast and operating-curve values and 35 of 35 posterior and evidence values agree to 6 decimals.

## What the verdicts guarantee

These values are exact: they come from dynamic programming over every possible answer sequence. A separate implementation, `tools/verify_sprt.py`, checks them independently with exact fractions and a 200,000-student simulation per row; run `python tools/verify_sprt.py` and it ends with `ALL CLAIMS VERIFIED`.

| true mastery | says Ready | says Review | Borderline | avg. questions | 5-question quiz says "pass" (≥ 4/5) |
|---|---|---|---|---|---|
| 40% | 0.1% | 99.8% | 0.1% | 4.1 | 8.7% |
| 50% | 0.7% | 98.4% | 0.9% | 5.5 | 18.8% |
| **60%** | **3.6%** | 91.1% | 5.4% | 7.7 | **33.7%** |
| 70% | 14.0% | 69.2% | 16.8% | 10.5 | 52.8% |
| 80% | 40.5% | 33.5% | 25.9% | 12.6 | 73.7% |
| **90%** | 81.2% | **6.1%** | 12.7% | 11.5 | 91.9% |
| 95% | 96.0% | 1.1% | 2.9% | 9.8 | 97.7% |

The shortest fixed-length quiz with the same guarantees needs **17 questions** (pass mark 14). ReadyCheck averages 3–13 questions, depending on the student.

**Assumptions:**
- Questions on a topic are similarly hard, and answers are independent.
- The guarantees hold at the two thresholds (60% and 90%). In between, either verdict is reasonable.
- Mastery is treated as fixed during one check.
- "Mastery" here means the chance of answering a question correctly. With four options a blind guess is right 25% of the time, so 60% correct corresponds to knowing about 47% of the material, and 90% correct to about 87%.

The *Why trust it* page (`proof.html`) reruns these numbers live in the browser and animates simulated students.

## For instructors (simulated)

`class.html` shows the same notes marked by a whole class: one row per line of the notes, one column per student. It names the lines to teach again.

- **Simulated students only.** No real class has used this page. `tools/sim_class.py` (seeded) simulates 120 students taking the real check: the demo bank, the line rotation and the app's stopping rule. Together they gave 5,269 answers, 43.9 per student; a fixed test with the same error limits takes 68.
- **Counting.** For each note line, only each student's first answer on that line counts. A question that cites two lines counts on both.
- **Naming rule.** A line is named if it is missed more often than the other lines: a one-sided Fisher exact test, Holm-corrected at 5% across the 27 lines. Overall, 603 of 2,940 first answers were wrong (20.5%).
- **Result.** It names 3 lines: 12 (38 of 113 missed), 15 (37 of 108) and 23 (57 of 111).
- **Check.** The simulation builds 9 lines to be harder than average. The rule names 3 of those 9 and none of the other 18. In other words, it finds some of the harder lines, with no false alarms; it does not find all of them.
- **Independent check.** `python tools/verify_class.py` recomputes the naming rule with SciPy and reruns the simulator: 27 of 27 p-values agree, the same 3 lines are named, and the rerun is byte-identical. It needs SciPy.

## Run it

You need Python 3 and a browser. For live question writing you also need [Ollama](https://ollama.com) with `qwen3.8:27b`.

```bash
python tools/serve.py          # http://localhost:8770
```

- **Instant demo** works without a model. It uses 80 questions written today from `demo/notes_microecon.md`.
- **Try an upload** with `demo/ECON101_notes_weeks4-7.pdf`, the same sample notes as a PDF.
- **Check my readiness** writes new questions from any notes you upload or paste. Ollama must be running on the same machine. Reading PDF files needs PyMuPDF (`pip install pymupdf`); Word, PowerPoint, text and Markdown need nothing extra.
- **Knowledge base.** When a check ends, each topic's course lines and every question missed on it are filed as one entry: on the *Knowledge base* page (`kb.html`, stored in the browser) and as a Markdown file in `kb/`, ready for any notes app. `kb/` is not committed.

To regenerate the demo bank:

```bash
python tools/gen_bank.py demo/notes_microecon.md demo/bank.json --per-topic 20
```

## How it was built

One person built this at the hackathon (first commit 10:58), directing a pipeline of AI models:

- **One orchestrating Claude Code session** split the work by file, integrated it, and tested every screen in a browser before each commit.
- **Five more Claude Code sessions** built parts in parallel: the *Why trust it* page, the demo video, the deck, the evidence chart and the technical report.
- **A local task queue** (an MCP server with one lane per model) sent independent checks to other models.
  - Codex wrote both verification scripts from the written spec alone, without seeing this code.
  - Gemini drafted the pitch Q&A.
- **On the laptop**, `qwen3.8:27b` wrote the demo questions and `gemma4:31b` audited them blind.

Every number has a second implementation from a different model, and every question has a second reader from a different model family.

## Files

| path | what |
|---|---|
| `js/sprt.js` | the stopping rule, simulation and fixed-test comparison |
| `js/llm.js`, `prompts.json` | local-model calls; prompts and JSON schemas are shared with `tools/gen_bank.py` |
| `js/app.js`, `js/charts.js` | the quiz app, the evidence chart (every remaining path, toned by its exact probability) and the operating-curve chart |
| `js/report.js`, `js/stats.js` | the technical report: posterior intervals, likelihood ratios, notes map, method appendix |
| `proof.html`, `js/proof.js` | *Why trust it*: live simulations |
| `js/kb.js`, `kb.html`, `js/kbview.js` | the knowledge base: each finished check filed by topic, with its course lines and missed questions |
| `tools/serve.py` | local server; also turns uploaded PDF, Word and PowerPoint files into text and writes knowledge-base files to `kb/` |
| `class.html`, `js/class.js` | *For instructors*: a simulated class on the same notes, and the lines to teach again |
| `demo/` | sample notes, the demo question bank, the proofread log, the second-model audit (`audit.json`), each question's source line (`sources.json`) and the simulated class (`class.json`) |
| `tools/verify_sprt.py` | independent check of every number in the guarantees table |
| `tools/verify_report_stats.py` | independent reference values for the forecast, operating curve and posterior statistics |
| `tools/audit_bank.py` | blind second-model audit of a question bank (needs `gemma4:31b` in Ollama) |
| `tools/gen_bank.py` | writes a question bank from notes with the same prompts as the app |
| `tools/sim_class.py` | simulates the class behind `class.html` (writes `demo/class.json`) |
| `tools/verify_class.py` | independent check of the simulated class: SciPy's Fisher test, Holm naming, and a rerun of the simulator |
| `tools/record_demo.py` | records the demo video and deck screenshots, hands-free |
| `deck/` | pitch deck (`ReadyCheck_deck.pdf`), built from `deck.html` by `deck/build.py` |
| `video/` | the demo video |

## Limits

- Questions are written by a language model and can be wrong. The second-model audit and the proofread ran on the demo bank only. The proofread fixed 2 wrong answer keys, reworded 5 questions and replaced 23 near-duplicate or off-topic ones; see `demo/review_log.md` and `demo/audit.json`. Live mode relies on the writer's self-check, which caught nothing on the demo bank, plus the flag button. Running the second-model audit live is a next step.
- Real questions differ in difficulty. The next step is to calibrate each question's difficulty from answer data, and to schedule retests with spaced repetition.
