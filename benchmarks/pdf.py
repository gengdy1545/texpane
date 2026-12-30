"""Measure the shared viewer in Chromium. All content is generated locally."""
import argparse
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
from threading import Thread
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML = """<!doctype html><link rel="stylesheet" href="/pdf-reader.css"><style>
body { margin: 0 }
#pdf { position: relative; height: 800px; overflow: auto; padding: 0 16px;
       display: flex; flex-direction: column; align-items: safe center; gap: 12px }
.pdf-page { position: relative; flex: none }
</style><section class="pdf-pane"><div id="tools" hidden></div><div id="pdf"></div></section><script src="/viewer.js"></script>
<script>
function createViewer(root) {
  return new benchmark.PdfViewer(root, {onStatus() {}, onSyncToSource() {}}, {tools: document.querySelector('#tools')});
}
async function loadFixture(viewer) {
  const response = await fetch('/fixture.pdf', {cache: 'no-store'});
  await viewer.loadBytes(new Uint8Array(await response.arrayBuffer()));
}
</script>"""

MEASURE = """async () => {
  const root = document.querySelector('#pdf');
  const viewer = createViewer(root);
  const backingBytes = () => Array.from(root.querySelectorAll('canvas')).reduce(
    (total, canvas) => total + canvas.width * canvas.height * 4, 0);
  let peakBytes = 0;
  const frame = async () => {
    await new Promise(requestAnimationFrame);
    peakBytes = Math.max(peakBytes, backingBytes());
  };
  const start = performance.now();
  const task = loadFixture(viewer).then(() => performance.now() - start);
  let painted = false;
  while (!painted) {
    await frame();
    if (viewer.getState().error) throw Error(viewer.getState().error);
    if (performance.now() - start > 30000) throw Error('No first page painted');
    const c = root.querySelector('canvas');
    if (!c?.width) continue;
    // The test PDF paints a red square near the upper left on every page.
    const rgb = c.getContext('2d').getImageData(c.width * .1, c.height * .1, 1, 1).data;
    painted = rgb[0] > 200 && rgb[1] < 60;
  }
  const paintMs = performance.now() - start;
  const readyMs = await task;
  const timings = [];
  for (let i = 0; i < 36; i++) {
    const t = performance.now();
    root.dispatchEvent(new WheelEvent('wheel', {bubbles: true, cancelable: true,
        ctrlKey: true, clientX: 350, clientY: 270, deltaY: i < 18 ? -20 : 20}));
    await frame();
    timings.push(performance.now() - t);
  }
  await new Promise(r => setTimeout(r, 350));
  const settled = backingBytes();
  const result = {paintMs: Math.round(paintMs), readyMs: Math.round(readyMs),
    frameP95Ms: Math.round(timings.sort((a,b) => a-b)[34]*10)/10,
    peakCanvasMiB: +(Math.max(peakBytes, settled)/2**20).toFixed(2),
    canvasMiB: +(settled/2**20).toFixed(2)};
  viewer.destroy();
  if (root.querySelector('canvas')) throw Error('A canvas survived destroy');
  return result;
}"""


def dense_text(columns=40, rows=100):
    """Position every word separately, like a dense table or plot. PDF.js cannot merge them."""
    words = (f"1 0 0 1 {20 + x*14} {780 - y*7.5:g} Tm (w{(x*y) % 100:02}) Tj"
             for y in range(rows) for x in range(columns))
    return ("BT /F1 5 Tf\n" + "\n".join(words) + "\nET\n").encode()


def document(pages, extra_mib, *, landscape_last=False, text=b""):
    """Generate a real PDF with distinct page objects and optional text or embedded data."""
    refs = " ".join(f"{i+4} 0 R" for i in range(pages))
    ops = text or b"1 0 0 rg 30 680 100 100 re f\n"
    objects = [
        b"<</Type/Catalog/Pages 2 0 R>>",
        f"<</Type/Pages/Count {pages}/Kids [{refs}]>>".encode(),
        f"<</Length {len(ops)}>>\nstream\n".encode() + ops + b"endstream",
    ]
    objects.extend([b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Contents 3 0 R"
                    b"/Resources<</Font<</F1<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>>>>>"] * pages)
    if landscape_last:
        objects[-1] = objects[-1].replace(b"600 800", b"900 700")
    if extra_mib:
        # Isolate transfer and parsing overhead from image decoding.
        size = extra_mib * 2**20
        objects.append(f"<</Length {size}>>\nstream\n".encode() + bytes(size) + b"\nendstream")
    data = bytearray(b"%PDF-1.7\n")
    offsets = []
    for number, body in enumerate(objects, 1):
        offsets.append(len(data))
        data.extend(f"{number} 0 obj\n".encode() + body + b"\nendobj\n")
    pos = len(data)
    data.extend(f"xref\n0 {len(objects)+1}\n0000000000 65535 f \n".encode())
    for offset in offsets:
        data.extend(f"{offset:010d} 00000 n \n".encode())
    data.extend(f"trailer\n<</Root 1 0 R/Size {len(objects)+1}>>\nstartxref\n{pos}\n%%EOF\n".encode())
    return bytes(data)


