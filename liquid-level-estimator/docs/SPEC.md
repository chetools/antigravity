# Engineering Handoff Specification: iPhone Safari WebGPU Liquid-Level Estimator

**Prepared for:** ItemType Gravity  
**Target Platform:** iPhone Safari (Client-Side Web App / PWA, Zero Backend)  
**Core Method:** Two-Phase Fixed-Cup Calibration + WebGPU Reverse Ray Tracing (Inverse Optics)

---

## 1. Executive Summary & Problem Statement

Standard computer vision and deep-learning detectors struggle to locate the liquid-air interface inside a transparent glass cup under uncontrolled room lighting, glossy walls, and partially reflective surfaces. A clear liquid has no intrinsic color—only light transport (refraction and reflection)—so specular highlights on the outer glass wall and reflections from tables frequently trigger false detections.

This application solves the problem by exploiting **known-cup inverse optics**:

1. **Phase 1 (On-Scale Calibration, done once per cup):** The user places an empty cup on a digital kitchen scale (which may have a reflective metal surface), enters the empty weight, records a guided horizontal video sweep, and repeats this across 4 to 6 water fill levels with logged weights. The app solves for a purely geometric and optical 3D digital twin of the cup—outer wall profile $R_{\text{out}}(z)$, inner wall profile $R_{\text{in}}(z)$, solid glass floor height $z_{\text{floor}}$, glass refractive index $n_{\text{glass}}$, and a weight-to-height mapping $h(m)$—saving **zero** visual appearance of the scale or room.
2. **Phase 2 (Scale-Free Measurement, anytime on any surface):** The user places the same cup on any arbitrary table, counter, or surface under different lighting and backgrounds, aligns it using a live wireframe guide, and sweeps a short 2-second arc. A **WebGPU compute shader** performs reverse ray tracing from captured keyframes through the calibrated cup model to score candidate fill heights from $0\%$ to $100\%$, outputting estimated fill percentage and liquid weight/volume locally in Safari.

---

## 2. Target Platform & iPhone Safari Constraints

All capture, pose estimation, calibration fitting, and WebGPU reverse ray tracing must run **entirely on-device in iPhone Safari** with no server upload.

| Constraint / Feature | Requirement & Engineering Guidance |
|---|---|
| **GPU Acceleration** | Target **WebGPU (`navigator.gpu`)**, enabled by default on modern iOS Safari (iOS 26 / Safari 26+ — verify exact target OS matrix at kickoff). Include runtime capability detection and a **WebGL2 fragment-shader fallback** (coarser height grid) for older iOS devices where `navigator.gpu` is unavailable. |
| **Permissions & HTTPS** | Must be served over **HTTPS**. Camera (`getUserMedia`) and IMU (`DeviceOrientationEvent.requestPermission()`) prompts must be triggered directly inside explicit user tap handlers, as iOS blocks sensor access outside user gestures. |
| **Safari Tab Memory Ceiling** | iOS Safari aggressively terminates tabs holding large buffers. Do **not** record and decode full-resolution `.mov` files in memory. Sample sharp keyframes live from the video stream, immediately crop and downscale each frame to the cup ROI plus flanking background strips (target $512 \times 384$ px or $256 \times 256$ px core), and explicitly close/release `VideoFrame` and `ImageBitmap` objects after uploading to GPU textures. |
| **Auto-Exposure & AWB Shifts** | Safari's `getUserMedia` offers limited manual exposure locking compared to native AVFoundation. Panning past a bright wall highlight typically triggers sudden brightness jumps. All cross-view and flanking-background scoring in shaders must use **zero-mean normalized cross-correlation (ZNCC)** or **normalized local gradients**, not raw RGB differences. |
| **IMU Accuracy Profile** | iPhone gravity-referenced **pitch** and **roll** are generally reliable (typically within $1^\circ\text{–}2^\circ$). Compass **yaw (heading)** drifts significantly near metal kitchen scales and steel appliances. Use IMU exclusively for pitch/roll priors and rough turn-rate gating, and refine relative yaw between keyframes visually via optical flow on the background outside the cup mask. |

