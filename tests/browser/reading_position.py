#!/usr/bin/env python3
"""Two-column reading positions in the built editor with real pdfLaTeX and a simulated Orca host."""

import os
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

from orca_flow import BRIDGE_HELPER, Flow, HostClient, main, pdf_word_boxes


def columns(project: Path) -> list[str]:
    project.mkdir()
    lines = [
        r"\documentclass[twocolumn,10pt]{article}",
        r"\usepackage[margin=18mm]{geometry}",
        r"\pagestyle{empty}",
        r"\setlength{\parindent}{0pt}",
        r"\begin{document}",
    ]
    for index, prefix in enumerate(("FirstLeft", "FirstRight", "NextLeft", "NextRight")):
        if index:
            lines.append(r"\newpage")  # advance one column
        for number in range(1, 31):
            lines.append(f"{prefix}{number} A short line of visible text." + r"\par")
    lines.append(r"\end{document}")
    (project / "main.tex").write_text("\n".join(lines), encoding="utf-8")
    return lines


def exercise(project: Path, _state: Path, shots: Path, host: HostClient, lines: list[str]) -> dict:
    flow = Flow(shots.parent, host, project, shots, BRIDGE_HELPER.read_text(encoding="utf-8"))
    initial_state = host.rpc("texpane.getState", {})
    host.rpc("texpane.updateConfig", {
        "trusted": True, "compileMode": "manual", "engine": "pdflatex", "main": "main.tex",
        "generation": initial_state["selection"]["generation"]
    })
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, executable_path=os.getenv("TEXPANE_CHROMIUM"))
        try:
            context = browser.new_context(viewport={"width": 1320, "height": 810})
            page, _ = flow.open_editor(context, "columns", "main.tex")
            flow.wait_editor_loaded(page, "FirstLeft")
            page.click("#compileBtn")
            rev = flow.wait_compiled()["pdf"]["rev"]
            flow.wait_chunks(rev)
            flow.wait_preview_rendered(page)
            pdf = shots.parent / "columns.pdf"
            pdf.write_bytes(host.assembled_pdf(rev))

            def jump(expected_page: int, prefix: str):
                before = len(host.state()["rpc"])
                page.click("#reverseSyncBtn")
                entry = flow.wait_new_rpc("texpane.reverseSync", before, timeout=8)
                assert entry["inputSummary"]["page"] == expected_page, entry
                target = entry["outputSummary"]["target"]
                line = lines[target["line"] - 1]
                assert target["file"] == "main.tex" and line.startswith(prefix), (line, entry)
                flow.wait_active_marker(page, line.split()[0])
                print("Jumped to", line.split()[0])

            # An ordinary source click must leave even a different PDF page undisturbed.
            page.locator('.pdf-page[data-page="2"]').evaluate("el => el.scrollIntoView({block:'start'})")
            container = page.locator("#pdfContainer")
            scroll = container.evaluate("el => el.scrollTop")
            assert scroll > 0
            before = len(host.state()["rpc"])
            flow.click_editor_line(page, "FirstLeft12")
            page.wait_for_timeout(500)
            assert abs(scroll - container.evaluate("el => el.scrollTop")) < 1
            assert page.locator(".pdf-sync-target").count() == 0
            assert not any(e["name"] == "texpane.forwardSync" for e in host.state()["rpc"][before:])
            page.locator('.pdf-page[data-page="1"]').evaluate("el => el.scrollIntoView({block:'start'})")

            # Two same-height columns. The default location should be text in the left one.
            jump(1, "FirstLeft")
            (word,) = pdf_word_boxes(pdf, "FirstRight16")
            x, y = flow.ensure_pdf_point_visible(
                page, 1, (word["xMin"] + word["xMax"]) / (2 * word["width"]),
                (word["yMin"] + word["yMax"]) / (2 * word["height"])
            )
            before = len(host.state()["rpc"])
            # Two independent click events must not synthesize a SyncTeX double-click.
            page.mouse.click(x, y)
            page.mouse.click(x, y)
            page.click("#zoomInBtn")
            page.wait_for_timeout(300)
            assert not any(e["name"] == "texpane.reverseSync" for e in host.state()["rpc"][before:])
            jump(1, "FirstRight16 ")

            # The old point must stop winning once its page leaves the viewport.
            page.locator('.pdf-page[data-page="2"]').evaluate("el => el.scrollIntoView({block:'start'})")
            flow.wait_preview_rendered(page)
            jump(2, "NextLeft")
            flow.shot(page, "reading-position.png")
            flow.check_clean_network_and_bridge()
            return {"reading_positions": "passed", "simulated_host": True}
        finally:
            browser.close()


if __name__ == "__main__":
    sys.exit(main(columns, exercise))
