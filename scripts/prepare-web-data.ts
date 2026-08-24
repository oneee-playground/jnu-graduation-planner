/**
 * Copies the canonical curriculum data from `data/` into `website/data/` so the
 * static site can fetch it at runtime. `data/` is the single source of truth;
 * `website/data/` is generated (and gitignored).
 *
 * Copied:
 *   data/교양/**            -> website/data/교양/**            (버전 인덱스 + 규칙 + 학기별 편성목록)
 *   data/마이크로디그리.json  -> website/data/마이크로디그리.json  (마이크로디그리 catalog)
 *   data/majors/2026/**     -> website/data/majors/2026/**     (major catalogs + index)
 *   data/majors/2026/연계전공/** -> website/data/majors/2026/연계전공/** (연계전공 catalogs + index)
 */

import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';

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
import { assertCatalog } from '../src/lib/catalog.js';
import { readFileSync } from 'node:fs';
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

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const OUT_DIR = resolve(REPO_ROOT, 'website/data');
// Mirror the year-scoped layout: website/data/majors/2026/**.
const OUT_MAJORS_DIR = resolve(OUT_DIR, 'majors', MAJORS_YEAR);
const OUT_GEN_EDU_DIR = resolve(OUT_DIR, '교양');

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

// Major catalogs (주전공) + 연계전공 catalogs: validate every indexed catalog
// parses, then copy the whole majors tree (top-level files + 연계전공/ subdir).
const majorIndex = loadCatalogIndex();
for (const entry of majorIndex) loadCatalog(entry); // throws on malformation
const linkedIndex = loadLinkedCatalogIndex();
for (const entry of linkedIndex) loadLinkedCatalog(entry);

// Every 연계전공 catalog must be registered in its index (drives the UI list).
const linkedFiles = readdirSync(LINKED_MAJORS_DIR).filter(
  (f) => f.endsWith('.json') && f !== 'index.json',
);
const registered = new Set(linkedIndex.map((e) => e.file));
for (const f of linkedFiles) {
  if (!registered.has(f)) {
    throw new Error(`연계전공 카탈로그가 index.json 에 없음: ${f}`);
  }
  // Validate it parses (index entries above only cover registered files).
  assertCatalog(
    JSON.parse(readFileSync(resolve(LINKED_MAJORS_DIR, f), 'utf-8')),
    `연계전공/${f}`,
  );
}

// Copy the whole majors tree (top-level catalogs + index + 연계전공/ subdir).
copyDir(MAJORS_DIR, OUT_MAJORS_DIR);
const majorFiles = readdirSync(MAJORS_DIR).filter((f) => f.endsWith('.json'));

console.log(
  `Copied data/ -> website/data/ (교양 ${genEduIndex.length}개 버전 / ${genEduSemesters}개 학기 + ${microDegree.degrees.length} 마이크로디그리 + ${majorFiles.length} major files + ${linkedFiles.length} 연계전공 files)`,
);
