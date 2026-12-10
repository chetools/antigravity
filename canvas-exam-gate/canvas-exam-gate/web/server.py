"""FastAPI local web server for Canvas Exam Gate (binds strictly to 127.0.0.1)."""

from __future__ import annotations

import base64
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from core.canvas_api import CanvasAPIError, CanvasClient
from core.config import QUIZZES_DIR, TEMPLATES_DIR, load_config, save_config
from core.quiz_schema import (
    build_canvas_question_payload,
    parse_quiz_yaml,
    validate_quiz_data,
)
from core.regrade import (
    apply_regrade_to_canvas,
    build_post_exam_report,
    compute_regrade_dry_run,
)
from core.state import list_states, load_state, slugify
from core.workflow import (
    build_export_zip_bytes,
    create_quiz_from_yaml,
    dump_quiz_yaml,
    get_live_status,
    make_client,
    open_quiz,
    seal_quiz,
    unpack_quiz_zip,
)

STATIC_DIR = Path(__file__).resolve().parent / "static"

app = FastAPI(title="Canvas Exam Gate", version="1.3.0")
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

_REPORT_CACHE: Dict[str, Dict[str, Any]] = {}


# --- Request Models ---

class SetupRequest(BaseModel):
    canvas_base_url: str
    canvas_api_token: Optional[str] = None


class SelectCourseRequest(BaseModel):
    course_id: int
    course_name: str
    course_code: str = ""


class SebSettingsRequest(BaseModel):
    quit_password: Optional[str] = None
    clear_custom_seb: bool = False


class PinnedCoursesRequest(BaseModel):
    courses: List[Dict[str, Any]]


class ValidateYamlRequest(BaseModel):
    yaml_text: str
    filename: Optional[str] = None
    bundle_dir: Optional[str] = None


class SerializeQuizRequest(BaseModel):
    quiz_data: Dict[str, Any]
    slug: Optional[str] = None
    bundle_dir: Optional[str] = None
    save_to_disk: bool = False


class ExportQuizRequest(BaseModel):
    yaml_text: str
    slug: Optional[str] = None
    bundle_dir: Optional[str] = None


class CreateQuizRequest(BaseModel):
    yaml_text: str
    slug: Optional[str] = None
    bundle_dir: Optional[str] = None
    save_yaml_file: bool = True
    rasterized_svgs: Dict[str, str] = {}


class OpenQuizRequest(BaseModel):
    custom_code: Optional[str] = None


class RegradeRequest(BaseModel):
    drop_question_ids: List[int] = []
    accept_extra_choices: Dict[int, List[str]] = {}
    flat_bonus: float = 0.0
    linear_scale: float = 1.0
    cap_at_max: bool = True
    comment: str = "Post-exam grade adjustment applied via Canvas Exam Gate."


def _resolve_quiz_base_dir(bundle_dir: Optional[str]) -> tuple[Path, Optional[str]]:
    if not bundle_dir:
        return QUIZZES_DIR, "/api/quizzes/asset/_root"
    safe_slug = Path(bundle_dir).name
    target = (QUIZZES_DIR / safe_slug).resolve()
    try:
        target.relative_to(QUIZZES_DIR.resolve())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid bundle directory.") from exc
    if target.exists() and target.is_dir():
        return target, f"/api/quizzes/asset/{safe_slug}"
    return QUIZZES_DIR, "/api/quizzes/asset/_root"


# --- Routes ---

@app.get("/")
def serve_index() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/api/config")
def api_get_config() -> Dict[str, Any]:
    cfg = load_config()
    return {
        "configured": cfg.is_configured(),
        "config": cfg.to_public_dict(),
    }


