# Audio transcription and timestamped dictation

Deepgram API documentation checked 2026-12-30. The implementation uses the RemNote SDK already installed by this project; it adds no audio or alignment dependency.

## Commands and data flow

`/deepseek-transcript` resolves the editor's text selection or focused Rem. It accepts inline audio, audio-file powerups, and clip containers whose player is a child/reference. An indented blank Rem directly under a recording resolves the containing audio parent. Otherwise the command checks its immediately preceding sibling. Portal-visible order takes precedence; if the SDK omits the current Rem or returns no visible siblings, the resolver uses the documented ordered `parent.children` or sibling-position API. It does not scan the whole document looking for arbitrary recordings. Container traversal is bounded; ambiguous recordings require selecting the actual player.

Recording/upload pills in `rn-editor__rem_sources` attach the recording as a **Source**. The resolver follows `rem.getSources()` to the source file Rem even when the Audio Clip has only plain-text title and zero children, and reads inline audio elements, native RemNote Audio Recording powerups (`au`, slot `a` S3 keys or URLs), and `UploadedFile` (`f`) powerups. File identity is retained for validation before insertion. Multiple distinct audio Sources require selecting the recording itself.

If resolution fails, the sidebar exposes **Chi tiết lỗi tìm audio** with Rem IDs, sibling strategy, rich-text element kinds, source IDs/counts and source lookup failures. It excludes file URLs, note text, recording content and API keys. This helps investigate differences between live RemNote versions without sending a recording to ASR.

The sidebar consumes explicit command requests once. Merely opening a sidebar, reopening a completed job, or starting dictation does not call ASR. Downloads do not receive the API key. The key is sent only to the configured Speech-to-Text endpoint, independently of the chat base URL. Errors do not expose raw upstream bodies.

The browser decodes the source with Web Audio, averages channels, and resamples to 16 kHz. Each request contains a binary mono PCM16 WAV covering at most 110 seconds (about 3.36 MiB). The 110-second / 8-MiB bounds are plugin limits to keep retries and memory manageable, not Deepgram API limits. Requests are sequential. Completed chunks and alignment are checkpointed locally and reused only for the same source Rem, URL, decoded duration, provider, endpoint and language. A manually selected replacement file starts a fresh job. Boundaries currently fall at fixed offsets; words straddling a boundary can be less accurate.

The completed text is inserted into a new Transcript Rem below the original command Rem. Its child Rems show original audio offsets for each processing chunk. The source and target are checked again before insertion. Partial insertion keeps its header and completed-child count for retries. Nothing replaces existing user text.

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

- **Word:** one Deepgram or imported timestamp token (for Vietnamese, commonly a space-delimited syllable rather than a linguistic word).
- **Phrase:** group up to the selected 3/5/8/10 tokens; end earlier at punctuation or a pause of at least 0.6 seconds.
- **Sentence:** group until sentence-ending punctuation, a pause of at least one second, or a 40-token safety cap.
- Without word timing, split textual exercises but replay their containing segment/chunk. The UI states that coarser playback explicitly.
- Clip playback uses the original media clock plus small edge padding; it stops at the actual end even when playback speed changes or the network stalls. Looping leaves a short pause between repeats. The next exercise does not auto-play.
- Answers are hidden until checking/revealing. Checking ignores punctuation and case, keeps diacritics, and reports token edit distance (insertions/deletions/substitutions). It does not treat spelling errors as pronunciation judgments.

## Verification and remaining integration check

Automated tests cover audio source resolution, WAV bytes and plugin limits, binary Deepgram upload and Token authentication, separate key settings, response validation, silence, checkpoint/resume with absolute word/utterance offsets, restart on language/provider/file changes, preservation of notes, idempotent insertion and partial-save retry, exercise ranges, accent-aware scoring, and hidden answers. They use mocked Deepgram and RemNote objects; no user key or paid transcription is needed.

An offline Chrome fixture also verified hidden/revealed answers, checking and navigation, real media-clock stopping at word boundaries at 1× and 0.5×, loop cancellation, alignment import, and reopening a cached command without a fetch. Layout inspection at 1440/768/390 pixels passed with no findings. The fixture uses silent audio and test-only text; it does not test recognition quality. `npm run preview:audio` builds that fixture under `.taste-skill/transcript/preview/` for local inspection.

Live Deepgram integration still needs a real recording in RemNote and a configured Deepgram key to verify its media URL/CORS, native vs. sandbox codec availability, account access, and recognition/timing quality. API timestamps are model estimates; recording quality affects clip accuracy. The file replacement UI handles inaccessible media URLs. Input is capped at 100 MiB before decode; decoded audio memory is an additional browser limit. No server is introduced.

UI follows the design-taste-frontend app guidance: Achromatic ledger, seed `1557379870`; RemNote retains the outer shell, font, and theme. The audio time range is the signature element; the screen's question is “What did I hear, and can I type it?”. No sample transcript is shipped as user data.
