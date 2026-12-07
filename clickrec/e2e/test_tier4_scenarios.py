"""Tier 4 E2E Tests: Real-world classroom end-to-end scenarios.

Implements the classroom workflows specified in TEST_INFRA.md:
1. Dual-Camera Classroom Setup: Phone Tab + Desktop Studio
2. PWA Subpath Hosting & Offline/Reload Persistence
"""

from __future__ import annotations

import sys
from pathlib import Path

_E2E_DIR = str(Path(__file__).resolve().parent)
_CLICKREC_DIR = str(Path(__file__).resolve().parents[1])
if _E2E_DIR in sys.path:
    sys.path.remove(_E2E_DIR)
    sys.path.append(_E2E_DIR)
if _CLICKREC_DIR not in sys.path:
    sys.path.insert(0, _CLICKREC_DIR)

import json  # noqa: E402
import re  # noqa: E402
import time  # noqa: E402
import urllib.request  # noqa: E402

from playwright.sync_api import expect  # noqa: E402

from e2e import selectors as S  # noqa: E402
from e2e.clickcut_schema import parse_and_validate_clickcut_json  # noqa: E402
from e2e.harness import ClickRecTestCase, SUBPATH_PREFIX, script_spy_wake_lock  # noqa: E402


class TestTier4Scenarios(ClickRecTestCase):
    """Tier 4: End-to-end classroom scenarios exercising full user journeys."""

    def test_t4_dual_camera_classroom_phone_plus_studio(self) -> None:
        """Scenario 1: Dual-camera pairing via the QR connect link, presets, phone audio mix, live tally."""
        self.open_studio()
        self.wait_for_canvas_non_blank()

        phone_page = self.new_page()
        self.open_phone("mode=phone", page=phone_page)
        S.first_visible(phone_page, S.PHONE_VIDEO_PREVIEW, description="Phone camera video")

        # Pair via the QR connect link: open the pairing panel, read the
        # copyable connect URL (mode=phone&peer=<id>), and open the phone
        # page with exactly that query — the same URL the QR code encodes.
        S.first_visible(self.page, S.SOURCE_PHONE_TAB, description="Phone source").click()
        S.first_visible(self.page, S.DIALOG, description="Phone pairing dialog")
        self.page.wait_for_function(
            """() => {
              const el = document.querySelector('#phone-connect-url');
              return !!el && el.value.includes('mode=phone') && el.value.includes('peer=');
            }""",
            timeout=20000,
        )
        connect_url = self.page.locator("#phone-connect-url").input_value()
        query = connect_url.split("?", 1)[1].split("#")[0]
        self.open_phone(query, page=phone_page)
        S.first_visible(phone_page, S.PHONE_VIDEO_PREVIEW, description="Phone camera video")

        # On a successful connection the pairing dialog closes by itself;
        # dismiss it manually if it is still open (e.g. media still connecting).
        if S.any_visible(self.page, S.DIALOG, timeout_ms=3000) is not None:
            self.page.keyboard.press("Escape")

        # Cycle PiP presets and toggle Phone Audio Mix
        S.first_visible(self.page, S.PIP_PRESET_BOTTOM_RIGHT, description="1/3 Bottom-Right preset").click()
        S.first_visible(self.page, S.PIP_PRESET_SIDE_BY_SIDE, description="Side-by-Side preset").click()
        S.first_visible(self.page, S.PIP_PRESET_SWAP, description="Swap preset").click()
        S.first_visible(self.page, S.PHONE_AUDIO_MIX_TOGGLE, description="Phone Audio Mix toggle").click()

        # Start recording in Studio -> Phone shows live red RECORDING tally
        S.first_visible(self.page, S.START_RECORDING_BUTTON, description="Start Recording").click()
        expect(
            phone_page.get_by_text(re.compile(r"\bREC\b|recording", re.I)).first
        ).to_be_visible(timeout=8000)
        time.sleep(1.1)

        # Stop recording -> Phone returns to standby
        S.first_visible(self.page, S.STOP_RECORDING_BUTTON, description="Stop Recording").click()
        expect(
            phone_page.get_by_text(re.compile(r"standby|ready|connected", re.I)).first
        ).to_be_visible(timeout=8000)
        self.assertNoUncaughtPageErrors()

    def test_t4_pwa_subpath_offline_reload_persistence(self) -> None:
        """Scenario 2: Subpath /antigravity/clickrec/ load, SW isolation, Freeform PiP persistence."""
        sentinel_path = "/antigravity/clickcut/sentinel.txt"
        sentinel_body = "clickcut-sentinel-ok"

        # Seed sibling clickcut-v1 cache + sentinel BEFORE ClickRec SW registers/activates
        self.seed_sibling_cache_before_clickrec_sw("clickcut-v1", sentinel_path, sentinel_body)

        failed_responses: list[tuple[int, str]] = []
        self.page.on(
            "response",
            lambda r: failed_responses.append((r.status, r.url)) if r.status >= 400 else None,
        )
        self.open_studio(subpath=True)
        canvas = S.first_visible(self.page, S.COMPOSITOR_CANVAS, description="PiP compositor canvas")
        self.wait_for_canvas_non_blank(canvas)
        self.assertEqual(failed_responses, [], f"Subpath load had failed responses: {failed_responses}")

        # Verify manifest.webmanifest at subpath
        with urllib.request.urlopen(self._subpath_url + "manifest.webmanifest") as resp:
            self.assertEqual(resp.status, 200)
            manifest = json.loads(resp.read().decode("utf-8"))
        self.assertEqual(manifest.get("start_url"), "./")

        # Ensure ./sw.js is registered and activated before customizing & reloading
        self.page.evaluate(
            """async () => {
              await navigator.serviceWorker.register('./sw.js');
              await navigator.serviceWorker.ready;
            }"""
        )

        # Customize Freeform PiP layout, reload under SW control, and verify persistence
        S.first_visible(self.page, S.FREEFORM_PIP_TOGGLE, description="Freeform PiP toggle").click()
        box = canvas.bounding_box()
        assert box is not None
        self.page.mouse.move(box["x"] + box["width"] * 0.80, box["y"] + box["height"] * 0.80)
        self.page.mouse.down()
        self.page.mouse.move(box["x"] + box["width"] * 0.22, box["y"] + box["height"] * 0.22, steps=8)
        self.page.mouse.up()

        before = json.loads(self.read_local_storage("clickrec:pip-layout:v1") or "{}")
        self.assertTrue(before.get("freeformEnabled"))

        self.page.reload(wait_until="domcontentloaded")
        reloaded_canvas = S.first_visible(self.page, S.COMPOSITOR_CANVAS, description="PiP compositor canvas")
        self.wait_for_canvas_non_blank(reloaded_canvas)
        after = json.loads(self.read_local_storage("clickrec:pip-layout:v1") or "{}")
        self.assertEqual(after, before)

        # Verify scoped SW created clickrec-* cache AND left sibling clickcut-v1 + sentinel intact
        sw_check = self.page.evaluate(
            """async ([path]) => {
              const reg = await navigator.serviceWorker.ready;
              const keys = await caches.keys();
              let sentinelText = null;
              if (keys.includes('clickcut-v1')) {
                const c = await caches.open('clickcut-v1');
                const resp = await c.match(new Request(path));
                sentinelText = resp ? await resp.text() : null;
              }
              return { scope: reg.scope, keys, sentinelText };
            }""",
            [sentinel_path],
        )
        self.assertTrue(sw_check["scope"].endswith(f"{SUBPATH_PREFIX}/"))
        self.assertIn("clickcut-v1", sw_check["keys"])
        self.assertEqual(
            sw_check["sentinelText"],
            sentinel_body,
            "ClickRec SW must preserve sentinel entry inside sibling clickcut-v1 cache",
        )
        self.assertTrue(any(k.startswith("clickrec-") for k in sw_check["keys"]))
        self.assertNoUncaughtPageErrors()


if __name__ == "__main__":
    import unittest

    unittest.main()
