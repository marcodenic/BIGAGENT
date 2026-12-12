# BIG AGENT release workflow

Always build release installers locally to avoid GitHub Actions charges.

- Build the Apple Silicon (`arm64`) DMG and Windows (`x64`) NSIS EXE. On Apple Silicon, use `-c.toolsets.nsis=1.2.1` for the Windows cross-build if electron-builder selects an Intel-only NSIS compiler.
- Run the tests locally and verify both installers. Generate `SHA256SUMS` for the two release files.
- Include `[skip ci]` in the release commit message before pushing the version tag. Publish the prerelease directly on GitHub Releases with the two locally built installers and `SHA256SUMS`.
