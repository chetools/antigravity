/* Canvas Exam Gate — Frontend Controller (v1.3) */

const state = {
  config: null,
  allCourses: [],
  pinnedCourseIds: new Set(),
  activeBundleDir: null,
  quizData: null,
  editingQuestionIdx: null,
  quizStates: [],
  selectedSlug: null,
  livePollTimer: null,
  projClockTimer: null,
  projOpenedAt: null,
  lastValidation: null,
  currentReport: null,
  lastDryRun: null,
};

const QUESTION_TYPES = [
  { value: "multiple_choice", label: "Multiple Choice" },
  { value: "multiple_answers", label: "Multiple Answers (Checkboxes)" },
  { value: "true_false", label: "True / False" },
  { value: "short_answer", label: "Short Answer" },
  { value: "numerical", label: "Numerical" },
  { value: "matching", label: "Matching" },
  { value: "essay", label: "Essay" },
  { value: "file_upload", label: "File Upload" },
  { value: "text_only", label: "Text Only (No Question)" },
  { value: "fill_in_multiple_blanks", label: "Fill in Multiple Blanks" },
  { value: "multiple_dropdowns", label: "Multiple Dropdowns" },
  { value: "calculated", label: "Formula / Calculated" },
];

const $ = (id) => document.getElementById(id);

function showToast(msg, duration = 3500) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add("hidden"), duration);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || `Request failed (${res.status})`);
  }
  return data;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function stripHtml(html) {
  const tmp = document.createElement("div");
  tmp.innerHTML = String(html || "");
  return (tmp.textContent || tmp.innerText || "").trim();
}

function normalizeQType(raw) {
  const t = String(raw || "multiple_choice").trim().toLowerCase();
  const alias = {
    mcq: "multiple_choice",
    multiple_choice_question: "multiple_choice",
    multi_select: "multiple_answers",
    multiple_answers_question: "multiple_answers",
    tf: "true_false",
    true_false_question: "true_false",
    fill_in_blank: "short_answer",
    short_answer_question: "short_answer",
    numerical_question: "numerical",
    matching_question: "matching",
    essay_question: "essay",
    file_upload_question: "file_upload",
    text_only_question: "text_only",
    fill_in_multiple_blanks_question: "fill_in_multiple_blanks",
    multiple_dropdowns_question: "multiple_dropdowns",
    formula: "calculated",
    calculated_question: "calculated",
  };
  return alias[t] || t;
}

/* ---------- Navigation Tabs ---------- */
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    $(`tab-${btn.dataset.tab}`).classList.add("active");

    if (btn.dataset.tab === "classroom" || btn.dataset.tab === "report") {
      loadQuizStates();
    }
    if (btn.dataset.tab === "create") {
      loadLocalYamlList();
    }
  });
});

/* ---------- Status Pills & Config ---------- */
function renderConfig(cfg) {
  state.config = cfg;
  $("canvasUrl").value = cfg.canvas_base_url || "";
  state.pinnedCourseIds = new Set((cfg.pinned_courses || []).map((c) => Number(c.id)));

  const pillUser = $("pillUser");
  if (cfg.has_token && cfg.user_name) {
    pillUser.textContent = cfg.user_name;
    pillUser.className = "pill pill-ok";
  } else {
    pillUser.textContent = "Not connected";
    pillUser.className = "pill";
  }

  const pillCourse = $("pillCourse");
  if (cfg.active_course_id) {
    pillCourse.textContent = cfg.active_course_code || cfg.active_course_name || `Course ${cfg.active_course_id}`;
    pillCourse.className = "pill pill-ok";
  } else {
    pillCourse.textContent = "No course selected";
    pillCourse.className = "pill pill-warn";
  }

  const sebUrlBox = $("sebStartUrlBox");
  if (cfg.seb_start_url) {
    sebUrlBox.classList.remove("hidden");
    $("sebStartUrlText").textContent = cfg.seb_start_url;
  } else {
    sebUrlBox.classList.add("hidden");
  }

  const sebMap = cfg.course_seb_files || {};
  const seb = cfg.active_course_id ? sebMap[String(cfg.active_course_id)] : null;
  $("sebQuitPasswordInput").value = cfg.seb_quit_password || "";
  if (seb) {
    $("sebStatus").innerHTML = `<strong>Custom .seb Override Active:</strong> <code>${escapeHtml(seb.file_name)}</code> — each pushed quiz will copy this template as <code>&lt;course&gt;_&lt;quiz&gt;.seb</code>.`;
    $("btnClearCustomSeb").classList.remove("hidden");
  } else {
    $("sebStatus").innerHTML = `<strong>Auto-Generated Per Quiz (Active):</strong> Pushing any quiz automatically creates <code>&lt;course&gt;_&lt;quiz&gt;.seb</code> pointing directly to that quiz's URL (no Admin Password).`;
    $("btnClearCustomSeb").classList.add("hidden");
  }

  populateWorkingCourseDropdown();
}

async function init() {
  try {
    const data = await api("/api/config");
    renderConfig(data.config);
    if (data.configured) {
      await loadCourses();
    }
    await loadLocalYamlList();
    await loadQuizStates();
  } catch (err) {
    showToast(err.message);
  }
}

/* ---------- Tab 1: Setup, Pinned Courses & SEB ---------- */
$("btnSaveSetup").addEventListener("click", async () => {
  const url = $("canvasUrl").value.trim();
  const token = $("canvasToken").value.trim();
  $("setupFeedback").textContent = "Connecting to Canvas...";
  try {
    const res = await api("/api/setup", {
      method: "POST",
      body: JSON.stringify({ canvas_base_url: url, canvas_api_token: token || null }),
    });
    $("canvasToken").value = "";
    state.allCourses = res.courses || [];
    renderConfig(res.config);
    renderCourseChecklist();
    if (!(res.config.pinned_courses || []).length && state.allCourses.length) {
      $("courseManagerPanel").classList.remove("hidden");
    }
    $("setupFeedback").textContent = `Connected as ${res.user.name}. Found ${state.allCourses.length} instructor/grader course(s). Check your active courses on the right.`;
    showToast("Connected to Canvas!");
  } catch (err) {
    $("setupFeedback").textContent = `Error: ${err.message}`;
  }
});

function populateWorkingCourseDropdown() {
  const sel = $("courseSelect");
  const pinned = (state.config && state.config.pinned_courses) || [];
  const activeId = state.config ? state.config.active_course_id : null;
  const displayList = pinned.length ? pinned : state.allCourses;

  if (!displayList.length) {
    sel.innerHTML = `<option value="">Connect to Canvas first...</option>`;
    return;
  }

  const placeholder = !activeId ? `<option value="">-- Choose a course --</option>` : "";
  sel.innerHTML =
    placeholder +
    displayList
      .map((c) => {
        const term = c.term ? ` [${c.term}]` : "";
        const selected = String(c.id) === String(activeId) ? "selected" : "";
        return `<option value="${c.id}" ${selected}>${escapeHtml(c.name)}${escapeHtml(term)}</option>`;
      })
      .join("");
}

