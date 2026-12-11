/**
 * 전남대학교 교육과정검색(CurriCulumnSM.aspx)을 source of truth 로 삼아 학부 교육과정을
 * 크롤링하고, 기존 `data/majors/<year>/*.json` 카탈로그의 과목 목록을 새 크롤 결과로
 * 교체(merge)하는 수집 스크립트.
 *
 * 사이트는 이제 결과 테이블에 **교과구분**(이수구분) 컬럼을 제공하므로 과목명·학수번호·
 * 학점·개설학년/학기와 함께 `reqCategory` 를 그대로 채운다. 사이트가 쓰는 교과구분 값은
 * 전필/전선/교필/교선/부선 5종이다(전공심화·일선·복선은 사이트에 없음). 값은 원문 그대로
 * 저장한다(예: 융합전공의 "부선"). 전공심화는 과목 단위 이수구분이 아니라 졸업소요학점
 * (threshold)이므로 어떤 과목에도 붙지 않는다.
 *
 * 병합(merge) 정책(사용자 결정):
 *   - 사이트에 없는 정보(졸업소요학점 thresholds, 학부 track 구조/이름)는 기존 파일 값을
 *     그대로 보존한다.
 *   - 과목 목록만 새 크롤 결과로 교체한다. flat 카탈로그는 `courses[]` 를, 학부(track)
 *     카탈로그는 각 track 의 `curriculum[]` 를 교체한다(track 이름으로 매칭).
 *   - `curriculumUrls` 필드는 더 이상 쓰지 않으므로 출력에서 제거한다.
 *
 * 크롤링 메커니즘(검증됨):
 *   - 세션: 초기 GET(브라우저 User-Agent 필수)으로 ASP.NET_SessionId 확보.
 *   - 학과 목록: GET ?aColl=<대학코드>&aDept=&... → ddl_sch_DEPT 옵션.
 *   - 과목 목록: GET ?aColl=<대학>&aDept=<학과>&aPageNum=<N> → 결과 테이블 +
 *                uChangePage(N) 페이지 링크. 테이블 컬럼:
 *                NO | 학년 | 학기 | 교과구분 | 교과목명 | 교과목No | 학점 | 이론 | 실험.
 *
 * 학부 + 세부전공 묶기: ddl_sch_DEPT 는 "인공지능학부"(학부 공통)와 "인공지능학부
 * 소프트웨어전공"처럼 학부명 + 트랙을 함께 노출한다. 같은 학부명으로 시작하는
 * 항목들을 하나의 학부 그룹으로 합쳐 track 별로 크롤한다.
 *
 * 실행: `./node_modules/.bin/tsx scripts/crawl-curriculum.ts [--year 2026] [--coll <코드>] [--dry]`
 */

import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

import type { MajorThresholds } from '../src/lib/majors.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

const BASE =
  'https://www.jnu.ac.kr/WebApp/web/DBM/ENG/CurriCulumn/CurriCulumnSM.aspx';
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

/** ------------------------------- CLI args ------------------------------- */
const args = process.argv.slice(2);
function argVal(flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}
const YEAR = argVal('--year') ?? '2026';
const ONLY_COLL = argVal('--coll'); // debug: crawl a single college code
const DRY = args.includes('--dry'); // don't write files, just report
/**
 * 기존 파일이 없는(unmatched) group 을 이 디렉터리에 새 카탈로그로 생성한다(격리용).
 * 예: `--missing-dir _new` → `data/majors/<year>/_new/`. thresholds 는 사이트에 없으므로
 * 넣지 않고, 크롤 결과(과목/트랙)만 담아 검토용으로 쓴다.
 */
const MISSING_DIR = argVal('--missing-dir');
/**
 * unmatched(기존 파일 없음) group 만 처리한다. 기존 파일이 있는 group 은 크롤조차
 * 건너뛰어 시간을 절약한다. `--missing-dir` 와 함께 쓴다.
 */
const ONLY_MISSING = args.includes('--only-missing');

/** 카탈로그 출력 디렉터리: 편성 연도별로 `data/majors/<year>/`. */
const OUT_MAJORS_DIR = resolve(REPO_ROOT, 'data/majors', YEAR);
/** 연계전공 카탈로그 출력 디렉터리 (부/복수/연계 행 전용, 주전공 제외). */
const OUT_LINKED_DIR = resolve(OUT_MAJORS_DIR, '연계전공');

