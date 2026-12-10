"""YAML quiz schema parser, validator, and Canvas Classic Quiz API serializer.

Supports all 12 Canvas Classic Quiz question types and rich equations, diagrams,
and multimedia (PNG/JPG/WebP/SVG images, MP3/WAV audio, MP4/WebM video, PDF/CSV
attachments) in both question stems and answer choices.
"""

from __future__ import annotations

import html
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

import yaml

from .math_and_media import (
    contains_rich_html_or_math,
    format_text_to_canvas_html,
    lint_math_and_media,
    resolve_local_media_path,
    strip_html_for_plain_fallback,
    svg_asset_key,
)

QUESTION_TYPE_ALIASES: Dict[str, str] = {
    "mcq": "multiple_choice_question",
    "multiple_choice": "multiple_choice_question",
    "multiple_choice_question": "multiple_choice_question",
    "tf": "true_false_question",
    "true_false": "true_false_question",
    "true_false_question": "true_false_question",
    "multi_select": "multiple_answers_question",
    "multiple_answers": "multiple_answers_question",
    "multiple_answers_question": "multiple_answers_question",
    "short_answer": "short_answer_question",
    "fill_in_blank": "short_answer_question",
    "short_answer_question": "short_answer_question",
    "fill_in_multiple_blanks": "fill_in_multiple_blanks_question",
    "fill_in_multiple_blanks_question": "fill_in_multiple_blanks_question",
    "multiple_dropdowns": "multiple_dropdowns_question",
    "multiple_dropdowns_question": "multiple_dropdowns_question",
    "matching": "matching_question",
    "matching_question": "matching_question",
    "numerical": "numerical_question",
    "numerical_question": "numerical_question",
    "calculated": "calculated_question",
    "formula": "calculated_question",
    "calculated_question": "calculated_question",
    "essay": "essay_question",
    "essay_question": "essay_question",
    "file_upload": "file_upload_question",
    "file_upload_question": "file_upload_question",
    "text_only": "text_only_question",
    "text_only_question": "text_only_question",
}

VALID_QUIZ_TYPES = {"assignment", "practice_quiz", "graded_survey", "survey"}


def normalize_question_type(raw_type: Optional[str]) -> str:
    if not raw_type:
        return "multiple_choice_question"
    key = str(raw_type).strip().lower()
    if key not in QUESTION_TYPE_ALIASES:
        raise ValueError(
            f"Unsupported question type '{raw_type}'. Valid types: {', '.join(sorted(set(QUESTION_TYPE_ALIASES.values())))}"
        )
    return QUESTION_TYPE_ALIASES[key]


def parse_quiz_yaml(yaml_text: str) -> Dict[str, Any]:
    """Parse YAML text into a normalized quiz dictionary."""
    try:
        data = yaml.safe_load(yaml_text)
    except yaml.YAMLError as exc:
        raise ValueError(f"YAML syntax error: {exc}") from exc

    if not isinstance(data, dict):
        raise ValueError("Quiz YAML root must be a mapping (key: value object).")

    if "questions" not in data or not isinstance(data["questions"], list) or not data["questions"]:
        raise ValueError("Quiz YAML must contain a non-empty 'questions' list.")

    return data


def _extract_media_entries(obj: Dict[str, Any]) -> List[Dict[str, str]]:
    """Collect normalized media entries ({path, kind, alt}) from a question or choice dict."""
    entries: List[Dict[str, str]] = []
    for key, kind in (
        ("image", "image"),
        ("audio", "audio"),
        ("video", "video"),
        ("attachment", "file"),
        ("file", "file"),
    ):
        val = obj.get(key)
        if isinstance(val, str) and val.strip():
            entries.append(
                {
                    "path": val.strip(),
                    "kind": kind,
                    "alt": str(obj.get("diagram_alt") or obj.get("image_alt") or obj.get("alt") or ""),
                }
            )
    raw_media = obj.get("media")
    if isinstance(raw_media, str) and raw_media.strip():
        entries.append({"path": raw_media.strip(), "kind": "media", "alt": str(obj.get("alt") or "")})
    elif isinstance(raw_media, list):
        for item in raw_media:
            if isinstance(item, str) and item.strip():
                entries.append({"path": item.strip(), "kind": "media", "alt": ""})
            elif isinstance(item, dict) and item.get("path"):
                entries.append(
                    {
                        "path": str(item["path"]).strip(),
                        "kind": str(item.get("type") or item.get("kind") or "media"),
                        "alt": str(item.get("alt") or item.get("label") or ""),
                    }
                )
    return entries


