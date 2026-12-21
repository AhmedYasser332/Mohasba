# Automatic Unified Release Tagging (GitHub Actions — Desktop + Android)

**Rule (2026-12-14 User Directive, updated for v2.5.0 5-way parity):**
- Treat Git release tagging and triggering `.github/workflows/desktop-release.yml` as a built-in step of the standard release process right alongside `git commit` and `git push` — **do NOT ask permission** before creating and pushing the `vX.Y.Z` tag once a versioned release is verified and pushed to `origin main`.
- Before pushing tag `vX.Y.Z`, ensure all **5** version manifests match exact `X.Y.Z`:
  1. `package.json`
  2. `src/domain/changelog.ts` (`APP_VERSION`)
  3. `src-tauri/tauri.conf.json`
  4. `src-tauri/Cargo.toml` (+ `src-tauri/Cargo.lock`)
  5. `android/app/build.gradle` (`versionName` + `versionCode = major*10000 + minor*100 + patch`)
- Never force-update or overwrite an already published GitHub release tag; always bump the patch version (`vX.Y.(Z+1)`) for subsequent fixes.
- `.github/workflows/desktop-release.yml` automatically publishes the release (`draft: false`, `make_latest: 'true'`) in its final `publish-release` job once Windows, Linux, and Android builds succeed and signed assets + `latest.json` + `android-latest.json` + `aapt2` permission matrix checks pass (leaving broken builds safely in Draft).