/**
 * 여수 캠퍼스 대학 코드. 이 대학 산하 모든 학과명 뒤에 " (여수)"를 붙인다.
 * 공학대학 / 문화사회과학대학 / 수산해양대학.
 */
const YEOSU_COLLEGES = new Set(['30000857', '30000840', '30000876']);

/**
 * 대학 코드로는 캠퍼스가 갈리지 않는(직할학부 등) 여수 소속 개별 학과명.
 */
const YEOSU_DEPTS = new Set(['창의융합학부']);

const YEOSU_SUFFIX = '(여수)';

/**
 * 연계전공 대학 코드. 이 대학 산하 학과는 주전공이 아니라 연계전공이므로
 * `data/majors/연계전공/` 로 따로 저장하고, 이름의 "연계전공 " 접두어와 꼬리
 * "연계전공" 을 벗겨 짧은 이름으로 쓴다(학칙 §50②, 이수 지침).
 */
const LINKED_COLLEGE = '30000593';

/** ------------------------------ HTTP layer ------------------------------ */
let cookie = '';

async function get(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: {
      'User-Agent': UA,
      Referer: BASE,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    redirect: 'manual',
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) {
    const m = /ASP\.NET_SessionId=[^;]+/.exec(setCookie);
    if (m) cookie = m[0];
  }
  if (res.status >= 300 && res.status < 400) {
    throw new Error(`Unexpected redirect ${res.status} for ${url}`);
  }
  return res.text();
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** 요청 간 지연(ms). 서버 부담·차단 방지용. */
const REQUEST_DELAY = 100;
/** 학과(group) 동시 처리 개수. */
const CONCURRENCY = 5;

/**
 * items 를 최대 `limit` 개씩 동시에 worker 로 처리하고, 입력 순서대로 결과를 반환한다.
 */
async function mapPool<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function run(): Promise<void> {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i]!, i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

function query(params: Record<string, string>): string {
  const q = new URLSearchParams({
    aYear: YEAR,
    aLanguage: '1',
    aPageNum: '1',
    ...params,
  });
  return `${BASE}?${q.toString()}`;
}

/** ---------------------------- HTML parsing ------------------------------ */
function decodeEntities(s: string): string {
  return s
    .replace(/&#183;/g, '·')
    .replace(/&middot;/g, '·')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .trim();
}

function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]+>/g, ''));
}

interface Option {
  value: string;
  text: string;
}

function parseSelect(html: string, nameFragment: string): Option[] {
  const re = new RegExp(
    `name="[^"]*${nameFragment}"[^>]*>([\\s\\S]*?)</select>`,
  );
  const m = re.exec(html);
  if (!m) return [];
  const opts: Option[] = [];
  for (const o of m[1]!.matchAll(
    /<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g,
  )) {
    const value = o[1]!;
    const text = decodeEntities(o[2]!);
    if (value) opts.push({ value, text });
  }
  return opts;
}

interface CrawledCourse {
  year: number;
  term: number;
  reqCategory: string;
  title: string;
  code: string;
  credits: number;
}

/**
 * 사이트 교과구분(이수구분) 원문을 카탈로그 reqCategory 로 정규화한다. 원문은 그대로
 * 저장하는 것이 원칙이나, "부선"(부전공선택)만은 예외로 "전선"(전공선택)으로 리매핑한다.
 * 대시보드의 CATEGORY 매핑에 "부선"이 없어 그대로 두면 GPA(전공)·이수구분 버킷 집계가
 * 깨지기 때문이다(부전공선택은 실질적으로 전공선택 성격이며, 부전공 학점 총량 요건은
 * 소속전공(owner) 기반이라 이 리매핑에 영향받지 않는다). 유일 사례: 양자보안차세대통신
 * 융합전공(부선 전용).
 */
function normalizeCategory(raw: string): string {
  return raw === '부선' ? '전선' : raw;
}

/**
 * Parses the result table rows of a course-list page. 사이트가 이수구분을 제공하므로
 * 컬럼은 이제 9개다: NO | 학년 | 학기 | 교과구분 | 교과목명 | 교과목No | 학점 | 이론 | 실험.
 * 교과구분(cells[3]!)을 reqCategory 로 담되 normalizeCategory 로 정규화한다("부선"→"전선").
 */
