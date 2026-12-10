"""FastAPI local web server for Canvas Exam Gate (binds strictly to 127.0.0.1)."""

from __future__ import annotations

import base64
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from core.canvas_api import CanvasAPIError, CanvasClient
from core.config import QUIZZES_DIR, TEMPLATES_DIR, load_config, save_config
from core.ip_detect import detect_public_ip, validate_ip_filter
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
    create_quiz_from_yaml,
    get_live_status,
    make_client,
    open_quiz,
    seal_quiz,
)

STATIC_DIR = Path(__file__).resolve().parent / "static"

app = FastAPI(title="Canvas Exam Gate", version="1.0.0")
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

# In-memory cache of the most recent post-exam report per slug so dry-run & push are instant
_REPORT_CACHE: Dict[str, Dict[str, Any]] = {}


# --- Request Models ---

class SetupRequest(BaseModel):
    canvas_base_url: str
    canvas_api_token: Optional[str] = None


class SelectCourseRequest(BaseModel):
    course_id: int
    course_name: str
    course_code: str = ""


class SaveIpRequest(BaseModel):
    campus_ip_filter: str
    detected_ip: str = ""


class ValidateYamlRequest(BaseModel):
    yaml_text: str
    filename: Optional[str] = None


class CreateQuizRequest(BaseModel):
    yaml_text: str
    slug: Optional[str] = None
    save_yaml_file: bool = True
    use_ip_filter: bool = True
    rasterized_svgs: Dict[str, str] = {}  # key -> base64 PNG data URL


class OpenQuizRequest(BaseModel):
    custom_code: Optional[str] = None


class RegradeRequest(BaseModel):
    drop_question_ids: List[int] = []
    accept_extra_choices: Dict[int, List[str]] = {}
    flat_bonus: float = 0.0
    linear_scale: float = 1.0
    cap_at_max: bool = True
    comment: str = "Post-exam grade adjustment applied via Canvas Exam Gate."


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
    return {"courses": courses, "active_course_id": cfg.active_course_id}


@app.post("/api/courses/select")
def api_select_course(req: SelectCourseRequest) -> Dict[str, Any]:
    cfg = load_config()
    cfg.active_course_id = req.course_id
    cfg.active_course_name = req.course_name
    cfg.active_course_code = req.course_code
    save_config(cfg)
    return {"ok": True, "config": cfg.to_public_dict()}


@app.get("/api/ip/detect")
def api_detect_ip() -> Dict[str, Any]:
    try:
        return detect_public_ip()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post("/api/ip/save")
def api_save_ip(req: SaveIpRequest) -> Dict[str, Any]:
    ok, msg = validate_ip_filter(req.campus_ip_filter)
    if not ok:
        raise HTTPException(status_code=400, detail=msg)
    cfg = load_config()
    cfg.campus_ip_filter = req.campus_ip_filter.strip()
    if req.detected_ip:
        cfg.campus_ip_detected_ip = req.detected_ip
    cfg.campus_ip_updated_at = datetime.now(timezone.utc).isoformat()
    save_config(cfg)
    return {"ok": True, "message": msg, "config": cfg.to_public_dict()}


@app.post("/api/seb/upload")
async def api_upload_seb(file: UploadFile = File(...)) -> Dict[str, Any]:
    cfg = load_config()
    if not cfg.active_course_id:
        raise HTTPException(status_code=400, detail="Select a Canvas course before uploading a .seb file.")
    filename = file.filename or "course_exam.seb"
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded .seb file is empty.")

    # Save local copy in templates/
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
            "download_url": download_url,
            "uploaded_at": datetime.now(timezone.utc).isoformat(),
        },
    )
    save_config(cfg)
    return {"ok": True, "seb": cfg.get_course_seb(), "config": cfg.to_public_dict()}


@app.get("/api/quizzes/local")
def api_list_local_yaml() -> Dict[str, Any]:
    QUIZZES_DIR.mkdir(parents=True, exist_ok=True)
    files = sorted(
        [p.name for p in QUIZZES_DIR.glob("*.yaml")] + [p.name for p in QUIZZES_DIR.glob("*.yml")]
    )
    return {"files": files}


@app.get("/api/quizzes/local/{filename}")
def api_read_local_yaml(filename: str) -> Dict[str, Any]:
    safe_name = Path(filename).name
    path = QUIZZES_DIR / safe_name
    if not path.exists():
        raise HTTPException(status_code=404, detail="YAML file not found.")
    return {"filename": safe_name, "yaml_text": path.read_text(encoding="utf-8")}


@app.post("/api/quizzes/validate")
def api_validate_yaml(req: ValidateYamlRequest) -> Dict[str, Any]:
    try:
        quiz_data = parse_quiz_yaml(req.yaml_text)
    except ValueError as exc:
        return {"valid": False, "errors": [str(exc)], "warnings": [], "preview": [], "inline_svgs": []}

    result = validate_quiz_data(quiz_data, base_dir=QUIZZES_DIR)

    # Build local HTML preview of each question
    preview_questions: List[Dict[str, Any]] = []
    for idx, q in enumerate(quiz_data.get("questions", []), start=1):
        try:
            payload = build_canvas_question_payload(q, index=idx, base_dir=QUIZZES_DIR)
            preview_questions.append(payload)
        except Exception as exc:  # noqa: BLE001
            preview_questions.append(
                {"question_name": f"Q{idx}", "question_type": "error", "question_text": str(exc)}
            )

    result["preview"] = preview_questions
    return result


@app.post("/api/quizzes/create")
def api_create_quiz(req: CreateQuizRequest) -> Dict[str, Any]:
    cfg = load_config()
    try:
        quiz_data = parse_quiz_yaml(req.yaml_text)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    slug = slugify(req.slug or quiz_data.get("slug") or quiz_data.get("title", "quiz"))

    if req.save_yaml_file:
        QUIZZES_DIR.mkdir(parents=True, exist_ok=True)
        (QUIZZES_DIR / f"{slug}.yaml").write_text(req.yaml_text, encoding="utf-8")

    # Decode browser-rasterized SVG PNGs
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
            base_dir=QUIZZES_DIR,
            use_ip_filter=req.use_ip_filter,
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

    diff = compute_regrade_dry_run(
        report=rep,
        drop_question_ids=req.drop_question_ids,
        accept_extra_choices=req.accept_extra_choices,
        flat_bonus=req.flat_bonus,
        linear_scale=req.linear_scale,
        cap_at_max=req.cap_at_max,
    )
    return diff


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
