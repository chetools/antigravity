"""Portable JSON configuration manager for Canvas Exam Gate.

All paths are resolved relative to the application root directory so the entire
folder can live on a USB drive and move between machines without breaking.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field, asdict
from pathlib import Path
from typing import Any, Dict, List, Optional

APP_ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = APP_ROOT / "config.json"
STATE_DIR = APP_ROOT / ".state"
QUIZZES_DIR = APP_ROOT / "quizzes"
TEMPLATES_DIR = APP_ROOT / "templates"


@dataclass
class AppConfig:
    canvas_base_url: str = ""
    canvas_api_token: str = ""
    user_id: Optional[int] = None
    user_name: str = ""
    active_course_id: Optional[int] = None
    active_course_name: str = ""
    active_course_code: str = ""
    # Saved shortlist of courses the instructor actively teaches/grades
    pinned_courses: List[Dict[str, Any]] = field(default_factory=list)
    seb_local_path: str = "templates/default_exam_template.seb"
    seb_quit_password: str = ""
    course_seb_files: Dict[str, Dict[str, Any]] = field(default_factory=dict)
    default_time_limit_minutes: int = 15
    default_shuffle_answers: bool = True

    def is_configured(self) -> bool:
        return bool(self.canvas_base_url.strip() and self.canvas_api_token.strip())

    def normalized_base_url(self) -> str:
        url = self.canvas_base_url.strip().rstrip("/")
        if url and not url.startswith(("http://", "https://")):
            url = "https://" + url
        return url

    def seb_start_url(self, course_id: Optional[int] = None) -> str:
        cid = course_id or self.active_course_id
        base = self.normalized_base_url()
        if not base or not cid:
            return ""
        return f"{base}/courses/{cid}/quizzes"

    def get_course_seb(self, course_id: Optional[int] = None) -> Optional[Dict[str, Any]]:
        cid = str(course_id or self.active_course_id or "")
        return self.course_seb_files.get(cid)

    def set_course_seb(self, course_id: int, record: Dict[str, Any]) -> None:
        self.course_seb_files[str(course_id)] = record

    def clear_course_seb(self, course_id: Optional[int] = None) -> None:
        cid = str(course_id or self.active_course_id or "")
        self.course_seb_files.pop(cid, None)

    def to_public_dict(self) -> Dict[str, Any]:
        """Return config safe for UI display (masks API token)."""
        data = asdict(self)
        token = data.get("canvas_api_token", "")
        if token:
            data["canvas_api_token_masked"] = (
                token[:4] + "…" + token[-4:] if len(token) > 10 else "••••"
            )
            data["has_token"] = True
        else:
            data["canvas_api_token_masked"] = ""
            data["has_token"] = False
        data.pop("canvas_api_token", None)
        data["seb_start_url"] = self.seb_start_url()
        data["has_seb_quit_password"] = bool((self.seb_quit_password or "").strip())
        data["seb_mode"] = "custom" if self.get_course_seb() else "auto"
        return data


def ensure_dirs() -> None:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    QUIZZES_DIR.mkdir(parents=True, exist_ok=True)
    TEMPLATES_DIR.mkdir(parents=True, exist_ok=True)


def load_config(config_path: Path = CONFIG_PATH) -> AppConfig:
    """Load config from config.json, ignoring deprecated keys safely."""
    ensure_dirs()
    data: Dict[str, Any] = {}
    if config_path.exists():
        with config_path.open("r", encoding="utf-8") as f:
            raw = json.load(f)
            if isinstance(raw, dict):
                data = raw

    if not data.get("canvas_base_url") and os.getenv("CANVAS_BASE_URL"):
        data["canvas_base_url"] = os.environ["CANVAS_BASE_URL"]
    if not data.get("canvas_api_token") and os.getenv("CANVAS_API_TOKEN"):
        data["canvas_api_token"] = os.environ["CANVAS_API_TOKEN"]
    if not data.get("active_course_id") and os.getenv("COURSE_ID"):
        try:
            data["active_course_id"] = int(os.environ["COURSE_ID"])
        except ValueError:
            pass

    valid_fields = {f.name for f in AppConfig.__dataclass_fields__.values()}
    filtered = {k: v for k, v in data.items() if k in valid_fields}
    return AppConfig(**filtered)


def save_config(cfg: AppConfig, config_path: Path = CONFIG_PATH) -> Path:
    """Persist config atomically to config.json with restrictive permissions."""
    ensure_dirs()
    cfg.canvas_base_url = cfg.normalized_base_url()
    tmp_path = config_path.with_suffix(".json.tmp")
    with tmp_path.open("w", encoding="utf-8") as f:
        json.dump(asdict(cfg), f, indent=2)
    tmp_path.replace(config_path)
    try:
        os.chmod(config_path, 0o600)
    except OSError:
        pass
    return config_path