function parseCourses(html: string): CrawledCourse[] {
  const out: CrawledCourse[] = [];
  for (const tr of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...tr[1]!.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) =>
      stripTags(c[1]!),
    );
    // NO | 학년 | 학기 | 교과구분 | 교과목명 | 교과목No | 학점 | 이론 | 실험
    if (cells.length < 8) continue;
    const code = cells[5]!;
    if (!/^[A-Z]{2,4}\d/.test(code)) continue;
    out.push({
      year: Number(cells[1]) || 0,
      term: Number(cells[2]) || 0,
      reqCategory: normalizeCategory(cells[3]!),
      title: cells[4]!.replace(/\s+/g, ''),
      code,
      credits: Number(cells[6]) || 0,
    });
  }
  return out;
}

/** Highest page number referenced by uChangePage(N) links (>=1). */
function parseMaxPage(html: string): number {
  let max = 1;
  for (const m of html.matchAll(/uChangePage\((\d+)\)/g)) {
    max = Math.max(max, Number(m[1]!));
  }
  return max;
}

/** ---------------------------- crawl steps ------------------------------- */
async function crawlColleges(): Promise<Option[]> {
  const html = await get(BASE);
  const all = parseSelect(html, 'ddl_sch_COLL');
  // 학부 대학만: 코드 30000000~30899999 (대학원은 2000xxxx). 협약대학(타대) 30890001 제외.
  return all.filter((c) => c.value.startsWith('3') && c.value !== '30890001');
}

async function crawlDepts(collCode: string): Promise<Option[]> {
  const html = await get(query({ aColl: collCode, aDept: '' }));
  return parseSelect(html, 'ddl_sch_DEPT');
}

async function crawlCourses(
  collCode: string,
  deptCode: string,
): Promise<CrawledCourse[]> {
  const first = await get(
    query({ aColl: collCode, aDept: deptCode, aPageNum: '1' }),
  );
  const maxPage = parseMaxPage(first);
  const seen = new Set<string>();
  const courses: CrawledCourse[] = [];
  const push = (list: CrawledCourse[]): void => {
    for (const c of list) {
      const key = `${c.code}|${c.year}|${c.term}`;
      if (seen.has(key)) continue;
      seen.add(key);
      courses.push(c);
    }
  };
  push(parseCourses(first));
  for (let p = 2; p <= maxPage; p++) {
    await delay(REQUEST_DELAY);
    const html = await get(
      query({ aColl: collCode, aDept: deptCode, aPageNum: String(p) }),
    );
    push(parseCourses(html));
  }
  return courses;
}

/** ----------------------- division/track grouping ------------------------ */
interface DeptGroup {
  /** Base display name (학부/학과). */
  base: string;
  /**
   * 학부/학과 본체 dept 코드 후보들. 융합전공류는 "X"(빈 코드)와 "X X"(데이터 코드)가
   * 쌍으로 오므로 두 코드를 모두 담아두고, 크롤 시 과목이 나오는 코드를 채택한다.
   * 트랙이 있는 학부는 공통 코드 하나만 담긴다. 비어 있으면 본체 없이 트랙만.
   */
  divisionCodes: string[];
  /** track name -> dept code. Empty when this is a single 학과. */
  tracks: { name: string; code: string }[];
}

/**
 * Groups ddl_sch_DEPT options into division+track sets. Options look like:
 *   "인공지능학부"                (학부 공통)
 *   "인공지능학부 소프트웨어전공"  (트랙)
 *   "인공지능학부 인공지능전공"    (트랙)
 * or a plain single 학과: "빅데이터융합학과".
 */
