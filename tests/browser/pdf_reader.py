#!/usr/bin/env python3
"""Exercise visible PDF layers, navigation and incremental search in the packaged editor."""
import os
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

from orca_flow import BRIDGE_HELPER, Flow, HostClient, main


def article(project: Path):
    project.mkdir()
    source = [r"""\documentclass{article}
\usepackage[margin=18mm]{geometry}
\usepackage[colorlinks]{hyperref}
\begin{document}
\section{Introduction}
\noindent Selectable text in this document.\par
See the paper \cite{test}, equation (\ref{eq:sum}), figure \ref{fig:demo} and section \ref{sec:last}.\par
\href{https://example.org}{External link}\par
\noindent Two-column reference \hyperlink{cite.other}{[7]}.
"""]
    for n in range(2, 21):
        source.append(r"\newpage")
        if n == 6:
            source.append(r"\subsection{Calculation}\begin{equation}\label{eq:sum}x^2+y^2=z^2\end{equation}")
        elif n == 10:
            source.append(r"\begin{figure}[h]\centering\rule{60pt}{20pt}\caption{Plot}\label{fig:demo}\end{figure}")
        elif n == 16:
            source.append(r"\section{Conclusion}\label{sec:last}")
        elif n == 18:
            source.append(r"""
\noindent\begin{minipage}[t]{.47\linewidth}
This paragraph in the left column should stay outside the crop.
It has several lines of text adjacent to the references in the right column.
The hover should use the target coordinates and the column gap.
\end{minipage}\hfill
\begin{minipage}[t]{.47\linewidth}
[6] An earlier paper, with a long title that spans more than one line.\par
\hangindent=16pt\noindent\hypertarget{cite.other}{}[7] Author and Researcher.
The reference that should appear at a readable size in the tooltip.\par
\noindent[8] A following item with several more words in its title.\par
\end{minipage}\par
""")
        elif n == 20:
            source.append(r"\begin{thebibliography}{9}\bibitem{test} Example reference.\end{thebibliography}")
        source.append(r"\noindent Searchable phrase on page " + str(n) + ".")
    source.append(r"\end{document}")
    (project / "main.tex").write_text("\n".join(source), encoding="utf-8")


def check_reader(page, shot):
    links = page.locator('.pdf-page[data-page="1"] .pdf-link')
    links.first.wait_for()
    assert links.count() == 5
    container = page.locator('#pdfContainer')
    text = page.locator('.pdf-text span').filter(has_text="Selectable text").first
    text.wait_for()
    page.locator('#zoomInBtn').click()
    bounds = text.bounding_box()
    x, y = bounds["x"], bounds["y"] + bounds["height"] / 2
    page.mouse.move(x + 1, y)
    page.mouse.down()
    page.mouse.move(x + bounds["width"] - 1, y, steps=14)
    page.mouse.up()
    selection = page.evaluate("window.getSelection().toString()")
    assert 'Selectable text' in selection, selection
    page.keyboard.press("ControlOrMeta+c")
    page.keyboard.press("ControlOrMeta+f")
    query = page.locator('.pdf-find input')
    query.wait_for()
    page.keyboard.press("ControlOrMeta+v")
    assert query.input_value() == selection
    page.keyboard.press("Escape")
    origin = container.evaluate("el=>el.scrollTop")

    def on_page(n):
        page.wait_for_function("""n => document.querySelector('#pageIndicator').textContent === n + ' / 20'""", arg=n)
        page.locator(f'.pdf-page[data-page="{n}"] .pdf-text span').first.wait_for()
        assert page.locator('.pdf-layers').count() < 6

    for index, target in enumerate([20, 6, 10, 16, 18]):
        link = links.nth(index)
        if index in (0, 1, 4):
            link.hover()
            crop = page.locator('.pdf-hover canvas')
            crop.wait_for()
            bitmap = crop.element_handle()
            assert str(target) in page.locator('.pdf-hover').text_content()
            assert page.locator('.pdf-hover-focus').count() == 1
            assert crop.evaluate("""c=> c.width*c.height*4 <= 3*1024*1024 &&
                c.getContext('2d').getImageData(0,0,c.width,c.height).data.some(v=>v<150)""")
            if index == 4:
                assert page.locator('.pdf-hover-reference').count() == 1
                assert crop.evaluate("""c=> c.width >= (c.clientWidth - 1)*devicePixelRatio &&
                    c.clientHeight > 40 && c.clientHeight < 140""")
            shot("hover-" + str(index))
            assert container.evaluate("el=>el.scrollTop") == origin
        link.click()
        on_page(target)
        if index in (0, 1, 4):
            assert bitmap.evaluate("c => !c.isConnected && !c.width && !c.height")
            bitmap.dispose()
        assert not page.locator('.pdf-hover').count()
        assert not page.locator('.pdf-page[data-page="1"] .pdf-layers').count()
        if index == 0:
            page.get_by_role("button", name="Back to previous view").click()
        else:
            page.keyboard.press("Alt+ArrowLeft")
        on_page(1)
        assert abs(container.evaluate("el=>el.scrollTop") - origin) <= 1

    page.get_by_role("button", name="Find in PDF").click()
    query.fill("SEARCHABLE phrase")
    page.wait_for_function("()=>document.querySelector('.pdf-find-status').textContent==='1 / 19'")
    on_page(2)
    query.press('Shift+Enter')
    on_page(20)
    active = page.locator('.pdf-text mark.current').first
    assert active.is_visible()
    assert active.text_content().startswith("Searchable")
    shot('find')
    query.press('Enter')
    on_page(2)
    query.fill("absent string")
    page.wait_for_function("()=>document.querySelector('.pdf-find-status').textContent==='No matches'")
    assert not page.locator('.pdf-text mark').count()
    query.press("Escape")
    page.keyboard.press("Alt+ArrowLeft")
    on_page(1)
    outline = page.get_by_role("button", name="Bookmarks and outline")
    outline.click()
    page.get_by_role("button", name="Bookmark this page").click()
    page.get_by_role("button", name="Toggle section").click()
    page.locator(".pdf-tree button").filter(has_text="Calculation").wait_for()
    shot('bookmarks')
    page.locator(".pdf-tree button").filter(has_text="Calculation").click()
    on_page(6)
    outline.click()
    page.locator('.pdf-saved button').click()
    on_page(1)
    outline.click()
    page.get_by_role("button", name="Remove bookmark").click()
    assert not page.locator('.pdf-saved button').count()
    page.keyboard.press('Escape')
    page.set_viewport_size({"width": 340, "height": 820})
    page.get_by_role("button", name="PDF tools").click()
    page.get_by_role("button", name="Find in PDF").click()
    query.fill('example reference')
    on_page(20)
    query.press('Escape')
    page.set_viewport_size({"width": 1440, "height": 880})