---

## 3. System Architecture

Build as a static single-page TypeScript web application (e.g., Vite + TypeScript + minimal UI framework) split into five modular layers:

1. **Guided UX & Wizard Controller (`src/ui/`):** State machine driving Phase 1 (Calibration) and Phase 2 (Measurement), live camera canvas overlays (pitch bubble, framing reticle, dynamic cup wireframe, sweep progress arc), and diagnostic overlays.
2. **Capture & Sensor Engine (`src/capture/`):** Manages `getUserMedia` rear camera stream (prefer $1080\text{p}$ at $30\text{ fps}$, `facingMode: "environment"`), `DeviceOrientationEvent` low-pass filtered pitch/roll, motion-blur rejection (Laplacian variance over ROI), and angularly spaced live keyframe selection.
3. **Geometry & Pose Module (`src/vision/`):** Runs on CPU or lightweight WASM (custom TS/WASM or slim OpenCV.js build). Handles cup outer silhouette and top/bottom ellipse fitting, background-only Lucas-Kanade / ORB keypoint tracking for relative horizontal camera motion across keyframes, and Phase 1 volume-integral optimization.
4. **WebGPU Reverse Ray-Tracing Engine (`src/gpu/`):** WGSL compute pipelines for analytic ray-frustum/cylinder intersections, Snell's law refraction, Fresnel glare weighting, Total Internal Reflection (TIR) detection, multi-view + flanking-background scoring, and GPU workgroup reduction.
5. **Local Storage (`src/storage/`):** `IndexedDB` repository storing `CupProfile` JSON records (~2–5 KB each) and optional debug exports.

---

## 4. Step-by-Step User Experience (UX) Flows

### Flow A: Phase 1 — Guided On-Scale Calibration Wizard

The app guides the user linearly through creating a reusable `CupProfile`.

#### Step A0: Pre-Flight & Setup
* Check `navigator.gpu` (log active backend: `WebGPU` or `WebGL2 Fallback`).
* Single CTA button **"Enable Camera & Motion Sensors"** that requests `getUserMedia` and `DeviceOrientationEvent.requestPermission()`.
* Form fields:
  * **Cup Name** (required, e.g., `"Clear Pint Glass"`).
  * **Liquid Preset** (default: Water, $n_{\text{liquid}} = 1.333$, $\rho = 1.00\text{ g/mL}$; editable for other clear liquids).
  * **Outer Top Rim Diameter in mm** (optional but strongly recommended—locks absolute metric scale cleanly so water weights directly solve inner wall and base thickness).
  * **Scale Glare Tip Banner:** Brief dismissible note advising the user that if the scale pan is mirror-like chrome, placing a plain sheet of paper or napkin on the scale and pressing **Tare** improves bottom-edge detection without affecting weights.

#### Step A1: Empty Cup Capture ($0\%$)
1. Prompt: *"Place the empty cup on the scale, enter its weight, and keep the cup in place for all pours."*
2. Input field: **Empty cup weight $m_0$ (grams)** (or `0 g` if user tared the empty cup—store a boolean flag `isTaredWithCup` so subsequent inputs are unambiguous).
3. Launch Guided Sweep View:
   * **Pitch Gauge:** Live on-screen inclinometer guiding the user to tilt the iPhone downward between **$15^\circ$ and $22^\circ$** (turns green inside target band).
   * **Framing Box:** Center reticle sized so the cup occupies roughly $50\%\text{–}65\%$ of frame height with clear flanking background strips visible on both left and right sides.
   * **Arc Sweep Guide:** Prompts the user to smoothly pan horizontally in a **$60^\circ\text{–}90^\circ$ arc** around the cup over ~3–4 seconds while keeping the cup centered.
   * **Auto-Keyframe Capture:** Silently captures **6 to 10 crisp keyframes** spaced across the arc, rejecting blurry frames automatically and showing a filling progress ring until complete.

