# Browser workspace

The standalone server and browser workspace are an independent TeXPane distribution for editing and compiling a LaTeX project in a web browser. They need no Orca or VS Code installation. The Orca plugin does not connect to this server, and Orca remote workspaces use only [managed SSH](remote-development.md). Use [VS Code](vscode.md) for a native editor integration.

## Requirements

On the project host, install Node.js 24 or newer and a TeX distribution with `latexmk`, `synctex` and at least one of `pdflatex`, `xelatex` or `lualatex`. Install any classes, fonts and bibliography tools the project needs. You also need `unzip` to extract the server archive.

On the computer where you use the browser, you need only a current web browser. For access from another computer, you also need an OpenSSH client with the host key verified. Node.js and TeX are not needed on that computer.

## Install the server

To try 0.2.0 from a source checkout, run these commands at the repository root on the project host.

```sh
npm ci
npm run build
npm start -- --project /absolute/path/to/project --port 43127
```

Open the printed URL as described under [Open the browser workspace](#open-the-browser-workspace).

If you have a candidate build, put `texpane-0.2.0-server.zip` and `SHA256SUMS` in the same directory. Verify only the server archive entry. The command fails if the entry is missing or the digest does not match.

```sh
# Linux
line="$(grep '  texpane-0\.2\.0-server\.zip$' SHA256SUMS)" && test -n "$line" && printf '%s\n' "$line" | sha256sum -c -
# macOS
line="$(grep '  texpane-0\.2\.0-server\.zip$' SHA256SUMS)" && test -n "$line" && printf '%s\n' "$line" | shasum -a 256 -c -
```

Extract the archive into a directory you control.

```sh
unzip texpane-0.2.0-server.zip -d texpane-0.2.0
```

The archive contains `server/texpane-server.mjs` and the built `web/` sibling with offline assets. TeXPane does not install or manage a background service. Keep the extracted archive for later sessions.

## Start the server

Run the bundled server from any working directory with an absolute project path and an explicit loopback port.

```sh
node texpane-0.2.0/server/texpane-server.mjs \
  --project /absolute/path/to/project \
  --port 43127
```

The server prints the project root, state directory and a complete launch URL.

```text
TeXPane is running
Project /absolute/path/to/project
State directory /home/user/.texpane/browser
Open http://127.0.0.1:43127/#token=...
Press Ctrl+C to stop.
```

The service binds loopback only and serves one project per process. If the port is already in use, choose another free port and use it for both the server and the SSH tunnel below. Keep the terminal open while you work.

The server accepts the following options.

| Option | Purpose |
| --- | --- |
| `--project <directory>` | Project root to serve. Required. |
| `--port <port>` | Loopback port. The default `0` selects a free port automatically. |
| `--state-dir <path>` | Settings, build output and logs. The default is `~/.texpane/browser`. |
| `--no-watch` | Disable file watching. |
| `--json` | Print startup data including the token for automation. Keep the output private. |

Keep the state directory outside the project and private. The state directory persists across restarts until you remove it. The new default keeps browser settings separate from Orca. If you used the old shared default, choose your settings and enable compilation again for trusted projects.

## Open the browser workspace

On the project host, open the printed launch URL directly in a browser. The page exchanges the fragment token for an HttpOnly session cookie and clears the fragment from the address bar. Keep the full URL and token private.

In **Build settings**, choose the main document and engine, then turn on **Enable compilation** only for a trusted project. Changing the main document sets the build target and leaves your current file and draft in place. The browser workspace provides the source editor, PDF preview, **Compile**, **Stop**, **Refresh** and **Save** controls. It saves source files through the server API. If a file changed on disk, review the conflict notice and choose **Reload from disk** or **Overwrite disk copy**. Use **Go to PDF →** and double-click PDF text to move between source and PDF.

## Use from another computer over SSH

Keep the server on loopback on the project host. From the computer with the browser, open a same-port loopback tunnel to the project host.

```sh
ssh -N -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:43127:127.0.0.1:43127 project-host
```

The local and remote port numbers must match because the server checks the HTTP `Host` header against its own loopback port. `ExitOnForwardFailure=yes` makes SSH fail if the local port cannot be bound. Keep the SSH session open while you work and verify the host key as usual. Then open the complete launch URL in your local browser, for example `http://127.0.0.1:43127/#token=...`.

Do not expose the TeXPane port on a public interface or through a reverse proxy. Do not disable the server's Host or Origin checks.

## Security

Treat a launch URL as a password. Its token grants access to the service until the server stops. Restarting the server rotates the token and invalidates existing launch URLs and browser sessions. To continue after a restart, open the new launch URL printed by the server.

The server speaks HTTP on loopback only. It has no TLS and no multi-user authentication. Use the SSH tunnel above for access from another computer. Keep launch URLs, tokens, startup JSON output, private projects and unredacted logs out of public issues.

The state directory contains settings, build output and logs. Keep it private and outside the project. Review [the trust model](../SECURITY.md) before enabling compilation. TeX runs with shell escape disabled and `latexmk` startup files ignored. These flags do not sandbox untrusted TeX, which can still read files available to the project host user.

## Troubleshooting

If a save conflicts with another editor, copy your draft somewhere safe before reloading. A concurrent write during replacement can leave a hidden file ending in `.tmp.previous` beside the source. Compare it with the current file before retrying.

| Message or symptom | What to check |
| --- | --- |
| `Startup failed.` | Check that Node.js is version 24 or newer, the project path exists, the port is free and the state directory is writable. |
| `Node.js` fails to start or reports an old version | Install Node.js 24 or newer on the project host and check `node --version`. |
| Missing page or `Run npm run build to build the TeXPane web app.` | Extract the whole server archive again so `web/` is a sibling of `server/`. Do not run a partial copy. |
| The browser cannot reach the server from another computer | Check that the server is running, the SSH tunnel is open and the local and remote port numbers match the server's printed port. Use `ExitOnForwardFailure=yes` and check that SSH reported no forwarding error. |
| `Invalid Host header.` or `Invalid origin.` | Open the loopback launch URL through the same port and tunnel. Do not change the Host header, expose the service on another interface or disable the server checks. |
| The page signs out after a server restart | Restarting rotates the token. Copy the new launch URL printed by the restarted server and open it in the browser. |
| Compilation is disabled or the main document is missing | Open **Build settings**, choose the main document and turn on **Enable compilation** for a trusted project. Check that TeX tools are installed on the project host. |
| `Save conflict` or `Save failed` | Review the conflict notice and choose **Reload from disk** or **Overwrite disk copy**. Check that the file is smaller than 5 MiB and the project directory is writable. |

## Limits

- One server process serves one project root. Use separate processes and ports for multiple projects.
- The service listens on loopback only and speaks HTTP. There is no TLS or multi-user authentication.
- JSON request bodies are limited to 6 MiB, editable files to 5 MiB, PDF range reads to 384 KiB and `.tex` fingerprint lookup to 64 candidates.
- The server's state directory persists settings, build output and logs until you remove it.

## Shutdown

Stop the server with Ctrl+C or `SIGTERM` in the terminal where it runs. It closes active connections and stops serving. Stop the SSH tunnel with Ctrl+C as well. Remove the state directory separately if you no longer need its settings and build output.

[Getting started](getting-started.md) · [User guide](user-guide.md) · [Configuration](configuration.md) · [Remote workspaces](remote-development.md) · [Security](../SECURITY.md)
