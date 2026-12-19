#!/usr/bin/env python3
"""Regression test: the shared PDF viewer renders only a bounded set of visible pages.

Builds a synthetic many-page TeX document in a temporary project, starts the local server,
and drives the web workspace in Playwright. Checks that only pages near the viewport hold
canvas backing stores (including at high zoom), that scrolling moves the rendered window and
releases old canvases, that zoom, refresh and SyncTeX keep the reading position, and that
pointer-anchored Ctrl/Meta wheel (trackpad pinch) zoom keeps the page point under the pointer
while plain wheel scrolling stays untouched and redraws are bounded during rapid gestures.
Requires a prior build (`dist/server`, `dist/web`); this script does not build.
"""
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.parse
from pathlib import Path

from playwright.sync_api import sync_playwright

REPO = Path(__file__).resolve().parents[2]
PAGES = 40

MAIN_TEX = "\\documentclass{article}\n" + "\\usepackage[paperwidth=6in,paperheight=8in,margin=16pt]{geometry}\n" + "\\begin{document}\n\\pagestyle{empty}\n" + "\n\\newpage\n".join(
    f"\\section*{{Synthetic page {i}}}\nPage number {i} for the bounded rendering regression test.\n\n"
    "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor\n"
    "incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis\n"
    "nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat."
    for i in range(1, PAGES + 1)
) + "\n\\end{document}\n"

# Returns [{page, width, height, backing}] for every .pdf-page canvas.
CANVAS_JS = """() => Array.from(document.querySelectorAll('.pdf-page canvas')).map(c => {
  const w = c.closest('.pdf-page');
  return {
    page: Number(w.dataset.page),
    width: c.width,
    height: c.height,
    backing: c.width * c.height,
    top: w.offsetTop,
    bottom: w.offsetTop + w.offsetHeight
  };
})"""


def extract_token(launch_url: str) -> str:
    fragment = urllib.parse.parse_qs(urllib.parse.urlsplit(launch_url).fragment)
    token = (fragment.get("token") or [""])[0]
    if not token:
        raise AssertionError("launchUrl lacks #token=")
    return token


