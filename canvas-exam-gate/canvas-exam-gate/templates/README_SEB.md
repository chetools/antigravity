# One-Time Semester SEB Setup (`course_exam.seb`)

Create **one** encrypted Safe Exam Browser configuration file per semester using the official SEB Configuration Tool:

1. **Start URL:** Set to your Canvas course's Quizzes list:
   `https://<your-canvas-domain>/courses/<course_id>/quizzes`
   *(Pointing to the Quizzes list rather than a single quiz URL lets you reuse this one `.seb` file for every quiz all semester.)*
2. **URL Filter (Network → Filter):**
   - Enable URL filtering.
   - Allow your Canvas domain (e.g., `canvas.university.edu/*`), Canvas CDN (`*.instructure.com/*`), and your university's SSO/MFA login domains (e.g., Duo / Shibboleth / Okta).
   - Note: Canvas serves embedded quiz images from `/courses/<course_id>/files/<file_id>/preview` on your Canvas domain and `*.instructure.com` — keeping both allowed guarantees all equations and diagrams load inside SEB.
3. **Lockdown & Recovery:**
   - Enable fullscreen / kiosk mode and block screen capture and unauthorized applications.
   - Set an **Exit/Quit Password** (for instructor-assisted recovery if a student's laptop freezes) and optionally a Quit URL.
4. **Save & Upload Once:**
   - Save the encrypted file as `templates/course_exam.seb`.
   - Upload it once via **Tab 1 (Setup & Course) → Upload .seb to Canvas** in Canvas Exam Gate. The app uploads it to Canvas Files (`Exam Setup` folder) and automatically links it in every quiz banner you create.
