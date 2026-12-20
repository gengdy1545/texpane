# Security

## Reporting a vulnerability

Use private vulnerability reporting on GitHub if available. Otherwise contact the maintainer privately before sending details. Do not include private projects, credentials, standalone server launch URLs or unredacted build logs in public issues.

## Trust boundaries

Orca loads TeXPane as a trusted worker, which can run Node.js code as the current user. Review the source and directory before granting approval. An approved development directory can change without another prompt.

- `workspace:read` exposes project, workspace, path, terminal and status information. TeXPane identifies the active workspace and binds the active document.
- `workspace:write` permits opening files, managing workspaces, focusing terminals and running built-in commands. TeXPane uses the host's file-opening API for cross-file navigation.
- Compilation is separately disabled by default for each local or remote project. TeX runs with shell escape and latexmk startup files disabled. These flags do not isolate untrusted TeX. Trust only projects and state directories you control.

## Managed SSH remote workspaces

Managed SSH is the only remote connection flow in the Orca plugin. It connects a paired Orca Linux worktree. Opening a workspace or panel does not start OpenSSH. The panel reads allowlisted Orca CLI metadata (`host list`, `environment list`, `worktree list`) without a shell, bounded by timeout and output size, with Orca routing environment variables removed. It does not read project content. If Orca cannot identify the workspace host, the user chooses an **Environment** from the available SSH environments, and TeXPane queries only that environment; the **Environment** selector appears only in that case. Panel target, candidate and choice tokens are opaque per-panel nonces scoped to the authenticated panel and exact workspace. They are not service credentials and do not expose workspace or environment identifiers, endpoints or authentication details. The panel shows the safe environment display label.

TeXPane starts its OpenSSH sessions and temporary service only after you review the verified environment and click **Connect**. The SSH destination is the verified Orca SSH target name. It must match an explicit literal `Host` entry in your OpenSSH configuration; a `HostName` inside that entry may be the same or a different host name. TeXPane does not guess a destination, and the entry is configured outside the plugin. Before launching anything, the worker checks the effective configuration with `ssh -G` and refuses a destination without a matching literal `Host` entry, configured forwards (`LocalForward`, `RemoteForward`, `DynamicForward`) and unsafe forwarding, agent, X11, TTY, remote-command or multiplexing options.

OpenSSH runs with `BatchMode=yes`, `StrictHostKeyChecking=yes`, `ForwardAgent=no`, `ForwardX11=no` and `ExitOnForwardFailure=yes`, so it uses your existing trusted host key and non-interactive authentication. It does not prompt for host keys or passwords, forward an agent or X11, allocate a TTY, run a remote command from your configuration or use connection multiplexing. The loopback tunnel uses `GatewayPorts=no` and a same-port forward to the temporary service.

The plugin embeds the managed launcher source and a matching server payload from the same checkout, with SHA-256 digests checked at build and launch time. Over SSH, the worker sends the payload to the launcher on stdin. The launcher runs as the SSH user without elevation, verifies the payload SHA-256, writes it into a fresh private runtime directory outside the project and starts the server in workspace mode (`--workspace` with `--project` set to the workspace root) on a random loopback port with an ephemeral state directory. The worker verifies that the service reports the exact workspace root before routing requests. Startup data, including the temporary token, is written once to private stdout and parsed in worker memory. The token is never placed in arguments, environment variables, logs or regular files and is never shown to the panel.

Switching sidebars or workspaces leaves the SSH session and its compilation consent active. Use **Disconnect** to end it immediately. Background connections have no idle timeout. At the eight-session limit, disconnect a session before opening another. A trusted project with automatic compilation enabled can still build after a file change in the background. Removing the workspace, a verified identity change or an SSH exit ends the session. Shutdown closes the tunnel and removes the temporary service, settings and build output. No package, service or shell configuration is installed or changed on either machine, and no tokens or connection endpoints are saved. Each new managed session starts fresh state, rediscovers projects inside the workspace and has compilation disabled. Connecting and selecting a project do not trust the project or enable compilation.

## Standalone server and browser workspace

The standalone server and browser workspace ship separately from the Orca plugin and the VS Code extension. The server binds to loopback. Its launch URL contains a reusable process secret in the fragment. The browser page exchanges it for an HttpOnly session cookie and clears the fragment. Restarting the server rotates the launch token and invalidates existing browser sessions. Keep the full URL, token and JSON startup output private.

The browser workspace uses the server API directly and can save source files through the server. The server's state directory persists settings, build output and logs on the project host until you remove it. Keep it private and outside the project. Opening the workspace does not trust the project or enable compilation.

Use the [same-port loopback tunnel](docs/browser-workspace.md#use-from-another-computer-over-ssh) for remote browser access. Do not expose the service on all interfaces, bypass its Host and Origin checks, or forward it to a public address or through a reverse proxy.

## VS Code extension

The VS Code extension runs in the workspace extension host with the current user's permissions, locally or on a Remote SSH project host. It can read project files, store settings, consent and builds in extension host storage outside the project tree, and run TeX tools only after explicit compilation consent. VS Code disables TeXPane in Restricted Mode (`untrustedWorkspaces.supported: false`). The workspace must be trusted before use. Trusting the workspace does not enable compilation. Each project remains disabled until the user confirms the compilation prompt, and consent is stored per workspace host and canonical project root. Virtual workspaces are not supported.

In a Remote SSH window, the extension uses VS Code's own remote connection and workspace extension host. It does not use the standalone TeXPane server or a separate SSH tunnel. TeX runs on the project host through `latexmk` with shell escape and latexmk startup files disabled. These flags do not sandbox untrusted TeX.

The preview webview uses a strict Content Security Policy with no network connections, inline scripts, workers, frames or objects. It loads only the bundled `preview.js` and `preview.css` with a per-load nonce. Project state messages carry no file paths. PDF bytes stream in bounded 256 KiB chunks up to 256 MiB and are pinned to a revision. PDF.js is bundled with its CMaps and standard fonts, with dynamic compilation and feature probes disabled for the webview CSP.

The VS Code extension package is built from an explicit allowlist and excludes raw sources, node_modules and source maps. Verify the VSIX against `SHA256SUMS` before installing. Each release tag contains only the Orca plugin distribution tree. The VSIX is a separate release asset. Marketplace publication is a separate gate and is not performed by the release workflow.

The plugin, server and VS Code extension packages carry third-party notices and licenses for bundled code, CMaps and fonts. Review the CSP checks when changing PDF.js.