function groupDepts(opts: Option[]): DeptGroup[] {
  // Duplicate labels ("X X" — 융합전공류) collapse to their first token phrase.
  const cleaned = opts.map((o) => {
    const words = o.text.split(/\s+/);
    // "데이터사이언스융합전공 데이터사이언스융합전공" -> single phrase.
    if (words.length === 2 && words[0]! === words[1]) {
      return { value: o.value, text: words[0]! };
    }
    return o;
  });

  const groups = new Map<string, DeptGroup>();
  const order: string[] = [];

  // 학부/학과 head 별로 "head + 세부전공" 항목이 하나라도 있는지 미리 집계한다.
  // 있으면 그 head 는 학부/학과 카탈로그 하나로 묶고 뒤 전공들을 트랙으로 만든다.
  // (인공지능학부, 미술학과 서양화전공 … 모두 동일 규칙.)
  const headHasTrack = new Set<string>();
  for (const o of cleaned) {
    const words = o.text.split(/\s+/);
    if (
      words.length > 1 &&
      (words[0]!.endsWith('학부') || words[0]!.endsWith('학과'))
    ) {
      headHasTrack.add(words[0]!);
    }
  }

  for (const o of cleaned) {
    const words = o.text.split(/\s+/);
    const head = words[0]!;
    if (headHasTrack.has(head)) {
      // 학부/학과 + 세부전공 그룹.
      if (!groups.has(head)) {
        groups.set(head, { base: head, divisionCodes: [], tracks: [] });
        order.push(head);
      }
      const g = groups.get(head)!;
      if (words.length === 1) {
        g.divisionCodes.push(o.value); // 학부/학과 공통
      } else {
        const track = words.slice(1).join(' ').replace(/전공$/, '');
        g.tracks.push({ name: track, code: o.value });
      }
    } else {
      // 단일 학과/전공 (트랙 없는 학과·융합전공·연계전공 등). 융합전공류는 "X"와
      // "X X"가 쌍으로 오고 둘 중 한쪽만 과목을 가지므로 두 코드를 모두 후보로 담는다.
      const key = o.text;
      if (!groups.has(key)) {
        groups.set(key, { base: o.text, divisionCodes: [], tracks: [] });
        order.push(key);
      }
      groups.get(key)!.divisionCodes.push(o.value);
    }
  }
  return order.map((k) => groups.get(k)!).filter(Boolean);
}

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_');
}

/** 카탈로그 파일에 저장되는 과목 행(사이트 크롤 결과 그대로). */
interface OutCourse {
  year: number;
  term: number;
  reqCategory: string;
  title: string;
  code: string;
  credits: number;
  note?: string;
}

/**
 * 기존 카탈로그 파일 형태(부분). thresholds/track 구조 등 사이트에 없는 값은 이 객체를
 * 통째로 보존하고, 과목(courses / tracks[].curriculum)만 새 크롤 결과로 교체한다.
 */
interface ExistingCatalog {
  id: string;
  displayName: string;
  defaultThresholds?: MajorThresholds;
  curriculumUrls?: string[];
  noSecondMajor?: boolean;
  tracks?: {
    name: string;
    thresholds?: MajorThresholds;
    curriculumUrls?: string[];
    curriculum?: OutCourse[];
  }[];
  courses?: OutCourse[];
}

/** 한 학과/학부 group 을 크롤한 결과(파일 I/O 없음). */
interface GroupCrawl {
  base: string;
  /** flat 카탈로그용: division/track 을 코드 기준으로 합친 전체 과목. */
  merged: OutCourse[];
  /** track 이름 -> 해당 track 의 과목. 학부(track) 카탈로그 병합에 쓴다. */
  byTrack: Map<string, OutCourse[]>;
  /** 학부 공통(division) 과목. track 카탈로그에서 각 track 에 합쳐준다. */
  common: OutCourse[];
  hasTracks: boolean;
  linked: boolean;
}

/** CrawledCourse -> OutCourse (note 없음). */
function toOut(c: CrawledCourse): OutCourse {
  return {
    year: c.year,
    term: c.term,
    reqCategory: c.reqCategory,
    title: c.title,
    code: c.code,
    credits: c.credits,
  };
}

/** 한 학과/학부 group 의 공통 과목을 크롤한다. */
async function crawlCommonCourses(
  collCode: string,
  g: DeptGroup,
): Promise<{ common: OutCourse[]; commonCodes: Set<string> }> {
  const common: OutCourse[] = [];
  const commonCodes = new Set<string>();
  for (const divCode of g.divisionCodes) {
    await delay(REQUEST_DELAY);
    const list = await crawlCourses(collCode, divCode);
    if (list.length === 0) continue;
    for (const c of list) {
      if (commonCodes.has(c.code)) continue;
      commonCodes.add(c.code);
      common.push(toOut(c));
    }
    break;
  }
  return { common, commonCodes };
}

