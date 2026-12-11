/**
 * Browser entrypoint for on-click .xlsx generation. Bundled by esbuild into
 * website/generate.bundle.js and imported by website/app.js as an ES module.
 *
 * Reuses the exact same pure {@link buildWorkbook} used by the CLI, so the
 * client-generated file is identical to a server/CLI build. All data — 교양,
 * 마이크로디그리, and the per-major catalogs — is fetched as JSON at runtime
 * (prepared by scripts/prepare-web-data.ts under website/data/).
 */

import { buildWorkbook } from '../lib/build.js';
import {
  assertCatalog,
  isRoleAllowed,
  toMajorInput,
  type CatalogIndexEntry,
  type MajorCatalog,
} from '../lib/catalog.js';
import type { Course } from '../lib/course.js';
import {
  selectVersion,
  unionByCode,
  type GenEduIndexEntry,
  type GenEduRules,
  type GenEduSemester,
  type GenEduVersionData,
} from '../lib/genEdu.js';
import {
  assertMicroDegreeCatalog,
  type MicroDegree,
} from '../lib/microdegree.js';
import {
  REQUIRES_SECOND_MAJOR_IDS,
  validateConfig,
  type GenerateConfig,
  type MajorRole,
  type MajorThresholds,
  type StudentInfo,
} from '../lib/majors.js';

/** A major selection made in the form: which catalog + what role + overrides. */
export interface MajorSelection {
  catalogId: string;
  role: MajorRole;
  thresholds?: Partial<MajorThresholds>;
  /** 학부일 때 사용자가 고른 세부전공. 단일 학과이면 무시된다. */
  selectedTrack?: string;
}

/** Base path for fetched data, relative to the page. */
const DATA_BASE = 'data';

/** Catalog year (matches data/majors/<year>/ on disk). */
const MAJORS_YEAR = '2026';

/** Base path for the year-scoped major catalogs (index + per-major JSON). */
const MAJORS_BASE = `${DATA_BASE}/majors/${MAJORS_YEAR}`;

const genEduCache = new Map<number, GenEduVersionData>();
let microDegreeCache: MicroDegree[] | undefined;
const catalogCache = new Map<string, MajorCatalog>();

/** Base path for the versioned 교양 data (index + per-version dirs). */
const GEN_EDU_BASE = `${DATA_BASE}/${encodeURIComponent('교양')}`;

async function fetchJson<T>(url: string, what: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok)
    throw new Error(`${what}을(를) 불러오지 못했습니다 (${res.status})`);
  return (await res.json()) as T;
}

/**
 * Fetches + caches the 교양 version whose entry-year range contains `entryYear`
 * (falling back to the latest version when none matches). Returns the rules,
 * every semester's offering list, and a single unified code→course lookup.
 */
export async function loadGenEdu(
  entryYear: number,
): Promise<GenEduVersionData> {
  const cached = genEduCache.get(entryYear);
  if (cached) return cached;

  const index = await fetchJson<GenEduIndexEntry[]>(
    `${GEN_EDU_BASE}/index.json`,
    '교양 버전 목록',
  );
  const { entry, fallback } = selectVersion(index, entryYear);
  const dir = `${GEN_EDU_BASE}/${encodeURIComponent(entry.dir)}`;
  const rules = await fetchJson<GenEduRules>(
    `${dir}/${encodeURIComponent(entry.rules)}`,
    '교양 요건',
  );
  const semesters: GenEduSemester[] = await Promise.all(
    entry.semesters.map(async (s) => ({
      label: s.label,
      courses: await fetchJson<Course[]>(
        `${dir}/${encodeURIComponent(s.file)}`,
        `교양 편성목록(${s.label})`,
      ),
    })),
  );
  const data: GenEduVersionData = {
    version: entry.version,
    entryYearFrom: entry.entryYearFrom,
    entryYearTo: entry.entryYearTo,
    rules,
    semesters,
    lookup: unionByCode(semesters),
    fallback,
  };
  genEduCache.set(entryYear, data);
  return data;
}

/** Fetches + caches the 마이크로디그리 catalog (prepared JSON). */
export async function loadMicroDegree(): Promise<MicroDegree[]> {
  if (microDegreeCache) return microDegreeCache;
  const res = await fetch(
    `${DATA_BASE}/${encodeURIComponent('마이크로디그리.json')}`,
  );
  if (!res.ok)
    throw new Error(
      `마이크로디그리 데이터를 불러오지 못했습니다 (${res.status})`,
    );
  const catalog = assertMicroDegreeCatalog(
    await res.json(),
    '마이크로디그리.json',
  );
  microDegreeCache = catalog.degrees;
  return microDegreeCache;
}

