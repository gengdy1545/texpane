#!/usr/bin/env python3
"""Exercise bounded rendering, zoom, refresh and SyncTeX in the built Orca editor."""

import os
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

from orca_flow import BRIDGE_HELPER, Flow, HostClient, main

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


def paper(project: Path) -> None:
    project.mkdir()
    (project / "main.tex").write_text(MAIN_TEX, encoding="utf-8")


def exercise(project: Path, _state: Path, shots: Path, host: HostClient, _meta: None) -> dict:
    flow = Flow(shots.parent, host, project, shots, BRIDGE_HELPER.read_text(encoding="utf-8"))
    initial_state = host.rpc("texpane.getState", {})
    host.rpc("texpane.updateConfig", {
        "trusted": True, "compileMode": "manual", "engine": "pdflatex", "main": "main.tex",
        "generation": initial_state["selection"]["generation"]
    })
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, executable_path=os.getenv("TEXPANE_CHROMIUM"))
        try:
            context = browser.new_context(viewport={"width": 1400, "height": 900})
            page, _ = flow.open_editor(context, "long", "main.tex")
            flow.wait_editor_loaded(page, "Synthetic page 1")
            page.click("#compileBtn")
            rev = flow.wait_compiled()["pdf"]["rev"]
            flow.wait_chunks(rev)
            flow.wait_preview_rendered(page)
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
                layers = page.locator('.pdf-layers').evaluate_all(
                    "els => els.map(el => Number(el.closest('.pdf-page').dataset.page))"
                )
                assert layers and set(layers).issubset({c['page'] for c in alloc}), (label, layers)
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
            old_rev = rev
            page.evaluate("window.oldPdfPage = document.querySelector('.pdf-page')")
            (project / "main.tex").write_text(MAIN_TEX.replace("Synthetic page 1}", "Updated page 1}"), encoding="utf-8")
            page.click("#compileBtn")
            flow.wait_compiled(previous_rev=old_rev)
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
            # The highlight expires independently of rendering. Capture the destination
            # while it is visible, then check the settled viewport using the page number.
            marker_page = int(page.locator(".pdf-sync-target:visible").first.evaluate(
                "marker => Number(marker.closest('.pdf-page').dataset.page)", timeout=15000
            ))
            assert marker_page > 1, marker_page
            synced_alloc = assert_bounded(wait_settled(), "after synctex")
            assert marker_page in [c["page"] for c in synced_alloc], (marker_page, [c["page"] for c in synced_alloc])
            assert page.locator(f'.pdf-page[data-page="{marker_page}"]').evaluate("""el => {
              const pageRect = el.getBoundingClientRect();
              const view = document.querySelector('#pdfContainer').getBoundingClientRect();
              return pageRect.bottom > view.top && pageRect.top < view.bottom &&
                     pageRect.right > view.left && pageRect.left < view.right;
            }"""), f"SyncTeX target page {marker_page} is outside the viewport"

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

            flow.check_clean_network_and_bridge()
            return {"long_pdf_pages": PAGES, "simulated_host": True}
        finally:
            browser.close()


if __name__ == "__main__":
    sys.exit(main(paper, exercise))
