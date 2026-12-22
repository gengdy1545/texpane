#!/usr/bin/env python3
"""Real browser flow for the shipped Orca adapter frame (simulated Orca host, not a desktop app).

This test loads the shipped `plugin/dist/editor/index.html` + JS in Playwright and simulates
only the documented Orca custom-editor frame API (`window.orca`) and the host's worker dispatch
(`panels.handle/post`, `host.call`, `editor.open`, document session, save/flush). The real
shipped `plugin/dist/worker.mjs`, real `latexmk`, real `SyncTeX`, a temporary synthetic
multipage TeX project, and real user interactions (clicks, keyboard, double-click) are used.

The Orca desktop application is NOT exercised. A simulated-host pass does not replace a desktop
test in Orca; it verifies the adapter's shipped frame JS+HTML, worker protocol, bounded PDF
transfer, SyncTeX integration, editing and save path in a browser.
"""

from __future__ import annotations

import hashlib
import html
import json
import os
import re
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

REPO = Path(__file__).resolve().parents[2]
DIST = REPO / "plugin" / "dist"
WORKER = DIST / "worker.mjs"
EDITOR_DIR = DIST / "editor"
HOST_HELPER = Path(__file__).resolve().parent / "orca_host.mjs"
BRIDGE_HELPER = Path(__file__).resolve().parent / "orca_frame_bridge.js"

MAX_CHUNK_BYTES = 384 * 1024  # packages/core MAX_REVISION_RANGE_BYTES
MAX_MESSAGE_BYTES = 1024 * 1024  # Orca frame response message limit
MAX_REQUEST_INPUT_BYTES = 64 * 1024  # conservative project frame->worker input budget
MAX_POST_BYTES = 256 * 1024  # worker post budget enforced by worker.ts comment
REQUIRED_HANDLERS = {
    "texpane.editorInit",
    "texpane.editorLocation",
    "texpane.wordCount",
    "texpane.getState",
    "texpane.selectProject",
    "texpane.compile",
    "texpane.pdfChunk",
    "texpane.forwardSync",
    "texpane.reverseSync",
}


# --------------------------------------------------------------------------- utilities


def log(message: str) -> None:
    print(message, flush=True)


def find_node() -> str:
    candidates: list[Path] = []
    override = os.environ.get("TEXPANE_NODE")
    if override:
        candidates.append(Path(override))
    which = shutil.which("node")
    if which:
        candidates.append(Path(which))
    home = Path.home()
    for pattern in (
        ".nvm/versions/node/*/bin/node",
        ".volta/tools/image/node/*/bin/node",
        ".fnm/node-versions/*/installation/bin/node",
    ):
        candidates.extend(sorted(home.glob(pattern), reverse=True))
    nvm_dir = os.environ.get("NVM_DIR")
    if nvm_dir:
        candidates.extend(sorted(Path(nvm_dir).glob("versions/node/*/bin/node"), reverse=True))

    seen: set[Path] = set()
    for candidate in candidates:
        try:
            resolved = candidate.resolve()
        except OSError:
            continue
        if resolved in seen or not resolved.is_file():
            continue
        seen.add(resolved)
        try:
            out = subprocess.check_output(
                [str(resolved), "--version"], text=True, stderr=subprocess.DEVNULL, timeout=5
            ).strip()
        except Exception:
            continue
        match = re.match(r"v(\d+)", out)
        if match and int(match.group(1)) >= 18:
            return str(resolved)
    raise RuntimeError("Node.js >= 18 not found; set TEXPANE_NODE or PATH")


def http_request(url: str, data: dict | None = None, timeout: float = 30.0):
    body = None
    headers = {}
    method = "GET"
    if data is not None:
        body = json.dumps(data).encode("utf-8")
        headers["content-type"] = "application/json"
        method = "POST"
    request = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as resp:
            raw = resp.read()
            status = resp.status
            content_type = resp.headers.get("content-type", "")
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        status = exc.code
        content_type = exc.headers.get("content-type", "")
    return status, raw, content_type


def wait_for(fn, timeout: float = 30.0, interval: float = 0.1, label: str = "condition"):
    deadline = time.time() + timeout
    last: object = None
    last_error: str | None = None
    while time.time() < deadline:
        try:
            result = fn()
        except Exception as exc:  # keep polling; final error reports the last failure
            last_error = f"{type(exc).__name__}: {exc}"
            result = None
        else:
            last_error = None
        if result:
            return result
        last = result
        time.sleep(interval)
    detail = f"last_error={last_error}" if last_error else f"last={str(last)[:600]}"
    raise AssertionError(f"timeout waiting for {label} ({timeout}s); {detail}")


class HostClient:
    def __init__(self, base_url: str):
        self.url = base_url.rstrip("/")

    def state(self) -> dict:
        status, raw, _ = http_request(f"{self.url}/__orca/state", timeout=20)
        if status != 200:
            raise AssertionError(f"host state failed HTTP {status}: {raw[:300]!r}")
        return json.loads(raw.decode("utf-8"))

    def rpc(self, name: str, input_value=None, timeout_ms: int | None = None, panel: dict | None = None):
        payload: dict = {"name": name, "input": {} if input_value is None else input_value}
        if timeout_ms is not None:
            payload["timeoutMs"] = timeout_ms
        if panel is not None:
            payload["panelId"] = panel["id"]
            payload["panel"] = panel
        status, raw, _ = http_request(f"{self.url}/__orca/rpc", data=payload, timeout=90)
        if status != 200:
            raise AssertionError(f"host rpc {name} HTTP {status}: {raw[:500]!r}")
        data = json.loads(raw.decode("utf-8"))
        if not data.get("ok"):
            err = data.get("error") or {}
            raise RuntimeError(f"rpc {name} failed: {err.get('code')}: {err.get('message')}")
        return data.get("output")

    def control(self, payload: dict):
        status, raw, _ = http_request(f"{self.url}/__orca/control", data=payload, timeout=30)
        if status != 200:
            raise AssertionError(f"host control HTTP {status}: {raw[:500]!r}")
        data = json.loads(raw.decode("utf-8"))
        if not data.get("ok"):
            err = data.get("error") or {}
            raise RuntimeError(f"control failed: {err.get('code')}: {err.get('message')}")
        return data

    def post(self, path: str, payload: dict):
        status, raw, _ = http_request(f"{self.url}{path}", data=payload, timeout=30)
        if status != 200:
            raise AssertionError(f"host POST {path} HTTP {status}: {raw[:500]!r}")
        return json.loads(raw.decode("utf-8"))

    def assembled_pdf(self, rev: str) -> bytes:
        status, raw, _ = http_request(
            f"{self.url}/__orca/assembled-pdf?rev={urllib.parse.quote(rev)}", timeout=30
        )
        if status != 200:
            raise AssertionError(f"assembled PDF {rev} unavailable HTTP {status}: {raw[:300]!r}")
        return raw


# --------------------------------------------------------------------------- fixture


PADDING_TEX = (
    "\\newcount\\padcount\\padcount=0\n"
    "\\loop\\leavevmode\\rule{0.1pt}{0.1pt}\\kern-0.1pt\\advance\\padcount by 1 "
    "\\ifnum\\padcount<17000 \\repeat\n"
)

TARGET_TEX = "\n".join(
    [
        "\\section{Target Section}",
        "\\label{sec:target}",
        "REVERSETARGETMARKER line for double click reverse sync.",
        "\\newpage",
        "\\section{Forward From Subfile}",
        "SUBFILEFORWARDMARKER line for forward sync from the subfile.",
        "",
        "Short trailing paragraph on the target file.",
        "",
    ]
)

MAIN_TEX = "\n".join(
    [
        "\\documentclass{article}",
        "\\pdfcompresslevel=0",
        "\\pdfobjcompresslevel=0",
        "\\begin{document}",
        "\\tableofcontents",
        "\\newpage",
        "\\section{Main Introduction}",
        "MAINFORWARDMARKER main intro paragraph for source to PDF sync.",
        "\\input{sections/target}",
        "\\newpage",
        "\\input{sections/padding}",
        "\\end{document}",
        "",
    ]
)


def line_number(text: str, marker: str) -> int:
    for index, line in enumerate(text.splitlines(), start=1):
        if marker in line:
            return index
    raise AssertionError(f"marker {marker} not found in fixture source")


def build_fixture(project: Path) -> dict:
    (project / "sections").mkdir(parents=True, exist_ok=True)
    main_path = project / "main.tex"
    target_path = project / "sections" / "target.tex"
    padding_path = project / "sections" / "padding.tex"
    main_path.write_text(MAIN_TEX, encoding="utf-8")
    target_path.write_text(TARGET_TEX, encoding="utf-8")
    padding_path.write_text(PADDING_TEX, encoding="utf-8")
    if shutil.which("xelatex") and shutil.which("kpsewhich") and all(
        subprocess.run(["kpsewhich", name], stdout=subprocess.DEVNULL).returncode == 0
        for name in ("ctexart.cls", "FandolSong-Regular.otf")
    ):
        # No page number, decorations or Latin characters. Missing glyphs leave a blank page.
        (project / "glyphs.tex").write_text(
            r"""\documentclass[fontset=fandol]{ctexart}
\pagestyle{empty}
\begin{document}
\Huge 中文字形渲染测试
\end{document}
""", encoding="utf-8")
    return {
        "main_path": main_path,
        "target_path": target_path,
        "padding_path": padding_path,
        "main_marker_line": line_number(MAIN_TEX, "MAINFORWARDMARKER"),
        "target_reverse_line": line_number(TARGET_TEX, "REVERSETARGETMARKER"),
        "target_forward_line": line_number(TARGET_TEX, "SUBFILEFORWARDMARKER"),
    }


# --------------------------------------------------------------------------- PDF helpers


