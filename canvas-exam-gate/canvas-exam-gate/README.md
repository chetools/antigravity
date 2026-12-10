# Canvas Exam Gate

A **zero-hosting, USB-portable** local Python application with a self-explanatory web UI (and matching CLI) for controlling in-person **Canvas Classic Quizzes** with **Safe Exam Browser (SEB)**.

No web server, no database, no LTI keys, and no Canvas IT tickets required.

## Quick Start (USB Drive or Laptop)

1. Copy the `canvas-exam-gate/` folder onto your laptop or USB drive.
2. Double-click the launcher for your operating system:
   - **Windows:** `Launch_Windows.bat`
   - **macOS:** `Launch_macOS.command` *(first time: right-click → Open if macOS asks)*
   - **Linux:** `./launch_linux.sh`
3. Google Chrome opens automatically to `http://127.0.0.1:8765` (falls back to your default browser if Chrome isn't installed).
4. **First-time Setup (Tab 1):**
   - Enter your Canvas Base URL and Personal API Token (saved locally to `config.json`, which is gitignored).
   - Click **Manage My Courses**, filter/check only the courses you actively teach or grade, and save them as your editable defaults.
   - Select your working course — its exact **SEB Start URL** (`https://<canvas>/courses/<course_id>/quizzes`) appears with a one-click **Copy URL** button for SEB Configuration Tool.
   - Upload your once-per-semester `course_exam.seb` file to Canvas Files.

## Classroom Workflow

1. **Before Class (Tab 2 — Create Quiz):** Load or paste a `.yaml` quiz file (generated interactively from your lecture transcript using the bundled Muse Wonder skill in `muse-skill/canvas-transcript-quiz/`). Validate & preview MathJax equations and diagrams, then push the unpublished quiz to Canvas.
2. **During Class (Tab 3 — Open & Seal):**
   - Visually confirm students are signed into Canvas inside Safe Exam Browser on the Quizzes page.
   - Click **Open Exam** and switch to **Projector Mode** to display the short access code (`carnot-42`) alongside a live *"X / Y students started"* counter.
   - Once the counter matches your room headcount (2–3 minutes), click **SEAL EXAM NOW** to rotate the access code to a random 16-character hex string. Active students are uninterrupted; late/remote logins are blocked.
3. **After Class (Tab 4 — Audit & Regrade):**
   - Load item analysis (flags questions `< 50%` accuracy) and `page_blurred` tab-switch events (gracefully falls back if Quiz Log Auditing is disabled on your Canvas instance).
   - Drop flawed questions, accept an additional choice as correct, or apply a linear/flat curve with a **Dry-Run Diff Preview** before pushing adjusted scores to the Canvas Gradebook.

## CLI Parity

```bash
python exam_cli.py serve
python exam_cli.py courses
python exam_cli.py create quizzes/example_thermo_quiz.yaml
python exam_cli.py open lecture_08_example
python exam_cli.py seal lecture_08_example
python exam_cli.py report lecture_08_example
```

## Bundled Muse Wonder Skill

`muse-skill/canvas-transcript-quiz/` contains a ready-to-install **Muse Wonder skill** (`SKILL.md` + references) that interactively turns lecture transcripts into Canvas-safe YAML quizzes with properly formatted equations and diagrams in both stems and answer choices.
