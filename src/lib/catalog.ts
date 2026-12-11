/**
 * Major catalog JSON — the shipped, selectable per-major data. Pure (no Node
 * APIs) so it runs in the browser bundle as well as the CLI.
 *
 * A catalog holds a department's display name, default graduation thresholds,
 * and its 교육과정 course list. The website form turns one or more catalogs
 * (with a chosen role + optional threshold overrides) into {@link MajorInput}s.
 */

import type { MajorCourse } from './course.js';
import type { MajorInput, MajorRole, MajorThresholds } from './majors.js';

/** Course row as stored in catalog JSON (mirrors {@link MajorCourse}). */
export interface CatalogCourse {
  year: number;
  term: number;
  reqCategory: string;
  title: string;
  code: string;
  credits: number;
  /** 비고 / remark (display-only track membership, e.g. "공통"). */
  note?: string;
}

/**
 * 세부전공(track) — 학부의 전공자율선택제 하위 전공. 트랙마다 졸업요건이 다를 수
 * 있으므로 각 트랙이 자신의 {@link MajorTrack.thresholds}를 가진다.
 */
export interface MajorTrack {
  /** 트랙 이름, e.g. "전자공학". 2026 미개설이면 "(데이터 없음)" 접미어가 붙는다. */
  name: string;
  /**
   * 트랙별 졸업소요학점. 생략 시 소속 카탈로그의 {@link MajorCatalog.defaultThresholds}
   * 로 대체된다. (근거: [별표 1] 학부(과)별 졸업소요학점 구성표.)
   */
  thresholds?: MajorThresholds;
  /**
   * 이 트랙의 교육과정 course list. 학부(track) 카탈로그는 트랙마다 독립된 교육과정을
   * 담으며, 선택된 트랙의 {@link MajorTrack.curriculum}이 곧 해당 전공의 과목 목록이 된다.
   */
  curriculum?: CatalogCourse[];
}

/** One selectable major catalog (JSON file under website/data/majors/). */
export interface MajorCatalog {
  /** Stable slug, e.g. "electronic-engineering". Used to build a major key. */
  id: string;
  /** Human display name, e.g. "전자컴퓨터공학부". */
  displayName: string;
  /**
   * Default graduation thresholds (form-overridable). 단일 학과(비트랙) 카탈로그의
   * 졸업요건이다. 학부(track) 카탈로그는 트랙마다 {@link MajorTrack.thresholds}를
   * 직접 담으므로 이 필드가 없어도 된다.
   */
  defaultThresholds?: MajorThresholds;
  /**
   * 세부전공 목록. Present only for a 학부 (division with self-selected tracks,
   * 전공자율선택제); omit or empty for a single 학과. 각 트랙은 자신의 교육과정
   * ({@link MajorTrack.curriculum})과 졸업요건({@link MajorTrack.thresholds})을
   * 함께 담는다. 사용자가 트랙을 고르면 그 트랙의 curriculum이 곧 필수/과목 목록이 된다.
   */
  tracks?: MajorTrack[];
  /**
   * 부·복수·연계전공 이수 대상에서 제외되는 학과(학칙 §50①, 이수 지침 §2 — 간호·수의·
   * 약학·의과·치전·자율전공학부·창의융합학부 등)이면 true. 이 학과는 주전공으로만
   * 선택할 수 있고, 부/복수/연계 행의 드롭다운에는 나타나지 않는다.
   */
  noSecondMajor?: boolean;
  /**
   * 부전공으로만 이수 가능한 전공이면 true(예: 양자보안차세대통신융합전공 — 부전공
   * 전용). {@link noSecondMajor}의 반대: 주전공·복수전공·연계전공 드롭다운에서는 제외되고
   * 부전공 행의 드롭다운에만 나타난다.
   */
  minorOnly?: boolean;
  /**
   * 교육과정 course list. 단일 학과(비트랙) 카탈로그에서만 사용한다. 학부(track)
   * 카탈로그는 과목을 트랙별 {@link MajorTrack.curriculum}에 담으므로 생략된다.
   */
  courses?: CatalogCourse[];
}