#### Step A2: Incremental Pour Checkpoints (4 to 6 Levels)
1. Prompt: *"Pour water to roughly the next mark without moving the cup on the scale, then enter the scale reading."*
2. Recommended guided checkpoint targets shown on a visual cup meter: **$\approx 15\%$, $35\%$, $60\%$, $80\%$, and $95\%$** (minimum 4 pours; allow up to 8 for higher precision on strongly curved cups).
3. At each checkpoint $k$:
   * User enters total weight $m_k$ (app displays computed net water weight $\Delta m_k = m_k - m_0$ and rejects non-increasing values).
   * User repeats the guided horizontal arc sweep ($15^\circ\text{–}22^\circ$ pitch, 6–8 keyframes).
   * **Instant Sanity Check:** Because the cup remains stationary on the scale between pours, the app compares the current sweep against the empty-cup sweep at matched pitch/yaw intervals to highlight the detected waterline preview immediately. User taps **"Looks Good — Next Pour"** or **"Retake Sweep"**.

#### Step A3: Solve, Verify & Save Profile
1. App runs the Phase 1 Calibration Solver (Section 6.1) to fit $R_{\text{out}}(z)$, $R_{\text{in}}(z)$, $z_{\text{floor}}$, $n_{\text{glass}}$, and the monotonic lookup curve $h(m)$.
2. Displays a **Calibration Verification Card** showing:
   * Wireframe overlay of solved outer wall, inner cavity, solid base floor, and predicted waterlines on one verification keyframe per pour.
   * Fit quality indicator (Good / Fair / Retake Suggested based on volume-height residual).
3. User taps **"Save Cup Profile"** $\to$ written to `IndexedDB`. All calibration frames are immediately discarded from memory unless user opts into "Export Debug Bundle".

---

### Flow B: Phase 2 — Scale-Free Arbitrary-Position Measurement Wizard

Used anytime later on any table, counter, or lighting setup **without a scale**.

#### Step B1: Select Cup & Align
1. User selects a saved `CupProfile` from `IndexedDB`.
2. Rear camera opens with:
   * **Dynamic Parametric Wireframe Overlay:** Projects the saved cup's outer profile $R_{\text{out}}(z)$ onto the live camera feed in real time using the phone's current IMU pitch and roll.
   * **Pitch Indicator:** Guides user into the $15^\circ\text{–}22^\circ$ downward pitch sweet spot.
   * User positions the phone at roughly 2 to 3 cup heights away until the real cup silhouette aligns with the wireframe (allows pinch/slider scale match or automatic silhouette lock).

#### Step B2: Guided 2-Second Mini-Arc Capture
1. User taps **"Measure"** (or auto-starts once pitch and alignment hold steady for $0.5\text{ s}$).
2. On-screen arc meter prompts a smooth **$40^\circ\text{–}60^\circ$ horizontal pan** (~2 seconds).
3. Capture engine automatically grabs **5 to 7 sharp keyframes** spaced by visual/angular displacement, cropping each frame to the cup plus flanking background strips.
4. *Optional Quick Mode:* Provide a **"Single-Angle Fallback"** toggle if the cup sits in a cramped spot where panning is impossible (relies solely on single-view flanking-background flip + TIR + meniscus scoring, displaying a slightly wider uncertainty band).

#### Step B3: WebGPU Inference & Explainable Output
1. App estimates per-keyframe refined pose $(K, R_j, \mathbf{t}_j)$, uploads cropped RGB + gradient textures to WebGPU, and executes the two-pass reverse ray-tracing sweep (Section 7).
2. Displays the **Measurement Result Screen**:
   * **Primary Readout:** Fill percentage (e.g., `62% Full`) and calibrated mass/volume (e.g., `~186 g / 186 mL`) derived from $h(m)$.
   * **Confidence Badge:** High / Medium / Low (based on score peak prominence, multi-view agreement, and background texture energy).
   * **Interactive Diagnostic Overlay Toggle:** Overlays the predicted refracted meniscus curve, TIR band, and Fresnel glare-suppression mask directly on a captured keyframe so the user can visually verify the lock.
   * Action buttons: **"Measure Again"** and **"Adjust Pitch / Single-Shot Retry"**.

---

## 5. Data Models & Persistence (`IndexedDB`)

