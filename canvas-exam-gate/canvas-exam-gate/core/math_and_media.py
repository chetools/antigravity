"""Canvas-safe LaTeX equation handling and multimedia (image/audio/video/file) embedding.

Canvas Classic Quizzes has several well-known quirks:
1. Raw `$...$` and `$$...$$` are NOT rendered by MathJax in Classic Quizzes;
   equations MUST use `\\(...\\)` (inline) and `\\[...\\]` (display).
2. Canvas's HTML sanitizer strips unescaped `<` and `>` inside LaTeX expressions
   (treating `<y` as a broken HTML tag). Inside math delimiters, `<` must be
   converted to `\\lt ` and `>` to `\\gt `.
3. Canvas's HTML sanitizer strips raw inline `<svg>` tags in Classic Quizzes.
   Diagrams must be uploaded to Canvas Files as PNG/JPG/WebP images and embedded
   via `<img src="/courses/{course_id}/files/{file_id}/preview" ... />`.
4. Rich HTML (equations, images, audio, video, or links) inside answer choices
   MUST be placed in `answer_html` (in addition to a plain-text fallback in
   `answer_text`).
"""

from __future__ import annotations

import base64
import hashlib
import html
import re
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple
from urllib.parse import quote

# Matches \( ... \) and \[ ... \] across newlines
_INLINE_MATH_RE = re.compile(r"\\\((.+?)\\\)", re.DOTALL)
_DISPLAY_MATH_RE = re.compile(r"\\\[(.+?)\\\]", re.DOTALL)

# Standalone currency like $50, $1,250.00 (followed by space, comma, period, semicolon, or end)
_CURRENCY_RE = re.compile(r"(?<!\\)\$\d[\d,]*(?:\.\d+)?(?=\s*(?:[,;.)!?]|$|\s[a-zA-Z]))")

# Matches accidental raw $$...$$ or $...$ (ignoring escaped \$)
_RAW_DISPLAY_DOLLAR_RE = re.compile(r"(?<!\\)\$\$(.+?)(?<!\\)\$\$", re.DOTALL)
_RAW_INLINE_DOLLAR_RE = re.compile(
    r"(?<!\\)\$(?!\s)([^$\n]+?)(?<!\s)(?<!\\)\$"
)

# Matches Markdown image syntax ![alt](path)
_MD_IMAGE_RE = re.compile(r"!\[([^\]]*)\]\(([^)]+)\)")

# Matches explicit {{image|diagram|media|audio|video|file:path|alt}} placeholders
_PLACEHOLDER_MEDIA_RE = re.compile(
    r"\{\{\s*(image|diagram|media|audio|video|file)\s*:\s*([^}|]+?)(?:\|([^}]*))?\s*\}\}",
    re.IGNORECASE,
)

# Matches raw <svg ...>...</svg>
_RAW_SVG_RE = re.compile(r"<svg\b[^>]*>.*?</svg>", re.DOTALL | re.IGNORECASE)

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"}
AUDIO_EXTS = {".mp3", ".wav", ".m4a", ".ogg", ".flac"}
VIDEO_EXTS = {".mp4", ".webm", ".mov", ".m4v"}


def classify_media_kind(ref: str, explicit_kind: Optional[str] = None) -> str:
    """Classify a media file path into 'image', 'audio', 'video', or 'file'."""
    if explicit_kind:
        k = explicit_kind.strip().lower()
        if k in ("image", "diagram"):
            return "image"
        if k in ("audio", "video", "file"):
            return k
    ext = Path(ref.split("?", 1)[0]).suffix.lower()
    if ext in IMAGE_EXTS:
        return "image"
    if ext in AUDIO_EXTS:
        return "audio"
    if ext in VIDEO_EXTS:
        return "video"
    return "file"


def _sanitize_latex_body(latex: str) -> str:
    """Make LaTeX body safe for Canvas Classic Quizzes HTML sanitization."""
    s = latex
    s = s.replace("<=", r"\le ").replace(">=", r"\ge ")
    s = re.sub(r"(?<!\\)<", r"\\lt ", s)
    s = re.sub(r"(?<!\\)>", r"\\gt ", s)
    return s


def convert_raw_dollar_math(text: str) -> Tuple[str, int]:
    """Convert raw $$...$$ and $...$ math to Canvas-safe \\[...\\] and \\(...\\).

    Protects standalone currency tokens like `$50` so they do not pair with math `$`.
    """
    count = 0
    currency_tokens: List[str] = []

    def _protect_currency(m: re.Match) -> str:
        idx = len(currency_tokens)
        currency_tokens.append(m.group(0))
        return f"@@CURR_{idx}@@"

    def _rep_display(m: re.Match) -> str:
        nonlocal count
        count += 1
        body = _sanitize_latex_body(m.group(1).strip())
        return rf"\[{body}\]"

    def _rep_inline(m: re.Match) -> str:
        nonlocal count
        inner = m.group(1)
        count += 1
        body = _sanitize_latex_body(inner.strip())
        return rf"\({body}\)"

    out = _RAW_DISPLAY_DOLLAR_RE.sub(_rep_display, text)
    out = _CURRENCY_RE.sub(_protect_currency, out)
    out = _RAW_INLINE_DOLLAR_RE.sub(_rep_inline, out)

    for idx, tok in enumerate(currency_tokens):
        out = out.replace(f"@@CURR_{idx}@@", tok)
    return out, count


