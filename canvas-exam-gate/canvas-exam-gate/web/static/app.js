/* Canvas Exam Gate — Frontend Controller */

const state = {
  config: null,
  courses: [],
  quizStates: [],
  selectedSlug: null,
  livePollTimer: null,
  projClockTimer: null,
  projOpenedAt: null,
  lastValidation: null,
  currentReport: null,
  lastDryRun: null,
};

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
  $("campusIpInput").value = cfg.campus_ip_filter || "";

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

  const pillIp = $("pillIp");
  if (cfg.campus_ip_filter) {
    pillIp.textContent = `IP: ${cfg.campus_ip_filter}`;
    pillIp.className = "pill pill-ok";
  } else {
    pillIp.textContent = "IP filter: unset";
    pillIp.className = "pill pill-warn";
  }

  const sebMap = cfg.course_seb_files || {};
  const seb = cfg.active_course_id ? sebMap[String(cfg.active_course_id)] : null;
  if (seb) {
    $("sebStatus").innerHTML = `Uploaded: <strong>${escapeHtml(seb.file_name)}</strong> — <a href="${escapeHtml(seb.download_url)}" target="_blank" rel="noopener">Canvas File Link</a>`;
  } else {
    $("sebStatus").textContent = "No SEB file uploaded for this course yet.";
  }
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

/* ---------- Tab 1: Setup, Courses, IP, SEB ---------- */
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
    renderConfig(res.config);
    populateCourseSelect(res.courses, res.config.active_course_id);
    $("setupFeedback").textContent = `Connected as ${res.user.name}. Found ${res.courses.length} active instructor/grader course(s).`;
    showToast("Connected to Canvas!");
  } catch (err) {
    $("setupFeedback").textContent = `Error: ${err.message}`;
  }
});

function populateCourseSelect(courses, activeId) {
  state.courses = courses;
  const sel = $("courseSelect");
  if (!courses.length) {
    sel.innerHTML = `<option value="">No active instructor/grader courses found</option>`;
    return;
  }
  sel.innerHTML = courses
    .map((c) => {
      const roles = (c.roles || []).join(", ");
      const term = c.term ? ` [${c.term}]` : "";
      const selected = String(c.id) === String(activeId) ? "selected" : "";
      return `<option value="${c.id}" ${selected}>${escapeHtml(c.name)}${escapeHtml(term)} — ${escapeHtml(roles)}</option>`;
    })
    .join("");
}

async function loadCourses() {
  try {
    const data = await api("/api/courses");
    populateCourseSelect(data.courses, data.active_course_id);
  } catch (err) {
    $("courseSelect").innerHTML = `<option value="">Error loading courses: ${escapeHtml(err.message)}</option>`;
  }
}

$("btnRefreshCourses").addEventListener("click", loadCourses);

$("btnSelectCourse").addEventListener("click", async () => {
  const id = Number($("courseSelect").value);
  const course = state.courses.find((c) => c.id === id);
  if (!course) return showToast("Pick a course first.");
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
    showToast(`Active course set to ${course.name}`);
  } catch (err) {
    showToast(err.message);
  }
});

$("btnDetectIp").addEventListener("click", async () => {
  $("ipFeedback").textContent = "Detecting outward IP...";
  try {
    const info = await api("/api/ip/detect");
    $("campusIpInput").value = info.recommended;
    $("campusIpInput").dataset.detectedIp = info.ip;
    const box = $("ipSuggestions");
    box.classList.remove("hidden");
    box.innerHTML = `
      <span class="ip-chip" data-cidr="${escapeHtml(info.cidr_24)}">Recommended /24: ${escapeHtml(info.cidr_24)}</span>
      <span class="ip-chip" data-cidr="${escapeHtml(info.cidr_exact)}">Exact IP /32: ${escapeHtml(info.cidr_exact)}</span>
      <span class="ip-chip" data-cidr="${escapeHtml(info.cidr_16)}">Broad Campus /16: ${escapeHtml(info.cidr_16)}</span>
    `;
    box.querySelectorAll(".ip-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        $("campusIpInput").value = chip.dataset.cidr;
      });
    });
    $("ipFeedback").textContent = `Detected outward IP ${info.ip}${info.org ? " (" + info.org + ")" : ""}. Click "Save IP Filter" to store it in config.json.`;
  } catch (err) {
    $("ipFeedback").textContent = `Detection failed: ${err.message}`;
  }
});

