#!/usr/bin/env python3
"""Canvas Exam Gate — Zero-Hosting Local Exam Controller (CLI + Web UI).

Commands:
  python exam_cli.py serve                       Launch the local web UI in Chrome (or default browser)
  python exam_cli.py courses                     List active Canvas courses (instructor/grader)
  python exam_cli.py create <quiz.yaml|quiz.zip> Push unpublished quiz + media + questions to Canvas
  python exam_cli.py open <slug>                 Publish quiz with classroom access code
  python exam_cli.py seal <slug>                 Rotate access code to lock out late/remote logins
  python exam_cli.py report <slug>               Run post-exam item analysis & audit summary
"""

from __future__ import annotations

import argparse
import os
import platform
import shutil
import socket
import subprocess
import sys
import threading
import time
import traceback
import webbrowser
from pathlib import Path
from typing import Optional

from core.config import QUIZZES_DIR, load_config
from core.regrade import build_post_exam_report
from core.state import load_state
from core.workflow import (
    create_quiz_from_yaml,
    make_client,
    open_quiz,
    seal_quiz,
    unpack_quiz_zip,
)


def find_free_port(host: str, preferred_port: int) -> int:
    for port in [preferred_port, *range(preferred_port + 1, preferred_port + 25)]:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind((host, port))
                return port
            except OSError:
                continue
    return preferred_port


