# DeepSeek Explain & Tutor for RemNote (v1.0)

An AI Explain & Tutor plugin inside RemNote powered by your own **DeepSeek API key** — no Remy AI credits and no external backend required. The manifest requests Native mode (`requestNative: true`) to place the Explain button directly in RemNote's selection toolbar. When RemNote runs the plugin in sandboxed mode, it uses a floating Explain button instead.

## Features

- **RemNote Editor Triggers**:
  - Highlight text → click the **DeepSeek** tab in the Selected Text popup (`WidgetLocation.SelectedTextMenu`) for instant inline explanation or one-click open in the full Tutor sidebar.
  - Run `/ds` (`Explain with DeepSeek`) or `/dsfc` (`DeepSeek: Create Flashcard`) on selected text, multiple selected Rems, or the focused Rem.
- **PDF Viewer Triggers**:
  - Click **✨ DeepSeek** directly on the PDF Highlight floating toolbar (`WidgetLocation.PDFHighlightToolbarLocation`).
  - Or click **Explain with DeepSeek** inside the PDF Highlight popup menu (`PluginCommandMenuLocation.PDFHighlightPopupLocation`) and **DeepSeek AI Tutor** in the PDF Reader menu (`PluginCommandMenuLocation.ReaderMenu`).
  - Automatically reads both the highlight Rem's text and the PDF Highlight `Data` slot (`text`, `textBefore`, `textAfter`, `pageNumber`) + PDF document title for context-aware explanations.
  - Includes an expandable **SDK** diagnostic drawer on the context card to inspect live highlight extraction payloads in RemNote.
- **Shared DeepSeek AI Tutor (Right Sidebar)**:
  - Live SSE streaming for `deepseek-chat` (V3) and `deepseek-reasoner` (R1, with collapsible Reasoning block).
  - Quick follow-up chips: **Explain deeper**, **Examples**, **Quiz me** (with collapsible Answer Key), and **Create flashcard**.
  - **Interactive Flashcard Builder**: edit AI-suggested Front / Back / Extra Card Detail, choose 1-way (`→`) or 2-way (`↔`) practice, pick target location (under Source Rem/Highlight, Inbox Rem, or Focused Rem), and save straight into RemNote.
  - **Save to Rem**: save any explanation directly as structured child Rems.
  - **Flexible API Key Storage**: store your DeepSeek API key either in **Device-Local Storage** (unsynced, via the 🔑 Key button in the sidebar) or in **RemNote Plugin Settings**.

## Local Development & Testing in RemNote

### Audio transcript and dictation

1. Add audio using `/audio` and place the cursor on the audio Rem, in an indented child directly under its Audio Clip, or in the next Rem at the same level. The resolver supports recordings attached through **Sources** (`getSources()`), player children/references, and audio Uploaded File powerups.
2. Enter a **Deepgram API Key** in **Audio & Dictation → Deepgram API Key → Lưu key trên thiết bị**, or in the plugin's Settings. This key is separate from the DeepSeek chat key. Choose **Deepgram Audio Language** in Settings: English (default), Vietnamese, or multilingual for mixed recordings.
3. Run `/deepseek-transcript`. The **Audio & Dictation** sidebar first checks saved Rem data and the local cache. Opening a command never calls recognition automatically. Click **Nhận diện audio** to send the recording to **Deepgram Nova-3** with word timestamps and utterances. The completed result is saved below the command as a **Transcript** header with one readable transcript Rem (no timestamps) and one JSON code-block Rem containing reusable timing data. Existing notes are preserved.
4. For long recordings, requests use contiguous 110-second chunks. Cancel/resume keeps completed chunks and their word timestamps on this device. Running the command again opens its cached result; **Nhận diện lại (gọi API)** explicitly starts another paid transcription.
5. Run `/deepseek-dictation` on the audio, its saved code block, the readable transcript, or its Transcript header. Each exercise is **one sentence**, and playback always covers the **whole sentence**. **Điền từ / cụm** randomly selects non-overlapping gaps, prioritizing a bundled [2,000-entry IELTS study selection](docs/vocabulary-sources.md); **Toàn bộ câu** blanks every word. Choose up to 1/2/3 gaps and use **Đổi blank** to redraw them without an API call. **Enter** checks; pressing Enter again focuses the next blank or advances to the next sentence after the last blank. **Space** moves between fields; **Backspace** in an empty field goes back; **F2** or **Ctrl/⌘+Space** replays the sentence; **Esc** stops; **Alt+←/→** changes sentence; **Ctrl/⌘+Enter** goes next. Practice never calls ASR.

Deepgram returns **word start/end times in seconds** and timed utterances. Chunk-relative times are converted to offsets in the original full recording, then cached and included in the saved code block and JSON export. The sidebar shows utterance times; the readable Rem has no timestamp labels. Old transcripts remain readable. Click **Lưu transcript + dữ liệu** to save their existing timing to Rem without another API call. Only recognize them again if word timing is missing. See [timestamp behavior and data format](docs/audio-dictation.md).

**Deepgram Base URL** defaults to `https://api.deepgram.com`; `/v1/listen` is appended automatically. The plugin sends binary WAV with `Authorization: Token <Deepgram key>`. DeepSeek chat keys and legacy DeepSeek ASR settings are never reused for transcription. Only configure a proxy you trust with your key/audio. If a RemNote audio URL cannot be downloaded (CORS/private/expired), choose the same original audio in **File thay thế**. Browser codec support determines which input formats can be decoded; WAV is a fallback. Inputs are limited to 100 MiB before decoding; very long audio also depends on browser memory. Replacing the input file starts transcription from the beginning.

