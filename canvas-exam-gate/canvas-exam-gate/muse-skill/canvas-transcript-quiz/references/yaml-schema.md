# Canvas Exam Gate — Complete YAML Schema Reference (All 12 Question Types)

## Top-Level Quiz Settings

```yaml
title: "Lecture 08 — Reversible Cycles"   # Required
slug: lecture_08                           # Optional (defaults to slugified title)
quiz_type: assignment                      # assignment | practice_quiz | graded_survey | survey
time_limit: 15                             # Minutes (omit for untimed)
shuffle_answers: true                      # Default: true
show_correct_answers: false                # Default: false (prevents leaking key during class)
one_question_at_a_time: false              # Default: false
cant_go_back: false                        # Default: false
allowed_attempts: 1                        # Default: 1 (-1 for unlimited)
hide_results: always                       # Optional: always | until_after_last_attempt
description: |-
  Optional instructions shown above the quiz.
questions:
  - ...
```

## All 12 Supported Question Types

### 1. `multiple_choice_question` (alias: `mcq`)
```yaml
- id: q1
  name: "Carnot Efficiency"
  type: multiple_choice_question
  points: 2
  stem: |-
    Which expression equals the Carnot efficiency \(\eta_{\text{Carnot}}\)?
  choices:
    - text: |-
        \(1 - \frac{T_C}{T_H}\)
      correct: true
    - text: |-
        \(1 - \frac{T_H}{T_C}\)
    - text: |-
        \(\frac{T_C}{T_H}\)
    - text: |-
        \(\frac{T_H - T_C}{T_C}\)
  feedback: |-
    Recall that temperatures must be absolute (Kelvin or Rankine).
  source_quote: "Carnot efficiency is 1 minus T_C over T_H in absolute temperature."
```

### 2. `true_false_question` (alias: `tf`)
```yaml
- id: q2
  type: true_false_question
  points: 1
  stem: |-
    For any closed-system reversible adiabatic process, \(\Delta S = 0\).
  correct: true
  source_quote: "Reversible plus adiabatic means delta S is identically zero."
```

### 3. `multiple_answers_question` (alias: `multi_select`)
```yaml
- id: q3
  type: multiple_answers_question
  points: 2
  stem: |-
    Which quantities are state functions? Select all that apply.
  choices:
    - text: "Internal energy \\(U\\)"
      correct: true
    - text: "Enthalpy \\(H\\)"
      correct: true
    - text: "Heat transfer \\(Q\\)"
      correct: false
    - text: "Entropy \\(S\\)"
      correct: true
```

### 4. `short_answer_question` (alias: `fill_in_blank`)
```yaml
- id: q4
  type: short_answer_question
  points: 1
  stem: |-
    Name the thermodynamic property defined by \(H = U + PV\).
  accepted_answers:
    - "enthalpy"
    - "Enthalpy"
```

### 5. `fill_in_multiple_blanks_question`
```yaml
- id: q5
  type: fill_in_multiple_blanks_question
  points: 2
  stem: |-
    A Carnot cycle consists of two [proc1] processes and two [proc2] processes.
  blanks:
    proc1: ["isothermal", "constant-temperature"]
    proc2: ["adiabatic", "isentropic"]
```

### 6. `multiple_dropdowns_question`
```yaml
- id: q6
  type: multiple_dropdowns_question
  points: 2
  stem: |-
    In a throttling valve, enthalpy is [h_behavior] while entropy [s_behavior].
  blanks:
    h_behavior:
      - text: "constant"
        correct: true
      - text: "decreasing"
      - text: "increasing"
    s_behavior:
      - text: "increases"
        correct: true
      - text: "stays constant"
      - text: "decreases"
```

### 7. `matching_question`
```yaml
- id: q7
  type: matching_question
  points: 2
  stem: |-
    Match each dimensionless number with the physical ratio it represents.
  matches:
    - left: "Reynolds number"
      right: "Inertial / viscous forces"
    - left: "Prandtl number"
      right: "Momentum / thermal diffusivity"
  distractors:
    - "Buoyancy / viscous forces"
```

### 8. `numerical_question`
Supports exact + margin, range (`start`/`end`), or significant-digit `precision`:
```yaml
- id: q8
  type: numerical_question
  points: 2
  stem: |-
    Compute \(\eta_{\text{Carnot}}\) for \(T_H = 800\text{ K}\) and \(T_C = 300\text{ K}\).
  numerical_answers:
    - exact: 0.625
      margin: 0.01
```

### 9. `calculated_question` (alias: `formula`)
```yaml
- id: q9
  type: calculated_question
  points: 2
  stem: |-
    An ideal gas expands isothermally at \(T = [T]\text{ K}\) from \(V_1 = 1\text{ m}^3\) to \(V_2 = [r]\text{ m}^3\). Compute \(w/R = T \ln(V_2/V_1)\).
  variables:
    - name: T
      min: 300
      max: 500
      scale: 0
    - name: r
      min: 2
      max: 5
      scale: 1
  formulas:
    - "T * ln(r)"
  formula_decimal_places: 2
  answer_tolerance: "2%"
```

### 10. `essay_question`
```yaml
- id: q10
  type: essay_question
  points: 3
  stem: |-
    Explain in 2–3 sentences why a real turbine produces less shaft work than an isentropic turbine operating between the same inlet state and exit pressure.
```

### 11. `file_upload_question`
```yaml
- id: q11
  type: file_upload_question
  points: 5
  stem: |-
    Upload a photo or PDF of your handwritten entropy balance derivation.
```

### 12. `text_only_question`
```yaml
- id: q12
  type: text_only_question
  points: 0
  stem: |-
    <strong>Part II — Open-System Balances:</strong> Use the steady-state control volume assumptions discussed in Lecture 08 for Questions 13–15.
```
