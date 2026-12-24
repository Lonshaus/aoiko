# Modifications to wry 0.58.2

This directory contains wry 0.58.2 (Apache-2.0 OR MIT, Copyright 2020-2023 Ngo Iok Ui & Tauri Programme within The Commons Conservancy) with the changes listed below, made by Lonshaus for aoiko on 2026-12-22. The original licenses are kept in `LICENSE-APACHE`, `LICENSE-MIT` and `LICENSE.spdx`. Files not listed here are unchanged, except that `.cargo`, `.cargo-ok`, `.cargo_vcs_info.json`, `.gitignore`, `.license_template`, `Cargo.toml.orig`, `Cargo.lock`, `examples/` and `renovate.json` were left out and this file was added.

wry 0.58 removed the `transparent` and `fullscreen` features, so the code that used them is now always compiled and puts the private WebKit setting names `drawsBackground` and `fullScreenEnabled` into the macOS and iOS binaries. aoiko uses neither feature and must not contain those names.

## `src/wkwebview/mod.rs`

- The webview configuration no longer sets `drawsBackground` when the webview is transparent or has a background color.
- Element fullscreen is no longer enabled, as in wry 0.55 without the `fullscreen` feature. Both the public `setElementFullscreenEnabled` call and the private `fullScreenEnabled` key were removed, together with the version check and the now unused `version` variable.
- `set_background_color` on macOS no longer sets `drawsBackground` on the webview. It still sets the under-page background color.
- The `NSObject` import is now compiled only for the builds that use it (debug builds and the `devtools` and `mac-proxy` features).
- One comment that described the removed setting was rewritten.