#!/usr/bin/env python3
"""End-to-end browser test for TeXPane using Playwright and the real local server.

Tests use an isolated copy of the bundled English showcase example.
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
SHOWCASE = REPO / "examples" / "texpane"
ALT_MAIN_HELPER = REPO / "tests" / "helpers" / "alt-main.json"
TARGET_SECTION = "sections/02-sync.tex"
TARGET_NAME = "02-sync.tex"
TARGET_HEADING = "\\section{SyncTeX and project settings}"

# Injected before the app runs: lets tests hold a fetch promise after the server has
# responded, then release it after the user makes a newer edit in the editor.
FETCH_GATE_SCRIPT = r"""
(() => {
  const realFetch = window.fetch.bind(window);
  window.__texpaneGates = [];
  window.__texpaneGateHits = [];
  window.__texpaneGate = null;
  window.__texpaneSetGate = (gate) => {
    window.__texpaneGate = gate;
    window.__texpaneGateHits = [];
    window.__texpaneGates = [];
  };
  window.__texpaneReleaseGate = () => {
    window.__texpaneGate = null;
    const pending = window.__texpaneGates.splice(0);
    for (const resolve of pending) resolve();
    return pending.length;
  };
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    const response = await realFetch(input, init);
    const gate = window.__texpaneGate;
    if (gate && gate.method.toUpperCase() === method && (!gate.contains || url.includes(gate.contains))) {
      window.__texpaneGate = null;
      window.__texpaneGateHits.push({ method, url: url.split('?')[0] });
      await new Promise((resolve) => window.__texpaneGates.push(resolve));
    }
    return response;
  };
})();
"""

TOKEN = ""


def redact(text: str) -> str:
    if not TOKEN:
        return text
    quoted = urllib.parse.quote(TOKEN, safe="")
    return text.replace(TOKEN, "<redacted>").replace(quoted, "<redacted>")


def find_chromium_override():
    override = os.environ.get("TEXPANE_CHROMIUM")
    if not override:
        return None
    path = Path(override)
    if not path.is_file():
        raise RuntimeError("TEXPANE_CHROMIUM does not point to a browser executable file")
    return str(path)


def setup_project(work: Path) -> Path:
    project = work / "paper"
    shutil.copytree(SHOWCASE, project)
    alt_main = json.loads(ALT_MAIN_HELPER.read_text(encoding="utf-8"))["source"]
    (project / "alt-main.tex").write_text(alt_main, encoding="utf-8")
    return project


def extract_fragment_token(launch_url: str) -> str:
    parsed = urllib.parse.urlsplit(launch_url)
    if not parsed.fragment:
        raise AssertionError("launchUrl must carry the token in its URL fragment")
    fragment = urllib.parse.parse_qs(parsed.fragment)
    token = (fragment.get("token") or [""])[0]
    if not token:
        raise AssertionError("launchUrl fragment must include #token=...")
    if "token" in urllib.parse.parse_qs(parsed.query):
        raise AssertionError("launchUrl must not include a query-string token")
    return token


def main() -> int:
    global TOKEN
    work = Path(tempfile.mkdtemp(prefix="texpane-browser-"))
    shots = work / "shots"
    shots.mkdir(parents=True, exist_ok=True)
    project = setup_project(work)
    target_source = (project / TARGET_SECTION).read_text(encoding="utf-8")
    state_dir = work / "state"
    env = os.environ.copy()
    node = shutil.which("node")
    if not node:
        raise RuntimeError("node was not found on PATH; add Node 24 to PATH before running")
    server_script = REPO / "dist" / "server" / "texpane-server.mjs"
    server_log = open(work / "server.log", "w", encoding="utf-8")
    proc = subprocess.Popen(
        [node, str(server_script), "--project", str(project), "--state-dir", str(state_dir), "--json"],
        stdout=subprocess.PIPE,
        stderr=server_log,
        text=True,
        env=env,
    )
    shots_list = []
    page_errors = []
    console_errors = []
    external_requests = []
    try:
        line = proc.stdout.readline().strip()
        if not line:
            raise RuntimeError(
                "server failed to start; log="
                + redact((work / "server.log").read_text(errors="ignore")[:2000])
            )
        info = json.loads(line)
        TOKEN = extract_fragment_token(info["launchUrl"])
        if info.get("token") and info["token"] != TOKEN:
            raise AssertionError("startup metadata token disagrees with launchUrl fragment")
        base_url = info["url"]
        fragment_url = base_url.rstrip("/") + "/#token=" + urllib.parse.quote(TOKEN, safe="")
        print("SERVER", base_url, "work", work)

        with sync_playwright() as pw:
            launch_kwargs = {"headless": True, "args": ["--no-sandbox"]}
            chromium_override = find_chromium_override()
            if chromium_override:
                launch_kwargs["executable_path"] = chromium_override
            browser = pw.chromium.launch(**launch_kwargs)
            context = browser.new_context(locale="en-US", viewport={"width": 1440, "height": 900}, device_scale_factor=1)
            context.add_init_script(FETCH_GATE_SCRIPT)
            page = context.new_page()

            def attach_observers(target, prefix=""):
                def on_request(req):
                    url = req.url
                    if not (url.startswith(base_url) or url.startswith("data:") or url.startswith("blob:")):
                        external_requests.append(prefix + url)

                def on_page_error(err):
                    page_errors.append(prefix + redact(str(err)))

                def on_console(msg):
                    if msg.type == "error":
                        console_errors.append(prefix + redact(msg.text))

                target.on("request", on_request)
                target.on("pageerror", on_page_error)
                target.on("console", on_console)

            attach_observers(page, "[main] ")

            def shot(name):
                path = shots / name
                page.screenshot(path=str(path))
                shots_list.append(str(path))

            def get_state():
                return page.evaluate("fetch('/api/state', {credentials:'same-origin'}).then(r => r.json())")

            def wait_state(predicate, timeout=90, label="state"):
                deadline = time.time() + timeout
                last = None
                while time.time() < deadline:
                    last = get_state()
                    if predicate(last):
                        return last
                    page.wait_for_timeout(120)
                raise AssertionError(f"timeout waiting for {label}: {json.dumps(last, ensure_ascii=False)[:1200]}")

            def wait_compile_success(previous_rev=None, timeout=90, main_file=None, engine=None):
                def pred(s):
                    c = s["compile"]
                    if c["running"] or c["status"] != "success" or not s.get("pdf"):
                        return False
                    if previous_rev is not None and s["pdf"]["rev"] == previous_rev:
                        return False
                    if main_file is not None and c["lastSuccess"]["mainFile"] != main_file:
                        return False
                    if engine is not None and c["lastSuccess"]["engine"] != engine:
                        return False
                    return True

                state = wait_state(pred, timeout=timeout, label="compile success")
                page.wait_for_function(
                    "() => document.querySelector('#statusText').textContent === 'Compiled' && !document.querySelector('#compileBtn').disabled",
                    timeout=15000,
                )
                return state

            def wait_pdf_rendered(old_canvas_js=None):
                if old_canvas_js:
                    page.wait_for_function(
                        "() => { const c = document.querySelector('.pdf-page canvas'); return c && c !== window.__oldCanvas && c.width > 100 && c.height > 100; }",
                        timeout=30000,
                    )
                else:
                    page.wait_for_function(
                        "() => { const c = document.querySelector('.pdf-page canvas'); return c && c.width > 100 && c.height > 100 && document.querySelector('.pdf-placeholder').style.display === 'none'; }",
                        timeout=30000,
                    )
                page.wait_for_timeout(350)

            def active_line():
                return page.evaluate(
                    "() => ({ num: Number((document.querySelector('.cm-activeLineGutter')?.textContent || '0').trim()), text: document.querySelector('.cm-activeLine')?.textContent || '' })"
                )

            def editor_text():
                return page.evaluate(
                    """() => {
                      const content = document.querySelector('.cm-content');
                      if (!content) return '';
                      const cView = content.cmView;
                      const view = cView && cView.rootView && cView.rootView.view;
                      if (view && view.state && view.state.doc) return view.state.doc.toString();
                      return content.innerText;
                    }"""
                )

            def current_file():
                return page.locator("#currentFilePath").inner_text().strip()

            def wait_current_file(path, timeout=15000):
                page.wait_for_function(
                    "(path) => document.querySelector('#currentFilePath').textContent === path",
                    arg=path,
                    timeout=timeout,
                )

            def is_dirty():
                return not page.evaluate("() => document.querySelector('#dirtyDot').classList.contains('hidden')")

            def wait_dirty(expected=True, timeout=8000):
                page.wait_for_function(
                    "(expected) => { const hidden = document.querySelector('#dirtyDot').classList.contains('hidden'); return expected ? !hidden : hidden; }",
                    arg=expected,
                    timeout=timeout,
                )

            def conflict_visible():
                return not page.evaluate("() => document.querySelector('#conflictBanner').classList.contains('hidden')")

            def wait_conflict(expected=True, timeout=20000):
                page.wait_for_function(
                    "(expected) => { const hidden = document.querySelector('#conflictBanner').classList.contains('hidden'); return expected ? !hidden : hidden; }",
                    arg=expected,
                    timeout=timeout,
                )

            def open_build_settings():
                if not page.locator("#buildSettings").evaluate("el => el.open"):
                    page.click("#buildSettings > summary")
                    page.wait_for_timeout(100)
                assert page.locator("#buildSettings").evaluate("el => el.open")

            def select_control(selector, value):
                open_build_settings()
                assert page.locator(selector).is_visible(), selector
                page.select_option(selector, value)

            def wait_file_contains(path, needle, timeout=15):
                deadline = time.time() + timeout
                while time.time() < deadline:
                    try:
                        if needle in path.read_text(encoding="utf-8"):
                            return
                    except FileNotFoundError:
                        pass
                    page.wait_for_timeout(100)
                raise AssertionError(f"timeout waiting for {needle!r} in {path.name}")

            def arm_gate(method, contains):
                page.evaluate(
                    "([method, contains]) => window.__texpaneSetGate({ method, contains })",
                    [method, contains],
                )

            def wait_gate_hit(timeout=10000):
                page.wait_for_function("() => window.__texpaneGateHits.length > 0", timeout=timeout)

            def release_gate():
                page.evaluate("() => window.__texpaneReleaseGate()")

            # ---- fragment-only launch token and initial load ----
            page.goto(info["launchUrl"], wait_until="domcontentloaded")
            page.wait_for_selector(".cm-content", timeout=20000)
            wait_current_file("main.tex", timeout=20000)
            location = page.evaluate("() => ({ href: location.href, search: location.search, hash: location.hash })")
            assert location["search"] == "" and location["hash"] == "", redact(json.dumps(location))
            assert "token" not in location["href"] and TOKEN not in location["href"], redact(location["href"])
            assert TOKEN not in page.url and "token=" not in page.url, redact(page.url)
            wait_state(lambda s: s["mainFile"] == "main.tex", timeout=20)
            page.wait_for_timeout(300)
            assert page.locator("#projectName").inner_text().strip() == "paper"
            assert "trust" in (page.locator("#trustToggle").evaluate("el => el.closest('label').title") or "")
            assert not page.locator("#trustToggle").is_checked()
            page.wait_for_function(
                "() => { const l = document.querySelector('.cm-line'); if (!l) return false; const r = l.getBoundingClientRect(); return document.querySelector('.cm-content').innerText.includes('\\documentclass') && r.top >= 78 && r.top < 200; }",
                timeout=10000,
            )
            scroller_display = page.evaluate("() => getComputedStyle(document.querySelector('.cm-scroller')).display")
            assert scroller_display == "flex", scroller_display
            initial_doc = editor_text()
            assert "\\documentclass" in initial_doc and "\\begin{document}" in initial_doc
            # Undo immediately after the initial load must not clear the buffer (or import anything else).
            page.click(".cm-content")
            for _ in range(3):
                page.keyboard.press("ControlOrMeta+z")
                page.wait_for_timeout(100)
            assert editor_text() == initial_doc, "Undo on initial load changed the loaded document"
            assert not is_dirty()
            shot("00-initial.png")

            # Two independent local projects share one browser cookie jar.
            other_project = setup_project(work / "second")
            other_env = {**env, "HOME": str(work / "second")}
            other_env.pop("TEXPANE_STATE_DIR", None)
            other = subprocess.Popen(
                [node, str(server_script), "--project", str(other_project), "--json"],
                stdout=subprocess.PIPE, stderr=server_log, text=True, env=other_env,
            )
            other_page = context.new_page()
            try:
                other_info = json.loads(other.stdout.readline())
                assert Path(other_info["stateDir"]).resolve() == (work / "second/.texpane/browser").resolve()
                other_page.goto(other_info["launchUrl"], wait_until="domcontentloaded")
                other_page.wait_for_function("() => document.querySelector('#currentFilePath')?.textContent === 'main.tex'")
                for tab, folder, label in [(page, project, "A"), (other_page, other_project, "B"), (page, project, "A2")]:
                    tab.click(".cm-content")
                    tab.keyboard.press("Meta+ArrowDown" if sys.platform == "darwin" else "Control+End")
                    tab.keyboard.insert_text("\n% project " + label + "\n")
                    with tab.expect_response(lambda r: r.request.method == "PUT" and r.url.endswith("/api/file")) as saved:
                        tab.click("#saveBtn")
                    assert saved.value.status == 200
                    assert "% project " + label in (folder / "main.tex").read_text(encoding="utf-8")
                assert "% project B" not in (project / "main.tex").read_text(encoding="utf-8")
                assert other_page.evaluate("""fetch('/api/logout', {method:'POST', headers:{
                  'X-TexPane-Request':'1','Content-Type':'application/json'}, body:'{}'}).then(r=>r.status)""") == 200
                assert other_page.evaluate("fetch('/api/state').then(r=>r.status)") == 401
                page.reload(wait_until="domcontentloaded")
                wait_current_file("main.tex", timeout=20000)
                assert "% project A2" in editor_text()
            finally:
                other_page.close()
                other.terminate()
                other.wait(timeout=10)

            # Fragment login works without any query string, survives reload via the session cookie,
            # and leaves no token in browser history.
            fragment_ctx = browser.new_context(locale="zh-CN", viewport={"width": 1200, "height": 800}, device_scale_factor=1)
            frag_page = fragment_ctx.new_page()
            attach_observers(frag_page, "[fragment] ")
            frag_page.goto("about:blank")
            frag_page.goto(fragment_url, wait_until="domcontentloaded")
            frag_page.wait_for_selector('html[lang="zh-CN"] #compileBtn')
            assert frag_page.locator("#compileBtn").inner_text() == "编译"
            frag_page.wait_for_selector(".cm-content", timeout=20000)
            frag_page.wait_for_function(
                "() => document.querySelector('#currentFilePath').textContent === 'main.tex'",
                timeout=20000,
            )
            frag_loc = frag_page.evaluate("() => ({ href: location.href, search: location.search, hash: location.hash })")
            assert frag_loc["search"] == "" and frag_loc["hash"] == "", redact(json.dumps(frag_loc))
            assert TOKEN not in frag_loc["href"] and "token=" not in frag_loc["href"], redact(frag_loc["href"])
            frag_page.reload(wait_until="domcontentloaded")
            frag_page.wait_for_selector(".cm-content", timeout=20000)
            frag_page.wait_for_function(
                "() => document.querySelector('#currentFilePath').textContent === 'main.tex'",
                timeout=20000,
            )
            frag_loc2 = frag_page.evaluate("() => ({ href: location.href, search: location.search, hash: location.hash })")
            assert frag_loc2["search"] == "" and frag_loc2["hash"] == "", redact(json.dumps(frag_loc2))
            assert TOKEN not in frag_loc2["href"]
            frag_page.go_back(wait_until="domcontentloaded")
            assert frag_page.url == "about:blank", redact(frag_page.url)
            fragment_ctx.close()

            # ---- trust and first compile (sidebar build settings) ----
            open_build_settings()
            page.check("#trustToggle")
            wait_state(lambda s: s["trusted"] is True, timeout=20)
            select_control("#engineSelect", "pdflatex")
            select_control("#modeSelect", "manual")
            wait_state(lambda s: s["config"]["engine"] == "pdflatex" and s["config"]["compileMode"] == "manual", timeout=20)
            page.click("#compileBtn")
            state = wait_compile_success(main_file="main.tex", engine="pdflatex")
            first_rev = state["pdf"]["rev"]
            wait_pdf_rendered()
            assert page.locator(".pdf-page canvas").count() >= 1
            page_text = page.locator("#pageIndicator").inner_text().strip()
            current_page, total_pages = (part.strip() for part in page_text.split("/"))
            assert current_page == "1" and total_pages == "2", page_text
            nonwhite = page.evaluate(
                """() => { const c = document.querySelector('.pdf-page canvas'); const ctx = c.getContext('2d'); const d = ctx.getImageData(0, 0, Math.min(c.width, 300), Math.min(c.height, 300)).data; for (let i=0;i<d.length;i+=4) { if (d[i] < 240 || d[i+1] < 240 || d[i+2] < 240) return true; } return false; }"""
            )
            assert nonwhite, "PDF canvas appears blank"
            shot("01-compiled.png")

            # ---- sidebar collapse must not block writing ----
            page.click("#collapseSidebarBtn")
            page.wait_for_timeout(150)
            assert "collapsed" in (page.get_attribute("#sidebar", "class") or "")
            page.click(".cm-content")
            page.keyboard.press("Meta+ArrowDown" if sys.platform == "darwin" else "Control+End")
            page.keyboard.type("\n% collapse write check\n")
            wait_dirty(True)
            assert page.locator(".cm-content").is_visible()
            for _ in range(5):
                page.keyboard.press("ControlOrMeta+z")
                page.wait_for_timeout(100)
                if not is_dirty():
                    break
            page.click("#collapseSidebarBtn")
            page.wait_for_timeout(150)
            assert "collapsed" not in (page.get_attribute("#sidebar", "class") or "")
            assert not is_dirty(), "Undo did not restore the original document"

            # ---- outline and file switching, Undo cannot import the previous file ----
            page.click("#tabOutlineBtn")
            page.wait_for_selector(".outline-item", timeout=10000)
            outline_titles = page.locator(".outline-item").all_inner_texts()
            for expected in ["Quick start", "SyncTeX and project settings", "Remote projects", "Try it"]:
                assert any(expected in t for t in outline_titles), outline_titles
            page.locator(".outline-item", has_text="SyncTeX and project settings").first.click()
            wait_current_file(TARGET_SECTION, timeout=10000)
            target_line = next(
                i + 1 for i, l in enumerate(target_source.splitlines()) if l.startswith(TARGET_HEADING)
            )
            page.wait_for_function("() => !!document.querySelector('.cm-activeLine')", timeout=5000)
            al = active_line()
            assert abs(al["num"] - target_line) <= 1, (al, target_line)
            assert "SyncTeX and project settings" in al["text"], al
            section_doc = editor_text()
            assert TARGET_HEADING in section_doc and "\\documentclass" not in section_doc
            for _ in range(4):
                page.click(".cm-content")
                page.keyboard.press("ControlOrMeta+z")
                page.wait_for_timeout(100)
            after_undo_doc = editor_text()
            assert after_undo_doc == section_doc, "Undo after switching files restored another file's contents"
            assert "\\documentclass" not in after_undo_doc
            page.click("#tabFilesBtn")
            page.click('.tree-row[title="main.tex"]')
            wait_current_file("main.tex", timeout=10000)
            page.click(f'.tree-row[title="{TARGET_SECTION}"]')
            wait_current_file(TARGET_SECTION, timeout=10000)

            # ---- save/recompile in on-save mode ----
            select_control("#modeSelect", "on-save")
            wait_state(lambda s: s["config"]["compileMode"] == "on-save", timeout=20)
            page.click(".cm-content")
            page.keyboard.press("Meta+ArrowDown" if sys.platform == "darwin" else "Control+End")
            # Insert each save marker in one edit so a delayed keystroke cannot split the marker.
            page.keyboard.insert_text("\n% on-save marker\n")
            wait_dirty(True)
            prev_rev = get_state()["pdf"]["rev"]
            page.click("#saveBtn")
            state = wait_compile_success(previous_rev=prev_rev, main_file="main.tex", engine="pdflatex")
            assert "on-save marker" in (project / TARGET_SECTION).read_text(encoding="utf-8")

            # The web workspace owns its idle save. No explicit save or compile here.
            select_control("#modeSelect", "auto")
            wait_state(lambda s: s["config"]["compileMode"] == "auto", timeout=20)
            prev_rev = get_state()["pdf"]["rev"]
            page.click(".cm-content")
            page.keyboard.press("Meta+ArrowDown" if sys.platform == "darwin" else "Control+End")
            page.keyboard.insert_text("\n% idle save marker\n")
            wait_dirty(True)
            wait_file_contains(project / TARGET_SECTION, "idle save marker")
            state = wait_compile_success(previous_rev=prev_rev, main_file="main.tex", engine="pdflatex")
            wait_dirty(False)
            select_control("#modeSelect", "manual")
            wait_state(lambda s: s["config"]["compileMode"] == "manual", timeout=20)
            shot("02-save-recompile.png")

            # ---- delayed save response must keep newer edits and dirty state ----
            page.click(".cm-content")
            page.keyboard.press("Meta+ArrowDown" if sys.platform == "darwin" else "Control+End")
            page.keyboard.insert_text("\n% delayed-save-old\n")
            wait_dirty(True)
            arm_gate("PUT", "/api/file")
            page.click("#saveBtn")
            wait_gate_hit()
            page.click(".cm-content")
            page.keyboard.press("Meta+ArrowDown" if sys.platform == "darwin" else "Control+End")
            page.keyboard.insert_text("% delayed-save-new\n")
            page.wait_for_timeout(150)
            release_gate()
            page.wait_for_timeout(500)
            doc_after_save = editor_text()
            assert "delayed-save-old" in doc_after_save and "delayed-save-new" in doc_after_save
            assert is_dirty(), "newer edits made during a delayed save must stay dirty"
            assert page.locator("#saveState").inner_text().strip() == "Unsaved", page.locator("#saveState").inner_text()
            assert not conflict_visible(), "own save echo must not open a conflict banner"
            page.click("#saveBtn")
            wait_file_contains(project / TARGET_SECTION, "delayed-save-new")
            page.wait_for_function(
                "() => document.querySelector('#saveState').textContent === 'Saved' && document.querySelector('#dirtyDot').classList.contains('hidden')",
                timeout=10000,
            )

            # ---- delayed save during manual compile must flush latest edits before compiling ----
            page.click(".cm-content")
            page.keyboard.press("Meta+ArrowDown" if sys.platform == "darwin" else "Control+End")
            page.keyboard.insert_text("% compile-race-old\n")
            wait_dirty(True)
            prev_rev = get_state()["pdf"]["rev"]
            arm_gate("PUT", "/api/file")
            page.click("#compileBtn")
            wait_gate_hit()
            page.click(".cm-content")
            page.keyboard.press("Meta+ArrowDown" if sys.platform == "darwin" else "Control+End")
            page.keyboard.insert_text("% compile-race-late\n")
            page.wait_for_timeout(150)
            release_gate()
            state = wait_compile_success(previous_rev=prev_rev, main_file="main.tex", engine="pdflatex")
            assert "compile-race-late" in (project / TARGET_SECTION).read_text(encoding="utf-8")
            assert "compile-race-late" in editor_text()
            assert not is_dirty()

            # ---- delayed open must save edits made while the target file loads ----
            arm_gate("GET", "main.tex")
            page.click('.tree-row[title="main.tex"]')
            wait_gate_hit()
            assert current_file() == TARGET_SECTION
            page.click(".cm-content")
            page.keyboard.press("Meta+ArrowDown" if sys.platform == "darwin" else "Control+End")
            page.keyboard.insert_text("% delayed-open-edit\n")
            release_gate()
            wait_current_file("main.tex", timeout=15000)
            wait_file_contains(project / TARGET_SECTION, "delayed-open-edit")
            page.click(f'.tree-row[title="{TARGET_SECTION}"]')
            wait_current_file(TARGET_SECTION, timeout=15000)
            assert "delayed-open-edit" in editor_text()
            assert not is_dirty(), "edits saved across a delayed open should be clean after switching back"

            # ---- real mouse forward SyncTeX, then reverse via PDF double-click ----
            page.click("#tabOutlineBtn")
            page.locator(".outline-item", has_text="SyncTeX and project settings").first.click()
            wait_current_file(TARGET_SECTION, timeout=10000)
            page.wait_for_timeout(250)
            # Place the cursor with a real mouse click on the source line.
            page.locator(".cm-line", has_text="SyncTeX and project settings").first.click()
            page.wait_for_timeout(200)
            al = active_line()
            assert abs(al["num"] - target_line) <= 2 and "SyncTeX and project settings" in al["text"], (al, target_line)
            with page.expect_request("**/api/sync/forward") as forward:
                page.click("#forwardSyncBtn")
            assert forward.value.post_data_json["rev"] == state["pdf"]["rev"]
            page.wait_for_selector(".pdf-sync-target", timeout=12000)
            page.wait_for_timeout(1100)  # allow smooth scroll to settle
            marker = page.locator(".pdf-sync-target").first
            box = marker.bounding_box()
            assert box is not None and box["width"] > 5 and box["height"] > 3, box
            marker_x = box["x"] + box["width"] / 2
            marker_y = box["y"] + box["height"] / 2
            assert "Found on PDF page" in page.locator("#toast").inner_text(), page.locator("#toast").inner_text()
            pdf_box = page.locator("#pdfContainer").bounding_box()
            assert pdf_box and pdf_box["x"] <= marker_x <= pdf_box["x"] + pdf_box["width"]
            assert pdf_box["y"] - 4 <= marker_y <= pdf_box["y"] + pdf_box["height"] + 4, (marker_y, pdf_box)
            shot("03-forward-sync.png")
            page.click("#tabFilesBtn")
            page.click('.tree-row[title="main.tex"]')
            wait_current_file("main.tex", timeout=10000)
            # A completed reverse lookup delivered after the next build must be ignored.
            arm_gate("POST", "/api/sync/reverse")
            page.mouse.dblclick(marker_x, marker_y)
            wait_gate_hit()
            page.evaluate("window.__oldCanvas = document.querySelector('.pdf-page canvas')")
            page.click("#compileBtn")
            state = wait_compile_success(previous_rev=state["pdf"]["rev"], main_file="main.tex", engine="pdflatex")
            wait_pdf_rendered(old_canvas_js=True)
            release_gate()
            page.wait_for_timeout(350)
            assert current_file() == "main.tex", "a stale reverse result switched the editor"
            with page.expect_request("**/api/sync/reverse") as reverse:
                page.mouse.dblclick(marker_x, marker_y)
            assert reverse.value.post_data_json["rev"] == state["pdf"]["rev"]
            wait_current_file(TARGET_SECTION, timeout=12000)
            page.wait_for_timeout(300)
            al = active_line()
            assert abs(al["num"] - target_line) <= 3, (al, target_line)
            assert "SyncTeX" in al["text"], al
            shot("04-reverse-sync.png")

            # ---- zoom and refresh preserve reading position/zoom ----
            page.click("#zoomInBtn")
            page.click("#zoomInBtn")
            page.wait_for_timeout(500)
            zoom_before = page.locator("#zoomLabel").inner_text()
            page.evaluate("() => { const el = document.querySelector('#pdfContainer'); el.scrollTop = Math.min(120, Math.max(0, el.scrollHeight - el.clientHeight)); }")
            page.wait_for_timeout(250)
            ratio_zoom_before = page.evaluate("() => { const el = document.querySelector('#pdfContainer'); return el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight); }")
            page.click("#zoomInBtn")
            page.wait_for_timeout(500)
            zoom_after = page.locator("#zoomLabel").inner_text()
            assert zoom_after != zoom_before
            ratio_zoom_after = page.evaluate("() => { const el = document.querySelector('#pdfContainer'); return el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight); }")
            assert abs(ratio_zoom_after - ratio_zoom_before) < 0.08, (ratio_zoom_before, ratio_zoom_after)
            page.evaluate("() => { const el = document.querySelector('#pdfContainer'); const max = el.scrollHeight - el.clientHeight; el.scrollTop = max * 0.35; window.__oldCanvas = document.querySelector('.pdf-page canvas'); }")
            page.wait_for_timeout(200)
            ratio_refresh_before = page.evaluate("() => { const el = document.querySelector('#pdfContainer'); return el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight); }")
            page.click("#refreshPdfBtn")
            wait_pdf_rendered(old_canvas_js=True)
            page.wait_for_timeout(350)
            ratio_refresh_after = page.evaluate("() => { const el = document.querySelector('#pdfContainer'); return el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight); }")
            assert abs(ratio_refresh_after - ratio_refresh_before) < 0.08, (ratio_refresh_before, ratio_refresh_after)
            assert page.locator("#zoomLabel").inner_text() == zoom_after
            shot("05-zoom-refresh.png")

            # ---- PDF-only mode toggle ----
            page.click("#pdfOnlyBtn")
            page.wait_for_function(
                "() => document.querySelector('#app').classList.contains('pdf-only') && document.querySelector('#pdfOnlyBtn').getAttribute('aria-pressed') === 'true'",
                timeout=5000,
            )
            assert not page.locator("#editorPane").is_visible()
            assert not page.locator("#sidebar").is_visible()
            assert page.locator("#pdfPane").is_visible()
            assert page.locator(".pdf-page canvas").count() >= 1
            shot("06-pdf-only.png")
            page.click("#pdfOnlyBtn")
            page.wait_for_function(
                "() => !document.querySelector('#app').classList.contains('pdf-only') && document.querySelector('#pdfOnlyBtn').getAttribute('aria-pressed') === 'false'",
                timeout=5000,
            )
            assert page.locator("#editorPane").is_visible()
            assert page.locator("#sidebar").is_visible()
            assert page.locator("#pdfPane").is_visible()

            # ---- compile error, diagnostics click-to-locate, keep last successful PDF ----
            good_rev = get_state()["pdf"]["rev"]
            page.click(".cm-content")
            page.keyboard.press("Meta+ArrowUp" if sys.platform == "darwin" else "Control+Home")
            page.keyboard.insert_text("\\undefinedcommandxyz")
            page.keyboard.press("Enter")
            wait_dirty(True)
            page.click("#compileBtn")
            state = wait_state(lambda s: s["compile"]["status"] == "error" and not s["compile"]["running"], timeout=90, label="compile error")
            assert state["pdf"]["rev"] == good_rev
            assert state["compile"]["diagnostics"], state["compile"]
            assert any(d["severity"] == "error" for d in state["compile"]["diagnostics"])
            page.wait_for_function("() => document.querySelector('#statusText').textContent === 'Compilation failed'", timeout=10000)
            page.wait_for_selector(".diag-item.error", timeout=10000)
            assert page.locator(".pdf-page canvas").count() >= 1
            assert "hidden" not in (page.get_attribute("#pdfStaleBadge", "class") or "")
            assert "Last successful PDF" in page.locator("#pdfStaleBadge").inner_text()
            page.locator(".diag-item.error").first.click()
            wait_current_file(TARGET_SECTION, timeout=10000)
            page.wait_for_timeout(250)
            al = active_line()
            assert "undefinedcommandxyz" in al["text"], al
            shot("07-error-diagnostics.png")

            # Restore the source externally; the clean editor auto-syncs over SSE, then recompile.
            (project / TARGET_SECTION).write_text(target_source, encoding="utf-8")
            page.wait_for_function(
                "() => !document.querySelector('.cm-content').innerText.includes('undefinedcommandxyz')",
                timeout=15000,
            )
            page.wait_for_timeout(300)
            page.click("#compileBtn")
            state = wait_compile_success(previous_rev=good_rev, main_file="main.tex", engine="pdflatex")
            assert "hidden" in (page.get_attribute("#pdfStaleBadge", "class") or "")
            shot("08-recovered.png")

            # ---- delayed conflict reload must not discard edits typed while loading disk version ----
            page.click(".cm-content")
            page.keyboard.press("Meta+ArrowDown" if sys.platform == "darwin" else "Control+End")
            page.keyboard.insert_text("\n% local conflict base\n")
            wait_dirty(True)
            external_disk = target_source + "% external disk change\n"
            (project / TARGET_SECTION).write_text(external_disk, encoding="utf-8")
            wait_conflict(True)
            assert "conflict" in page.locator("#conflictText").inner_text() or "changed" in page.locator("#conflictText").inner_text()
            # Isolate editor conflict handling from the precise PDF coordinates.
            page.route("**/api/sync/reverse", lambda route: route.fulfill(
                json={"result": {"file": "main.tex", "line": 2, "column": 0}}
            ), times=1)
            with page.expect_response("**/api/sync/reverse"):
                page.locator(".pdf-page canvas").first.dblclick()
            page.wait_for_function("() => document.querySelector('#toast').textContent.includes('Resolve the conflict')")
            assert current_file() == TARGET_SECTION and is_dirty() and conflict_visible()
            shot("09-conflict-banner.png")
            arm_gate("GET", TARGET_NAME)
            page.click("#conflictReloadBtn")
            wait_gate_hit()
            page.click(".cm-content")
            page.keyboard.press("Meta+ArrowDown" if sys.platform == "darwin" else "Control+End")
            page.keyboard.insert_text("% reload-race-late\n")
            page.wait_for_timeout(150)
            release_gate()
            page.wait_for_timeout(500)
            doc_after_reload_race = editor_text()
            assert "local conflict base" in doc_after_reload_race and "reload-race-late" in doc_after_reload_race
            assert "external disk change" not in doc_after_reload_race
            assert conflict_visible(), "conflict banner must stay until the user chooses again"
            # Retrying reload without newer edits applies the disk version and resets history.
            page.click("#conflictReloadBtn")
            wait_conflict(False)
            page.wait_for_function(
                "() => document.querySelector('.cm-content').innerText.includes('external disk change')",
                timeout=10000,
            )
            doc_reloaded = editor_text()
            assert "reload-race-late" not in doc_reloaded and not is_dirty()
            page.click(".cm-content")
            page.keyboard.press("ControlOrMeta+z")
            page.wait_for_timeout(150)
            assert "reload-race-late" not in editor_text(), "Undo after reload restored discarded local edits"

            # ---- delayed conflict overwrite must keep newer edits and allow saving them ----
            page.click(".cm-content")
            page.keyboard.press("Meta+ArrowDown" if sys.platform == "darwin" else "Control+End")
            page.keyboard.insert_text("\n% overwrite-local\n")
            wait_dirty(True)
            external_overwrite = target_source + "% overwrite external\n"
            (project / TARGET_SECTION).write_text(external_overwrite, encoding="utf-8")
            wait_conflict(True)
            arm_gate("PUT", "/api/file")
            page.click("#conflictOverwriteBtn")
            wait_gate_hit()
            page.click(".cm-content")
            page.keyboard.press("Meta+ArrowDown" if sys.platform == "darwin" else "Control+End")
            page.keyboard.insert_text("% overwrite-race-late\n")
            page.wait_for_timeout(150)
            release_gate()
            page.wait_for_timeout(500)
            assert not conflict_visible(), "successful overwrite should clear the conflict banner"
            doc_after_overwrite = editor_text()
            assert "overwrite-local" in doc_after_overwrite and "overwrite-race-late" in doc_after_overwrite
            assert is_dirty(), "newer edits typed during overwrite must stay dirty"
            assert page.locator("#saveState").inner_text().strip() == "Unsaved", page.locator("#saveState").inner_text()
            assert "overwrite-race-late" not in (project / TARGET_SECTION).read_text(encoding="utf-8")
            page.click("#saveBtn")
            wait_file_contains(project / TARGET_SECTION, "overwrite-race-late")
            page.wait_for_function(
                "() => document.querySelector('#saveState').textContent === 'Saved' && document.querySelector('#dirtyDot').classList.contains('hidden')",
                timeout=10000,
            )

            # ---- engine switch with config dialog, then main-file switch ----
            prev_rev = get_state()["pdf"]["rev"]
            select_control("#engineSelect", "xelatex")
            wait_state(lambda s: s["config"]["engine"] == "xelatex", timeout=20)
            page.click("#compileBtn")
            state = wait_compile_success(previous_rev=prev_rev, main_file="main.tex", engine="xelatex")
            page.click("#configBtn")
            page.wait_for_function("() => document.querySelector('#configDialog').open", timeout=5000)
            config_text = page.locator("#configBody").inner_text()
            assert "xelatex" in config_text and "-xelatex" in config_text and "-no-shell-escape" in config_text and "-norc" in config_text
            shot("10-config-dialog.png")
            page.keyboard.press("Escape")
            page.wait_for_timeout(200)

            prev_rev = state["pdf"]["rev"]
            editing = current_file()
            original = (project / editing).read_bytes()
            page.click(".cm-content")
            page.keyboard.press("Meta+ArrowDown" if sys.platform == "darwin" else "Control+End")
            page.keyboard.insert_text("% unsaved while switching main\n")
            wait_dirty(True)
            select_control("#mainSelect", "alt-main.tex")
            wait_state(lambda s: s["mainFile"] == "alt-main.tex" and s["config"]["main"] == "alt-main.tex", timeout=20)
            assert current_file() == editing and is_dirty()
            assert (project / editing).read_bytes() == original
            page.click("#compileBtn")
            state = wait_compile_success(previous_rev=prev_rev, main_file="alt-main.tex", engine="xelatex")
            page.wait_for_timeout(600)
            page.click("#tabOutlineBtn")
            page.wait_for_timeout(300)
            outline_alt = page.locator(".outline-item").all_inner_texts()
            assert any("Alt Section" in t for t in outline_alt), outline_alt
            shot("11-main-switched.png")

            # ---- narrow-width sidebar and toolbar usability ----
            def check_narrow(width, height, name):
                page.set_viewport_size({"width": width, "height": height})
                page.wait_for_timeout(350)
                if "collapsed" in (page.get_attribute("#sidebar", "class") or ""):
                    page.click("#collapseSidebarBtn")
                open_build_settings()
                page.wait_for_timeout(150)
                overflow = page.evaluate(
                    """() => ({
                      doc: document.documentElement.scrollWidth - window.innerWidth,
                      topbar: document.querySelector('.topbar').scrollWidth - document.querySelector('.topbar').clientWidth,
                      workspace: document.querySelector('.workspace').scrollWidth - document.querySelector('.workspace').clientWidth
                    })"""
                )
                assert overflow["doc"] <= 2 and overflow["topbar"] <= 2 and overflow["workspace"] <= 2, (width, overflow)
                controls = [
                    "#sidebar",
                    "#buildSettings summary",
                    "#mainSelect",
                    "#engineSelect",
                    "#modeSelect",
                    "#trustToggle",
                    "#compileBtn",
                    "#pdfOnlyBtn",
                    "#saveBtn",
                    "#configBtn",
                ]
                for selector in controls:
                    loc = page.locator(selector).first
                    assert loc.is_visible(), (width, selector)
                    box = loc.bounding_box()
                    assert box and box["width"] > 0 and box["height"] > 0, (width, selector, box)
                    assert box["x"] >= -1 and box["x"] + box["width"] <= width + 1, (width, selector, box)
                for selector in ["#pdfOnlyBtn", "#compileBtn", "#configBtn"]:
                    box = page.locator(selector).bounding_box()
                    assert box and box["y"] >= -1 and box["y"] + box["height"] <= height + 1, (width, selector, box)
                page.click("#collapseSidebarBtn")
                page.wait_for_timeout(150)
                assert "collapsed" in (page.get_attribute("#sidebar", "class") or "")
                page.click("#collapseSidebarBtn")
                page.wait_for_timeout(150)
                assert "collapsed" not in (page.get_attribute("#sidebar", "class") or "")
                shot(name)

            check_narrow(820, 900, "12-narrow-820.png")
            check_narrow(560, 900, "13-narrow-560.png")
            page.set_viewport_size({"width": 1440, "height": 900})
            page.wait_for_timeout(250)

            assert not external_requests, f"external requests: {external_requests}"
            assert not page_errors, f"page errors: {page_errors}"
            assert not console_errors, f"console errors: {console_errors}"
            print("SHOTS_DIR", shots)
            print(json.dumps({"shots": shots_list, "work": str(work), "pdf_rev": state["pdf"]["rev"]}, ensure_ascii=False, indent=2))
            browser.close()
        return 0
    finally:
        try:
            proc.send_signal(signal.SIGTERM)
            proc.wait(timeout=8)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
        server_log.close()


if __name__ == "__main__":
    sys.exit(main())