def main() -> int:
    work = Path(tempfile.mkdtemp(prefix="texpane-longpdf-"))
    project = work / "paper"
    project.mkdir(parents=True)
    (project / "main.tex").write_text(MAIN_TEX, encoding="utf-8")
    state_dir = work / "state"
    node = shutil.which("node")
    if not node:
        raise RuntimeError("node was not found on PATH")
    server_script = REPO / "dist" / "server" / "texpane-server.mjs"
    if not server_script.is_file():
        raise RuntimeError("missing dist/server/texpane-server.mjs; build first")
    log = open(work / "server.log", "w", encoding="utf-8")
    env = os.environ.copy()
    proc = subprocess.Popen(
        [node, str(server_script), "--project", str(project), "--state-dir", str(state_dir), "--json"],
        stdout=subprocess.PIPE, stderr=log, text=True, env=env,
    )
    page_errors = []
    try:
        line = proc.stdout.readline().strip()
        if not line:
            raise RuntimeError("server failed: " + (work / "server.log").read_text(errors="ignore")[:2000])
        info = json.loads(line)
        token = extract_token(info["launchUrl"])
        base = info["url"]
        fragment_url = base.rstrip("/") + "/#token=" + urllib.parse.quote(token, safe="")
        print("SERVER", base, "work", work)

        with sync_playwright() as pw:
            launch_kwargs = {"headless": True, "args": ["--no-sandbox"]}
            override = os.environ.get("TEXPANE_CHROMIUM")
            if override:
                launch_kwargs["executable_path"] = override
            browser = pw.chromium.launch(**launch_kwargs)
            ctx = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
            page = ctx.new_page()
            page.on("pageerror", lambda err: page_errors.append(str(err)))
            page.goto("about:blank")
            page.goto(fragment_url, wait_until="domcontentloaded")
            page.wait_for_selector(".cm-content", timeout=30000)
            page.wait_for_function(
                "() => document.querySelector('#currentFilePath').textContent === 'main.tex'", timeout=30000
            )

            def get_state():
                return page.evaluate("fetch('/api/state', {credentials:'same-origin'}).then(r => r.json())")

            def wait_state(pred, timeout=60, label="state"):
                deadline = time.time() + timeout
                last = None
                while time.time() < deadline:
                    last = get_state()
                    if pred(last):
                        return last
                    page.wait_for_timeout(120)
                raise AssertionError(f"timeout waiting for {label}: {json.dumps(last, ensure_ascii=False)[:800]}")

            if not page.locator("#buildSettings").evaluate("el => el.open"):
                page.click("#buildSettings > summary")
            page.check("#trustToggle")
            wait_state(lambda s: s["trusted"] is True, timeout=30, label="trust")
            page.select_option("#engineSelect", "pdflatex")
            page.select_option("#modeSelect", "manual")
            wait_state(lambda s: s["config"]["compileMode"] == "manual", timeout=20, label="manual mode")
            page.click("#compileBtn")
            wait_state(
                lambda s: not s["compile"]["running"] and s["compile"]["status"] == "success" and s.get("pdf"),
                timeout=120, label="compile success",
            )
            page.wait_for_function(
                "() => document.querySelectorAll('.pdf-page canvas').length === %d" % PAGES, timeout=30000
            )
            page.wait_for_function(
                "() => Array.from(document.querySelectorAll('.pdf-page canvas')).some(c => c.width > 100)",
                timeout=30000,
            )

            def canvases():
                return page.evaluate(CANVAS_JS)

            def wait_settled(timeout=20000):
                # Two stable polls with at least one visible canvas.
                deadline = time.time() + timeout
                prev = None
                while time.time() < deadline:
                    page.wait_for_timeout(250)
                    cur = canvases()
                    if any(c["width"] > 0 for c in cur) and cur == prev:
                        return cur
                    prev = cur
                raise AssertionError("viewer did not settle")

            def allocated(listing):
                return [c for c in listing if c["width"] > 0]

            def assert_bounded(listing, label, max_pages=None):
                alloc = allocated(listing)
                assert alloc, f"{label}: no canvas rendered"
                # Pages rendered must be a small window, never the whole document.
                limit = max_pages if max_pages is not None else 8
                assert len(alloc) <= limit, f"{label}: {len(alloc)} canvases allocated: {[c['page'] for c in alloc]}"
                return alloc

            def viewport():
                return page.evaluate(
                    "() => { const el = document.querySelector('#pdfContainer'); return {top: el.scrollTop, height: el.clientHeight, max: el.scrollHeight - el.clientHeight}; }"
                )

            # ---- initial: only pages near the top are rasterized ----
            first = wait_settled()
            alloc = assert_bounded(first, "initial")
            assert all(c["page"] <= 6 for c in alloc), [c["page"] for c in alloc]

            # ---- scroll to the middle: window moves, old canvases released ----
            page.evaluate("() => { const el = document.querySelector('#pdfContainer'); el.scrollTop = (el.scrollHeight - el.clientHeight) * 0.5; }")
            page.wait_for_timeout(300)
            mid = wait_settled()
            mid_alloc = assert_bounded(mid, "middle")
            mid_pages = sorted(c["page"] for c in mid_alloc)
            assert all(10 <= p <= 30 for p in mid_pages), mid_pages
            assert not any(c["page"] <= 6 for c in mid_alloc), mid_pages

            # ---- zoom to high zoom: still bounded, reading position preserved ----
            ratio_before = viewport()
            ratio_before = ratio_before["top"] / max(1, ratio_before["max"])
            for _ in range(12):
                page.click("#zoomInBtn")
            page.wait_for_timeout(400)
            zoomed = wait_settled()
            zoom_alloc = assert_bounded(zoomed, "high zoom", max_pages=6)
            after_zoom = viewport()
            ratio_after = after_zoom["top"] / max(1, after_zoom["max"])
            assert abs(ratio_after - ratio_before) < 0.08, (ratio_before, ratio_after)
            # Zoomed canvases are larger than fit-width ones.
            assert max(c["width"] for c in zoom_alloc) > max(c["width"] for c in mid_alloc) * 2
            zoom_label = page.locator("#zoomLabel").inner_text()

            # ---- refresh: reading position and zoom preserved, allocation bounded ----
            page.evaluate("() => { const el = document.querySelector('#pdfContainer'); el.scrollTop = (el.scrollHeight - el.clientHeight) * 0.62; }")
            page.wait_for_timeout(250)
            before_refresh = viewport()
            ratio_refresh = before_refresh["top"] / max(1, before_refresh["max"])
            page.click("#refreshPdfBtn")
            page.wait_for_timeout(600)
            page.wait_for_function(
                ("() => document.querySelectorAll('.pdf-page canvas').length === %d" % PAGES)
                + " && Array.from(document.querySelectorAll('.pdf-page canvas')).some(c => c.width > 100)",
                timeout=30000,
            )
            refreshed = wait_settled()
            assert_bounded(refreshed, "refresh")
            after_refresh = viewport()
            assert abs(after_refresh["top"] / max(1, after_refresh["max"]) - ratio_refresh) < 0.08
            assert page.locator("#zoomLabel").inner_text() == zoom_label

            # A new revision must replace the page boxes at the same reading position.
            old_rev = get_state()["pdf"]["rev"]
            page.evaluate("window.oldPdfPage = document.querySelector('.pdf-page')")
            (project / "main.tex").write_text(MAIN_TEX.replace("Synthetic page 1}", "Updated page 1}"), encoding="utf-8")
            page.click("#compileBtn")
            wait_state(lambda s: s.get("pdf") and s["pdf"]["rev"] != old_rev, label="new revision")
            page.wait_for_function("() => !window.oldPdfPage.isConnected")
            assert_bounded(wait_settled(), "recompile")
            rebuilt = viewport()
            assert abs(rebuilt["top"] / max(1, rebuilt["max"]) - ratio_refresh) < 0.02
            assert page.locator("#zoomLabel").inner_text() == zoom_label

            # ---- fit width returns to bounded rendering with a visible page ----
            page.click("#zoomFitBtn")
            page.wait_for_timeout(400)
            fit = wait_settled()
            assert_bounded(fit, "fit")

            # ---- SyncTeX forward: jumping to a far page renders and highlights it ----
            page.evaluate("() => { document.querySelector('#pdfContainer').scrollTop = 0; }")
            page.wait_for_timeout(300)
            wait_settled()
            # Put the editor cursor near the end of the document and forward-sync.
            page.click(".cm-content")
            page.keyboard.press("Meta+ArrowDown" if sys.platform == "darwin" else "Control+End")
            page.wait_for_timeout(200)
            page.click("#forwardSyncBtn")
            page.wait_for_selector(".pdf-sync-target", timeout=15000)
            page.wait_for_timeout(500)
            synced = wait_settled()
            synced_alloc = assert_bounded(synced, "after synctex")
            marker_page = int(page.evaluate(
                "() => Number(document.querySelector('.pdf-sync-target').closest('.pdf-page').dataset.page)"
            ))
            assert marker_page > 1, marker_page
            # The SyncTeX target page must be visible and rasterized.
            assert marker_page in [c["page"] for c in synced_alloc], (marker_page, [c["page"] for c in synced_alloc])

            # ---- pointer-anchored pinch / Ctrl+Meta wheel zoom ----
            page.evaluate("""() => {
              window.__wheelProbe = [];
              window.addEventListener('wheel', (e) => {
                window.__wheelProbe.push({ctrl: e.ctrlKey, meta: e.metaKey, prevented: e.defaultPrevented, x: e.clientX, y: e.clientY});
              }, {passive: true});
            }""")
            page.click("#zoomFitBtn")
            page.wait_for_timeout(500)
            wait_settled()
            page.evaluate("() => { const el = document.querySelector('#pdfContainer'); el.scrollTop = (el.scrollHeight - el.clientHeight) * 0.5; }")
            page.wait_for_timeout(300)
            wait_settled()

            box = page.locator("#pdfContainer").bounding_box()
            # A 40-page document has a gap at its exact center. Anchor on paper,
            # deliberately off-center so a center-only implementation would fail.
            px = box["x"] + box["width"] * 0.63
            py = box["y"] + box["height"] * 0.28
            page.mouse.move(px, py)

            def zoom_percent():
                return int(page.locator("#zoomLabel").inner_text().strip().rstrip("%"))

            def page_point(x, y):
                return page.evaluate("""([x, y]) => {
                  for (const w of document.querySelectorAll('.pdf-page')) {
                    const r = w.getBoundingClientRect();
                    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
                      return {page: Number(w.dataset.page), fx: (x - r.left) / r.width, fy: (y - r.top) / r.height, width: r.width, height: r.height};
                    }
                  }
                  return null;
                }""", [x, y])

            def assert_anchor_stable(before, label):
                after = page_point(px, py)
                assert after is not None, f"{label}: pointer no longer over a page"
                assert after["page"] == before["page"], (label, before, after)
                dx = abs(after["fx"] - before["fx"]) * after["width"]
                dy = abs(after["fy"] - before["fy"]) * after["height"]
                assert dx < 3 and dy < 3, f"{label}: anchor drifted {dx:.2f}px, {dy:.2f}px"

            # Plain wheel scrolls the PDF viewport and leaves zoom and event default alone.
            zoom_fit = zoom_percent()
            top_before = viewport()["top"]
            probe_before = page.evaluate("() => window.__wheelProbe.length")
            page.mouse.wheel(0, 420)
            page.wait_for_timeout(350)
            assert viewport()["top"] > top_before + 50, (top_before, viewport())
            assert zoom_percent() == zoom_fit
            plain_events = page.evaluate("n => window.__wheelProbe.slice(n)", probe_before)
            assert plain_events and not any(e["prevented"] for e in plain_events), plain_events
            wait_settled()

            page.evaluate("() => { const el = document.querySelector('#pdfContainer'); el.scrollTop = (el.scrollHeight - el.clientHeight) * 0.5; }")
            page.wait_for_timeout(300)
            wait_settled()
            page.mouse.move(px, py)

            # Ctrl+wheel zooms in around the pointer and cancels the browser's UI zoom.
            before = page_point(px, py)
            assert before is not None
            probe_before = page.evaluate("() => window.__wheelProbe.length")
            page.keyboard.down("Control")
            page.mouse.wheel(0, -240)
            page.keyboard.up("Control")
            page.wait_for_timeout(320)
            wait_settled()
            assert zoom_percent() > zoom_fit, (zoom_fit, zoom_percent())
            ctrl_events = page.evaluate("n => window.__wheelProbe.slice(n)", probe_before)
            assert any(e["ctrl"] and e["prevented"] for e in ctrl_events), ctrl_events
            assert_anchor_stable(before, "ctrl wheel in")
            assert_bounded(canvases(), "after ctrl wheel")
            zoom_ctrl = zoom_percent()

            # Meta+wheel zooms out and preserves the same page-local pointer position.
            before = page_point(px, py)
            probe_before = page.evaluate("() => window.__wheelProbe.length")
            page.keyboard.down("Meta")
            page.mouse.wheel(0, 150)
            page.keyboard.up("Meta")
            page.wait_for_timeout(320)
            wait_settled()
            assert zoom_percent() < zoom_ctrl, (zoom_ctrl, zoom_percent())
            meta_events = page.evaluate("n => window.__wheelProbe.slice(n)", probe_before)
            assert any(e["meta"] and e["prevented"] for e in meta_events), meta_events
            assert_anchor_stable(before, "meta wheel out")
            assert_bounded(canvases(), "after meta wheel")

            # Synthetic trackpad pinch (ctrlKey wheel) on the page also zooms and is cancelled.
            before = page_point(px, py)
            zoom_pinch_before = zoom_percent()
            page.evaluate("""([x, y]) => {
              const target = document.elementFromPoint(x, y);
              target.dispatchEvent(new WheelEvent('wheel', {bubbles: true, cancelable: true, ctrlKey: true, deltaY: -90, deltaMode: 0, clientX: x, clientY: y}));
            }""", [px, py])
            page.wait_for_timeout(320)
            wait_settled()
            assert zoom_percent() > zoom_pinch_before, (zoom_pinch_before, zoom_percent())
            assert_anchor_stable(before, "synthetic pinch")
            probe_tail = page.evaluate("() => window.__wheelProbe[window.__wheelProbe.length - 1]")
            assert probe_tail["ctrl"] and probe_tail["prevented"], probe_tail

            # Rapid continuous input is coalesced: temporary stretched canvases stay painted
            # during the gesture, then one bounded redraw settles at the new zoom.
            page.click("#zoomFitBtn")
            page.wait_for_timeout(500)
            wait_settled()
            page.evaluate("() => { const el = document.querySelector('#pdfContainer'); el.scrollTop = (el.scrollHeight - el.clientHeight) * 0.5; }")
            page.wait_for_timeout(300)
            wait_settled()
            page.mouse.move(px, py)
            # Use exactly one wheel event per frame so coalescing cannot hide cumulative
            # subpixel error. Track the same printed point throughout a zoom in/out cycle.
            peak_error = page.evaluate("""async ([x, y]) => {
              const el = document.elementFromPoint(x, y).closest('.pdf-page');
              const start = el.getBoundingClientRect();
              const fx = (x - start.left) / start.width;
              const fy = (y - start.top) / start.height;
              let peak = 0;
              for (let i = 0; i < 36; i++) {
                el.dispatchEvent(new WheelEvent('wheel', {
                  bubbles: true, cancelable: true, ctrlKey: true,
                  deltaY: i < 18 ? -25 : 25, clientX: x, clientY: y
                }));
                await new Promise(requestAnimationFrame);
                const r = el.getBoundingClientRect();
                peak = Math.max(peak, Math.abs(r.left + fx * r.width - x), Math.abs(r.top + fy * r.height - y));
              }
              return peak;
            }""", [round(px), round(py)])
            print(f"Peak pointer drift over 36 frames: {peak_error:.2f}px")
            assert peak_error < 1, f"frame-by-frame pointer drifted {peak_error:.2f}px"
            page.wait_for_timeout(320)
            wait_settled()
            before = page_point(px, py)
            zoom_rapid = zoom_percent()
            page.keyboard.down("Control")
            for _ in range(18):
                page.mouse.wheel(0, -25)
            mid_gesture = canvases()
            assert any(c["width"] > 0 for c in mid_gesture), "canvases went blank during rapid gesture"
            page.keyboard.up("Control")
            page.wait_for_timeout(400)
            rapid = wait_settled()
            assert_bounded(rapid, "rapid zoom", max_pages=8)
            assert zoom_percent() > zoom_rapid, (zoom_rapid, zoom_percent())
            assert_anchor_stable(before, "rapid pinch")

            # deltaMode conversions and extreme deltas stay within zoom bounds and settle cleanly.
            line_zoom = zoom_percent()
            page.evaluate("""([x, y]) => {
              const target = document.elementFromPoint(x, y);
              target.dispatchEvent(new WheelEvent('wheel', {bubbles: true, cancelable: true, ctrlKey: true, deltaY: -3, deltaMode: 1, clientX: x, clientY: y}));
            }""", [px, py])
            page.wait_for_timeout(320)
            wait_settled()
            assert zoom_percent() > line_zoom, (line_zoom, zoom_percent())
            page.evaluate("""([x, y]) => {
              const target = document.elementFromPoint(x, y);
              for (const deltaY of Array(10).fill(-1e9)) {
                target.dispatchEvent(new WheelEvent('wheel', {bubbles: true, cancelable: true, ctrlKey: true, deltaY, deltaMode: 2, clientX: x, clientY: y}));
              }
            }""", [px, py])
            page.wait_for_timeout(400)
            wait_settled()
            assert zoom_percent() == 500, zoom_percent()
            page.click("#zoomFitBtn")
            page.wait_for_timeout(500)
            wait_settled()
            page.evaluate("""([x, y]) => {
              const target = document.elementFromPoint(x, y);
              for (const deltaY of Array(10).fill(1e9)) {
                target.dispatchEvent(new WheelEvent('wheel', {bubbles: true, cancelable: true, ctrlKey: true, deltaY, deltaMode: 2, clientX: x, clientY: y}));
              }
            }""", [px, py])
            page.wait_for_timeout(400)
            wait_settled()
            extreme_zoom = zoom_percent()
            assert extreme_zoom == 20, extreme_zoom
            # At minimum zoom more pages fit the viewport, but rendering stays tied to the
            # visible window and never rasterizes the whole document.
            low_alloc = allocated(canvases())
            assert low_alloc and len(low_alloc) < PAGES, len(low_alloc)

            page.click("#zoomFitBtn")
            page.wait_for_timeout(500)
            assert_bounded(wait_settled(), "fit after pinch zoom")
            assert zoom_percent() == zoom_fit or abs(zoom_percent() - zoom_fit) <= 1

            assert not page_errors, page_errors
            print("OK: bounded rendering, zoom, refresh, recompile, SyncTeX and pinch zoom checks passed")
            browser.close()
    finally:
        proc.send_signal(signal.SIGTERM)
        try:
            proc.wait(timeout=10)
        except Exception:
            proc.kill()
        shutil.rmtree(work, ignore_errors=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
