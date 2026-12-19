#!/usr/bin/env python3
"""Real browser flow for the shipped TeXPane editor remote lifecycle.

This test loads the shipped `plugin/dist/editor/index.html` + JS in Playwright and simulates
only the documented Orca custom-editor frame API and host worker dispatch (the same simulated
host as orca_flow.py). The remote backend is a REAL loopback `texpane-server` process with a
real temporary LaTeX project, and the real shipped `plugin/dist/worker.mjs` discovers and
connects through managed SSH using hermetic temporary `orca` CLI and `ssh` test doubles. The
`ssh` double only answers the config preflight and tunnel readiness lines and reports the
already-running loopback server as the launch target, so no real SSH or network call leaves
the machine. The simulated workspace rows are marked `ssh:simulated-remote`; the unlisted
workspace is resolved through the managed runtime choice and paired worktree query.

Covered:
  * remote unavailable (listed remote and exact-id workspace missing from workspace.list)
  * connect from the panel through managed discovery and approved SSH -> remoteChanged ->
    re-identify the open buffer and preview
  * disconnect -> clear rendered pages/in-flight state and disable remote actions while the
    editor document/session stays intact
  * reconnect -> reload preview without reopening the document
  * late in-flight PDF chunk after disconnect is ignored
  * remoteChanged arriving during a pending editorInit is not lost
  * focused workspace switch and a hidden frame never retarget another workspace
  * host-refused cross-file reverse-sync open shows a useful fallback toast
  * unlisted workspace initial notice, runtime choice and managed connect -> disconnect

The Orca desktop application is NOT exercised.
"""

from __future__ import annotations

import json
import os
import select
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
from orca_flow import (  # noqa: E402
    BRIDGE_HELPER,
    HOST_HELPER,
    REPO,
    Flow,
    HostClient,
    find_node,
    line_number,
    log,
    pdf_word_boxes,
    wait_for,
)

PLUGIN_DIST = Path(os.environ.get("TEXPANE_PLUGIN_DIST", str(REPO / "plugin" / "dist")))
WORKER = PLUGIN_DIST / "worker.mjs"
EDITOR_DIR = PLUGIN_DIST / "editor"
SERVER = Path(os.environ.get("TEXPANE_SERVER", str(REPO / "dist" / "server" / "texpane-server.mjs")))

WS_PRIMARY = "ws-remote-lifecycle"
WS_SECONDARY = "ws-remote-secondary"
WS_UNLISTED = "ws-remote-unlisted"
PANEL = {"id": "texpane-panel-test", "surface": "panel", "contributionId": "texpane-panel"}
WORKSPACE_NAME = "shared-remote-project"
REMOTE_HOST_ID = "ssh:simulated-remote"
MANAGED_SSH_TARGET_ID = "simulated-remote"
MANAGED_SSH_ALIAS = "build-box"
MANAGED_ENV_ID = "env-build"
MANAGED_RUNTIME_ID = "runtime-build"
MANAGED_RUNTIME_NAME = "Build runtime"
MANAGED_ENVIRONMENT_LABEL = f"{MANAGED_RUNTIME_NAME} · {MANAGED_SSH_ALIAS}"
MANAGED_TOKENS: set[str] = set()


def remember_managed_token(value) -> None:
    if isinstance(value, str) and value:
        MANAGED_TOKENS.add(value)

MAIN_TEX = "\n".join(
    [
        "\\documentclass{article}",
        "\\pdfcompresslevel=0",
        "\\pdfobjcompresslevel=0",
        "\\begin{document}",
        "REMOTEMAINMARKER remote lifecycle preview.",
        "\\input{sections/target}",
        "\\end{document}",
        "",
    ]
)

TARGET_TEX = "\n".join(
    [
        "\\section{Remote Target}",
        "REMOTETARGETMARKER cross file reverse sync.",
        "",
    ]
)


def build_fixture(project: Path) -> dict:
    (project / "sections").mkdir(parents=True, exist_ok=True)
    (project / "main.tex").write_text(MAIN_TEX, encoding="utf-8")
    (project / "sections" / "target.tex").write_text(TARGET_TEX, encoding="utf-8")
    return {"target_line": line_number(TARGET_TEX, "REMOTETARGETMARKER")}


def redact(text: str, secrets: list[str]) -> str:
    out = text
    for secret in secrets:
        if secret:
            out = out.replace(secret, "[redacted]")
    return out


def start_server(node: str, project: Path, state_dir: Path, log_path: Path):
    stderr_file = open(log_path, "w", encoding="utf-8")
    proc = subprocess.Popen(
        [
            node,
            str(SERVER),
            "--project",
            str(project),
            "--workspace",
            "--state-dir",
            str(state_dir),
            "--no-watch",
            "--json",
        ],
        stdout=subprocess.PIPE,
        stderr=stderr_file,
        text=True,
    )
    ready, _, _ = select.select([proc.stdout], [], [], 25)
    line = proc.stdout.readline().strip() if ready else ""
    if not line:
        stderr_file.flush()
        tail = log_path.read_text(encoding="utf-8", errors="ignore")[-1200:]
        proc.terminate()
        stderr_file.close()
        raise AssertionError(f"loopback server failed to start; log tail:\n{tail}")
    info = json.loads(line)
    for key in ("url", "launchUrl", "token", "projectRoot", "version"):
        if not info.get(key):
            proc.terminate()
            stderr_file.close()
            raise AssertionError(f"server startup JSON missing {key}")
    return proc, stderr_file, info