Store strictly geometric and optical parameters in `IndexedDB`. Never persist raw scale images or background textures inside `CupProfile`.

```typescript
export interface CupProfile {
  id: string;                      // UUID
  name: string;
  createdAtIso: string;

  // Physical & optical constants
  liquidPreset: {
    name: string;                  // e.g., "Water"
    refractiveIndex: number;       // Default 1.333
    densityGPerMl: number;         // Default 1.000
  };
  glassRefractiveIndex: number;    // Solved/default ~1.50 (bounds: 1.45 to 1.56)
  emptyWeightGrams: number;        // m_0
  rimDiameterMm: number | null;    // User-provided metric anchor (optional)

  // Normalized & metric axial geometry (z = 0 at outer base contact plane, z = heightMm at rim)
  heightMm: number;                // Metric height (exact if rimDiameterMm given, else derived from volume)
  innerFloorHeightMm: number;      // z_floor: thickness of solid glass base
  maxFillHeightMm: number;         // Usable interior height (heightMm - innerFloorHeightMm)

  // Piecewise linear or polynomial profile sampled at N axial knots (e.g., N = 16 from z=0 to z=heightMm)
  axialKnotsNorm: number[];        // [0.0, ..., 1.0]
  outerRadiusMm: number[];         // R_out(z)
  innerRadiusMm: number[];         // R_in(z)

  // Monotonic calibration lookup table for direct mass/volume reporting
  volumeCurve: Array<{
    fillPercent: number;           // 0 to 100
    heightMm: number;              // h from outer base z = 0
    volumeMl: number;              // Cumulative liquid volume
    massGrams: number;             // Cumulative liquid mass
  }>;

  calibrationDiagnostics: {
    numLevelsCaptured: number;
    rmsVolumeResidualMl: number;
    rmsHeightResidualMm: number;
  };
}

export interface CapturedKeyframe {
  frameIndex: number;
  timestampMs: number;
  width: number;                   // Cropped ROI width (e.g., 512)
  height: number;                  // Cropped ROI height (e.g., 384)
  cupBboxPx: [number, number, number, number]; // [x, y, w, h] inside cropped frame
  imuPitchRad: number;             // Gravity-referenced downward camera pitch
  imuRollRad: number;              // Gravity-referenced horizon roll
  estimatedRelativeYawRad: number; // Refined via background visual tracking
  sharpnessScore: number;          // Laplacian variance
  imageData: ImageBitmap | Uint8Array; // Released immediately after GPU texture upload
}
```

---

## 6. Core Physics & Mathematical Specification

### 6.1 Coordinate Convention & Cup Geometry
* Place the cup's rotational symmetry axis along $+z$, with its outer bottom resting plane at $z = 0$, inner cavity floor at $z = z_{\text{floor}}$, and top rim at $z = H$.
* Most drinking glasses are well modeled as a **truncated cone (frustum)** or **piecewise frustum stack**:
  $$R_{\text{out}}(z) = R_{\text{out}, 0} + s_{\text{out}} z, \qquad R_{\text{in}}(z) = R_{\text{in}, 0} + s_{\text{in}} (z - z_{\text{floor}})$$
  Using a frustum (which reduces to a cylinder when slope $s = 0$) preserves closed-form quadratic ray intersections while accurately modeling tapered pint glasses, tumblers, and wine-style stems/cups.

### 6.2 Phase 1 Calibration Solver & Metal Scale Mitigation
1. **Outer Profile $R_{\text{out}}(z)$ from Empty-Cup Sweep:**
   * Fit the outer left/right silhouette boundary curves and top rim ellipse across the empty-cup keyframes using the known IMU pitch $\alpha$ and roll $\gamma$.
   * **Metal Scale Base Clipping:** A reflective metal scale produces an inverted mirror cup below $z = 0$. Given IMU pitch $\alpha$, predict the exact elliptical curvature of the contact base at $z = 0$ and **strictly clip/ignore all pixels below the contact ellipse** so the mirror reflection cannot elongate the estimated cup height.