/** Fetches the 주전공 catalog index (list of selectable primary majors). */
export async function loadCatalogIndex(): Promise<CatalogIndexEntry[]> {
  const res = await fetch(`${MAJORS_BASE}/index.json`);
  if (!res.ok)
    throw new Error(`전공 목록을 불러오지 못했습니다 (${res.status})`);
  return (await res.json()) as CatalogIndexEntry[];
}

/**
 * Fetches the 연계전공 index (부/복수/연계 행 전용). Each entry's `file` is
 * rewritten to include the `연계전공/` subdir so {@link loadCatalog} can fetch
 * it through the same `data/majors/<file>` path as a 주전공 catalog.
 */
export async function loadLinkedCatalogIndex(): Promise<CatalogIndexEntry[]> {
  const res = await fetch(
    `${MAJORS_BASE}/${encodeURIComponent('연계전공')}/index.json`,
  );
  if (!res.ok)
    throw new Error(`연계전공 목록을 불러오지 못했습니다 (${res.status})`);
  const entries = (await res.json()) as CatalogIndexEntry[];
  return entries.map((e) => ({
    ...e,
    file: `연계전공/${e.file}`,
    linked: true,
  }));
}

/** Fetches + caches a single catalog by index entry. */
export async function loadCatalog(
  entry: CatalogIndexEntry,
): Promise<MajorCatalog> {
  const cached = catalogCache.get(entry.id);
  if (cached) return cached;
  // entry.file may include a subdir (e.g. "연계전공/세무학.json"); encode each
  // path segment so Korean names and any spaces survive the fetch URL.
  const path = entry.file
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const res = await fetch(`${MAJORS_BASE}/${path}`);
  if (!res.ok) {
    throw new Error(`전공(${entry.displayName}) 데이터를 불러오지 못했습니다`);
  }
  const catalog = assertCatalog(await res.json(), entry.file);
  catalogCache.set(entry.id, catalog);
  return catalog;
}

/** Builds a {@link GenerateConfig} from student info + ordered selections. */
export async function buildConfig(
  student: StudentInfo,
  selections: MajorSelection[],
  index: CatalogIndexEntry[],
): Promise<GenerateConfig> {
  const byId = new Map(index.map((e) => [e.id, e]));
  const majors = [];
  for (let i = 0; i < selections.length; i++) {
    const sel = selections[i]!;
    const entry = byId.get(sel.catalogId);
    if (!entry) throw new Error(`알 수 없는 전공: ${sel.catalogId}`);
    if (!isRoleAllowed(entry, sel.role)) {
      throw new Error(
        `${entry.displayName}은(는) ${sel.role}(으)로 선택할 수 없습니다.`,
      );
    }
    const catalog = await loadCatalog(entry);
    majors.push(
      toMajorInput(catalog, sel.role, i, {
        overrides: sel.thresholds,
        selectedTrack: sel.selectedTrack,
        linkedCatalog: entry.linked,
      }),
    );
  }
  const config: GenerateConfig = { student, majors };
  validateConfig(config);
  return config;
}

/**
 * Generates the workbook and triggers a browser download. Returns the file name.
 */
export async function generateAndDownload(
  config: GenerateConfig,
): Promise<string> {
  const [genEdu, microDegrees] = await Promise.all([
    loadGenEdu(config.student.entryYear),
    loadMicroDegree(),
  ]);
  const wb = await buildWorkbook(config, genEdu, microDegrees);
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const primaryName = config.majors[0]?.displayName ?? 'planner';
  const fileName = `졸업플래너-${primaryName}.xlsx`;
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 클릭 직후 해제하면 일부 브라우저(구형 Safari/Firefox)가 다운로드를 취소한다.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return fileName;
}

// Expose the API on window for the un-bundled form driver (website/app.js).
declare global {
  interface Window {
    JnuPlanner: {
      loadCatalogIndex: typeof loadCatalogIndex;
      loadLinkedCatalogIndex: typeof loadLinkedCatalogIndex;
      loadCatalog: typeof loadCatalog;
      buildConfig: typeof buildConfig;
      generateAndDownload: typeof generateAndDownload;
      isRoleAllowed: typeof isRoleAllowed;
      REQUIRES_SECOND_MAJOR_IDS: typeof REQUIRES_SECOND_MAJOR_IDS;
    };
  }
}

window.JnuPlanner = {
  loadCatalogIndex,
  loadLinkedCatalogIndex,
  loadCatalog,
  buildConfig,
  generateAndDownload,
  isRoleAllowed,
  REQUIRES_SECOND_MAJOR_IDS,
};
