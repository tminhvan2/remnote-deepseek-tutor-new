# IELTS Study 2000: sources and use

This is a local study selection for dictation practice, not an official IELTS syllabus or a guarantee of any band score. It contains exactly **2,000 entries**:

- 957 academic headwords from the **New Academic Word List 1.2 (NAWL)**.
- 843 high-frequency content headwords from the **New General Service List 1.2 (NGSL)**, after filtering basic function words and duplicates.
- 200 locally curated study collocations, covering education, environment, health, work, technology, transport, economics and common academic expressions.

Spelling and inflection variants are recognition aliases, not additional entries. Phrase matching also uses the source word forms, so `conducted research` can match `conduct research`. No dictionary definitions or example sentences were copied. Matching and random selection run in the browser without an AI request.

## Source material and attribution

NGSL and NAWL are by **Charles Browne, Brent Culligan and Joseph Phillips**. The official pages publish both lists under **Creative Commons Attribution-ShareAlike 4.0 International**:

- [NGSL 1.2: description, downloads and license](https://www.newgeneralservicelist.com/new-general-service-list)
- [NAWL 1.2: description, downloads and license](https://www.newgeneralservicelist.com/new-academic-word-list)
- [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)

The adapted vocabulary data, including the curated phrases, is distributed under CC BY-SA 4.0. This data license is separate from the application code's existing license. Changes consist of selecting a subset of NGSL, excluding basic function words, retaining NAWL, adding the curated phrases, normalizing aliases and converting the data to JSON/TypeScript. The public JSON preserves the attribution, license URL, source download URLs and SHA-256 hashes of all four source CSVs.

Download the adapted data at `/vocabulary/ielts-study-2000.json` on the plugin host. The source phrase file is `data/ielts-study-phrases.txt`; the generated bundle is `src/data/ieltsVocabulary.ts`.

## Rebuilding

Python's standard library is sufficient. No dependencies or paid services are used:

```powershell
python scripts/build-ielts-vocabulary.py --download --source-dir .taste-skill/vocabulary
```

To reuse previously downloaded source files, omit `--download`. Official CSVs use a mixture of UTF-8 and Windows-1252; the builder decodes these explicitly and writes UTF-8 output. The source statistics files supply frequency ranks. The teaching files supply spelling and inflection variants. Generation asserts the entry count; audio tests also assert the 957/843/200 split and uniqueness.

## Gap selection

Each exercise represents one sentence. In word mode, matching academic/general content words are candidates. In phrase mode, the curated multiword expressions are preferred up to the chosen length, followed by individual vocabulary matches. A seeded shuffle selects non-overlapping gaps among candidates, preserving their order in the sentence. Up to 1/2/3 gaps can be requested; short sentences use fewer. Sentences without a vocabulary match fall back to other content words rather than preferentially hiding isolated articles/prepositions.

A session seed keeps the same gaps while typing, checking, replaying and navigating. **Đổi blank** draws another selection for the current sentence without calling Deepgram. A new browser session can draw different blanks from the same saved transcript; the original transcript/timestamps remain reusable.

Audio always spans the whole sentence. The selected gaps never determine playback start/end. Enter checks the active field (or all fields once everything has been filled); Enter on an already checked field focuses the next blank, or advances to the next sentence after the last blank. The next sentence activates its first input.