Partial jobs remain in **device-local** storage. Completed transcripts and timestamps also sync through the **JSON code-block Rem**; a small synced pointer lets another browser locate it even if the Transcript header moves. After RemNote has synced, run `/deepseek-dictation` from the code block or original audio to practice without an API key or another recognition request. Missing/corrupt synced data reports an error; it does not silently call ASR. Keep the code block and original recording. A replacement playback file remains device-local; choose it again on the other browser if the original audio URL is inaccessible. No external alignment service is contacted automatically.

Validation: `npm run check-types`, `npm test`, `npm run test:audio`, and `npm run test:runjs`.

1. Install dependencies:
   ```bash
   npm install
   ```
2. Start the local dev server (default `http://localhost:8080`):
   ```bash
   npm run dev
   ```
3. Load into RemNote:
   - Open RemNote → **Settings** → **Plugins** → **Build** tab.
   - Click **Develop from localhost** and enter `http://localhost:8080`.
4. Configure your DeepSeek API key:
   - Click the **DeepSeek Tutor** tab in the Right Sidebar → click **🔑** → paste your `sk-...` key and click **Test kết nối** (or configure it in **Settings → Plugins → DeepSeek Explain & Tutor**).

## Troubleshooting Native mode

The **Native mode** switch belongs to RemNote. Setting `requestNative: true` requests that mode; plugin code cannot enable the switch or grant itself Native access. See [RemNote's plugin permissions documentation](https://plugins.remnote.com/advanced/permissions).

- For local development, open `http://localhost:8080/manifest.json` and check that the plugin ID is `deepseek_explain_tutor` and `requestNative` is `true`.
- Reload RemNote after changing the manifest, then reopen the plugin settings. If a localhost installation still shows the old configuration, record your plugin settings and reconnect the development plugin through **Settings → Plugins → Build → Develop from localhost** with `http://localhost:8080`. This lets RemNote read the current manifest again; it does not guarantee Native access.
- For an uploaded or marketplace installation, check that the installed release contains the updated manifest. Changing a local file does not update an already installed release.
- If the switch remains disabled with the current manifest, check RemNote's installation/review status. The plugin supports sandboxed operation while Native access is unavailable.

## Production Build & Packaging

```bash
npm run check-types
npm run build
```

This validates `public/manifest.json`, compiles production bundles into `dist/`, and packages `PluginZip.zip`.

## Online hosting for personal use

The production plugin is a static website. It calls DeepSeek directly using the key you configure inside RemNote; no DeepSeek key belongs in hosting environment variables or the build.

### Vercel

`vercel.json` builds the plugin into `dist/` and adds cross-origin headers for RemNote. Deploy from this project directory:

```bash
vercel login
vercel --prod
```

**Hosting is deployed, but direct remote installation is not working in the tested RemNote Web version.** The domain `localhost-remnote-deepseek-tutor.vercel.app` is attached to the Vercel project and follows production deployments. Its HTTPS manifest and bundles are publicly accessible.

Testing **Settings → Plugins → Build → Develop from localhost** with `https://localhost-remnote-deepseek-tutor.vercel.app/` loaded the manifest and displayed an installation success message. However, the installed entry appeared under **Manage**, not **Build**, and RemNote requested its runtime from `www.remnoteplugins.com/<plugin-id>/1.0.0/index.js`, which returned `403`. The plugin's Marketplace details returned `This plugin is not available`. Installation success therefore did not mean that RemNote was running the Vercel-hosted plugin.

The HTTP version was also tested. Chrome initially blocked it as mixed content. After temporarily allowing insecure content only for `www.remnote.com` with user approval, the manifest installed, but RemNote still fetched runtime assets from its own CDN and failed with `403`. The browser permission was restored to **Block (default)** and the unused online test installation was removed. Changing the URL prefix and plugin ID did not produce a working remote development installation.

Vercel runs `npm run build:online`, which gives only the hosted build the ID `deepseek_explain_tutor_online` and name `DeepSeek Explain & Tutor (Online)`. This avoids a duplicate-ID error if the marketplace/uploaded plugin `deepseek_explain_tutor` is already installed. Local development and ZIP builds retain the original ID. Settings are separate for the online ID, so enter your API key again inside RemNote.

For use without a local server, use RemNote's official plugin upload/review process. The developer URL workaround above remains unsuccessful; it should not be presented as a working installation method. Keeping a localhost service running remains the verified development workflow.

An experimental Chrome/Edge extension can redirect this plugin's failed CDN asset requests to the Vercel deployment. Build the small personal-use ZIP with `npm run build:extension`; installation and limitations are in [the extension README](extension/remnote-vercel-bridge/README.md). URL-scope tests pass, but the extension has not yet been run in the browser and its RemNote SDK connection remains unverified. It does not grant Native access or replace RemNote's official review process.

Opening the URL directly may display `Widget ID not specified.` This is expected: RemNote supplies `widgetName` when loading a widget. To check the deployment independently, open `/manifest.json` and verify that the online ID is `deepseek_explain_tutor_online`.

RemNote must be able to fetch the production files without a Vercel login screen. If deployment protection intercepts the production URL, adjust protection for this plugin project before connecting it. Local-only API keys may need to be entered again after the plugin's origin changes.

### Heroku

`Procfile` runs `npm start`; `server.cjs` serves only `dist/` on `0.0.0.0` using Heroku's `PORT`. The `heroku-postbuild` script checks types and builds production files before development dependencies are pruned.

Deploy this repository with the Heroku Node.js buildpack. The same RemNote localhost URL restriction applies to Heroku hosting. Heroku dynos require a paid plan; see [Heroku pricing](https://www.heroku.com/pricing).

To verify production hosting locally:

```bash
npm run check-types
npm run build:web
npm run test:hosting
npm start
```
