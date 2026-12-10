"""Shared high-level exam lifecycle actions used by both CLI and Web UI."""

from __future__ import annotations

import io
import shutil
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import yaml

from .canvas_api import CanvasClient
from .config import APP_ROOT, AppConfig, QUIZZES_DIR
from .quiz_schema import (
    build_canvas_question_payload,
    build_canvas_quiz_payload,
    is_question_included,
    parse_quiz_yaml,
    validate_quiz_data,
)
from .seb_builder import generate_seb_bytes
from .state import (
    generate_classroom_code,
    generate_seal_code,
    load_state,
    save_state,
    slugify,
)


class _SafeLiteralDumper(yaml.SafeDumper):
    """YAML dumper that uses literal block scalars (|-) for multiline or LaTeX strings."""


def _str_representer(dumper: yaml.SafeDumper, data: str) -> yaml.ScalarNode:
    if "\n" in data or "\\" in data or "<svg" in data.lower():
        return dumper.represent_scalar("tag:yaml.org,2002:str", data, style="|")
    return dumper.represent_scalar("tag:yaml.org,2002:str", data)


_SafeLiteralDumper.add_representer(str, _str_representer)


def dump_quiz_yaml(quiz_data: Dict[str, Any]) -> str:
    """Serialize structured quiz data to clean, Canvas-safe YAML (preserving backslashes)."""
    return yaml.dump(
        quiz_data,
        Dumper=_SafeLiteralDumper,
        sort_keys=False,
        allow_unicode=True,
        width=110,
    )