def write_managed_doubles(bin_dir: Path, launch_json: Path, project: Path, server_info: dict) -> None:
    """Write hermetic `orca` CLI and `ssh` doubles for managed SSH discovery and connect."""
    bin_dir.mkdir(parents=True, exist_ok=True)
    launch = {
        "url": server_info["url"],
        "launchUrl": server_info["launchUrl"],
        "token": server_info["token"],
        "port": server_info["port"],
        "host": "127.0.0.1",
        "projectRoot": server_info["projectRoot"],
        "stateDir": server_info["stateDir"],
        "version": server_info["version"],
    }
    launch_json.write_text(json.dumps(launch) + "\n", encoding="utf-8")
    launch_json.chmod(0o600)

    fixture = {
        "hostList": {
            "hosts": [
                {"kind": "local", "id": "local", "name": "This computer"},
                {
                    "kind": "ssh",
                    "id": MANAGED_SSH_TARGET_ID,
                    "name": MANAGED_SSH_ALIAS,
                    "connected": True,
                },
                {"kind": "environment", "id": MANAGED_ENV_ID, "name": MANAGED_RUNTIME_NAME},
            ]
        },
        "environmentList": {
            "environments": [
                {
                    "id": MANAGED_ENV_ID,
                    "name": MANAGED_RUNTIME_NAME,
                    "runtimeId": MANAGED_RUNTIME_ID,
                    "orcadDeployment": {
                        "kind": "ssh",
                        "sshTargetId": MANAGED_SSH_TARGET_ID,
                        "sshTargetGeneration": 2,
                    },
                }
            ]
        },
        "pairedEnvironmentId": MANAGED_ENV_ID,
        "pairedRuntimeId": MANAGED_RUNTIME_ID,
        "localWorktrees": {
            "worktrees": [
                {"id": WS_PRIMARY, "hostId": REMOTE_HOST_ID, "path": str(project)},
                {"id": WS_SECONDARY, "hostId": REMOTE_HOST_ID, "path": str(project)},
            ],
            "hostScope": {"hostIds": ["local", REMOTE_HOST_ID], "omittedHostIds": []},
            "totalCount": 2,
            "truncated": False,
        },
        "pairedWorktrees": {
            "worktrees": [{"id": WS_UNLISTED, "hostId": "local", "path": str(project)}],
            "hostScope": {"hostIds": ["local"], "omittedHostIds": []},
            "totalCount": 1,
            "truncated": False,
        },
    }
    fixture_path = bin_dir / "managed-fixture.json"
    fixture_path.write_text(json.dumps(fixture), encoding="utf-8")

    orca_script = f"""#!{sys.executable}
import json
import os
import sys

with open({str(fixture_path)!r}, encoding="utf-8") as handle:
    fixture = json.load(handle)

args = sys.argv[1:]


def emit(result, runtime_id):
    print(json.dumps({{"ok": True, "result": result, "_meta": {{"runtimeId": runtime_id}}}}))


if args == ["host", "list", "--json"]:
    emit(fixture["hostList"], "runtime-local")
elif args == ["environment", "list", "--json"]:
    emit(fixture["environmentList"], "runtime-local")
elif args[:2] == ["worktree", "list"] and "--environment" in args:
    selector = args[args.index("--environment") + 1]
    if selector == "local":
        emit(fixture["localWorktrees"], "runtime-local")
    elif selector == fixture["pairedEnvironmentId"]:
        emit(fixture["pairedWorktrees"], fixture["pairedRuntimeId"])
    else:
        sys.stderr.write("unknown environment\\n")
        sys.exit(1)
else:
    sys.stderr.write("unexpected orca command\\n")
    sys.exit(1)
"""
    for name in ("orca", "orca-ide"):
        cli_path = bin_dir / name
        cli_path.write_text(orca_script, encoding="utf-8")
        cli_path.chmod(0o755)

    ssh_script = f"""#!/bin/sh
case " $* " in
  *" -G "*)
    for last in "$@"; do :; done
    printf 'host %s\\nhostname 10.0.0.1\\nbatchmode yes\\nexitonforwardfailure yes\\n' "$last"
    printf 'debug1: Reading configuration data /etc/ssh/ssh_config\\ndebug1: /etc/ssh/ssh_config line 1: Applying options for %s\\n' "$last" >&2
    exit 0
    ;;
  *" -N "*)
    printf 'debug1: Local connections to 127.0.0.1:{server_info["port"]} forwarded to remote address 127.0.0.1:{server_info["port"]}\\ndebug1: Local forwarding listening on 127.0.0.1 port {server_info["port"]}.\\ndebug1: channel 0: new port-listener [port listener] (inactive timeout: 0)\\ndebug1: Entering interactive session.\\n' >&2
    exec sleep 300
    ;;
  *)
    cat {shlex.quote(str(launch_json))}
    cat >/dev/null
    ;;
esac
"""
    ssh_path = bin_dir / "ssh"
    ssh_path.write_text(ssh_script, encoding="utf-8")
    ssh_path.chmod(0o755)


def start_host(node: str, project: Path, state_dir: Path, log_path: Path, bin_dir: Path):
    log_file = open(log_path, "w", encoding="utf-8")
    env = os.environ.copy()
    env["PATH"] = os.pathsep.join(
        [str(bin_dir), str(Path(node).parent), env.get("PATH", "")]
    )
    env["ORCA_CLI_BIN_DIR"] = str(bin_dir)
    env.pop("ORCA_CLI_COMMAND", None)
    env.pop("ORCA_ENVIRONMENT", None)
    env.pop("ORCA_PAIRING_CODE", None)
    proc = subprocess.Popen(
        [
            node,
            str(HOST_HELPER),
            "--worker",
            str(WORKER),
            "--editor-dir",
            str(EDITOR_DIR),
            "--project-root",
            str(project),
            "--state-dir",
            str(state_dir),
            "--workspace-id",
            WS_PRIMARY,
            "--workspace-host-id",
            REMOTE_HOST_ID,
            "--workspace-path",
            str(project),
            "--workspace-name",
            WORKSPACE_NAME,
            "--workspace-kind",
            "folder",
            "--secondary-workspace-id",
            WS_SECONDARY,
            "--secondary-workspace-host-id",
            REMOTE_HOST_ID,
            "--secondary-workspace-path",
            str(project),
            "--secondary-workspace-name",
            WORKSPACE_NAME,
            "--secondary-workspace-kind",
            "folder",
            "--unlisted-workspace-id",
            WS_UNLISTED,
        ],
        stdout=subprocess.PIPE,
        stderr=log_file,
        text=True,
        env=env,
    )
    ready, _, _ = select.select([proc.stdout], [], [], 25)
    line = proc.stdout.readline().strip() if ready else ""
    if not line:
        log_file.flush()
        tail = log_path.read_text(encoding="utf-8", errors="ignore")[-2000:]
        proc.terminate()
        log_file.close()
        raise AssertionError(f"simulated Orca host failed to start; log tail:\n{tail}")
    info = json.loads(line)
    if not info.get("ready"):
        proc.terminate()
        log_file.close()
        raise AssertionError(f"host did not report ready: {info}")
    return proc, log_file, HostClient(info["url"])


