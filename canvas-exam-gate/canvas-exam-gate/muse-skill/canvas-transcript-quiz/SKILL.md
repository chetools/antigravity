---
name: canvas-transcript-quiz
description: Interactively convert a lecture transcript (.txt, .srt, .vtt, or pasted text) into a Canvas Classic Quiz YAML file compatible with Canvas Exam Gate, supporting all 12 Canvas question types and robustly formatted LaTeX equations and diagrams in both question stems and answer choices.
---

# Canvas Transcript-to-Quiz Generator (Muse Wonder Skill)

Convert raw or cleaned lecture transcripts into ready-to-push **Canvas Classic Quiz YAML** files for `canvas-exam-gate`, with interactive instructor guidance and rock-solid Canvas-safe equations and diagrams everywhere (stems, choices, matching items, and feedback).

## Interactive 4-Step Workflow

### Step 1: Ingest & Map the Transcript
1. Read the provided transcript (`.txt`, `.srt`, `.vtt`, or pasted text). Strip SRT/VTT sequence numbers and timestamps when quoting, while mentally grouping the lecture into **10–15 minute topical blocks**.
2. Silently clean obvious speech-to-text errors (e.g., *"car not cycle"* → Carnot cycle, *"fee gassity"* → fugacity, *"navier stokes"* → Navier–Stokes) using context from the surrounding derivation.
3. Present a concise **Topical Map** (3–6 bulleted segments) listing the core concepts, equations, and diagrams covered in the transcript.

### Step 2: Gather Instructor Guidance (Interactive)
Before writing the YAML, ask the instructor concisely for their preferences (and offer sensible defaults they can accept with a single "go ahead"):
- **Question count & time limit** (default: 5–8 questions, 15 minutes).
- **Question types to include** — any mix of Canvas's 12 Classic Quiz types:
  - Auto-graded: `multiple_choice_question`, `multiple_answers_question`, `true_false_question`, `numerical_question`, `matching_question`, `short_answer_question`, `fill_in_multiple_blanks_question`, `multiple_dropdowns_question`, `calculated_question`.
  - Manual-graded: `essay_question`, `file_upload_question`.
- **Cognitive focus / Bloom's mix** (e.g., conceptual traps vs. quick calculations vs. reading P–v / T–s / process diagrams).
- **Topics to emphasize or skip** from the Topical Map.
- **Diagram budget** (which questions or answer choices should include an inline SVG diagram—e.g., cycle plots, control-volume schematics, phase envelopes, sign-convention sketches).

If the instructor already specified these constraints in their prompt, skip redundant questions and proceed directly to Step 3.

### Step 3: Author the Canvas-Safe YAML Quiz
Generate a single valid YAML file following `references/yaml-schema.md` and **strictly obeying every Canvas Math & Diagram Rule below** (full details in `references/canvas-math-and-diagrams.md`).

#### Mandatory Canvas-Safe Math Rules (Stems, Choices, & Feedback)
1. **ALWAYS use YAML literal block scalars (`|-`) for any field containing LaTeX.**
   - **Never** put LaTeX inside YAML double quotes (`"..."`). YAML double-quoted strings interpret `\f` (`\frac`), `\t` (`\theta`, `\tau`, `\text`), `\r` (`\rho`), `\b` (`\beta`), and `\n` (`\nabla`, `\nu`) as ASCII control characters and silently corrupt equations!
   - Always write:
     ```yaml
     stem: |-
       Calculate \(\eta = 1 - \frac{T_C}{T_H}\) when \(T_C \lt T_H\).
     ```
2. **ALWAYS use `\(...\)` (inline) and `\[...\]` (display) — NEVER `$...$` or `$$...$$`.**
   - Canvas Classic Quizzes disables single-dollar `$` MathJax delimiters by default.
3. **NEVER write raw `<` or `>` inside LaTeX.**
   - Canvas's HTML sanitizer treats `<` inside HTML as the start of an HTML tag and **deletes everything after it**!
   - Always write `\lt ` instead of `<`, `\gt ` instead of `>`, `\le ` instead of `<=`, and `\ge ` instead of `>=`.