def is_question_included(q: Dict[str, Any]) -> bool:
    """Return True unless a question has been toggled off (`included: false`)."""
    if not isinstance(q, dict):
        return True
    return q.get("included", True) is not False


def extract_inline_svgs(quiz_data: Dict[str, Any]) -> List[Dict[str, str]]:
    """Collect all inline `diagram_svg` blocks across questions and choices."""
    seen: Dict[str, Dict[str, str]] = {}

    def _add(svg_code: Any, alt: str = "diagram") -> None:
        if isinstance(svg_code, str) and "<svg" in svg_code.lower():
            key = svg_asset_key(svg_code)
            if key not in seen:
                seen[key] = {"key": key, "svg": svg_code.strip(), "alt": alt}

    for qi, q in enumerate(quiz_data.get("questions", []), start=1):
        if not isinstance(q, dict) or not is_question_included(q):
            continue
        _add(q.get("diagram_svg"), q.get("diagram_alt") or f"Question {qi} diagram")
        for ci, ch in enumerate(q.get("choices", []) or [], start=1):
            if isinstance(ch, dict):
                _add(ch.get("diagram_svg"), ch.get("diagram_alt") or f"Q{qi} choice {ci} diagram")
        for mi, pair in enumerate(q.get("matches", []) or [], start=1):
            if isinstance(pair, dict):
                _add(pair.get("diagram_svg"), pair.get("diagram_alt") or f"Q{qi} match {mi} diagram")

    return list(seen.values())


