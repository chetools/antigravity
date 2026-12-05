"""Tier 3 E2E Tests: Cross-feature pairwise and multi-feature combinations.

Tests:
1. Clip-per-Click + Single-Click trigger + Chime + Classroom Red Border HUD + Resolution lock.
2. Continuous recording + 3 markers + .clickcut.json v1 schema validation (alternating segments).
3. Freeform PiP drag + Preset switching + reload persistence (clickrec:pip-layout:v1).
4. Two-tab Phone mode (?mode=phone) + Serverless Manual QR SDP loopback + live RECORDING tally via DataChannel.
5. Subpath /antigravity/clickrec/ serving with zero 404s + scoped Service Worker check.
"""

from __future__ import annotations

import json
import re
import sys
import time
from pathlib import Path

_E2E_DIR = str(Path(__file__).resolve().parent)
_CLICKREC_DIR = str(Path(__file__).resolve().parents[1])
if _E2E_DIR in sys.path:
    sys.path.remove(_E2E_DIR)
    sys.path.append(_E2E_DIR)
if _CLICKREC_DIR not in sys.path:
    sys.path.insert(0, _CLICKREC_DIR)

from playwright.sync_api import Page, expect  # noqa: E402

from e2e import selectors as S  # noqa: E402
from e2e.clickcut_schema import parse_and_validate_clickcut_json  # noqa: E402
from e2e.harness import ClickRecTestCase, SUBPATH_PREFIX  # noqa: E402


def _wait_and_extract_sdp(page: Page, *, exclude: str = "", timeout_ms: int = 12000) -> str:
    """Wait for a CR1:/CR0: SDP payload distinct from `exclude` and return it."""
    page.wait_for_function(
        """(excluded) => {
          const re = /CR[01]:[A-Za-z0-9_-]{16,}/g;
          const check = (txt) => {
            const matches = (txt || '').match(re) || [];
            return matches.some((m) => m !== excluded);
          };
          for (const el of document.querySelectorAll('textarea, input')) {
            if (check(el.value)) return true;
          }
          return check(document.body.innerText);
        }""",
        arg=exclude,
        timeout=timeout_ms,
    )
    payload = page.evaluate(
        """(excluded) => {
          const re = /CR[01]:[A-Za-z0-9_-]{16,}/g;
          for (const el of document.querySelectorAll('textarea, input')) {
            const matches = (el.value || '').match(re) || [];
            const found = matches.find((m) => m !== excluded);
            if (found) return found;
          }
          const matches = (document.body.innerText || '').match(re) || [];
          return matches.find((m) => m !== excluded) || '';
        }""",
        exclude,
    )
    return str(payload or "")


def pair_studio_and_phone_via_manual_sdp(studio_page: Page, phone_page: Page) -> None:
    """Pair Desktop Studio (Tab 1) and Phone Camera Mode (Tab 2) via local Manual QR SDP loopback."""
    # Step 1: Studio generates Offer
    S.first_visible(studio_page, S.CONNECT_PHONE_BUTTON, description="Connect Phone button").click()
    S.first_visible(studio_page, S.DIALOG, description="Phone connect dialog")
    S.first_visible(studio_page, S.MANUAL_QR_SDP_TAB, description="Manual QR SDP tab").click()
    gen_offer = S.any_visible(studio_page, S.GENERATE_OFFER_BUTTON, timeout_ms=1500)
    if gen_offer is not None:
        gen_offer.click()
    offer = _wait_and_extract_sdp(studio_page)
    assert offer.startswith(("CR1:", "CR0:")), f"Invalid offer payload: {offer!r}"

    # Step 2: Phone accepts Offer and generates Answer
    phone_manual = S.any_visible(phone_page, S.MANUAL_QR_SDP_TAB, timeout_ms=2500)
    if phone_manual is not None:
        phone_manual.click()
    phone_input = S.first_visible(phone_page, S.SDP_INPUT_TEXTBOX, description="Phone SDP offer input")
    phone_input.fill(offer)
    S.first_visible(phone_page, S.APPLY_SDP_BUTTON, description="Phone accept offer / create answer").click()
    answer = _wait_and_extract_sdp(phone_page, exclude=offer)
    assert answer.startswith(("CR1:", "CR0:")), f"Invalid answer payload: {answer!r}"

    # Step 3: Studio applies Answer
    studio_input = S.first_visible(studio_page, S.SDP_INPUT_TEXTBOX, description="Studio SDP answer input")
    studio_input.fill(answer)
    S.first_visible(studio_page, S.APPLY_SDP_BUTTON, description="Studio apply answer").click()

    # Wait for Phone to show connected state
    expect(
        phone_page.get_by_text(re.compile(r"connected|paired|standby|live", re.I)).first
    ).to_be_visible(timeout=12000)


