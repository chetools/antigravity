#!/usr/bin/env python3
"""Canvas Exam Gate — Zero-Hosting Local Exam Controller (CLI + Web UI).

Commands:
  python exam_cli.py serve                  Launch the local web UI in your browser
  python exam_cli.py courses                List active Canvas courses (instructor/grader)
  python exam_cli.py detect-ip              Detect current campus IP & CIDR subnet
  python exam_cli.py create <quiz.yaml>     Push unpublished quiz + questions to Canvas
  python exam_cli.py open <slug>            Publish quiz with classroom access code
  python exam_cli.py seal <slug>            Rotate access code to lock out late/remote logins
  python exam_cli.py report <slug>          Run post-exam item analysis & audit summary
"""

from __future__ import annotations

import argparse
import sys
import threading
import time
import webbrowser
from pathlib import Path

from core.config import load_config, save_config
from core.ip_detect import detect_public_ip
from core.regrade import build_post_exam_report
from core.state import load_state
from core.workflow import create_quiz_from_yaml, make_client, open_quiz, seal_quiz


def cmd_serve(args: argparse.Namespace) -> int:
    import uvicorn
    from web.server import app

    host = "127.0.0.1"
    port = args.port
    url = f"http://{host}:{port}"

    if not args.no_browser:
        def _open() -> None:
            time.sleep(1.0)
            webbrowser.open(url)
        threading.Thread(target=_open, daemon=True).start()

    print(f"\n  Canvas Exam Gate running at {url}")
    print("  Press Ctrl+C to stop.\n")
    uvicorn.run(app, host=host, port=port, log_level="warning")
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


def cmd_detect_ip(args: argparse.Namespace) -> int:
    info = detect_public_ip()
    print(f"Detected outward IP: {info['ip']}")
    print(f"  Exact (/32):      {info['cidr_exact']}")
    print(f"  Classroom (/24):  {info['cidr_24']}  (recommended)")
    print(f"  Campus (/16):     {info['cidr_16']}")
    if args.save:
        cfg = load_config()
        cfg.campus_ip_filter = info["recommended"]
        cfg.campus_ip_detected_ip = info["ip"]
        cfg.campus_ip_updated_at = info["detected_at"]
        save_config(cfg)
        print(f"Saved '{cfg.campus_ip_filter}' to config.json.")
    return 0


def cmd_create(args: argparse.Namespace) -> int:
    cfg = load_config()
    yaml_path = Path(args.yaml_file).resolve()
    if not yaml_path.exists():
        print(f"Error: File not found: {yaml_path}", file=sys.stderr)
        return 1
    slug = args.slug or yaml_path.stem
    result = create_quiz_from_yaml(
        cfg=cfg,
        yaml_text=yaml_path.read_text(encoding="utf-8"),
        slug=slug,
        base_dir=yaml_path.parent,
        use_ip_filter=not args.no_ip_filter,
    )
    st = result["state"]
    print(f"Created unpublished quiz: {st['title']}")
    print(f"  Slug:        {st['slug']}")
    print(f"  Quiz ID:     {st['quiz_id']}")
    print(f"  Questions:   {st['question_count']} ({st['points_possible']} pts)")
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
    p_serve.set_defaults(func=cmd_serve)

    p_courses = sub.add_parser("courses", help="List active courses where you are instructor/grader")
    p_courses.set_defaults(func=cmd_courses)

    p_ip = sub.add_parser("detect-ip", help="Detect campus outward IP and CIDR subnet")
    p_ip.add_argument("--save", action="store_true", help="Save recommended /24 CIDR to config.json")
    p_ip.set_defaults(func=cmd_detect_ip)

    p_create = sub.add_parser("create", help="Create unpublished Canvas quiz from YAML")
    p_create.add_argument("yaml_file", help="Path to quiz YAML file")
    p_create.add_argument("--slug", help="Optional custom slug for .state/<slug>.json")
    p_create.add_argument("--no-ip-filter", action="store_true", help="Skip IP filter (for dry runs)")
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
        # Default to launching the Web UI if double-clicked with no arguments
        args = parser.parse_args(["serve"])
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