def validate_quiz_data(quiz_data: Dict[str, Any], base_dir: Optional[Path] = None) -> Dict[str, Any]:
    """Validate quiz structure, question types, math safety, and media references."""
    errors: List[str] = []
    warnings: List[str] = []

    title = str(quiz_data.get("title", "")).strip()
    if not title:
        errors.append("Missing top-level 'title'.")

    quiz_type = str(quiz_data.get("quiz_type", "assignment")).strip()
    if quiz_type not in VALID_QUIZ_TYPES:
        errors.append(f"Invalid quiz_type '{quiz_type}'. Must be one of {sorted(VALID_QUIZ_TYPES)}.")

    questions = quiz_data.get("questions", [])
    total_points = 0.0
    included_count = 0
    excluded_count = 0
    type_counts: Dict[str, int] = {}

    def _check_media_refs(obj: Dict[str, Any], label: str) -> None:
        if not base_dir:
            return
        for m in _extract_media_entries(obj):
            ref = m["path"]
            if ref.startswith(("http://", "https://", "/courses/", "data:")):
                continue
            if not resolve_local_media_path(ref, base_dir):
                errors.append(
                    f"{label}: Referenced media file not found: '{ref}'. "
                    f"(Bundle quiz.yaml + {ref} together in a .zip file and import the .zip!)"
                )

    for idx, q in enumerate(questions, start=1):
        prefix = f"Q{idx}"
        if not isinstance(q, dict):
            errors.append(f"{prefix}: Each question must be a mapping.")
            continue

        try:
            qtype = normalize_question_type(q.get("type"))
        except ValueError as exc:
            errors.append(f"{prefix}: {exc}")
            continue

        included = is_question_included(q)
        if included:
            included_count += 1
            type_counts[qtype] = type_counts.get(qtype, 0) + 1
            pts = float(q.get("points", 0 if qtype == "text_only_question" else 1))
            total_points += pts
        else:
            excluded_count += 1

        stem = str(q.get("stem", "") or q.get("question_text", "")).strip()
        if not stem:
            errors.append(f"{prefix}: Missing 'stem' text.")
        else:
            warnings.extend(lint_math_and_media(stem, f"{prefix}.stem"))

        _check_media_refs(q, prefix)

        if qtype == "multiple_choice_question":
            choices = q.get("choices") or []
            if len(choices) < 2:
                errors.append(f"{prefix} (MCQ): Needs at least 2 choices.")
            ci = q.get("correct_index")
            has_inline_correct = any(isinstance(c, dict) and c.get("correct") for c in choices)
            if ci is None and not has_inline_correct:
                errors.append(f"{prefix} (MCQ): Specify 'correct_index' (0-based) or 'correct: true' on one choice.")
            elif ci is not None and not (0 <= int(ci) < len(choices)):
                errors.append(f"{prefix} (MCQ): correct_index {ci} out of range (0..{len(choices)-1}).")
            for c_idx, ch in enumerate(choices):
                ch_text = ch if isinstance(ch, str) else str(ch.get("text", "") or ch.get("html", ""))
                warnings.extend(lint_math_and_media(ch_text, f"{prefix}.choices[{c_idx}]"))
                if isinstance(ch, dict):
                    _check_media_refs(ch, f"{prefix}.choices[{c_idx}]")

        elif qtype == "true_false_question":
            if "correct" not in q and "correct_answer" not in q:
                errors.append(f"{prefix} (True/False): Specify 'correct: true' or 'correct: false'.")

        elif qtype == "multiple_answers_question":
            choices = q.get("choices") or []
            if len(choices) < 2:
                errors.append(f"{prefix} (Multiple Answers): Needs at least 2 choices.")
            c_indices = q.get("correct_indices")
            has_inline = any(isinstance(c, dict) and c.get("correct") for c in choices)
            if not c_indices and not has_inline:
                errors.append(f"{prefix} (Multiple Answers): Specify 'correct_indices' list or 'correct: true' flags.")
            for c_idx, ch in enumerate(choices):
                ch_text = ch if isinstance(ch, str) else str(ch.get("text", "") or ch.get("html", ""))
                warnings.extend(lint_math_and_media(ch_text, f"{prefix}.choices[{c_idx}]"))
                if isinstance(ch, dict):
                    _check_media_refs(ch, f"{prefix}.choices[{c_idx}]")

        elif qtype == "short_answer_question":
            accepted = q.get("accepted_answers") or q.get("answers") or []
            if not accepted:
                errors.append(f"{prefix} (Short Answer): Specify non-empty 'accepted_answers' list.")

        elif qtype in ("fill_in_multiple_blanks_question", "multiple_dropdowns_question"):
            blanks = q.get("blanks") or {}
            if not isinstance(blanks, dict) or not blanks:
                errors.append(f"{prefix} ({qtype}): Specify a 'blanks' mapping matching [blank_id] tokens in stem.")
            else:
                for b_id in blanks:
                    if f"[{b_id}]" not in stem:
                        warnings.append(f"{prefix}: Blank token '[{b_id}]' not found in stem text.")

        elif qtype == "matching_question":
            matches = q.get("matches") or []
            if len(matches) < 2:
                errors.append(f"{prefix} (Matching): Needs at least 2 prompt/match pairs in 'matches'.")

        elif qtype == "numerical_question":
            ans = q.get("numerical_answers") or q.get("answers") or q.get("answer")
            if ans is None:
                errors.append(f"{prefix} (Numerical): Specify 'answer' (or 'numerical_answers' list with exact/margin or start/end).")

        elif qtype == "calculated_question":
            if not q.get("formulas") or not q.get("variables"):
                errors.append(f"{prefix} (Calculated): Requires 'variables' and 'formulas'.")

        for fb_key in ("feedback", "correct_feedback", "incorrect_feedback"):
            if q.get(fb_key):
                warnings.extend(lint_math_and_media(str(q[fb_key]), f"{prefix}.{fb_key}"))

    if questions and included_count == 0:
        errors.append("At least one question must be toggled ON (included) to push to Canvas.")

    svgs = extract_inline_svgs(quiz_data)
    return {
        "valid": len(errors) == 0,
        "errors": errors,
        "warnings": warnings,
        "inline_svgs": svgs,
        "summary": {
            "title": title,
            "quiz_type": quiz_type,
            "question_count": included_count,
            "total_question_count": len(questions),
            "excluded_count": excluded_count,
            "total_points": round(total_points, 2),
            "time_limit": quiz_data.get("time_limit"),
            "type_counts": type_counts,
            "inline_svg_count": len(svgs),
        },
    }


