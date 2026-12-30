"""Build the bundled study list from official NGSL/NAWL 1.2 CSVs, not a paid API.

python scripts/build-ielts-vocabulary.py --download --source-dir .taste-skill/vocabulary
Omit --download to reproduce from already downloaded CSVs.
"""
import argparse
import csv
import hashlib
import json
import io
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent
FILES = ["NAWL_12_stats.csv", "NAWL_12_lemmatized_for_teaching.csv",
         "NGSL_12_stats.csv", "NGSL_12_lemmatized_for_teaching.csv"]
STOP = set("""a an the be am is are was were been being have has had having do does did done doing
i me my mine myself you your yours yourself he him his himself she her hers herself
it its itself we us our ours ourselves they them their theirs themselves
this that these those who whom whose which what when where why how
of to in on at by for from with without into onto upon over under above below
and or but nor if so than then as because though although while until unless whether
not no yes all any some each every both either neither other another such same
can could may might must shall should will would ought also just very quite too
only even ever never always often sometimes already yet still again once twice
here there now ago today tomorrow yesterday much many more most less least few little
first second third next last one two three four five six seven eight nine ten
own well about after before through between among during along across around toward towards
up down out off back away together apart else otherwise perhaps really almost rather
seem become get go come say tell ask know think mean want need use let like really
""".split())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source-dir", type=Path, default=ROOT / ".taste-skill/vocabulary")
    parser.add_argument("--download", action="store_true")
    args = parser.parse_args()
    args.source_dir.mkdir(parents=True, exist_ok=True)
    if args.download:
        for name in FILES:
            request = Request(f"https://www.newgeneralservicelist.com/s/{name}", headers={"User-Agent": "RemNote vocabulary builder"})
            with urlopen(request, timeout=45) as response:
                (args.source_dir / name).write_bytes(response.read())

    def source_file(name):
        raw = (args.source_dir / name).read_bytes()
        try:
            text = raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = raw.decode("cp1252")
        return io.StringIO(text)

    def stats(name, word_key, rank_key):
        with source_file(name) as file:
            return sorted(csv.DictReader(file), key=lambda row: int(row[rank_key]))

    def families(name):
        result = {}
        with source_file(name) as file:
            for row in csv.reader(line for line in file if line.strip() and not line.startswith("#")):
                terms = [word.strip().lower() for word in row if word.strip()]
                if terms:
                    result[terms[0]] = sorted(set(result.get(terms[0], []) + terms))
        return result

    phrases = [line.strip() for line in (ROOT / "data/ielts-study-phrases.txt").read_text(encoding="utf-8").splitlines()
               if line.strip() and not line.startswith("#")]
    assert len(phrases) == len(set(phrases)) == 200, f"Expected 200 distinct phrases, got {len(phrases)}"
    entries = []
    seen = set()
    all_forms = {}
    for kind, name, word_key, rank_key, form_name in [
        ("academic", FILES[0], "Word", "Rank", FILES[1]),
        ("general", FILES[2], "Lemma", "SFI Rank", FILES[3]),
    ]:
        forms = families(form_name)
        all_forms.update(forms)
        for row in stats(name, word_key, rank_key):
            term = row[word_key].strip().lower()
            if term in seen or (kind == "general" and (term in STOP or len(term) < 3)):
                continue
            if kind == "general" and len(entries) >= 1800:
                break
            seen.add(term)
            entries.append([term, sorted(set([term] + forms.get(term, []))), kind])
    assert len(entries) == 1800
    phrase_forms = {token: all_forms[token] for token in sorted(set(" ".join(phrases).split())) if token in all_forms}
    sources = [{"url": f"https://www.newgeneralservicelist.com/s/{name}",
                "sha256": hashlib.sha256((args.source_dir / name).read_bytes()).hexdigest()} for name in FILES]
    metadata = {
        "name": "IELTS Study 2000", "version": 1, "license": "CC-BY-SA-4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0/",
        "attribution": "NGSL and NAWL 1.2 by Charles Browne, Brent Culligan and Joseph Phillips; adapted for this plugin with 200 locally curated study phrases.",
        "selection": "All 957 NAWL headwords plus 843 high-frequency NGSL content headwords and 200 study collocations. Inflected forms are aliases, not additional entries. This is a study selection, not an official IELTS list.",
        "sources": sources,
    }
    out = ROOT / "public/vocabulary"
    out.mkdir(parents=True, exist_ok=True)
    (out / "ielts-study-2000.json").write_text(json.dumps({**metadata, "words": entries, "phrases": phrases, "phraseTokenForms": phrase_forms}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    module = "/** Generated study vocabulary. Data: CC BY-SA 4.0; see docs/vocabulary-sources.md. */\n"
    module += "export const IELTS_VOCABULARY_FAMILIES: Array<[string, string[], 'academic' | 'general']> = [\n"
    module += ",\n".join("  " + json.dumps(entry, ensure_ascii=False) for entry in entries) + "\n];\n"
    module += "export const IELTS_STUDY_PHRASES: string[] = " + json.dumps(phrases, ensure_ascii=False, indent=2) + ";\n"
    module += "export const IELTS_PHRASE_WORD_FORMS: Record<string, string[]> = " + json.dumps(phrase_forms, ensure_ascii=False, indent=2) + ";\n"
    module += "export const IELTS_STUDY_ENTRY_COUNT = 2000;\n"
    (ROOT / "src/data").mkdir(exist_ok=True)
    (ROOT / "src/data/ieltsVocabulary.ts").write_text(module, encoding="utf-8")
    print(f"Generated {len(entries)} headwords + {len(phrases)} phrases; {sum(len(entry[1]) for entry in entries)} spelling/inflection aliases.")


if __name__ == "__main__":
    main()
