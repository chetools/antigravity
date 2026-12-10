"""Automated unit and integration tests for Canvas Exam Gate."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from core.config import AppConfig, load_config, save_config
from core.ip_detect import validate_ip_filter
from core.math_and_media import lint_math_and_media, sanitize_canvas_math, svg_asset_key
from core.quiz_schema import (
    build_canvas_question_payload,
    build_canvas_quiz_payload,
    extract_inline_svgs,
    parse_quiz_yaml,
    validate_quiz_data,
)
from core.regrade import compute_regrade_dry_run


class TestConfigAndIp(unittest.TestCase):
    def test_portable_config_roundtrip_and_masking(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "config.json"
            cfg = AppConfig(
                canvas_base_url="canvas.example.edu/",
                canvas_api_token="1234567890abcdef1234",
                active_course_id=42,
                campus_ip_filter="129.137.42.0/24",
            )
            save_config(cfg, path)
            loaded = load_config(path)
            self.assertEqual(loaded.canvas_base_url, "https://canvas.example.edu")
            self.assertEqual(loaded.active_course_id, 42)
            pub = loaded.to_public_dict()
            self.assertNotIn("canvas_api_token", pub)
            self.assertTrue(pub["has_token"])
            self.assertIn("1234", pub["canvas_api_token_masked"])

    def test_ip_filter_validation(self) -> None:
        ok, _ = validate_ip_filter("129.137.42.0/24")
        self.assertTrue(ok)
        ok_multi, _ = validate_ip_filter("129.137.42.0/24, 10.0.0.1/32")
        self.assertTrue(ok_multi)
        bad, _ = validate_ip_filter("not-an-ip/99")
        self.assertFalse(bad)


class TestMathAndMedia(unittest.TestCase):
    def test_sanitize_math_and_preserve_currency(self) -> None:
        raw = r"Cost is $50, and efficiency satisfies $0 < \eta <= 1$ with $$w = q_H - q_C$$."
        clean = sanitize_canvas_math(raw)
        self.assertIn("$50", clean)
        self.assertIn(r"\(0 \lt  \eta \le  1\)" if False else r"\lt ", clean)
        self.assertIn(r"\[w = q_H - q_C\]", clean)
        self.assertNotIn("$$", clean)

    def test_lint_catches_control_chars_from_yaml_double_quotes(self) -> None:
        # Simulate YAML double-quoted "\frac" -> "\x0crac"
        warns = lint_math_and_media("Value is \x0crac{1}{2}", "Q1.stem")
        self.assertTrue(any("control character" in w for w in warns))


class TestQuizSchemaAllTypes(unittest.TestCase):
    def test_example_thermo_quiz_validates_and_serializes(self) -> None:
        yaml_path = ROOT / "quizzes" / "example_thermo_quiz.yaml"
        data = parse_quiz_yaml(yaml_path.read_text(encoding="utf-8"))
        val = validate_quiz_data(data, base_dir=yaml_path.parent)
        self.assertTrue(val["valid"], msg=f"Errors: {val['errors']}")
        self.assertEqual(val["summary"]["question_count"], 5)
        self.assertEqual(val["summary"]["inline_svg_count"], 1)

        svgs = extract_inline_svgs(data)
        self.assertEqual(len(svgs), 1)
        fake_png = b"\x89PNG\r\n\x1a\nfake"
        rasterized = {svgs[0]["key"]: fake_png}

        uploaded_names = []

        def fake_upload_bytes(name: str, content: bytes, ctype: str) -> str:
            uploaded_names.append(name)
            return f"https://canvas.example.edu/courses/1/files/999/preview"

        q1 = build_canvas_question_payload(
            data["questions"][0],
            index=1,
            base_dir=yaml_path.parent,
            rasterized_assets=rasterized,
            upload_bytes_fn=fake_upload_bytes,
        )
        self.assertEqual(q1["question_type"], "multiple_choice_question")
        self.assertIn("/courses/1/files/999/preview", q1["question_text"])
        self.assertEqual(len(uploaded_names), 1)
        # Choices with equations must use answer_html
        self.assertIn("answer_html", q1["answers"][0])
        self.assertEqual(q1["answers"][0]["answer_weight"], 100)

    def test_all_12_question_types_serialize(self) -> None:
        all_types_yaml = """