/** 한 학부의 세부전공별 과목을 크롤한다. */
async function crawlTrackCourses(
  collCode: string,
  g: DeptGroup,
): Promise<Map<string, OutCourse[]>> {
  const byTrack = new Map<string, OutCourse[]>();
  for (const t of g.tracks) {
    await delay(REQUEST_DELAY);
    const list = await crawlCourses(collCode, t.code);
    const seen = new Set<string>();
    const rows: OutCourse[] = [];
    for (const c of list) {
      if (seen.has(c.code)) continue;
      seen.add(c.code);
      rows.push(toOut(c));
    }
    byTrack.set(t.name, rows);
  }
  return byTrack;
}

/** 공통/track 과목을 flat merged 목록과 track 소속 note로 합친다. */
function mergeCrawledCourses(
  g: DeptGroup,
  common: OutCourse[],
  commonCodes: Set<string>,
  byTrack: Map<string, OutCourse[]>,
): OutCourse[] {
  const hasTracks = g.tracks.length > 0;
  const merged: OutCourse[] = [];
  const mergedByCode = new Map<string, OutCourse>();
  const trackNamesOf = new Map<string, Set<string>>();
  for (const c of common) {
    const row: OutCourse = { ...c, ...(hasTracks ? { note: '공통' } : {}) };
    mergedByCode.set(c.code, row);
    merged.push(row);
  }
  for (const t of g.tracks) {
    for (const c of byTrack.get(t.name) ?? []) {
      if (commonCodes.has(c.code)) continue;
      const existing = mergedByCode.get(c.code);
      if (existing) {
        (
          trackNamesOf.get(c.code) ??
          trackNamesOf.set(c.code, new Set()).get(c.code)!
        ).add(t.name);
      } else {
        const row: OutCourse = { ...c, note: t.name };
        mergedByCode.set(c.code, row);
        trackNamesOf.set(c.code, new Set([t.name]));
        merged.push(row);
      }
    }
  }
  if (hasTracks) {
    const order = g.tracks.map((t) => t.name);
    for (const row of merged) {
      if (row.note === '공통') continue;
      const owned = trackNamesOf.get(row.code);
      if (!owned || owned.size === 0) continue;
      row.note =
        owned.size === order.length
          ? '공통'
          : order.filter((n) => owned.has(n)).join(', ');
    }
  }
  return merged;
}

/** 한 학과/학부 group 의 과목을 크롤한다(파일 I/O 없음). */
async function crawlGroup(collCode: string, g: DeptGroup): Promise<GroupCrawl> {
  const { common, commonCodes } = await crawlCommonCourses(collCode, g);
  const byTrack = await crawlTrackCourses(collCode, g);
  const merged = mergeCrawledCourses(g, common, commonCodes, byTrack);
  return {
    base: g.base,
    merged,
    byTrack,
    common,
    hasTracks: g.tracks.length > 0,
    linked: collCode === LINKED_COLLEGE,
  };
}

/**
 * group -> 카탈로그 이름. id·displayName·파일명이 모두 이 값을 공유한다.
 * 연계전공은 원본의 "연계전공 " 접두어/"연계전공" 접미어를 정리한 뒤 UI 구분을 위해
 * "연계전공" 접미어를 붙여쓰기로 다시 단다(예: "연계전공 국제통상" -> "국제통상연계전공").
 * 여수는 여수 접미어를 붙인다.
 */
function groupName(collCode: string, g: DeptGroup): string {
  const isYeosu = YEOSU_COLLEGES.has(collCode) || YEOSU_DEPTS.has(g.base);
  if (collCode === LINKED_COLLEGE) {
    const base = g.base.replace(/^연계전공\s+/, '').replace(/연계전공$/, '');
    return `${base}연계전공`;
  }
  return isYeosu ? `${g.base}${YEOSU_SUFFIX}` : g.base;
}

/** group -> 저장 파일명(여수 접미어/연계전공 이름 정리 반영). */
function groupFileName(collCode: string, g: DeptGroup): string {
  return `${sanitizeFileName(groupName(collCode, g))}.json`;
}

/**
 * 크롤 결과를 기존 카탈로그 파일에 병합한다. thresholds/track 이름 등 사이트에 없는
 * 값은 보존하고, 과목만 교체한다. `curriculumUrls` 는 최상위/트랙 모두에서 제거한다.
 * 병합 후 파일을 저장하고 교체된 과목 수를 반환한다. 기존 파일이 없으면 -1.
 */
