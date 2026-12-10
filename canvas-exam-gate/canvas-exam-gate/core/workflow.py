"""Shared high-level exam lifecycle actions used by both CLI and Web UI."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from .canvas_api import CanvasClient
from .config import AppConfig, QUIZZES_DIR
from .quiz_schema import (
    build_canvas_question_payload,
    build_canvas_quiz_payload,
    parse_quiz_yaml,
    validate_quiz_data,
)
from .state import (
    generate_classroom_code,
    generate_seal_code,
    load_state,
    save_state,
    slugify,
)


def make_client(cfg: AppConfig) -> CanvasClient:
    if not cfg.is_configured():
        raise RuntimeError(
            "Canvas URL and API token are not configured yet. Complete First-Time Setup first."
        )
    return CanvasClient(cfg.normalized_base_url(), cfg.canvas_api_token)


def create_quiz_from_yaml(
    cfg: AppConfig,
    yaml_text: str,
    slug: str,
    base_dir: Optional[Path] = None,
    course_id: Optional[int] = None,
    use_ip_filter: bool = True,
    rasterized_assets: Optional[Dict[str, bytes]] = None,
) -> Dict[str, Any]:
    """Validate YAML, upload referenced images/diagrams, create unpublished Canvas Quiz + questions."""
    cid = course_id or cfg.active_course_id
    if not cid:
        raise RuntimeError("No active Canvas course selected.")

    base_dir = base_dir or QUIZZES_DIR
    quiz_data = parse_quiz_yaml(yaml_text)
    validation = validate_quiz_data(quiz_data, base_dir=base_dir)
    if not validation["valid"]:
        raise ValueError("Quiz validation failed:\n- " + "\n- ".join(validation["errors"]))

    client = make_client(cfg)
    quiz_slug = slugify(slug or quiz_data.get("slug") or quiz_data["title"])
    asset_folder = f"exam_gate_assets/{quiz_slug}"

    uploaded_cache: Dict[str, str] = {}

    def _upload_file(path: Path) -> str:
        key = str(path.resolve())
        if key not in uploaded_cache:
            fobj = client.upload_course_file(cid, path, parent_folder_path=asset_folder)
            uploaded_cache[key] = client.file_preview_url(cid, int(fobj["id"]))
        return uploaded_cache[key]

    def _upload_bytes(filename: str, content: bytes, content_type: str) -> str:
        if filename not in uploaded_cache:
            fobj = client.upload_course_file_bytes(
                cid,
                filename=filename,
                content=content,
                content_type=content_type,
                parent_folder_path=asset_folder,
            )
            uploaded_cache[filename] = client.file_preview_url(cid, int(fobj["id"]))
        return uploaded_cache[filename]

    ip_filter = cfg.campus_ip_filter.strip() if (use_ip_filter and cfg.campus_ip_filter) else None
    seb_record = cfg.get_course_seb(cid)
    seb_url = seb_record.get("download_url") if seb_record else None
    placeholder_code = generate_seal_code()

    quiz_payload = build_canvas_quiz_payload(
        quiz_data,
        ip_filter=ip_filter,
        access_code=placeholder_code,
        seb_download_url=seb_url,
        base_dir=base_dir,
    )
    created_quiz = client.create_quiz(cid, quiz_payload)
    quiz_id = int(created_quiz["id"])
    assignment_id = created_quiz.get("assignment_id")

    created_questions: List[Dict[str, Any]] = []
    for idx, q in enumerate(quiz_data["questions"], start=1):
        q_payload = build_canvas_question_payload(
            q,
            index=idx,
            base_dir=base_dir,
            upload_fn=_upload_file,
            rasterized_assets=rasterized_assets,
            upload_bytes_fn=_upload_bytes,
        )
        cq = client.create_quiz_question(cid, quiz_id, q_payload)
        created_questions.append({"id": cq.get("id"), "name": cq.get("question_name")})

    state_record: Dict[str, Any] = {
        "slug": quiz_slug,
        "title": created_quiz.get("title", quiz_data["title"]),
        "course_id": cid,
        "quiz_id": quiz_id,
        "assignment_id": assignment_id,
        "html_url": created_quiz.get("html_url", f"{cfg.normalized_base_url()}/courses/{cid}/quizzes/{quiz_id}"),
        "preview_url": f"{cfg.normalized_base_url()}/courses/{cid}/quizzes/{quiz_id}/take?preview=1",
        "status": "draft",
        "access_code": placeholder_code,
        "ip_filter": ip_filter or "",
        "question_count": len(created_questions),
        "points_possible": validation["summary"]["total_points"],
        "created_at": datetime.now(timezone.utc).isoformat(),
        "opened_at": None,
        "sealed_at": None,
    }
    save_state(quiz_slug, state_record)
    return {
        "state": state_record,
        "warnings": validation["warnings"],
        "uploaded_assets_count": len(uploaded_cache),
    }


def open_quiz(
    cfg: AppConfig,
    slug: str,
    custom_code: Optional[str] = None,
) -> Dict[str, Any]:
    """Publish the quiz with a human-friendly classroom access code."""
    st = load_state(slug)
    if not st:
        raise FileNotFoundError(f"No quiz state found for '{slug}'. Create the quiz first.")

    client = make_client(cfg)
    code = (custom_code or "").strip() or generate_classroom_code()
    cid = int(st["course_id"])
    qid = int(st["quiz_id"])

    updated = client.update_quiz(
        cid,
        qid,
        {
            "published": True,
            "access_code": code,
        },
    )

    st["status"] = "open"
    st["access_code"] = code
    st["opened_at"] = datetime.now(timezone.utc).isoformat()
    if updated.get("assignment_id"):
        st["assignment_id"] = updated["assignment_id"]
    save_state(slug, st)
    return st


def seal_quiz(cfg: AppConfig, slug: str) -> Dict[str, Any]:
    """Rotate access_code to a random 16-char hex string without interrupting active students."""
    st = load_state(slug)
    if not st:
        raise FileNotFoundError(f"No quiz state found for '{slug}'.")

    client = make_client(cfg)
    seal_code = generate_seal_code()
    cid = int(st["course_id"])
    qid = int(st["quiz_id"])

    client.update_quiz(cid, qid, {"access_code": seal_code})

    st["status"] = "sealed"
    st["access_code"] = seal_code
    st["sealed_at"] = datetime.now(timezone.utc).isoformat()
    save_state(slug, st)
    return st


def get_live_status(cfg: AppConfig, slug: str) -> Dict[str, Any]:
    """Poll Canvas for live student headcount (started / submitted vs total enrolled)."""
    st = load_state(slug)
    if not st:
        raise FileNotFoundError(f"No quiz state found for '{slug}'.")

    client = make_client(cfg)
    cid = int(st["course_id"])
    qid = int(st["quiz_id"])

    submissions = client.list_quiz_submissions(cid, qid)
    total_students = client.count_active_students(cid)

    started_users = set()
    completed_users = set()
    for s in submissions:
        uid = s.get("user_id")
        if not uid:
            continue
        wf = str(s.get("workflow_state", "")).lower()
        if wf in ("untaken", "preview"):
            continue
        started_users.add(uid)
        if wf in ("complete", "pending_review"):
            completed_users.add(uid)

    return {
        "state": st,
        "started_count": len(started_users),
        "completed_count": len(completed_users),
        "in_progress_count": len(started_users - completed_users),
        "total_students": total_students,
        "polled_at": datetime.now(timezone.utc).isoformat(),
    }
