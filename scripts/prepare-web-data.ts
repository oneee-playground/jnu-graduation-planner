/**
 * Copies the canonical curriculum data from `data/` into `website/data/` so the
 * static site can fetch it at runtime. `data/` is the single source of truth;
 * `website/data/` is generated (and gitignored).
 *
 * Copied:
 *   data/교양/**            -> website/data/교양/**            (버전 인덱스 + 규칙 + 학기별 편성목록)
 *   data/마이크로디그리.json  -> website/data/마이크로디그리.json  (마이크로디그리 catalog)
 *   data/majors/2026/**     -> website/data/majors/2026/**     (major catalogs)
 *   data/majors/2026/연계전공/** -> website/data/majors/2026/연계전공/** (연계전공 catalogs)
 *
 * `data/majors/` has no hand-maintained `index.json`; the 주전공/연계전공 lists are
 * derived by scanning the catalog files ({@link loadCatalogIndex}) and the
 * browser can't scan a directory, so this script *writes* the derived index to
 * `website/data/majors/2026/index.json` (and `연계전공/index.json`) for the site
 * to fetch.
 */

import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {
  DATA_DIR,
  GEN_EDU_DIR,
  LINKED_MAJORS_DIR,
  MAJORS_DIR,
  MAJORS_YEAR,
  loadCatalogIndex,
  loadCatalog,
  loadLinkedCatalogIndex,
  loadLinkedCatalog,
  loadGenEduIndex,
  loadGenEdu,
  loadMicroDegree,
} from '../src/lib/dataDir.js';

/** Recursively copies a directory tree (files + subdirs) to `dest`. */
function copyDir(src: string, dest: string): void {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const from = resolve(src, entry.name);
    const to = resolve(dest, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else copyFileSync(from, to);
  }
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const OUT_DIR = resolve(REPO_ROOT, 'website/data');
// Mirror the year-scoped layout: website/data/majors/2026/**.
const OUT_MAJORS_DIR = resolve(OUT_DIR, 'majors', MAJORS_YEAR);
const OUT_GEN_EDU_DIR = resolve(OUT_DIR, '교양');

// Start clean so catalogs/교양 files deleted or renamed in data/ don't linger.
rmSync(OUT_DIR, { recursive: true, force: true });
mkdirSync(OUT_MAJORS_DIR, { recursive: true });

// 교양 versioned data: validate every version parses (index + rules + each
// semester + unified lookup), then copy the whole tree verbatim.
const genEduIndex = loadGenEduIndex();
let genEduSemesters = 0;
for (const entry of genEduIndex) {
  const v = loadGenEdu(entry.entryYearFrom);
  genEduSemesters += v.semesters.length;
}
copyDir(GEN_EDU_DIR, OUT_GEN_EDU_DIR);

// 마이크로디그리 catalog (validate it parses, then copy verbatim).
const microDegree = loadMicroDegree();
copyFileSync(
  resolve(DATA_DIR, '마이크로디그리.json'),
  resolve(OUT_DIR, '마이크로디그리.json'),
);

// Major catalogs (주전공) + 연계전공 catalogs: derive each list by scanning the
// catalog files and validate every one parses.
const majorIndex = loadCatalogIndex();
for (const entry of majorIndex) loadCatalog(entry); // throws on malformation
const linkedIndex = loadLinkedCatalogIndex();
for (const entry of linkedIndex) loadLinkedCatalog(entry);
// The browser caches catalogs by id across both lists, so ids must be unique.
const seenIds = new Set<string>();
for (const { id } of [...majorIndex, ...linkedIndex]) {
  if (seenIds.has(id)) throw new Error(`Duplicate catalog id: ${id}`);
  seenIds.add(id);
}

const linkedFiles = readdirSync(LINKED_MAJORS_DIR).filter(
  (f) => f.endsWith('.json') && f !== 'index.json',
);

// Copy the whole majors tree (top-level catalogs + 연계전공/ subdir), then write
// the derived index.json files the browser fetches (it can't scan a directory).
copyDir(MAJORS_DIR, OUT_MAJORS_DIR);
const writeIndex = (dir: string, index: unknown): void =>
  writeFileSync(
    resolve(dir, 'index.json'),
    JSON.stringify(index, null, 2) + '\n',
    'utf-8',
  );
writeIndex(OUT_MAJORS_DIR, majorIndex);
writeIndex(resolve(OUT_MAJORS_DIR, '연계전공'), linkedIndex);
const majorFiles = readdirSync(MAJORS_DIR).filter((f) => f.endsWith('.json'));

console.log(
  `Copied data/ -> website/data/ (교양 ${genEduIndex.length}개 버전 / ${genEduSemesters}개 학기 + ${microDegree.degrees.length} 마이크로디그리 + ${majorFiles.length} major files + ${linkedFiles.length} 연계전공 files)`,
);