/**
 * Entry in the catalog index. Derived by scanning the catalog files (Node:
 * {@link import('./dataDir.js')}) and written to
 * `website/data/majors/2026/index.json` at build time for the browser to fetch.
 */
export interface CatalogIndexEntry {
  id: string;
  displayName: string;
  /** Path (relative to the index) to the catalog JSON. */
  file: string;
  /** Mirrors {@link MajorCatalog.noSecondMajor} so the UI can filter the
   * 부/복수/연계 dropdown without fetching each catalog. */
  noSecondMajor?: boolean;
  /** Mirrors {@link MajorCatalog.minorOnly} so the UI can restrict the catalog
   * to the 부전공 dropdown only, without fetching each catalog. */
  minorOnly?: boolean;
  /** 연계전공 카탈로그(연계전공/ 하위)이면 true. 로더가 채우며 index.json 에는 없다. */
  linked?: boolean;
}

/**
 * 이 카탈로그를 이 역할로 선택할 수 있는지:
 *  - 연계전공 카탈로그는 연계전공 역할 전용이고, 연계전공 역할은 연계전공 카탈로그만
 *    고를 수 있다 (학칙 §50② — 연계전공은 단독 졸업 불가).
 *  - 주전공: 부전공 전용(minorOnly) 제외.
 *  - 부전공: 부·복수 불가 학과(noSecondMajor) 제외.
 *  - 복수전공 / 참고전공: noSecondMajor·minorOnly 모두 제외.
 * 웹 폼의 드롭다운 목록과 config 검증이 이 함수 하나를 공유한다.
 */
export function isRoleAllowed(
  entry: CatalogIndexEntry,
  role: MajorRole,
): boolean {
  if (role === '연계전공' || entry.linked) {
    return role === '연계전공' && entry.linked === true;
  }
  switch (role) {
    case '주전공':
      return !entry.minorOnly;
    case '부전공':
      return !entry.noSecondMajor;
    case '복수전공':
    case '참고전공':
      return !entry.noSecondMajor && !entry.minorOnly;
  }
}

function assertCatalogFlags(c: Partial<MajorCatalog>, source: string): void {
  if (c.noSecondMajor !== undefined && typeof c.noSecondMajor !== 'boolean') {
    throw new Error(
      `Malformed catalog (${source}): noSecondMajor must be boolean`,
    );
  }
  if (c.minorOnly !== undefined && typeof c.minorOnly !== 'boolean') {
    throw new Error(`Malformed catalog (${source}): minorOnly must be boolean`);
  }
  if (c.noSecondMajor && c.minorOnly) {
    throw new Error(
      `Malformed catalog (${source}): noSecondMajor and minorOnly are mutually exclusive`,
    );
  }
}

function assertTrackShape(
  tracks: unknown,
  source: string,
): tracks is MajorTrack[] {
  if (!Array.isArray(tracks)) {
    throw new Error(`Malformed catalog (${source}): tracks must be an array`);
  }
  for (const t of tracks) {
    if (!t || typeof t !== 'object' || typeof t.name !== 'string') {
      throw new Error(
        `Malformed catalog (${source}): each track needs a string name`,
      );
    }
    if (t.thresholds !== undefined && typeof t.thresholds !== 'object') {
      throw new Error(
        `Malformed catalog (${source}): track "${t.name}" thresholds must be an object`,
      );
    }
    if (t.curriculum !== undefined && !Array.isArray(t.curriculum)) {
      throw new Error(
        `Malformed catalog (${source}): track "${t.name}" curriculum must be an array`,
      );
    }
  }
  return true;
}