def pdf_info(pdf_path: Path) -> dict:
    if not shutil.which("pdfinfo"):
        import pymupdf
        with pymupdf.open(pdf_path) as doc:
            rect = doc[0].rect
            return {"pages": len(doc), "width": rect.width, "height": rect.height}
    out = subprocess.check_output(["pdfinfo", str(pdf_path)], text=True)
    pages = int(re.search(r"^Pages:\s+(\d+)", out, re.M).group(1))
    size = re.search(r"^Page size:\s+([\d.]+)\s+x\s+([\d.]+)\s+pts", out, re.M)
    if not size:
        raise AssertionError(f"pdfinfo did not report page size: {out[:400]}")
    return {"pages": pages, "width": float(size.group(1)), "height": float(size.group(2))}


def pdf_word_boxes(pdf_path: Path, needle: str) -> list[dict]:
    if not shutil.which("pdftotext"):
        import pymupdf
        with pymupdf.open(pdf_path) as doc:
            return [
                dict(page=page.number + 1, width=page.rect.width, height=page.rect.height,
                     xMin=x0, yMin=y0, xMax=x1, yMax=y1, word=word)
                for page in doc
                for x0, y0, x1, y1, word, *_ in page.get_text("words")
                if needle in word
            ]
    out = subprocess.check_output(["pdftotext", "-bbox", str(pdf_path), "-"], text=True)
    page = 0
    boxes: list[dict] = []
    for line in out.splitlines():
        page_match = re.search(r'<page\s+width="([\d.]+)"\s+height="([\d.]+)"', line)
        if page_match:
            page += 1
            page_dims = (float(page_match.group(1)), float(page_match.group(2)))
        for word_match in re.finditer(
            r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)</word>',
            line,
        ):
            word = html.unescape(word_match.group(5))
            if needle in word:
                boxes.append(
                    {
                        "page": page,
                        "xMin": float(word_match.group(1)),
                        "yMin": float(word_match.group(2)),
                        "xMax": float(word_match.group(3)),
                        "yMax": float(word_match.group(4)),
                        "width": page_dims[0],
                        "height": page_dims[1],
                        "word": word,
                    }
                )
    return boxes


def pdf_text(pdf_path: Path) -> str:
    if not shutil.which("pdftotext"):
        import pymupdf
        with pymupdf.open(pdf_path) as doc:
            return "\n".join(page.get_text() for page in doc)
    return subprocess.check_output(["pdftotext", str(pdf_path), "-"], text=True)


# --------------------------------------------------------------------------- browser helpers


def make_bridge_script(bridge_source: str, server_url: str, tab_id: str, rel_path: str, locale: str) -> str:
    placeholder = "__ORCA_BRIDGE_CONFIG__"
    if bridge_source.count(placeholder) != 1:
        raise AssertionError("bridge helper must contain exactly one config placeholder")
    config = {"locale": locale, "serverUrl": server_url, "tabId": tab_id, "path": rel_path}
    return bridge_source.replace(placeholder, json.dumps(config), 1)


