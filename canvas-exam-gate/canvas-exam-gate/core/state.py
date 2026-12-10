"""Local quiz lifecycle state manager (.state/<slug>.json) and 4-digit access-code generator."""

from __future__ import annotations

import json
import re
import secrets
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from .config import STATE_DIR, ensure_dirs


def slugify(name: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", name.strip().lower()).strip("_")
    return slug or "quiz"


def generate_four_digit_code(exclude: Optional[str] = None) -> str:
    """Generate a random 4-digit numeric access code (1000-9999), distinct from `exclude`."""
    for _ in range(32):
        code = str(secrets.randbelow(9000) + 1000)
        if code != (exclude or "").strip():
            return code
    return str(secrets.randbelow(9000) + 1000)


def generate_classroom_code(exclude: Optional[str] = None) -> str:
    """Generate a 4-digit numeric classroom access code (e.g., '4827')."""
    return generate_four_digit_code(exclude=exclude)


def generate_seal_code(exclude: Optional[str] = None) -> str:
    """Generate a fresh 4-digit numeric code when rotating/sealing the exam (usable for latecomers)."""
    return generate_four_digit_code(exclude=exclude)


def state_path_for(slug: str, state_dir: Path = STATE_DIR) -> Path:
    return state_dir / f"{slugify(slug)}.json"


def load_state(slug: str, state_dir: Path = STATE_DIR) -> Optional[Dict[str, Any]]:
    path = state_path_for(slug, state_dir)
    if not path.exists():
        return None
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def save_state(slug: str, data: Dict[str, Any], state_dir: Path = STATE_DIR) -> Path:
    ensure_dirs()
    state_dir.mkdir(parents=True, exist_ok=True)
    data["slug"] = slugify(slug)
    data["updated_at"] = datetime.now(timezone.utc).isoformat()
    path = state_path_for(slug, state_dir)
    tmp = path.with_suffix(".json.tmp")
    with tmp.open("w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    tmp.replace(path)
    return path


def list_states(course_id: Optional[int] = None, state_dir: Path = STATE_DIR) -> List[Dict[str, Any]]:
    ensure_dirs()
    if not state_dir.exists():
        return []
    records: List[Dict[str, Any]] = []
    for path in sorted(state_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            with path.open("r", encoding="utf-8") as f:
                rec = json.load(f)
            if course_id is not None and rec.get("course_id") != course_id:
                continue
            records.append(rec)
        except Exception:  # noqa: BLE001
            continue
    return records
