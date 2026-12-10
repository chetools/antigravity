"""Canvas LMS REST API client for Canvas Exam Gate."""

from __future__ import annotations

import mimetypes
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import requests


class CanvasAPIError(RuntimeError):
    def __init__(self, message: str, status_code: Optional[int] = None, body: Any = None):
        super().__init__(message)
        self.status_code = status_code
        self.body = body


class CanvasClient:
    """Thin, pagination-aware Canvas LMS REST API v1 client."""

    def __init__(self, base_url: str, api_token: str, timeout: float = 20.0):
        self.base_url = base_url.strip().rstrip("/")
        if self.base_url and not self.base_url.startswith(("http://", "https://")):
            self.base_url = "https://" + self.base_url
        self.api_token = api_token.strip()
        self.timeout = timeout
        self.session = requests.Session()
        self.session.headers.update(
            {
                "Authorization": f"Bearer {self.api_token}",
                "Accept": "application/json",
            }
        )

    def _url(self, path: str) -> str:
        if path.startswith(("http://", "https://")):
            return path
        return f"{self.base_url}/api/v1/{path.lstrip('/')}"

    def _request(self, method: str, path: str, **kwargs: Any) -> requests.Response:
        url = self._url(path)
        kwargs.setdefault("timeout", self.timeout)
        resp = self.session.request(method, url, **kwargs)
        if not resp.ok:
            try:
                body = resp.json()
            except Exception:  # noqa: BLE001
                body = resp.text
            raise CanvasAPIError(
                f"Canvas API {method} {path} failed ({resp.status_code}): {body}",
                status_code=resp.status_code,
                body=body,
            )
        return resp

    def _get_paginated(self, path: str, params: Optional[Dict[str, Any]] = None) -> List[Any]:
        results: List[Any] = []
        url: Optional[str] = self._url(path)
        query = dict(params or {})
        query.setdefault("per_page", 100)

        while url:
            resp = self._request("GET", url, params=query)
            query = {}  # Link header already includes query params
            data = resp.json()
            if isinstance(data, list):
                results.extend(data)
            else:
                results.append(data)
            url = self._next_link(resp.headers.get("Link", ""))
        return results

    @staticmethod
    def _next_link(link_header: str) -> Optional[str]:
        if not link_header:
            return None
        for part in link_header.split(","):
            if 'rel="next"' in part:
                start = part.find("<") + 1
                end = part.find(">")
                if start > 0 and end > start:
                    return part[start:end]
        return None

    # --- Identity & Course Discovery ---

    def get_self(self) -> Dict[str, Any]:
        return self._request("GET", "users/self").json()

    def list_instructor_or_grader_courses(self) -> List[Dict[str, Any]]:
        """Return active courses where the authenticated user is an instructor, TA, or grader."""
        courses = self._get_paginated(
            "courses",
            params={
                "enrollment_state": "active",
                "include[]": ["term", "total_students", "enrollments"],
            },
        )
        eligible_roles = {
            "teacher",
            "teacherenrollment",
            "ta",
            "taenrollment",
            "grader",
            "designer",
            "designerenrollment",
        }
        filtered: List[Dict[str, Any]] = []
        for c in courses:
            enrollments = c.get("enrollments") or []
            matched_roles: List[str] = []
            for e in enrollments:
                role_type = str(e.get("type", "")).lower()
                role_name = str(e.get("role", "")).lower()
                if (
                    role_type in eligible_roles
                    or role_name in eligible_roles
                    or "grader" in role_name
                    or "instructor" in role_name
                    or "teacher" in role_name
                    or "ta" == role_type
                ):
                    matched_roles.append(e.get("role") or e.get("type") or "instructor")
            if matched_roles:
                filtered.append(
                    {
                        "id": c["id"],
                        "name": c.get("name", f"Course {c['id']}"),
                        "course_code": c.get("course_code", ""),
                        "term": (c.get("term") or {}).get("name", ""),
                        "total_students": c.get("total_students"),
                        "roles": sorted(set(matched_roles)),
                    }
                )
        return filtered

    def count_active_students(self, course_id: int) -> int:
        """Count active enrolled students in a course (excluding test student)."""
        users = self._get_paginated(
            f"courses/{course_id}/users",
            params={"enrollment_type[]": "student", "enrollment_state[]": "active"},
        )
        return len(users)

    def get_course_students(self, course_id: int) -> Dict[int, Dict[str, Any]]:
        """Map user_id -> student info."""
        users = self._get_paginated(
            f"courses/{course_id}/users",
            params={"enrollment_type[]": "student", "enrollment_state[]": "active"},
        )
        return {int(u["id"]): u for u in users}

    # --- 3-Step Canvas File Upload ---

    def upload_course_file_bytes(
        self,
        course_id: int,
        filename: str,
        content: bytes,
        content_type: Optional[str] = None,
        parent_folder_path: str = "exam_gate_assets",
    ) -> Dict[str, Any]:
        """Execute Canvas's 3-step file upload flow and return the Canvas file object."""
        if not content_type:
            guessed, _ = mimetypes.guess_type(filename)
            content_type = guessed or "application/octet-stream"

        # Step 1: Request upload slot
        init_resp = self._request(
            "POST",
            f"courses/{course_id}/files",
            data={
                "name": filename,
                "size": len(content),
                "content_type": content_type,
                "parent_folder_path": parent_folder_path,
                "on_duplicate": "overwrite",
            },
        ).json()

        upload_url = init_resp["upload_url"]
        upload_params = init_resp.get("upload_params") or {}

        # Step 2: POST bytes to storage target (without Canvas Authorization header!)
        upload_resp = requests.post(
            upload_url,
            data=upload_params,
            files={"file": (filename, content, content_type)},
            allow_redirects=False,
            timeout=max(self.timeout, 60.0),
        )

        # Step 3: Follow redirect if 3xx, or parse JSON if 200/201
        if upload_resp.status_code in (301, 302, 303, 307, 308):
            location = upload_resp.headers.get("Location")
            if not location:
                raise CanvasAPIError("Canvas file upload returned redirect without Location header.")
            confirm_resp = self._request("POST", location)
            return confirm_resp.json()
        elif upload_resp.ok:
            return upload_resp.json()
        else:
            raise CanvasAPIError(
                f"Canvas file upload step 2 failed ({upload_resp.status_code}): {upload_resp.text}",
                status_code=upload_resp.status_code,
            )

    def upload_course_file(
        self,
        course_id: int,
        file_path: Path,
        parent_folder_path: str = "exam_gate_assets",
    ) -> Dict[str, Any]:
        return self.upload_course_file_bytes(
            course_id=course_id,
            filename=file_path.name,
            content=file_path.read_bytes(),
            parent_folder_path=parent_folder_path,
        )

    def file_preview_url(self, course_id: int, file_id: int) -> str:
        return f"{self.base_url}/courses/{course_id}/files/{file_id}/preview"

    def file_download_url(self, course_id: int, file_id: int) -> str:
        return f"{self.base_url}/courses/{course_id}/files/{file_id}/download?download_frd=1"

    # --- Quizzes & Questions ---

    def create_quiz(self, course_id: int, quiz_payload: Dict[str, Any]) -> Dict[str, Any]:
        return self._request(
            "POST",
            f"courses/{course_id}/quizzes",
            json={"quiz": quiz_payload},
        ).json()

    def update_quiz(self, course_id: int, quiz_id: int, quiz_payload: Dict[str, Any]) -> Dict[str, Any]:
        return self._request(
            "PUT",
            f"courses/{course_id}/quizzes/{quiz_id}",
            json={"quiz": quiz_payload},
        ).json()

    def get_quiz(self, course_id: int, quiz_id: int) -> Dict[str, Any]:
        return self._request("GET", f"courses/{course_id}/quizzes/{quiz_id}").json()

    def list_quizzes(self, course_id: int) -> List[Dict[str, Any]]:
        return self._get_paginated(f"courses/{course_id}/quizzes")

    def create_quiz_question(
        self, course_id: int, quiz_id: int, question_payload: Dict[str, Any]
    ) -> Dict[str, Any]:
        return self._request(
            "POST",
            f"courses/{course_id}/quizzes/{quiz_id}/questions",
            json={"question": question_payload},
        ).json()

    def list_quiz_questions(self, course_id: int, quiz_id: int) -> List[Dict[str, Any]]:
        return self._get_paginated(f"courses/{course_id}/quizzes/{quiz_id}/questions")

    # --- Live Submissions & Post-Exam Audit ---

    def list_quiz_submissions(self, course_id: int, quiz_id: int) -> List[Dict[str, Any]]:
        """Return all QuizSubmission objects for a quiz."""
        url: Optional[str] = self._url(f"courses/{course_id}/quizzes/{quiz_id}/submissions")
        query: Dict[str, Any] = {"per_page": 100, "include[]": ["user", "submission"]}
        submissions: List[Dict[str, Any]] = []
        users_by_id: Dict[int, Dict[str, Any]] = {}

        while url:
            resp = self._request("GET", url, params=query)
            query = {}
            data = resp.json()
            for u in data.get("users") or []:
                users_by_id[int(u["id"])] = u
            for s in data.get("quiz_submissions") or []:
                submissions.append(s)
            url = self._next_link(resp.headers.get("Link", ""))

        for s in submissions:
            uid = s.get("user_id")
            if uid in users_by_id:
                s["_user"] = users_by_id[uid]
        return submissions

    def get_quiz_submission_events(
        self, course_id: int, quiz_id: int, submission_id: int, attempt: Optional[int] = None
    ) -> Tuple[bool, List[Dict[str, Any]], Optional[str]]:
        """Fetch Quiz Submission Events (page_blurred, etc.) with graceful 403/404 fallback.

        Returns (available, events, error_reason).
        """
        params: Dict[str, Any] = {}
        if attempt is not None:
            params["attempt"] = attempt
        try:
            resp = self._request(
                "GET",
                f"courses/{course_id}/quizzes/{quiz_id}/submissions/{submission_id}/events",
                params=params,
            )
            data = resp.json()
            return True, data.get("quiz_submission_events") or [], None
        except CanvasAPIError as exc:
            if exc.status_code in (401, 403, 404):
                return (
                    False,
                    [],
                    "Quiz Log Auditing is not enabled on this Canvas instance (HTTP "
                    f"{exc.status_code}). Showing item analysis and timestamps instead.",
                )
            return False, [], str(exc)

    def fetch_student_analysis_csv(
        self, course_id: int, quiz_id: int, max_wait_seconds: int = 25
    ) -> Optional[str]:
        """Trigger and download Canvas's student_analysis CSV report if available."""
        try:
            report = self._request(
                "POST",
                f"courses/{course_id}/quizzes/{quiz_id}/reports",
                json={"quiz_report": {"report_type": "student_analysis"}},
            ).json()
            report_id = report.get("id")
            if not report_id:
                return None

            deadline = time.time() + max_wait_seconds
            while time.time() < deadline:
                file_obj = report.get("file")
                if file_obj and file_obj.get("url"):
                    csv_resp = self.session.get(file_obj["url"], timeout=self.timeout)
                    if csv_resp.ok:
                        return csv_resp.text
                    return None
                time.sleep(1.5)
                report = self._request(
                    "GET", f"courses/{course_id}/quizzes/{quiz_id}/reports/{report_id}"
                ).json()
            return None
        except CanvasAPIError:
            return None

    # --- Gradebook Updates ---

    def update_gradebook_score(
        self,
        course_id: int,
        assignment_id: int,
        user_id: int,
        posted_grade: float,
        comment: Optional[str] = None,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "submission": {"posted_grade": round(float(posted_grade), 4)}
        }
        if comment:
            payload["comment"] = {"text_comment": comment}
        return self._request(
            "PUT",
            f"courses/{course_id}/assignments/{assignment_id}/submissions/{user_id}",
            json=payload,
        ).json()