/** Validates the shape of a parsed catalog object, throwing on malformation. */
export function assertCatalog(value: unknown, source: string): MajorCatalog {
  const c = value as Partial<MajorCatalog>;
  if (!c || typeof c !== 'object') {
    throw new Error(`Malformed catalog (${source}): not an object`);
  }
  if (typeof c.id !== 'string' || typeof c.displayName !== 'string') {
    throw new Error(`Malformed catalog (${source}): missing id/displayName`);
  }
  const hasTracks = c.tracks !== undefined;
  if (hasTracks) {
    // 학부(track) 카탈로그: 과목·졸업요건을 트랙별로 담는다. 최상위
    // defaultThresholds/courses는 선택 사항.
    assertTrackShape(c.tracks, source);
  } else {
    // 단일 학과(비트랙) 카탈로그: defaultThresholds + courses 필수.
    if (!c.defaultThresholds || typeof c.defaultThresholds !== 'object') {
      throw new Error(
        `Malformed catalog (${source}): missing defaultThresholds`,
      );
    }
    if (!Array.isArray(c.courses)) {
      throw new Error(`Malformed catalog (${source}): courses is not an array`);
    }
  }
  assertCatalogFlags(c, source);
  if (c.defaultThresholds !== undefined) {
    assertThresholds(c.defaultThresholds, `${source} defaultThresholds`);
  }
  assertCourses(c.courses, source);
  const trackNames = new Set<string>();
  for (const t of c.tracks ?? []) {
    if (trackNames.has(t.name)) {
      throw new Error(
        `Malformed catalog (${source}): duplicate track name "${t.name}"`,
      );
    }
    trackNames.add(t.name);
    if (t.thresholds !== undefined) {
      assertThresholds(t.thresholds, `${source} track "${t.name}"`);
    }
    assertCourses(t.curriculum, `${source} track "${t.name}"`);
  }
  return c as MajorCatalog;
}

/**
 * 카탈로그 과목 행에 허용되는 이수구분. 빈 문자열은 이수구분이 확인되지 않은 데이터
 * (예: 경제학부 교직과목)를 빌드 실패 없이 통과시키기 위해 허용한다.
 */
const CATALOG_REQ_CATEGORIES: ReadonlySet<string> = new Set([
  '교필',
  '교선',
  '전필',
  '전선',
  '전공심화',
  '일선',
  '',
]);

function assertCourseRow(raw: unknown, i: number, source: string): void {
  const c = raw as Partial<CatalogCourse> | null;
  const at = `Malformed catalog (${source}): course #${i + 1}`;
  if (!c || typeof c !== 'object') throw new Error(`${at} is not an object`);
  if (typeof c.code !== 'string' || c.code.trim() === '') {
    throw new Error(`${at} needs a non-empty code`);
  }
  if (typeof c.title !== 'string') {
    throw new Error(`${at} (${c.code}) needs a string title`);
  }
  if (
    typeof c.reqCategory !== 'string' ||
    !CATALOG_REQ_CATEGORIES.has(c.reqCategory)
  ) {
    throw new Error(
      `${at} (${c.code}) has unknown reqCategory "${String(c.reqCategory)}"`,
    );
  }
  if (typeof c.credits !== 'number' || !(c.credits > 0)) {
    throw new Error(`${at} (${c.code}) credits must be a positive number`);
  }
  if (!Number.isInteger(c.year) || c.year! < 0 || c.year! > 6) {
    throw new Error(`${at} (${c.code}) year must be an integer 0..6`);
  }
  if (!Number.isInteger(c.term) || c.term! < 0 || c.term! > 2) {
    throw new Error(`${at} (${c.code}) term must be an integer 0..2`);
  }
}

function assertCourses(courses: unknown, source: string): void {
  if (courses === undefined) return;
  if (!Array.isArray(courses)) {
    throw new Error(`Malformed catalog (${source}): courses must be an array`);
  }
  courses.forEach((raw, i) => assertCourseRow(raw, i, source));
}

const REQUIRED_THRESHOLD_FIELDS = [
  'genReq',
  'genElec',
  'majorReq',
  'majorElec',
  'majorAdv',
  'genSelect',
  'total',
  'minGpa',
  'genMax',
] as const;

function assertThresholds(value: unknown, source: string): void {
  const t = value as Record<string, unknown> | null;
  if (!t || typeof t !== 'object') {
    throw new Error(`Malformed catalog (${source}): thresholds not an object`);
  }
  const optional = ['secondMajor', 'minorCredits'];
  for (const key of [...REQUIRED_THRESHOLD_FIELDS, ...optional]) {
    const v = t[key];
    if (v === undefined && optional.includes(key)) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      throw new Error(
        `Malformed catalog (${source}): threshold ${key} must be a non-negative number`,
      );
    }
  }
}

