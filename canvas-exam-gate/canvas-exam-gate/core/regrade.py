"""Post-exam audit, item analysis, and dry-run regrading/curving engine."""

from __future__ import annotations

import csv
import io
import statistics
from typing import Any, Dict, List, Optional

from .canvas_api import CanvasClient


def parse_student_analysis_csv(csv_text: str) -> Dict[str, Any]:
    """Parse Canvas's student_analysis CSV to extract per-question responses & accuracy."""
    if not csv_text or not csv_text.strip():
        return {"students": {}, "question_columns": []}

    reader = csv.DictReader(io.StringIO(csv_text))
    headers = reader.fieldnames or []

    # Canvas student_analysis question columns start with "<question_id>: <question_text>"
    q_cols: List[Dict[str, Any]] = []
    for h in headers:
        if ":" in h:
            prefix, rest = h.split(":", 1)
            if prefix.strip().isdigit():
                q_cols.append(
                    {
                        "column": h,
                        "question_id": int(prefix.strip()),
                        "label": rest.strip()[:120],
                    }
                )

    students: Dict[int, Dict[str, Any]] = {}
    for row in reader:
        raw_id = row.get("id") or row.get("user_id") or ""
        if not str(raw_id).strip().isdigit():
            continue
        uid = int(str(raw_id).strip())
        responses: Dict[int, Dict[str, Any]] = {}
        for idx, qc in enumerate(q_cols):
            col_name = qc["column"]
            # In Canvas student_analysis CSV, the column immediately after a question
            # is the numeric score awarded for that question (often header is the max points).
            col_pos = headers.index(col_name)
            score_val: Optional[float] = None
            if col_pos + 1 < len(headers):
                next_col = headers[col_pos + 1]
                try:
                    score_val = float(row.get(next_col, ""))
                except (ValueError, TypeError):
                    score_val = None
            responses[qc["question_id"]] = {
                "response": (row.get(col_name) or "").strip(),
                "score": score_val,
            }
        students[uid] = {
            "name": row.get("name", f"User {uid}"),
            "sis_id": row.get("sis_id", ""),
            "responses": responses,
        }

    return {"students": students, "question_columns": q_cols}


def build_post_exam_report(
    client: CanvasClient,
    course_id: int,
    quiz_id: int,
    low_accuracy_threshold: float = 0.5,
) -> Dict[str, Any]:
    """Build a complete post-exam audit report with graceful fallback for Quiz Log Auditing."""
    quiz = client.get_quiz(course_id, quiz_id)
    questions = client.list_quiz_questions(course_id, quiz_id)
    submissions = client.list_quiz_submissions(course_id, quiz_id)
    students_map = client.get_course_students(course_id)

    # Attempt student_analysis CSV for question-level response breakdown
    csv_text = client.fetch_student_analysis_csv(course_id, quiz_id)
    analysis = parse_student_analysis_csv(csv_text) if csv_text else {"students": {}, "question_columns": []}

    # Check Quiz Submission Events (page_blurred) with graceful 403/404 fallback
    events_available = True
    events_notice: Optional[str] = None
    blur_flags: List[Dict[str, Any]] = []

    student_rows: List[Dict[str, Any]] = []
    scores: List[float] = []

    for sub in submissions:
        uid = int(sub.get("user_id", 0))
        user_info = sub.get("_user") or students_map.get(uid) or {}
        name = user_info.get("name") or f"User {uid}"
        score = sub.get("kept_score")
        if score is None:
            score = sub.get("score")
        if score is not None:
            scores.append(float(score))

        blur_count = 0
        if events_available and sub.get("id"):
            ok, events, err = client.get_quiz_submission_events(
                course_id, quiz_id, int(sub["id"]), attempt=sub.get("attempt")
            )
            if not ok:
                events_available = False
                events_notice = err
            else:
                blur_events = [e for e in events if e.get("event_type") == "page_blurred"]
                blur_count = len(blur_events)
                if blur_count > 0:
                    blur_flags.append(
                        {
                            "user_id": uid,
                            "name": name,
                            "blur_count": blur_count,
                            "started_at": sub.get("started_at"),
                            "finished_at": sub.get("finished_at"),
                        }
                    )

        student_rows.append(
            {
                "user_id": uid,
                "name": name,
                "workflow_state": sub.get("workflow_state"),
                "score": float(score) if score is not None else None,
                "points_possible": float(sub.get("quiz_points_possible") or quiz.get("points_possible") or 0),
                "started_at": sub.get("started_at"),
                "finished_at": sub.get("finished_at"),
                "time_spent": sub.get("time_spent"),
                "blur_count": blur_count if events_available else None,
                "responses": (analysis["students"].get(uid) or {}).get("responses", {}),
            }
        )

    # Item analysis per question
    item_analysis: List[Dict[str, Any]] = []
    for q in questions:
        qid = int(q["id"])
        pts = float(q.get("points_possible") or 0)
        attempts_count = 0
        full_credit_count = 0
        choice_counts: Dict[str, int] = {}

        for uid, sdata in analysis["students"].items():
            qresp = sdata["responses"].get(qid)
            if not qresp:
                continue
            attempts_count += 1
            resp_text = qresp.get("response") or "(blank)"
            choice_counts[resp_text] = choice_counts.get(resp_text, 0) + 1
            if pts > 0 and qresp.get("score") is not None and float(qresp["score"]) >= pts - 1e-6:
                full_credit_count += 1

        accuracy = (full_credit_count / attempts_count) if attempts_count > 0 else None
        item_analysis.append(
            {
                "question_id": qid,
                "question_name": q.get("question_name", f"Q{qid}"),
                "question_type": q.get("question_type", ""),
                "points_possible": pts,
                "attempts": attempts_count,
                "accuracy": round(accuracy, 4) if accuracy is not None else None,
                "flagged_low_accuracy": (accuracy is not None and accuracy < low_accuracy_threshold),
                "choice_counts": choice_counts,
                "answers": q.get("answers") or [],
            }
        )

    stats = {
        "submission_count": len(student_rows),
        "points_possible": float(quiz.get("points_possible") or 0),
        "mean": round(statistics.mean(scores), 2) if scores else None,
        "median": round(statistics.median(scores), 2) if scores else None,
        "min": round(min(scores), 2) if scores else None,
        "max": round(max(scores), 2) if scores else None,
    }

    return {
        "quiz_id": quiz_id,
        "assignment_id": quiz.get("assignment_id"),
        "title": quiz.get("title", ""),
        "stats": stats,
        "events_available": events_available,
        "events_notice": events_notice,
        "blur_flags": blur_flags,
        "item_analysis": item_analysis,
        "students": student_rows,
    }


