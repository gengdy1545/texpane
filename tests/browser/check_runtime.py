"""Check Chromium before starting any TeX servers or PDF benchmarks."""

import os
import sys

from playwright.sync_api import Error, sync_playwright


def check():
    executable = os.getenv("TEXPANE_CHROMIUM")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=executable, timeout=15000)
        try:
            source = "custom executable" if executable else "Playwright"
            print(f"Chromium {browser.version} ({source})", flush=True)
            page = browser.new_page()
            page.set_content("<button>Check frame delivery</button>")
            # Use a timer for the deadline. Playwright actions also wait for animation
            # frames, so a stalled compositor can otherwise hang every scenario.
            ready = page.evaluate("""() => new Promise(resolve => {
                setTimeout(() => resolve(false), 5000);
                requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
            })""")
            if not ready:
                sys.exit("Chromium did not deliver animation frames. Set TEXPANE_CHROMIUM to a working browser executable.")
        finally:
            browser.close()


if __name__ == "__main__":
    try:
        check()
    except Error as error:
        sys.exit(f"Chromium startup failed. Check Playwright or TEXPANE_CHROMIUM.\n{error}")
