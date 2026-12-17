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
