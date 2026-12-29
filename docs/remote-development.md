# Remote workspaces

The Orca plugin connects an Orca Desktop workspace to a project on another machine through managed SSH. For VS Code Remote SSH workspaces see [VS Code](vscode.md).

## Prerequisites

**On the computer running Orca**

- Orca Desktop 1.4.313 or later with its matching Orca CLI. TeXPane reads Orca host, environment and worktree metadata through the CLI. Orca must recognize the workspace's paired environment as an SSH deployment and report the workspace's exact worktree path. If Orca cannot identify the workspace host, the panel asks you to choose an available SSH environment. If the workspace association is missing, duplicated, stale or incomplete, TeXPane refuses the managed connection instead of guessing.
- The TeXPane plugin.
- An OpenSSH client and an explicit `Host` entry in your OpenSSH configuration for the project host. The Orca SSH target name must match that `Host` entry; a `HostName` inside the entry may be the same or a different host name. Configure the entry outside TeXPane; TeXPane uses only the verified Orca SSH target name as the destination and does not guess one. The host must authenticate non-interactively, for example with a key available to your local agent, and its host key must already be trusted in `known_hosts`. The effective configuration must not enable port forwarding or other unsafe SSH options. TeXPane checks the effective configuration with `ssh -G` before connecting.
- You can open a paired workspace directly. No local project or desktop TeX installation is required.

**On the project host**

- A paired Orca Linux environment and worktree holding the project.
- A TeX distribution with `latexmk`, `synctex` and at least one of `pdflatex`, `xelatex` or `lualatex`, plus the classes, fonts and bibliography tools used by the project.
- Node.js 22 or newer. A compatible `node` on the SSH session's `PATH` takes precedence. To check the version visible to SSH, run `ssh your-host 'command -v node && node --version'` from the desktop.
- POSIX `sh` and standard utilities including `mktemp`, `mkfifo` and one of `sha256sum`, `shasum` or `openssl`.
- The project host needs no separate installation of Orca Desktop or TeXPane.

If the SSH session cannot find a compatible Node.js, TeXPane checks Orca’s pinned Node.js 24 runtime on Linux x64 and arm64. Orca’s runtime subdirectories can have mode `775` when the SSH user owns `~/.orca-remote` and its mode is `700`. TeXPane still verifies the executable’s permissions, size and SHA-256 digest. If that runtime is absent, it checks `~/.local/bin/node`, `~/.local/node24/bin/node`, `~/.local/node22/bin/node` and the eight newest version directories under `~/.nvm/versions/node/`. These user installations must be owned by the SSH user, with no symlinks or group or other write access from the home directory to the executable. TeXPane never loads shell profiles or installs software. A failed Orca runtime check stops discovery.

## Connect