function renderCourseChecklist() {
  const filter = ($("courseSearchInput").value || "").trim().toLowerCase();
  const list = $("courseChecklist");
  const filtered = state.allCourses.filter((c) => {
    if (!filter) return true;
    const hay = `${c.name} ${c.course_code || ""} ${c.term || ""}`.toLowerCase();
    return hay.includes(filter);
  });

  $("courseManagerCount").textContent = `Active courses (${state.pinnedCourseIds.size} selected of ${state.allCourses.length} total)`;

  if (!filtered.length) {
    list.innerHTML = `<div class="help" style="padding:8px;">No matching courses.</div>`;
    return;
  }

  list.innerHTML = filtered
    .map((c) => {
      const checked = state.pinnedCourseIds.has(Number(c.id)) ? "checked" : "";
      const meta = [c.course_code, c.term, (c.roles || []).join(", ")].filter(Boolean).join(" · ");
      return `
        <label class="course-check-item">
          <input type="checkbox" class="pin-course-cb" data-id="${c.id}" ${checked} />
          <div>
            <div><strong>${escapeHtml(c.name)}</strong></div>
            <div class="course-check-meta">${escapeHtml(meta)}</div>
          </div>
        </label>`;
    })
    .join("");

  list.querySelectorAll(".pin-course-cb").forEach((cb) => {
    cb.addEventListener("change", () => {
      const id = Number(cb.dataset.id);
      if (cb.checked) state.pinnedCourseIds.add(id);
      else state.pinnedCourseIds.delete(id);
      $("courseManagerCount").textContent = `Active courses (${state.pinnedCourseIds.size} selected of ${state.allCourses.length} total)`;
    });
  });
}

async function loadCourses() {
  try {
    const data = await api("/api/courses");
    state.allCourses = data.courses || [];
    populateWorkingCourseDropdown();
    renderCourseChecklist();
  } catch (err) {
    $("courseSelect").innerHTML = `<option value="">Error loading courses: ${escapeHtml(err.message)}</option>`;
  }
}

$("courseSearchInput").addEventListener("input", renderCourseChecklist);
$("btnRefreshCourses").addEventListener("click", async () => {
  await loadCourses();
  showToast(`Loaded ${state.allCourses.length} course(s) from Canvas.`);
});

$("btnToggleCourseManager").addEventListener("click", () => {
  $("courseManagerPanel").classList.toggle("hidden");
  renderCourseChecklist();
});
$("btnCloseCourseManager").addEventListener("click", () => {
  $("courseManagerPanel").classList.add("hidden");
});

$("btnSavePinnedCourses").addEventListener("click", async () => {
  const selected = state.allCourses.filter((c) => state.pinnedCourseIds.has(Number(c.id)));
  try {
    const res = await api("/api/courses/pinned", {
      method: "POST",
      body: JSON.stringify({ courses: selected }),
    });
    renderConfig(res.config);
    $("courseManagerPanel").classList.add("hidden");
    showToast(`Saved ${selected.length} active course(s) as defaults.`);
  } catch (err) {
    showToast(err.message);
  }
});

$("courseSelect").addEventListener("change", async () => {
  const id = Number($("courseSelect").value);
  if (!id) return;
  const pinned = (state.config && state.config.pinned_courses) || [];
  const course =
    pinned.find((c) => Number(c.id) === id) ||
    state.allCourses.find((c) => Number(c.id) === id);
  if (!course) return;
  try {
    const res = await api("/api/courses/select", {
      method: "POST",
      body: JSON.stringify({
        course_id: course.id,
        course_name: course.name,
        course_code: course.course_code || "",
      }),
    });
    renderConfig(res.config);
    showToast(`Working course: ${course.name}`);
  } catch (err) {
    showToast(err.message);
  }
});

$("btnCopySebUrl").addEventListener("click", async () => {
  const url = $("sebStartUrlText").textContent.trim();
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
    showToast("Copied SEB Start URL to clipboard!");
  } catch (_) {
    showToast("Select and copy the URL manually.");
  }
});

