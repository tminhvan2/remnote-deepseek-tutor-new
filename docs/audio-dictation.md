# Audio transcription and timestamped dictation

Deepgram API documentation checked 2026-12-30. The implementation uses the RemNote SDK already installed by this project; it adds no audio or alignment dependency.

## Commands and data flow

`/deepseek-transcript` resolves the editor's text selection or focused Rem. It accepts inline audio, audio-file powerups, and clip containers whose player is a child/reference. An indented blank Rem directly under a recording resolves the containing audio parent. Otherwise the command checks its immediately preceding sibling. Portal-visible order takes precedence; if the SDK omits the current Rem or returns no visible siblings, the resolver uses the documented ordered `parent.children` or sibling-position API. It does not scan the whole document looking for arbitrary recordings. Container traversal is bounded; ambiguous recordings require selecting the actual player.

Recording/upload pills in `rn-editor__rem_sources` attach the recording as a **Source**. The resolver follows `rem.getSources()` to the source file Rem even when the Audio Clip has only plain-text title and zero children, and reads inline audio elements, native RemNote Audio Recording powerups (`au`, slot `a` S3 keys or URLs), and `UploadedFile` (`f`) powerups. File identity is retained for validation before insertion. Multiple distinct audio Sources require selecting the recording itself.

If resolution fails, the sidebar exposes **Chi tiết lỗi tìm audio** with Rem IDs, sibling strategy, rich-text element kinds, source IDs/counts and source lookup failures. It excludes file URLs, note text, recording content and API keys. This helps investigate differences between live RemNote versions without sending a recording to ASR.

The sidebar consumes command requests once and first checks synced Rem data and the local cache. Opening the sidebar or either command never starts recognition automatically; the user clicks **Nhận diện audio** / **Tiếp tục nhận diện** / **Nhận diện lại (gọi API)** to call ASR. Downloads do not receive the API key. The key is sent only to the configured Speech-to-Text endpoint, independently of the chat base URL. Errors do not expose raw upstream bodies.

The browser decodes the source with Web Audio, averages channels, and resamples to 16 kHz. Each request contains a binary mono PCM16 WAV covering at most 110 seconds (about 3.36 MiB). The 110-second / 8-MiB bounds are plugin limits to keep retries and memory manageable, not Deepgram API limits. Requests are sequential. Completed chunks and alignment are checkpointed locally and reused only for the same source Rem, URL, decoded duration, provider, endpoint and language. A manually selected replacement file starts a fresh job. Boundaries currently fall at fixed offsets; words straddling a boundary can be less accurate.

The completed result is inserted into a Transcript header below the original command Rem. It has one readable child containing the full transcript **without timestamps**, plus a code-block child containing portable JSON. The source and target are checked before insertion. Partial insertion remembers the header and each created child for retry. Older timestamp children are retained when upgrading an existing header, so edits are preserved. Nothing replaces existing user notes.

## Saving and opening on another browser

The code block is data, not executable JavaScript. Its `format` is `remnote-audio-dictation`, schema `version` is 1, and it contains source/target Rem IDs, original audio URL, duration, transcript text, processing chunks, words, segments and update time. Explicitly whitelisted fields exclude keys, API configuration and local job state. The code block is capped at 4 MiB of JSON text. It syncs like any Rem, while plugin synced storage keeps only its Rem ID indexed by source audio Rem.

After RemNote sync completes, `/deepseek-dictation` works from the original audio, the JSON code block, the readable transcript, or the Transcript header. On pages with multiple recordings, the sticky **Tải tại con trỏ** button in the sidebar reloads whichever audio clip or saved transcript the active cursor is currently on (using a session-cached editor Rem fallback if clicking the sidebar blurs editor focus), without calling ASR. The plugin validates the schema, source identity, ranges and ordering, then caches the record on the new browser. It reads the audio URL from the current source Rem so renewed query parameters work; a different file path is rejected. The synced index finds moved headers, with a bounded nearby-Rem lookup as fallback. No knowledge-base-wide scan or code evaluation is used.

If the indexed code block has not synced yet, has been deleted or is corrupt, the plugin reports that state and never falls back to a paid API call. Choose recognition explicitly only when you intend to create a new transcript. Keep the code block and original recording. The code block carries transcript/audio information, so it shares the same visibility as its enclosing Rem document; API keys are not included.

For a previously completed local transcript, **Lưu transcript + dữ liệu** upgrades it to the readable Rem plus code block using its existing timing. Recognition is unnecessary if word timing already exists. Imports save updated alignment back into the same code block. Partial ASR checkpoints and replacement playback files remain local to the device.

