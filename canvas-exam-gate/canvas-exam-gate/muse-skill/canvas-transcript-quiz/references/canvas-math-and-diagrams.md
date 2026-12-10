# Canvas Classic Quizzes: Math & Diagram Authoring Reference

Why do equations and diagrams break when pushed to Canvas Classic Quizzes via API? Every failure traces back to one of **five concrete traps**. Follow this guide to avoid all five.

---

## Trap 1: YAML Double-Quoted Strings Corrupt Backslashes

In YAML, double-quoted strings (`"..."`) interpret escape sequences:
- `\frac` → ASCII Form Feed (`\x0c`) + `rac`
- `\theta`, `\tau`, `\text` → ASCII Tab (`\t`) + `heta`, `au`, `ext`
- `\rho` → ASCII Carriage Return (`\r`) + `ho`
- `\beta` → ASCII Backspace (`\x08`) + `eta`
- `\nabla`, `\nu` → Newline (`\n`) + `abla`, `u`

**Wrong:**
```yaml
stem: "Find \(\frac{\Delta h}{\rho}\) for \(\theta = 30^\circ\)."
```

**Correct (always use literal block scalar `|-`):**
```yaml
stem: |-
  Find \(\frac{\Delta h}{\rho}\) for \(\theta = 30^\circ\).
```

---

## Trap 2: Raw `$...$` Delimiters Do Not Render in Canvas Classic Quizzes

Canvas Classic Quizzes configures MathJax to ignore `$...$` so currency values like `$50` do not trigger math mode.

**Wrong:**
```yaml
stem: |-
  If $T_H = 600\text{ K}$ and $$w = q_H - q_C$$, find $\eta$.
```

**Correct:**
```yaml
stem: |-
  If \(T_H = 600\text{ K}\) and \[w = q_H - q_C\] find \(\eta\).
```

---

## Trap 3: Canvas's HTML Sanitizer Eats Raw `<` and `>` Inside LaTeX

Canvas runs every `question_text` and `answer_html` through an HTML sanitizer before saving. If a LaTeX expression contains `0 < x < 1`, the sanitizer interprets `< x <` as a malformed HTML tag and **deletes it**.

**Wrong:**
```yaml
stem: |-
  Which condition holds when \(0 < \eta < 1\) and \(s_2 >= s_1\)?
```

**Correct:**
```yaml
stem: |-
  Which condition holds when \(0 \lt \eta \lt 1\) and \(s_2 \ge s_1\)?
```

Use:
- `\lt ` for `<`
- `\gt ` for `>`
- `\le ` for `<=`
- `\ge ` for `>=`
- `\ne ` for `!=`

---

## Trap 4: Unsupported LaTeX Packages (`mhchem`, `siunitx`)

Canvas Classic Quizzes loads core MathJax TeX/AMS only. Do **not** use `\ce{...}` or `\SI{...}{...}`.

- Chemical species: `\text{H}_2\text{O}`, `\text{CO}_2(g)`, `\text{CH}_4 + 2\text{O}_2 \rightarrow \text{CO}_2 + 2\text{H}_2\text{O}`
- Units: `4.184\text{ kJ/(kg}\cdot\text{K)}`, `101.325\text{ kPa}`
- Subscripts that are words: `T_{\text{sat}}`, `w_{\text{shaft}}`, `\dot{S}_{\text{gen}}`

---

## Trap 5: Equations & Diagrams Inside Answer Choices

In Canvas's API, `answer_text` is plain text — any HTML or `<img>` tag placed in `answer_text` is escaped or stripped. Rich answer choices MUST go in `answer_html` (with a plain fallback in `answer_text`).

`canvas-exam-gate` handles this automatically whenever you format choices using object syntax:

### Example A: Equations in Choices
```yaml
choices:
  - text: |-
      \(\Delta s = c_p \ln\left(\frac{T_2}{T_1}\right) - R \ln\left(\frac{P_2}{P_1}\right)\)
    correct: true
  - text: |-
      \(\Delta s = c_v \ln\left(\frac{T_2}{T_1}\right) - R \ln\left(\frac{P_2}{P_1}\right)\)
  - text: |-
      \(\Delta s = c_p \ln\left(\frac{T_2}{T_1}\right) + R \ln\left(\frac{P_2}{P_1}\right)\)
  - text: |-
      \(\Delta s = c_p (T_2 - T_1) - R (P_2 - P_1)\)
```

### Example B: Diagrams in Choices (e.g., "Which P–v curve matches an isothermal expansion?")
```yaml
choices:
  - text: |-
      Curve A (hyperbolic \(Pv = \text{const}\))
    diagram_alt: "P-v diagram showing downward concave hyperbola"
    diagram_svg: |-
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 150" width="220" height="150">
        <rect width="220" height="150" fill="#ffffff"/>
        <line x1="30" y1="125" x2="200" y2="125" stroke="#0f172a" stroke-width="2"/>
        <line x1="30" y1="125" x2="30" y2="15" stroke="#0f172a" stroke-width="2"/>
        <path d="M 55 30 Q 95 95 185 110" fill="none" stroke="#1d4ed8" stroke-width="3"/>
        <text x="192" y="142" font-family="Arial, sans-serif" font-size="13" font-style="italic">v</text>
        <text x="12" y="24" font-family="Arial, sans-serif" font-size="13" font-style="italic">P</text>
      </svg>
    correct: true
  - text: |-
      Curve B (vertical isochoric line)
    diagram_alt: "P-v diagram showing vertical line"
    diagram_svg: |-
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 150" width="220" height="150">
        <rect width="220" height="150" fill="#ffffff"/>
        <line x1="30" y1="125" x2="200" y2="125" stroke="#0f172a" stroke-width="2"/>
        <line x1="30" y1="125" x2="30" y2="15" stroke="#0f172a" stroke-width="2"/>
        <line x1="105" y1="30" x2="105" y2="110" stroke="#1d4ed8" stroke-width="3"/>
        <text x="192" y="142" font-family="Arial, sans-serif" font-size="13" font-style="italic">v</text>
        <text x="12" y="24" font-family="Arial, sans-serif" font-size="13" font-style="italic">P</text>
      </svg>
```

### Example C: Local PNG Image in Stem or Choice
Place the PNG in `quizzes/images/` and reference it relative to the YAML file:
```yaml
stem: |-
  Use the distillation column schematic below to identify the pinch point.
image: images/mccabe_thiele.png
diagram_alt: "McCabe-Thiele diagram with operating lines and equilibrium curve"
```

## SVG Authoring Checklist (For Crisp 2× PNG Rasterization)
1. Always include `xmlns="http://www.w3.org/2000/svg"`, `viewBox="0 0 W H"`, `width="W"`, `height="H"`.
2. Always include `<rect width="W" height="H" fill="#ffffff"/>` as the first element.
3. Keep diagrams compact: `400–560 px` wide for stems, `200–280 px` wide for choices.
4. Use inline SVG attributes (`stroke`, `fill`, `font-family="Arial, sans-serif"`, `font-size`) — never `<style>` or `<foreignObject>`.
5. Use Unicode math characters (`Δ`, `η`, `ρ`, `θ`, `∞`, `→`, `≤`, `≥`) inside SVG `<text>` elements instead of raw LaTeX.