$("btnSaveIp").addEventListener("click", async () => {
  try {
    const res = await api("/api/ip/save", {
      method: "POST",
      body: JSON.stringify({
        campus_ip_filter: $("campusIpInput").value.trim(),
        detected_ip: $("campusIpInput").dataset.detectedIp || "",
      }),
    });
    renderConfig(res.config);
    $("ipFeedback").textContent = res.message + " Saved to config.json.";
    showToast("Campus IP filter saved!");
  } catch (err) {
    $("ipFeedback").textContent = `Error: ${err.message}`;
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
    showToast("SEB file uploaded to Canvas Files!");
  } catch (err) {
    showToast(err.message);
  }
});

/* ---------- Tab 2: YAML Editor, Validation & Browser SVG->PNG Rasterizer ---------- */
async function loadLocalYamlList() {
  try {
    const data = await api("/api/quizzes/local");
    const sel = $("localYamlSelect");
    sel.innerHTML = `<option value="">Load from quizzes/ folder...</option>` +
      data.files.map((f) => `<option value="${escapeHtml(f)}">${escapeHtml(f)}</option>`).join("");
  } catch (_) {}
}

$("localYamlSelect").addEventListener("change", async (e) => {
  const fname = e.target.value;
  if (!fname) return;
  try {
    const data = await api(`/api/quizzes/local/${encodeURIComponent(fname)}`);
    $("yamlEditor").value = data.yaml_text;
    $("quizSlugInput").value = fname.replace(/\.(yaml|yml)$/i, "");
    await validateYaml();
  } catch (err) {
    showToast(err.message);
  }
});

$("yamlFileInput").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const text = await file.text();
  $("yamlEditor").value = text;
  $("quizSlugInput").value = file.name.replace(/\.(yaml|yml)$/i, "");
  await validateYaml();
});

async function rasterizeSvgToPngDataUrl(svgString) {
  return new Promise((resolve, reject) => {
    const blob = new Blob([svgString], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const scale = 2; // Crisp 2x retina PNG for Canvas + SEB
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
    img.onerror = (e) => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not rasterize inline SVG diagram."));
    };
    img.src = url;
  });
}

async function validateYaml() {
  const yamlText = $("yamlEditor").value;
  if (!yamlText.trim()) return showToast("Paste or load a YAML quiz first.");
  const res = await api("/api/quizzes/validate", {
    method: "POST",
    body: JSON.stringify({ yaml_text: yamlText }),
  });
  state.lastValidation = res;

  const box = $("yamlValidationBox");
  box.classList.remove("hidden", "validation-ok", "validation-err");
  if (res.valid) {
    box.classList.add("validation-ok");
    const s = res.summary;
    const warnHtml = res.warnings.length
      ? `<ul>${res.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}</ul>`
      : "";
    box.innerHTML = `<strong>Valid Quiz:</strong> ${escapeHtml(s.title)} — ${s.question_count} question(s), ${s.total_points} pts${s.inline_svg_count ? `, ${s.inline_svg_count} inline SVG diagram(s) ready to auto-rasterize to PNG` : ""}.${warnHtml}`;
  } else {
    box.classList.add("validation-err");
    box.innerHTML = `<strong>Validation Errors:</strong><ul>${res.errors.map((e) => `<li>${escapeHtml(e)}</li>`).join("")}</ul>`;
  }

  const previewCard = $("yamlPreviewCard");
  const list = $("yamlPreviewList");
  if (res.preview && res.preview.length) {
    previewCard.classList.remove("hidden");
    list.innerHTML = res.preview
      .map((q, idx) => {
        const answers = q.answers || [];
        const choicesHtml = answers.length
          ? `<ul class="preview-choices">${answers
              .map((a) => {
                const isRight = Number(a.answer_weight) > 0;
                const body = a.answer_html || escapeHtml(a.answer_text || `${a.answer_match_left || ""} → ${a.answer_match_right || ""}` || JSON.stringify(a));
                return `<li class="${isRight ? "correct" : ""}">${body}</li>`;
              })
              .join("")}</ul>`
          : "";
        return `
          <div class="preview-item">
            <div class="preview-item-head">
              <strong>Q${idx + 1}: ${escapeHtml(q.question_name)}</strong>
              <span>${escapeHtml(q.question_type)} · ${q.points_possible} pt(s)</span>
            </div>
            <div>${q.question_text}</div>
            ${choicesHtml}
          </div>`;
      })
      .join("");
    if (window.MathJax && window.MathJax.typesetPromise) {
      window.MathJax.typesetPromise([list]).catch(() => {});
    }
  } else {
    previewCard.classList.add("hidden");
  }
  return res;
}