2. **Differential Waterline Extraction on Stationary Scale:**
   * Because the cup stays on the scale between pours, align each filled sweep $k$ to the empty-cup sweep $0$ at matched camera pitch/yaw.
   * Computing gradient-difference and optical-inversion change maps relative to the empty cup isolates each ground-truth apparent waterline height $\tilde{h}_k$ cleanly, even under strong room reflections.
3. **Solving Inner Wall $R_{\text{in}}(z)$, Solid Base $z_{\text{floor}}$, and $n_{\text{glass}}$:**
   * Each pour adds known liquid volume $\Delta V_k = (m_k - m_{k-1}) / \rho$.
   * Simultaneously optimize $(R_{\text{in}, 0}, s_{\text{in}}, z_{\text{floor}}, n_{\text{glass}})$ (via Nelder-Mead or Gauss-Newton in JS/WASM) so that:
     1. Forward-projected ray-traced meniscus curves match observed apparent heights $\tilde{h}_k$ across all calibration levels, and
     2. Integrated cavity volumes match logged scale weights:
        $$\Delta V_k = \int_{h_{k-1}}^{h_k} \pi R_{\text{in}}(z)^2 \, dz.$$
   * **Base Caustic Masking:** Once $z_{\text{floor}}$ is determined, Phase 2 shaders automatically flag rays intersecting $0 \le z \lt z_{\text{floor}}$ as solid base glass, neutralizing upward caustics whether on metal or any other surface.

### 6.3 Phase 2 Pose Estimation (Arbitrary Surface, No Markers)
For each captured keyframe $j \in \{1, \dots, M\}$:
1. Initialize camera rotation $R_j$ from filtered IMU pitch $\alpha_j$ and roll $\gamma_j$.
2. Fit the cup's 2D outer silhouette edges and top rim ellipse in keyframe $j$ against the saved $R_{\text{out}}(z)$ profile to recover camera-to-cup translation $\mathbf{t}_j$ (center alignment + distance scale) and camera focal length $f_{\text{px}}$ (using calibrated/EXIF FOV prior if available, refined by rim ellipse aspect ratio).
3. **Relative Yaw Without Compass Drift:** Mask out the cup bounding box plus a $15\%$ margin, track Shi-Tomasi / ORB features across consecutive keyframes on the surrounding table and room walls, and solve for relative horizontal camera rotation $\Delta \psi_j$ around the cup's $z$-axis.

### 6.4 Reverse Ray Tracing Equations (Per Pixel, Per Candidate Height $h$)
For each pixel $(u, v)$ inside the cup silhouette and each candidate liquid height $h \in [z_{\text{floor}}, H]$:

1. **Primary Ray Generation:**
   $$\mathbf{o} = -R^\top \mathbf{t}, \qquad \mathbf{d} = \frac{R^\top K^{-1}[u, v, 1]^\top}{\| R^\top K^{-1}[u, v, 1]^\top \|}$$
2. **Outer Wall Intersection & Fresnel Glare Weight:**
   * Solve the quadratic intersection of $\mathbf{p}(s) = \mathbf{o} + s\mathbf{d}$ with $R_{\text{out}}(z)$ for nearest hit $\mathbf{p}_1$ and outward unit normal $\mathbf{n}_1$.
   * Let $c_1 = -\mathbf{d} \cdot \mathbf{n}_1$. Compute Schlick Fresnel reflectance ($R_0 = \left(\frac{n_{\text{glass}} - 1}{n_{\text{glass}} + 1}\right)^2 \approx 0.04$):
     $$R_F(\theta_i) = R_0 + (1 - R_0)(1 - c_1)^5, \qquad W(u, v) = 1 - R_F(\theta_i)$$
   * Pixels near grazing outer walls receive low $W(u, v)$, suppressing wall and window reflections.