def wait_for_server(host: str, port: int, timeout: float = 15.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(0.5)
            try:
                s.connect((host, port))
                return True
            except OSError:
                time.sleep(0.25)
    return False


def find_chrome_executable() -> Optional[str]:
    system = platform.system()
    candidates = []

    if system == "Windows":
        for env_var in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"):
            base = os.environ.get(env_var)
            if base:
                candidates.append(Path(base) / "Google" / "Chrome" / "Application" / "chrome.exe")
        for name in ("chrome", "chrome.exe"):
            found = shutil.which(name)
            if found:
                return found
    elif system == "Darwin":
        candidates.append(Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"))
    else:
        for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser"):
            found = shutil.which(name)
            if found:
                return found

    for path in candidates:
        if path.exists():
            return str(path)
    return None


def launch_browser(url: str, prefer_chrome: bool = True) -> None:
    if prefer_chrome:
        chrome = find_chrome_executable()
        if chrome:
            try:
                if platform.system() == "Windows":
                    subprocess.Popen(
                        [chrome, "--new-window", url],
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        creationflags=getattr(subprocess, "DETACHED_PROCESS", 0),
                    )
                else:
                    subprocess.Popen(
                        [chrome, "--new-window", url],
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                    )
                print(f"  Opened in Google Chrome: {url}")
                return
            except Exception as exc:  # noqa: BLE001
                print(f"  [Note] Could not launch Chrome ({exc}); falling back to default browser.")

    webbrowser.open(url)
    print(f"  Opened in default browser: {url}")


def cmd_serve(args: argparse.Namespace) -> int:
    try:
        import uvicorn
        from web.server import app
    except Exception:
        print("\n[ERROR] Failed to import web server dependencies:")
        traceback.print_exc()
        return 1

    host = "127.0.0.1"
    port = find_free_port(host, args.port)
    url = f"http://{host}:{port}"
    prefer_chrome = (args.browser != "default")

    if not args.no_browser:
        def _open_when_ready() -> None:
            if wait_for_server(host, port, timeout=15.0):
                launch_browser(url, prefer_chrome=prefer_chrome)
            else:
                print(f"  [Warning] Server did not respond in time. Open manually: {url}")

        threading.Thread(target=_open_when_ready, daemon=True).start()

    print(f"\n  Canvas Exam Gate running at {url}")
    print("  Keep this window open while using the app. Press Ctrl+C to stop.\n")
    uvicorn.run(app, host=host, port=port, log_level="info")
    return 0


def cmd_courses(_args: argparse.Namespace) -> int:
    cfg = load_config()
    client = make_client(cfg)
    courses = client.list_instructor_or_grader_courses()
    if not courses:
        print("No active courses found where you are an instructor, TA, or grader.")
        return 0
    for c in courses:
        marker = "*" if c["id"] == cfg.active_course_id else " "
        roles = ", ".join(c["roles"])
        print(f" {marker} [{c['id']}] {c['name']} ({c['course_code']}) — {roles}")
    return 0


def cmd_create(args: argparse.Namespace) -> int:
    cfg = load_config()
    src_path = Path(args.quiz_file).resolve()
    if not src_path.exists():
        print(f"Error: File not found: {src_path}", file=sys.stderr)
        return 1

    if src_path.suffix.lower() == ".zip":
        unpacked = unpack_quiz_zip(src_path.read_bytes(), fallback_name=src_path.stem)
        yaml_text = unpacked["yaml_text"]
        base_dir = QUIZZES_DIR / unpacked["bundle_dir"]
        slug = args.slug or unpacked["slug"]
    else:
        yaml_text = src_path.read_text(encoding="utf-8")
        base_dir = src_path.parent
        slug = args.slug or src_path.stem

    result = create_quiz_from_yaml(
        cfg=cfg,
        yaml_text=yaml_text,
        slug=slug,
        base_dir=base_dir,
    )
    st = result["state"]
    print(f"Created unpublished quiz: {st['title']}")
    print(f"  Slug:        {st['slug']}")
    print(f"  Quiz ID:     {st['quiz_id']}")
    print(f"  Questions:   {st['question_count']} ({st['points_possible']} pts)")
    print(f"  Assets:      {result['uploaded_assets_count']} uploaded")
    print(f"  Preview URL: {st['preview_url']}")
    if result["warnings"]:
        print("\nWarnings:")
        for w in result["warnings"]:
            print(f"  - {w}")
    return 0


def cmd_open(args: argparse.Namespace) -> int:
    cfg = load_config()
    st = open_quiz(cfg, args.slug, custom_code=args.code)
    print(f"\nQuiz OPEN: {st['title']}")
    print(f"  ACCESS CODE:  {st['access_code']}")
    print(f"  Canvas URL:   {st['html_url']}\n")
    return 0


def cmd_seal(args: argparse.Namespace) -> int:
    cfg = load_config()
    st = seal_quiz(cfg, args.slug)
    print(f"Quiz SEALED: {st['title']} (access code rotated; active students unaffected).")
    return 0


def cmd_report(args: argparse.Namespace) -> int:
    cfg = load_config()
    st = load_state(args.slug)
    if not st:
        print(f"Error: No state record found for '{args.slug}'.", file=sys.stderr)
        return 1
    client = make_client(cfg)
    rep = build_post_exam_report(client, int(st["course_id"]), int(st["quiz_id"]))
    stats = rep["stats"]
    print(f"\nPost-Exam Report: {rep['title']}")
    print(
        f"  Submissions: {stats['submission_count']} | Mean: {stats['mean']} / {stats['points_possible']} "
        f"| Median: {stats['median']} | Range: {stats['min']}–{stats['max']}"
    )
    if not rep["events_available"]:
        print(f"  [Audit Note] {rep['events_notice']}")
    else:
        print(f"  Page-blur flags: {len(rep['blur_flags'])} student(s)")
        for bf in rep["blur_flags"]:
            print(f"    - {bf['name']}: {bf['blur_count']} page_blurred event(s)")
    flagged = [q for q in rep["item_analysis"] if q["flagged_low_accuracy"]]
    if flagged:
        print("\n  Low-Accuracy Questions (<50%):")
        for q in flagged:
            pct = f"{q['accuracy']*100:.1f}%" if q["accuracy"] is not None else "N/A"
            print(f"    - [{q['question_id']}] {q['question_name']}: {pct} ({q['attempts']} attempts)")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(prog="exam_cli.py", description="Canvas Exam Gate")
    sub = parser.add_subparsers(dest="command")

    p_serve = sub.add_parser("serve", help="Launch the local faculty web interface")
    p_serve.add_argument("--port", type=int, default=8765)
    p_serve.add_argument("--no-browser", action="store_true")
    p_serve.add_argument(
        "--browser",
        choices=["chrome", "default"],
        default="chrome",
        help="Prefer Google Chrome (default) or system default browser",
    )
    p_serve.set_defaults(func=cmd_serve)

    p_courses = sub.add_parser("courses", help="List active courses where you are instructor/grader")
    p_courses.set_defaults(func=cmd_courses)

    p_create = sub.add_parser("create", help="Create unpublished Canvas quiz from YAML or .zip bundle")
    p_create.add_argument("quiz_file", help="Path to quiz .yaml or .zip bundle")
    p_create.add_argument("--slug", help="Optional custom slug for .state/<slug>.json")
    p_create.set_defaults(func=cmd_create)

    p_open = sub.add_parser("open", help="Publish quiz with a classroom access code")
    p_open.add_argument("slug", help="Quiz slug (from .state/<slug>.json)")
    p_open.add_argument("--code", help="Optional custom classroom access code")
    p_open.set_defaults(func=cmd_open)

    p_seal = sub.add_parser("seal", help="Rotate access code to seal the quiz")
    p_seal.add_argument("slug", help="Quiz slug")
    p_seal.set_defaults(func=cmd_seal)

    p_rep = sub.add_parser("report", help="Run post-exam item analysis and audit report")
    p_rep.add_argument("slug", help="Quiz slug")
    p_rep.set_defaults(func=cmd_report)

    args = parser.parse_args()
    if not args.command:
        args = parser.parse_args(["serve"])
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
