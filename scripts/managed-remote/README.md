# Managed remote launcher

The remote side of the TeXPane managed SSH connection. `launcher.sh` is a POSIX `sh` script that runs on the project host. It reads the matching server bundle from stdin, verifies its SHA-256, starts the server outside the project in a private temporary runtime directory, prints one private startup JSON line, and removes all runtime files when the SSH session ends.

## Files

- `launcher.sh` — POSIX `sh` script executed on the project host.
- `remote-command.mjs` — bundle-safe production helpers that use only in-memory values and `node:crypto`. They use no `import.meta.url`, `fs`, `node:child_process` or shell tools. Production bundles this module into the plugin worker.
- `remote-command.d.mts` — TypeScript declarations for `remote-command.mjs`.

## Production integration

`scripts/package-plugin.mjs` builds the server bundle for managed SSH from the checked-in sources with `serverBuildOptions()` and embeds the `launcher.sh` source, the server bytes and both SHA-256 digests into the worker. At runtime `plugin/src/managed-assets.ts` verifies the embedded assets and `plugin/src/managed-connection.ts` calls `createManagedRemoteLaunchPlan()`.

```js
const { command, stdin } = createManagedRemoteLaunchPlan({
  launcherSource: assets.launcherSource,
  serverJs: assets.payload,
  expectedSha256: assets.sha256,
  project: approved.projectPath,
  nodePath: '', // optional absolute preverified Node.js 22+ path
  startupTimeoutSeconds: 15 // optional 1..120
});
```

`{ command, stdin }` satisfies `ManagedSshRemoteLaunch` from `plugin/src/managed-ssh.ts`. `createManagedRemoteLaunchPlan()` throws `ManagedRemoteError` with code `payload_hash_mismatch` when the in-memory server bytes do not match `expectedSha256`. `buildRemoteCommand()` and `encodeLaunchInput()` are exported for tests and callers that assemble the same pieces directly.

## SSH command contract

The client runs one SSH command with stdin, stdout and stderr connected to pipes.

```sh
sh -c '<launcher.sh contents>' texpane-remote \
  '<workspace>' '<payload-sha256>' '<payload-length>' '<node-path-or-empty>' '<startup-timeout-seconds>'
```

`buildRemoteCommand()` builds this string with POSIX single-quote escaping for every value. The launcher takes only positional arguments and never evaluates or interpolates user data.

The positional arguments are as follows.

1. `workspace` — absolute path to an existing workspace root. The server discovers nested LaTeX projects inside this directory.
2. `payload-sha256` — 64 lowercase hex characters for the exact payload bytes.
3. `payload-length` — positive decimal byte count, at most 32 MiB.
4. `node-path` — optional absolute path to a preverified Node.js 22+ executable. Pass an empty string to resolve `node` from `PATH` and then check the fallback locations below.
5. `startup-timeout-seconds` — optional integer from 1 to 120. The default is 15.

## stdin and stdout interface

The client writes the framed launch input to stdin in order.

1. 17 bytes containing 16 lowercase hex characters for the payload byte length, zero-padded, plus `\n`.
2. 65 bytes containing 64 lowercase hex characters for the payload SHA-256 plus `\n`.
3. Exactly `<payload-length>` raw bytes of the server bundle.
4. Nothing else is required. The client keeps stdin open for the session lifetime. Closing stdin or dropping the SSH connection ends the session.

The launcher reads exact byte counts with bounded `dd` loops, writes the payload into a fresh private runtime directory, verifies the SHA-256 before `chmod 400`, and never executes an unverified payload. Remaining stdin is drained until EOF.

SSH stdout carries exactly one line, the server `--json` startup object. This is the private token channel. The transport parses the line with its existing startup validator and keeps the token in memory only. The token is never placed in arguments, environment variables, logs, regular files or stderr.

The server runs as follows.

```sh
node <runtime>/texpane-server.mjs \
  --project '<workspace>' --workspace --state-dir '<runtime>/state' --port 0 --json
```

The private runtime directory is the working directory, and `NODE_OPTIONS` and `NODE_PATH` are unset. `stderr` from the launcher and server carries diagnostics only. The launcher prefixes its own failures with `texpane-remote: error: <code>: <message>`.

## Shutdown, cleanup and state lifetime

- stdin EOF, `SIGHUP`, `SIGINT` or `SIGTERM` ends the session.
- The launcher sends `SIGTERM` to the server, waits up to 3 seconds, then sends `SIGKILL`.
- The private runtime directory (payload, header files, FIFO and ephemeral state directory) is removed on every exit path, including setup failures, early stdin EOF, hash mismatch, incompatible Node.js and startup timeout.
- The state directory is ephemeral inside the private runtime directory. It is never `~/.texpane` and never inside the project. Each launch starts with fresh state. No global changes or elevated privileges are used.

## Exit status

| Code | Meaning |
| --- | --- |
| 0 | Clean shutdown after stdin EOF. |
| 2 | Invalid arguments, workspace path or header. |
| 3 | Payload incomplete, hash mismatch or runtime setup failure. |
| 4 | Node.js missing (`node_missing`). |
| 5 | Startup timeout or server exited before reporting startup data. |
| 6 | Server exited unexpectedly before stdin closed. |
| 7 | Signal-triggered shutdown (`SIGHUP`, `SIGINT`, `SIGTERM`). |
| 8 | Node.js older than 22 (`node_incompatible`). |
| 9 | Runtime verification or version probe failed (`node_runtime_invalid`). |

## Node.js handling

An explicit preverified Node.js 22+ `node-path` takes precedence and disables fallback. Otherwise the launcher tries the SSH session's `PATH`, then Orca's pinned runtime via `verify_orca_node()`. Failed verification stops the launch. When no pinned runtime is present, the launcher checks user-owned installations under `~/.local` and `~/.nvm` without sourcing profiles. It checks each path component for symlinks, ownership and write permissions before invoking `--version`. The launcher never installs software or changes user configuration. See [remote workspaces](../../docs/remote-development.md) for prerequisites, supported hosts and user-facing troubleshooting. The standalone server and [browser workspace](../../docs/browser-workspace.md) are a separate distribution that does not use this launcher.

The pinned Orca runtime may have group-writable subdirectories when `~/.orca-remote` belongs to the SSH user and has mode `0700`. The check still rejects group write access to the home directory, the Orca root and the executable. It rejects world write access and symlinks throughout. The pinned size and SHA-256 checks always apply. This exception does not extend to user installations under `~/.local` or `~/.nvm`.

## Local checks

```sh
npx vitest run tests/plugin/managed-launcher.test.ts
```

The tests build the standalone server from current sources in disposable temporary directories and run the launcher against disposable fake or real Node.js executables. They do not read release archives or `dist/`, and they do not touch real projects, user configuration or global installations.