3. **Vector Snell's Law Refraction:**
   For any interface from medium $n_1$ to $n_2$ with $\eta = n_1 / n_2$ and normal $\mathbf{n}$ opposing incident ray $\mathbf{d}$ ($c_1 = -\mathbf{d} \cdot \mathbf{n} \ge 0$):
   $$k = 1 - \eta^2 (1 - c_1^2)$$
   * If $k \ge 0$ (transmission):
     $$\mathbf{d}' = \eta \mathbf{d} + \left(\eta c_1 - \sqrt{k}\right)\mathbf{n}$$
   * If $k \lt 0$ (**Total Internal Reflection**, e.g., water-to-air beyond critical angle $\theta_c = \arcsin(1/n_{\text{liquid}}) \approx 48.6^\circ$):
     $$\mathbf{d}' = \mathbf{d} + 2 c_1 \mathbf{n}$$
4. **Sequential Interface Traversal:**
   * Refract air $\to$ glass at outer wall $\mathbf{p}_1$.
   * Intersect inner wall $R_{\text{in}}(z)$ at $\mathbf{p}_2$. Flag solid base if $z_2 \lt z_{\text{floor}}$.
   * Determine interior medium at $\mathbf{p}_2$: air if $z_2 \gt h$, liquid if $z_{\text{floor}} \le z_2 \le h$. Refract glass $\to$ interior medium.
   * Intersect interior ray against the horizontal liquid plane $z = h$ and the far inner wall $R_{\text{in}}(z)$, taking the closer hit:
     * If the liquid plane $z = h$ is hit from the **liquid side** with $k \lt 0$, mark pixel as `ZONE_TIR_BAND` and reflect ray upward/inward.
     * If hit with $k \ge 0$, refract across liquid-air boundary and continue to far inner wall.
   * Exit through far inner wall (interior $\to$ glass) and far outer wall (glass $\to$ air) to yield exit ray $(\mathbf{p}_{\text{exit}}, \mathbf{d}_{\text{exit}})$ and zone label (`AIR`, `LIQUID`, `TIR_BAND`, `MENISCUS_EDGE`, `SOLID_BASE`).

### 6.5 Adaptive Lighting- & Background-Invariant Scoring Function
For each candidate height $h$, compute a composite score $S(h)$ across all valid non-base pixels weighted by $W(u, v)$:

$$S(h) = w_{\text{mv}}\, S_{\text{multiview}}(h) + w_{\text{flip}}\, S_{\text{flank\_flip}}(h) + w_{\text{tir}}\, S_{\text{TIR}}(h)$$

* **$S_{\text{multiview}}(h)$ (Multi-View Refractive Consistency):** Intersect exit rays $(\mathbf{p}_{\text{exit}}, \mathbf{d}_{\text{exit}})$ with a cylindrical/planar virtual background shell at estimated background distance $d_{\text{bg}}$ (default $\approx 4R$ behind cup). Reproject that background point into sibling keyframes (or compare paired exit directions) using **exposure-invariant ZNCC / normalized gradient dot-product**. At true $h$, refracted rays across views agree; outer-glass reflections disagree due to parallax mismatch.
* **$S_{\text{flank\_flip}}(h)$ (Live Flanking-Background Inversion):** Sample live background strips immediately left and right of the cup silhouette in the same frame. Because a water column acts as a cylindrical lens of effective focal length $f_{\text{lens}} = \frac{n R}{2(n - 1)} \approx 2R$, background features beyond $2R$ flip horizontally below $h$ while remaining upright above $h$. Score the transition sharpness between upright correlation above $h$ and horizontally inverted correlation below $h$.
* **$S_{\text{TIR}}(h)$ (Ray-Traced TIR & Meniscus Edge Alignment):** Measure normalized vertical gradient energy and local brightness contrast strictly along pixels classified as `TIR_BAND` and `MENISCUS_EDGE` for candidate height $h$.
* **Automatic Adaptive Weighting:** Compute horizontal texture variance $\sigma^2_{\text{bg}}$ on the flanking strips and cross-view background drift $\delta_{\text{bg}}$ outside the cup mask:
  * High background texture + static scene: emphasize $S_{\text{multiview}}$ and $S_{\text{flank\_flip}}$ alongside $S_{\text{TIR}}$.
  * Blank uniform wall (low $\sigma^2_{\text{bg}}$): automatically downweight $S_{\text{flank\_flip}}$ and increase $w_{\text{tir}}$.
  * Moving background detected mid-sweep (high $\delta_{\text{bg}}$): automatically downweight $S_{\text{multiview}}$ and rely on single-frame $S_{\text{flank\_flip}} + S_{\text{TIR}}$.