class Flow:
    def __init__(self, work: Path, host: HostClient, project: Path, shots: Path, bridge_source: str):
        self.work = work
        self.host = host
        self.project = project
        self.shots = shots
        self.bridge_source = bridge_source
        self.screenshots: list[str] = []
        self.pages_info: list[tuple[str, object]] = []
        self.unexpected_requests: list[dict] = []
        self.page_errors: list[dict] = []
        self.console_errors: list[dict] = []
        self.http_errors: list[dict] = []
        self.request_failures: list[dict] = []
        self.page_seq = 0

    def shot(self, page, filename: str) -> str:
        path = self.shots / filename
        page.screenshot(path=str(path))
        path_str = str(path)
        if path_str not in self.screenshots:
            self.screenshots.append(path_str)
        return path_str

    def open_editor(self, context, label: str, rel_path: str, locale: str = "en-US"):
        self.page_seq += 1
        tab_id = f"tab-{self.page_seq}-{label}"
        page = context.new_page()
        page.set_default_timeout(15000)
        page.add_init_script(make_bridge_script(self.bridge_source, self.host.url, tab_id, rel_path, locale))

        def on_request(request):
            url = request.url
            allowed = (
                url == self.host.url
                or url.startswith(self.host.url + "/")
                or url.startswith("data:")
                or url.startswith("blob:")
                or url.startswith("about:")
            )
            if not allowed:
                self.unexpected_requests.append({"page": label, "url": url})

        def on_page_error(err):
            self.page_errors.append({"page": label, "error": str(err)})

        def on_console(msg):
            if msg.type == "error":
                self.console_errors.append({"page": label, "text": msg.text})

        def on_response(resp):
            if resp.status >= 400:
                self.http_errors.append({"page": label, "status": resp.status, "url": resp.url})

        def on_request_failed(request):
            if request.url.startswith(self.host.url):
                self.request_failures.append(
                    {"page": label, "url": request.url, "failure": request.failure}
                )

        page.on("request", on_request)
        page.on("pageerror", on_page_error)
        page.on("console", on_console)
        page.on("response", on_response)
        page.on("requestfailed", on_request_failed)
        self.pages_info.append((label, page))
        page.goto(self.host.url + "/", wait_until="domcontentloaded")
        return page, tab_id

    def wait_editor_loaded(self, page, marker: str, timeout: float = 25.0):
        page.wait_for_selector(".cm-content", state="visible", timeout=int(timeout * 1000))
        page.wait_for_function(
            """(marker) => {
                const el = document.querySelector('.cm-content');
                return !!el && el.innerText.includes(marker);
            }""",
            arg=marker,
            timeout=int(timeout * 1000),
        )

    def click_editor_line(self, page, marker: str, timeout: float = 12.0):
        loc = page.locator(".cm-line").filter(has_text=marker).first
        loc.wait_for(state="visible", timeout=int(timeout * 1000))
        loc.scroll_into_view_if_needed()
        box = loc.bounding_box()
        if not box or box["width"] < 2 or box["height"] < 2:
            raise AssertionError(f"editor line for {marker} has no usable box: {box}")
        loc.click(position={"x": min(16.0, box["width"] / 2.0), "y": box["height"] / 2.0})
        page.wait_for_function(
            """(marker) => {
                const active = document.querySelector('.cm-activeLine');
                return !!active && active.textContent.includes(marker);
            }""",
            arg=marker,
            timeout=int(timeout * 1000),
        )

    def wait_active_marker(self, page, marker: str, timeout: float = 10.0):
        page.wait_for_function(
            """(marker) => {
                const active = document.querySelector('.cm-activeLine');
                if (active && active.textContent.includes(marker)) return true;
                const flashes = [...document.querySelectorAll('.cm-sync-flash')];
                return flashes.some((el) => el.textContent.includes(marker));
            }""",
            arg=marker,
            timeout=int(timeout * 1000),
        )
        return page.evaluate(
            """(marker) => {
                const active = document.querySelector('.cm-activeLine');
                const flash = [...document.querySelectorAll('.cm-sync-flash')]
                    .find((el) => el.textContent.includes(marker));
                const el = (active && active.textContent.includes(marker) && active) || flash || null;
                const gutter = document.querySelector('.cm-activeLineGutter');
                return {
                    text: el ? el.textContent : '',
                    activeLineNumber: gutter ? (gutter.textContent || '').trim() : null
                };
            }""",
            marker,
        )

    def wait_editor_init(self, since_count: int, path: str, timeout: float = 25.0) -> dict:
        def check():
            rpcs = self.host.state()["rpc"][since_count:]
            for entry in rpcs:
                if (
                    entry["name"] == "texpane.editorInit"
                    and entry.get("ok")
                    and isinstance(entry.get("outputSummary"), dict)
                    and entry["outputSummary"].get("path") == path
                ):
                    return entry
            return None

        return wait_for(check, timeout=timeout, label=f"editorInit {path}")

    def toolbar_metrics(self, page) -> dict:
        return page.evaluate(
            """() => {
                const rect = (el) => {
                    if (!el) return null;
                    const r = el.getBoundingClientRect();
                    return {x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height};
                };
                const toolbars = [...document.querySelectorAll('#toolbar')];
                const pane = document.querySelector('#pdfPane');
                const toolbar = toolbars.length === 1 ? toolbars[0] : null;
                const arrowIds = ['forwardSyncBtn', 'reverseSyncBtn', 'forwardSyncCompactBtn', 'reverseSyncCompactBtn'];
                const arrows = arrowIds.map((id) => {
                    const el = document.getElementById(id);
                    if (!el) return {id, exists: false};
                    const r = rect(el);
                    const cs = getComputedStyle(el);
                    return {
                        id,
                        exists: true,
                        visible: cs.display !== 'none' && cs.visibility !== 'hidden' && !!r && r.width > 0 && r.height > 0,
                        rect: r,
                        pressed: el.getAttribute('aria-pressed') === 'true' || el.classList.contains('active')
                    };
                });
                const buttons = toolbar ? [...toolbar.querySelectorAll('button,#pageIndicator,#buildState')].filter((b) => {
                    const r = b.getBoundingClientRect();
                    const cs = getComputedStyle(b);
                    return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
                }).map((b) => ({
                    id: b.id || '',
                    rect: rect(b)
                })) : [];
                const tRect = toolbar ? rect(toolbar) : null;
                const pRect = rect(pane);
                const outside = tRect ? buttons.filter((b, i) => (
                    (i > 0 && b.rect.x < buttons[i - 1].rect.right - 0.5) ||
                    b.rect.x < tRect.x - 1 || b.rect.right > tRect.right + 1 ||
                    b.rect.y < tRect.y - 1 || b.rect.bottom > tRect.bottom + 1 ||
                    b.rect.x < -1 || b.rect.right > innerWidth + 1
                )) : [];
                return {
                    body: rect(document.querySelector('#body')),
                    editorPane: rect(document.querySelector('#editorPane')),
                    editorHost: rect(document.querySelector('#editorHost')),
                    pdfPane: pRect,
                    toolbar: tRect,
                    pdfContainer: rect(document.querySelector('#pdfContainer')),
                    toolbarCount: toolbars.length,
                    toolbarInPane: !!toolbar && !!pane && pane.contains(toolbar),
                    toolbarScrollWidth: toolbar ? toolbar.scrollWidth : null,
                    toolbarClientWidth: toolbar ? toolbar.clientWidth : null,
                    docScrollWidth: document.documentElement.scrollWidth,
                    innerWidth,
                    outside,
                    arrows,
                    picking: !!document.querySelector('.picking')
                };
            }"""
        )

    def assert_toolbar_fits(self, page, label: str) -> dict:
        info = self.toolbar_metrics(page)
        if info["toolbarCount"] != 1 or not info["toolbarInPane"]:
            raise AssertionError(
                f"{label}: #toolbar must be the single toolbar inside #pdfPane "
                f"(count={info['toolbarCount']}, inPane={info['toolbarInPane']})"
            )
        if info["toolbar"] and (
            info["toolbarScrollWidth"] > info["toolbarClientWidth"] + 1
            or info["toolbar"]["width"] <= 0
        ):
            raise AssertionError(f"{label}: toolbar overflows: {info['toolbar']}")
        if info["outside"]:
            raise AssertionError(f"{label}: toolbar buttons do not fit: {info['outside']}")
        if info["docScrollWidth"] > info["innerWidth"] + 1:
            raise AssertionError(
                f"{label}: document overflows horizontally "
                f"({info['docScrollWidth']} > {info['innerWidth']})"
            )
        if info["picking"] or any(a.get("pressed") for a in info["arrows"]):
            raise AssertionError(f"{label}: unexpected persistent picking mode")
        for arrow in info["arrows"]:
            if not arrow["exists"]:
                continue
            if arrow["visible"]:
                r = arrow["rect"]
                if r["x"] < -1 or r["right"] > info["innerWidth"] + 1:
                    raise AssertionError(f"{label}: visible arrow {arrow['id']} is offscreen: {r}")
        visible_forward = [a for a in info["arrows"] if a["id"].startswith("forward") and a["visible"]]
        visible_reverse = [a for a in info["arrows"] if a["id"].startswith("reverse") and a["visible"]]
        if len(visible_forward) != 1 or len(visible_reverse) != 1:
            raise AssertionError(f"{label}: sync arrows must stay visible: {info['arrows']}")
        return info

    def verify_editor_controls(self, page):
        def box(selector):
            bounds = page.locator(selector).bounding_box()
            if not bounds:
                raise AssertionError(f"missing visible control {selector}")
            return bounds

        info = self.assert_toolbar_fits(page, "split")
        if not info["toolbar"] or not info["pdfPane"]:
            raise AssertionError("missing #toolbar or #pdfPane in split layout")
        body, source = info["body"], info["editorHost"]
        editor_pane = info["editorPane"]
        if not body or not source or not editor_pane:
            raise AssertionError(f"missing layout elements: {info}")
        if abs(editor_pane["y"] - body["y"]) > 2 or abs(editor_pane["bottom"] - body["bottom"]) > 3:
            raise AssertionError(f"source pane does not span full body height: {editor_pane}, {body}")
        if abs(source["y"] - body["y"]) > 2 or abs(source["bottom"] - body["bottom"]) > 3:
            raise AssertionError(f"editor host does not reach full height: {source}, {body}")
        if abs(info["pdfPane"]["y"] - body["y"]) > 2 or abs(info["pdfPane"]["bottom"] - body["bottom"]) > 3:
            raise AssertionError(f"PDF pane does not span body height: {info['pdfPane']}, {body}")
        toolbar = info["toolbar"]
        if toolbar["x"] < info["pdfPane"]["x"] - 1 or toolbar["right"] > info["pdfPane"]["right"] + 1:
            raise AssertionError(f"toolbar is not inside PDF pane bounds: {toolbar}, {info['pdfPane']}")
        if info["pdfContainer"] and info["pdfContainer"]["y"] < toolbar["bottom"] - 1:
            raise AssertionError(f"PDF container overlaps its toolbar: {info['pdfContainer']}, {toolbar}")
        page.mouse.move(10, 10)
        compile_btn = page.locator("#compileBtn")
        assert compile_btn.evaluate("b => getComputedStyle(b).backgroundColor") == "rgba(0, 0, 0, 0)"
        assert abs(box("#compileBtn")["x"] - toolbar["x"]) < 16
        assert page.locator("#buildState").get_attribute("data-state") == "success"
        assert not page.locator("#buildState").is_visible(), "unexpected persistent success icon"

        # Drag the divider: source width must follow the pointer in both directions.
        splitter = box("#splitter")
        width_before = source["width"]
        edge = splitter["x"] + splitter["width"] / 2
        drag_y = source["y"] + min(65.0, splitter["height"] / 2)
        forward, reverse = box("#forwardSyncBtn"), box("#reverseSyncBtn")
        assert forward["y"] + forward["height"] <= reverse["y"]
        for arrow in (forward, reverse):
            assert source["right"] <= arrow["x"] <= edge, "sync control covers source scrollbar"
        for selector in (".cm-scroller", ".pdf-container"):
            assert page.locator(selector).evaluate("el => getComputedStyle(el).scrollbarWidth") == "thin"
        for delta in (80.0, 0.0):
            page.mouse.move(edge if delta > 0 else edge + 80.0, drag_y)
            page.mouse.down()
            page.mouse.move(edge + delta, drag_y, steps=5)
            page.mouse.up()
            expected = width_before + delta
            actual = box("#editorHost")["width"]
            if abs(actual - expected) > 10:
                raise AssertionError(f"divider drag missed its target: expected {expected}, got {actual}")
        self.assert_toolbar_fits(page, "split after drag")

        page.locator("#pdfOnlyBtn").click()
        if page.locator("#editorHost").is_visible():
            raise AssertionError("PDF-only mode did not hide the source pane")
        pdf_only_info = self.assert_toolbar_fits(page, "pdf-only")
        if pdf_only_info["pdfContainer"]["width"] <= info["pdfContainer"]["width"]:
            raise AssertionError("PDF-only mode did not reclaim the source column")
        page.locator("#pdfOnlyBtn").click()
        page.wait_for_function(
            """() => {
                const el = document.querySelector('#editorHost');
                const r = el && el.getBoundingClientRect();
                return !!r && r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none';
            }""",
            timeout=5000,
        )
        restored = self.assert_toolbar_fits(page, "split restored")
        if abs(restored["editorHost"]["y"] - restored["body"]["y"]) > 2:
            raise AssertionError(f"source lost full height after PDF-only: {restored['editorHost']}, {restored['body']}")

        page.set_viewport_size({"width": 540, "height": 830})
        page.wait_for_function(
            """() => {
                const editor = document.querySelector('#editorPane').getBoundingClientRect();
                const pane = document.querySelector('#pdfPane').getBoundingClientRect();
                return pane.top >= editor.bottom - 2 && pane.height > 100;
            }""",
            timeout=5000,
        )
        self.assert_toolbar_fits(page, "narrow")
        self.shot(page, "01-stacked.png")
        for width in (400, 340, 305, 260):
            page.set_viewport_size({"width": width, "height": 830})
            self.assert_toolbar_fits(page, f"stacked {width}")
        # A long page counter and a build error used to overlap the compact arrows.
        page.evaluate("""() => {
            document.querySelector('#pageIndicator').textContent = '120 / 165';
            document.querySelector('#buildState').dataset.state = 'error';
        }""")
        self.assert_toolbar_fits(page, "narrow long document with error")
        page.evaluate("() => document.querySelector('#buildState').dataset.state = 'success'")
        page.click("#pdfOnlyBtn")
        narrow = self.assert_toolbar_fits(page, "narrow PDF-only")
        assert abs(narrow["pdfPane"]["height"] - narrow["body"]["height"]) < 2
        page.click("#pdfOnlyBtn")
        page.set_viewport_size({"width": 1440, "height": 900})
        self.wait_preview_rendered(page)
        self.assert_toolbar_fits(page, "split after narrow")
        log("EDITOR_CONTROLS_OK toolbar-in-pdfPane, full-height source, arrows, drag, PDF-only and narrow layout")

    def check_selection_count(self, page):
        self.click_editor_line(page, "MAINFORWARDMARKER")
        page.keyboard.press("Home")
        before = len(self.host.state()["rpc"])
        page.keyboard.press("Shift+End")
        def selected(entry):
            stats = (entry.get("inputSummary") or {}).get("selection") or {}
            return stats.get("words", {}).get("body", {}).get("en") == 9

        update = self.wait_new_rpc("texpane.editorLocation", before,
                                   lambda entry: entry["inputSummary"].get("selectionId"), timeout=8)
        if update["inputSummary"].get("selection") is not None:
            raise AssertionError("selection was parsed before a request")
        if "MAINFORWARDMARKER" in json.dumps(update["inputSummary"]):
            raise AssertionError("the editor sent selected text to the worker")
        current_state = self.host.rpc("texpane.getState", {})
        request = {
            "workspaceId": self.host.state()["workspaceId"],
            "scope": "selection",
            "generation": current_state["selection"]["generation"],
        }
        counted = self.host.rpc("texpane.wordCount", request)
        reply = self.wait_new_rpc("texpane.editorLocation", before, selected, timeout=8)
        if "MAINFORWARDMARKER" in json.dumps(reply["inputSummary"]):
            raise AssertionError("the selection reply included source content")
        if counted["stats"]["words"]["body"] != {"en": 9, "zh": 0}:
            raise AssertionError(f"selection was not counted correctly: {counted}")
        before = len(self.host.state()["rpc"])
        page.keyboard.press("ArrowLeft")
        self.wait_new_rpc("texpane.editorLocation", before,
                          lambda entry: "selectionId" not in entry["inputSummary"]
                          and entry["inputSummary"].get("selection") is None, timeout=8)
        before = len(self.host.state()["rpc"])
        page.keyboard.press("ArrowRight")
        page.wait_for_timeout(450)
        if any(entry["name"] == "texpane.editorLocation" for entry in self.host.state()["rpc"][before:]):
            raise AssertionError("same-line cursor movement repeated a location report")
        log("SELECTION_COUNT_OK on demand, same-line selection, clear and deduplication")

    def wait_sidebar_location(self, file: str, line: int):
        wait_for(
            lambda: self.host.rpc("texpane.getState", {}).get("editorLocation")
            == {"file": file, "line": line},
            timeout=8,
            label=f"sidebar location {file}:{line}",
        )

    def wait_compiled(self, previous_rev: str | None = None, timeout: float = 90.0) -> dict:
        deadline = time.time() + timeout
        last = None
        while time.time() < deadline:
            try:
                state = self.host.rpc("texpane.getState", {})
            except Exception as exc:
                last = {"rpc_error": str(exc)}
                time.sleep(0.2)
                continue
            last = state
            compile_state = state.get("compile") or {}
            pdf = state.get("pdf")
            rev = pdf.get("rev") if isinstance(pdf, dict) else None
            if (
                not compile_state.get("running")
                and compile_state.get("status") == "error"
                and (pdf is None or rev == previous_rev)
            ):
                raise AssertionError(
                    "compile failed: "
                    + json.dumps(
                        {
                            "errorSummary": compile_state.get("errorSummary"),
                            "diagnostics": compile_state.get("diagnostics", [])[:4],
                            "logTail": compile_state.get("logTail", "")[-1200:],
                        },
                        ensure_ascii=False,
                    )
                )
            if (
                compile_state.get("status") == "success"
                and not compile_state.get("running")
                and rev
                and rev != previous_rev
            ):
                return state
            time.sleep(0.15)
        raise AssertionError(
            "timeout waiting for compile success; last="
            + json.dumps(
                {
                    "compile": (last or {}).get("compile") if isinstance(last, dict) else last,
                    "pdf": (last or {}).get("pdf") if isinstance(last, dict) else None,
                },
                ensure_ascii=False,
            )[:1800]
        )

    def wait_chunks(self, rev: str, timeout: float = 35.0) -> dict:
        def check():
            state = self.host.state()
            by_rev = (state.get("chunks") or {}).get("byRev", {})
            entry = by_rev.get(rev)
            if entry and entry.get("complete") and entry.get("assembledBytes") == entry.get("size"):
                return entry
            return None

        return wait_for(check, timeout=timeout, label=f"assembled PDF chunks for {rev}")

    def wait_preview_rendered(self, page, timeout: float = 30.0):
        page.wait_for_selector(".pdf-page", timeout=int(timeout * 1000))
        # Off-screen pages have no backing store. Check every visible page, then
        # scroll to individual targets and check their actual pixels below.
        page.wait_for_function(
            """() => {
                const view = document.querySelector('#pdfContainer').getBoundingClientRect();
                const visible = Array.from(document.querySelectorAll('.pdf-page')).filter(el => {
                    const r = el.getBoundingClientRect();
                    return r.bottom > view.top && r.top < view.bottom;
                });
                return visible.length > 0 && visible.every(el => {
                    const c = el.querySelector('canvas');
                    return c && c.width >= 50 && c.height >= 50;
                });
            }""",
            timeout=int(timeout * 1000),
        )

    def wait_page_canvas_rendered(self, page, page_number: int, timeout: float = 15.0):
        page.locator(f'.pdf-page[data-page="{page_number}"]').scroll_into_view_if_needed()
        page.wait_for_function(
            """(pageNumber) => {
                const canvas = document.querySelector(`.pdf-page[data-page="${pageNumber}"] canvas`);
                if (!canvas || canvas.width < 50 || canvas.height < 50) return false;
                const ctx = canvas.getContext('2d');
                try {
                    const w = Math.min(canvas.width, 220);
                    const h = Math.min(canvas.height, 220);
                    const data = ctx.getImageData(0, 0, w, h).data;
                    for (let i = 0; i < data.length; i += 4) {
                        if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) return true;
                    }
                } catch (_err) {
                    return false;
                }
                return false;
            }""",
            arg=page_number,
            timeout=int(timeout * 1000),
        )

    def wait_new_rpc(self, name: str, since_count: int, predicate=None, timeout: float = 25.0):
        def check():
            entries = self.host.state()["rpc"][since_count:]
            for entry in entries:
                if entry["name"] == name and entry.get("ok") and (
                    predicate is None or predicate(entry)
                ):
                    return entry
            return None

        return wait_for(check, timeout=timeout, label=f"successful rpc {name}")

    def wait_newer_tab_text(self, tab_id: str, needle: str, timeout: float = 12.0):
        def check():
            state = self.host.state()
            for tab in state.get("documents", {}).get("tabs", []):
                if tab.get("tabId") == tab_id and needle in (tab.get("hostText") or ""):
                    return tab
            return None

        return wait_for(check, timeout=timeout, label=f"host document text contains {needle}")

    def validate_chunks(self, rev: str, assembled_path: Path) -> dict:
        state = self.host.state()
        by_rev = state["chunks"]["byRev"].get(rev)
        if not by_rev:
            raise AssertionError(f"no pdfChunk data recorded for revision {rev}")
        size = by_rev["size"]
        offsets = by_rev["offsets"]
        requests = by_rev["requests"]
        if not (size > 2 * MAX_CHUNK_BYTES):
            raise AssertionError(
                f"fixture PDF revision {rev} size {size} is not large enough for >=3 chunks "
                f"(needs > {2 * MAX_CHUNK_BYTES})"
            )
        if not by_rev.get("complete") or by_rev.get("assembledBytes") != size:
            raise AssertionError(f"chunked PDF {rev} did not assemble completely: {by_rev}")
        if len(offsets) < 3:
            raise AssertionError(f"expected at least 3 distinct bounded chunk offsets, got {offsets}")
        if len(requests) < 3:
            raise AssertionError(f"expected at least 3 pdfChunk responses, got {len(requests)}")

        required_chunks = (size + MAX_CHUNK_BYTES - 1) // MAX_CHUNK_BYTES
        # Server's complete assembly already checked contiguous coverage.
        if offsets[0] != 0:
            raise AssertionError(f"chunk offsets do not start at 0: {offsets[:6]}")

        chunk_rpcs = [
            entry
            for entry in state["rpc"]
            if entry["name"] == "texpane.pdfChunk"
            and (entry.get("inputSummary") or {}).get("rev") == rev
        ]
        if not chunk_rpcs:
            raise AssertionError(f"no texpane.pdfChunk rpc entries for revision {rev}")
        failed = [entry for entry in chunk_rpcs if not entry.get("ok")]
        if failed:
            raise AssertionError(
                f"failed pdfChunk requests for {rev}: "
                + json.dumps(
                    [
                        {
                            "seq": e.get("seq"),
                            "errorCode": e.get("errorCode"),
                            "errorMessage": e.get("errorMessage"),
                            "input": e.get("inputSummary"),
                        }
                        for e in failed[:5]
                    ],
                    ensure_ascii=False,
                )
            )
        for entry in chunk_rpcs:
            inp = entry.get("inputSummary") or {}
            length = inp.get("length")
            offset = inp.get("offset")
            if not isinstance(length, int) or length < 1 or length > MAX_CHUNK_BYTES:
                raise AssertionError(f"pdfChunk request length out of bounds: {inp}")
            if not isinstance(offset, int) or offset < 0:
                raise AssertionError(f"pdfChunk request offset invalid: {inp}")
            if entry.get("outputBytes", 0) > MAX_MESSAGE_BYTES:
                raise AssertionError(
                    f"pdfChunk response exceeds 1 MiB bridge limit: {entry.get('outputBytes')}"
                )
        for request in requests:
            requested = request.get("requestedLength")
            if not isinstance(requested, int) or requested < 1 or requested > MAX_CHUNK_BYTES:
                raise AssertionError(f"pdfChunk response requestedLength invalid: {request}")

        pdf_bytes = assembled_path.read_bytes()
        if len(pdf_bytes) != size or not pdf_bytes.startswith(b"%PDF-"):
            raise AssertionError(
                f"assembled PDF invalid: bytes={len(pdf_bytes)} size={size} head={pdf_bytes[:8]!r}"
            )
        total_rpcs = sum(1 for e in state["rpc"] if e["name"] == "texpane.pdfChunk")
        return {
            "rev": rev,
            "size": size,
            "chunks": len(offsets),
            "requiredChunks": required_chunks,
            "responses": len(requests),
            "maxRequestedLength": max(r.get("requestedLength", 0) for r in requests),
            "totalChunkRpcsInTrace": total_rpcs,
        }

    def ensure_pdf_point_visible(self, page, page_number: int, fx: float, fy: float) -> tuple[float, float]:
        selector = f'.pdf-page[data-page="{page_number}"]'
        loc = page.locator(selector).first
        loc.wait_for(state="visible", timeout=15000)
        loc.evaluate("(el) => el.scrollIntoView({block: 'center', inline: 'nearest'})")
        page.wait_for_timeout(120)

        def coords():
            rect = page.evaluate(
                """(sel) => {
                    const el = document.querySelector(sel);
                    if (!el) return null;
                    const r = el.getBoundingClientRect();
                    return {x: r.x, y: r.y, width: r.width, height: r.height};
                }""",
                selector,
            )
            if not rect or rect["width"] <= 0 or rect["height"] <= 0:
                return None
            x = rect["x"] + rect["width"] * fx
            y = rect["y"] + rect["height"] * fy
            return x, y, rect

        result = coords()
        if not result:
            raise AssertionError(f"PDF page {page_number} has no rendered box")
        x, y, rect = result
        viewport = page.viewport_size
        inside_viewport = (
            viewport
            and 1 <= x <= viewport["width"] - 1
            and 1 <= y <= viewport["height"] - 1
        )
        if not inside_viewport or not page.evaluate(
            """([x, y, pageNumber]) => {
                const el = document.elementFromPoint(x, y);
                const wrap = el && el.closest && el.closest('.pdf-page');
                return !!wrap && Number(wrap.dataset.page) === pageNumber;
            }""",
            [x, y, page_number],
        ):
            page.evaluate(
                """([fx, fy, pageNumber]) => {
                    const wrap = document.querySelector(`.pdf-page[data-page="${pageNumber}"]`);
                    if (!wrap) return;
                    const r = wrap.getBoundingClientRect();
                    const targetY = r.top + r.height * fy;
                    let ancestor = wrap.parentElement;
                    while (ancestor) {
                        const style = getComputedStyle(ancestor);
                        if (/(auto|scroll)/.test(style.overflowY) && ancestor.scrollHeight > ancestor.clientHeight) {
                            ancestor.scrollTop += targetY - window.innerHeight / 2;
                            return;
                        }
                        ancestor = ancestor.parentElement;
                    }
                    window.scrollBy(0, targetY - window.innerHeight / 2);
                }""",
                [fx, fy, page_number],
            )
            page.wait_for_timeout(150)
            result = coords()
            if not result:
                raise AssertionError(f"PDF page {page_number} lost its box after scrolling")
            x, y, rect = result
            if not page.evaluate(
                """([x, y, pageNumber]) => {
                    const el = document.elementFromPoint(x, y);
                    const wrap = el && el.closest && el.closest('.pdf-page');
                    return !!wrap && Number(wrap.dataset.page) === pageNumber;
                }""",
                [x, y, page_number],
            ):
                raise AssertionError(
                    f"computed click ({x:.1f},{y:.1f}) is not on PDF page {page_number} "
                    f"(page rect={rect}, viewport={page.viewport_size})"
                )
        return x, y

    def collect_evidence(self, error: str) -> dict:
        evidence: dict = {
            "error": error,
            "simulated_host": True,
            "screenshots": list(self.screenshots),
            "unexpected_requests": self.unexpected_requests,
            "page_errors": self.page_errors,
            "console_errors": self.console_errors,
            "http_errors": self.http_errors,
            "request_failures": self.request_failures,
            "dom": {},
        }
        try:
            state = self.host.state()
        except Exception as exc:
            evidence["host_state_error"] = str(exc)
            state = {}
        if state:
            evidence["handlers"] = state.get("handlers")
            evidence["required_handlers_missing"] = sorted(
                REQUIRED_HANDLERS - set(state.get("handlers") or [])
            )
            evidence["violations"] = state.get("violations")
            evidence["limits"] = state.get("limits")
            rpc = state.get("rpc") or []
            evidence["failed_rpc"] = [
                {
                    "seq": e.get("seq"),
                    "name": e.get("name"),
                    "errorCode": e.get("errorCode"),
                    "errorMessage": e.get("errorMessage"),
                    "input": e.get("inputSummary"),
                }
                for e in rpc
                if not e.get("ok")
            ][-10:]
            evidence["last_rpc"] = [
                {k: e.get(k) for k in ("seq", "name", "ok", "errorCode", "errorMessage")}
                for e in rpc[-12:]
            ]
            evidence["editor_opens"] = state.get("editorOpens")
            evidence["chunk_by_rev"] = {
                rev: {
                    "size": v.get("size"),
                    "offsets": v.get("offsets"),
                    "complete": v.get("complete"),
                    "error": v.get("error"),
                }
                for rev, v in ((state.get("chunks") or {}).get("byRev") or {}).items()
            }
            evidence["posts_tail"] = (state.get("posts") or [])[-5:]
        for label, page in self.pages_info:
            try:
                evidence["dom"][label] = page.evaluate(
                    """() => ({
                        title: document.title,
                        hasCm: !!document.querySelector('.cm-content'),
                        hasPdfPages: document.querySelectorAll('.pdf-page').length,
                        pdfPlaceholder: (document.querySelector('.pdf-placeholder') || {}).textContent || '',
                        buttons: [...document.querySelectorAll('button')].map((b) => ({
                            id: b.id || '',
                            text: (b.innerText || '').trim().slice(0, 60),
                            title: (b.title || '').slice(0, 100),
                            disabled: !!b.disabled,
                            visible: !!(b.offsetWidth || b.offsetHeight)
                        })),
                        bodyText: (document.body && document.body.innerText || '').slice(0, 1200)
                    })"""
                )
            except Exception as exc:
                evidence["dom"][label] = {"error": str(exc)}
        return evidence

    def check_clean_network_and_bridge(self):
        state = self.host.state()
        if state.get("violations"):
            raise AssertionError(
                "bridge limit/validation violations: "
                + json.dumps(state["violations"], ensure_ascii=False)
            )
        limits = state.get("limits") or {}
        if limits.get("maxPostBytes", 0) > MAX_POST_BYTES:
            raise AssertionError(
                f"worker post payload exceeds 256 KiB: {limits.get('maxPostBytes')}"
            )
        if limits.get("maxRequestBytes", 0) > MAX_REQUEST_INPUT_BYTES:
            raise AssertionError(
                f"frame->worker request input exceeds 64 KiB: {limits.get('maxRequestBytes')}"
            )
        if limits.get("maxResponseBytes", 0) > MAX_MESSAGE_BYTES:
            raise AssertionError(
                f"worker->frame response exceeds 1 MiB: {limits.get('maxResponseBytes')}"
            )
        failed_rpc = [e for e in state.get("rpc", []) if not e.get("ok")]
        if failed_rpc:
            raise AssertionError(
                "unexpected failed plugin requests: "
                + json.dumps(
                    [
                        {
                            "seq": e.get("seq"),
                            "name": e.get("name"),
                            "errorCode": e.get("errorCode"),
                            "errorMessage": e.get("errorMessage"),
                        }
                        for e in failed_rpc[:8]
                    ],
                    ensure_ascii=False,
                )
            )
        if self.unexpected_requests:
            raise AssertionError(
                "unexpected browser requests: " + json.dumps(self.unexpected_requests[:8])
            )
        if self.page_errors:
            raise AssertionError("page errors: " + json.dumps(self.page_errors[:8], ensure_ascii=False))
        if self.console_errors:
            raise AssertionError(
                "console errors: " + json.dumps(self.console_errors[:8], ensure_ascii=False)
            )
        if self.http_errors:
            raise AssertionError("HTTP errors: " + json.dumps(self.http_errors[:8]))
        if self.request_failures:
            raise AssertionError(
                "failed requests: " + json.dumps(self.request_failures[:8], ensure_ascii=False)
            )
        return {
            "maxPostBytes": limits.get("maxPostBytes"),
            "postLimitBytes": limits.get("postLimitBytes"),
            "maxRequestBytes": limits.get("maxRequestBytes"),
            "requestLimitBytes": limits.get("requestLimitBytes"),
            "maxResponseBytes": limits.get("maxResponseBytes"),
            "responseLimitBytes": limits.get("responseLimitBytes"),
        }