def check_landscape_page(page):
    # Jump before the last page has been measured. The target is centered on that page.
    result = page.evaluate("""async () => {
      const root = document.querySelector('#pdf');
      const viewer = createViewer(root);
      await loadFixture(viewer);
      if (viewer.getState().error) throw Error(viewer.getState().error);
      const first = root.querySelector('.pdf-page');
      const last = root.querySelector('.pdf-page:last-child');
      const deferred = first.offsetWidth === last.offsetWidth;
      viewer.scrollToLocation(160, 450, 350, 90, 70);
      const start = performance.now();
      while (last.offsetWidth === first.offsetWidth && performance.now() - start < 2000)
        await new Promise(requestAnimationFrame);
      const marker = last.querySelector('.pdf-sync-target');
      const geometry = ['left', 'top', 'width', 'height'].map(key => parseFloat(marker.style[key]));
      const ratio = last.offsetWidth / last.offsetHeight;
      viewer.destroy();
      return {deferred, ratio, geometry};
    }""")
    assert result["deferred"], result
    assert abs(result["ratio"] - 9 / 7) < 0.01, result
    assert result["geometry"] == [50, 50, 10, 10], result


def measure_selection(page, moves=120):
    """Drag over a page with 4,000 separate words and report main thread work per move."""
    page.evaluate("""async () => {
      const start = performance.now();
      window.viewer = createViewer(document.querySelector('#pdf'));
      await loadFixture(viewer);
      if (viewer.getState().error) throw Error(viewer.getState().error);
      while (!document.querySelector('.pdf-text span')) await new Promise(requestAnimationFrame);
      window.textMs = performance.now() - start;
    }""")
    page.wait_for_timeout(300)
    nodes = "document.querySelectorAll('.pdf-text *').length"
    box = page.locator(".pdf-page").first.bounding_box()
    before = page.evaluate(nodes)
    session = page.context.new_cdp_session(page)
    session.send("Performance.enable")

    def metrics():
        return {entry["name"]: entry["value"] for entry in session.send("Performance.getMetrics")["metrics"]}

    page.mouse.move(box["x"] + 60, box["y"] + 60)
    page.mouse.down()
    page.mouse.move(box["x"] + 80, box["y"] + 70)
    start = metrics()
    for i in range(moves):
        # Sweep over words, line ends and the page margins.
        page.mouse.move(box["x"] + box["width"] * (i * 7 % 100) / 100, box["y"] + 80 + i * 4)
    end = metrics()
    page.mouse.up()
    selected = page.evaluate("getSelection().toString().length")
    result = {"spans": page.evaluate("document.querySelectorAll('.pdf-text span').length"),
              "textMs": round(page.evaluate("textMs")), "selected": selected,
              "layouts": end["LayoutCount"] - start["LayoutCount"],
              "addedNodes": page.evaluate(nodes) - before}
    for key, name in (("taskMsPerMove", "TaskDuration"), ("scriptMsPerMove", "ScriptDuration")):
        result[key] = round((end[name] - start[name]) * 1000 / moves, 2)
    page.evaluate("viewer.destroy()")
    return result


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


@contextmanager
def serve(directory):
    # Keep multi-megabyte PDFs off Playwright's JSON transport.
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=directory)) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/"
        finally:
            server.shutdown()
            thread.join()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--extra-mib", type=int, choices=(0, 50, 100), default=0)
    parser.add_argument("--check", action="store_true", help="Verify deferred layout and selection work without timings")
    options = parser.parse_args()
    with TemporaryDirectory() as tmp, sync_playwright() as pw:
        script = Path(tmp) / "viewer.js"
        subprocess.run([ROOT / "node_modules/.bin/esbuild",
                        "--bundle", "--format=iife", "--global-name=benchmark",
                        f"--outfile={script}"], cwd=ROOT, check=True, text=True,
                       input="import './packages/editor/src/pdf-offline.ts';"
                             "export {PdfViewer} from './packages/editor/src/pdf-viewer.ts';")
        browser = pw.chromium.launch(executable_path=os.getenv("TEXPANE_CHROMIUM"))
        site = Path(tmp)
        (site / "pdf-reader.css").write_bytes((ROOT / "packages/editor/src/pdf-reader.css").read_bytes())
        (site / "index.html").write_text(HTML, encoding="utf-8")
        with serve(site) as url:
            if options.check:
                (site / "fixture.pdf").write_bytes(document(160, 0, landscape_last=True))
                page = browser.new_page(viewport={"width": 760, "height": 800})
                page.goto(url)
                check_landscape_page(page)
                page.close()
                print("Verified early layout and SyncTeX geometry on a deferred landscape page.")
                (site / "fixture.pdf").write_bytes(document(1, 0, text=dense_text()))
                page = browser.new_page(viewport={"width": 760, "height": 800})
                page.goto(url)
                result = measure_selection(page)
                page.close()
                assert result["spans"] >= 4000 and result["selected"] > 1000, result
                # A layout or DOM change per move is what makes dragging slow on dense pages.
                assert result["layouts"] == 0 and result["addedNodes"] == 0, result
                print("Verified text selection on a dense page without layout or DOM changes.")
            else:
                for count in (20, 200, 500):
                    page = browser.new_page(viewport={"width": 760, "height": 800})
                    size = (site / "fixture.pdf").write_bytes(document(count, options.extra_mib))
                    page.goto(url)
                    print(json.dumps({"pages": count, "bytes": size, **page.evaluate(MEASURE)}), flush=True)
                    page.close()
                (site / "fixture.pdf").write_bytes(document(1, 0, text=dense_text()))
                page = browser.new_page(viewport={"width": 760, "height": 800})
                page.goto(url)
                print(json.dumps(measure_selection(page)), flush=True)
                page.close()
        browser.close()


if __name__ == "__main__":
    main()