---

## 7. WebGPU Compute Pipeline Specification

### 7.1 GPU Resource Layout

| Binding | WebGPU Resource Type | Contents |
|---|---|---|
| `@group(0) @binding(0)` | `uniform` (`CupUniforms`) | `R_out_0`, `s_out`, `R_in_0`, `s_in`, `z_floor`, `H`, `n_glass`, `n_liquid`, `numViews`, `numHeights`, adaptive weights $(w_{\text{mv}}, w_{\text{flip}}, w_{\text{tir}})$. |
| `@group(0) @binding(1)` | `storage<read>` (`CameraPose[]`) | Per-view intrinsic $K^{-1}$, rotation $R^\top$, camera center $\mathbf{o}$, cup ROI bounds, flanking strip bounds. |
| `@group(0) @binding(2)` | `texture_2d_array<f32>` | Preprocessed cropped keyframes (RGB + precomputed normalized Sobel gradient magnitude/direction in separate texture or packed channels). |
| `@group(0) @binding(3)` | `sampler` | Hardware bilinear clamp-to-edge sampler for sub-pixel reprojection and flanking lookups. |
| `@group(0) @binding(4)` | `storage<read_write>` (`ScoreAccum[]`) | Output buffer of size `numHeights` storing accumulated weighted score and weight sum per candidate height (atomic fixed-point `i32` or two-pass workgroup reduction). |

### 7.2 Two-Pass Dispatch Strategy
1. **Pass 1 — Exhaustive Coarse Sweep (`numHeights = 50`, $2\%$ increments):**
   * Workgroup size: `@workgroup_size(8, 8, 1)`.
   * Dispatch grid: `(ceil(roiW / 8), ceil(roiH / 8), 50)`.
   * Each thread traces pixel `(x, y)` across active views for height index `z`, reduces within workgroup shared memory (`var<workgroup> sharedScore: array<f32, 64>`), and adds one value per workgroup to `ScoreAccum[heightIdx]`.
   * Read back tiny $50$-element score buffer (~200 bytes) to JS; identify global maximum $h_{\text{coarse}}$ and verify peak prominence.
2. **Pass 2 — Joint Local Refinement $(h, \Delta\alpha)$:**
   * Absorbs residual IMU pitch error ($\pm 2^\circ$) without extra hardware.
   * Dispatch a compact grid over $13$ fine height steps ($h_{\text{coarse}} \pm 3\%$ in $0.5\%$ steps) $\times$ $5$ pitch offsets ($\Delta\alpha \in \{-2^\circ, -1^\circ, 0^\circ, +1^\circ, +2^\circ\}$) = $65$ total hypotheses.
   * Select global winner $(h^*, \Delta\alpha^*)$, apply sub-step parabolic interpolation around $h^*$, and map $h^*$ through `CupProfile.volumeCurve` to obtain final `% full`, `grams`, and `mL`.

### 7.3 Diagnostic Visualization Render Pass
* Reuse the exact same ray-tracing WGSL helper functions in a lightweight fragment shader over the primary keyframe at $h^*$ to render optional toggleable overlays:
  * Cyan outline: calibrated outer silhouette & rim verification.
  * Gold highlight: ray-traced `TIR_BAND` and predicted meniscus curve.
  * Translucent red mask: low-$W(u, v)$ Fresnel glare-suppressed zones and `SOLID_BASE` mask.

---

## 8. Edge Cases & Mitigation Matrix

