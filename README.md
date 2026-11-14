# Note App

A notes app for Windows and macOS that can record your Zoom and Microsoft Teams
meetings and turn them into transcribed notes. Transcription runs on your own
computer; meeting audio is never uploaded.

## What it does

- **Notes** — rich-text editor (headings, lists, checklists, quotes, code, links),
  instant search across notes and transcripts, pinning, Trash, Markdown export.
  Notes save automatically and are stored as files on your computer.
- **Meeting transcription** — click **Record meeting** during a call. The app
  captures your microphone plus the computer's audio output (the other
  participants), and the transcript appears live with timestamps in a new
  meeting note. Because it listens to the computer's audio, it works with
  Zoom, Teams and any other calling app, with no sign-in or admin approval.
- **Zoom detection** — when a Zoom meeting starts, the app offers to start
  transcribing. (Teams does not expose a reliable "meeting started" signal, so
  for Teams you click Record meeting yourself.)
- **AI summaries (optional)** — add a Claude API key in Settings and
  **Summarize with AI** turns a transcript into a summary, key points,
  decisions and action items at the top of the note. The transcript text is
  sent to Anthropic only when you click that button.

## Install

Installers are built automatically by GitHub Actions: open the repository's
**Actions** tab, pick the latest successful **Build** run, and download
`Note-App-Windows` or `Note-App-macOS` from its Artifacts. To publish a
GitHub Release, run the **Build** workflow manually from the Actions tab and
enter a tag such as `v1.0.1` (pushing a `v*` tag does the same).

The builds are not signed with a paid developer certificate, so the first
launch needs one extra step:

- **Windows** — SmartScreen shows "Windows protected your PC". Click
  **More info → Run anyway**.
- **macOS** — use the `arm64` dmg on Apple Silicon and the other dmg on Intel
  Macs. After dragging the app to Applications, open it once, then go to
  **System Settings → Privacy & Security** and click **Open Anyway**.

### First run

1. Open **Settings** and download a speech model. *Base (English)* is a good
   start; larger models are more accurate but slower.
2. Click **Record meeting**. Allow microphone access when asked.
3. macOS only: allow Note App under **System Settings → Privacy & Security →
   Screen & System Audio Recording**, then restart the app. This permission is
   how macOS lets an app hear the computer's audio; the screen is not recorded.

If the recording bar says "Microphone only", the app could not capture
computer audio, and other participants will only be picked up if you use
speakers. On macOS, check the permission above; if it is granted and still
fails, switch **macOS capture method** in Settings and restart.

Tell participants that the meeting is being transcribed. Recording rules vary
by location and company policy.

## Development

```bash
npm install
npm start          # run the app
npm test           # unit tests
npm run dist       # build an installer for the current platform into dist/
```

`npm run test:e2e` drives the real app with Playwright. Set
`NOTEAPP_TEST_MODELS` (a folder containing `tiny.en/` and `silero_vad.onnx`)
and `NOTEAPP_TEST_WAV` (a speech recording) to also exercise live
transcription, with the recording standing in for the microphone.

### How it is built

| Part | Technology |
| --- | --- |
| App shell | Electron (sandboxed renderer, context isolation) |
| Editor | Quill |
| Audio capture | Chromium loopback capture + microphone, mixed to 16 kHz mono |
| Speech recognition | Whisper models through sherpa-onnx, with Silero voice-activity detection, in a separate process |
| AI summaries | Anthropic API (`@anthropic-ai/sdk`) |

Speech models are downloaded from the sherpa-onnx GitHub releases into the
app's data folder. Notes live in `notes/` inside that folder
(`%APPDATA%\Note App` on Windows, `~/Library/Application Support/Note App` on
macOS). The Claude API key is encrypted with the operating system keychain.

### Signing

macOS builds are ad-hoc signed (`build.mac.identity` is `"-"` in
`package.json`). To ship a build that opens without the Gatekeeper step, remove
that line and provide a Developer ID certificate and notarization credentials
to electron-builder. Windows builds can be signed the same way with a code
signing certificate.