$("btnUploadSeb").addEventListener("click", async () => {
  const file = $("sebFileInput").files[0];
  if (!file) return showToast("Choose a .seb file first.");
  const fd = new FormData();
  fd.append("file", file);
  try {
    const res = await fetch("/api/seb/upload", { method: "POST", body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Upload failed");
    renderConfig(data.config);
    showToast("Custom SEB template uploaded!");
  } catch (err) {
    showToast(err.message);
  }
});

$("btnSaveSebSettings").addEventListener("click", async () => {
  try {
    const qp = $("sebQuitPasswordInput").value.trim();
    const res = await api("/api/seb/settings", {
      method: "POST",
      body: JSON.stringify({ quit_password: qp }),
    });
    renderConfig(res.config);
    showToast(qp ? "SEB Quit Password saved." : "SEB Quit Password cleared (students can quit freely).");
  } catch (err) {
    showToast(err.message);
  }
});

$("btnClearCustomSeb").addEventListener("click", async () => {
  try {
    const res = await api("/api/seb/settings", {
      method: "POST",
      body: JSON.stringify({ clear_custom_seb: true }),
    });
    renderConfig(res.config);
    showToast("Reverted to automatic per-quiz .seb generation.");
  } catch (err) {
    showToast(err.message);
  }
});

/* ---------- Tab 2: ZIP/YAML Import, Visual Preview Editor & Export ---------- */
function setBundleBanner(bundleDir, assets) {
  state.activeBundleDir = bundleDir || null;
  const banner = $("bundleStatusBanner");
  if (bundleDir) {
    banner.classList.remove("hidden");
    const assetList = (assets || []).length
      ? ` — ${assets.length} bundled asset(s): <code>${escapeHtml(assets.slice(0, 6).join(", "))}${assets.length > 6 ? "…" : ""}</code>`
      : " (no media files in bundle)";
    banner.innerHTML = `<strong>Active Quiz Bundle:</strong> <code>quizzes/${escapeHtml(bundleDir)}/</code>${assetList}`;
    $("btnExportQuiz").textContent = "Download Updated .zip";
  } else {
    banner.classList.add("hidden");
    $("btnExportQuiz").textContent = "Download Updated .yaml";
  }
}

async function loadLocalYamlList() {
  try {
    const data = await api("/api/quizzes/local");
    const sel = $("localYamlSelect");
    const items = data.items || (data.files || []).map((f) => ({ id: f, label: f }));
    sel.innerHTML = `<option value="">Load from quizzes/ folder...</option>` +
      items.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.label)}</option>`).join("");
  } catch (_) {}
}

$("localYamlSelect").addEventListener("change", async (e) => {
  const itemId = e.target.value;
  if (!itemId) return;
  try {
    const data = await api(`/api/quizzes/local/${encodeURIComponent(itemId)}`);
    $("yamlEditor").value = data.yaml_text;
    $("quizSlugInput").value = data.slug || itemId.replace(/\.(yaml|yml)$/i, "");
    state.editingQuestionIdx = null;
    setBundleBanner(data.bundle_dir, data.assets);
    await validateYaml();
  } catch (err) {
    showToast(err.message);
  }
});

$("yamlFileInput").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    state.editingQuestionIdx = null;
    if (file.name.toLowerCase().endsWith(".zip")) {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/quizzes/import-zip", { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Could not unpack .zip bundle");
      $("yamlEditor").value = data.yaml_text;
      $("quizSlugInput").value = data.slug;
      setBundleBanner(data.bundle_dir, data.assets);
      await loadLocalYamlList();
      await validateYaml();
      showToast(`Imported bundle "${data.slug}" with ${(data.assets || []).length} asset(s)!`);
    } else {
      const text = await file.text();
      $("yamlEditor").value = text;
      $("quizSlugInput").value = file.name.replace(/\.(yaml|yml)$/i, "");
      setBundleBanner(null, []);
      await validateYaml();
    }
  } catch (err) {
    showToast(err.message, 5000);
  } finally {
    e.target.value = "";
  }
});

async function rasterizeSvgToPngDataUrl(svgString) {
  return new Promise((resolve, reject) => {
    const blob = new Blob([svgString], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const scale = 2;
      const w = Math.max(img.naturalWidth || img.width || 600, 120);
      const h = Math.max(img.naturalHeight || img.height || 360, 80);
      const canvas = document.createElement("canvas");
      canvas.width = w * scale;
      canvas.height = h * scale;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/png"));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not rasterize inline SVG diagram."));
    };
    img.src = url;
  });
}

function populateSettingsForm(qd) {
  const card = $("quizSettingsCard");
  if (!qd) {
    card.classList.add("hidden");
    return;
  }
  card.classList.remove("hidden");
  $("setQuizTitle").value = qd.title || "";
  $("setQuizType").value = qd.quiz_type || "assignment";
  $("setTimeLimit").value = qd.time_limit != null ? qd.time_limit : "";
  $("setAllowedAttempts").value = qd.allowed_attempts != null ? qd.allowed_attempts : 1;
  $("setHideResults").value = qd.hide_results || "";
  $("setShuffleAnswers").checked = Boolean(qd.shuffle_answers);
  $("setShowCorrect").checked = Boolean(qd.show_correct_answers);
  $("setOneAtATime").checked = Boolean(qd.one_question_at_a_time);
  $("setCantGoBack").checked = Boolean(qd.cant_go_back);
  $("setQuizDescription").value = qd.description || "";
}

function readSettingsIntoQuizData() {
  if (!state.quizData) return;
  state.quizData.title = $("setQuizTitle").value.trim() || "Untitled Quiz";
  state.quizData.quiz_type = $("setQuizType").value || "assignment";
  const tl = $("setTimeLimit").value.trim();
  if (tl === "") delete state.quizData.time_limit;
  else state.quizData.time_limit = Number(tl);
  const att = $("setAllowedAttempts").value.trim();
  if (att !== "") state.quizData.allowed_attempts = Number(att);
  const hr = $("setHideResults").value;
  if (hr) state.quizData.hide_results = hr;
  else delete state.quizData.hide_results;
  state.quizData.shuffle_answers = $("setShuffleAnswers").checked;
  state.quizData.show_correct_answers = $("setShowCorrect").checked;
  state.quizData.one_question_at_a_time = $("setOneAtATime").checked;
  state.quizData.cant_go_back = $("setCantGoBack").checked;
  const desc = $("setQuizDescription").value;
  if (desc.trim()) state.quizData.description = desc;
  else delete state.quizData.description;
}

function renderValidationResult(res) {
  state.lastValidation = res;
  if (res.parsed) {
    state.quizData = res.parsed;
    populateSettingsForm(state.quizData);
    $("btnSaveQuizLocal").disabled = false;
    $("btnExportQuiz").disabled = false;
  }

  const box = $("yamlValidationBox");
  box.classList.remove("hidden", "validation-ok", "validation-err");
  if (res.valid) {
    box.classList.add("validation-ok");
    const s = res.summary;
    const warnHtml = (res.warnings || []).length
      ? `<ul>${res.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}</ul>`
      : "";
    const exclNote = s.excluded_count ? ` (${s.excluded_count} toggled off)` : "";
    box.innerHTML = `<strong>Valid Quiz:</strong> ${escapeHtml(s.title)} — ${s.question_count} included question(s)${exclNote}, ${s.total_points} pts${s.inline_svg_count ? `, ${s.inline_svg_count} inline SVG diagram(s) ready to auto-rasterize` : ""}.${warnHtml}`;
    $("previewSummaryLine").textContent = `${s.question_count} of ${s.total_question_count ?? s.question_count} question(s) included · ${s.total_points} total points${exclNote}. Toggle questions on/off, edit points inline, or click Edit to modify text and answers.`;
  } else {
    box.classList.add("validation-err");
    box.innerHTML = `<strong>Validation Errors:</strong><ul>${(res.errors || []).map((e) => `<li>${escapeHtml(e)}</li>`).join("")}</ul>`;
  }

  renderPreviewList(res.preview || []);
}

async function syncQuizDataToServer({ saveToDisk = false, quiet = false } = {}) {
  if (!state.quizData) return;
  const res = await api("/api/quizzes/serialize", {
    method: "POST",
    body: JSON.stringify({
      quiz_data: state.quizData,
      slug: $("quizSlugInput").value.trim() || null,
      bundle_dir: state.activeBundleDir,
      save_to_disk: saveToDisk,
    }),
  });
  $("yamlEditor").value = res.yaml_text;
  renderValidationResult(res);
  if (saveToDisk && res.saved_path) {
    await loadLocalYamlList();
    showToast(`Saved changes to ${res.saved_path}`);
  } else if (!quiet) {
    showToast("Quiz updated.");
  }
  return res;
}

function buildQuestionEditorHtml(qRaw, idx) {
  const qType = normalizeQType(qRaw.type);
  const name = qRaw.name || qRaw.id || `Q${idx + 1}`;
  const pts = qRaw.points != null ? qRaw.points : (qType === "text_only" ? 0 : 1);
  const stemText = qRaw.stem ?? qRaw.question_text ?? qRaw.prompt ?? "";

  const typeOpts = QUESTION_TYPES.map(
    (t) => `<option value="${t.value}" ${t.value === qType ? "selected" : ""}>${escapeHtml(t.label)}</option>`
  ).join("");

  let answerSection = "";
  if (qType === "multiple_choice" || qType === "multiple_answers") {
    const inputKind = qType === "multiple_choice" ? "radio" : "checkbox";
    const choices = Array.isArray(qRaw.choices) ? qRaw.choices : [];
    const correctIndex = qRaw.correct_index != null ? Number(qRaw.correct_index) : null;
    const correctIndices = new Set((qRaw.correct_indices || []).map((i) => Number(i)));

    const normalizedChoices = choices.length
      ? choices.map((c, ci) => {
          const isObj = c && typeof c === "object";
          const text = isObj ? (c.text ?? c.html ?? "") : String(c ?? "");
          const isRight =
            (isObj && Boolean(c.correct)) ||
            (qType === "multiple_choice" && correctIndex !== null && ci === correctIndex) ||
            (qType === "multiple_answers" && correctIndices.has(ci));
          return { text, correct: isRight };
        })
      : [
          { text: "Option A", correct: true },
          { text: "Option B", correct: false },
        ];

    const rows = normalizedChoices
      .map(
        (c, ci) => `
          <div class="choice-edit-row" data-ci="${ci}">
            <label class="correct-label">
              <input type="${inputKind}" name="qCorrect_${idx}" class="qe-choice-correct" ${c.correct ? "checked" : ""} />
              Correct
            </label>
            <input type="text" class="qe-choice-text" value="${escapeHtml(c.text)}" placeholder="Choice text (LaTeX \\(...\\) supported)" />
            <button type="button" class="btn btn-danger-soft btn-xs qe-remove-choice" title="Remove choice">×</button>
          </div>`
      )
      .join("");
    answerSection = `
      <div class="field">
        <span>Answer Choices (LaTeX <code>\(...\)</code> supported)</span>
        <div class="choice-edit-list" id="qeChoiceList">${rows}</div>
        <div><button type="button" class="btn btn-secondary btn-sm" id="qeAddChoice">+ Add Choice</button></div>
      </div>`;
  } else if (qType === "true_false") {
    const rawBool = qRaw.correct !== undefined ? qRaw.correct : (qRaw.correct_answer !== undefined ? qRaw.correct_answer : qRaw.answer);
    const val = rawBool === false || String(rawBool).toLowerCase() === "false" ? "false" : "true";
    answerSection = `
      <div class="field">
        <span>Correct Answer</span>
        <div class="btn-row">
          <label class="checkbox-field"><input type="radio" name="qeTf_${idx}" value="true" ${val === "true" ? "checked" : ""} /> True</label>
          <label class="checkbox-field"><input type="radio" name="qeTf_${idx}" value="false" ${val === "false" ? "checked" : ""} /> False</label>
        </div>
      </div>`;
  } else if (qType === "short_answer") {
    const rawList = qRaw.accepted_answers || qRaw.answers || (qRaw.answer ? [qRaw.answer] : [""]);
    const answers = Array.isArray(rawList)
      ? rawList.map((item) => (item && typeof item === "object" ? (item.text || "") : String(item ?? "")))
      : [String(rawList)];
    const rows = answers
      .map(
        (ans) => `
          <div class="choice-edit-row">
            <input type="text" class="qe-short-ans" value="${escapeHtml(ans)}" placeholder="Accepted exact answer" />
            <button type="button" class="btn btn-danger-soft btn-xs qe-remove-choice" title="Remove">×</button>
          </div>`
      )
      .join("");
    answerSection = `
      <div class="field">
        <span>Accepted Answers (case-insensitive exact match)</span>
        <div class="choice-edit-list" id="qeChoiceList">${rows}</div>
        <div><button type="button" class="btn btn-secondary btn-sm" id="qeAddShortAns">+ Add Accepted Answer</button></div>
      </div>`;
  } else if (qType === "numerical") {
    const numArr = qRaw.numerical_answers || qRaw.answers;
    const first = Array.isArray(numArr) && numArr.length ? numArr[0] : qRaw.answer;
    const exact = first && typeof first === "object" ? (first.exact ?? first.value ?? "") : (first ?? "");
    const margin = first && typeof first === "object" ? (first.margin ?? qRaw.margin ?? 0) : (qRaw.margin ?? 0);
    answerSection = `
      <div class="q-editor-grid">
        <label class="field">
          <span>Exact Numerical Value</span>
          <input type="number" step="any" id="qeNumExact" value="${escapeHtml(exact)}" />
        </label>
        <label class="field">
          <span>Tolerance (± Margin)</span>
          <input type="number" step="any" id="qeNumMargin" value="${escapeHtml(margin)}" />
        </label>
      </div>`;
  } else if (qType === "matching") {
    const pairs = Array.isArray(qRaw.matches)
      ? qRaw.matches
      : (Array.isArray(qRaw.pairs) ? qRaw.pairs : [{ left: "", right: "" }]);
    const rows = pairs
      .map(
        (p) => `
          <div class="choice-edit-row">
            <input type="text" class="qe-match-left" value="${escapeHtml(p.left ?? p.prompt ?? "")}" placeholder="Left prompt" />
            <span>→</span>
            <input type="text" class="qe-match-right" value="${escapeHtml(p.right ?? p.match ?? "")}" placeholder="Right match" />
            <button type="button" class="btn btn-danger-soft btn-xs qe-remove-choice" title="Remove">×</button>
          </div>`
      )
      .join("");
    const distractors = Array.isArray(qRaw.distractors) ? qRaw.distractors.join("\n") : "";
    answerSection = `
      <div class="field">
        <span>Matching Pairs</span>
        <div class="choice-edit-list" id="qeChoiceList">${rows}</div>
        <div><button type="button" class="btn btn-secondary btn-sm" id="qeAddMatchPair">+ Add Pair</button></div>
      </div>
      <label class="field">
        <span>Extra Distractors (optional, one per line)</span>
        <textarea id="qeMatchDistractors" rows="2">${escapeHtml(distractors)}</textarea>
      </label>`;
  } else if (qType === "essay" || qType === "file_upload" || qType === "text_only") {
    answerSection = `<p class="help">No automated answer key needed for <code>${escapeHtml(qType)}</code>.</p>`;
  } else {
    answerSection = `<p class="help">Advanced type (<code>${escapeHtml(qType)}</code>): stem, name, and points can be edited here; complex blank/formula maps are preserved from YAML.</p>`;
  }

  const fbNeutral = typeof qRaw.feedback === "string" ? qRaw.feedback : (qRaw.feedback?.neutral || "");
  const fbCorrect = qRaw.correct_feedback || (typeof qRaw.feedback === "object" ? qRaw.feedback?.correct : "") || "";
  const fbIncorrect = qRaw.incorrect_feedback || (typeof qRaw.feedback === "object" ? qRaw.feedback?.incorrect : "") || "";

  return `
    <div class="q-editor" data-idx="${idx}">
      <div class="q-editor-grid">
        <label class="field">
          <span>Question Name / Label</span>
          <input type="text" id="qeName" value="${escapeHtml(name)}" />
        </label>
        <label class="field">
          <span>Question Type</span>
          <select id="qeType">${typeOpts}</select>
        </label>
        <label class="field">
          <span>Points</span>
          <input type="number" step="0.5" min="0" id="qePoints" value="${escapeHtml(pts)}" />
        </label>
      </div>

      <label class="field">
        <span>Question Text / Stem (LaTeX <code>\(...\)</code> / <code>\[...\]</code> &amp; HTML supported)</span>
        <textarea id="qeStem" rows="5">${escapeHtml(stemText)}</textarea>
      </label>

      ${answerSection}

      <details class="hint-box">
        <summary>Optional Feedback (Correct / Incorrect / General)</summary>
        <div style="margin-top:8px;">
          <label class="field"><span>Correct Feedback</span><input type="text" id="qeFbCorrect" value="${escapeHtml(fbCorrect)}" /></label>
          <label class="field"><span>Incorrect Feedback</span><input type="text" id="qeFbIncorrect" value="${escapeHtml(fbIncorrect)}" /></label>
          <label class="field"><span>General / Neutral Feedback</span><input type="text" id="qeFbNeutral" value="${escapeHtml(fbNeutral)}" /></label>
        </div>
      </details>

      <div class="btn-row">
        <button type="button" class="btn btn-primary btn-sm" id="qeSaveBtn">Apply Edit</button>
        <button type="button" class="btn btn-secondary btn-sm" id="qeCancelBtn">Cancel</button>
      </div>
    </div>`;
}

function wireQuestionEditorEvents(cardEl, idx) {
  const qRaw = state.quizData.questions[idx];
  const typeSel = cardEl.querySelector("#qeType");
  if (typeSel) {
    typeSel.addEventListener("change", () => {
      qRaw.name = cardEl.querySelector("#qeName").value.trim() || `Q${idx + 1}`;
      qRaw.stem = cardEl.querySelector("#qeStem").value;
      qRaw.points = Number(cardEl.querySelector("#qePoints").value || 0);
      qRaw.type = typeSel.value;
      renderPreviewList((state.lastValidation && state.lastValidation.preview) || []);
    });
  }

  const bindRemoveButtons = () => {
    cardEl.querySelectorAll(".qe-remove-choice").forEach((btn) => {
      btn.onclick = () => btn.closest(".choice-edit-row").remove();
    });
  };
  bindRemoveButtons();

  const addChoiceBtn = cardEl.querySelector("#qeAddChoice");
  if (addChoiceBtn) {
    addChoiceBtn.addEventListener("click", () => {
      const qType = cardEl.querySelector("#qeType").value;
      const inputKind = qType === "multiple_choice" ? "radio" : "checkbox";
      const row = document.createElement("div");
      row.className = "choice-edit-row";
      row.innerHTML = `
        <label class="correct-label">
          <input type="${inputKind}" name="qCorrect_${idx}" class="qe-choice-correct" />
          Correct
        </label>
        <input type="text" class="qe-choice-text" value="" placeholder="New choice text (LaTeX \\(...\\) supported)" />
        <button type="button" class="btn btn-danger-soft btn-xs qe-remove-choice" title="Remove choice">×</button>`;
      cardEl.querySelector("#qeChoiceList").appendChild(row);
      bindRemoveButtons();
      row.querySelector(".qe-choice-text").focus();
    });
  }

  const addShortBtn = cardEl.querySelector("#qeAddShortAns");
  if (addShortBtn) {
    addShortBtn.addEventListener("click", () => {
      const row = document.createElement("div");
      row.className = "choice-edit-row";
      row.innerHTML = `
        <input type="text" class="qe-short-ans" value="" placeholder="Accepted exact answer" />
        <button type="button" class="btn btn-danger-soft btn-xs qe-remove-choice" title="Remove">×</button>`;
      cardEl.querySelector("#qeChoiceList").appendChild(row);
      bindRemoveButtons();
      row.querySelector(".qe-short-ans").focus();
    });
  }

  const addMatchBtn = cardEl.querySelector("#qeAddMatchPair");
  if (addMatchBtn) {
    addMatchBtn.addEventListener("click", () => {
      const row = document.createElement("div");
      row.className = "choice-edit-row";
      row.innerHTML = `
        <input type="text" class="qe-match-left" value="" placeholder="Left prompt" />
        <span>→</span>
        <input type="text" class="qe-match-right" value="" placeholder="Right match" />
        <button type="button" class="btn btn-danger-soft btn-xs qe-remove-choice" title="Remove">×</button>`;
      cardEl.querySelector("#qeChoiceList").appendChild(row);
      bindRemoveButtons();
      row.querySelector(".qe-match-left").focus();
    });
  }

  cardEl.querySelector("#qeCancelBtn").addEventListener("click", () => {
    state.editingQuestionIdx = null;
    renderPreviewList((state.lastValidation && state.lastValidation.preview) || []);
  });

  cardEl.querySelector("#qeSaveBtn").addEventListener("click", async () => {
    const qType = cardEl.querySelector("#qeType").value;
    const updated = { ...qRaw };
    updated.name = cardEl.querySelector("#qeName").value.trim() || `Q${idx + 1}`;
    updated.type = qType;
    updated.points = Number(cardEl.querySelector("#qePoints").value || 0);
    updated.stem = cardEl.querySelector("#qeStem").value;
    delete updated.prompt;
    delete updated.question_text;

    if (qType === "multiple_choice" || qType === "multiple_answers") {
      const rows = Array.from(cardEl.querySelectorAll("#qeChoiceList .choice-edit-row"));
      const origChoices = Array.isArray(qRaw.choices) ? qRaw.choices : [];
      updated.choices = rows
        .map((row, ri) => {
          const text = row.querySelector(".qe-choice-text").value;
          const correct = row.querySelector(".qe-choice-correct").checked;
          const prevObj = origChoices[ri] && typeof origChoices[ri] === "object" ? origChoices[ri] : {};
          const entry = { ...prevObj, text };
          if (correct) entry.correct = true;
          else delete entry.correct;
          return entry;
        })
        .filter((c) => c.text.trim() !== "" || c.image || c.diagram_svg);
      delete updated.correct_index;
      delete updated.correct_indices;
    } else if (qType === "true_false") {
      const checked = cardEl.querySelector(`input[name="qeTf_${idx}"]:checked`);
      updated.correct = checked ? checked.value === "true" : true;
      delete updated.correct_answer;
      delete updated.answer;
    } else if (qType === "short_answer") {
      const vals = Array.from(cardEl.querySelectorAll(".qe-short-ans"))
        .map((el) => el.value.trim())
        .filter(Boolean);
      updated.accepted_answers = vals;
      delete updated.answers;
      delete updated.answer;
    } else if (qType === "numerical") {
      updated.answer = Number(cardEl.querySelector("#qeNumExact").value || 0);
      updated.margin = Number(cardEl.querySelector("#qeNumMargin").value || 0);
      delete updated.numerical_answers;
      delete updated.answers;
    } else if (qType === "matching") {
      const rows = Array.from(cardEl.querySelectorAll("#qeChoiceList .choice-edit-row"));
      updated.matches = rows
        .map((row) => ({
          left: row.querySelector(".qe-match-left").value.trim(),
          right: row.querySelector(".qe-match-right").value.trim(),
        }))
        .filter((p) => p.left && p.right);
      delete updated.pairs;
      const dist = cardEl
        .querySelector("#qeMatchDistractors")
        .value.split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      if (dist.length) updated.distractors = dist;
      else delete updated.distractors;
    }

    const fbC = cardEl.querySelector("#qeFbCorrect").value.trim();
    const fbI = cardEl.querySelector("#qeFbIncorrect").value.trim();
    const fbN = cardEl.querySelector("#qeFbNeutral").value.trim();
    if (fbN) updated.feedback = fbN;
    else delete updated.feedback;
    if (fbC) updated.correct_feedback = fbC;
    else delete updated.correct_feedback;
    if (fbI) updated.incorrect_feedback = fbI;
    else delete updated.incorrect_feedback;

    state.quizData.questions[idx] = updated;
    state.editingQuestionIdx = null;
    try {
      await syncQuizDataToServer();
    } catch (err) {
      showToast(err.message, 5000);
    }
  });
}

function renderPreviewList(previewQuestions) {
  const previewCard = $("yamlPreviewCard");
  const list = $("yamlPreviewList");
  const rawQuestions = (state.quizData && state.quizData.questions) || [];

  if (!previewQuestions.length && !rawQuestions.length) {
    previewCard.classList.add("hidden");
    return;
  }

  previewCard.classList.remove("hidden");
  list.innerHTML = previewQuestions
    .map((q, idx) => {
      const qRaw = rawQuestions[idx];
      const isIncluded = !qRaw || qRaw.included !== false;
      const isEditing = state.editingQuestionIdx === idx && qRaw;

      if (isEditing) {
        return `
          <div class="preview-item editing" data-idx="${idx}">
            <div class="preview-item-head">
              <div class="preview-item-title"><strong>Editing Q${idx + 1}</strong></div>
            </div>
            ${buildQuestionEditorHtml(qRaw, idx)}
          </div>`;
      }

      const answers = q.answers || [];
      const choicesHtml = answers.length
        ? `<ul class="preview-choices">${answers
            .map((a) => {
              const isRight = Number(a.answer_weight) > 0;
              const body =
                a.answer_html ||
                escapeHtml(
                  a.answer_text ||
                    (a.answer_match_left || a.answer_match_right
                      ? `${a.answer_match_left || ""} → ${a.answer_match_right || ""}`
                      : "") ||
                    (a.answer_exact != null ? `${a.answer_exact} ± ${a.answer_error_margin ?? 0}` : "") ||
                    JSON.stringify(a)
                );
              return `<li class="${isRight ? "correct" : ""}">${body}</li>`;
            })
            .join("")}</ul>`
        : "";

      const canEdit = Boolean(qRaw);
      const actionsHtml = canEdit
        ? `
          <div class="preview-item-actions">
            <label class="include-toggle ${isIncluded ? "is-on" : "is-off"}" title="Toggle whether this question is included in the quiz">
              <input type="checkbox" class="btn-q-toggle" data-idx="${idx}" ${isIncluded ? "checked" : ""} />
              ${isIncluded ? "Included" : "Excluded"}
            </label>
            <label class="pts-inline-wrap">
              Pts:
              <input type="number" step="0.5" min="0" class="pts-inline-input" data-idx="${idx}" value="${q.points_possible ?? 0}" />
            </label>
            <button type="button" class="btn btn-secondary btn-xs btn-q-up" data-idx="${idx}" ${idx === 0 ? "disabled" : ""} title="Move up">↑</button>
            <button type="button" class="btn btn-secondary btn-xs btn-q-down" data-idx="${idx}" ${idx === previewQuestions.length - 1 ? "disabled" : ""} title="Move down">↓</button>
            <button type="button" class="btn btn-primary btn-xs btn-q-edit" data-idx="${idx}">Edit</button>
          </div>`
        : `<span>${q.points_possible} pt(s)</span>`;

      const excludedBadge = !isIncluded ? `<span class="badge-excluded">Excluded</span>` : "";

      return `
        <div class="preview-item ${isIncluded ? "" : "excluded"}" data-idx="${idx}">
          <div class="preview-item-head">
            <div class="preview-item-title">
              <strong>Q${idx + 1}: ${escapeHtml(q.question_name)}</strong>
              <span class="type-tag">${escapeHtml(normalizeQType(q.question_type))}</span>
              ${excludedBadge}
            </div>
            ${actionsHtml}
          </div>
          <div>${q.question_text}</div>
          ${choicesHtml}
        </div>`;
    })
    .join("");

  if (state.editingQuestionIdx !== null) {
    const editCard = list.querySelector(`.preview-item.editing[data-idx="${state.editingQuestionIdx}"]`);
    if (editCard) wireQuestionEditorEvents(editCard, state.editingQuestionIdx);
  }

  list.querySelectorAll(".btn-q-toggle").forEach((cb) => {
    cb.addEventListener("change", async () => {
      const idx = Number(cb.dataset.idx);
      if (cb.checked) {
        delete state.quizData.questions[idx].included;
      } else {
        state.quizData.questions[idx].included = false;
      }
      await syncQuizDataToServer({ quiet: true });
      showToast(cb.checked ? `Q${idx + 1} included in quiz.` : `Q${idx + 1} excluded (toggled off).`);
    });
  });

  list.querySelectorAll(".pts-inline-input").forEach((inp) => {
    inp.addEventListener("change", async () => {
      const idx = Number(inp.dataset.idx);
      const val = Number(inp.value);
      if (isNaN(val) || val < 0) return;
      state.quizData.questions[idx].points = val;
      await syncQuizDataToServer({ quiet: true });
      showToast(`Q${idx + 1} updated to ${val} pt(s).`);
    });
  });

  list.querySelectorAll(".btn-q-edit").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.editingQuestionIdx = Number(btn.dataset.idx);
      renderPreviewList((state.lastValidation && state.lastValidation.preview) || []);
    });
  });

  list.querySelectorAll(".btn-q-up").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const idx = Number(btn.dataset.idx);
      if (idx <= 0) return;
      const qs = state.quizData.questions;
      [qs[idx - 1], qs[idx]] = [qs[idx], qs[idx - 1]];
      await syncQuizDataToServer({ quiet: true });
    });
  });

  list.querySelectorAll(".btn-q-down").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const idx = Number(btn.dataset.idx);
      const qs = state.quizData.questions;
      if (idx >= qs.length - 1) return;
      [qs[idx], qs[idx + 1]] = [qs[idx + 1], qs[idx]];
      await syncQuizDataToServer({ quiet: true });
    });
  });

  if (window.MathJax && window.MathJax.typesetPromise) {
    window.MathJax.typesetPromise([list]).catch(() => {});
  }
}

async function validateYaml() {
  const yamlText = $("yamlEditor").value;
  if (!yamlText.trim()) return showToast("Import a .zip or .yaml quiz first.");
  const res = await api("/api/quizzes/validate", {
    method: "POST",
    body: JSON.stringify({
      yaml_text: yamlText,
      bundle_dir: state.activeBundleDir,
    }),
  });
  renderValidationResult(res);
  return res;
}

$("btnValidateYaml").addEventListener("click", () => validateYaml().catch((e) => showToast(e.message)));

$("btnApplySettings").addEventListener("click", async () => {
  readSettingsIntoQuizData();
  try {
    await syncQuizDataToServer();
  } catch (err) {
    showToast(err.message);
  }
});

// Auto-apply quiz settings on blur/change so edits are never lost
[
  "setQuizTitle",
  "setQuizType",
  "setTimeLimit",
  "setAllowedAttempts",
  "setHideResults",
  "setShuffleAnswers",
  "setShowCorrect",
  "setOneAtATime",
  "setCantGoBack",
  "setQuizDescription",
].forEach((id) => {
  $(id).addEventListener("change", () => {
    if (!state.quizData) return;
    readSettingsIntoQuizData();
    syncQuizDataToServer({ quiet: true }).catch(() => {});
  });
});

$("btnSaveQuizLocal").addEventListener("click", async () => {
  if (!state.quizData) return showToast("Load or create a quiz first.");
  readSettingsIntoQuizData();
  try {
    await syncQuizDataToServer({ saveToDisk: true });
  } catch (err) {
    showToast(err.message, 5000);
  }
});

$("btnExportQuiz").addEventListener("click", async () => {
  if (!state.quizData) return showToast("Load or create a quiz first.");
  readSettingsIntoQuizData();
  try {
    await syncQuizDataToServer({ quiet: true });
    const res = await fetch("/api/quizzes/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        yaml_text: $("yamlEditor").value,
        slug: $("quizSlugInput").value.trim() || null,
        bundle_dir: state.activeBundleDir,
      }),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || "Export failed");
    }
    const blob = await res.blob();
    const disp = res.headers.get("Content-Disposition") || "";
    const match = disp.match(/filename="([^"]+)"/);
    const filename = match ? match[1] : state.activeBundleDir ? "quiz.zip" : "quiz.yaml";
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`Downloaded ${filename}`);
  } catch (err) {
    showToast(err.message, 5000);
  }
});

$("btnCreateQuiz").addEventListener("click", async () => {
  try {
    if (state.quizData) {
      readSettingsIntoQuizData();
      await syncQuizDataToServer({ quiet: true });
    }
    const val = await validateYaml();
    if (!val || !val.valid) return showToast("Fix validation errors first.");

    const rasterized = {};
    for (const item of val.inline_svgs || []) {
      rasterized[item.key] = await rasterizeSvgToPngDataUrl(item.svg);
    }

    $("btnCreateQuiz").disabled = true;
    $("btnCreateQuiz").textContent = "Pushing to Canvas...";
    const res = await api("/api/quizzes/create", {
      method: "POST",
      body: JSON.stringify({
        yaml_text: $("yamlEditor").value,
        slug: $("quizSlugInput").value.trim() || null,
        bundle_dir: state.activeBundleDir,
        save_yaml_file: true,
        rasterized_svgs: rasterized,
      }),
    });

    const st = res.state;
    const rbox = $("createResultBox");
    rbox.classList.remove("hidden");
    rbox.innerHTML = `
      <strong>Created Unpublished Quiz:</strong> ${escapeHtml(st.title)} (${st.question_count} questions, ${st.points_possible} pts, ${res.uploaded_assets_count} uploaded media asset(s)).<br />
      <a href="${escapeHtml(st.preview_url)}" target="_blank" rel="noopener">Open Canvas Preview →</a>
      &nbsp;|&nbsp; Ready in <strong>Tab 3: Classroom Open &amp; Seal</strong>.
    `;
    await loadQuizStates();
    showToast("Quiz pushed to Canvas (unpublished)!");
  } catch (err) {
    showToast(err.message, 5000);
  } finally {
    $("btnCreateQuiz").disabled = false;
    $("btnCreateQuiz").textContent = "Push Unpublished Quiz to Canvas";
  }
});

/* ---------- Tab 3: Classroom Open, 4-Digit Rotate & Live Counter ---------- */
async function loadQuizStates() {
  try {
    const data = await api("/api/states");
    state.quizStates = data.states || [];
    renderStateCards();
    populateReportSelect();
  } catch (_) {}
}

function renderStateCards() {
  const wrap = $("quizStateList");
  if (!state.quizStates.length) {
    wrap.innerHTML = `<p class="help">No quizzes created for the active course yet. Push one in Tab 2 first.</p>`;
    $("activeExamControls").classList.add("hidden");
    return;
  }
  wrap.innerHTML = state.quizStates
    .map((s) => {
      const sel = s.slug === state.selectedSlug ? "selected" : "";
      const badgeClass = `badge-${s.status || "draft"}`;
      return `
        <div class="state-card ${sel}" data-slug="${escapeHtml(s.slug)}">
          <span class="badge ${badgeClass}">${escapeHtml(s.status || "draft")}</span>
          <div style="font-weight:700;margin-top:6px;">${escapeHtml(s.title)}</div>
          <div style="font-size:0.8rem;color:#64748b;">${s.question_count} Qs · ${s.points_possible} pts · slug: ${escapeHtml(s.slug)}</div>
        </div>`;
    })
    .join("");

  wrap.querySelectorAll(".state-card").forEach((card) => {
    card.addEventListener("click", () => selectQuizForClassroom(card.dataset.slug));
  });

  if (state.selectedSlug) {
    const exists = state.quizStates.find((s) => s.slug === state.selectedSlug);
    if (exists) renderSelectedQuizState(exists);
  }
}

function selectQuizForClassroom(slug) {
  state.selectedSlug = slug;
  const st = state.quizStates.find((s) => s.slug === slug);
  if (!st) return;
  renderStateCards();
  renderSelectedQuizState(st);
  pollLiveStatus();
  startLivePolling();
}

function renderSelectedQuizState(st) {
  $("activeExamControls").classList.remove("hidden");
  const badge = $("liveStatusBadge");
  badge.textContent = (st.status || "draft").toUpperCase();
  badge.className = `badge badge-${st.status || "draft"}`;
  $("liveQuizTitle").textContent = st.title;
  $("liveQuizMeta").textContent = `Quiz ID: ${st.quiz_id} · ${st.question_count} question(s) · ${st.points_possible} pts`;
  $("livePreviewLink").href = st.preview_url || st.html_url;

  // Instructor panel ALWAYS displays the active 4-digit code once opened or rotated (for latecomers)
  if (st.status === "open") {
    $("liveCodeLabel").textContent = "Current 4-Digit Access Code (Open)";
    $("liveAccessCode").textContent = st.access_code || "—";
  } else if (st.status === "sealed") {
    $("liveCodeLabel").textContent = "Rotated 4-Digit Code (Give to Latecomers)";
    $("liveAccessCode").textContent = st.access_code || "—";
  } else {
    $("liveCodeLabel").textContent = "Access Code (Unpublished Draft)";
    $("liveAccessCode").textContent = "(UNPUBLISHED)";
  }

  const prevEl = $("livePrevCodes");
  const history = st.previous_codes || [];
  if (history.length) {
    prevEl.classList.remove("hidden");
    prevEl.textContent = `Previous codes: ${history.join(", ")}`;
  } else {
    prevEl.classList.add("hidden");
  }

  // Projector mode hides the rotated code once sealed so latecomers must ask the instructor
  $("projTitle").textContent = st.title;
  $("projCode").textContent = st.status === "open" ? st.access_code : st.status === "sealed" ? "EXAM SEALED" : "NOT OPEN";
  $("projStatusLabel").textContent =
    st.status === "open"
      ? "ENTER ACCESS CODE IN SAFE EXAM BROWSER"
      : st.status === "sealed"
      ? "ACCESS CODE ROTATED — ACTIVE STUDENTS CONTINUE UNINTERRUPTED"
      : "WAITING TO OPEN";
  state.projOpenedAt = st.opened_at ? new Date(st.opened_at) : null;
}

async function pollLiveStatus() {
  if (!state.selectedSlug) return;
  try {
    const data = await api(`/api/quizzes/${encodeURIComponent(state.selectedSlug)}/live`);
    const started = data.started_count || 0;
    $("liveCounterValue").textContent = `${started}`;
    $("liveCounterSub").textContent = `${data.in_progress_count} in progress · ${data.completed_count} submitted`;
    $("livePolledAt").textContent = `Last updated: ${new Date().toLocaleTimeString()}`;
    $("projCounter").textContent = `${started} ${started === 1 ? "student" : "students"} started`;
  } catch (err) {
    $("livePolledAt").textContent = `Poll error: ${err.message}`;
  }
}

function startLivePolling() {
  clearInterval(state.livePollTimer);
  state.livePollTimer = setInterval(pollLiveStatus, 3000);
}

$("btnRefreshStates").addEventListener("click", loadQuizStates);
$("btnPollNow").addEventListener("click", () => {
  pollLiveStatus();
  showToast("Refreshed live student count.");
});

$("btnOpenExam").addEventListener("click", async () => {
  if (!state.selectedSlug) return;
  try {
    const code = $("customCodeInput").value.trim() || null;
    const res = await api(`/api/quizzes/${encodeURIComponent(state.selectedSlug)}/open`, {
      method: "POST",
      body: JSON.stringify({ custom_code: code }),
    });
    $("customCodeInput").value = "";
    await loadQuizStates();
    renderSelectedQuizState(res.state);
    pollLiveStatus();
    startLivePolling();
    showToast(`Exam OPEN! 4-digit code: ${res.state.access_code}`);
  } catch (err) {
    showToast(err.message);
  }
});

async function handleSeal() {
  if (!state.selectedSlug) return;
  try {
    const res = await api(`/api/quizzes/${encodeURIComponent(state.selectedSlug)}/seal`, {
      method: "POST",
    });
    await loadQuizStates();
    renderSelectedQuizState(res.state);
    showToast(`Code rotated to ${res.state.access_code}! Active students are uninterrupted.`, 4500);
  } catch (err) {
    showToast(err.message);
  }
}

$("btnSealExam").addEventListener("click", handleSeal);
$("btnProjSeal").addEventListener("click", handleSeal);

$("btnEnterProjector").addEventListener("click", () => {
  $("projectorOverlay").classList.remove("hidden");
  pollLiveStatus();
  clearInterval(state.projClockTimer);
  state.projClockTimer = setInterval(() => {
    if (!state.projOpenedAt) {
      $("projTimer").textContent = "00:00";
      return;
    }
    const sec = Math.max(0, Math.floor((Date.now() - state.projOpenedAt.getTime()) / 1000));
    const mm = String(Math.floor(sec / 60)).padStart(2, "0");
    const ss = String(sec % 60).padStart(2, "0");
    $("projTimer").textContent = `${mm}:${ss}`;
  }, 1000);
});

$("btnExitProjector").addEventListener("click", () => {
  $("projectorOverlay").classList.add("hidden");
  clearInterval(state.projClockTimer);
});

/* ---------- Tab 4: Post-Exam Audit & Regrade (MathJax Choices) ---------- */
function populateReportSelect() {
  const sel = $("reportQuizSelect");
  const prev = sel.value;
  sel.innerHTML = `<option value="">Select a quiz...</option>` +
    state.quizStates
      .map((s) => `<option value="${escapeHtml(s.slug)}">${escapeHtml(s.title)} (${escapeHtml(s.slug)})</option>`)
      .join("");
  if (prev) sel.value = prev;
}

$("btnLoadReport").addEventListener("click", async () => {
  const slug = $("reportQuizSelect").value;
  if (!slug) return showToast("Select a quiz first.");
  $("btnLoadReport").disabled = true;
  $("btnLoadReport").textContent = "Loading...";
  try {
    const rep = await api(`/api/quizzes/${encodeURIComponent(slug)}/report`);
    state.currentReport = rep;
    state.lastDryRun = null;
    $("btnApplyRegrade").disabled = true;
    $("dryRunContainer").classList.add("hidden");
    renderReport(rep);
  } catch (err) {
    showToast(err.message, 5000);
  } finally {
    $("btnLoadReport").disabled = false;
    $("btnLoadReport").textContent = "Load Report";
  }
});

function renderReport(rep) {
  $("reportContent").classList.remove("hidden");
  const st = rep.stats;
  $("reportKpis").innerHTML = `
    <div class="kpi"><div class="label">Submissions</div><div class="val">${st.submission_count}</div></div>
    <div class="kpi"><div class="label">Mean Score</div><div class="val">${st.mean ?? "—"} / ${st.points_possible}</div></div>
    <div class="kpi"><div class="label">Median</div><div class="val">${st.median ?? "—"}</div></div>
    <div class="kpi"><div class="label">Range</div><div class="val">${st.min ?? "—"} – ${st.max ?? "—"}</div></div>
    <div class="kpi"><div class="label">Page-Blur Flags</div><div class="val">${rep.events_available ? rep.blur_flags.length : "N/A"}</div></div>
  `;

  const notice = $("eventsNoticeBox");
  if (!rep.events_available && rep.events_notice) {
    notice.classList.remove("hidden");
    notice.textContent = rep.events_notice;
  } else {
    notice.classList.add("hidden");
  }

  const blurSec = $("blurFlagsSection");
  if (rep.events_available && rep.blur_flags.length) {
    blurSec.classList.remove("hidden");
    $("blurFlagsTable").querySelector("tbody").innerHTML = rep.blur_flags
      .map(
        (b) => `<tr>
          <td>${escapeHtml(b.name)}</td>
          <td><strong>${b.blur_count}</strong></td>
          <td>${escapeHtml(b.started_at || "")}</td>
          <td>${escapeHtml(b.finished_at || "")}</td>
        </tr>`
      )
      .join("");
  } else {
    blurSec.classList.add("hidden");
  }

  const tbody = $("itemAnalysisTable").querySelector("tbody");
  tbody.innerHTML = (rep.item_analysis || [])
    .map((q) => {
      const acc = q.accuracy !== null ? `${(q.accuracy * 100).toFixed(1)}%` : "N/A";
      const wrongChoices = (q.answers || []).filter((a) => Number(a.weight || a.answer_weight || 0) === 0);
      const counts = q.choice_counts || {};

      const choicePills = wrongChoices.length
        ? `<div class="choice-pill-list">
            ${wrongChoices
              .map((a) => {
                const rawText = a.text || a.answer_text || stripHtml(a.html || a.answer_html || "");
                const displayHtml = a.html || a.answer_html || escapeHtml(rawText);
                const pickedCount = counts[rawText] ?? counts[stripHtml(displayHtml)] ?? null;
                const countBadge = pickedCount !== null ? `<span class="choice-count">${pickedCount} picked</span>` : "";
                return `
                  <label class="choice-pill">
                    <input type="checkbox" class="extra-choice-cb" data-qid="${q.question_id}" value="${escapeHtml(rawText)}" />
                    <span class="choice-pill-body">${displayHtml}</span>
                    ${countBadge}
                  </label>`;
              })
              .join("")}
          </div>`
        : `<span class="help">—</span>`;

      return `
        <tr class="${q.flagged_low_accuracy ? "row-flagged" : ""}">
          <td><strong>${escapeHtml(q.question_name)}</strong></td>
          <td>${escapeHtml(q.question_type)}</td>
          <td>${q.points_possible}</td>
          <td>${acc}</td>
          <td><input type="checkbox" class="drop-q-check" data-qid="${q.question_id}" /></td>
          <td>${choicePills}</td>
        </tr>`;
    })
    .join("");

  if (window.MathJax && window.MathJax.typesetPromise) {
    window.MathJax.typesetPromise([tbody]).catch(() => {});
  }
}

function collectRegradePayload() {
  const dropIds = Array.from(document.querySelectorAll(".drop-q-check:checked")).map((el) =>
    Number(el.dataset.qid)
  );
  const extraChoices = {};
  document.querySelectorAll(".extra-choice-cb:checked").forEach((cb) => {
    const qid = Number(cb.dataset.qid);
    if (!extraChoices[qid]) extraChoices[qid] = [];
    if (cb.value) extraChoices[qid].push(cb.value);
  });
  return {
    drop_question_ids: dropIds,
    accept_extra_choices: extraChoices,
    linear_scale: Number($("curveScale").value || 1.0),
    flat_bonus: Number($("curveBonus").value || 0.0),
    cap_at_max: $("curveCapMax").checked,
  };
}

$("btnDryRunRegrade").addEventListener("click", async () => {
  const slug = $("reportQuizSelect").value;
  if (!slug) return;
  try {
    const diff = await api(`/api/quizzes/${encodeURIComponent(slug)}/regrade/dry-run`, {
      method: "POST",
      body: JSON.stringify(collectRegradePayload()),
    });
    state.lastDryRun = diff;
    $("dryRunContainer").classList.remove("hidden");
    $("dryRunSummary").innerHTML = `
      <strong>Dry-Run Preview:</strong> ${diff.changed_count} student(s) would change.
      Mean: <strong>${diff.before_mean ?? "—"} → ${diff.after_mean ?? "—"}</strong> |
      Median: <strong>${diff.before_median ?? "—"} → ${diff.after_median ?? "—"}</strong>
    `;
    $("dryRunTable").querySelector("tbody").innerHTML = (diff.rows || [])
      .map(
        (r) => `<tr>
          <td>${escapeHtml(r.name)}</td>
          <td>${r.original_score}</td>
          <td><strong>${r.new_score}</strong></td>
          <td class="${r.delta > 0 ? "delta-pos" : ""}">${r.delta >= 0 ? "+" : ""}${r.delta}</td>
          <td>${escapeHtml((r.reasons || []).join("; ") || "Unchanged")}</td>
        </tr>`
      )
      .join("");
    $("btnApplyRegrade").disabled = diff.changed_count === 0;
  } catch (err) {
    showToast(err.message);
  }
});

$("btnApplyRegrade").addEventListener("click", async () => {
  const slug = $("reportQuizSelect").value;
  if (!slug || !state.lastDryRun) return;
  if (!confirm(`Push adjusted scores for ${state.lastDryRun.changed_count} student(s) to the Canvas Gradebook?`)) {
    return;
  }
  $("btnApplyRegrade").disabled = true;
  $("btnApplyRegrade").textContent = "Pushing to Gradebook...";
  try {
    const res = await api(`/api/quizzes/${encodeURIComponent(slug)}/regrade/apply`, {
      method: "POST",
      body: JSON.stringify(collectRegradePayload()),
    });
    const app = res.applied;
    showToast(`Updated ${app.updated_count} student grade(s) in Canvas!`, 5000);
    if (app.errors && app.errors.length) {
      alert(`Some updates failed:\n${app.errors.map((e) => `${e.name}: ${e.error}`).join("\n")}`);
    }
  } catch (err) {
    showToast(err.message, 5000);
  } finally {
    $("btnApplyRegrade").disabled = false;
    $("btnApplyRegrade").textContent = "Push Adjusted Scores to Canvas";
  }
});

init();