1. Open the remote workspace in Orca and open the TeXPane panel. The panel reads Orca metadata for the remote workspace automatically. Opening the workspace or panel does not start OpenSSH or a temporary service.
2. If Orca identifies the workspace host, the panel shows the verified environment and **Connect** directly. Otherwise choose an **Environment** when prompted, even if the list has one entry. The **Environment** selector appears only when Orca cannot attribute the workspace host, and TeXPane queries only the environment you choose.
3. Review the verified environment and click **Connect**. TeXPane checks the effective OpenSSH configuration with `ssh -G` and refuses an invalid or unsafe configuration. It starts a temporary matching TeXPane service on the project host with a same-port loopback tunnel and verifies the connection and exact workspace root before using the workspace. OpenSSH verifies the host key against your `known_hosts`; an unknown or changed host key fails instead of prompting.
4. After the panel shows the connected environment, choose a project inside the workspace (see [Choose a project](user-guide.md#choose-a-project)). Check the main file, engine and outline. Compilation is still disabled. Enable compilation separately only for projects you trust. Use **Disconnect** to end the session.

No global installation is performed on either machine. TeXPane does not install a persistent service or packages or change shell configuration. The temporary service token is kept only for the live connection and is never saved in settings or shown to the panel.

## After connection

You can open a `.tex` tab before connecting. The editor matches it against the selected project when the connection is ready. If the match fails, check the project, save the file and refresh the preview. A document lookup failure does not require a new SSH connection.

![TeXPane panel in Orca showing a connected remote environment with main file, engine, compile timing and outline](images/remote-panel-zh.png)

TeXPane scans only inside the connected workspace root for nested LaTeX projects. Choose a project inside the workspace when the panel offers one; see [Choose a project](user-guide.md#choose-a-project). Selecting a project switches the main file, outline, diagnostics, word count and compilation settings to that project. It does not trust the project or enable compilation.

Orca owns the open document and saves. TeXPane does not write remote files directly. The temporary server observes files saved on the project host and updates the project state. In the editor and panel, use the same compile controls, **Word count**, **Refresh** and settings controls as for a local project. The preview loads the PDF from the connected project. SyncTeX works in both directions.

When a jump targets another `.tex` file, TeXPane asks Orca to open that file and queues the jump for the new editor tab. If Orca does not open the file in TeXPane, open the target file in the workspace manually. TeXPane consumes the queued jump when the editor attaches. In the editor, the reverse-sync fallback also lets you open the target in Orca and use **Go to source** to reach the line.

Compilation is disabled for each remote project by default. Connecting does not trust the project or enable compilation. In the sidebar, turn on **Enable compilation** only for projects you trust. TeX runs on the project host through `latexmk` with SyncTeX enabled, shell escape disabled and startup files ignored. These flags do not sandbox untrusted TeX, which can still read local files on the project host.

## Disconnect, state and reconnect

Switching sidebars or windows keeps the SSH session open. If you switch workspaces, TeXPane follows Orca. Return to the original workspace to resume the selected project, its PDF and its compilation settings. TeXPane checks the workspace identity before reusing the connection. The status bar shows the number of live SSH sessions, including background sessions.

Background connections stay open without an idle timeout while the plugin runs. At eight remote connections, disconnect one before starting another. Removing a workspace from Orca closes its session. A trusted project can still compile in the background when automatic compilation is enabled.

Click **Disconnect** to stop the temporary service and close the tunnel immediately. Closing the session removes its private settings and build output. Source files stay on the host. The next time you click **Connect**, TeXPane starts a fresh session with compilation disabled for every project.

## Recover from connection problems

Click the information icon beside a Node.js error to see the troubleshooting steps.

| Symptom | What to check |
| --- | --- |
| **Managed SSH is not available for this workspace on this host.** | Open a remote Orca worktree on a paired Linux environment. Local projects use local compilation. |
| **No matching remote environment was found for this workspace.** | Use a current Orca Desktop and matching CLI, and confirm that the environment is paired through an SSH deployment that Orca reports. Reopen the workspace from that environment. If prompted, choose an **Environment**; TeXPane queries only the environment you choose. |
| **The SSH configuration for this environment is not valid. Check it and try again.** | Check that the Orca SSH target name matches an explicit `Host` entry in your OpenSSH configuration, without wildcard patterns, forwards or unsafe options. See [Prerequisites](#prerequisites), then click **Connect** again. |
| Host key verification fails, or SSH cannot authenticate. | Connect with OpenSSH once to verify and trust the host key in `known_hosts`. Confirm that the `Host` entry for the Orca SSH target resolves to the project host and authenticates without a password or passphrase prompt. TeXPane uses batch mode and strict host key checking, so it never prompts for a host key or password. |
| **Node.js was not found.** | Install Node.js 22 or newer on the project host or make the existing installation visible to noninteractive SSH sessions. |
| **The remote Node.js version is too old.** | Upgrade the host runtime or put a compatible `node` first on the SSH session's `PATH`. |
| **Remote Node.js verification failed.** | Check ownership and permissions, repair the runtime installation or provide a trusted Node.js 22+ on the SSH session's `PATH`. |
| **The remote service is serving a different project. Try again.** or **The workspace changed before the connection completed. Try again.** | Make sure the Orca worktree record and the directory on the project host are the same exact workspace root. Reopen or refresh the workspace if Orca's record changed. Keep the workspace focused while connecting, then try again. |
| **Could not open the SSH connection to the remote host.**, **Could not start the TeXPane service on the remote host.** or **The managed SSH connection timed out. Try again.** | Check that the Orca SSH target reaches the host, the host key is trusted, the OpenSSH configuration is safe and Node.js is available. Retry. Each attempt starts a new temporary service on a new random port. |
| **Could not load project.** | Click **Reload project** to retry the read over the existing connection. If Orca is still opening the workspace, wait for it to finish first. |
| **Reconnecting…** | TeXPane retries the event stream while the SSH session is alive. If the tunnel or service exits, check the host and click **Connect** to start a new session. |
| **Connection cancelled.** | Click **Retry** to check the environment again. If the environment picker is still visible, you can select another entry. Review the target and click **Connect** to confirm the new attempt. |
| **The remote service is not TeXPane.**, **The remote TeXPane version does not match this plugin.** or **The remote TeXPane service rejected this connection. Try again.** | Use the matching plugin and remote service versions. Click **Disconnect** if needed, then **Connect** again to start a fresh temporary service. |
| Compilation is disabled, or enabling compilation is requested first. | Enable compilation in the sidebar for a trusted remote project. Check that TeX tools are installed on the project host. Managed sessions return to disabled after reconnect. |

For SSH diagnostics, run `ssh -v -T -o BatchMode=yes -o StrictHostKeyChecking=yes your-host true` with the approved alias. This checks SSH login only. TeXPane also checks that the forwarded service can answer a fresh challenge before sending credentials. A port conflict or an unrelated listener can prevent that check from succeeding. Retry to request a new port. Redact account details, paths and host names before sharing diagnostic output.

## Limits

- Managed SSH starts one temporary server per connected workspace. Use separate connections for separate workspace roots.
- The service listens on loopback only and speaks HTTP. Use the SSH tunnel for remote access. There is no TLS or multi-user authentication.
- The plugin and its embedded server use the same version and must connect to the exact workspace root.
- Editable files are limited to 5 MiB and each PDF preview read to 384 KiB.
- TeXPane keeps at most eight remote connections and four pending connection attempts. Disconnect unused remote workspaces.
- Managed SSH requires a paired Orca Linux worktree and an explicit OpenSSH `Host` entry matching the verified Orca SSH target name. The pinned Orca-managed Node.js fallback is available only on Linux x64 and arm64. No software is downloaded or installed.

## Security

TeXPane keeps the temporary service token in memory. Opening a remote workspace or panel reads Orca metadata only and starts no OpenSSH session. The **Environment** selector appears only when Orca cannot attribute the workspace host. OpenSSH starts only after you click **Connect**. The SSH destination is the verified Orca SSH target name; TeXPane does not guess a destination. Before connecting, TeXPane checks the effective SSH configuration and refuses an invalid or unsafe configuration (see [Prerequisites](#prerequisites)). OpenSSH runs with batch mode, strict host key checking and no agent or X11 forwarding, TTY, remote command or connection multiplexing. The launcher verifies the embedded server payload's SHA-256 before running it, starts the service for the exact workspace root, uses a private temporary runtime directory and removes it on disconnect or failure. TeXPane does not install software globally or persist secrets.

TeX runs on the project host with shell escape disabled and `latexmk` startup files ignored. These flags do not sandbox untrusted TeX. Review [security](../SECURITY.md) before enabling compilation.

See [development](development.md) for local packaging and remote checks. The [Orca guide](user-guide.md) covers editor and PDF controls.