@app.post("/api/setup")
def api_setup(req: SetupRequest) -> Dict[str, Any]:
    cfg = load_config()
    token = (req.canvas_api_token or "").strip() or cfg.canvas_api_token
    base_url = req.canvas_base_url.strip()
    if not base_url or not token:
        raise HTTPException(status_code=400, detail="Canvas URL and API token are required.")

    try:
        client = CanvasClient(base_url, token)
        me = client.get_self()
        courses = client.list_instructor_or_grader_courses()
    except CanvasAPIError as exc:
        raise HTTPException(status_code=400, detail=f"Canvas authentication failed: {exc}") from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"Connection error: {exc}") from exc

    cfg.canvas_base_url = client.base_url
    cfg.canvas_api_token = token
    cfg.user_id = me.get("id")
    cfg.user_name = me.get("name", "")
    save_config(cfg)

    return {
        "ok": True,
        "user": {"id": me.get("id"), "name": me.get("name")},
        "courses": courses,
        "config": cfg.to_public_dict(),
    }


@app.get("/api/courses")
def api_list_courses() -> Dict[str, Any]:
    cfg = load_config()
    try:
        client = make_client(cfg)
        courses = client.list_instructor_or_grader_courses()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {
        "courses": courses,
        "pinned_courses": cfg.pinned_courses,
        "active_course_id": cfg.active_course_id,
    }


@app.post("/api/courses/pinned")
def api_save_pinned_courses(req: PinnedCoursesRequest) -> Dict[str, Any]:
    cfg = load_config()
    cleaned: List[Dict[str, Any]] = []
    seen_ids = set()
    for c in req.courses:
        cid = c.get("id")
        if cid is None or cid in seen_ids:
            continue
        seen_ids.add(int(cid))
        cleaned.append(
            {
                "id": int(cid),
                "name": str(c.get("name", f"Course {cid}")),
                "course_code": str(c.get("course_code", "")),
                "term": str(c.get("term", "")),
                "roles": c.get("roles") or [],
            }
        )
    cfg.pinned_courses = cleaned
    if cleaned and cfg.active_course_id not in seen_ids:
        first = cleaned[0]
        cfg.active_course_id = first["id"]
        cfg.active_course_name = first["name"]
        cfg.active_course_code = first["course_code"]
    save_config(cfg)
    return {"ok": True, "config": cfg.to_public_dict()}


@app.post("/api/courses/select")
def api_select_course(req: SelectCourseRequest) -> Dict[str, Any]:
    cfg = load_config()
    cfg.active_course_id = req.course_id
    cfg.active_course_name = req.course_name
    cfg.active_course_code = req.course_code
    save_config(cfg)
    return {"ok": True, "config": cfg.to_public_dict()}


@app.post("/api/seb/settings")
def api_seb_settings(req: SebSettingsRequest) -> Dict[str, Any]:
    cfg = load_config()
    if req.quit_password is not None:
        cfg.seb_quit_password = req.quit_password.strip()
    if req.clear_custom_seb and cfg.active_course_id:
        cfg.clear_course_seb(int(cfg.active_course_id))
    save_config(cfg)
    return {"ok": True, "config": cfg.to_public_dict()}


@app.post("/api/seb/upload")
async def api_upload_seb(file: UploadFile = File(...)) -> Dict[str, Any]:
    cfg = load_config()
    if not cfg.active_course_id:
        raise HTTPException(status_code=400, detail="Select a Canvas course before uploading a .seb file.")
    filename = file.filename or "course_exam.seb"
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded .seb file is empty.")

    TEMPLATES_DIR.mkdir(parents=True, exist_ok=True)
    local_target = TEMPLATES_DIR / filename
    local_target.write_bytes(content)

    try:
        client = make_client(cfg)
        fobj = client.upload_course_file_bytes(
            course_id=int(cfg.active_course_id),
            filename=filename,
            content=content,
            content_type="application/octet-stream",
            parent_folder_path="Exam Setup",
        )
        file_id = int(fobj["id"])
        download_url = client.file_download_url(int(cfg.active_course_id), file_id)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"Canvas SEB upload failed: {exc}") from exc

    cfg.seb_local_path = f"templates/{filename}"
    cfg.set_course_seb(
        int(cfg.active_course_id),
        {
            "file_id": file_id,
            "file_name": filename,
            "local_path": f"templates/{filename}",
            "download_url": download_url,
            "uploaded_at": datetime.now(timezone.utc).isoformat(),
        },
    )
    save_config(cfg)
    return {"ok": True, "seb": cfg.get_course_seb(), "config": cfg.to_public_dict()}


