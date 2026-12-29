# Audio transcription and timestamped dictation

Research checked 2026-12-29. The implementation uses the RemNote SDK already installed by this project; it adds no audio or alignment dependency.

## Commands and data flow

`/deepseek-transcript` resolves the editor's text selection or focused Rem. It accepts inline audio, audio-file powerups, and clip containers whose player is a child/reference. An indented blank Rem directly under a recording resolves the containing audio parent. Otherwise the command checks its immediately preceding sibling. Portal-visible order takes precedence; if the SDK omits the current Rem or returns no visible siblings, the resolver uses the documented ordered `parent.children` or sibling-position API. It does not scan the whole document looking for arbitrary recordings. Container traversal is bounded; ambiguous recordings require selecting the actual player.

Recording/upload pills in `rn-editor__rem_sources` attach the recording as a **Source**. The resolver follows `rem.getSources()` to the source file Rem even when the Audio Clip has only plain-text title and zero children, and reads inline audio elements, native RemNote Audio Recording powerups (`au`, slot `a` S3 keys or URLs), and `UploadedFile` (`f`) powerups. File identity is retained for validation before insertion. Multiple distinct audio Sources require selecting the recording itself.

If resolution fails, the sidebar exposes **Chi tiết lỗi tìm audio** with Rem IDs, sibling strategy, rich-text element kinds, source IDs/counts and source lookup failures. It excludes file URLs, note text, recording content and API keys. This helps investigate differences between live RemNote versions without sending a recording to ASR.

The sidebar consumes explicit command requests once. Merely opening a sidebar, reopening a completed job, or starting dictation does not call ASR. Downloads do not receive the API key. The key is sent only to the configured Speech-to-Text endpoint, independently of the chat base URL. Errors do not expose raw upstream bodies.

The browser decodes the source with Web Audio, averages channels, and resamples to 16 kHz. Each request contains a mono PCM16 WAV covering at most 110 seconds (about 3.36 MiB), under the API's documented 120-second and 8-MiB limits. Requests are sequential. Completed chunks are checkpointed locally and are reused when resuming the same source URL/duration. A manually selected replacement file starts a fresh job. Boundaries currently fall at fixed offsets; words straddling a boundary can be less accurate. Silence-aware chunk boundaries are a possible later improvement.

The completed text is inserted into a new Transcript Rem below the original command Rem. Its child Rems show original audio offsets for each processing chunk. The source and target are checked again before insertion. Partial insertion keeps its header and completed-child count for retries. Nothing replaces existing user text.

RemNote references: [Command / quickCode](https://plugins.remnote.com/api/interfaces/Command), [FocusNamespace](https://plugins.remnote.com/api/classes/FocusNamespace), [Rem tree and insertion methods](https://plugins.remnote.com/api/classes/Rem), [RichTextAudioInterface](https://plugins.remnote.com/api/modules#richtextaudiointerface).

## What timestamps are actually available?

| Source | Available timing | Use in dictation |
| --- | --- | --- |
| DeepSeek `/v1/tools/asr` | Response has `text`, `duration_ms`, `request_id`; no documented word or sentence timing | Transcript; replay the actual containing processing chunk |
| Imported `segments[]` | Actual start/end for a phrase or utterance | Replay its segment for exercises inside it |
| Imported `words[]` / WhisperX nested words | Actual start/end per token | Replay a word, or group words into phrases/sentences |

The [DeepSeek ASR guide](https://api-docs.deepseek.com/guides/asr/) documents Vietnamese recognition, auto language detection, accepted file encodings, limits, and response fields. `duration_ms` is the duration of the uploaded file, not an alignment map. Dividing a duration evenly among words would give misleading playback, so the plugin never does that.

## Alignment approach for an automatic next step

The preferred architecture is **ASR → review transcript → forced alignment against the same audio → import/cache words**. This separates recognition quality from timing. Word bounds then compose into larger exercise ranges without another chat request.

[WhisperX](https://github.com/m-bain/whisperX) uses wav2vec2-based alignment. Its current [language mapping](https://github.com/m-bain/whisperX/blob/main/whisperx/alignment.py) includes English and Vietnamese. It can run outside RemNote on CPU/GPU; it is not bundled into this browser plugin. Some words (numbers, symbols, vocabulary outside the alignment model) may lack usable timings. Review or correct those outputs before import; the strict importer rejects missing/invalid word times rather than pretending they are aligned. Accuracy still needs testing on the user's English/Vietnamese recordings.

For an automatic integration, use a separately configured alignment backend receiving audio plus reviewed transcript and returning `words[]`. It needs explicit connection settings, audio/source identity, job status/cancel, and measured timing quality. This change does not upload audio to an additional service or install model weights.

OpenAI's [file transcription guide](https://developers.openai.com/api/docs/guides/speech-to-text) also documents word/segment timestamps with legacy `whisper-1` and `verbose_json`. The currently published guide marks those legacy models for shutdown on 2027-02-26. It is therefore not a good new dependency for this feature without checking a supported replacement's timing contract.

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

- **Word:** one imported timestamp token (for Vietnamese, commonly a space-delimited syllable rather than a linguistic word).
- **Phrase:** group up to the selected 3/5/8/10 tokens; end earlier at punctuation or a pause of at least 0.6 seconds.
- **Sentence:** group until sentence-ending punctuation, a pause of at least one second, or a 40-token safety cap.
- Without word timing, split textual exercises but replay their containing segment/chunk. The UI states that coarser playback explicitly.
- Clip playback uses the original media clock plus small edge padding; it stops at the actual end even when playback speed changes or the network stalls. Looping leaves a short pause between repeats. The next exercise does not auto-play.
- Answers are hidden until checking/revealing. Checking ignores punctuation and case, keeps diacritics, and reports token edit distance (insertions/deletions/substitutions). It does not treat spelling errors as pronunciation judgments.

## Verification and remaining integration check

Automated tests cover audio source resolution, WAV bytes and limits, multipart authentication, checkpoint/resume, preservation of notes, idempotent insertion and partial-save retry, timestamp validation, exercise ranges, accent-aware scoring, and hidden answers. They use mocked ASR and RemNote objects; no user key or paid transcription is needed.

An offline Chrome fixture also verified hidden/revealed answers, checking and navigation, real media-clock stopping at word boundaries at 1× and 0.5×, loop cancellation, alignment import, and reopening a cached command without a fetch. Layout inspection at 1440/768/390 pixels passed with no findings. The fixture uses silent audio and test-only text; it does not test recognition quality. `npm run preview:audio` builds that fixture under `.taste-skill/transcript/preview/` for local inspection.

Live integration still needs a real recording in RemNote to verify its media URL/CORS, native vs. sandbox codec availability, ASR access on the configured account, and recognition/timing quality. The file replacement UI handles inaccessible media URLs. Input is capped at 100 MiB before decode; decoded audio memory is an additional browser limit. No server is introduced.

UI follows the design-taste-frontend app guidance: Achromatic ledger, seed `1557379870`; RemNote retains the outer shell, font, and theme. The audio time range is the signature element; the screen's question is “What did I hear, and can I type it?”. No sample transcript is shipped as user data.