function mergeIntoFile(
  path: string,
  crawl: GroupCrawl,
): { courseCount: number; missing: boolean } {
  if (!existsSync(path)) return { courseCount: 0, missing: true };
  const existing = JSON.parse(readFileSync(path, 'utf-8')) as ExistingCatalog;
  delete existing.curriculumUrls;

  let courseCount = 0;
  if (existing.tracks && existing.tracks.length > 0) {
    // 학부(track) 카탈로그: 각 track 의 curriculum 을 새 과목으로 교체.
    //
    // 사이트의 track 세부전공 dept 는 학부 공통 과목을 포함한 self-contained 목록을
    // 준다(예: 전자컴퓨터공학부 전자공학전공 48과목 = 공통 17 + 전자공학 고유). 따라서
    // 크롤 track 목록을 그대로 curriculum 으로 쓴다(공통을 따로 더하지 않는다).
    //
    // track 이름은 사이트("컴퓨터정보통신공학")와 기존 파일("컴퓨터정보통신")이 다를 수
    // 있어 이름 대신 교과목코드 집합의 겹침(overlap)이 가장 큰 크롤 track 으로 매칭한다.
    const crawlTracks = [...crawl.byTrack.entries()].filter(
      ([, rows]) => rows.length > 0,
    );
    const usedCrawl = new Set<string>();
    for (const t of existing.tracks) {
      delete t.curriculumUrls;
      const existingCodes = new Set((t.curriculum ?? []).map((c) => c.code));
      let best: { name: string; rows: OutCourse[]; overlap: number } | null =
        null;
      for (const [name, rows] of crawlTracks) {
        if (usedCrawl.has(name)) continue;
        const overlap = rows.filter((c) => existingCodes.has(c.code)).length;
        if (!best || overlap > best.overlap) best = { name, rows, overlap };
      }
      // 겹침이 있고(같은 트랙으로 판단) 가장 잘 맞는 크롤 track 을 채택.
      if (best && best.overlap > 0) {
        usedCrawl.add(best.name);
        t.curriculum = best.rows;
      }
      // 매칭 실패(미개설/데이터 없음)면 기존 curriculum 유지.
      courseCount += t.curriculum?.length ?? 0;
    }
  } else {
    // 단일 학과(flat) 카탈로그: courses 를 merged 로 교체(note 포함).
    existing.courses = crawl.merged;
    courseCount = crawl.merged.length;
  }

  writeFileSync(path, JSON.stringify(existing, null, 2) + '\n', 'utf-8');
  return { courseCount, missing: false };
}

/**
 * unmatched(기존 파일 없음) group 을 새 카탈로그 파일로 생성한다(검토용). thresholds 는
 * 사이트에 없으므로 넣지 않고, 크롤한 과목/트랙만 담는다. flat 이면 `courses`, 트랙이 있으면
 * `tracks[].curriculum` 을 채운다. 생성한 과목 수를 반환한다.
 */
function writeNewFile(
  path: string,
  id: string,
  displayName: string,
  crawl: GroupCrawl,
): number {
  let courseCount: number;
  let payload: ExistingCatalog;
  if (crawl.hasTracks) {
    const tracks = [...crawl.byTrack.entries()]
      .filter(([, rows]) => rows.length > 0)
      .map(([name, rows]) => ({ name, curriculum: rows }));
    courseCount = tracks.reduce((n, t) => n + t.curriculum.length, 0);
    payload = { id, displayName, tracks };
  } else {
    payload = { id, displayName, courses: crawl.merged };
    courseCount = crawl.merged.length;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(payload, null, 2) + '\n', 'utf-8');
  return courseCount;
}

interface CrawlResultDelta {
  fileCount: number;
  courseCount: number;
  missingFile: string | null;
}