4. **Stick to standard MathJax/TeX commands supported out-of-the-box by Canvas.**
   - Canvas does **not** load `mhchem` (`\ce{...}`) or `siunitx` (`\SI{...}{...}`).
   - Write chemical formulas with `\text{H}_2\text{O}`, `\text{CO}_2`, `\text{N}_2`.
   - Write units with `\text{ kJ/kg}`, `\text{ K}`, `\text{ Pa}\cdot\text{s}`.
5. **Equations in Answer Choices:**
   - Use object syntax (`- text: |-`) for every choice containing math so `canvas-exam-gate` automatically sends it in Canvas's `answer_html` field (plus a plain-text fallback in `answer_text`).
   - Keep all 4 distractors parallel in length, algebraic structure, and notation so students cannot guess the right answer by formatting cues.

#### Mandatory Canvas-Safe Diagram Rules (Stems AND Choices)
Canvas Classic Quizzes strips raw inline `<svg>` tags during HTML sanitization. `canvas-exam-gate` solves this automatically by rasterizing `diagram_svg` blocks to crisp 2× PNGs and uploading them to Canvas Files before embedding them as `<img>` tags in `question_text` OR `answer_html`.
1. **To place a diagram in a question stem:** add `diagram_alt:` and `diagram_svg: |-` on the question object (or `image: path/to/file.png` for a local PNG).
2. **To place a diagram inside an answer choice:** add `diagram_alt:` and `diagram_svg: |-` (or `image: path/to/choice_a.png`) directly inside that choice object!
3. **Every `diagram_svg` MUST be 100% self-contained:**
   - Include `xmlns="http://www.w3.org/2000/svg"`, explicit `viewBox`, `width`, and `height`.
   - Start with an explicit white background `<rect width="..." height="..." fill="#ffffff"/>` (transparent SVGs become unreadable in dark-mode or SEB overlays).
   - Use only standard system fonts (`font-family="Arial, Helvetica, sans-serif"`), inline SVG attributes (`stroke`, `fill`, `font-size`), high-contrast colors (`#0f172a`, `#1d4ed8`, `#b91c1c`, `#047857`), and **no** `<style>` blocks, external URLs, `<foreignObject>`, or `<script>` tags.
   - Keep text labels clean and non-overlapping (avoid raw LaTeX inside SVG `<text>`; use Unicode symbols like `Δ`, `η`, `ρ`, `θ`, `≤`, `→` and `<tspan dy="4" font-size="11">sub</tspan>` for subscripts).
4. **Always include `source_quote:`** on every question with the exact (or lightly cleaned) transcript excerpt so the instructor can verify fidelity in 10 seconds.

### Step 4: Pre-Output Self-Audit
Before handing the YAML to the instructor, verify every single item:
- [ ] Zero double-quoted YAML strings containing `\`. All math fields use `|-`.
- [ ] Zero raw `$...$` or `$$...$$` math delimiters anywhere in stems, choices, or feedback.
- [ ] Zero raw `<` or `>` inside `\(...\)` or `\[...\]` (all replaced by `\lt `, `\gt `, `\le `, `\ge `).
- [ ] Zero `\ce{}` or `\SI{}` commands.
- [ ] Every `diagram_svg` has `xmlns`, `viewBox`, `width`, `height`, white background `<rect>`, and no `<foreignObject>`.
- [ ] Every MCQ/multi-answer question has parallel, plausible distractors and a clear `correct: true` or `correct_index`.
- [ ] Numerical questions specify `margin` (or `start`/`end` range) appropriate for rounding tolerance.
- [ ] Every question includes `source_quote` grounded in the lecture transcript.

## Bundled References
- `references/yaml-schema.md` — Full YAML templates for all 12 Canvas Classic Quiz question types and quiz settings.
- `references/canvas-math-and-diagrams.md` — Deep technical guide to Canvas Classic Quizzes LaTeX, HTML sanitization, and diagram embedding in stems and choices.