def current_selection_generation(host: HostClient, workspace_id: str) -> int:
    state = host.rpc("texpane.getState", {"workspaceId": workspace_id})
    selection = state.get("selection") if isinstance(state, dict) else None
    if not isinstance(selection, dict) or not isinstance(selection.get("generation"), int):
        raise AssertionError(f"remote getState missing selection generation: {selection}")
    return selection["generation"]


def panel_status(host: HostClient, workspace_id: str | None = None) -> dict:
    input_value = {}
    if workspace_id is not None:
        input_value["workspaceId"] = workspace_id
    return host.rpc("texpane.remoteStatus", input_value, panel=PANEL)


def panel_discover(
    host: HostClient,
    target_token: str,
    choice_token: str | None = None,
) -> dict:
    remember_managed_token(target_token)
    remember_managed_token(choice_token)
    input_value: dict = {"targetToken": target_token}
    if choice_token is not None:
        input_value["choiceToken"] = choice_token
    result = host.rpc(
        "texpane.managedDiscover",
        input_value,
        timeout_ms=60000,
        panel=PANEL,
    )
    remember_managed_token(result.get("candidateToken"))
    choices = result.get("choices")
    if isinstance(choices, list):
        for choice in choices:
            if isinstance(choice, dict):
                remember_managed_token(choice.get("choiceToken"))
    return result


def panel_connect(
    host: HostClient,
    workspace_id: str | None,
    *,
    expect_choice: bool = False,
    expected_project: str | None = None,
) -> dict:
    status = panel_status(host, workspace_id)
    if status.get("target") != "remote" or not status.get("canConnect") or not status.get("targetToken"):
        raise AssertionError(f"remoteStatus not connectable: {status}")
    if "needsRoot" in status:
        raise AssertionError(f"remoteStatus still exposes obsolete needsRoot: {status}")
    target_token = status["targetToken"]
    remember_managed_token(target_token)
    discovered = panel_discover(host, target_token)
    if expect_choice:
        if discovered.get("kind") != "choose":
            raise AssertionError(f"managedDiscover did not offer runtime choices: {discovered}")
        choices = discovered.get("choices")
        if not isinstance(choices, list) or not choices:
            raise AssertionError(f"managedDiscover choices malformed: {discovered}")
        first = choices[0]
        if not isinstance(first, dict) or not first.get("choiceToken") or not first.get("label"):
            raise AssertionError(f"managedDiscover choice malformed: {discovered}")
        if first.get("label") != MANAGED_ENVIRONMENT_LABEL:
            raise AssertionError(f"managedDiscover runtime choice label unexpected: {discovered}")
        discovered = panel_discover(host, target_token, first["choiceToken"])
    elif discovered.get("kind") == "choose":
        raise AssertionError(f"listed managedDiscover unexpectedly required a runtime choice: {discovered}")
    if discovered.get("kind") != "confirm":
        raise AssertionError(f"managedDiscover did not confirm a candidate: {discovered}")
    if set(discovered.keys()) != {"kind", "candidateToken", "environment"}:
        raise AssertionError(f"managedDiscover confirm exposed unexpected fields: {discovered}")
    for key in ("candidateToken", "environment"):
        if not discovered.get(key):
            raise AssertionError(f"managedDiscover confirm missing {key}: {discovered}")
    if discovered.get("environment") != MANAGED_ENVIRONMENT_LABEL:
        raise AssertionError(f"managedDiscover environment unexpected: {discovered}")
    if expected_project is not None and expected_project in json.dumps(discovered):
        raise AssertionError(f"managedDiscover leaked the project path: {discovered}")
    result = host.rpc(
        "texpane.managedConnect",
        {
            "targetToken": target_token,
            "candidateToken": discovered["candidateToken"],
            "approved": True,
        },
        timeout_ms=120000,
        panel=PANEL,
    )
    if result.get("phase") != "connected":
        raise AssertionError(f"managedConnect did not connect: {result}")
    if result.get("environment") != MANAGED_ENVIRONMENT_LABEL:
        raise AssertionError(f"managedConnect environment unexpected: {result}")
    if expected_project is not None and expected_project in json.dumps(result):
        raise AssertionError(f"managedConnect leaked the project path: {result}")
    return result


def panel_disconnect(host: HostClient, workspace_id: str | None) -> dict:
    status = panel_status(host, workspace_id)
    if status.get("target") != "remote" or not status.get("targetToken"):
        raise AssertionError(f"remoteStatus missing target token: {status}")
    remember_managed_token(status["targetToken"])
    input_value = {"targetToken": status["targetToken"]}
    if workspace_id is not None:
        input_value["workspaceId"] = workspace_id
    result = host.rpc("texpane.remoteDisconnect", input_value, panel=PANEL)
    if result.get("phase") != "disconnected":
        raise AssertionError(f"remoteDisconnect did not disconnect: {result}")
    return result


def wait_remote_post(host: HostClient, workspace_id: str, connected: bool, timeout: float = 15.0) -> dict:
    return wait_for(
        lambda: next(
            (
                post
                for post in host.state()["posts"]
                if post.get("event") == "texpane.remoteChanged"
                and post.get("payloadSummary") == {"workspaceId": workspace_id, "connected": connected}
            ),
            None,
        ),
        timeout=timeout,
        label=f"remoteChanged {workspace_id} connected={connected}",
    )


def editor_rpc_since(host: HostClient, since: int, name: str | None = None) -> list[dict]:
    entries = host.state()["rpc"][since:]
    out = [entry for entry in entries if entry.get("panelId") == "editor-frame"]
    if name is not None:
        out = [entry for entry in out if entry.get("name") == name]
    return out