def sanitize_canvas_math(text: str) -> str:
    """Ensure all \\(...\\) and \\[...\\] blocks are safe for Canvas HTML sanitization."""
    if not text:
        return ""
    out, _ = convert_raw_dollar_math(text)
    out = _DISPLAY_MATH_RE.sub(lambda m: rf"\[{_sanitize_latex_body(m.group(1))}\]", out)
    out = _INLINE_MATH_RE.sub(lambda m: rf"\({_sanitize_latex_body(m.group(1))}\)", out)
    return out


def lint_math_and_media(text: str, field_name: str) -> List[str]:
    """Return human-readable warnings about potential Canvas math/diagram pitfalls."""
    warnings: List[str] = []
    if not text:
        return warnings

    if _RAW_DISPLAY_DOLLAR_RE.search(text):
        warnings.append(
            f"{field_name}: Found raw $$...$$ delimiter (auto-converted to \\[...\\] on push)."
        )
    else:
        masked = _CURRENCY_RE.sub("", text)
        if _RAW_INLINE_DOLLAR_RE.search(masked):
            warnings.append(
                f"{field_name}: Found raw $...$ math (auto-converted to \\(...\\) on push; prefer \\(...\\) in YAML)."
            )

    if any(ch in text for ch in ("\x0c", "\x08", "\r")):
        warnings.append(
            f"{field_name}: Contains control character (likely from YAML double-quoted string eating \\frac, \\beta, or \\rho). Use a YAML literal block (|-) or single quotes!"
        )

    for regex in (_INLINE_MATH_RE, _DISPLAY_MATH_RE):
        for m in regex.finditer(text):
            if "<" in m.group(1) or ">" in m.group(1):
                warnings.append(
                    f"{field_name}: Raw '<' or '>' inside LaTeX (auto-escaped to \\lt / \\gt on push)."
                )
                break

    if _RAW_SVG_RE.search(text):
        warnings.append(
            f"{field_name}: Contains raw inline <svg>. Canvas strips inline <svg>; rasterize to PNG via the Web UI or bundle a .png in a .zip."
        )

    return warnings


def contains_rich_html_or_math(text: str) -> bool:
    """Detect if text needs answer_html in Canvas (math, media, or HTML tags)."""
    if not text:
        return False
    low = text.lower()
    return bool(
        _INLINE_MATH_RE.search(text)
        or _DISPLAY_MATH_RE.search(text)
        or any(
            tag in low
            for tag in ("<img", "<audio", "<video", "<a ", "<sub", "<sup", "<br", "<p", "<strong", "<em", "<code", "<table")
        )
    )


def strip_html_for_plain_fallback(rich_html: str) -> str:
    """Produce a clean plain-text fallback for Canvas `answer_text`."""
    if not rich_html:
        return ""
    s = re.sub(
        r'<img[^>]*alt="([^"]*)"[^>]*>',
        lambda m: f"[Image: {m.group(1) or 'diagram'}]",
        rich_html,
        flags=re.IGNORECASE,
    )
    s = re.sub(r"<audio\b[^>]*>.*?</audio>", "[Audio clip]", s, flags=re.IGNORECASE | re.DOTALL)
    s = re.sub(r"<video\b[^>]*>.*?</video>", "[Video clip]", s, flags=re.IGNORECASE | re.DOTALL)
    s = re.sub(r"<[^>]+>", " ", s)
    s = html.unescape(s)
    s = re.sub(r"\s+", " ", s).strip()
    return s or "See formatted choice"


def _render_media_tag(url: str, label: str, kind: str) -> str:
    url_esc = html.escape(url)
    label_esc = html.escape(label)
    if kind == "image":
        return (
            f'<img src="{url_esc}" alt="{label_esc}" '
            f'style="max-width:100%; height:auto; display:block; margin:8px 0;" />'
        )
    if kind == "audio":
        return (
            f'<div style="margin:8px 0;">'
            f'<audio controls preload="metadata" src="{url_esc}" style="max-width:100%;">'
            f'<a href="{url_esc}">{label_esc}</a></audio></div>'
        )
    if kind == "video":
        return (
            f'<div style="margin:8px 0;">'
            f'<video controls preload="metadata" src="{url_esc}" '
            f'style="max-width:100%; max-height:420px; border-radius:6px;">'
            f'<a href="{url_esc}">{label_esc}</a></video></div>'
        )
    return (
        f'<p style="margin:8px 0;">'
        f'<a href="{url_esc}" target="_blank" rel="noopener">📎 {label_esc}</a></p>'
    )


