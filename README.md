# Note App

A notes app for Windows and macOS that records your Zoom and Microsoft Teams
meetings and turns them into transcribed, searchable notes. Transcription runs
on your own computer; meeting audio is never uploaded.

## What it does

**Notes**
- Rich-text editor: headings, lists, checklists, quotes, code, links and pictures
  (paste, drop, or use the toolbar button).
- Folders and tags, pinning, Trash, and instant search across notes, tags and
  transcripts.
- Export a note to PDF, Word, Markdown or plain text.
- Notes save automatically as files on your computer.

**Meetings**
- Click **Record meeting** (or press Ctrl+Alt+R / Cmd+Alt+R from any app, or use
  the tray icon). The app captures your microphone and the computer's audio
  output, and the transcript appears live with timestamps in a new meeting note.
  Because it listens to the computer's audio it works with Zoom, Teams and any
  other calling app.
- **Speaker labels** — lines are marked **Me** (your microphone) or **Others**
  (everyone else on the call, combined). If you use speakers instead of a
  headset, the app drops the copy of the others' speech that your microphone
  picks up.
- **Editable transcripts** — click any line's text to correct it. A names and
  vocabulary list in Settings fixes words the transcript keeps getting wrong.
- **Keep the audio (optional)** — turn it on in Settings and click a line's
  timestamp to hear that moment. Audio stays on your computer and can be
  deleted per meeting.
- **Zoom detection** — when a Zoom meeting starts, the app offers to start
  transcribing. Teams has no reliable "meeting started" signal, so for Teams
  you start the recording yourself.
- **Outlook calendar (optional)** — after a one-time sign-in, recordings are
  named after the meeting on your calendar and list who was invited.

**AI (optional, needs a Claude API key)**
- **Summarize** turns a transcript into a summary, key points, decisions and
  action items at the top of the note; it can run automatically when a
  recording stops.
- **Ask** answers questions about a meeting ("what did we decide about
  pricing?") from its transcript and your notes.

## Install

Download the latest installer from the
[Releases page](https://github.com/zallen971/Note-App/releases/latest):

| Computer | File to download |
| --- | --- |
| Windows 10 or 11 | `Note-App-Setup-<version>.exe` |
| Mac with Apple Silicon (M1 or later) | `Note-App-<version>-arm64.dmg` |
| Mac with an Intel processor | `Note-App-<version>-x64.dmg` |

The builds are not signed with a paid developer certificate, so the first
launch needs one extra step:

- **Windows** — SmartScreen shows "Windows protected your PC". Click
  **More info → Run anyway**.
- **macOS** — after dragging the app to Applications, open it once, then go to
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

### Updates

- **Windows** installs new versions in the background and offers to restart.
- **macOS** shows a banner with a download link when a new version exists
  (self-updating on macOS requires an Apple Developer ID signature).

Both read this repository's GitHub Releases, which only works while the
repository is **public**. If it is private, turn the option off in Settings
and install new versions by hand.

## Connect your Outlook calendar

This is a one-time setup by a Microsoft 365 administrator. It creates an app
registration that lets Note App read the signed-in person's own calendar.

1. Open the [Microsoft Entra admin center](https://entra.microsoft.com) →
   **Identity → Applications → App registrations → New registration**.
2. Name it `Note App`. Under **Supported account types** choose
   *Accounts in this organizational directory only*.
3. Under **Redirect URI** choose the platform **Public client/native (mobile &
   desktop)** and enter `http://localhost`. Click **Register**.
4. Open **API permissions → Add a permission → Microsoft Graph → Delegated
   permissions** and add `Calendars.Read`, `User.Read` and `offline_access`.
   Click **Grant admin consent** so colleagues are not asked individually.
5. From the registration's **Overview** page copy the **Application (client)
   ID** and the **Directory (tenant) ID**.
6. In Note App open **Settings → Outlook calendar**, paste both IDs and click
   **Sign in to Microsoft**. Your browser opens for the sign-in.

No client secret is needed. The app only ever requests read access to the
calendar of the person who signs in, and the sign-in token is stored encrypted
by the operating system's keychain. Everyone in the office uses the same two
IDs.

## Backup and a second computer

Notes are plain files. **Settings → Storage and backup → Move notes…** moves
them into any folder you choose; pick one inside OneDrive (or a similar synced
folder) to get automatic backup. Point Note App on a second computer at the
same folder and it uses the same notes. Google Drive for desktop works the
same way; mark the folder **Available offline** so the note files are really
on the disk.

Changes made on another computer appear on their own within a few seconds of
the sync service delivering them. If the same note was edited in two places
before they synced, nothing is overwritten:

- Your version stays in the note you are typing in, and the other one is kept
  beside it as **"<title> (version from another computer)"**.
- Duplicate files that OneDrive or Google Drive create for their own conflicts
  are turned into a note named **"<title> (conflict copy)"**.

Compare the two, keep what you need, and delete the other. Pinning, tags,
folders and transcript lines never cause a conflict copy; only differing edits
to a note's title or text do.

The folder contains `notes/` (one file per note), `folders.json`, and `audio/`
if you keep recordings.

## Privacy

- Meeting audio is transcribed on your computer and is not uploaded. It is
  only saved if you turn on **Keep the audio**.
- Notes and transcripts are stored locally as files. There is no account.
- Data leaves the computer only when you use an optional online feature: a
  transcript sent to Anthropic for a summary or a question, the calendar
  lookup with Microsoft, update checks, and the one-time speech model download.
- The Claude API key and the Microsoft sign-in token are encrypted with the
  operating system keychain.

## Keyboard shortcuts

| Action | Windows | macOS |
| --- | --- | --- |
| New note | Ctrl+N | ⌘N |
| Start or stop recording (inside the app) | Ctrl+Shift+R | ⌘⇧R |
| Start or stop recording (from any app) | Ctrl+Alt+R | ⌘⌥R |
| Search | Ctrl+F | ⌘F |
| Export note | Ctrl+E | ⌘E |
| Settings | Ctrl+, | ⌘, |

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

To publish a release, open the repository's **Actions** tab, choose **Build →
Run workflow**, and enter a tag such as `v1.2.1`. The workflow builds and tests
the installers on Windows and macOS, then attaches them to a new GitHub
Release.

### How it is built

| Part | Technology |
| --- | --- |
| App shell | Electron (sandboxed renderer, context isolation) |
| Editor | Quill |
| Audio capture | Chromium loopback capture + microphone, as two 16 kHz mono streams |
| Speech recognition | Whisper models through sherpa-onnx, with Silero voice-activity detection, in a separate process |
| AI summaries and questions | Anthropic API (`@anthropic-ai/sdk`) |
| Calendar | Microsoft Graph, OAuth authorization-code flow with PKCE |
| Export | Chromium print-to-PDF, `docx` |
| Updates | `electron-updater` (Windows) |

Speech models are downloaded from the sherpa-onnx GitHub releases into the
app's own data folder (`%APPDATA%\Note App` on Windows,
`~/Library/Application Support/Note App` on macOS), which is also where notes
live unless you move them.

### Signing

macOS builds are ad-hoc signed (`build.mac.identity` is `"-"` in
`package.json`). To ship a build that opens without the Gatekeeper step and
can update itself, remove that line and provide a Developer ID certificate and
notarization credentials to electron-builder. Windows builds can be signed the
same way with a code signing certificate.