def exercise(project: Path, _state: Path, shots: Path, host: HostClient, _meta):
    flow = Flow(shots.parent, host, project, shots, BRIDGE_HELPER.read_text(encoding="utf-8"))
    initial = host.rpc("texpane.getState", {})
    host.rpc("texpane.updateConfig", {
        "trusted": True, "compileMode": "manual", "engine": "pdflatex", "main": "main.tex",
        "generation": initial["selection"]["generation"]
    })
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, executable_path=os.getenv("TEXPANE_CHROMIUM"))
        try:
            context = browser.new_context(viewport={"width": 1440, "height": 880}, device_scale_factor=2.2)
            page, _ = flow.open_editor(context, "reader", "main.tex")
            flow.wait_editor_loaded(page, "Introduction")
            page.click("#compileBtn")
            rev = flow.wait_compiled()["pdf"]["rev"]
            flow.wait_chunks(rev)
            flow.wait_preview_rendered(page)
            before = len(host.state()["rpc"])
            try:
                check_reader(page, lambda name: flow.shot(page, name + ".png"))
            except Exception:
                flow.shot(page, "failure.png")
                raise
            assert not any(e["name"] == "texpane.reverseSync" for e in host.state()["rpc"][before:])
            # Refresh must retain the page anchor, horizontal offset and zoom while
            # discarding the old document's controls and navigation history.
            container = page.locator('#pdfContainer')
            page.locator('#zoomInBtn').click()
            page.locator('#zoomInBtn').click()
            container.evaluate("el => { el.scrollLeft = 52; el.scrollTop -= 45; }")
            position = "el => [el.scrollTop, el.scrollLeft, document.querySelector('#zoomLabel').textContent]"
            top, left, zoom = container.evaluate(position)
            assert top > 0 and left > 0
            old_tools = page.locator('.pdf-tools').element_handle()
            page.locator('#refreshPdfBtn').click()
            old_tools.wait_for_element_state("hidden")
            old_tools.dispose()
            page.wait_for_function("()=>document.querySelector('.pdf-actions button')?.disabled")
            page.locator('.pdf-page[data-page="20"] .pdf-text span').first.wait_for()
            after_top, after_left, after_zoom = container.evaluate(position)
            assert abs(top - after_top) <= 1 and abs(left - after_left) <= 1 and zoom == after_zoom
            assert page.locator('.pdf-tools').count() == 1
            flow.check_clean_network_and_bridge()
            return {"pdf_reader": "passed", "simulated_host": True}
        finally:
            browser.close()


if __name__ == "__main__":
    sys.exit(main(article, exercise))
