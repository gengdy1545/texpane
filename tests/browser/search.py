"""Exercise the shipped search panel without compiling or opening private documents."""

import os
import sys

from playwright.sync_api import expect, sync_playwright

from orca_flow import BRIDGE_HELPER, Flow, main

SOURCE = "alpha Alpha alphabet alpha"


def fixture(project):
    project.mkdir()
    (project / "main.tex").write_text(SOURCE, encoding="utf-8")


def open_search(page):
    page.locator(".cm-content").focus()
    page.keyboard.press("ControlOrMeta+f")
    field = page.locator('input[name="search"]')
    expect(field).to_be_focused()
    return field


def check_layout(page, flow):
    panel = page.locator(".tex-find")
    page.locator("#editorPane").evaluate("el => el.style.cssText = 'width:280px;min-width:0;flex:none'")
    for theme, background, foreground in [
        ("light", "rgb(255, 255, 255)", "rgb(31, 35, 40)"),
        ("dark", "rgb(40, 44, 52)", "rgb(222, 227, 237)"),
    ]:
        page.add_style_tag(content=f":root {{ --orca-card:{background} !important; "
                                   f"--orca-foreground:{foreground} !important; --orca-background:{background} !important }}")
        expect(page.locator(".cm-panels-top")).to_have_css("background-color", background)
        expect(panel).to_have_css("color", foreground)
        assert panel.evaluate("""el => {
            const box = el.getBoundingClientRect()
            return box.width <= 280 && [...el.querySelectorAll('input,button')].every(child => {
                const r = child.getBoundingClientRect()
                return r.width > 0 && r.left >= box.left && r.right <= box.right
            })
        }""")
        flow.shot(page, f"search-{theme}.png")


def editable(page, flow):
    field = open_search(page)
    expect(field).to_have_accessible_name("查找")
    regex = page.get_by_role("button", name="正则表达式")
    regex.click()
    field.fill("[")
    expect(field).to_have_attribute("aria-invalid", "true")
    field.fill(r"alph[a-z]+")
    matches = page.locator(".cm-searchMatch")
    expect(matches).to_have_count(4)
    regex.click()
    field.fill("alpha")
    page.get_by_role("button", name="区分大小写").click()
    expect(matches).to_have_count(3)
    page.get_by_role("button", name="全字匹配").click()
    expect(matches).to_have_count(2)
    for key, index in [("Enter", 0), ("Enter", 1), ("Enter", 0), ("Shift+Enter", 1)]:
        field.press(key)
        expect(matches.nth(index)).to_have_class("cm-searchMatch cm-searchMatch-selected")
    expect(page.locator('input[name="replace"]')).to_be_hidden()
    page.get_by_role("button", name="展开或收起替换").click()
    replacement = page.get_by_role("textbox", name="替换为")
    expect(replacement).to_be_focused()
    check_layout(page, flow)
    replacement.fill("beta")
    replacement.press("Enter")
    content = page.locator(".cm-content")
    expect(content).to_have_text("alpha Alpha alphabet beta")
    replacement.press("Escape")
    expect(content).to_be_focused()
    expect(field).to_be_hidden()
    page.keyboard.press("ControlOrMeta+z")
    expect(content).to_have_text(SOURCE)
    open_search(page).fill("alpha")
    page.get_by_role("button", name="展开或收起替换").click()
    replacement.fill("beta")
    page.get_by_role("button", name="全部替换").click()
    expect(content).to_have_text("beta Alpha alphabet beta")
    page.keyboard.press("Escape")
    page.keyboard.press("ControlOrMeta+z")
    expect(content).to_have_text(SOURCE)
    open_search(page).fill("alpha")
    page.get_by_role("button", name="全选", exact=True).click()
    expect(page.locator(".cm-searchMatch-selected")).to_have_count(2)


def read_only(route):
    response = route.fetch()
    data = response.json()
    data["document"]["readOnly"] = True
    route.fulfill(response=response, json=data)


def exercise(project, _state, shots, host, _meta):
    flow = Flow(shots.parent, host, project, shots, BRIDGE_HELPER.read_text(encoding="utf-8"))
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("TEXPANE_CHROMIUM"))
        page = None
        try:
            context = browser.new_context()
            page, _ = flow.open_editor(context, "editable", "main.tex", locale="zh-CN")
            flow.wait_editor_loaded(page, SOURCE)
            editable(page, flow)
            context.route("**/__orca/document/open", read_only)
            page, _ = flow.open_editor(context, "readonly", "main.tex")
            flow.wait_editor_loaded(page, SOURCE)
            field = open_search(page)
            expect(field).to_have_accessible_name("Find")
            field.fill("alpha")
            field.press("Enter")
            expect(page.locator(".cm-searchMatch-selected")).to_have_count(1)
            expect(page.locator('button[aria-label="Toggle replace"]')).to_be_hidden()
            expect(page.locator('input[name="replace"]')).to_be_hidden()
            field.press("Escape")
            expect(page.locator(".cm-content")).to_be_focused()
            page.keyboard.type("blocked")
            expect(page.locator(".cm-content")).to_have_text(SOURCE)
            flow.check_clean_network_and_bridge()
            return {"search": "passed", "simulated_host": True}
        except Exception:
            if page and not page.is_closed():
                flow.shot(page, "search-failure.png")
            raise
        finally:
            browser.close()


if __name__ == "__main__":
    sys.exit(main(fixture, exercise))