def resolve_local_media_path(ref: str, base_dir: Path) -> Optional[Path]:
    """Safely resolve a relative media path inside base_dir (blocking path traversal)."""
    cleaned = ref.strip().replace("\\", "/")
    if not cleaned or cleaned.startswith(("http://", "https://", "/courses/", "data:")):
        return None
    base_resolved = base_dir.resolve()
    candidate = (base_resolved / cleaned).resolve()
    try:
        candidate.relative_to(base_resolved)
    except ValueError:
        return None
    if candidate.exists() and candidate.is_file():
        return candidate
    return None


def resolve_and_embed_media(
    text: str,
    base_dir: Path,
    upload_fn: Optional[Callable[[Path, str], str]] = None,
    rasterized_assets: Optional[Dict[str, bytes]] = None,
    upload_bytes_fn: Optional[Callable[[str, bytes, str], str]] = None,
    asset_url_prefix: Optional[str] = None,
) -> str:
    """Replace ![alt](path) and {{image|media|audio|video|file:path|alt}} with Canvas HTML tags."""
    if not text:
        return ""

    rasterized_assets = rasterized_assets or {}

    def _build_tag(ref: str, alt: str, explicit_kind: Optional[str] = None) -> str:
        ref = ref.strip()
        kind = classify_media_kind(ref, explicit_kind)
        label = alt.strip() or Path(ref).name

        # Already a remote URL or Canvas URL
        if ref.startswith(("http://", "https://", "/courses/", "data:")):
            return _render_media_tag(ref, label, kind)

        # In-memory rasterized PNG (from browser SVG->PNG conversion)
        if ref in rasterized_assets:
            png_bytes = rasterized_assets[ref]
            if upload_bytes_fn:
                url = upload_bytes_fn(f"{Path(ref).stem}.png", png_bytes, "image/png")
            else:
                b64 = base64.b64encode(png_bytes).decode("ascii")
                url = f"data:image/png;base64,{b64}"
            return _render_media_tag(url, label, "image")

        # Resolve local file relative to quiz base_dir (e.g., quizzes/<bundle>/ or quizzes/)
        local_path = resolve_local_media_path(ref, base_dir)
        if not local_path:
            return f'<span style="color:#b91c1c;">[Missing media: {html.escape(ref)}]</span>'

        if upload_fn:
            url = upload_fn(local_path, kind)
        elif asset_url_prefix:
            rel_posix = local_path.relative_to(base_dir.resolve()).as_posix()
            url = f"{asset_url_prefix.rstrip('/')}/{quote(rel_posix, safe='/')}"
        else:
            ext = local_path.suffix.lower().lstrip(".")
            mime = {
                "png": "image/png",
                "jpg": "image/jpeg",
                "jpeg": "image/jpeg",
                "gif": "image/gif",
                "webp": "image/webp",
                "svg": "image/svg+xml",
                "mp3": "audio/mpeg",
                "wav": "audio/wav",
                "m4a": "audio/mp4",
                "ogg": "audio/ogg",
                "mp4": "video/mp4",
                "webm": "video/webm",
                "pdf": "application/pdf",
            }.get(ext, "application/octet-stream")
            b64 = base64.b64encode(local_path.read_bytes()).decode("ascii")
            url = f"data:{mime};base64,{b64}"

        return _render_media_tag(url, label, kind)

    out = _MD_IMAGE_RE.sub(lambda m: _build_tag(m.group(2), m.group(1), "image"), text)
    out = _PLACEHOLDER_MEDIA_RE.sub(
        lambda m: _build_tag(m.group(2), m.group(3) or "", m.group(1)), out
    )
    return out


# Backward-compatible alias
resolve_and_embed_images = resolve_and_embed_media


def svg_asset_key(svg_text: str) -> str:
    """Deterministic key for an inline SVG block so browser rasterizer and backend match."""
    digest = hashlib.sha256(svg_text.strip().encode("utf-8")).hexdigest()[:12]
    return f"svg_{digest}.png"


def format_text_to_canvas_html(
    text: str,
    base_dir: Path,
    upload_fn: Optional[Callable[[Path, str], str]] = None,
    rasterized_assets: Optional[Dict[str, bytes]] = None,
    upload_bytes_fn: Optional[Callable[[str, bytes, str], str]] = None,
    asset_url_prefix: Optional[str] = None,
    wrap_paragraphs: bool = True,
) -> str:
    """Convert YAML text (with LaTeX, Markdown/placeholder media, or HTML) into Canvas-ready HTML."""
    if not text:
        return ""
    s = sanitize_canvas_math(text.strip())
    s = resolve_and_embed_media(
        s,
        base_dir=base_dir,
        upload_fn=upload_fn,
        rasterized_assets=rasterized_assets,
        upload_bytes_fn=upload_bytes_fn,
        asset_url_prefix=asset_url_prefix,
    )
    if re.search(r"<(p|div|ul|ol|table|pre|blockquote|h[1-6])\b", s, re.IGNORECASE):
        return s
    if not wrap_paragraphs:
        return s.replace("\n", "<br />")
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", s) if p.strip()]
    if len(paragraphs) <= 1:
        return f"<p>{s.replace(chr(10), '<br />')}</p>"
    return "".join(f"<p>{p.replace(chr(10), '<br />')}</p>" for p in paragraphs)