def build_export_zip_bytes(bundle_dir: Path, yaml_text: str) -> bytes:
    """Package updated quiz.yaml + all sibling media assets in bundle_dir into a .zip."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("quiz.yaml", yaml_text.encode("utf-8"))
        if bundle_dir.exists() and bundle_dir.is_dir():
            for path in sorted(bundle_dir.rglob("*")):
                if not path.is_file():
                    continue
                rel = path.relative_to(bundle_dir)
                if rel.as_posix().lower() in ("quiz.yaml", "quiz.yml"):
                    continue
                zf.writestr(rel.as_posix(), path.read_bytes())
    return buf.getvalue()


def build_quiz_seb_filename(course_label: str, quiz_title: str, quiz_slug: str = "") -> str:
    """Build a student-friendly .seb filename combining course and quiz names."""
    course_part = slugify(course_label) if course_label and course_label.strip() else ""
    quiz_part = slugify(quiz_slug or quiz_title or "quiz")
    if course_part and course_part != "quiz":
        stem = f"{course_part}_{quiz_part}"
    else:
        stem = quiz_part
    return f"{stem[:80].rstrip('_')}.seb"


def make_client(cfg: AppConfig) -> CanvasClient:
    if not cfg.is_configured():
        raise RuntimeError(
            "Canvas URL and API token are not configured yet. Complete First-Time Setup first."
        )
    return CanvasClient(cfg.normalized_base_url(), cfg.canvas_api_token)


def unpack_quiz_zip(zip_bytes: bytes, fallback_name: str = "quiz_bundle", target_root: Path = QUIZZES_DIR) -> Dict[str, Any]:
    """Safely unpack a .zip quiz bundle (quiz.yaml + assets/*) into quizzes/<slug>/."""
    with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
        members = [
            m for m in zf.infolist()
            if not m.is_dir()
            and not m.filename.startswith("__MACOSX/")
            and not Path(m.filename).name.startswith("._")
        ]
        if not members:
            raise ValueError("The uploaded .zip archive is empty.")

        top_parts = {Path(m.filename).parts[0] for m in members if len(Path(m.filename).parts) > 1}
        has_single_wrapper = (
            len(top_parts) == 1
            and all(len(Path(m.filename).parts) > 1 for m in members)
        )

        normalized_entries: List[tuple[zipfile.ZipInfo, Path]] = []
        for m in members:
            parts = Path(m.filename).parts
            rel_parts = parts[1:] if has_single_wrapper else parts
            if not rel_parts or any(p in ("..", "") for p in rel_parts):
                raise ValueError(f"Unsafe path in zip archive: {m.filename}")
            rel_path = Path(*rel_parts)
            if rel_path.is_absolute():
                raise ValueError(f"Absolute path not allowed in zip archive: {m.filename}")
            normalized_entries.append((m, rel_path))

        yaml_entry = None
        for m, rel in normalized_entries:
            if len(rel.parts) == 1 and rel.name.lower() in ("quiz.yaml", "quiz.yml"):
                yaml_entry = (m, rel)
                break
        if yaml_entry is None:
            yaml_candidates = [
                (m, rel) for m, rel in normalized_entries
                if rel.suffix.lower() in (".yaml", ".yml")
            ]
            yaml_candidates.sort(key=lambda pair: (len(pair[1].parts), pair[1].as_posix()))
            if not yaml_candidates:
                raise ValueError("No .yaml or .yml quiz file found inside the .zip bundle.")
            yaml_entry = yaml_candidates[0]

        yaml_text = zf.read(yaml_entry[0]).decode("utf-8")
        parsed = parse_quiz_yaml(yaml_text)
        bundle_slug = slugify(parsed.get("slug") or Path(fallback_name).stem or parsed.get("title", "quiz"))

        bundle_dir = (target_root / bundle_slug).resolve()
        target_root.mkdir(parents=True, exist_ok=True)
        if bundle_dir.exists():
            shutil.rmtree(bundle_dir)
        bundle_dir.mkdir(parents=True, exist_ok=True)

        yaml_parent = yaml_entry[1].parent
        assets: List[str] = []
        for m, rel in normalized_entries:
            try:
                rebased = rel.relative_to(yaml_parent) if yaml_parent != Path(".") else rel
            except ValueError:
                rebased = rel
            dest = (bundle_dir / rebased).resolve()
            dest.relative_to(bundle_dir)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(zf.read(m))
            if rebased.suffix.lower() not in (".yaml", ".yml"):
                assets.append(rebased.as_posix())

        canonical_yaml = bundle_dir / "quiz.yaml"
        if not canonical_yaml.exists():
            canonical_yaml.write_text(yaml_text, encoding="utf-8")

    return {
        "slug": bundle_slug,
        "bundle_dir": bundle_slug,
        "yaml_text": yaml_text,
        "assets": sorted(assets),
    }


def create_quiz_from_yaml(
    cfg: AppConfig,
    yaml_text: str,
    slug: str,
    base_dir: Optional[Path] = None,
    course_id: Optional[int] = None,
    rasterized_assets: Optional[Dict[str, bytes]] = None,
) -> Dict[str, Any]:
    """Validate YAML, upload referenced media assets, create unpublished Canvas Quiz + questions."""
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

    def _upload_file(path: Path, kind: str = "image") -> str:
        cache_key = f"{kind}:{path.resolve()}"
        if cache_key not in uploaded_cache:
            fobj = client.upload_course_file(cid, path, parent_folder_path=asset_folder)
            fid = int(fobj["id"])
            if kind == "image":
                uploaded_cache[cache_key] = client.file_preview_url(cid, fid)
            else:
                uploaded_cache[cache_key] = client.file_download_url(cid, fid)
        return uploaded_cache[cache_key]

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

    placeholder_code = generate_seal_code()

    # Step 1: Create the unpublished quiz first so we obtain its exact Canvas quiz_id
    initial_payload = build_canvas_quiz_payload(
        quiz_data,
        access_code=placeholder_code,
        seb_download_url=None,
        base_dir=base_dir,
        upload_fn=_upload_file,
    )
    created_quiz = client.create_quiz(cid, initial_payload)
    quiz_id = int(created_quiz["id"])
    assignment_id = created_quiz.get("assignment_id")
    quiz_url = created_quiz.get("html_url") or f"{cfg.normalized_base_url()}/courses/{cid}/quizzes/{quiz_id}"

    # Step 2: Auto-generate (or inject startURL into custom override) <course>_<quiz>.seb pointing straight to this quiz
    course_label = cfg.active_course_code or cfg.active_course_name or f"course_{cid}"
    seb_filename = build_quiz_seb_filename(course_label, quiz_data.get("title", ""), quiz_slug)

    seb_record = cfg.get_course_seb(cid)
    custom_bytes: Optional[bytes] = None
    if seb_record:
        candidate_paths = []
        if seb_record.get("local_path"):
            candidate_paths.append(APP_ROOT / seb_record["local_path"])
        if seb_record.get("file_name"):
            candidate_paths.append(APP_ROOT / "templates" / seb_record["file_name"])
        local_custom = next((p for p in candidate_paths if p.exists() and p.is_file()), None)
        if local_custom is not None:
            custom_bytes = local_custom.read_bytes()

    seb_bytes = generate_seb_bytes(
        start_url=quiz_url,
        quit_password=cfg.seb_quit_password,
        custom_template_bytes=custom_bytes,
    )
    seb_fobj = client.upload_course_file_bytes(
        course_id=cid,
        filename=seb_filename,
        content=seb_bytes,
        content_type="application/octet-stream",
        parent_folder_path="Exam Setup",
    )
    seb_url = client.file_download_url(cid, int(seb_fobj["id"]))

    # Step 3: Update the quiz description with the blue SEB callout linking directly to <course>_<quiz>.seb
    final_payload = build_canvas_quiz_payload(
        quiz_data,
        access_code=placeholder_code,
        seb_download_url=seb_url,
        seb_filename=seb_filename,
        base_dir=base_dir,
        upload_fn=_upload_file,
    )
    client.update_quiz(cid, quiz_id, {"description": final_payload["description"]})

    created_questions: List[Dict[str, Any]] = []
    active_questions = [q for q in quiz_data["questions"] if is_question_included(q)]
    for idx, q in enumerate(active_questions, start=1):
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
        "html_url": quiz_url,
        "seb_filename": seb_filename,
        "seb_download_url": seb_url,
        "preview_url": f"{cfg.normalized_base_url()}/courses/{cid}/quizzes/{quiz_id}/take?preview=1",
        "status": "draft",
        "access_code": placeholder_code,
        "previous_codes": [],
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
    """Publish the quiz with a 4-digit numeric classroom access code."""
    st = load_state(slug)
    if not st:
        raise FileNotFoundError(f"No quiz state found for '{slug}'. Create the quiz first.")

    client = make_client(cfg)
    code = (custom_code or "").strip() or generate_classroom_code(exclude=st.get("access_code"))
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
    """Rotate access_code to a fresh 4-digit code (uninterrupting active students; usable for latecomers)."""
    st = load_state(slug)
    if not st:
        raise FileNotFoundError(f"No quiz state found for '{slug}'.")

    client = make_client(cfg)
    prev_code = st.get("access_code")
    new_code = generate_seal_code(exclude=prev_code)
    cid = int(st["course_id"])
    qid = int(st["quiz_id"])

    client.update_quiz(cid, qid, {"access_code": new_code})

    history = list(st.get("previous_codes") or [])
    if prev_code and prev_code not in history:
        history.append(prev_code)
    st["previous_codes"] = history[-10:]
    st["status"] = "sealed"
    st["access_code"] = new_code
    st["sealed_at"] = datetime.now(timezone.utc).isoformat()
    save_state(slug, st)
    return st


def get_live_status(cfg: AppConfig, slug: str) -> Dict[str, Any]:
    """Poll Canvas for live student headcount (started / in-progress / submitted vs total enrolled).

    IMPORTANT Canvas Classic Quizzes API semantics:
    - `untaken`: student HAS clicked "Take the Quiz" and is actively taking it!
    - `complete` / `pending_review`: student has submitted the quiz.
    - `settings_only` / `preview`: NOT an active student attempt (ignored).
    """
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
    in_progress_users = set()

    for s in submissions:
        uid = s.get("user_id")
        if not uid:
            continue
        wf = str(s.get("workflow_state", "")).lower()
        if wf in ("settings_only", "preview"):
            continue
        # untaken (actively taking), complete, or pending_review all mean the student has started
        started_users.add(uid)
        if wf in ("complete", "pending_review"):
            completed_users.add(uid)
        else:
            in_progress_users.add(uid)

    # Students who started a second attempt after completing an earlier one count as in_progress if latest is untaken
    in_progress_only = started_users - completed_users

    return {
        "state": st,
        "started_count": len(started_users),
        "completed_count": len(completed_users),
        "in_progress_count": len(in_progress_only),
        "total_students": max(total_students, len(started_users)),
        "enrolled_students": total_students,
        "polled_at": datetime.now(timezone.utc).isoformat(),
    }