def _render_block_with_media(
    text: str,
    media_entries: List[Dict[str, str]],
    diagram_svg: Optional[str],
    diagram_alt: Optional[str],
    base_dir: Path,
    upload_fn: Optional[Callable[[Path, str], str]],
    rasterized_assets: Optional[Dict[str, bytes]],
    upload_bytes_fn: Optional[Callable[[str, bytes, str], str]],
    asset_url_prefix: Optional[str] = None,
    wrap_paragraphs: bool = True,
) -> str:
    """Render text + optional images/audio/video/attachments/SVG diagram into Canvas-safe HTML."""
    parts: List[str] = []
    if text:
        parts.append(
            format_text_to_canvas_html(
                text,
                base_dir=base_dir,
                upload_fn=upload_fn,
                rasterized_assets=rasterized_assets,
                upload_bytes_fn=upload_bytes_fn,
                asset_url_prefix=asset_url_prefix,
                wrap_paragraphs=wrap_paragraphs,
            )
        )

    for entry in media_entries:
        path_ref = entry["path"]
        kind = entry["kind"]
        alt = entry["alt"] or Path(path_ref).name
        parts.append(
            format_text_to_canvas_html(
                f"{{{{{kind}:{path_ref}|{alt}}}}}",
                base_dir=base_dir,
                upload_fn=upload_fn,
                rasterized_assets=rasterized_assets,
                upload_bytes_fn=upload_bytes_fn,
                asset_url_prefix=asset_url_prefix,
                wrap_paragraphs=False,
            )
        )

    if diagram_svg and "<svg" in diagram_svg.lower():
        key = svg_asset_key(diagram_svg)
        alt = diagram_alt or "Diagram"
        if rasterized_assets and key in rasterized_assets:
            parts.append(
                format_text_to_canvas_html(
                    f"{{{{image:{key}|{alt}}}}}",
                    base_dir=base_dir,
                    upload_fn=upload_fn,
                    rasterized_assets=rasterized_assets,
                    upload_bytes_fn=upload_bytes_fn,
                    asset_url_prefix=asset_url_prefix,
                    wrap_paragraphs=False,
                )
            )
        else:
            parts.append(f'<div class="diagram-svg-preview">{diagram_svg.strip()}</div>')

    return "".join(parts)


def _build_choice_payload(
    choice: Any,
    weight: int,
    base_dir: Path,
    upload_fn: Optional[Callable[[Path, str], str]],
    rasterized_assets: Optional[Dict[str, bytes]],
    upload_bytes_fn: Optional[Callable[[str, bytes, str], str]],
    asset_url_prefix: Optional[str] = None,
) -> Dict[str, Any]:
    """Build a Canvas answer dict, using answer_html whenever math/HTML/media appear."""
    if isinstance(choice, dict):
        raw_text = str(choice.get("html") or choice.get("text") or "").strip()
        media_entries = _extract_media_entries(choice)
        diagram_alt = choice.get("diagram_alt") or choice.get("alt")
        diagram_svg = choice.get("diagram_svg")
        comment = str(choice.get("feedback") or choice.get("comment") or "").strip()
    else:
        raw_text = str(choice).strip()
        media_entries = []
        diagram_alt = None
        diagram_svg = None
        comment = ""

    rendered_html = _render_block_with_media(
        raw_text,
        media_entries=media_entries,
        diagram_svg=diagram_svg,
        diagram_alt=diagram_alt,
        base_dir=base_dir,
        upload_fn=upload_fn,
        rasterized_assets=rasterized_assets,
        upload_bytes_fn=upload_bytes_fn,
        asset_url_prefix=asset_url_prefix,
        wrap_paragraphs=False,
    )

    ans: Dict[str, Any] = {"answer_weight": weight}
    if contains_rich_html_or_math(rendered_html) or media_entries or diagram_svg:
        ans["answer_html"] = rendered_html
        ans["answer_text"] = strip_html_for_plain_fallback(rendered_html)
    else:
        ans["answer_text"] = html.unescape(rendered_html)

    if comment:
        comment_html = format_text_to_canvas_html(
            comment,
            base_dir=base_dir,
            upload_fn=upload_fn,
            rasterized_assets=rasterized_assets,
            upload_bytes_fn=upload_bytes_fn,
            asset_url_prefix=asset_url_prefix,
            wrap_paragraphs=False,
        )
        ans["answer_comment_html"] = comment_html

    return ans