| Edge Case | Optical Failure Mode | Required Engineering Mitigation |
|---|---|---|
| **Near Empty ($0\%\text{–}10\%$)** | Thick solid glass base creates bright internal reflections mimicking shallow water. | Mask all rays hitting $z \lt z_{\text{floor}}$ using the calibrated base thickness; test an explicit `EMPTY` hypothesis ($h = z_{\text{floor}}$, zero TIR band). |
| **Near Full ($90\%\text{–}100\%$)** | Meniscus visually merges with the curved top rim at shallow viewing angles. | Enforce $15^\circ\text{–}22^\circ$ downward pitch in the UX guide so the inner liquid ellipse remains separated from the top rim until nearly $100\%$. |
| **Reflective Metal Scale (Phase 1)** | Inverted mirror cup below $z = 0$ and upward base bounce light. | Clip pixels below the IMU-predicted $z = 0$ contact ellipse; recommend optional paper sheet + Tare tip; never store appearance features in `CupProfile`. |
| **Blank Uniform Wall Behind Cup** | Cylindrical lens flip of a solid color produces zero contrast. | Adaptive weight detector senses low flanking variance $\sigma^2_{\text{bg}}$ and shifts score weight onto `S_TIR` and meniscus edge alignment. |
| **Moving Background Mid-Sweep** | Walking people or TV screens break sequential multi-view ray matching. | Measure background flow residual outside the cup mask; downweight `S_multiview` automatically and warn user if severe motion is detected. |
| **Background Object Closer Than $2R$** | Object sits inside liquid cylindrical focal length ($f \approx 2R$), magnifying upright instead of flipping. | Include a gentle UX hint ("Keep at least one cup width of space behind the glass") and evaluate upright-magnification branch if correlation sign inverts near the cup. |
| **Non-Cylindrical / Embossed Glass** | Heavy surface flutes or faceted patterns violate smooth-wall Snell refraction. | Document scope: v1 targets smooth circular cylinders and smooth tapered frustums (clear glass or clear rigid plastic). Flag high calibration residuals during Step A3 if a cup is too heavily faceted. |

---

## 9. Implementation Milestones & Acceptance Criteria

### Suggested Delivery Phases
* **Milestone 1 — Safari Capture & Sensor Shell:** HTTPS PWA running on physical iPhone Safari; requests camera + IMU permissions cleanly; renders live pitch gauge and arc guide; captures 5–7 sharp cropped keyframes without exceeding Safari memory limits; releases `VideoFrame` buffers cleanly.
* **Milestone 2 — WebGPU Reverse Ray Tracer + Synthetic Test Bench:** WGSL compute shaders for coarse sweep and joint $(h, \Delta\alpha)$ refinement validated first against synthetic ray-traced renders (e.g., Blender Cycles renders of a clear cup from $0\%$ to $100\%$ across 5 HDRI lighting environments and glossy tables) before real-world tuning.
* **Milestone 3 — Phase 1 On-Scale Calibration Wizard:** Full step-by-step empty + multi-pour weight logging flow, metal-scale base clipping, volume-integral solver for $R_{\text{out}}(z), R_{\text{in}}(z), z_{\text{floor}}$, verification overlay, and `IndexedDB` persistence.
* **Milestone 4 — Phase 2 Scale-Free Measurement & Field Hardening:** Dynamic wireframe alignment overlay, background optical-flow relative yaw solver, adaptive scoring weights, explainable result screen, and WebGL2 fallback path.

### Target Acceptance Criteria (v1 Prototype)
* **Accuracy (Generalization Test):** Calibrate 1 clear glass cup on a metallic kitchen scale across 5 fill levels, then move the cup to **3 completely different surfaces** (e.g., matte wood table, dark reflective countertop, cluttered desk near a window) under varied lighting. Target mean absolute error (MAE) within **$\pm 3\%$ to $\pm 5\%$ fill** across the $10\%\text{–}95\%$ range, and clean separation of empty ($0\%$) vs. low-fill ($10\%\text{–}15\%$).
* **On-Device Latency:** End-to-end inference from end of 2-second sweep to final readout under **$1.5\text{ seconds}$** on a modern WebGPU-capable iPhone (with the WebGPU compute passes themselves typically completing in tens of milliseconds).
* **Stability:** Survives 20 consecutive calibration and measurement sweeps in iPhone Safari without tab crashes, memory leaks, or permission state deadlocks.
* **Privacy & Offline Operation:** Runs with zero network requests after initial asset load (verifiable in Airplane Mode).