def wait_editor_rpc(host: HostClient, name: str, since: int, predicate=None, timeout: float = 30.0) -> dict:
    def check():
        for entry in editor_rpc_since(host, since, name):
            if predicate is None or predicate(entry):
                return entry
        return None

    return wait_for(check, timeout=timeout, label=f"editor rpc {name}")


def wait_compiled_state(host: HostClient, workspace_id: str, previous_rev: str | None = None, timeout: float = 90.0) -> dict:
    def check():
        state = host.rpc("texpane.getState", {"workspaceId": workspace_id})
        compile_state = state.get("compile") or {}
        pdf = state.get("pdf") if isinstance(state.get("pdf"), dict) else None
        rev = pdf.get("rev") if pdf else None
        if not compile_state.get("running") and compile_state.get("status") == "error" and (
            pdf is None or rev == previous_rev
        ):
            raise AssertionError(
                "compile failed: "
                + json.dumps(
                    {
                        "errorSummary": compile_state.get("errorSummary"),
                        "diagnostics": (compile_state.get("diagnostics") or [])[:4],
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
        return None

    return wait_for(check, timeout=timeout, label="compiled remote state")


def wait_chunks_complete(host: HostClient, rev: str, timeout: float = 35.0) -> dict:
    def check():
        entry = (host.state().get("chunks") or {}).get("byRev", {}).get(rev)
        if entry and entry.get("complete") and entry.get("assembledBytes") == entry.get("size"):
            return entry
        return None

    return wait_for(check, timeout=timeout, label=f"assembled PDF chunks for {rev}")


def assert_disconnected_ui(page, timeout: float = 10.0) -> None:
    page.wait_for_function(
        """() => {
            const banner = document.querySelector('#bindBanner');
            const fallback = document.querySelector('#pdfFallback');
            const state = document.querySelector('#buildState');
            return !!banner && !banner.textContent.includes('Remote workspace is not connected') &&
                !!fallback && !fallback.hidden &&
                fallback.textContent.includes('Connect this remote workspace in the TeXPane sidebar') &&
                !!state && state.dataset.state === 'disconnected' &&
                document.querySelector('#compileBtn').disabled &&
                document.querySelector('#forwardSyncBtn').disabled &&
                document.querySelector('#forwardSyncCompactBtn').disabled &&
                document.querySelector('#reverseSyncBtn').disabled &&
                document.querySelector('#reverseSyncCompactBtn').disabled &&
                document.querySelectorAll('.pdf-page').length === 0 &&
                document.querySelectorAll('#pdfContainer canvas').length === 0;
        }""",
        timeout=int(timeout * 1000),
    )


def assert_editor_document_intact(page, host: HostClient, tab_id: str, opens_before: int) -> None:
    if "REMOTEMAINMARKER" not in page.locator(".cm-content").inner_text():
        raise AssertionError("editor buffer content was lost across remote lifecycle change")
    state = host.state()
    if len(state["documents"]["opens"]) != opens_before:
        raise AssertionError(
            f"document was reopened during lifecycle change: opens {len(state['documents']['opens'])} != {opens_before}"
        )
    tabs = state["documents"]["tabs"]
    if not any(tab.get("tabId") == tab_id and "REMOTEMAINMARKER" in (tab.get("hostText") or "") for tab in tabs):
        raise AssertionError("Orca document tab was lost across remote lifecycle change")


def wait_connected_editor(
    page, host: HostClient, since: int, workspace_id: str = WS_PRIMARY, timeout: float = 35.0
) -> dict:
    init = wait_editor_rpc(
        host,
        "texpane.editorInit",
        since,
        lambda entry: entry.get("ok")
        and isinstance(entry.get("outputSummary"), dict)
        and entry["outputSummary"].get("match") == "unique",
        timeout=timeout,
    )
    out = init["outputSummary"]
    if out.get("path") != "main.tex" or out.get("local") is not False or out.get("workspaceId") != workspace_id:
        raise AssertionError(f"unexpected connected editorInit output: {out}")
    return init


def run_flow(work: Path, project: Path, shots: Path, host: HostClient, server_info: dict, meta: dict) -> dict:
    MANAGED_TOKENS.clear()
    launch_url = server_info["launchUrl"]
    launch_token = server_info["token"]
    bridge_source = BRIDGE_HELPER.read_text(encoding="utf-8")
    flow = Flow(work, host, project, shots, bridge_source)
    summary: dict = {}

    with sync_playwright() as pw:
        launch_kwargs = {"headless": True, "args": ["--no-sandbox"]}
        chromium_override = os.environ.get("TEXPANE_CHROMIUM")
        if chromium_override:
            launch_kwargs["executable_path"] = chromium_override
        browser = pw.chromium.launch(**launch_kwargs)
        context = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
        try:
            # ---- 1. initial unavailable remote editor (listed workspace, disconnected) ----
            state0 = host.state()
            if len(state0["documents"]["opens"]) != 0:
                raise AssertionError("fresh host already opened documents")
            rpc_before_open = len(state0["rpc"])
            page, tab_id = flow.open_editor(context, "main", "main.tex")
            flow.wait_editor_loaded(page, "REMOTEMAINMARKER", timeout=25)
            initial_init = wait_editor_rpc(
                host,
                "texpane.editorInit",
                rpc_before_open,
                lambda entry: isinstance(entry.get("outputSummary"), dict)
                and entry["outputSummary"].get("match") == "unavailable",
                timeout=20,
            )
            initial_out = initial_init["outputSummary"]
            if initial_out.get("code") != "remote_not_connected" or initial_out.get("workspaceId") != WS_PRIMARY:
                raise AssertionError(f"initial remote editorInit unexpected: {initial_out}")
            if initial_out.get("local") is not False:
                raise AssertionError(f"initial remote editorInit should report local:false: {initial_out}")
            assert_disconnected_ui(page)
            assert_editor_document_intact(page, host, tab_id, 1)
            initial_fingerprint = (initial_init.get("inputSummary") or {}).get("fingerprint")
            if not initial_fingerprint:
                raise AssertionError("initial editorInit did not send a fingerprint")
            # The disconnected frame must not ask for project state or PDF bytes.
            editor_entries = editor_rpc_since(host, rpc_before_open)
            if any(entry["name"] in ("texpane.getState", "texpane.pdfChunk", "texpane.compile") for entry in editor_entries):
                raise AssertionError(f"disconnected editor made active project requests: {editor_entries}")
            for entry in editor_entries:
                inp = entry.get("inputSummary") or {}
                if inp.get("workspaceId") not in (None, WS_PRIMARY):
                    raise AssertionError(f"initial frame targeted another workspace: {inp}")
            summary["initial_unavailable"] = "ok"
            flow.shot(page, "remote-00-unavailable.png")

            # ---- 2. connect from the panel -> remoteChanged -> re-identify + preview ----
            rpc_before_connect = len(host.state()["rpc"])
            connected = panel_connect(host, WS_PRIMARY, expected_project=str(project))
            if launch_url and launch_url in json.dumps(connected):
                raise AssertionError("managedConnect status leaked the launch URL")
            if launch_token and launch_token in json.dumps(connected):
                raise AssertionError("managedConnect status leaked the launch token")
            wait_remote_post(host, WS_PRIMARY, True)
            connected_init = wait_connected_editor(page, host, rpc_before_connect)
            if (connected_init.get("inputSummary") or {}).get("fingerprint") != initial_fingerprint:
                raise AssertionError("reconnect did not re-identify with the current buffer fingerprint")
            assert_editor_document_intact(page, host, tab_id, 1)

            configured = host.rpc(
                "texpane.updateConfig",
                {
                    "workspaceId": WS_PRIMARY,
                    "generation": current_selection_generation(host, WS_PRIMARY),
                    "trusted": True,
                    "compileMode": "manual",
                    "engine": "pdflatex",
                    "main": "main.tex",
                },
            )
            if not configured.get("trusted") or configured.get("mainFile") != "main.tex":
                raise AssertionError(f"remote configuration failed: {configured.get('config')}")
            page.wait_for_function("() => !document.querySelector('#compileBtn').disabled", timeout=12000)

            rpc_before_compile = len(host.state()["rpc"])
            page.locator("#compileBtn").click(timeout=20000)
            wait_editor_rpc(
                host,
                "texpane.compile",
                rpc_before_compile,
                lambda entry: entry.get("ok") and (entry.get("inputSummary") or {}).get("origin") == "editor",
                timeout=20,
            )
            compiled = wait_compiled_state(host, WS_PRIMARY, previous_rev=None, timeout=90)
            rev = compiled["pdf"]["rev"]
            wait_chunks_complete(host, rev)
            flow.wait_preview_rendered(page, timeout=35)
            flow.wait_page_canvas_rendered(page, 1, timeout=20)
            page.wait_for_function(
                """() => {
                    const fallback = document.querySelector('#pdfFallback');
                    const state = document.querySelector('#buildState');
                    return !!fallback && fallback.hidden &&
                        !!state && state.dataset.state === 'success' &&
                        !document.querySelector('#forwardSyncBtn').disabled;
                }""",
                timeout=12000,
            )
            assert_editor_document_intact(page, host, tab_id, 1)
            summary["connect_preview"] = {"rev": rev, "pages": page.locator(".pdf-page").count()}
            flow.shot(page, "remote-01-connected-preview.png")

            # ---- 3. disconnect -> clear preview/in-flight state, keep editing/session ----
            rpc_before_disconnect = len(host.state()["rpc"])
            panel_disconnect(host, WS_PRIMARY)
            wait_remote_post(host, WS_PRIMARY, False)
            assert_disconnected_ui(page)
            assert_editor_document_intact(page, host, tab_id, 1)
            if page.locator("#pageIndicator").inner_text().strip() != "- / -":
                raise AssertionError(f"stale page indicator after disconnect: {page.locator('#pageIndicator').inner_text()!r}")
            # No location updates from the disconnected frame.
            page.wait_for_timeout(400)
            if editor_rpc_since(host, rpc_before_disconnect, "texpane.editorLocation"):
                raise AssertionError("disconnected editor reported a stale location")
            summary["disconnect_cleared"] = "ok"
            flow.shot(page, "remote-02-disconnected.png")

            # Losing both worker notifications must not strand an already-open editor.
            page.evaluate("() => { window.__dropWorkspaceEvents = true; }")
            rpc_before_reconnect = len(host.state()["rpc"])
            chunk_count_before = sum(1 for entry in host.state()["rpc"] if entry["name"] == "texpane.pdfChunk")
            panel_connect(host, WS_PRIMARY, expected_project=str(project))
            wait_remote_post(host, WS_PRIMARY, True)
            # The initial document lookup fails once, while the worker stays connected.
            # The editor must show the correct error and retry without a second SSH session.
            def fail_first_match(route):
                request = route.request.post_data_json
                if request["name"] != "texpane.editorInit":
                    route.continue_()
                    return
                route.fulfill(json={"ok": True, "output": {
                    "workspaceId": WS_PRIMARY, "local": False, "remoteConnected": True,
                    "match": "unavailable", "failedStep": "document", "code": "invalid_response",
                    "path": None, "selection": None, "mainFile": None, "workspace": None,
                    "pendingGoto": None, "ambiguous": []
                }})

            page.route("**/__orca/rpc", fail_first_match)
            page.evaluate("() => window.dispatchEvent(new Event('focus'))")
            page.wait_for_function("""() => document.querySelector('#pdfFallback').textContent
                .includes('Could not identify this document') &&
                document.querySelector('#buildState').dataset.state !== 'disconnected' &&
                document.querySelector('#bindBanner').hidden""", timeout=10000)
            page.unroute("**/__orca/rpc", fail_first_match)
            wait_connected_editor(page, host, rpc_before_reconnect)
            page.evaluate("() => { window.__dropWorkspaceEvents = false; }")
            summary["missed_connection_event"] = "ok"
            summary["connected_lookup_retry"] = "ok"
            flow.wait_preview_rendered(page, timeout=35)
            flow.wait_page_canvas_rendered(page, 1, timeout=20)
            wait_for(
                lambda: sum(1 for entry in host.state()["rpc"] if entry["name"] == "texpane.pdfChunk")
                > chunk_count_before,
                timeout=20,
                label="reconnect pdfChunk reload",
            )
            page.wait_for_function(
                """() => {
                    const state = document.querySelector('#buildState');
                    return !!state && state.dataset.state === 'success' &&
                        !document.querySelector('#compileBtn').disabled &&
                        !document.querySelector('#forwardSyncBtn').disabled &&
                        document.querySelector('#pdfFallback').hidden;
                }""",
                timeout=12000,
            )
            assert_editor_document_intact(page, host, tab_id, 1)
            summary["reconnect_preview"] = "ok"
            flow.shot(page, "remote-03-reconnected.png")

            # ---- 5. disconnect during an in-flight PDF load; late bytes must be ignored ----
            panel_disconnect(host, WS_PRIMARY)
            wait_remote_post(host, WS_PRIMARY, False)
            assert_disconnected_ui(page)
            host.control({"delayRpc": {"name": "texpane.pdfChunk", "ms": 1800, "count": 1}})
            rpc_before_race = len(host.state()["rpc"])
            panel_connect(host, WS_PRIMARY, expected_project=str(project))
            wait_remote_post(host, WS_PRIMARY, True)
            wait_for(
                lambda: any(
                    entry.get("name") == "texpane.pdfChunk" and entry.get("panelId") == "editor-frame"
                    for entry in host.state()["inFlightRpc"]
                ),
                timeout=20,
                label="in-flight pdfChunk during race",
            )
            panel_disconnect(host, WS_PRIMARY)
            wait_remote_post(host, WS_PRIMARY, False)
            assert_disconnected_ui(page)
            # Wait for the delayed chunk response to actually reach the frame.
            late_chunk = wait_editor_rpc(
                host,
                "texpane.pdfChunk",
                rpc_before_race,
                lambda entry: entry.get("ok") is True,
                timeout=15,
            )
            if not late_chunk:
                raise AssertionError("delayed pdfChunk never completed")
            page.wait_for_timeout(500)
            assert_disconnected_ui(page)
            assert_editor_document_intact(page, host, tab_id, 1)
            host.control({"delayRpc": None})
            summary["late_result_ignored"] = "ok"

            # ---- 6. remoteChanged during a pending editorInit is not lost ----
            rpc_before_ordering = len(host.state()["rpc"])
            host.control({"delayRpc": {"name": "texpane.editorInit", "ms": 2200, "count": 1}})
            order_page, order_tab = flow.open_editor(context, "ordering", "main.tex")
            wait_for(
                lambda: any(
                    entry.get("name") == "texpane.editorInit" and entry.get("panelId") == "editor-frame"
                    for entry in host.state()["inFlightRpc"]
                ),
                timeout=15,
                label="in-flight editorInit during ordering test",
            )
            # Connect while the unavailable editorInit response is still pending.
            panel_connect(host, WS_PRIMARY, expected_project=str(project))
            wait_remote_post(host, WS_PRIMARY, True)
            # The delayed unavailable response must be followed by a successful rebind.
            first_init = wait_editor_rpc(
                host,
                "texpane.editorInit",
                rpc_before_ordering,
                lambda entry: isinstance(entry.get("outputSummary"), dict)
                and entry["outputSummary"].get("match") == "unavailable",
                timeout=15,
            )
            if first_init["seq"] > 0:
                pass
            wait_connected_editor(order_page, host, rpc_before_ordering, timeout=35)
            flow.wait_editor_loaded(order_page, "REMOTEMAINMARKER", timeout=25)
            flow.wait_preview_rendered(order_page, timeout=35)
            assert_editor_document_intact(order_page, host, order_tab, 2)
            host.control({"delayRpc": None})
            summary["connect_during_init"] = "ok"
            flow.shot(order_page, "remote-04-connect-during-init.png")
            order_page.close()

            # ---- 7. isolation: focus switch, wrong-workspace event, hidden frame ----
            host.control({"focusedWorkspaceId": WS_SECONDARY})
            rpc_before_isolation = len(host.state()["rpc"])
            # A remoteChanged for the other same-name/same-content workspace must be ignored.
            host.control(
                {
                    "emit": {
                        "event": "texpane.remoteChanged",
                        "payload": {"workspaceId": WS_SECONDARY, "connected": True},
                    }
                }
            )
            page.wait_for_timeout(350)
            for entry in editor_rpc_since(host, rpc_before_isolation):
                inp = entry.get("inputSummary") or {}
                if inp.get("workspaceId") not in (None, WS_PRIMARY):
                    raise AssertionError(f"editor frame targeted another workspace after focus switch: {entry}")

            # Disconnect primary while secondary is focused, then force a manual refresh on the
            # unavailable frame. It must stay pinned to primary, never target focused secondary.
            panel_disconnect(host, WS_PRIMARY)
            wait_remote_post(host, WS_PRIMARY, False)
            assert_disconnected_ui(page)
            rpc_before_refresh = len(host.state()["rpc"])
            page.evaluate("() => document.querySelector('#refreshPdfBtn').click()")
            wait_editor_rpc(
                host,
                "texpane.editorInit",
                rpc_before_refresh,
                lambda entry: (entry.get("inputSummary") or {}).get("workspaceId") == WS_PRIMARY,
                timeout=15,
            )
            for entry in editor_rpc_since(host, rpc_before_refresh):
                inp = entry.get("inputSummary") or {}
                if inp.get("workspaceId") not in (None, WS_PRIMARY):
                    raise AssertionError(f"previously unbound frame targeted focused workspace: {entry}")
            assert_disconnected_ui(page)

            # Simulate the frame becoming hidden (background tab): the adapter checks
            # document.visibilityState before reporting locations or renewing state.
            page.evaluate(
                """() => {
                    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
                    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
                    document.dispatchEvent(new Event('visibilitychange'));
                }"""
            )
            if page.evaluate("() => document.visibilityState") != "hidden":
                raise AssertionError("failed to simulate hidden frame")
            rpc_before_hidden = len(host.state()["rpc"])
            panel_connect(host, WS_PRIMARY, expected_project=str(project))
            wait_remote_post(host, WS_PRIMARY, True)
            wait_connected_editor(page, host, rpc_before_hidden)
            hidden_state = host.rpc("texpane.getState", {"workspaceId": WS_PRIMARY})
            hidden_rev = hidden_state["pdf"]["rev"]
            wait_chunks_complete(host, hidden_rev)
            page.wait_for_timeout(500)
            for entry in editor_rpc_since(host, rpc_before_hidden):
                inp = entry.get("inputSummary") or {}
                if inp.get("workspaceId") not in (None, WS_PRIMARY):
                    raise AssertionError(f"hidden frame targeted focused workspace: {entry}")
            if editor_rpc_since(host, rpc_before_hidden, "texpane.editorLocation"):
                raise AssertionError("hidden frame reported an editor location")
            assert_editor_document_intact(page, host, tab_id, 2)
            page.evaluate(
                """() => {
                    delete document.visibilityState;
                    delete document.hidden;
                    document.dispatchEvent(new Event('visibilitychange'));
                }"""
            )
            if page.evaluate("() => document.visibilityState") != "visible":
                raise AssertionError("failed to restore visible frame")
            host.control({"focusedWorkspaceId": WS_PRIMARY})
            flow.wait_preview_rendered(page, timeout=35)
            summary["isolation_and_hidden"] = "ok"

            # ---- 8. host refuses cross-file editor.open -> useful fallback toast ----
            page.wait_for_timeout(200)
            # Bring the original frame back and ensure its preview is rendered.
            flow.wait_preview_rendered(page, timeout=35)
            state_now = host.rpc("texpane.getState", {"workspaceId": WS_PRIMARY})
            rev_now = state_now["pdf"]["rev"]
            pdf_path = work / f"remote-{rev_now}.pdf"
            pdf_path.write_bytes(host.assembled_pdf(rev_now))
            boxes = pdf_word_boxes(pdf_path, "REMOTETARGETMARKER")
            if len(boxes) != 1:
                raise AssertionError(f"expected one REMOTETARGETMARKER in PDF, got {boxes}")
            box = boxes[0]
            flow.wait_page_canvas_rendered(page, box["page"], timeout=20)
            fx = ((box["xMin"] + box["xMax"]) / 2.0) / box["width"]
            fy = ((box["yMin"] + box["yMax"]) / 2.0) / box["height"]
            click_x, click_y = flow.ensure_pdf_point_visible(page, box["page"], fx, fy)
            host.control({"refuseEditorOpen": True})
            rpc_before_reverse = len(host.state()["rpc"])
            page.mouse.dblclick(click_x, click_y)
            reverse_entry = wait_editor_rpc(
                host,
                "texpane.reverseSync",
                rpc_before_reverse,
                lambda entry: entry.get("ok")
                and isinstance(entry.get("outputSummary"), dict)
                and (entry["outputSummary"].get("target") or {}).get("file") == "sections/target.tex",
                timeout=20,
            )
            out = reverse_entry["outputSummary"]
            if out.get("opened") is not False or not out.get("error"):
                raise AssertionError(f"host refusal did not report opened:false with error: {out}")
            if (out.get("target") or {}).get("line") != meta["target_line"]:
                raise AssertionError(f"reverseSync target line unexpected: {out.get('target')}")
            expected_line = meta["target_line"]
            page.wait_for_function(
                """(line) => {
                    const toast = document.querySelector('#toast');
                    return !!toast && !toast.hidden &&
                        toast.textContent.includes('Could not open sections/target.tex') &&
                        toast.textContent.includes('Open it in Orca and use Go to source to reach line ' + line);
                }""",
                arg=expected_line,
                timeout=6000,
            )
            opens = host.state()["editorOpens"]
            if not opens or not opens[-1].get("refused") or opens[-1].get("path") != "sections/target.tex":
                raise AssertionError(f"editor.open refusal was not recorded as expected: {opens[-1:]}")
            assert_editor_document_intact(page, host, tab_id, 2)
            host.control({"refuseEditorOpen": False})
            summary["refused_cross_file_fallback"] = "ok"
            flow.shot(page, "remote-05-refused-cross-file.png")

            # ---- 9. unlisted workspace initial notice (exact id missing from workspace.list) ----
            panel_disconnect(host, WS_PRIMARY)
            wait_remote_post(host, WS_PRIMARY, False)
            host.control({"focusedWorkspaceId": WS_UNLISTED})
            opens_before_unlisted = len(host.state()["documents"]["opens"])
            rpc_before_unlisted = len(host.state()["rpc"])
            unlisted_page, unlisted_tab = flow.open_editor(context, "unlisted", "main.tex")
            flow.wait_editor_loaded(unlisted_page, "REMOTEMAINMARKER", timeout=25)
            unlisted_init = wait_editor_rpc(
                host,
                "texpane.editorInit",
                rpc_before_unlisted,
                lambda entry: isinstance(entry.get("outputSummary"), dict)
                and entry["outputSummary"].get("match") == "unavailable",
                timeout=20,
            )
            unlisted_out = unlisted_init["outputSummary"]
            if (
                unlisted_out.get("code") != "workspace_unlisted"
                or unlisted_out.get("workspaceId") != WS_UNLISTED
                or unlisted_out.get("local") is not False
            ):
                raise AssertionError(f"unlisted editorInit unexpected: {unlisted_out}")
            assert_disconnected_ui(unlisted_page)
            assert_editor_document_intact(unlisted_page, host, unlisted_tab, opens_before_unlisted + 1)
            flow.shot(unlisted_page, "remote-06-unlisted-initial.png")

            status_unlisted = panel_status(host, None)
            if (
                status_unlisted.get("target") != "remote"
                or not status_unlisted.get("canConnect")
                or not status_unlisted.get("targetToken")
                or "needsRoot" in status_unlisted
            ):
                raise AssertionError(f"unlisted remoteStatus unexpected: {status_unlisted}")
            panel_connect(host, None, expect_choice=True, expected_project=str(project))
            wait_remote_post(host, WS_UNLISTED, True)
            wait_connected_editor(
                unlisted_page, host, rpc_before_unlisted, workspace_id=WS_UNLISTED, timeout=35
            )
            flow.wait_preview_rendered(unlisted_page, timeout=35)
            flow.wait_page_canvas_rendered(unlisted_page, 1, timeout=20)
            assert_editor_document_intact(unlisted_page, host, unlisted_tab, opens_before_unlisted + 1)
            panel_disconnect(host, None)
            wait_remote_post(host, WS_UNLISTED, False)
            assert_disconnected_ui(unlisted_page)
            host.control({"focusedWorkspaceId": WS_PRIMARY})
            summary["unlisted_initial_notice"] = "ok"
            flow.shot(unlisted_page, "remote-07-unlisted-connected.png")

            if flow.page_errors:
                raise AssertionError(f"page errors: {flow.page_errors}")
            if flow.unexpected_requests:
                raise AssertionError(f"unexpected requests: {flow.unexpected_requests}")
            if flow.console_errors:
                raise AssertionError(f"console errors: {flow.console_errors}")
            host_state = host.state()
            if host_state["violations"]:
                raise AssertionError(f"bridge violations: {host_state['violations']}")
            if host_state["limits"]["maxRequestBytes"] > 64 * 1024:
                raise AssertionError(f"request budget exceeded: {host_state['limits']}")
            if host_state["limits"]["maxResponseBytes"] > 1024 * 1024:
                raise AssertionError(f"response budget exceeded: {host_state['limits']}")
            if any(entry.get("name") == "texpane.remoteConnect" for entry in host_state["rpc"]):
                raise AssertionError("obsolete remoteConnect request was recorded")
            trace_text = json.dumps(host_state)
            for token in MANAGED_TOKENS:
                if token in trace_text:
                    raise AssertionError("managed connection token leaked into host trace/state")
            if not any(
                entry.get("name") in ("texpane.managedDiscover", "texpane.managedConnect", "texpane.remoteDisconnect")
                and "[redacted]" in json.dumps(entry.get("inputSummary"))
                for entry in host_state["rpc"]
            ):
                raise AssertionError("managed connection token redaction missing from host traces")
            summary["managed"] = {
                "discover": sum(
                    1 for entry in host_state["rpc"] if entry.get("name") == "texpane.managedDiscover"
                ),
                "connect": sum(
                    1 for entry in host_state["rpc"] if entry.get("name") == "texpane.managedConnect"
                ),
            }
            summary["limits"] = host_state["limits"]
            summary["rpcCount"] = len(host_state["rpc"])
            summary["documentOpens"] = len(host_state["documents"]["opens"])
            summary["posts"] = [
                post["payloadSummary"] for post in host_state["posts"] if post.get("event") == "texpane.remoteChanged"
            ]
            return summary
        finally:
            context.close()
            browser.close()


def main() -> int:
    work = Path(tempfile.mkdtemp(prefix="texpane-remote-flow-")).resolve()
    shots = work / "shots"
    shots.mkdir(parents=True, exist_ok=True)
    project = work / "project"
    project.mkdir()
    host_state_dir = work / "host-state"
    server_state_dir = work / "server-state"
    host_log = work / "host.log"
    server_log = work / "server.log"
    log(f"WORK_DIR {work}")

    missing = [
        str(path)
        for path in (WORKER, EDITOR_DIR / "index.html", SERVER, HOST_HELPER, BRIDGE_HELPER)
        if not path.exists()
    ]
    if missing:
        print("FAILURE_EVIDENCE " + json.dumps({"missing_files": missing, "work_dir": str(work)}, indent=2))
        return 1

    meta = build_fixture(project)
    node = find_node()
    server_proc = None
    server_stderr = None
    host_proc = None
    host_log_file = None
    secrets: list[str] = []
    host: HostClient | None = None
    doubles_temp: tempfile.TemporaryDirectory[str] | None = None
    launch_json: Path | None = None
    try:
        server_proc, server_stderr, server_info = start_server(node, project, server_state_dir, server_log)
        launch_url = server_info["launchUrl"]
        secrets = [launch_url, server_info["token"]]
        bin_dir = work / "managed-bin"
        doubles_temp = tempfile.TemporaryDirectory(prefix="texpane-managed-doubles-")
        launch_json = Path(doubles_temp.name) / "launch.json"
        write_managed_doubles(bin_dir, launch_json, project, server_info)
        host_proc, host_log_file, host = start_host(
            node, project, host_state_dir, host_log, bin_dir
        )
        log("HOST_READY")
        result = run_flow(work, project, shots, host, server_info, meta)
        # Verify no secret was recorded in host traces or evidence-producing state.
        state_text = json.dumps(host.state())
        for secret in secrets:
            if secret and secret in state_text:
                raise AssertionError("launch secret leaked into host trace/state")
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except Exception as exc:
        print(f"FAIL {type(exc).__name__}: {redact(str(exc), secrets)}")
        try:
            if host is not None:
                st = host.state()
                summary = {
                    "handlers": st.get("handlers"),
                    "violations": st.get("violations"),
                    "work_dir": str(work),
                    "host_log_tail": redact(
                        host_log.read_text(encoding="utf-8", errors="ignore")[-1200:], secrets
                    ),
                    "server_log_tail": redact(
                        server_log.read_text(encoding="utf-8", errors="ignore")[-800:], secrets
                    ),
                }
                print("FAILURE_SUMMARY " + redact(json.dumps(summary, ensure_ascii=False, indent=2), secrets))
        except Exception:
            pass
        return 1
    finally:
        for proc in (host_proc, server_proc):
            if proc is None:
                continue
            try:
                proc.send_signal(signal.SIGTERM)
                proc.wait(timeout=10)
            except Exception:
                try:
                    proc.kill()
                    proc.wait(timeout=5)
                except Exception:
                    pass
        for file_obj in (host_log_file, server_stderr):
            try:
                if file_obj is not None:
                    file_obj.close()
            except Exception:
                pass
        try:
            if launch_json is not None:
                launch_json.unlink(missing_ok=True)
        except Exception:
            pass
        try:
            if doubles_temp is not None:
                doubles_temp.cleanup()
        except Exception:
            pass


if __name__ == "__main__":
    sys.exit(main())