# --------------------------------------------------------------------------- main flow


def run_flow(project: Path, state_dir: Path, shots: Path, host: HostClient, meta: dict) -> dict:
    bridge_source = BRIDGE_HELPER.read_text(encoding="utf-8")
    flow = Flow(shots.parent, host, project, shots, bridge_source)

    # Project configuration is setup performed through the real worker protocol (the panel
    # normally calls the same handlers). Compilation itself is driven through the editor UI.
    initial_state = host.rpc("texpane.getState", {})
    configured = host.rpc(
        "texpane.updateConfig",
        {
            "trusted": True,
            "compileMode": "manual",
            "engine": "pdflatex",
            "main": "main.tex",
            "generation": initial_state["selection"]["generation"],
        },
    )
    if not configured.get("trusted") or configured.get("mainFile") != "main.tex":
        raise AssertionError(f"configuration setup failed: {configured.get('config')}")
    if configured.get("config", {}).get("compileMode") != "manual":
        raise AssertionError(f"compileMode setup failed: {configured.get('config')}")

    failure_evidence = None
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.getenv("TEXPANE_CHROMIUM"))
            context = browser.new_context(
                viewport={"width": 1440, "height": 900}, device_scale_factor=1
            )
            try:
                # A non-default host locale must reach both accessible labels and button text.
                localized, _ = flow.open_editor(context, "zh", "main.tex", locale="zh-CN")
                flow.wait_editor_loaded(localized, "MAINFORWARDMARKER")
                # Orca's automatic line height must leave both text and gutter rows readable.
                localized.wait_for_selector('#app[data-binding="unique"], #app[data-binding="error"]')
                layout = localized.evaluate("""() => {
                    const lines = document.querySelectorAll('.cm-line');
                    const numbers = document.querySelectorAll('.cm-lineNumbers .cm-gutterElement:not([style*="hidden"])');
                    const spacing = rows => rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top;
                    return {
                        binding: document.querySelector('#app').dataset.binding,
                        fallback: document.querySelector('#pdfFallback').textContent,
                        fontSize: parseFloat(getComputedStyle(lines[0]).fontSize),
                        text: spacing(lines),
                        gutter: spacing(numbers)
                    };
                }""")
                assert layout["binding"] == "unique", layout
                assert layout["fontSize"] == 14 and min(layout["text"], layout["gutter"]) >= 14, layout
                assert localized.locator("html").get_attribute("lang") == "zh-CN"
                assert localized.locator("#compileBtn").get_attribute("aria-label") == "编译"
                assert localized.locator("#compileBtn .build-label").inner_text() == "编译"
                assert localized.locator("#forwardSyncBtn").get_attribute("aria-label") == "定位 PDF"
                localized.locator(".cm-content").focus()
                localized.keyboard.press("ControlOrMeta+f")
                find = localized.get_by_role("textbox", name="查找")
                regex = localized.get_by_role("button", name="正则表达式")
                regex.click()
                find.fill("[")
                assert find.get_attribute("aria-invalid") == "true"
                regex.click()
                find.fill("MAINFORWARDMARKER")
                find.press("Enter")
                localized.wait_for_selector(".cm-searchMatch-selected")
                assert not localized.locator('input[name="replace"]').is_visible()
                localized.get_by_role("button", name="展开或收起替换").click()
                replacement = localized.get_by_role("textbox", name="替换为")
                replacement.fill("REPLACEDMARKER")
                replacement.press("Enter")
                assert "REPLACEDMARKER" in localized.locator(".cm-content").inner_text()
                replacement.press("Escape")
                localized.keyboard.press("ControlOrMeta+z")
                localized.wait_for_function("() => document.querySelector('.cm-content').innerText.includes('MAINFORWARDMARKER')")
                assert not find.is_visible()
                localized.close()
                flow.pages_info.pop()

                # ---- open main.tex custom editor frame ----
                state_before_open = host.state()
                rpc_before_open = len(state_before_open["rpc"])
                main_page, main_tab = flow.open_editor(context, "main", "main.tex")
                flow.wait_editor_loaded(main_page, "MAINFORWARDMARKER", timeout=25)
                flow.wait_editor_init(rpc_before_open, "main.tex", timeout=20)
                # The stex stream parser emits tagName for most LaTeX commands.
                main_page.wait_for_function(r"""() => {
                    const line = document.querySelector('.cm-line');
                    return line && [...line.querySelectorAll('span')].some(node =>
                        node.textContent.includes('\\documentclass') &&
                        getComputedStyle(node).color !== getComputedStyle(line).color);
                }""", timeout=6000)
                flow.shot(main_page, "00-editor-open.png")

                # Returning to a local Manual tab must re-read its generation even
                # when the periodic automatic-build lease is disabled.
                rpc_before_resume = len(host.state()["rpc"])
                main_page.evaluate("window.dispatchEvent(new Event('focus'))")
                flow.wait_new_rpc("texpane.getState", rpc_before_resume, timeout=8)

                # ---- first compile through the editor UI ----
                rpc_before_compile = len(host.state()["rpc"])
                main_page.locator("#compileBtn[aria-label=Compile]").click(timeout=20000)
                wait_for(
                    lambda: any(
                        e["name"] == "texpane.compile"
                        and e.get("ok")
                        for e in host.state()["rpc"][rpc_before_compile:]
                    ),
                    timeout=12,
                    label="compile request from editor UI",
                )
                state1 = flow.wait_compiled(previous_rev=None, timeout=90)
                rev1 = state1["pdf"]["rev"]

                # ---- preview renders using bounded pdfChunk requests ----
                chunks1 = flow.wait_chunks(rev1, timeout=35)
                flow.wait_preview_rendered(main_page, timeout=35)
                pdf1_path = shots.parent / f"assembled-{rev1}.pdf"
                pdf1_bytes = host.assembled_pdf(rev1)
                pdf1_path.write_bytes(pdf1_bytes)
                chunk_info1 = flow.validate_chunks(rev1, pdf1_path)
                info1 = pdf_info(pdf1_path)
                text1 = pdf_text(pdf1_path)
                for marker in ("MAINFORWARDMARKER", "REVERSETARGETMARKER", "SUBFILEFORWARDMARKER"):
                    if marker not in text1:
                        raise AssertionError(f"compiled PDF missing fixture marker {marker}")
                dom_pages = main_page.locator(".pdf-page").count()
                if dom_pages < 1:
                    raise AssertionError("no .pdf-page elements after preview render")
                flow.wait_page_canvas_rendered(main_page, 1, timeout=20)
                flow.shot(main_page, "01-preview.png")

                # Simulate a hidden document and advance only the idle page release timer.
                before_idle = len(host.state()["rpc"])
                main_page.evaluate("""() => {
                    const schedule = window.setTimeout;
                    let expire;
                    window.setTimeout = (fn, ms, ...args) => {
                        if (ms === 30000) expire = fn;
                        return schedule(fn, ms, ...args);
                    };
                    try {
                        Object.defineProperty(document, 'visibilityState', {configurable: true, value: 'hidden'});
                        document.dispatchEvent(new Event('visibilitychange'));
                        const canvas = document.querySelector('.pdf-page canvas');
                        if (!canvas.width || !expire) throw Error('Quick switch lost its raster or timer');
                        expire();
                        if (canvas.width || canvas.height) throw Error('Hidden preview retained its raster');
                    } finally {
                        window.setTimeout = schedule;
                        delete document.visibilityState;
                        document.dispatchEvent(new Event('visibilitychange'));
                    }
                }""")
                flow.wait_page_canvas_rendered(main_page, 1, timeout=20)
                assert not any(e["name"] == "texpane.pdfChunk" for e in host.state()["rpc"][before_idle:])
                log("PREVIEW_RESUME_OK restored pixels without another PDF transfer")
                log(
                    f"PREVIEW_OK rev={rev1} pdf_bytes={len(pdf1_bytes)} pages={info1['pages']} "
                    f"dom_pages={dom_pages} chunks={chunk_info1['chunks']}"
                )

                assert not main_page.locator(".pdf-page[title], #splitter[title], #pageIndicator[title]").count()
                assert main_page.locator("#compileBtn").get_attribute("title") == "Compile"
                flow.verify_editor_controls(main_page)
                flow.check_selection_count(main_page)

                # ---- forward sync: click source line marker, click forward sync control ----
                flow.click_editor_line(main_page, "MAINFORWARDMARKER")
                flow.wait_sidebar_location("main.tex", meta["main_marker_line"])
                rpc_before_forward = len(host.state()["rpc"])
                main_page.click("#forwardSyncBtn")
                forward_entry = flow.wait_new_rpc(
                    "texpane.forwardSync",
                    rpc_before_forward,
                    predicate=lambda e: e["name"] == "texpane.forwardSync" and e.get("ok"),
                    timeout=20,
                )
                forward_input = forward_entry.get("inputSummary") or {}
                if forward_input.get("file") != "main.tex":
                    raise AssertionError(f"forwardSync input file unexpected: {forward_input}")
                if forward_input.get("line") != meta["main_marker_line"]:
                    raise AssertionError(
                        f"forwardSync line {forward_input.get('line')} != "
                        f"{meta['main_marker_line']} (cursor line was wrong?)"
                    )
                forward_result = forward_entry.get("outputSummary")
                if not isinstance(forward_result, dict):
                    raise AssertionError(f"forwardSync returned no result: {forward_entry}")
                marker_boxes = pdf_word_boxes(pdf1_path, "MAINFORWARDMARKER")
                if len(marker_boxes) != 1:
                    raise AssertionError(f"expected one MAINFORWARDMARKER in PDF: {marker_boxes}")
                expected_forward_page = marker_boxes[0]["page"]
                if forward_result.get("page") != expected_forward_page:
                    raise AssertionError(
                        f"forwardSync page {forward_result.get('page')} != marker page "
                        f"{expected_forward_page} from PDF text"
                    )
                if not (forward_result.get("width", 0) > 0 and forward_result.get("height", 0) > 0):
                    raise AssertionError(f"forwardSync rectangle invalid: {forward_result}")

                main_page.wait_for_selector(".pdf-sync-target", timeout=6000)
                # Observe the app's own scroll, without scrolling the page from the test.
                main_page.wait_for_function("""() => {
                    const target = document.querySelector('.pdf-sync-target')?.getBoundingClientRect();
                    const pane = document.querySelector('#pdfContainer').getBoundingClientRect();
                    return target && target.top >= pane.top && target.bottom <= pane.bottom;
                }""", timeout=2500)
                marker_info = main_page.evaluate(
                    """() => {
                        const marker = document.querySelector('.pdf-sync-target');
                        if (!marker) return {present: false};
                        const wrap = marker.closest('.pdf-page');
                        const r = marker.getBoundingClientRect();
                        const pr = wrap ? wrap.getBoundingClientRect() : null;
                        return {
                            present: true,
                            page: wrap ? Number(wrap.dataset.page) : null,
                            rect: {x: r.x, y: r.y, width: r.width, height: r.height},
                            pageRect: pr ? {x: pr.x, y: pr.y, width: pr.width, height: pr.height} : null,
                            inView: r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth
                        };
                    }"""
                )
                if not marker_info.get("present"):
                    raise AssertionError("PDF highlight marker disappeared before inspection")
                if marker_info.get("page") != expected_forward_page:
                    raise AssertionError(
                        f"highlight marker on page {marker_info.get('page')} != "
                        f"expected {expected_forward_page}"
                    )
                if marker_info["rect"]["width"] <= 5 or marker_info["rect"]["height"] <= 3:
                    raise AssertionError(f"highlight marker too small: {marker_info['rect']}")
                if not marker_info.get("inView"):
                    raise AssertionError(f"highlight marker not visible in viewport: {marker_info}")
                flow.shot(main_page, "02-forward-sync.png")

                # Compare the actual rendered highlight rectangle with the rendered word's
                # PDF text box mapped through the page wrapper. A page-only match is not
                # enough: the highlight must visually cover the marker word in both axes.
                word_box = marker_boxes[0]
                page_rect = marker_info.get("pageRect")
                if (
                    not page_rect
                    or page_rect["width"] <= 0
                    or page_rect["height"] <= 0
                    or word_box["width"] <= 0
                    or word_box["height"] <= 0
                ):
                    raise AssertionError(
                        "cannot map marker word to rendered page: "
                        + json.dumps({"wordBox": word_box, "markerInfo": marker_info})
                    )
                word_left = page_rect["x"] + (word_box["xMin"] / word_box["width"]) * page_rect["width"]
                word_right = page_rect["x"] + (word_box["xMax"] / word_box["width"]) * page_rect["width"]
                word_top = page_rect["y"] + (word_box["yMin"] / word_box["height"]) * page_rect["height"]
                word_bottom = page_rect["y"] + (word_box["yMax"] / word_box["height"]) * page_rect["height"]
                word_rect = {
                    "x": word_left,
                    "y": word_top,
                    "width": word_right - word_left,
                    "height": word_bottom - word_top,
                }
                word_center_x = (word_left + word_right) / 2.0
                word_center_y = (word_top + word_bottom) / 2.0
                highlight_rect = marker_info["rect"]
                highlight_right = highlight_rect["x"] + highlight_rect["width"]
                highlight_bottom = highlight_rect["y"] + highlight_rect["height"]
                tolerance = 2.0
                center_inside = (
                    highlight_rect["x"] - tolerance <= word_center_x <= highlight_right + tolerance
                    and highlight_rect["y"] - tolerance <= word_center_y <= highlight_bottom + tolerance
                )
                overlap_width = min(highlight_right, word_right) - max(highlight_rect["x"], word_left)
                overlap_height = min(highlight_bottom, word_bottom) - max(highlight_rect["y"], word_top)
                if not center_inside or overlap_width <= 0 or overlap_height <= 0:
                    raise AssertionError(
                        "forwardSync highlight does not visually overlap rendered "
                        "MAINFORWARDMARKER word: "
                        + json.dumps(
                            {
                                "wordCenter": [word_center_x, word_center_y],
                                "wordRect": word_rect,
                                "highlightRect": highlight_rect,
                                "pageRect": page_rect,
                                "overlapWidth": overlap_width,
                                "overlapHeight": overlap_height,
                                "wordBox": word_box,
                                "forwardResult": forward_result,
                            },
                            ensure_ascii=False,
                        )
                    )
                log(
                    f"FORWARD_SYNC_OK page={expected_forward_page} "
                    f"line={meta['main_marker_line']} markerPage={marker_info.get('page')} "
                    f"overlap=({overlap_width:.1f}x{overlap_height:.1f})"
                )

                # A marker already on the page must scale with its text, too.
                for zoom_control in ("#zoomInBtn", "#zoomOutBtn", "#zoomFitBtn"):
                    main_page.click(zoom_control)
                    matches = main_page.evaluate("""word => {
                        const marker = document.querySelector('.pdf-sync-target');
                        if (!marker) return false;
                        const r = marker.getBoundingClientRect();
                        const p = marker.closest('.pdf-page').getBoundingClientRect();
                        const x = p.left + p.width * (word.xMin + word.xMax) / (2 * word.width);
                        const y = p.top + p.height * (word.yMin + word.yMax) / (2 * word.height);
                        return r.left - 2 <= x && x <= r.right + 2 && r.top - 2 <= y && y <= r.bottom + 2;
                    }""", word_box)
                    assert matches, f"highlight lost word at {zoom_control}"

                main_page.wait_for_selector(".pdf-sync-target", state="detached", timeout=2200)

                # ---- reverse sync: double-click rendered marker text in PDF ----
                # Use a non-default split and custom zoom to detect a reset on tab change.
                main_page.evaluate("document.querySelector('#app').style.setProperty('--split', '54%')")
                main_page.click("#zoomInBtn")
                target_boxes = pdf_word_boxes(pdf1_path, "REVERSETARGETMARKER")
                if len(target_boxes) != 1:
                    raise AssertionError(
                        f"expected one REVERSETARGETMARKER in PDF, got {target_boxes}"
                    )
                target_box = target_boxes[0]
                flow.wait_page_canvas_rendered(main_page, target_box["page"], timeout=20)
                fx = ((target_box["xMin"] + target_box["xMax"]) / 2.0) / target_box["width"]
                fy = ((target_box["yMin"] + target_box["yMax"]) / 2.0) / target_box["height"]
                click_x, click_y = flow.ensure_pdf_point_visible(
                    main_page, target_box["page"], fx, fy
                )
                viewport = """() => {
                    const pdf = document.querySelector('.pdf-container');
                    return {top: pdf.scrollTop, left: pdf.scrollLeft,
                            zoom: document.querySelector('#zoomLabel').textContent,
                            width: document.querySelector('#editorHost').clientWidth};
                }"""
                before_jump = main_page.evaluate(viewport)
                rpc_before_reverse = len(host.state()["rpc"])
                main_page.mouse.dblclick(click_x, click_y)
                reverse_entry = flow.wait_new_rpc(
                    "texpane.reverseSync",
                    rpc_before_reverse,
                    predicate=lambda e: e["name"] == "texpane.reverseSync",
                    timeout=20,
                )
                reverse_input = reverse_entry.get("inputSummary") or {}
                if reverse_input.get("page") != target_box["page"]:
                    raise AssertionError(
                        f"reverseSync page {reverse_input.get('page')} != click page "
                        f"{target_box['page']}"
                    )
                reverse_result = reverse_entry.get("outputSummary")
                if not isinstance(reverse_result, dict) or not isinstance(
                    reverse_result.get("target"), dict
                ):
                    raise AssertionError(f"reverseSync returned no target: {reverse_entry}")
                target = reverse_result["target"]
                if target.get("file") != "sections/target.tex":
                    raise AssertionError(f"reverseSync opened wrong file: {target}")
                if target.get("line") != meta["target_reverse_line"]:
                    raise AssertionError(
                        f"reverseSync line {target.get('line')} != "
                        f"{meta['target_reverse_line']} (expected marker line)"
                    )
                if not reverse_result.get("opened"):
                    raise AssertionError(
                        f"reverseSync should open the other subfile via host editor.open: {reverse_result}"
                    )
                host_state = host.state()
                if not any(
                    entry.get("path") == "sections/target.tex"
                    and entry.get("workspaceId") == host_state.get("workspaceId")
                    for entry in host_state.get("editorOpens", [])
                ):
                    raise AssertionError(
                        f"host editor.open not called for sections/target.tex: {host_state.get('editorOpens')}"
                    )

                # Simulate Orca opening the custom editor tab requested by host editor.open.
                rpc_before_target_open = len(host.state()["rpc"])
                target_page, target_tab = flow.open_editor(
                    context, "target", "sections/target.tex"
                )
                flow.wait_editor_loaded(target_page, "REVERSETARGETMARKER", timeout=25)
                flow.wait_editor_init(rpc_before_target_open, "sections/target.tex", timeout=20)
                active = flow.wait_active_marker(target_page, "REVERSETARGETMARKER", timeout=10)
                flow.wait_sidebar_location("sections/target.tex", meta["target_reverse_line"])
                # Verify the first rendered viewport before any manual scrolling.
                flow.wait_preview_rendered(target_page, timeout=35)
                flow.wait_page_canvas_rendered(target_page, target_box["page"], timeout=20)
                after_jump = target_page.evaluate(viewport)
                assert before_jump["zoom"] == after_jump["zoom"], (before_jump, after_jump)
                for axis in ("top", "left", "width"):
                    assert abs(before_jump[axis] - after_jump[axis]) <= 2, (before_jump, after_jump)
                flow.shot(target_page, "03-reverse-sync-target.png")
                log(
                    f"REVERSE_SYNC_OK file={target.get('file')} line={target.get('line')} "
                    f"opened={reverse_result.get('opened')} active={active}"
                )

                # Repeat into an already-open tab. Rapid duplicate events must issue
                # one jump, restore its viewport and reuse the existing PDF document.
                target_page.evaluate("""() => {
                    window.originalPage = document.querySelector('.pdf-page');
                    document.querySelector('#pdfContainer').scrollTop = 0;
                }""")
                before_live = len(host.state()["rpc"])
                main_page.evaluate("""([x,y]) => {
                    const el = document.elementFromPoint(x,y);
                    for (let i = 0; i < 2; i++)
                        el.dispatchEvent(new MouseEvent('dblclick', {bubbles:true, clientX:x, clientY:y}));
                }""", [click_x, click_y])
                flow.wait_new_rpc("texpane.reverseSync", before_live, timeout=8)
                target_page.wait_for_function(
                    "y => Math.abs(document.querySelector('#pdfContainer').scrollTop - y) <= 2",
                    arg=before_jump["top"], timeout=5000)
                assert target_page.evaluate("window.originalPage === document.querySelector('.pdf-page')")
                live_requests = [e["name"] for e in host.state()["rpc"][before_live:]]
                assert live_requests.count("texpane.reverseSync") == 1, live_requests
                assert "texpane.pdfChunk" not in live_requests, live_requests

                # ---- edit in target tab, save via simulated Orca Ctrl/Cmd+S, compile UI ----
                flow.click_editor_line(target_page, "REVERSETARGETMARKER")
                target_page.keyboard.press("End")
                inserted = " EDITMARKER9"
                target_page.keyboard.type(inserted)
                target_page.wait_for_function(
                    """(token) => {
                        const el = document.querySelector('.cm-content');
                        return !!el && el.innerText.includes(token);
                    }""",
                    arg="EDITMARKER9",
                    timeout=6000,
                )
                disk_before_save = meta["target_path"].read_text(encoding="utf-8")
                if "EDITMARKER9" in disk_before_save:
                    raise AssertionError("edited token reached disk before save interaction")
                flow.wait_newer_tab_text(target_tab, "EDITMARKER9", timeout=12)

                saves_before = len(host.state()["documents"]["saves"])
                target_page.keyboard.press("ControlOrMeta+s")
                wait_for(
                    lambda: "EDITMARKER9" in meta["target_path"].read_text(encoding="utf-8"),
                    timeout=12,
                    label="Ctrl+S writing edited target.tex to disk",
                )
                saved_text = meta["target_path"].read_text(encoding="utf-8")
                if "REVERSETARGETMARKER" not in saved_text:
                    raise AssertionError("saved target.tex lost its original content")
                wait_for(
                    lambda: len(host.state()["documents"]["saves"]) > saves_before,
                    timeout=10,
                    label="host document save record",
                )
                save_record = host.state()["documents"]["saves"][-1]
                expected_sha = hashlib.sha256(saved_text.encode("utf-8")).hexdigest()
                if save_record.get("sha256") != expected_sha or save_record.get("path") != "sections/target.tex":
                    raise AssertionError(
                        f"host save record mismatch: {save_record} expected sha {expected_sha}"
                    )

                rpc_before_compile2 = len(host.state()["rpc"])
                target_page.locator("#compileBtn[aria-label=Compile]").click(timeout=20000)
                wait_for(
                    lambda: any(
                        e["name"] == "texpane.compile"
                        and e.get("ok")
                        for e in host.state()["rpc"][rpc_before_compile2:]
                    ),
                    timeout=12,
                    label="compile request after edit",
                )
                state2 = flow.wait_compiled(previous_rev=rev1, timeout=90)
                rev2 = state2["pdf"]["rev"]
                flow.wait_chunks(rev2, timeout=35)
                pdf2_path = shots.parent / f"assembled-{rev2}.pdf"
                pdf2_bytes = host.assembled_pdf(rev2)
                pdf2_path.write_bytes(pdf2_bytes)
                chunk_info2 = flow.validate_chunks(rev2, pdf2_path)
                info2 = pdf_info(pdf2_path)
                text2 = pdf_text(pdf2_path)
                if "EDITMARKER9" not in text2:
                    raise AssertionError(
                        "compiled PDF revision 2 does not contain the edited token EDITMARKER9"
                    )
                flow.wait_preview_rendered(target_page, timeout=35)
                flow.shot(target_page, "04-edited-saved-compiled.png")
                log(
                    f"EDIT_SAVE_COMPILE_OK rev2={rev2} pdf_bytes={len(pdf2_bytes)} "
                    f"pages={info2['pages']} chunks={chunk_info2['chunks']} "
                    f"saved_sha={expected_sha[:12]}"
                )

                if (project / "glyphs.tex").is_file():
                    glyph_before = host.rpc("texpane.getState", {})
                    glyph_generation = glyph_before["selection"]["generation"]
                    host.rpc(
                        "texpane.updateConfig",
                        {"main": "glyphs.tex", "engine": "xelatex", "generation": glyph_generation},
                    )
                    host.rpc("texpane.compile", {"generation": glyph_generation})
                    glyph_state = flow.wait_compiled(previous_rev=rev2, timeout=90)
                    flow.wait_chunks(glyph_state["pdf"]["rev"])
                    target_page.wait_for_function("""() => {
                        const pages = document.querySelectorAll('.pdf-page canvas');
                        if (pages.length !== 1 || pages[0].width < 100) return false;
                        const c = pages[0], ctx = c.getContext('2d');
                        const pixels = ctx.getImageData(0, 0, c.width, c.height).data;
                        let ink = 0;
                        for (let i = 0; i < pixels.length; i += 4)
                            if (pixels[i+3] && pixels[i] < 160) ink++;
                        return ink > 300 && ink < c.width * c.height / 10;
                    }""", timeout=15000)
                    flow.shot(target_page, "05-cjk.png")
                    log("CJK_OK XeLaTeX Chinese-only canvas has rendered ink")
                else:
                    log("CJK_SKIPPED requires XeLaTeX, kpsewhich, ctex and Fandol")

                # The same frame must never migrate to a duplicate main in a sibling project.
                duplicate = project / "other"
                duplicate.mkdir()
                shutil.copyfile(project / "main.tex", duplicate / "main.tex")
                refreshed = host.rpc("texpane.refresh", {})
                assert "other" in refreshed["selection"]["projects"]
                panel = {"id": "texpane-panel-test", "surface": "panel", "contributionId": "texpane-panel"}
                workspace_id = host.state()["workspaceId"]
                selected = host.rpc("texpane.selectProject", {
                    "workspaceId": workspace_id, "directory": "other", "generation": refreshed["selection"]["generation"],
                }, panel=panel)
                main_page.wait_for_selector('#app[data-binding="none"]', timeout=15000)
                assert main_page.locator("#compileBtn").is_disabled()
                assert not main_page.locator(".pdf-page canvas").count()
                host.rpc("texpane.selectProject", {
                    "workspaceId": workspace_id, "directory": ".", "generation": selected["selection"]["generation"],
                }, panel=panel)
                main_page.wait_for_selector('#app[data-binding="unique"]', timeout=15000)
                main_page.wait_for_function("() => !document.querySelector('#compileBtn').disabled")
                assert (project / "main.tex").read_bytes() == (duplicate / "main.tex").read_bytes()
                log("BINDING_OK duplicate main stayed unbound until the original project returned")

                # ---- bridge limits and browser cleanliness ----
                limits = flow.check_clean_network_and_bridge()
                state_final = host.state()
                result = {
                    "simulated_host": True,
                    "note": "simulated Orca frame host; not a true Orca desktop test",
                    "screenshots": flow.screenshots,
                    "work_dir": str(flow.work),
                    "rev1": rev1,
                    "rev2": rev2,
                    "pdf_pages": info2["pages"],
                    "chunks_rev1": chunk_info1,
                    "chunks_rev2": chunk_info2,
                    "forward_sync": {
                        "page": forward_result.get("page"),
                        "line": forward_result.get("line"),
                        "marker_page": marker_info.get("page"),
                        "word_rect": {
                            "x": round(word_rect["x"], 2),
                            "y": round(word_rect["y"], 2),
                            "width": round(word_rect["width"], 2),
                            "height": round(word_rect["height"], 2),
                        },
                        "highlight_rect": {
                            "x": round(highlight_rect["x"], 2),
                            "y": round(highlight_rect["y"], 2),
                            "width": round(highlight_rect["width"], 2),
                            "height": round(highlight_rect["height"], 2),
                        },
                        "overlap_width": round(overlap_width, 2),
                        "overlap_height": round(overlap_height, 2),
                    },
                    "reverse_sync": {
                        "file": target.get("file"),
                        "line": target.get("line"),
                        "column": target.get("column"),
                        "opened": reverse_result.get("opened"),
                        "active": active,
                    },
                    "editor_opens": state_final.get("editorOpens"),
                    "bridge_limits": limits,
                    "rpc_count": len(state_final.get("rpc", [])),
                    "post_count": len(state_final.get("posts", [])),
                }
                return result
            except Exception as exc:
                try:
                    active_pages = [p for _, p in flow.pages_info]
                    if active_pages:
                        flow.shot(active_pages[-1], "failure.png")
                except Exception:
                    pass
                try:
                    failure_evidence = flow.collect_evidence(f"{type(exc).__name__}: {exc}")
                except Exception as evidence_exc:
                    failure_evidence = {"error": f"{type(exc).__name__}: {exc}", "evidence_error": str(evidence_exc)}
                raise
            finally:
                try:
                    context.close()
                except Exception:
                    pass
                try:
                    browser.close()
                except Exception:
                    pass
    except Exception as exc:
        evidence = failure_evidence or flow.collect_evidence(f"{type(exc).__name__}: {exc}")
        evidence_path = shots / "failure-evidence.json"
        try:
            evidence_path.write_text(
                json.dumps(evidence, ensure_ascii=False, indent=2), encoding="utf-8"
            )
            flow.screenshots.append(str(evidence_path))
        except Exception:
            pass
        raise AssertionError(
            f"{type(exc).__name__}: {exc}\nFAILURE_EVIDENCE "
            + json.dumps(evidence, ensure_ascii=False, indent=2)
        ) from exc