def build_canvas_quiz_payload(
    quiz_data: Dict[str, Any],
    access_code: Optional[str] = None,
    seb_download_url: Optional[str] = None,
    seb_filename: Optional[str] = None,
    base_dir: Optional[Path] = None,
    upload_fn: Optional[Callable[[Path, str], str]] = None,
    asset_url_prefix: Optional[str] = None,
) -> Dict[str, Any]:
    """Build the `quiz` dict for POST /api/v1/courses/:course_id/quizzes."""
    base_dir = base_dir or Path(".")
    desc_parts: List[str] = []

    if seb_download_url:
        desc_parts.append(
            '<div style="padding:12px 16px; border:1px solid #1d4ed8; '
            'background:#eff6ff; border-radius:6px; margin-bottom:14px;">'
            "<strong>Safe Exam Browser Required:</strong> Before starting, launch "
            f'<a href="{html.escape(seb_download_url)}">{html.escape(seb_filename or "course_exam.seb")}</a> '
            "and sign in to Canvas inside Safe Exam Browser."
            "</div>"
        )

    raw_desc = str(quiz_data.get("description", "")).strip()
    if raw_desc:
        desc_parts.append(
            format_text_to_canvas_html(
                raw_desc,
                base_dir=base_dir,
                upload_fn=upload_fn,
                asset_url_prefix=asset_url_prefix,
            )
        )

    payload: Dict[str, Any] = {
        "title": str(quiz_data["title"]).strip(),
        "description": "".join(desc_parts),
        "quiz_type": str(quiz_data.get("quiz_type", "assignment")),
        "published": False,
        "shuffle_answers": bool(quiz_data.get("shuffle_answers", True)),
        "show_correct_answers": bool(quiz_data.get("show_correct_answers", False)),
        "one_question_at_a_time": bool(quiz_data.get("one_question_at_a_time", False)),
        "cant_go_back": bool(quiz_data.get("cant_go_back", False)),
        "allowed_attempts": int(quiz_data.get("allowed_attempts", 1)),
    }

    if quiz_data.get("time_limit") is not None:
        payload["time_limit"] = int(quiz_data["time_limit"])
    if quiz_data.get("hide_results"):
        payload["hide_results"] = str(quiz_data["hide_results"])
    if quiz_data.get("scoring_policy"):
        payload["scoring_policy"] = str(quiz_data["scoring_policy"])
    if quiz_data.get("assignment_group_id"):
        payload["assignment_group_id"] = int(quiz_data["assignment_group_id"])
    if access_code:
        payload["access_code"] = access_code

    return payload