@app.get("/api/quizzes/local")
def api_list_local_yaml() -> Dict[str, Any]:
    QUIZZES_DIR.mkdir(parents=True, exist_ok=True)
    items: List[Dict[str, Any]] = []
    for p in sorted(list(QUIZZES_DIR.glob("*.yaml")) + list(QUIZZES_DIR.glob("*.yml"))):
        items.append({"id": p.name, "label": p.name, "is_bundle": False})
    for sub in sorted(QUIZZES_DIR.iterdir()):
        if sub.is_dir() and ((sub / "quiz.yaml").exists() or (sub / "quiz.yml").exists()):
            items.append({"id": f"bundle:{sub.name}", "label": f"{sub.name} (bundle)", "is_bundle": True})
    return {"files": [i["id"] for i in items], "items": items}


@app.get("/api/quizzes/local/{item_id}")
def api_read_local_yaml(item_id: str) -> Dict[str, Any]:
    if item_id.startswith("bundle:"):
        slug = Path(item_id.split(":", 1)[1]).name
        bdir = (QUIZZES_DIR / slug).resolve()
        yaml_file = bdir / "quiz.yaml"
        if not yaml_file.exists():
            yaml_file = bdir / "quiz.yml"
        if not yaml_file.exists():
            raise HTTPException(status_code=404, detail="Bundle quiz.yaml not found.")
        assets = sorted(
            p.relative_to(bdir).as_posix()
            for p in bdir.rglob("*")
            if p.is_file() and p.suffix.lower() not in (".yaml", ".yml")
        )
        return {
            "filename": yaml_file.name,
            "slug": slug,
            "bundle_dir": slug,
            "yaml_text": yaml_file.read_text(encoding="utf-8"),
            "assets": assets,
        }

    safe_name = Path(item_id).name
    path = QUIZZES_DIR / safe_name
    if not path.exists():
        raise HTTPException(status_code=404, detail="YAML file not found.")
    return {
        "filename": safe_name,
        "slug": path.stem,
        "bundle_dir": None,
        "yaml_text": path.read_text(encoding="utf-8"),
        "assets": [],
    }


@app.post("/api/quizzes/import-zip")
async def api_import_zip(file: UploadFile = File(...)) -> Dict[str, Any]:
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded .zip bundle is empty.")
    try:
        unpacked = unpack_quiz_zip(content, fallback_name=file.filename or "quiz_bundle")
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"Could not import .zip bundle: {exc}") from exc
    return unpacked


@app.get("/api/quizzes/asset/{bundle_slug}/{asset_path:path}")
def api_serve_bundle_asset(bundle_slug: str, asset_path: str) -> FileResponse:
    base_dir = QUIZZES_DIR.resolve() if bundle_slug == "_root" else (QUIZZES_DIR / Path(bundle_slug).name).resolve()
    try:
        base_dir.relative_to(QUIZZES_DIR.resolve())
    except ValueError as exc:
        raise HTTPException(status_code=403, detail="Forbidden asset path.") from exc
    target = (base_dir / asset_path).resolve()
    try:
        target.relative_to(base_dir)
    except ValueError as exc:
        raise HTTPException(status_code=403, detail="Forbidden asset path.") from exc
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Asset not found.")
    return FileResponse(str(target))


def _build_validation_with_preview(quiz_data: Dict[str, Any], bundle_dir: Optional[str]) -> Dict[str, Any]:
    base_dir, asset_prefix = _resolve_quiz_base_dir(bundle_dir)
    result = validate_quiz_data(quiz_data, base_dir=base_dir)

    preview_questions: List[Dict[str, Any]] = []
    for idx, q in enumerate(quiz_data.get("questions", []), start=1):
        try:
            payload = build_canvas_question_payload(
                q,
                index=idx,
                base_dir=base_dir,
                asset_url_prefix=asset_prefix,
            )
            preview_questions.append(payload)
        except Exception as exc:  # noqa: BLE001
            preview_questions.append(
                {"question_name": f"Q{idx}", "question_type": "error", "question_text": str(exc)}
            )

    result["preview"] = preview_questions
    result["parsed"] = quiz_data
    return result