/**
 * Display name for a 학부 major including the chosen 세부전공, e.g.
 * "전자컴퓨터공학부" + track "전자공학" -> "전자컴퓨터공학부(전자공학전공)". The track
 * name is suffixed with "전공" unless it already ends with it. Returns the bare
 * name when no track is selected (single 학과, or 학부 without a chosen track).
 */
export function majorDisplayName(
  baseName: string,
  selectedTrack?: string,
): string {
  if (!selectedTrack) return baseName;
  const trackLabel = selectedTrack.endsWith('전공')
    ? selectedTrack
    : `${selectedTrack}전공`;
  return `${baseName}(${trackLabel})`;
}

/** Sheet-title-safe display for a major given its role + name. */
export function majorSheetName(
  role: MajorRole,
  displayName: string,
  index: number,
): string {
  // 주전공 uses the bare name; secondary majors get a "역할N" prefix so multiple
  // majors of the same role (or even the same catalog) never collide. Excel
  // sheet titles must be <=31 chars and avoid the chars []:*?/\ .
  const prefix = role === '주전공' ? '' : `${role}${index} `;
  const cleaned = `${prefix}${displayName}`.replace(/[[\]:*?/\\]/g, ' ').trim();
  return cleaned.length <= 31 ? cleaned : cleaned.slice(0, 31);
}

/**
 * 학부(track) 카탈로그의 전 트랙 curriculum을 하나의 교육과정으로 병합한다.
 *
 * 트랙마다 curriculum이 분리 저장돼 있을 수 있으므로(예: 전자컴퓨터공학부 전자공학
 * 48 / 컴퓨터정보통신 54 / 시스템반도체 53), 같은 교과목코드는 한 번만 남기고(첫
 * 등장 순서 유지) 해당 과목이 어느 세부전공(트랙)에 속하는지를 note(비고)에 기록한다.
 *
 * 세부전공(note) 규칙:
 *  - 원본 course에 이미 note가 있으면(예: 생명과학기술학부의 "공통"/트랙명) 그 값을 존중한다.
 *  - 그 외에는 이 코드를 담은 트랙 이름들을 모아 채운다. 모든 트랙이 담고 있으면 "공통",
 *    일부만 담으면 그 트랙명들을 ", "로 이어 붙인다.
 *
 * 병합 결과의 note는 dashboard의 courseInTrack / requiredMajorCodes 와
 * majorSheet의 trackCellValue 가 선택 세부전공을 판정·강조하는 근거가 된다.
 */
function indexTrackCurriculum(tracks: MajorTrack[]) {
  const order: string[] = [];
  const byCode = new Map<
    string,
    { course: CatalogCourse; trackNames: Set<string>; explicitNote?: string }
  >();
  for (const t of tracks) {
    for (const c of t.curriculum ?? []) {
      const existing = byCode.get(c.code);
      const rawNote = (c.note ?? '').trim();
      if (existing) {
        existing.trackNames.add(t.name);
        if (rawNote !== '' && existing.explicitNote === undefined) {
          existing.explicitNote = rawNote;
        }
      } else {
        order.push(c.code);
        byCode.set(c.code, {
          course: c,
          trackNames: new Set([t.name]),
          explicitNote: rawNote === '' ? undefined : rawNote,
        });
      }
    }
  }
  return { order, byCode };
}

function mergeTrackCurricula(tracks: MajorTrack[]): MajorCourse[] {
  const trackCount = tracks.length;
  const { order, byCode } = indexTrackCurriculum(tracks);
  return order.map((code) => {
    const { course: c, trackNames, explicitNote } = byCode.get(code)!;
    // 세부전공(note): 데이터가 명시한 값 우선, 없으면 소속 트랙에서 유도한다.
    const note =
      explicitNote ??
      (trackNames.size >= trackCount && trackCount > 1
        ? '공통'
        : tracks
            .map((t) => t.name)
            .filter((name) => trackNames.has(name))
            .join(', '));
    return {
      year: c.year,
      term: c.term,
      reqCategory: c.reqCategory,
      title: c.title,
      code: c.code,
      credits: c.credits,
      note,
    };
  });
}

