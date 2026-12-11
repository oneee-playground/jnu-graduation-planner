/**
 * Node-only loaders for the canonical `data/` directory — the single source of
 * truth for the planner's curriculum data. Everything the website serves under
 * `website/data/` is copied from here (see scripts/prepare-web-data.ts).
 *
 * Layout:
 *   data/교양/index.json          — GenEduIndexEntry[] (입학연도 버전 목록).
 *   data/교양/<dir>/rules.json    — GenEduRules (영역 의무이수 + genMin/genMax).
 *   data/교양/<dir>/<sem>.json    — one semester's 교양 offering list (Course[]).
 *   data/majors/2026/<file>.json       — one MajorCatalog per 주전공 (selectable
 *                                         primary major). No hand-maintained
 *                                         index: {@link loadCatalogIndex} scans
 *                                         the directory and derives the list.
 *   data/majors/2026/연계전공/<file>.json — one MajorCatalog per 연계전공 (학칙 §50②
 *                                         — selectable only in 부/복수/연계 rows).
 *   data/마이크로디그리.json        — 마이크로디그리 catalog (MicroDegreeCatalog).
 *
 * These functions use `node:fs`, so they run in the CLI / build scripts only —
 * NOT in the browser bundle (the site fetches the copied JSON instead).
 */

import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import type { Course } from './course.js';
import {
  selectVersion,
  unionByCode,
  type GenEduIndexEntry,
  type GenEduRules,
  type GenEduSemester,
  type GenEduVersionData,
} from './genEdu.js';
import {
  assertCatalog,
  type CatalogIndexEntry,
  type MajorCatalog,
} from './catalog.js';
import {
  assertMicroDegreeCatalog,
  type MicroDegreeCatalog,
} from './microdegree.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Absolute path to the repo-root `data/` directory. */
export const DATA_DIR = resolve(__dirname, '../../data');

/** Catalog year (교육과정 편성 연도). Catalogs live under `data/majors/<year>/`. */
export const MAJORS_YEAR = '2026';

/** Absolute path to the current-year `data/majors/2026/` directory. */
export const MAJORS_DIR = resolve(DATA_DIR, 'majors', MAJORS_YEAR);

/** Absolute path to the `data/majors/2026/연계전공/` directory (연계전공 catalogs). */
export const LINKED_MAJORS_DIR = resolve(MAJORS_DIR, '연계전공');

/** Absolute path to the `data/교양/` directory (versioned 교양 data). */
export const GEN_EDU_DIR = resolve(DATA_DIR, '교양');

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf-8')) as T;
}

/** True for a precomposed Hangul syllable (가–힣). */
function isHangul(ch: string): boolean {
  return ch >= '가' && ch <= '힣';
}

/**
 * Orders two catalog ids 한글-first: at the first differing character, a Hangul
 * syllable sorts before a non-Hangul one (Latin/digit/punctuation); otherwise
 * ties break by Unicode code point. Reproduces the previous hand-kept index
 * order and the browser's `localeCompare('ko')` (e.g. "스마트기계…" before
 * "스마트ICT…").
 */
function compareHangulFirst(a: string, b: string): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const ca = a[i]!;
    const cb = b[i]!;
    if (ca === cb) continue;
    const ha = isHangul(ca);
    const hb = isHangul(cb);
    if (ha !== hb) return ha ? -1 : 1;
    return ca < cb ? -1 : 1;
  }
  return a.length - b.length;
}

/** Loads the 교양 version index from `data/교양/index.json`. */
export function loadGenEduIndex(): GenEduIndexEntry[] {
  return readJson<GenEduIndexEntry[]>(resolve(GEN_EDU_DIR, 'index.json'));
}

/**
 * Loads the 교양 version whose entry-year range contains `entryYear` (falling
 * back to the latest version when none matches — e.g. a future entry year). The
 * returned data carries the rules, every semester's offering list, and a single
 * unified code→course lookup (union across semesters) used by the dashboard.
 */
export function loadGenEdu(entryYear: number): GenEduVersionData {
  const index = loadGenEduIndex();
  const { entry, fallback } = selectVersion(index, entryYear);
  const dir = resolve(GEN_EDU_DIR, entry.dir);
  const rules = readJson<GenEduRules>(resolve(dir, entry.rules));
  const semesters: GenEduSemester[] = entry.semesters.map((s) => ({
    label: s.label,
    courses: readJson<Course[]>(resolve(dir, s.file)),
  }));
  return {
    version: entry.version,
    entryYearFrom: entry.entryYearFrom,
    entryYearTo: entry.entryYearTo,
    rules,
    semesters,
    lookup: unionByCode(semesters),
    fallback,
  };
}

/**
 * Scans a majors directory and derives the catalog index from the catalog files
 * themselves — no hand-maintained `index.json`. Each entry's UI metadata
 * (`displayName`, `noSecondMajor`, `minorOnly`) is read from the catalog, and
 * entries are ordered 한글-first (Korean syllables sort before Latin/digits),
 * matching the previous hand-kept order and the site's `localeCompare('ko')`.
 */
function scanCatalogIndex(dir: string): CatalogIndexEntry[] {
  const files = readdirSync(dir).filter(
    (f) => f.endsWith('.json') && f !== 'index.json',
  );
  const entries = files.map((file) => {
    const catalog = assertCatalog(readJson<unknown>(resolve(dir, file)), file);
    if (`${catalog.id}.json` !== file) {
      throw new Error(
        `Catalog id "${catalog.id}" does not match its file name (${file})`,
      );
    }
    const entry: CatalogIndexEntry = {
      id: catalog.id,
      displayName: catalog.displayName,
      file,
    };
    if (catalog.noSecondMajor) entry.noSecondMajor = true;
    if (catalog.minorOnly) entry.minorOnly = true;
    return entry;
  });
  entries.sort((a, b) => compareHangulFirst(a.id, b.id));
  return entries;
}

/** Loads the 주전공 catalog index by scanning `data/majors/2026/`. */
export function loadCatalogIndex(): CatalogIndexEntry[] {
  return scanCatalogIndex(MAJORS_DIR);
}

/** Loads + validates a single major catalog by its index entry. */
export function loadCatalog(entry: CatalogIndexEntry): MajorCatalog {
  const raw = readJson<unknown>(resolve(MAJORS_DIR, entry.file));
  return assertCatalog(raw, entry.file);
}

/**
 * Loads the 연계전공 index by scanning `data/majors/2026/연계전공/`. 연계전공 are
 * selectable only in the 부/복수/연계 rows (학칙 §50② — a 연계전공 needs a 주전공
 * and cannot stand alone), so they live apart from the 주전공-eligible majors.
 */
export function loadLinkedCatalogIndex(): CatalogIndexEntry[] {
  return scanCatalogIndex(LINKED_MAJORS_DIR).map((entry) => ({
    ...entry,
    linked: true,
  }));
}

/** Loads + validates a single 연계전공 catalog by its index entry. */
export function loadLinkedCatalog(entry: CatalogIndexEntry): MajorCatalog {
  const raw = readJson<unknown>(resolve(LINKED_MAJORS_DIR, entry.file));
  return assertCatalog(raw, entry.file);
}

/** Loads + validates the 마이크로디그리 catalog from `data/마이크로디그리.json`. */
export function loadMicroDegree(): MicroDegreeCatalog {
  const raw = readJson<unknown>(resolve(DATA_DIR, '마이크로디그리.json'));
  return assertMicroDegreeCatalog(raw, 'data/마이크로디그리.json');
}
