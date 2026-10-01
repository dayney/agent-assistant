# Security Policy

## Reporting a vulnerability

Report security issues privately through GitHub Security Advisories using the
repository's **Report a vulnerability** action. Do not open a public issue with
exploit details, credentials, or private configuration. Include the Desktop
version shown in the application, operating system, reproduction steps, and
impact.

## Scope and threat model

agent-assistant is a local Desktop application. Its React interface talks to an
embedded Rust Core through typed Tauri commands. The Core reads canonical
configuration and selected native agent files on the same machine. The primary
security boundaries are local file access, local MCP credential handling, native Rule
writes, Tauri command responses, and signed updates.

### Canonical configuration and secrets

Canonical configuration lives in `~/.agent-assistant/` and optional project
`.agent-assistant/` trees. MCP credentials are stored in plaintext as explicitly
entered or imported by the user. The local Tauri API returns those values to
the credential editor and conflict view, and adapters write them to the selected
Agent's native file. Canonical MCP writes use owner-only permissions on Unix.
Legacy `${secret:...}` and `${env:...}` strings remain opaque; the Core does not
resolve them or consider a reference equal to a literal credential. Endpoint
summaries remain redacted and must not overwrite real runtime fields when saving
credentials. Do not include real credentials in logs, fixtures, documentation,
or public repository commits.

MCP tests use the selected native command, environment, endpoint and headers.
After initialization and tool discovery, only defined read-only probes may run:
F2C image export for a supplied Figma node, or Chrome browser page listing.
Unknown tools are never invoked automatically. Tool failures, missing targets
and incomplete responses cannot be reported as functional success. Diagnostic
messages redact configured credentials and omit signed image URLs; a successful
probe does not establish that an Agent application has invoked the MCP.

### Filesystem writes

Native Rule writes use same-directory temporary files, file synchronization,
atomic replacement, and parent-directory synchronization where supported.
Existing drifted files are backed up before an explicit overwrite, including
foreign content that appears after preview. Symlinked and other non-regular
destinations are rejected, as are symlinked parent components beneath an
imported project's root. Temporary files, backups, and the imported-project
registry use owner-only permissions while normal Rule files are finalized as
`0644` on Unix. Mutations use a cross-process lock with a bounded wait.

### Embedded Desktop Core

The Rust Core is compiled into the Tauri application; no external executable or
stdio protocol is shipped. Requests and responses remain explicitly typed. The
Desktop API exposes MCP credential values only through the local MCP workflow;
it must not expose unrelated private configuration or unrestricted filesystem
operations to the React layer. Production mode must not silently fall back to
demo data.

### Desktop update trust

Automatic updates are registered only for signed production builds that carry
the release updater configuration. Browser demo mode, development mode, and
unsigned local builds do not perform automatic checks.

Production updates require a Tauri updater signature matching the public key
versioned in the repository and embedded at release time. The private updater
key and its password remain outside the repository and are separate from Apple
code signing/notarization and Windows Authenticode. Losing the updater private
key requires a planned trust-root migration; replacing it silently would strand
installed clients.

In `updater-only` mode, macOS uses an ad-hoc application signature and Windows
has no Authenticode signature. This authenticates later update packages to an
already installed client, but does not authenticate the publisher of the first
installer to macOS or Windows. Initial installation therefore relies on the
GitHub/TLS distribution path and may trigger Gatekeeper or SmartScreen warnings.
`platform-signed` adds Developer ID/notarization and Authenticode without
weakening the mandatory updater signature.

The workflow creates or resumes a Draft Release, requires both supported
platform artifacts and detached updater signatures, uploads the assets and
`latest.json`, checks the exact Draft inventory, and only then publishes the
complete stable Release. Failed builds remain Drafts, while already published
tags are immutable. This prevents clients from seeing a manifest that references
a partial release.

The application checks the stable release channel only. Installation requires
user confirmation and remains blocked while editable Rule state is unsaved.

## Supported versions

Until the first stable `v1.0.0` release, security fixes target the latest tagged
Desktop version.