def main(make_fixture=build_fixture, exercise=run_flow) -> int:
    work = Path(tempfile.mkdtemp(prefix="texpane-orca-flow-"))
    shots = work / "shots"
    shots.mkdir(parents=True, exist_ok=True)
    project = work / "project"
    state_dir = work / "state"
    log_path = work / "host.log"
    log(f"WORK_DIR {work}")

    # Fail with concrete prerequisite evidence before spawning infrastructure if the shipped
    # distributable does not contain the adapter artifacts this test is for.
    missing_files = [
        str(p)
        for p in (WORKER, EDITOR_DIR / "index.html", EDITOR_DIR, HOST_HELPER, BRIDGE_HELPER)
        if not p.exists()
    ]
    if missing_files:
        print(
            "FAILURE_EVIDENCE "
            + json.dumps({"missing_shipped_files": missing_files, "work_dir": str(work)}, indent=2)
        )
        return 1

    meta = make_fixture(project)
    node = find_node()
    env = os.environ.copy()
    env["PATH"] = str(Path(node).parent) + os.pathsep + env.get("PATH", "")
    host_script = str(HOST_HELPER)
    log_file = open(log_path, "w", encoding="utf-8")
    proc = subprocess.Popen(
        [
            node,
            host_script,
            "--worker",
            str(WORKER),
            "--editor-dir",
            str(EDITOR_DIR),
            "--project-root",
            str(project),
            "--state-dir",
            str(state_dir),
            "--workspace-id",
            "ws-texpane-test",
        ],
        stdout=subprocess.PIPE,
        stderr=log_file,
        text=True,
        env=env,
    )
    host: HostClient | None = None
    try:
        ready, _, _ = select.select([proc.stdout], [], [], 25)
        line = proc.stdout.readline().strip() if ready else ""
        if not line:
            tail = ""
            try:
                log_file.flush()
                tail = log_path.read_text(encoding="utf-8", errors="ignore")[-2000:]
            except Exception:
                pass
            raise AssertionError(f"simulated Orca host failed to start; log tail:\n{tail}")
        info = json.loads(line)
        if not info.get("ready"):
            raise AssertionError(f"host did not report ready: {info}")
        host = HostClient(info["url"])
        log(f"HOST_READY handlers={len(info.get('handlers', []))}")

        result = exercise(project, state_dir, shots, host, meta)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except Exception as exc:
        print(f"FAIL {type(exc).__name__}: {exc}")
        try:
            if host is not None:
                st = host.state()
                summary = {
                    "handlers": st.get("handlers"),
                    "required_handlers_missing": sorted(
                        REQUIRED_HANDLERS - set(st.get("handlers") or [])
                    ),
                    "violations": st.get("violations"),
                    "work_dir": str(work),
                    "host_log_tail": log_path.read_text(encoding="utf-8", errors="ignore")[-1200:],
                }
                print("FAILURE_SUMMARY " + json.dumps(summary, ensure_ascii=False, indent=2))
        except Exception:
            pass
        return 1
    finally:
        try:
            proc.send_signal(signal.SIGTERM)
            proc.wait(timeout=10)
        except Exception:
            try:
                proc.kill()
                proc.wait(timeout=5)
            except Exception:
                pass
        try:
            log_file.close()
        except Exception:
            pass


if __name__ == "__main__":
    sys.exit(main())