@app.post("/api/quizzes/validate")
def api_validate_yaml(req: ValidateYamlRequest) -> Dict[str, Any]:
    try:
        quiz_data = parse_quiz_yaml(req.yaml_text)
    except ValueError as exc:
        return {
            "valid": False,
            "errors": [str(exc)],
            "warnings": [],
            "preview": [],
            "inline_svgs": [],
            "parsed": None,
        }
    return _build_validation_with_preview(quiz_data, req.bundle_dir)


@app.post("/api/quizzes/serialize")
def api_serialize_quiz(req: SerializeQuizRequest) -> Dict[str, Any]:
    """Convert visually edited quiz_data back to Canvas-safe YAML, optionally saving to disk."""
    yaml_text = dump_quiz_yaml(req.quiz_data)
    saved_path: Optional[str] = None

    if req.save_to_disk:
        slug = slugify(req.slug or req.quiz_data.get("slug") or req.quiz_data.get("title", "quiz"))
        base_dir, _ = _resolve_quiz_base_dir(req.bundle_dir)
        if req.bundle_dir and base_dir != QUIZZES_DIR:
            out_file = base_dir / "quiz.yaml"
            out_file.write_text(yaml_text, encoding="utf-8")
            saved_path = f"quizzes/{req.bundle_dir}/quiz.yaml"
        else:
            QUIZZES_DIR.mkdir(parents=True, exist_ok=True)
            out_file = QUIZZES_DIR / f"{slug}.yaml"
            out_file.write_text(yaml_text, encoding="utf-8")
            saved_path = f"quizzes/{slug}.yaml"

    result = _build_validation_with_preview(req.quiz_data, req.bundle_dir)
    result["yaml_text"] = yaml_text
    result["saved_path"] = saved_path
    return result


@app.post("/api/quizzes/export")
def api_export_quiz(req: ExportQuizRequest) -> Response:
    """Download the edited quiz as a .zip bundle (when assets exist) or standalone .yaml."""
    try:
        parsed = parse_quiz_yaml(req.yaml_text)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    slug = slugify(req.slug or parsed.get("slug") or parsed.get("title", "quiz"))
    base_dir, _ = _resolve_quiz_base_dir(req.bundle_dir)

    if req.bundle_dir and base_dir != QUIZZES_DIR:
        zip_bytes = build_export_zip_bytes(base_dir, req.yaml_text)
        return Response(
            content=zip_bytes,
            media_type="application/zip",
            headers={"Content-Disposition": f'attachment; filename="{slug}.zip"'},
        )

    return Response(
        content=req.yaml_text.encode("utf-8"),
        media_type="application/x-yaml",
        headers={"Content-Disposition": f'attachment; filename="{slug}.yaml"'},
    )


@app.post("/api/quizzes/create")
def api_create_quiz(req: CreateQuizRequest) -> Dict[str, Any]:
    cfg = load_config()
    try:
        quiz_data = parse_quiz_yaml(req.yaml_text)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    slug = slugify(req.slug or quiz_data.get("slug") or quiz_data.get("title", "quiz"))
    base_dir, _ = _resolve_quiz_base_dir(req.bundle_dir)

    if req.save_yaml_file:
        if req.bundle_dir and base_dir != QUIZZES_DIR:
            (base_dir / "quiz.yaml").write_text(req.yaml_text, encoding="utf-8")
        else:
            QUIZZES_DIR.mkdir(parents=True, exist_ok=True)
            (QUIZZES_DIR / f"{slug}.yaml").write_text(req.yaml_text, encoding="utf-8")

    rasterized: Dict[str, bytes] = {}
    for key, data_url in (req.rasterized_svgs or {}).items():
        if "," in data_url:
            _, b64 = data_url.split(",", 1)
        else:
            b64 = data_url
        try:
            rasterized[key] = base64.b64decode(b64)
        except Exception:  # noqa: BLE001
            continue

    try:
        res = create_quiz_from_yaml(
            cfg=cfg,
            yaml_text=req.yaml_text,
            slug=slug,
            base_dir=base_dir,
            rasterized_assets=rasterized,
        )
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return res


