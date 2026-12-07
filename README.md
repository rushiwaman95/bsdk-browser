# bsdk Browser — Windows portable build

This project builds a **single-file Windows x64 portable executable** using Electron's `portable` target. The Windows build workflow downloads the official Tor Project Windows x86_64 Expert Bundle, packages it with Chromium/Electron, and uploads `bsdk-browser-0.1.0-portable.exe` as a GitHub Actions artifact.

## What the end user needs

- Windows 10/11 x64.
- No Node.js, Python, separate Tor install, setup wizard, or administrator privileges.
- The portable EXE self-extracts its application files at runtime. User profile and Tor state are stored in `%LOCALAPPDATA%\bsdk`.
- Internet access is required for Tor to bootstrap.

## Build it without installing developer tools on your PC

1. Create a GitHub repository (for example `bsdk-browser`).
2. Upload the contents of this project ZIP to the repository's `main` branch.
3. Open the repository's **Actions** tab and enable GitHub Actions if prompted.
4. Select **Build bsdk Browser (Windows portable)** and click **Run workflow**. A push to `main` also starts a build.
5. Wait for the workflow to finish successfully.
6. Open the completed workflow run. Under **Artifacts**, download `bsdk-browser-windows-portable` and extract the downloaded artifact ZIP. It contains the single `bsdk-browser-0.1.0-portable.exe` file.
7. Copy that EXE to the Windows PC and double-click it. Windows SmartScreen may show a warning because the EXE is not code-signed; only run builds you produced from your own repository.

The GitHub Actions build downloads the Tor Expert Bundle 16.0.3 from the official Tor Project distribution host. Confirm the current stable version and signatures at https://download.torproject.org/tor/ before changing the pinned version in `.github/workflows/build-windows.yml`.

## Features in this MVP

- Electron/Chromium browser shell with address bar, back, forward, reload.
- Bundled Tor process and preconfigured local SOCKS5 proxy.
- Browser navigation is disabled until Tor reports 100% bootstrap.
- Website requests are cancelled while Tor is unavailable; the app does not configure a direct proxy fallback.
- New identity sends Tor `SIGNAL NEWNYM` using SAFECOOKIE control-port authentication. It requests a new circuit for new streams; it does not erase site-side identifiers or log you out.
- Chromium storage, cache and auth cache are cleared during normal shutdown.
- Website permissions and pop-up windows are denied.

## Important privacy limitations

This is an experimental Tor-routed Chromium browser, **not Tor Browser**. It does not include Tor Browser's anti-fingerprinting patches, hardened defaults, first-party isolation, or equivalent privacy testing. Application-level request blocking is not an OS-wide firewall kill switch. Other processes on the PC are not protected by this browser. Do not rely on this MVP for high-risk anonymity or sensitive activity.

A portable EXE is not code-signed by this workflow. Windows SmartScreen may warn on first run. The build is not independently audited; review the source and workflow before use.

## Source layout

```text
.github/workflows/build-windows.yml  # Windows cloud build
resources/tor/                       # populated by workflow; not committed
src/main.js                          # Tor process, proxy, IPC, browser view
src/preload.js                       # narrow IPC bridge
src/index.html                       # browser toolbar
src/renderer.js                      # toolbar behavior
src/style.css                        # styling
package.json                         # Electron + portable packaging
```