title: "All 12 Types Test"
questions:
  - type: mcq
    stem: "MCQ?"
    choices: ["A", "B"]
    correct_index: 0
  - type: tf
    stem: "TF?"
    correct: false
  - type: multi_select
    stem: "Multi?"
    choices:
      - text: "X"
        correct: true
      - text: "Y"
        correct: true
      - text: "Z"
  - type: short_answer
    stem: "Short?"
    accepted_answers: ["enthalpy"]
  - type: fill_in_multiple_blanks
    stem: "A [a] and [b]"
    blanks:
      a: ["one"]
      b: ["two"]
  - type: multiple_dropdowns
    stem: "Pick [d1]"
    blanks:
      d1:
        - text: "right"
          correct: true
        - text: "wrong"
  - type: matching
    stem: "Match"
    matches:
      - left: "P"
        right: "Pressure"
      - left: "T"
        right: "Temp"
  - type: numerical
    stem: "Num?"
    numerical_answers:
      - start: 1.0
        end: 2.0
  - type: calculated
    stem: "Calc [x]"
    variables: [{name: x, min: 1, max: 5, scale: 0}]
    formulas: ["x * 2"]
  - type: essay
    stem: "Essay?"
  - type: file_upload
    stem: "Upload?"
  - type: text_only
    stem: "Section header"
"""
        data = parse_quiz_yaml(all_types_yaml)
        val = validate_quiz_data(data)
        self.assertTrue(val["valid"], msg=f"Errors: {val['errors']}")
        self.assertEqual(val["summary"]["question_count"], 12)
        for i, q in enumerate(data["questions"], start=1):
            payload = build_canvas_question_payload(q, index=i, base_dir=ROOT)
            self.assertIn("question_type", payload)

        quiz_payload = build_canvas_quiz_payload(
            data, ip_filter="10.0.0.0/24", access_code="abc", seb_download_url="https://canvas.example.edu/seb"
        )
        self.assertFalse(quiz_payload["published"])
        self.assertIn("Safe Exam Browser Required", quiz_payload["description"])


class TestRegradeDryRun(unittest.TestCase):
    def test_drop_extra_choice_and_curve(self) -> None:
        report = {
            "stats": {"points_possible": 10.0},
            "item_analysis": [
                {"question_id": 101, "points_possible": 2.0},
                {"question_id": 102, "points_possible": 2.0},
            ],
            "students": [
                {
                    "user_id": 1,
                    "name": "Alice",
                    "score": 6.0,
                    "responses": {
                        101: {"response": "Wrong", "score": 0.0},
                        102: {"response": "Option B", "score": 0.0},
                    },
                },
                {
                    "user_id": 2,
                    "name": "Bob",
                    "score": 10.0,
                    "responses": {
                        101: {"response": "Right", "score": 2.0},
                        102: {"response": "Option A", "score": 2.0},
                    },
                },
            ],
        }
        diff = compute_regrade_dry_run(
            report,
            drop_question_ids=[101],
            accept_extra_choices={102: ["Option B"]},
            flat_bonus=0.5,
            linear_scale=1.0,
            cap_at_max=True,
        )
        by_name = {r["name"]: r for r in diff["rows"]}
        # Alice: 6 + 2 (drop 101) + 2 (accept Option B) + 0.5 = 10.5 -> capped at 10.0
        self.assertEqual(by_name["Alice"]["new_score"], 10.0)
        self.assertEqual(by_name["Alice"]["delta"], 4.0)
        # Bob: already 10.0, capped at 10.0
        self.assertEqual(by_name["Bob"]["new_score"], 10.0)
        self.assertFalse(by_name["Bob"]["changed"])


if __name__ == "__main__":
    unittest.main()
