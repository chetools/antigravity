"""Canvas-safe LaTeX equation handling and diagram/image asset embedding.

Canvas Classic Quizzes has several well-known quirks:
1. Raw `$...$` and `$$...$$` are NOT rendered by MathJax in Classic Quizzes;
   equations MUST use `\\(...\\)` (inline) and `\\[...\\]` (display).
2. Canvas's HTML sanitizer strips unescaped `<` and `>` inside LaTeX expressions
   (treating `<y` as a broken HTML tag). Inside math delimiters, `<` must be
   converted to `\\lt ` and `>` to `\\gt `.
3. Canvas's HTML sanitizer strips raw inline `<svg>` tags in Classic Quizzes.
   Diagrams must be uploaded to Canvas Files as PNG/JPG/WebP images and embedded
   via `<img src="/courses/{course_id}/files/{file_id}/preview" ... />`.
4. Rich HTML (equations and diagrams) inside answer choices MUST be placed in
   `answer_html` (in addition to a plain-text fallback in `answer_text`).
"""

from __future__ import annotations

import base64
import hashlib
import html
import re
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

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

# Matches explicit {{image:filename}} or {{diagram:id}} placeholders
_PLACEHOLDER_IMG_RE = re.compile(r"\{\{\s*(?:image|diagram)\s*:\s*([^}|]+?)(?:\|([^}]*))?\s*\}\}")

# Matches raw <svg ...>...</svg>
_RAW_SVG_RE = re.compile(r"<svg\b[^>]*>.*?</svg>", re.DOTALL | re.IGNORECASE)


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
    Returns (converted_text, replacement_count).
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

    # Check for raw $ delimiters (ignoring standalone currency)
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

    # Check for control characters caused by double-quoted YAML eating \f, \t, \r, \b
    if any(ch in text for ch in ("\x0c", "\x08", "\r")):
        warnings.append(
            f"{field_name}: Contains control character (likely from YAML double-quoted string eating \\frac, \\beta, or \\rho). Use a YAML literal block (|-) or single quotes!"
        )

    # Check for raw < or > inside \(...\) or \[...\]
    for regex in (_INLINE_MATH_RE, _DISPLAY_MATH_RE):
        for m in regex.finditer(text):
            if "<" in m.group(1) or ">" in m.group(1):
                warnings.append(
                    f"{field_name}: Raw '<' or '>' inside LaTeX (auto-escaped to \\lt / \\gt on push)."
                )
                break

    if _RAW_SVG_RE.search(text):
        warnings.append(
            f"{field_name}: Contains raw inline <svg>. Canvas strips inline <svg>; rasterize to PNG via the Web UI or reference a .png file."
        )

    return warnings


def contains_rich_html_or_math(text: str) -> bool:
    """Detect if text needs answer_html in Canvas (math, images, or HTML tags)."""
    if not text:
        return False
    return bool(
        _INLINE_MATH_RE.search(text)
        or _DISPLAY_MATH_RE.search(text)
        or "<img" in text.lower()
        or "<sub" in text.lower()
        or "<sup" in text.lower()
        or "<br" in text.lower()
        or "<p" in text.lower()
        or "<strong" in text.lower()
        or "<em" in text.lower()
        or "<code" in text.lower()
        or "<table" in text.lower()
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
    s = re.sub(r"<[^>]+>", " ", s)
    s = html.unescape(s)
    s = re.sub(r"\s+", " ", s).strip()
    return s or "See formatted choice"


def resolve_and_embed_images(
    text: str,
    base_dir: Path,
    upload_fn: Optional[Callable[[Path], str]] = None,
    rasterized_assets: Optional[Dict[str, bytes]] = None,
    upload_bytes_fn: Optional[Callable[[str, bytes, str], str]] = None,
) -> str:
    """Replace ![alt](path) and {{image:path|alt}} with Canvas <img> tags."""
    if not text:
        return ""

    rasterized_assets = rasterized_assets or {}

    def _build_img_tag(ref: str, alt: str) -> str:
        ref = ref.strip()
        alt_clean = html.escape(alt.strip() or Path(ref).stem.replace("_", " "))

        if ref.startswith(("http://", "https://", "/courses/", "data:")):
            return (
                f'<img src="{html.escape(ref)}" alt="{alt_clean}" '
                f'style="max-width:100%; height:auto; display:block; margin:8px 0;" />'
            )

        if ref in rasterized_assets:
            png_bytes = rasterized_assets[ref]
            if upload_bytes_fn:
                url = upload_bytes_fn(f"{Path(ref).stem}.png", png_bytes, "image/png")
            else:
                b64 = base64.b64encode(png_bytes).decode("ascii")
                url = f"data:image/png;base64,{b64}"
            return (
                f'<img src="{html.escape(url)}" alt="{alt_clean}" '
                f'style="max-width:100%; height:auto; display:block; margin:8px 0;" />'
            )

        local_path = (base_dir / ref).resolve()
        if not local_path.exists():
            return f'<span style="color:#b91c1c;">[Missing image: {html.escape(ref)}]</span>'

        if upload_fn:
            url = upload_fn(local_path)
        else:
            ext = local_path.suffix.lower().lstrip(".")
            mime = {
                "png": "image/png",
                "jpg": "image/jpeg",
                "jpeg": "image/jpeg",
                "gif": "image/gif",
                "webp": "image/webp",
                "svg": "image/svg+xml",
            }.get(ext, "image/png")
            b64 = base64.b64encode(local_path.read_bytes()).decode("ascii")
            url = f"data:{mime};base64,{b64}"

        return (
            f'<img src="{html.escape(url)}" alt="{alt_clean}" '
            f'style="max-width:100%; height:auto; display:block; margin:8px 0;" />'
        )

    out = _MD_IMAGE_RE.sub(lambda m: _build_img_tag(m.group(2), m.group(1)), text)
    out = _PLACEHOLDER_IMG_RE.sub(
        lambda m: _build_img_tag(m.group(1), m.group(2) or ""), out
    )
    return out


def svg_asset_key(svg_text: str) -> str:
    """Deterministic key for an inline SVG block so browser rasterizer and backend match."""
    digest = hashlib.sha256(svg_text.strip().encode("utf-8")).hexdigest()[:12]
    return f"svg_{digest}.png"


def format_text_to_canvas_html(
    text: str,
    base_dir: Path,
    upload_fn: Optional[Callable[[Path], str]] = None,
    rasterized_assets: Optional[Dict[str, bytes]] = None,
    upload_bytes_fn: Optional[Callable[[str, bytes, str], str]] = None,
    wrap_paragraphs: bool = True,
) -> str:
    """Convert YAML text (with LaTeX, Markdown images, or HTML) into Canvas-ready HTML."""
    if not text:
        return ""
    s = sanitize_canvas_math(text.strip())
    s = resolve_and_embed_images(
        s,
        base_dir=base_dir,
        upload_fn=upload_fn,
        rasterized_assets=rasterized_assets,
        upload_bytes_fn=upload_bytes_fn,
    )
    if re.search(r"<(p|div|ul|ol|table|pre|blockquote|h[1-6])\b", s, re.IGNORECASE):
        return s
    if not wrap_paragraphs:
        return s.replace("\n", "<br />")
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", s) if p.strip()]
    if len(paragraphs) <= 1:
        return f"<p>{s.replace(chr(10), '<br />')}</p>"
    return "".join(f"<p>{p.replace(chr(10), '<br />')}</p>" for p in paragraphs)