/**
 * 병합 교육과정은 트랙 간 공통 코드의 첫 등장 행만 남기므로, 같은 코드라도 트랙마다
 * 이수구분이 다르면(예: 경영학부 BUS2033 = 경영학 전선 / 회계학 전필) 첫 트랙 값으로
 * 고정된다. 세부전공을 고른 경우 그 트랙에 실린 과목은 그 트랙 자신의 행 값으로 되돌린다.
 */
function applySelectedTrack(
  merged: MajorCourse[],
  track: MajorTrack | undefined,
): MajorCourse[] {
  if (!track) return merged;
  const own = new Map((track.curriculum ?? []).map((c) => [c.code, c]));
  return merged.map((m) => {
    const c = own.get(m.code);
    return c
      ? {
          ...m,
          year: c.year,
          term: c.term,
          reqCategory: c.reqCategory,
          title: c.title,
          credits: c.credits,
        }
      : m;
  });
}

/** Optional inputs for {@link toMajorInput}. */
export interface MajorInputOptions {
  overrides?: Partial<MajorThresholds>;
  selectedTrack?: string;
  linkedCatalog?: boolean;
}

function resolveSelectedTrack(
  catalog: MajorCatalog,
  catalogTracks: MajorTrack[],
  selectedTrack: string | undefined,
): MajorTrack | undefined {
  const selected =
    selectedTrack !== undefined
      ? catalogTracks.find((t) => t.name === selectedTrack)
      : undefined;
  if (selectedTrack !== undefined && !selected) {
    throw new Error(
      `Unknown 세부전공 "${selectedTrack}" for catalog ${catalog.id}`,
    );
  }
  return catalogTracks.length > 0 ? selected : undefined;
}

/**
 * Turns a catalog + chosen role (+ optional threshold overrides + index-derived
 * key) into a {@link MajorInput} ready for the workbook builder.
 */
export function toMajorInput(
  catalog: MajorCatalog,
  role: MajorRole,
  index: number,
  options: MajorInputOptions = {},
): MajorInput {
  const { overrides, selectedTrack, linkedCatalog = false } = options;
  const catalogTracks = catalog.tracks ?? [];
  const trackNames = catalogTracks.map((t) => t.name);
  const track = resolveSelectedTrack(catalog, catalogTracks, selectedTrack);
  // 졸업요건 fallback 트랙: 선두에 "(데이터 없음)" placeholder(thresholds 없음)가 올 수
  // 있으므로, thresholds를 실제로 담은 첫 트랙을 우선 쓰고 없으면 첫 트랙으로 떨어진다.
  const thresholdTrack =
    catalogTracks.find((t) => t.thresholds) ?? catalogTracks[0];
  // 과목 소스: 학부(track) 카탈로그는 전 트랙 curriculum을 코드 기준 병합(중복 제거)해
  // 카탈로그에 모두 표시하고, 세부전공(note)에 소속 트랙명을 채운다. 단일 학과는
  // catalog.courses 를 그대로 쓴다.
  const courses: MajorCourse[] =
    catalogTracks.length > 0
      ? applySelectedTrack(mergeTrackCurricula(catalogTracks), track)
      : (catalog.courses ?? []).map((c) => ({
          year: c.year,
          term: c.term,
          reqCategory: c.reqCategory,
          title: c.title,
          code: c.code,
          credits: c.credits,
          note: c.note ?? '',
        }));
  const displayName = majorDisplayName(catalog.displayName, track?.name);
  // 졸업요건: 선택 트랙 → threshold 보유 트랙 → 카탈로그 defaultThresholds → (없으면 오류).
  const base: MajorThresholds | undefined =
    track?.thresholds ??
    thresholdTrack?.thresholds ??
    catalog.defaultThresholds;
  if (!base) {
    throw new Error(
      `Catalog ${catalog.id} has no thresholds (no track thresholds nor defaultThresholds)`,
    );
  }
  return {
    key: index === 0 ? 'major0' : `major${index}`,
    catalogId: catalog.id,
    role,
    displayName,
    noSecondMajor: catalog.noSecondMajor,
    minorOnly: catalog.minorOnly,
    linked: linkedCatalog,
    sheetName: majorSheetName(role, displayName, index),
    thresholds: { ...base, ...overrides },
    tracks: trackNames,
    selectedTrack: track?.name,
    courses,
  };
}