class TestTier3Combinations(ClickRecTestCase):
    """Tier 3: Cross-feature pairwise and multi-feature E2E combinations."""

    def test_t3_clip_per_click_single_trigger_and_hud(self) -> None:
        self.open_studio()
        self.wait_for_canvas_non_blank()

        S.first_visible(self.page, S.MODE_CLIP_PER_CLICK, description="Clip-per-Click mode").click()
        S.first_visible(self.page, S.TRIGGER_SINGLE_CLICK, description="Single-Click trigger").click()
        S.first_visible(self.page, S.CHIME_TOGGLE, description="Chime toggle").click()
        S.first_visible(self.page, S.ARM_CLICKER_TOGGLE, description="Arm clicker").click()
        S.first_visible(self.page, S.HPF_LEVEL_METER, description="Live HPF meter")

        # Record a clip and verify Classroom Red Border HUD + timer + resolution lock
        S.first_visible(self.page, S.START_RECORDING_BUTTON, description="Start Recording").click()
        S.first_visible(self.page, S.REC_HUD_BADGE, timeout_ms=4000, description="REC HUD badge")
        S.first_visible(self.page, S.REC_TIMER_TEXT, timeout_ms=4000, description="REC timer")
        expect(S.first_visible(self.page, S.RESOLUTION_720P, description="720p toggle")).to_be_disabled()
        time.sleep(1.2)

        S.first_visible(self.page, S.STOP_RECORDING_BUTTON, description="Stop Recording").click()
        expect(self.page.get_by_text(re.compile(r"clip-001\.(mp4|webm)", re.I)).first).to_be_visible(
            timeout=8000
        )
        self.assertNoUncaughtPageErrors()

    def test_t3_continuous_markers_and_clickcut_export(self) -> None:
        self.open_studio()
        self.wait_for_canvas_non_blank()

        S.first_visible(self.page, S.MODE_CONTINUOUS, description="Continuous mode").click()
        S.first_visible(self.page, S.START_RECORDING_BUTTON, description="Start Recording").click()
        S.first_visible(self.page, S.REC_HUD_BADGE, timeout_ms=4000, description="REC HUD badge")

        add_marker = S.first_visible(self.page, S.ADD_MARKER_BUTTON, description="Add Marker button")
        for _ in range(3):
            time.sleep(0.55)
            add_marker.click()
        time.sleep(0.5)

        S.first_visible(self.page, S.STOP_RECORDING_BUTTON, description="Stop Recording").click()
        export_btn = S.first_visible(
            self.page, S.EXPORT_CLICKCUT_JSON_BUTTON, timeout_ms=8000, description="Export ClickCut JSON"
        )
        with self.page.expect_download(timeout=8000) as dl_info:
            export_btn.click()

        dl_path = Path(self.temp_dir.name) / dl_info.value.suggested_filename
        dl_info.value.save_as(str(dl_path))
        parsed, errors = parse_and_validate_clickcut_json(dl_path.read_text(encoding="utf-8"), min_markers=3)
        self.assertEqual(errors, [], f"3-marker .clickcut.json schema violations: {errors}")
        assert parsed is not None
        self.assertEqual(len(parsed["takes"][0]["segments"]), len(parsed["takes"][0]["markers"]) + 1)
        self.assertNoUncaughtPageErrors()

    def test_t3_freeform_pip_preset_switch_and_reload(self) -> None:
        self.open_studio()
        canvas = S.first_visible(self.page, S.COMPOSITOR_CANVAS, description="PiP compositor canvas")
        self.wait_for_canvas_non_blank(canvas)

        # Switch preset, then enable Freeform and drag PiP box
        S.first_visible(self.page, S.PIP_PRESET_SWAP, description="Swap preset").click()
        S.first_visible(self.page, S.FREEFORM_PIP_TOGGLE, description="Freeform toggle").click()

        box = canvas.bounding_box()
        assert box is not None
        self.page.mouse.move(box["x"] + box["width"] * 0.80, box["y"] + box["height"] * 0.80)
        self.page.mouse.down()
        self.page.mouse.move(box["x"] + box["width"] * 0.25, box["y"] + box["height"] * 0.25, steps=8)
        self.page.mouse.up()

        before_raw = self.read_local_storage("clickrec:pip-layout:v1")
        self.assertIsNotNone(before_raw)
        before_state = json.loads(before_raw or "{}")
        self.assertTrue(before_state.get("freeformEnabled"))

        # Reload and confirm layout persisted
        self.page.reload(wait_until="domcontentloaded")
        self.wait_for_canvas_non_blank()
        after_raw = self.read_local_storage("clickrec:pip-layout:v1")
        self.assertEqual(json.loads(after_raw or "{}"), before_state)
        self.assertNoUncaughtPageErrors()

    def test_t3_phone_manual_sdp_loopback_and_tally(self) -> None:
        self.open_studio()
        self.wait_for_canvas_non_blank()

        phone_page = self.new_page()
        self.open_phone("mode=phone", page=phone_page)
        S.first_visible(phone_page, S.PHONE_VIDEO_PREVIEW, description="Phone camera video")

        pair_studio_and_phone_via_manual_sdp(self.page, phone_page)

        # Close connect modal if still open so recording button is accessible
        close_btn = S.any_visible(self.page, S.CALIBRATION_CANCEL_BUTTON, timeout_ms=1000)
        if close_btn is not None:
            close_btn.click()

        # Start recording on Studio -> verify Phone receives live RECORDING tally over DataChannel
        S.first_visible(self.page, S.START_RECORDING_BUTTON, description="Start Recording").click()
        expect(
            phone_page.get_by_text(re.compile(r"\bREC\b|recording", re.I)).first
        ).to_be_visible(timeout=8000)
        time.sleep(1.0)

        # Stop recording on Studio -> verify Phone returns to standby
        S.first_visible(self.page, S.STOP_RECORDING_BUTTON, description="Stop Recording").click()
        expect(
            phone_page.get_by_text(re.compile(r"standby|ready|connected", re.I)).first
        ).to_be_visible(timeout=8000)
        self.assertNoUncaughtPageErrors()

    def test_t3_subpath_serving_and_sw_scope(self) -> None:
        failed_responses: list[tuple[int, str]] = []
        self.page.on(
            "response",
            lambda r: failed_responses.append((r.status, r.url)) if r.status >= 400 else None,
        )
        self.open_studio(subpath=True)
        self.wait_for_canvas_non_blank()
        self.assertEqual(
            failed_responses,
            [],
            f"Expected zero HTTP >=400 responses under {SUBPATH_PREFIX}/, got: {failed_responses}",
        )

        sw_scope = self.page.evaluate(
            """async () => {
              const reg = await navigator.serviceWorker.register('./sw.js');
              await navigator.serviceWorker.ready;
              return reg.scope;
            }"""
        )
        self.assertTrue(
            sw_scope.endswith(f"{SUBPATH_PREFIX}/"),
            f"Expected SW scope to end with '{SUBPATH_PREFIX}/', got {sw_scope!r}",
        )
        self.assertNoUncaughtPageErrors()


if __name__ == "__main__":
    import unittest

    unittest.main()