def build_canvas_question_payload(
    q: Dict[str, Any],
    index: int,
    base_dir: Path,
    upload_fn: Optional[Callable[[Path, str], str]] = None,
    rasterized_assets: Optional[Dict[str, bytes]] = None,
    upload_bytes_fn: Optional[Callable[[str, bytes, str], str]] = None,
    asset_url_prefix: Optional[str] = None,
) -> Dict[str, Any]:
    """Serialize one YAML question into a Canvas Classic Quizzes API question payload."""
    qtype = normalize_question_type(q.get("type"))
    points = float(q.get("points", 0 if qtype == "text_only_question" else 1))
    name = str(q.get("name") or q.get("id") or f"Question {index}").strip()

    stem_raw = str(q.get("stem") or q.get("question_text") or "").strip()
    question_html = _render_block_with_media(
        stem_raw,
        media_entries=_extract_media_entries(q),
        diagram_svg=q.get("diagram_svg"),
        diagram_alt=q.get("diagram_alt") or q.get("image_alt"),
        base_dir=base_dir,
        upload_fn=upload_fn,
        rasterized_assets=rasterized_assets,
        upload_bytes_fn=upload_bytes_fn,
        asset_url_prefix=asset_url_prefix,
        wrap_paragraphs=True,
    )

    payload: Dict[str, Any] = {
        "question_name": name,
        "question_type": qtype,
        "question_text": question_html,
        "points_possible": points,
        "position": index,
    }

    for yaml_key, canvas_key in (
        ("feedback", "neutral_comments_html"),
        ("correct_feedback", "correct_comments_html"),
        ("incorrect_feedback", "incorrect_comments_html"),
    ):
        if q.get(yaml_key):
            payload[canvas_key] = format_text_to_canvas_html(
                str(q[yaml_key]),
                base_dir=base_dir,
                upload_fn=upload_fn,
                rasterized_assets=rasterized_assets,
                upload_bytes_fn=upload_bytes_fn,
                asset_url_prefix=asset_url_prefix,
                wrap_paragraphs=False,
            )

    answers: List[Dict[str, Any]] = []

    if qtype == "multiple_choice_question":
        choices = q.get("choices") or []
        correct_idx = q.get("correct_index")
        for ci, ch in enumerate(choices):
            is_correct = (
                (isinstance(ch, dict) and bool(ch.get("correct")))
                or (correct_idx is not None and ci == int(correct_idx))
            )
            answers.append(
                _build_choice_payload(
                    ch,
                    100 if is_correct else 0,
                    base_dir,
                    upload_fn,
                    rasterized_assets,
                    upload_bytes_fn,
                    asset_url_prefix=asset_url_prefix,
                )
            )

    elif qtype == "true_false_question":
        is_true = bool(q.get("correct", q.get("correct_answer", True)))
        answers = [
            {"answer_text": "True", "answer_weight": 100 if is_true else 0},
            {"answer_text": "False", "answer_weight": 0 if is_true else 100},
        ]

    elif qtype == "multiple_answers_question":
        choices = q.get("choices") or []
        correct_set = set(int(i) for i in (q.get("correct_indices") or []))
        for ci, ch in enumerate(choices):
            is_correct = (
                (isinstance(ch, dict) and bool(ch.get("correct")))
                or (ci in correct_set)
            )
            answers.append(
                _build_choice_payload(
                    ch,
                    100 if is_correct else 0,
                    base_dir,
                    upload_fn,
                    rasterized_assets,
                    upload_bytes_fn,
                    asset_url_prefix=asset_url_prefix,
                )
            )

    elif qtype == "short_answer_question":
        for item in q.get("accepted_answers") or q.get("answers") or []:
            text = item["text"] if isinstance(item, dict) else str(item)
            answers.append({"answer_text": str(text).strip(), "answer_weight": 100})

    elif qtype == "fill_in_multiple_blanks_question":
        blanks = q.get("blanks") or {}
        for blank_id, accepted_list in blanks.items():
            for item in accepted_list:
                answers.append(
                    {
                        "blank_id": str(blank_id),
                        "answer_text": str(item).strip(),
                        "answer_weight": 100,
                    }
                )

    elif qtype == "multiple_dropdowns_question":
        blanks = q.get("blanks") or {}
        for blank_id, options in blanks.items():
            for opt in options:
                if isinstance(opt, dict):
                    text = str(opt.get("text", "")).strip()
                    weight = 100 if opt.get("correct") else 0
                else:
                    text = str(opt).strip()
                    weight = 0
                answers.append(
                    {
                        "blank_id": str(blank_id),
                        "answer_text": text,
                        "answer_weight": weight,
                    }
                )

    elif qtype == "matching_question":
        for pair in q.get("matches") or []:
            left = str(pair.get("left") or pair.get("prompt") or "").strip()
            right = str(pair.get("right") or pair.get("match") or "").strip()
            answers.append(
                {
                    "answer_match_left": left,
                    "answer_match_right": right,
                    "answer_weight": 100,
                }
            )
        distractors = q.get("distractors") or []
        if distractors:
            payload["matching_answer_incorrect_matches"] = "\n".join(
                str(d).strip() for d in distractors
            )

    elif qtype == "numerical_question":
        raw_ans = q.get("numerical_answers") or q.get("answers")
        if raw_ans is None and "answer" in q:
            raw_ans = [q["answer"]]
        for entry in raw_ans or []:
            if isinstance(entry, (int, float)):
                answers.append(
                    {
                        "numerical_answer_type": "exact_answer",
                        "answer_exact": float(entry),
                        "answer_error_margin": float(q.get("margin", 0.0)),
                        "answer_weight": 100,
                    }
                )
            elif isinstance(entry, dict):
                if "start" in entry and "end" in entry:
                    answers.append(
                        {
                            "numerical_answer_type": "range_answer",
                            "answer_range_start": float(entry["start"]),
                            "answer_range_end": float(entry["end"]),
                            "answer_weight": 100,
                        }
                    )
                elif "precision" in entry:
                    answers.append(
                        {
                            "numerical_answer_type": "precision_answer",
                            "answer_approximate": float(entry.get("value", entry.get("exact", 0))),
                            "answer_precision": int(entry["precision"]),
                            "answer_weight": 100,
                        }
                    )
                else:
                    answers.append(
                        {
                            "numerical_answer_type": "exact_answer",
                            "answer_exact": float(entry.get("exact", entry.get("value", 0))),
                            "answer_error_margin": float(entry.get("margin", q.get("margin", 0.0))),
                            "answer_weight": 100,
                        }
                    )

    elif qtype == "calculated_question":
        payload["variables"] = q.get("variables", [])
        payload["formulas"] = [
            {"formula": f} if isinstance(f, str) else f
            for f in (q.get("formulas") or [])
        ]
        if "formula_decimal_places" in q:
            payload["formula_decimal_places"] = int(q["formula_decimal_places"])
        if "answer_tolerance" in q:
            payload["answer_tolerance"] = str(q["answer_tolerance"])

    if answers:
        payload["answers"] = answers

    return payload