@app.get("/api/states")
def api_list_states() -> Dict[str, Any]:
    cfg = load_config()
    return {
        "states": list_states(course_id=cfg.active_course_id),
        "all_states": list_states(),
    }


@app.post("/api/quizzes/{slug}/open")
def api_open_quiz(slug: str, req: OpenQuizRequest) -> Dict[str, Any]:
    cfg = load_config()
    try:
        st = open_quiz(cfg, slug, custom_code=req.custom_code)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"state": st}


@app.post("/api/quizzes/{slug}/seal")
def api_seal_quiz(slug: str) -> Dict[str, Any]:
    cfg = load_config()
    try:
        st = seal_quiz(cfg, slug)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"state": st}


@app.get("/api/quizzes/{slug}/live")
def api_live_status(slug: str) -> Dict[str, Any]:
    cfg = load_config()
    try:
        return get_live_status(cfg, slug)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/quizzes/{slug}/report")
def api_quiz_report(slug: str) -> Dict[str, Any]:
    cfg = load_config()
    st = load_state(slug)
    if not st:
        raise HTTPException(status_code=404, detail=f"Quiz state '{slug}' not found.")
    try:
        client = make_client(cfg)
        rep = build_post_exam_report(client, int(st["course_id"]), int(st["quiz_id"]))
        _REPORT_CACHE[slug] = rep
        return rep
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/quizzes/{slug}/regrade/dry-run")
def api_regrade_dry_run(slug: str, req: RegradeRequest) -> Dict[str, Any]:
    rep = _REPORT_CACHE.get(slug)
    if not rep:
        cfg = load_config()
        st = load_state(slug)
        if not st:
            raise HTTPException(status_code=404, detail=f"Quiz state '{slug}' not found.")
        client = make_client(cfg)
        rep = build_post_exam_report(client, int(st["course_id"]), int(st["quiz_id"]))
        _REPORT_CACHE[slug] = rep

    return compute_regrade_dry_run(
        report=rep,
        drop_question_ids=req.drop_question_ids,
        accept_extra_choices=req.accept_extra_choices,
        flat_bonus=req.flat_bonus,
        linear_scale=req.linear_scale,
        cap_at_max=req.cap_at_max,
    )


@app.post("/api/quizzes/{slug}/regrade/apply")
def api_regrade_apply(slug: str, req: RegradeRequest) -> Dict[str, Any]:
    cfg = load_config()
    st = load_state(slug)
    if not st:
        raise HTTPException(status_code=404, detail=f"Quiz state '{slug}' not found.")
    rep = _REPORT_CACHE.get(slug)
    if not rep:
        client = make_client(cfg)
        rep = build_post_exam_report(client, int(st["course_id"]), int(st["quiz_id"]))
        _REPORT_CACHE[slug] = rep

    assignment_id = rep.get("assignment_id") or st.get("assignment_id")
    if not assignment_id:
        raise HTTPException(
            status_code=400,
            detail="This quiz has no Canvas assignment_id (practice/ungraded quiz cannot push to Gradebook).",
        )

    diff = compute_regrade_dry_run(
        report=rep,
        drop_question_ids=req.drop_question_ids,
        accept_extra_choices=req.accept_extra_choices,
        flat_bonus=req.flat_bonus,
        linear_scale=req.linear_scale,
        cap_at_max=req.cap_at_max,
    )
    client = make_client(cfg)
    result = apply_regrade_to_canvas(
        client=client,
        course_id=int(st["course_id"]),
        assignment_id=int(assignment_id),
        dry_run_result=diff,
        comment=req.comment,
    )
    return {"applied": result, "diff": diff}
