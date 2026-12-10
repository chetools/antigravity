"""Automatic Safe Exam Browser (.seb) configuration generator.

Uses Python's built-in plistlib to generate course-and-quiz-specific unencrypted
.seb XML plist files from `templates/default_exam_template.seb`, pointing
`startURL` directly to the Canvas quiz URL with no Admin Password required.
"""

from __future__ import annotations

import gzip
import hashlib
import plistlib
from pathlib import Path
from typing import Any, Dict, Optional

from .config import TEMPLATES_DIR

DEFAULT_SEB_TEMPLATE_PATH = TEMPLATES_DIR / "default_exam_template.seb"


def sha256_seb_password(password: str) -> str:
    """Return SEB's expected uppercase SHA-256 hex digest for a password."""
    clean = (password or "").strip()
    if not clean:
        return ""
    return hashlib.sha256(clean.encode("utf-8")).hexdigest().upper()


def try_parse_unencrypted_seb(seb_bytes: bytes) -> Optional[Dict[str, Any]]:
    """Parse an unencrypted XML or plnd-wrapped .seb file into a plist dict.

    Returns None if the .seb file is encrypted (pwcc/pswd/pkhs) or invalid.
    """
    data = seb_bytes
    try:
        if data[:2] == b"\x1f\x8b":
            data = gzip.decompress(data)
        if data[:4] in (b"pswd", b"pwcc", b"pkhs"):
            return None
        if data[:4] == b"plnd":
            data = data[4:]
            if data[:2] == b"\x1f\x8b":
                data = gzip.decompress(data)
        parsed = plistlib.loads(data)
        return parsed if isinstance(parsed, dict) else None
    except Exception:  # noqa: BLE001
        return None


def _minimal_fallback_plist() -> Dict[str, Any]:
    """Minimal safe SEB plist fallback if default_exam_template.seb is missing."""
    return {
        "sebConfigPurpose": 0,
        "startURL": "",
        "hashedAdminPassword": "",
        "hashedQuitPassword": "",
        "allowQuit": True,
        "ignoreExitKeys": True,
        "allowSwitchToApplications": False,
        "allowPreferencesWindow": False,
        "URLFilterEnable": False,
        "enableURLFilter": False,
        "allowDownloads": True,
        "allowFind": True,
        "allowScreenSharing": False,
        "allowDisplayMirroring": False,
        "allowedDisplaysMaxNumber": 1,
        "allowVirtualMachine": False,
        "enablePrivateClipboard": True,
        "createNewDesktop": True,
        "showTaskBar": True,
        "showReloadButton": True,
        "browserWindowAllowReload": True,
        "examSessionClearCookiesOnStart": False,
        "examSessionClearCookiesOnEnd": False,
        "sendBrowserExamKey": False,
    }


def generate_seb_bytes(
    start_url: str,
    quit_password: str = "",
    custom_template_bytes: Optional[bytes] = None,
    template_path: Optional[Path] = None,
) -> bytes:
    """Generate a ready-to-download .seb XML plist targeting `start_url`.

    - If `custom_template_bytes` is provided and encrypted, returns it as-is.
    - If `custom_template_bytes` is unencrypted, injects `startURL` into it.
    - Otherwise loads `templates/default_exam_template.seb`, sets `startURL`,
      keeps `hashedAdminPassword` empty, and applies optional `quit_password`.
    """
    if custom_template_bytes is not None:
        parsed_custom = try_parse_unencrypted_seb(custom_template_bytes)
        if parsed_custom is None:
            # Encrypted custom .seb override — pass through unmodified
            return custom_template_bytes
        pl = dict(parsed_custom)
        pl["startURL"] = start_url
        if quit_password.strip():
            pl["hashedQuitPassword"] = sha256_seb_password(quit_password)
        return plistlib.dumps(pl, fmt=plistlib.FMT_XML, sort_keys=True)

    tpath = template_path or DEFAULT_SEB_TEMPLATE_PATH
    pl: Optional[Dict[str, Any]] = None
    if tpath.exists() and tpath.is_file():
        pl = try_parse_unencrypted_seb(tpath.read_bytes())
    if pl is None:
        pl = _minimal_fallback_plist()

    pl["startURL"] = start_url
    pl["sebConfigPurpose"] = 0
    pl["hashedAdminPassword"] = ""
    pl["hashedQuitPassword"] = sha256_seb_password(quit_password)
    pl["allowQuit"] = True
    pl["allowPreferencesWindow"] = False
    pl["URLFilterEnable"] = False
    pl["enableURLFilter"] = False

    return plistlib.dumps(pl, fmt=plistlib.FMT_XML, sort_keys=True)
