# Lara's Mixed Media Composer (LMMC) - Frame Cropper Animation

Windows app (Electron). Powered by digni.to.

## Folders
- `src/` the app (HTML, CSS, JS). `src/desktop.js` is the update footer, desktop only.
- `electron/` the desktop shell (window, saving, updates).
- `site/` the landing page for GitHub Pages (no browser version is published).
- `scripts/build.js` builds `web`, `desktop` or `site` into `dist/`.
- `brand.json` name, tagline and links in one place. Branding is not final: change it here only.

## Run on your computer
```
npm install
npm start
```

## Ship a new version
1. Change `version` in `package.json` (for example 1.0.1).
2. Commit, then `git tag v1.0.1` and `git push --tags`.
3. GitHub builds the Windows installer and attaches it to the release. Installed apps find it and update.

Updates never restart the app by themselves. They download in the background and install when the app is closed, or when the user clicks "Update ready, restart to enjoy!".

## Notes
Brainstorms and decisions live in a separate private repo, so they never ship with the app.