$("btnValidateYaml").addEventListener("click", () => validateYaml().catch((e) => showToast(e.message)));

$("btnCreateQuiz").addEventListener("click", async () => {
  try {
    const val = await validateYaml();
    if (!val || !val.valid) return showToast("Fix YAML validation errors first.");

    // Rasterize any inline SVG diagrams in the browser so Canvas never strips them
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
        save_yaml_file: true,
        use_ip_filter: $("useIpFilterCheck").checked,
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

/* ---------- Tab 3: Classroom Open & Seal + Projector Mode ---------- */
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
  $("liveQuizMeta").textContent = `Quiz ID: ${st.quiz_id} · IP Filter: ${st.ip_filter || "None (dry run)"}`;
  $("livePreviewLink").href = st.preview_url || st.html_url;
  $("liveAccessCode").textContent = st.status === "open" ? st.access_code : st.status === "sealed" ? "(SEALED)" : "(UNPUBLISHED)";

  // Sync Projector Mode elements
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
    const total = data.total_students || 0;
    const pct = total > 0 ? Math.min(100, Math.round((started / total) * 100)) : 0;
    $("liveCounterValue").textContent = `${started} / ${total}`;
    $("liveProgressFill").style.width = `${pct}%`;
    $("liveCounterSub").textContent = `${data.in_progress_count} in progress · ${data.completed_count} submitted`;
    $("projCounter").textContent = `${started} / ${total} students started`;
    $("projBarFill").style.width = `${pct}%`;
  } catch (_) {}
}

function startLivePolling() {
  clearInterval(state.livePollTimer);
  state.livePollTimer = setInterval(pollLiveStatus, 5000);
}

$("btnRefreshStates").addEventListener("click", loadQuizStates);

$("btnOpenExam").addEventListener("click", async () => {
  if (!state.selectedSlug) return;
  try {
    const code = $("customCodeInput").value.trim() || null;
    const res = await api(`/api/quizzes/${encodeURIComponent(state.selectedSlug)}/open`, {
      method: "POST",
      body: JSON.stringify({ custom_code: code }),
    });
    await loadQuizStates();
    renderSelectedQuizState(res.state);
    pollLiveStatus();
    startLivePolling();
    showToast(`Exam OPEN! Code: ${res.state.access_code}`);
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
    showToast("Exam SEALED! Active students are uninterrupted.");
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

/* ---------- Tab 4: Post-Exam Audit & Regrade ---------- */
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
      const choiceSelect = wrongChoices.length
        ? `<select class="extra-choice-select" data-qid="${q.question_id}">
            <option value="">None</option>
            ${wrongChoices
              .map((a) => {
                const txt = a.text || a.answer_text || "";
                return `<option value="${escapeHtml(txt)}">${escapeHtml(txt.slice(0, 70))}</option>`;
              })
              .join("")}
          </select>`
        : `<span class="help">—</span>`;
      return `
        <tr class="${q.flagged_low_accuracy ? "row-flagged" : ""}">
          <td><strong>${escapeHtml(q.question_name)}</strong></td>
          <td>${escapeHtml(q.question_type)}</td>
          <td>${q.points_possible}</td>
          <td>${acc}</td>
          <td><input type="checkbox" class="drop-q-check" data-qid="${q.question_id}" /></td>
          <td>${choiceSelect}</td>
        </tr>`;
    })
    .join("");
}

function collectRegradePayload() {
  const dropIds = Array.from(document.querySelectorAll(".drop-q-check:checked")).map((el) =>
    Number(el.dataset.qid)
  );
  const extraChoices = {};
  document.querySelectorAll(".extra-choice-select").forEach((sel) => {
    if (sel.value) {
      extraChoices[Number(sel.dataset.qid)] = [sel.value];
    }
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
  const ok = window.confirm(
    `Push adjusted scores for ${state.lastDryRun.changed_count} student(s) directly to the Canvas Gradebook?`
  );
  if (!ok) return;
  try {
    const res = await api(`/api/quizzes/${encodeURIComponent(slug)}/regrade/apply`, {
      method: "POST",
      body: JSON.stringify(collectRegradePayload()),
    });
    showToast(`Updated ${res.applied.updated_count} Gradebook score(s)!`);
  } catch (err) {
    showToast(err.message, 5000);
  }
});

init();