RemNote references: [Command / quickCode](https://plugins.remnote.com/api/interfaces/Command), [FocusNamespace](https://plugins.remnote.com/api/classes/FocusNamespace), [Rem tree and insertion methods](https://plugins.remnote.com/api/classes/Rem), [RichTextAudioInterface](https://plugins.remnote.com/api/modules#richtextaudiointerface).

## Deepgram API and key configuration

Create a key in the [Deepgram console](https://console.deepgram.com). Enter it in **Audio & Dictation → Deepgram API Key** to store it only on this device, or use **Settings → Plugins → DeepSeek Explain & Tutor → Deepgram API Key**. A nonempty device key takes precedence; deleting it falls back to the Settings key. DeepSeek chat keys are never read for audio requests. Legacy `deepseek-transcription-base-url` is ignored so a new Deepgram key is not sent to the old ASR host.

**Deepgram Base URL** defaults to `https://api.deepgram.com`. Only change it to a trusted Deepgram-compatible proxy; it receives your key and recording. The endpoint builder accepts a root, `/v1`, or `/v1/listen`, and rejects credentials, query strings and fragments in the base URL.

The plugin calls `POST /v1/listen?model=nova-3&language=en&punctuate=true&utterances=true`, using `Authorization: Token <key>` and `Content-Type: audio/wav`. **Deepgram Audio Language** can be `en` (default), `vi`, or `multi`. This setting is independent of the Tutor's explanation language. Punctuation is requested for sentence grouping; smart formatting is left off to keep exercise answers closer to spoken words.

References: [binary audio upload and authentication](https://developers.deepgram.com/docs/pre-recorded-audio), [API response and word times](https://developers.deepgram.com/reference/speech-to-text/listen-pre-recorded), [utterance timing](https://developers.deepgram.com/docs/utterances), [Nova-3 languages](https://developers.deepgram.com/docs/models-languages-overview).

## Available timestamps

| Source | Available timing | Use in dictation |
| --- | --- | --- |
| Deepgram Nova-3 | `results.channels[0].alternatives[0].words[]` with `start`, `end`, `word` and optional `punctuated_word`; `results.utterances[]` with transcript/start/end | Automatic word replay, or group word bounds into phrases/sentences |
| Cached legacy transcript | Processing chunk offsets; optionally imported alignment | Preserved without an automatic paid call; explicitly recognize again for Deepgram timing |
| Imported `segments[]` | Actual start/end for a phrase or utterance | Replay its segment for exercises inside it |
| Imported `words[]` / WhisperX nested words | Actual start/end per token | Replay a word, or group words into phrases/sentences |

Deepgram word and utterance times are relative to each uploaded chunk. Before checkpointing, the plugin validates finite, ordered ranges, then adds the chunk's original start offset. Aggregate `record.words` and `record.segments`, plus each chunk's alignment, use full-recording seconds. Resume rebuilds these aggregates from accepted completed chunks, avoiding duplicate timing. Nonempty transcripts missing usable word timing fail clearly; silent chunks with an empty transcript and word list are valid. No timings are inferred from text length. JSON exports include the normalized timing but never the API key.

## Supported import shape

Start/end are **seconds relative to the original full recording**, not milliseconds or chunk-relative times. Use the same audio, with no trimming/respeeding between transcription and alignment.

```json
{
  "words": [
    { "word": "Please", "start": 0.12, "end": 0.45 },
    { "word": "open", "start": 0.48, "end": 0.81 },
    { "word": "it.", "start": 0.85, "end": 1.12 }
  ],
  "segments": [
    { "text": "Please open it.", "start": 0.12, "end": 1.12 }
  ]
}
```

WhisperX `segments[].words[]` is also accepted. The importer rejects non-numeric, negative, unordered, overlapping, empty, and out-of-audio ranges. Small rounding tolerances are allowed. Imported text becomes the exercise answer; the original transcript Rem is not rewritten. To change alignment granularity, import a new JSON with the desired lists.

## Exercise behavior

- Each exercise corresponds to one sentence. **Both modes always replay the full sentence**, from its first spoken word to its last, with the existing small edge padding. Gaps never set audio bounds. Where punctuation is present, an internal pause does not split a sentence; unpunctuated speech can fall back to a 1.5-second pause, with a 100-token safety cap.
- **Điền từ / cụm:** choose randomized non-overlapping gaps from a bundled [2,000-entry study vocabulary](vocabulary-sources.md): 957 NAWL academic headwords, 843 NGSL content headwords and 200 curated collocations, with recognition aliases for spelling/inflection. Interactive badges directly in the Dictation sidebar default to **NAWL 1.2 (957)** and let the learner pick **Tất cả (2.000)** or any combination of **NAWL 1.2 (957)**, **NGSL 1.2 (843)**, and **Cụm luyện (200)**, with inline CC BY-SA 4.0 attribution. Prefer real multiword matches up to the selected 3/5/8-word limit. Surrounding words stay visible. Up to 1/2/3 gaps are configurable; short sentences use fewer. **Bỏ qua câu thường** is enabled by default (skipping sentences that have no matching vocabulary blank); turning it off falls back to other content words. For Vietnamese, a timestamp token is commonly a space-delimited syllable rather than a linguistic word.
- **Toàn bộ câu:** blank every word in the current sentence.
- A session seed keeps blanks stable during typing, checking, replaying and navigation. **Đổi blank** redraws gaps in the current sentence; it never calls ASR or changes the saved transcript/timestamps.
- Without word timing, split textual exercises but replay their containing segment/chunk. The UI states that coarser playback explicitly.
- Clip playback uses the original media clock plus small edge padding; it stops at the actual end even when playback speed changes or the network stalls. Looping leaves a short pause between repeats. **Tự phát audio trong câu** is enabled by default inside the player card so moving to a sentence automatically plays it (and can be toggled off at any time).
- Answers are hidden until checking/revealing. Checking ignores punctuation and case, keeps diacritics, and reports token edit distance (insertions/deletions/substitutions). It does not treat spelling errors as pronunciation judgments.
- Enter checks the active field, or all fields when all answers have been entered. Enter again on a checked field focuses the next blank; after the last blank it advances to the next sentence and focuses the first input. Editing a checked answer marks that field unchecked. Unchecked answers are not revealed when checking a different field. Navigation buttons explicitly use `type="button"` and handled keys stop propagation, avoiding accidental submission to a surrounding native RemNote form.
- Space moves to the next word field; Backspace in an empty field goes back; Tab/Shift+Tab follow normal focus order; F2 replays the full sentence while preserving the active blank; Ctrl/Command+Space replays only the active blank's spoken word (falling back to the sentence/segment when word timing is unavailable) while preserving focus; Escape cancels playback and pending repeats; Alt+Left/Right changes sentence; Ctrl/Command+Enter advances. IME composition events are left alone.
- The panel owns a viewport-bounded vertical scroll area in both native and iframe modes; it does not rely on an outer RemNote container to scroll. The audio tab uses a separate headphones/waveform mark.

## Verification and remaining integration check

Automated tests cover audio source resolution, WAV bytes and plugin limits, binary Deepgram upload and Token authentication, separate key settings, response validation, silence, checkpoint/resume with absolute word/utterance offsets, restart on language/provider/file changes, preservation of notes, idempotent insertion and partial-save retry, portable schema/credential exclusion, restore after clearing local storage and moving a header, corrupt/missing data, saved-code commands, gap/sentence ranges, accent-aware scoring, and hidden answers. They use mocked Deepgram and RemNote objects; no user key or paid transcription is needed.

An offline Chrome fixture verifies gap/sentence inputs, Enter check/advance across blanks and sentences, button and Alt-key navigation, focus on the next input, active-input preservation during replay, a full sentence playing beyond the hidden word's bounds and stopping at the real sentence end, 0.5× speed, random redraws, inflected IELTS phrase matching, IME guards and no API requests. Earlier checks cover local key controls and real wheel scrolling through a long transcript. Layouts are checked at 1440/768/450/390 pixels. The fixture uses silent audio and test-only text; it does not test recognition quality. `npm run preview:audio` builds that fixture under `.taste-skill/transcript/preview/` for local inspection; `?ielts` selects the IELTS regression fixture.

Live Deepgram integration still needs a real recording in RemNote and a configured Deepgram key to verify its media URL/CORS, native vs. sandbox codec availability, account access, and recognition/timing quality. API timestamps are model estimates; recording quality affects clip accuracy. The file replacement UI handles inaccessible media URLs. Input is capped at 100 MiB before decode; decoded audio memory is an additional browser limit. No server is introduced.

UI retains the existing Achromatic ledger direction (seed `1557379870`), RemNote font/theme and outer shell. The user's practice references supply the green audio control and active word underline; sentence-context gaps are the signature element. The screen's question is “What did I hear, and can I type it?”. No sample transcript is shipped as user data.
