#!/usr/bin/env python3
"""Exercise PDF selection, navigation and incremental search in the packaged editor."""
import os
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

from orca_flow import BRIDGE_HELPER, Flow, HostClient, main, pdf_word_boxes


def article(project: Path):
    project.mkdir()
    source = [r"""\documentclass{article}
\usepackage[margin=18mm]{geometry}
\usepackage{graphicx}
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
        if n == 3:
            # Unique words locate each drag. Justification stretches the narrow lines.
            source.append(r'''
\noindent Wideword starts a line that spans both of the narrow columns directly below it on this page.\\
\begin{minipage}[t]{.47\linewidth}
Selecting starts at alphaword and keeps different office fillings aligned while
\emph{slantedword leans}, \textbf{boldword is wide} and \texttt{monoword is fixed}
until the paragraph reaches omegaword.\par
\[ x_i^2 + y^2 = z^2 \]
Belowword must stay outside.
\end{minipage}\hfill
\begin{minipage}[t]{.47\linewidth}
Rightword begins the other column, which a drag on the left never reaches. Its own lines
continue beside the first column, so that a drag crosses several gaps before lastword.
\end{minipage}\par\vspace{1cm}
\noindent\rotatebox{90}{Turnedword reads upwards}\par
''')
        elif n == 6:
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


def check_selection(page, pdf, shot):
    """Compare the clipboard with glyph positions measured by an independent PDF parser."""
    page.evaluate("""() => document.addEventListener('copy', event => {
        window.copiedText = event.clipboardData.getData('text/plain');
    })""")
    container = page.locator('#pdfContainer')

    def show(number):
        page.locator(f'.pdf-page[data-page="{number}"]').evaluate("el => el.scrollIntoView()")
        page.locator(f'.pdf-page[data-page="{number}"] .pdf-text span').first.wait_for()

    def at(needle, side, dx=0.0, dy=0.0):
        """A point just inside one side of a visible word, offset in PDF points."""
        word = pdf_word_boxes(pdf, needle)[0]
        box = page.locator(f'.pdf-page[data-page="{word["page"]}"]').bounding_box()
        x = word["xMin"] + 0.4 if side == "start" else word["xMax"] - 0.4
        y = (word["yMin"] + word["yMax"]) / 2
        scale = box["width"] / word["width"]
        return box["x"] + (x + dx) * scale, box["y"] + (y + dy) * scale

    def copied():
        page.evaluate("window.copiedText = ''")
        page.keyboard.press("ControlOrMeta+c")
        return page.evaluate("window.copiedText")

    def drag(start, end):
        page.mouse.move(*start)
        page.mouse.down()
        page.mouse.move(*end, steps=8)
        page.mouse.up()
        return copied()

    def expect(actual, words):
        assert actual.split() == words.split(), (actual, words)

    show(3)
    for zoom in ("#zoomOutBtn", "#zoomInBtn", "#zoomInBtn"):
        page.locator(zoom).click()
        show(3)
        # Justified text, and every kind of embedded font.
        for word in ("alphaword", "slantedword", "boldword", "monoword", "Rightword"):
            expect(drag(at(word, "start"), at(word, "end")), word)
        expect(drag(at("monoword", "end"), at("boldword", "start")), "boldword is wide and monoword")
    # Blank space keeps the complete line and never reaches text further down the page.
    last_line = drag(at("omegaword", "start"), at("omegaword", "end", dx=30))
    expect(last_line, "omegaword.")
    paragraph = drag(at("alphaword", "start"), at("omegaword", "end", dx=30))
    assert paragraph.startswith("alphaword and keeps") and paragraph.endswith("omegaword."), paragraph
    for word in ("Belowword", "Rightword"):
        assert word not in paragraph
    shot("selection")
    assert drag(at("alphaword", "start"), at("omegaword", "end", dx=30, dy=4)) == paragraph
    left = drag(at("alphaword", "start"), at("Rightword", "start", dx=-5))
    assert "Rightword" not in left and "omegaword" not in left, left
    # The line above both columns must not connect them in the gaps between lines.
    right = pdf_word_boxes(pdf, "Rightword")[0]
    page.mouse.move(*at("Rightword", "start"))
    page.mouse.down()
    for step in range(int(pdf_word_boxes(pdf, "lastword")[0]["yMax"] - right["yMin"])):
        page.mouse.move(*at("Rightword", "end", dy=step))
        page.evaluate("() => new Promise(requestAnimationFrame)")
        assert "omegaword" not in page.evaluate("getSelection().toString()"), step
    page.mouse.up()
    # A drag can start in the space around the page, or right after a click.
    for _ in range(4):
        page.locator('#zoomOutBtn').click()
    show(3)
    margin = (container.bounding_box()["x"] + 8, at("alphaword", "start")[1])
    assert page.evaluate("([x, y]) => document.elementFromPoint(x, y).id", margin) == "pdfContainer"
    from_margin = drag(margin, at("alphaword", "end"))
    assert from_margin.startswith("Selecting") and from_margin.endswith("alphaword"), from_margin
    page.locator('#zoomFitBtn').click()
    show(3)
    page.mouse.click(*at("boldword", "start"))
    page.mouse.move(*at("boldword", "start"))
    page.mouse.down(click_count=2)
    page.mouse.move(*at("monoword", "end"), steps=8)
    page.mouse.up(click_count=2)
    expect(copied(), "boldword is wide and monoword")

    # Upward text runs from the bottom of its box to the top.
    turned = pdf_word_boxes(pdf, "Turnedword")[0]
    middle = (turned["xMax"] - turned["xMin"]) / 2
    half = (turned["yMax"] - turned["yMin"]) / 2 - 0.4
    expect(drag(at("Turnedword", "start", middle, half), at("Turnedword", "start", middle, -half)), "Turnedword")

    # Search marks split the text nodes under the pointer.
    page.keyboard.press("ControlOrMeta+f")
    page.locator('.pdf-find input').fill("word")
    page.locator('.pdf-page[data-page="3"] mark').first.wait_for()
    show(3)
    expect(drag(at("boldword", "start"), at("monoword", "end")), "boldword is wide and monoword")
    page.keyboard.press("Escape")
    assert not page.locator('.pdf-text mark').count()
    expect(copied(), "boldword is wide and monoword")

    # The context menu can copy the selection.
    word = at("boldword", "start", dx=8)
    page.mouse.click(*word, button="right")
    # Control-click opens the menu on macOS. Cover it on every CI platform.
    platform = page.evaluate("navigator.platform")
    set_platform = "value => Object.defineProperty(navigator, 'platform', {value, configurable: true})"
    page.evaluate(set_platform, "MacIntel")
    page.keyboard.down("Control")
    page.mouse.click(*word)
    page.keyboard.up("Control")
    page.evaluate(set_platform, platform)
    expect(copied(), "boldword is wide and monoword")
    # A drag may end where the menu was opened.
    expect(drag(at("alphaword", "start"), word)[:9], "alphaword")
    expect(drag(at("boldword", "start"), at("monoword", "end")), "boldword is wide and monoword")

    # Shift-click on a page without a text layer yet must not lose the selection.
    assert page.evaluate("""() => {
        const target = document.querySelector('.pdf-page[data-page="15"]');
        const options = {bubbles: true, cancelable: true, shiftKey: true};
        target.dispatchEvent(new MouseEvent('mousedown', options));
        return !target.querySelector('.pdf-text');
    }""")
    expect(copied(), "boldword is wide and monoword")

    # The selected range outlives the released page, and returns with it.
    show(12)
    assert not page.locator('.pdf-page[data-page="3"] .pdf-text').count()
    expect(copied(), "boldword is wide and monoword")
    show(3)
    page.wait_for_function("() => getSelection().toString().startsWith('boldword')")

    # Drag across more pages than the viewer keeps mounted, then extend over unseen pages.
    page.mouse.move(*at("Belowword", "start"))
    page.mouse.down()
    for number in range(4, 13):
        show(number)
        page.mouse.move(400 + number, 300)
        page.wait_for_function("n => +document.querySelector('.pdf-page:has(.pdf-text)').dataset.page >= n - 3",
                               arg=number)
    page.mouse.up()
    text = copied()
    assert text.startswith("Belowword must stay outside."), text[:80]
    for number in range(3, 12):
        assert f"on page {number}." in text, (number, text)
    show(3)
    page.mouse.click(*at("Belowword", "start"))
    assert copied() == ""
    show(20)
    page.keyboard.down("Shift")
    page.locator('.pdf-page[data-page="20"] .pdf-text span').filter(has_text="Searchable").click()
    page.keyboard.up("Shift")
    page.keyboard.press("ControlOrMeta+c")
    page.wait_for_function("() => window.copiedText.includes('on page 19.')")
    assert all(f"on page {n}." in page.evaluate("window.copiedText") for n in range(3, 20))

    # Holding the pointer past the edge scrolls. Releasing it stops.
    show(3)
    view = container.bounding_box()
    top = container.evaluate("el => el.scrollTop")
    page.mouse.move(*at("Belowword", "start"))
    page.mouse.down()
    page.mouse.move(view["x"] + 200, view["y"] + view["height"] + 20, steps=4)
    page.wait_for_function("top => document.querySelector('#pdfContainer').scrollTop > top + 300", arg=top)
    page.mouse.up()
    top = container.evaluate("el => el.scrollTop")
    page.wait_for_timeout(100)
    assert container.evaluate("el => el.scrollTop") == top

    # A drag that starts on a link selects its text. A click still follows it.
    show(1)
    link = page.locator('.pdf-page[data-page="1"] .pdf-link').last
    link.wait_for()
    top = container.evaluate("el => el.scrollTop")
    expect(drag(at("[7]", "start"), at("[7]", "end")), "[7].")
    # Following a link resolves its destination first.
    page.wait_for_timeout(250)
    assert container.evaluate("el => el.scrollTop") == top
    page.mouse.click(*at("Selectable", "start"))
    assert page.evaluate("getSelection().isCollapsed")
    page.keyboard.down("Shift")
    link.click()
    page.keyboard.up("Shift")
    text = copied()
    assert text.startswith("Selectable") and "Two-column reference [" in text, text
    page.wait_for_timeout(250)
    assert container.evaluate("el => el.scrollTop") == top
    page.locator('#zoomFitBtn').click()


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
            pdf = shots.parent / "reader.pdf"
            pdf.write_bytes(host.assembled_pdf(rev))
            try:
                check_selection(page, pdf, lambda name: flow.shot(page, name + ".png"))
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
