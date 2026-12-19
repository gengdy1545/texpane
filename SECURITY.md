# Security

## Reporting a vulnerability

Use private vulnerability reporting on GitHub if available. Otherwise contact the maintainer privately before sending details. Do not include private projects, credentials, launch URLs or unredacted build logs in public issues.

## Trust boundaries

Orca loads TeXPane as a trusted worker, which can run Node.js code as the current user. Review the source and directory before granting approval. An approved development directory can change without another prompt.

- `workspace:read` exposes project, workspace, path, terminal and status information. TeXPane identifies the local workspace and binds the active document.
- `workspace:write` permits opening files, managing workspaces, focusing terminals and running built-in commands. TeXPane uses the host's file-opening API for cross-file navigation.
- Project compilation is separately disabled by default. TeX runs with shell escape and latexmk startup files disabled. These flags do not isolate untrusted TeX. Trust only projects and state directories you control.

The browser server binds to loopback. Its launch URL contains a reusable process secret in the fragment. The page exchanges it for an HttpOnly session cookie and clears the fragment. Logging out invalidates the session. Restart the service to rotate the launch token. Keep the full URL and JSON startup output private.

Use the [same-port loopback tunnel](docs/user-guide.md#remote-projects) for remote work. Do not expose the service on all interfaces or disable origin and host checks.

The staged plugin carries third-party notices and licenses for bundled code, CMaps and fonts. Review the CSP checks when changing PDF.js.