def compute_regrade_dry_run(
    report: Dict[str, Any],
    drop_question_ids: Optional[List[int]] = None,
    accept_extra_choices: Optional[Dict[int, List[str]]] = None,
    flat_bonus: float = 0.0,
    linear_scale: float = 1.0,
    cap_at_max: bool = True,
) -> Dict[str, Any]:
    """Compute a dry-run Gradebook diff table without modifying Canvas.

    Supported operations (combinable):
    - drop_question_ids: grant full points for any student who missed these questions.
    - accept_extra_choices: {question_id: ["Choice text", ...]} — grant full question
      points to any student whose recorded response matches an accepted choice.
    - linear_scale / flat_bonus: new_score = adjusted * linear_scale + flat_bonus.
    - cap_at_max: clamp final score to [0, points_possible].
    """
    drop_ids = set(int(q) for q in (drop_question_ids or []))
    extra_map = {
        int(qid): {c.strip().lower() for c in choices if c.strip()}
        for qid, choices in (accept_extra_choices or {}).items()
    }

    q_points: Dict[int, float] = {
        int(item["question_id"]): float(item["points_possible"])
        for item in report.get("item_analysis", [])
    }
    max_pts = float(report.get("stats", {}).get("points_possible") or 0)

    diffs: List[Dict[str, Any]] = []
    before_scores: List[float] = []
    after_scores: List[float] = []

    for stu in report.get("students", []):
        orig = stu.get("score")
        if orig is None:
            continue
        orig_f = float(orig)
        adjusted = orig_f
        reasons: List[str] = []
        responses = stu.get("responses") or {}

        # 1. Drop questions (award missing points on dropped questions)
        for qid in drop_ids:
            pts = q_points.get(qid, 0.0)
            qresp = responses.get(qid) or responses.get(str(qid))
            earned = float(qresp["score"]) if (qresp and qresp.get("score") is not None) else 0.0
            if earned < pts:
                gain = pts - earned
                adjusted += gain
                reasons.append(f"Dropped Q{qid} (+{gain:.2f})")

        # 2. Accept additional choice as correct
        for qid, accepted_texts in extra_map.items():
            if qid in drop_ids:
                continue
            pts = q_points.get(qid, 0.0)
            qresp = responses.get(qid) or responses.get(str(qid))
            if not qresp:
                continue
            resp_str = str(qresp.get("response", "")).strip().lower()
            earned = float(qresp["score"]) if qresp.get("score") is not None else 0.0
            if resp_str in accepted_texts and earned < pts:
                gain = pts - earned
                adjusted += gain
                reasons.append(f"Accepted choice on Q{qid} (+{gain:.2f})")

        # 3. Linear scale & flat bonus
        if abs(linear_scale - 1.0) > 1e-9 or abs(flat_bonus) > 1e-9:
            adjusted = adjusted * linear_scale + flat_bonus
            reasons.append(f"Curve ({linear_scale}x + {flat_bonus:+.2f})")

        if cap_at_max and max_pts > 0:
            adjusted = min(adjusted, max_pts)
        adjusted = max(0.0, round(adjusted, 2))
        delta = round(adjusted - orig_f, 2)

        before_scores.append(orig_f)
        after_scores.append(adjusted)
        diffs.append(
            {
                "user_id": stu["user_id"],
                "name": stu["name"],
                "original_score": round(orig_f, 2),
                "new_score": adjusted,
                "delta": delta,
                "changed": abs(delta) > 1e-6,
                "reasons": reasons,
            }
        )

    return {
        "rows": diffs,
        "changed_count": sum(1 for r in diffs if r["changed"]),
        "before_mean": round(statistics.mean(before_scores), 2) if before_scores else None,
        "after_mean": round(statistics.mean(after_scores), 2) if after_scores else None,
        "before_median": round(statistics.median(before_scores), 2) if before_scores else None,
        "after_median": round(statistics.median(after_scores), 2) if after_scores else None,
    }


def apply_regrade_to_canvas(
    client: CanvasClient,
    course_id: int,
    assignment_id: int,
    dry_run_result: Dict[str, Any],
    comment: str = "Post-exam grade adjustment applied via Canvas Exam Gate.",
) -> Dict[str, Any]:
    """Push changed scores from a dry-run diff to the Canvas Gradebook."""
    updated = 0
    errors: List[Dict[str, Any]] = []
    for row in dry_run_result.get("rows", []):
        if not row.get("changed"):
            continue
        try:
            client.update_gradebook_score(
                course_id=course_id,
                assignment_id=assignment_id,
                user_id=int(row["user_id"]),
                posted_grade=float(row["new_score"]),
                comment=comment,
            )
            updated += 1
        except Exception as exc:  # noqa: BLE001
            errors.append({"user_id": row["user_id"], "name": row["name"], "error": str(exc)})
    return {"updated_count": updated, "errors": errors}