function processCrawlResult(
  collCode: string,
  g: DeptGroup,
  crawl: GroupCrawl,
): CrawlResultDelta {
  if (crawl.merged.length === 0 && crawl.byTrack.size === 0) {
    console.log(`    - ${g.base}: 과목 0개(skip)`);
    return { fileCount: 0, courseCount: 0, missingFile: null };
  }

  const file = groupFileName(collCode, g);
  const dir = crawl.linked ? OUT_LINKED_DIR : OUT_MAJORS_DIR;
  const path = resolve(dir, file);

  if (DRY) {
    if (!existsSync(path)) {
      console.log(`    - ${g.base}: 기존 파일 없음 -> ${file} (skip, dry)`);
      return { fileCount: 0, courseCount: 0, missingFile: file };
    }
    const total = crawl.hasTracks ? '(track merge)' : crawl.merged.length;
    console.log(`    - ${g.base}: ${total}과목 -> ${file} (dry)`);
    return { fileCount: 0, courseCount: 0, missingFile: null };
  }

  if (!existsSync(path)) {
    if (MISSING_DIR) {
      const newPath = resolve(OUT_MAJORS_DIR, MISSING_DIR, file);
      const name = groupName(collCode, g);
      const n = writeNewFile(newPath, sanitizeFileName(name), name, crawl);
      console.log(
        `    - ${g.base}: ${n}과목 신규 생성${crawl.hasTracks ? ' (track)' : ''} -> ${MISSING_DIR}/${file}`,
      );
      return { fileCount: 1, courseCount: n, missingFile: file };
    }
    console.log(`    - ${g.base}: 기존 파일 없음 -> ${file} (skip)`);
    return { fileCount: 0, courseCount: 0, missingFile: file };
  }

  const res = mergeIntoFile(path, crawl);
  console.log(
    `    - ${g.base}: ${res.courseCount}과목 교체${crawl.hasTracks ? ' (track)' : ''}${crawl.linked ? ' [연계전공]' : ''} -> ${file}`,
  );
  return { fileCount: 1, courseCount: res.courseCount, missingFile: null };
}

/** ------------------------------- main ----------------------------------- */
/**
 * 크롤러 orchestration 진입점. 대학 수집 → 학과 수집 → group 크롤/병합/신규생성 파일 I/O를 순서대로
 * 실행하며, missing/counter 출력은 이 루프의 누적 상태다. 분해 시 dry-run/missing-dir/only-missing
 * 경로가 모두 바뀔 수 있어 원자적 루프를 유지한다.
 */
async function main(): Promise<void> {
  const colleges = ONLY_COLL
    ? [{ value: ONLY_COLL, text: `(coll ${ONLY_COLL})` }]
    : await crawlColleges();
  console.log(`대학 ${colleges.length}개 (대학원 제외)`);

  let fileCount = 0;
  let courseCount = 0;
  const missing: string[] = [];

  for (const coll of colleges) {
    await delay(REQUEST_DELAY);
    const depts = await crawlDepts(coll.value);
    if (depts.length === 0) {
      console.log(`  [${coll.text}] 학과 없음(skip)`);
      continue;
    }
    const allGroups = groupDepts(depts);

    // --only-missing: 크롤 전에 기존 파일이 있는 group 은 걸러낸다(크롤조차 안 함).
    const groups = ONLY_MISSING
      ? allGroups.filter((g) => {
          const dir =
            coll.value === LINKED_COLLEGE ? OUT_LINKED_DIR : OUT_MAJORS_DIR;
          return !existsSync(resolve(dir, groupFileName(coll.value, g)));
        })
      : allGroups;
    console.log(
      `  [${coll.text}] 학과/학부 ${allGroups.length}개${ONLY_MISSING ? ` (unmatched ${groups.length}개만)` : ''}`,
    );
    if (groups.length === 0) continue;

    const crawled = await mapPool(groups, CONCURRENCY, (g) =>
      crawlGroup(coll.value, g),
    );

    for (let i = 0; i < groups.length; i++) {
      const g = groups[i]!;
      const crawl = crawled[i]!;
      const delta = processCrawlResult(coll.value, g, crawl);
      fileCount += delta.fileCount;
      courseCount += delta.courseCount;
      if (delta.missingFile) missing.push(delta.missingFile);
    }
  }

  if (missing.length > 0) {
    console.log(`\n기존 파일 없어 건너뛴 group ${missing.length}개:`);
    for (const m of missing) console.log(`  - ${m}`);
  }
  console.log(
    `\n완료: ${fileCount}개 파일 병합 / ${courseCount}개 과목${DRY ? ' (dry-run, 미저장)' : ''}`,
  );
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
