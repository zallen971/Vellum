# Vellum

A notes app for Windows, macOS and Linux that records your Zoom and Microsoft Teams
meetings and turns them into transcribed, searchable notes, with companion
apps for iPhone and Android. Transcription runs on your own computer; meeting
audio is never uploaded. Notes sync between your devices through your own
Google Drive.

## What it does

**Notes**
- Rich-text editor: headings, lists, checklists, quotes, code, links and pictures
  (paste, drop, or use the toolbar button).
- A board of note cards you can color, pin and tick items off, with a quick
  "Take a note" bar; or a compact list beside the open note
- Tabs on a computer: keep several notes and canvases open, and find them again
  after a restart. Closing a tab keeps the note.
- A side panel on a computer with the note's links, labels, folder and dates.
  **Details** opens and closes it; canvases start with it closed.
- Canvas notes for diagrams, wireframes and sketches, drawn with
  [Excalidraw](https://github.com/excalidraw/excalidraw), with a picture of the
  drawing on the card. The words on a canvas are included in search.
- Every note is also a Markdown file that other apps can open and edit
  ([details](#notes-as-markdown-files)).
- Links between notes: type `[[` and pick a note. Each note shows what it links to
  and what links to it, renaming a note updates the links, and **Graph** shows all
  notes and their links as a map.
- Folders and labels, Trash with Undo, and instant search across notes, labels and
  transcripts.
- Export a note to PDF, Word, Markdown or plain text, and a canvas as a picture too.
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

## Upgrading from Note App

Vellum was called Note App before version 1.6.0. Installing Vellum over it
keeps everything:

- On first launch Vellum moves the old app's notes, settings and speech models
  into its own folder.
- Google Drive sync keeps using the existing **Note App Sync** folder, so
  devices on either version stay in step.
- Windows replaces Note App with Vellum. If Note App was pinned to the
  taskbar, unpin it and pin Vellum.
- On a Mac, drag Vellum to Applications and delete the old **Note App** app.
  macOS keeps sign-ins per app name, so enter your Claude API key and sign in
  to Google and Microsoft again in Settings.
- On a phone, installing the new version updates the existing app in place.

## Install

Download the latest installer from the
[Releases page](https://github.com/zallen971/Vellum/releases/latest):

| Computer | File to download |
| --- | --- |
| Windows 10 or 11 | `Vellum-Setup-<version>.exe` |
| Mac with Apple Silicon (M1 or later) | `Vellum-<version>-arm64.dmg` |
| Mac with an Intel processor | `Vellum-<version>-x64.dmg` |
| Linux Mint, Ubuntu, Debian (64-bit) | `Vellum-<version>-amd64.deb` |
| Other Linux (64-bit Intel/AMD) | `Vellum-<version>-x86_64.AppImage` |

The first launch needs an extra step on some systems:

- **Windows** — SmartScreen shows "Windows protected your PC". Click
  **More info → Run anyway**.
- **macOS** — drag the app to Applications and open it. Versions before 1.12.0
  are not signed: open them once, then go to **System Settings → Privacy &
  Security** and click **Open Anyway**.
- **Linux Mint, Ubuntu, Debian** — double-click the `.deb` to install it
  with the Software Installer, or run `sudo apt install ./Vellum-*-amd64.deb`.
  Vellum then appears in the app menu. Remove it with `sudo apt remove vellum`.
- **Other Linux** — make the AppImage runnable and start it:
  `chmod +x Vellum-*.AppImage && ./Vellum-*.AppImage`. On Ubuntu 22.04
  and later, AppImages need `sudo apt install libfuse2` (Ubuntu 24.04:
  `libfuse2t64`). Capturing computer audio needs PulseAudio or PipeWire,
  which most desktops use.

### First run

1. Open **Settings** and download a speech model. *Base (English)* is a good
   start; larger models are more accurate but slower.
2. Click **Record meeting**. Allow microphone access when asked.
3. macOS only: allow Vellum under **System Settings → Privacy & Security →
   Screen & System Audio Recording**, then restart the app. This permission is
   how macOS lets an app hear the computer's audio; the screen is not recorded.

If the recording bar says "Microphone only", the app could not capture
computer audio, and other participants will only be picked up if you use
speakers. On macOS, check the permission above; if it is granted and still
fails, switch **macOS capture method** in Settings and restart.

Tell participants that the meeting is being transcribed. Recording rules vary
by location and company policy.

### Updates

New versions are downloaded in the background. When one is ready, a button
appears above **Settings**. You can also use **Settings → Updates → Check for
updates**.

- **Restart to update** installs it and reopens Vellum. The `.deb` version asks
  for your password first.
- On a Mac with a version that is not [signed](#signing), the button says
  **Install** instead. It closes Vellum and opens the new version; drag it to
  Applications.

They read this repository's GitHub Releases, which only works while the
repository is **public**. If it is private, turn the option off in Settings
and install new versions by hand.

## Phone apps

The iPhone and Android apps share the desktop app's editor, note format and
AI features.

| | iPhone | Android | Computer |
| --- | --- | --- | --- |
| Notes, canvases, links, graph, board, folders, labels, pictures, search | Yes | Yes | Yes |
| Several notes open in tabs | No | No | Yes |
| Read and correct meeting transcripts | Yes | Yes | Yes |
| Sync through Google Drive | Yes | Yes | Yes |
| AI summaries and questions (with a Claude API key) | Yes | Yes | Yes |
| Share or export a note | Word, Markdown, text | Word, Markdown, text | PDF, Word, Markdown, text |
| Record in-person meetings | Yes | No | Yes |
| Record Zoom and Teams calls | No | No | Yes |
| Speaker labels, saved audio, calendar names | No | No | Yes |

**Recording on iPhone** uses Apple's speech recognition. Tap **Record** above
the note list; the transcript appears in a new meeting note as people speak,
and the screen stays on while recording. For most languages, including
English, the speech is recognized on the iPhone itself. For a language the
iPhone can only recognize with Apple's servers, the app says so when the
recording starts. The names and vocabulary list in Settings applies, and the
recording syncs to your other devices like any note. The first recording asks
for permission to use the microphone and speech recognition.

Phones do not let one app hear another app's call audio, so recording Zoom
and Teams calls stays on the computer. Saved audio also stays on the computer
that recorded it; the transcript syncs everywhere.

**AI on a phone** needs the Claude API key entered in that phone's Settings;
it is kept on the phone.

### Android

Download `Vellum-<version>.apk` from the
[Releases page](https://github.com/zallen971/Vellum/releases/latest) on the
phone and open it. Android asks once to allow installing apps from your
browser or file manager. Later versions install over the top and keep your
notes.

### iPhone

If a release has `Vellum-<version>-iOS-unsigned.ipa`, you can sign it with
your Apple ID during installation. Release `v1.3.0` has no iPhone download.
If you have a Mac, you can install directly with Xcode using the instructions
below.

1. On a Mac or Windows PC, install [Sideloadly](https://sideloadly.io) or
   [AltStore](https://altstore.io).
2. Download the `.ipa` from the
   [Releases page](https://github.com/zallen971/Vellum/releases/latest),
   connect the iPhone with a cable, and open the `.ipa` in that tool. Sign in
   with your Apple ID when asked.
3. On the iPhone: **Settings → Privacy & Security → Developer Mode** → on
   (the phone restarts), then **Settings → General → VPN & Device
   Management** → trust your Apple ID.

With a free Apple ID the installed app stops opening after 7 days and has to
be installed again; AltStore can renew it automatically over Wi-Fi. A paid
Apple Developer membership extends that to a year and allows TestFlight.
Installing a newer `.ipa` the same way keeps your notes.

### iPhone, built and signed with Xcode

If you have a Mac, building it yourself is the most direct route, and lets you
run your own changes.

You need a Mac with Xcode 26 or later, Node.js 22 or later, an iPhone running
iOS 15 or later, your Apple ID, and a cable for the first connection. Open
Xcode once to finish installing its components and select it under **Xcode →
Settings → Locations → Command Line Tools**.

1. Get the code and open the project. Only the `mobile` folder needs its
   packages installed:

   ```bash
   git clone https://github.com/zallen971/Vellum.git
   cd Vellum/mobile
   npm ci
   npm run ios
   ```

   `npm run ios` gives the app an ID unique to you (Apple will not reuse an
   ID someone else registered), prepares the web assets, and opens the
   project in Xcode. Xcode builds and signs the app when you press **Run**.
2. First time only: in Xcode open **Xcode → Settings → Accounts**, click
   **+**, and sign in with your Apple ID.
3. In the left column click **App** (blue icon), then the **App** target, then
   **Signing & Capabilities**. Leave **Automatically manage signing** ticked
   and choose your name **(Personal Team)** under **Team**.
4. Connect the iPhone and unlock it. Tap **Trust** on the phone if asked. Pick
   the iPhone in the device menu at the top of the Xcode window and press
   **Run** (▶).
5. First time only, on the iPhone: turn on **Settings → Privacy & Security →
   Developer Mode** (the phone restarts), then open **Settings → General →
   VPN & Device Management**, tap your Apple ID and **Trust**. Press **Run**
   again.

With a free Apple ID the app stops opening after 7 days; connect the phone
and press **Run** again. Your notes stay, as long as you don't delete the app.
A paid Apple Developer membership makes it last a year.

**Updating** to a newer version:

```bash
cd Vellum
git pull
cd mobile
npm ci
npm run ios
```

then press **Run** in Xcode.

Without opening Xcode, `npm run ios:run` builds and installs on a connected
iPhone once the team is set (step 3, or
`npm run ios:signing -- --team <Team ID>`).

| Xcode says | What to do |
| --- | --- |
| Failed to register bundle identifier / not available | `npm run ios:signing -- --new`, then **Run** again |
| Signing for "App" requires a development team | Choose your team (step 3) |
| Developer Mode disabled | Step 5 on the iPhone |
| Untrusted Developer (on the phone) | Settings → General → VPN & Device Management → Trust |
| iPhone is busy / preparing | Leave it connected and unlocked for a minute, then try again |
| Maximum number of apps for free development profiles | A free Apple ID can have 3 such apps on a phone at once; delete one you built earlier |

Your app ID and team are saved in `mobile/ios/App/Signing.local.xcconfig`,
which is not committed to git.

To make the same unsigned iPhone package that GitHub Actions builds, run
`npm run ios:build` from `mobile/` after `npm ci`. The output is
`mobile/build/Vellum-<version>-iOS-unsigned.ipa` relative to the repository
root. Use the sideloading instructions above to sign that file, or press
**Run** in Xcode to install directly without an IPA.

### Foldables and tablets

The phone apps arrange themselves by the width of the screen, so they adapt
to the iPhone Duo and Android foldables, to iPads and Android tablets, and to
being placed next to another app:

| Screen | Layout |
| --- | --- |
| Folded / ordinary phone | One screen at a time: list, then note |
| Unfolded | Note list and note side by side; the menu slides over |
| Wide (tablet, large window) | Menu, list and note, like the desktop app |

Folding, unfolding or rotating rearranges the screen in place: the note you
are typing in stays open, and folding shows the note you were reading. Where
the system reports the position of the fold, the split between list and note
is placed on it.

On the **iPhone Duo** the app also follows Apple's guidance for the device:

| iPhone Duo | What Vellum does |
| --- | --- |
| Closed (outer display) | One screen at a time. The bar runs down the side, below the camera, as symbols: Menu, New and Record, or Back and the note's buttons |
| Open, landscape | Note list and note side by side. The note's buttons go down the side; the list keeps its bar above it |
| Open, portrait | Note list and note side by side, bars on top |
| Half-folded like a book | The list ends at the fold and the note starts after it; the menu, messages and dialogs stay on one side |
| Half-folded like a laptop | The note stays above the fold and its transcript (or Ask) goes below it; dialogs open below it |
| Cameras | Buttons move out from under a camera that covers part of the screen |

The phone tells the app where the fold and cameras are through Apple's
`ReservedRegion` API, which needs **Xcode 27.1 or newer** to build. With an
older Xcode the app still builds and works, but without these iPhone Duo
adjustments (the plain foldable layout above still applies).

### Working on the phone apps

```bash
cd mobile
npm install
npm run android    # builds and opens Android Studio
npm run ios        # builds and opens Xcode (Mac only)
```

The phone apps need only `npm install` inside `mobile/`.

`mobile/build.js` assembles the app's web content from `src/renderer` and
`src/shared`, so interface changes reach desktop and phones together.
`npm run test:mobile` (from the repository root) runs the phone app in a
phone-sized browser against a stand-in Google service.

## Sync with Google Drive

Sync keeps notes, folders and labels the same on every computer and phone. The
files live in a folder called **Vellum Sync** in your own Google Drive (an
existing **Note App Sync** folder from before the app was renamed keeps
being used); there
is no other server. It needs a one-time setup in Google Cloud, which is free.

1. Open the [Google Cloud console](https://console.cloud.google.com), create a
   project (any name) and select it.
2. **APIs & Services → Library**: find **Google Drive API** and click
   **Enable**.
3. **APIs & Services → OAuth consent screen** (also shown as *Google Auth
   Platform*): choose **External**, enter an app name and your email, and
   save. Then set the publishing status to **In production**. While it says
   *Testing*, Google signs you out every 7 days.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**.
   For **Application type** choose **TVs and Limited Input devices**. Copy the
   **Client ID** and **Client secret**.
5. On each device open Vellum → **Settings → Google Drive sync**, paste the
   two values and choose **Sign in with Google**. The app shows a short code;
   enter it at `google.com/device` and approve. Google may first warn that the
   app is unverified, which is expected for a personal project: choose
   **Advanced** and continue.

Use the same client ID and secret on every device; keeping them in a password
manager makes the phones easier to set up.

How it behaves:

- Changes sync a few seconds after you stop typing, every couple of minutes,
  and when the app comes back to the foreground. The sidebar shows the last
  sync time; click it to sync now.
- The app asks only for permission to see files it created itself. It cannot
  read anything else in your Drive.
- If the same note was edited on two devices before they synced, both are
  kept: yours stays in place and the other appears as **"<title> (version
  from another device)"**.
- Deleting a note for good (emptying Trash) removes it from every device.
  Moving a note to Trash just syncs the Trash.
- Audio recordings are not synced.

Use either this or a synced notes folder (below) on a given computer, not
both.

## Connect your Outlook calendar

This is a one-time setup by a Microsoft 365 administrator. It creates an app
registration that lets Vellum read the signed-in person's own calendar.

1. Open the [Microsoft Entra admin center](https://entra.microsoft.com) →
   **Identity → Applications → App registrations → New registration**.
2. Name it `Vellum`. Under **Supported account types** choose
   *Accounts in this organizational directory only*.
3. Under **Redirect URI** choose the platform **Public client/native (mobile &
   desktop)** and enter `http://localhost`. Click **Register**.
4. Open **API permissions → Add a permission → Microsoft Graph → Delegated
   permissions** and add `Calendars.Read`, `User.Read` and `offline_access`.
   Click **Grant admin consent** so colleagues are not asked individually.
5. From the registration's **Overview** page copy the **Application (client)
   ID** and the **Directory (tenant) ID**.
6. In Vellum open **Settings → Outlook calendar**, paste both IDs and click
   **Sign in to Microsoft**. Your browser opens for the sign-in.

No client secret is needed. The app only ever requests read access to the
calendar of the person who signs in, and the sign-in token is stored encrypted
by the operating system's keychain. Everyone in the office uses the same two
IDs.

## Backup and a second computer

Notes are plain files. **Settings → Storage and backup → Move notes…** moves
them into any folder you choose; pick one inside OneDrive (or a similar synced
folder) to get automatic backup. Point Vellum on a second computer at the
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

Compare the two, keep what you need, and delete the other. Pinning, labels,
folders and transcript lines never cause a conflict copy; only differing edits
to a note's title or text do.

The folder contains `notes/` (one file per note), `folders.json`, `Markdown/`
(see below), and `audio/` if you keep recordings.

## Notes as Markdown files

On a computer, every note is also a `.md` file in the `Markdown` folder, with
your folders as folders and pictures in `attachments`. **Settings → Storage and
backup → Open Markdown folder** opens it. You can use the files with any other
app, for example as an Obsidian vault:

- **Edit** a file, including its tags at the top, and the note changes. Vellum
  reads a file once it has been left alone for about ten seconds, or as soon as
  you switch back to Vellum.
- **Rename or move** a file and the note's title or folder changes. Links to it
  in other notes follow.
- **Add** a `.md` file and it becomes a note. Folders inside folders are
  flattened to the outermost one.
- **Deleting** a file does not delete the note; the file comes back. Delete the
  note in Vellum instead.

If a note was changed both in Vellum and in its file, Vellum's version stays and
the file's text becomes a separate note, **"<title> (edited in another app)"**.

Vellum also keeps its own exact copy in `notes/`, because Markdown cannot hold
everything. Canvases and meeting transcripts appear in the files as a copy for
reading, and changes to that part are not read back. Trash has no files. Before
the folder is made for the first time, all notes are copied to
**Backup before Markdown** in the same place. The phone apps do not have these
files; edits reach them through Google Drive sync.

## Privacy

- Meeting audio is transcribed on your computer and is not uploaded. It is
  only saved if you turn on **Keep the audio**.
- Notes and transcripts are stored locally as files. There is no account.
- Data leaves the computer only when you use an optional online feature: a
  transcript sent to Anthropic for a summary or a question, notes synced to
  your own Google Drive, the calendar lookup with Microsoft, update checks,
  and the one-time speech model download.
- On computers the Claude API key and the Microsoft and Google sign-ins are
  encrypted with the operating system keychain. On phones the Google sign-in
  is kept in the app's private storage.

## Keyboard shortcuts

| Action | Windows | macOS |
| --- | --- | --- |
| New note | Ctrl+N | ⌘N |
| Start or stop recording (inside the app) | Ctrl+Shift+R | ⌘⇧R |
| Start or stop recording (from any app) | Ctrl+Alt+R | ⌘⌥R |
| Search | Ctrl+F | ⌘F |
| Next or previous tab | Ctrl+Tab, Ctrl+Shift+Tab | ⌃Tab, ⌃⇧Tab |
| Close tab | Ctrl+W | ⌘W |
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
Run workflow**, and enter a tag such as `v1.4.1`. The workflow builds and tests
the installers for Windows, macOS, Linux, Android and iOS, then attaches them
to a new GitHub Release.

Builds run automatically only for `main`, to save Actions minutes. A build
started by hand without a tag keeps its installers as downloadable files for
5 days.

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
| Sync | Google Drive API (`drive.file` scope, device-code sign-in), shared engine in `src/shared` |
| Phone apps | Capacitor (`mobile/`), reusing the desktop interface |

Speech models are downloaded from the sherpa-onnx GitHub releases into the
app's own data folder (`%APPDATA%\Vellum` on Windows,
`~/Library/Application Support/Vellum` on macOS), which is also where notes
live unless you move them.

### Signing

The Mac app is signed and notarized when the repository has a variable (or secret) `SIGN_MAC` with the value `true` and these secrets, both under
**Settings → Secrets and variables → Actions**. Otherwise it is built unsigned. This needs a paid Apple Developer
Program membership; the certificate can only be made by its Account Holder.

| Secret | What it is |
| --- | --- |
| `MAC_CERTIFICATE` | The *Developer ID Application* certificate with its private key: a `.p12` file as Base64 text |
| `MAC_CERTIFICATE_PASSWORD` | The password chosen when exporting the `.p12` |
| `APPLE_ID` | The email address of the Apple developer account |
| `APPLE_APP_SPECIFIC_PASSWORD` | An app-specific password made for this |
| `APPLE_TEAM_ID` | The 10-character Team ID |

1. In Xcode, open **Settings → Accounts**, choose your team, then **Manage
   Certificates… → + → Developer ID Application**.
2. Right-click the new certificate, choose **Export Certificate**, and set a
   password. Save it as `vellum.p12`.
3. Copy it as text with `base64 -i vellum.p12 | pbcopy`, and paste that into
   `MAC_CERTIFICATE`. Keep the `.p12` somewhere safe and never commit it.
4. At [account.apple.com](https://account.apple.com), open **Sign-In and
   Security → App-Specific Passwords** and make one for `APPLE_APP_SPECIFIC_PASSWORD`.
5. The Team ID is under **Membership details** at
   [developer.apple.com/account](https://developer.apple.com/account).

Always sign with the same team: a Mac only lets the app be replaced by one from
the same developer. Windows builds can be signed with a code signing certificate.
