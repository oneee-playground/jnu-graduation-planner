/**
 * 전남대학교 교육과정검색(CurriCulumnSM.aspx)에서 학부 교육과정을 크롤링해
 * `data/majors/<year>/*.json` (MajorCatalog 형태)로 저장하는 일회성 수집 스크립트.
 *
 * 이 사이트는 이수구분(전필/전선/교필/교선)을 제공하지 않으므로 여기서는 과목명·
 * 학수번호·학점·개설학년/학기만 수집하고 `reqCategory`는 빈 문자열로 둔다(후속
 * 분류 작업에서 채운다). 수집 결과는 `index.json`에 등록하지 않는다.
 *
 * 크롤링 메커니즘(검증됨):
 *   - 세션: 초기 GET(브라우저 User-Agent 필수)으로 ASP.NET_SessionId 확보.
 *   - 학과 목록: GET ?aColl=<대학코드>&aDept=&... → ddl_sch_DEPT 옵션.
 *   - 과목 목록: GET ?aColl=<대학>&aDept=<학과>&aPageNum=<N> → 결과 테이블 +
 *                uChangePage(N) 페이지 링크.
 *
 * 학부 + 세부전공 묶기: ddl_sch_DEPT 는 "인공지능학부"(학부 공통)와 "인공지능학부
 * 소프트웨어전공"처럼 학부명 + 트랙을 함께 노출한다. 같은 학부명으로 시작하는
 * 항목들을 하나의 학부 카탈로그로 합치고, 학부 자체 항목은 note="공통", 트랙 항목은
 * note=<트랙명> 으로 표기한다(인공지능학부.json 방식). 트랙이 없는 단일 학과는
 * tracks 없이 단일 카탈로그로 만든다.
 *
 * 실행: `./node_modules/.bin/tsx scripts/crawl-curriculum.ts [--year 2026] [--coll <코드>] [--dry]`
 */

import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

import type { MajorThresholds } from '../src/lib/majors.js';
import type { CatalogIndexEntry } from '../src/lib/catalog.js';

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

/** 카탈로그 출력 디렉터리: 편성 연도별로 `data/majors/<year>/`. */
const OUT_MAJORS_DIR = resolve(REPO_ROOT, 'data/majors', YEAR);
/** 연계전공 카탈로그 출력 디렉터리 (부/복수/연계 행 전용, 주전공 제외). */
const OUT_LINKED_DIR = resolve(OUT_MAJORS_DIR, '연계전공');

/**
 * 이미 이수구분(reqCategory)이 채워진 카탈로그. 크롤로 덮어쓰지 않고, 대신 크롤
 * 결과와 (code, note) 집합이 일치하는지 검증만 한다.
 */
const PROTECTED = new Set(['전자컴퓨터공학부', '인공지능학부']);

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

/**
 * 부·복수·연계전공 이수 대상이 될 수 없는 학과명(학칙 §50①, 이수 지침 §2 —
 * 간호대학·수의과대학·약학대학·예대(디자인·미술 제외)·의과대학·치의학전문대학원
 * 학·석사통합·자율전공학부·창의융합학부). 해당 카탈로그에 noSecondMajor=true 를
 * 심어 부/복수/연계 드롭다운에서 제외한다. 이름은 여수 접미어 부착 전 base 로 비교.
 */
const NO_SECOND_MAJOR = new Set([
  '간호학과',
  '수의예과',
  '수의학과',
  '약학부',
  '의학과(6년제)',
  '의예과',
  '치의학과',
  '자율전공학부',
  '창의융합학부',
  '국악학과',
  '음악학과',
]);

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
      results[i] = await worker(items[i], i);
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
  for (const o of m[1].matchAll(
    /<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g,
  )) {
    const value = o[1];
    const text = decodeEntities(o[2]);
    if (value) opts.push({ value, text });
  }
  return opts;
}

interface CrawledCourse {
  year: number;
  term: number;
  title: string;
  code: string;
  credits: number;
}

/** Parses the result table rows of a course-list page. */
function parseCourses(html: string): CrawledCourse[] {
  const out: CrawledCourse[] = [];
  for (const tr of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) =>
      stripTags(c[1]),
    );
    // NO | 학년 | 학기 | 교과목명 | 교과목No | 학점 | 이론 | 실험
    if (cells.length < 6) continue;
    const code = cells[4];
    if (!/^[A-Z]{2,4}\d/.test(code)) continue;
    out.push({
      year: Number(cells[1]) || 0,
      term: Number(cells[2]) || 0,
      title: cells[3].replace(/\s+/g, ''),
      code,
      credits: Number(cells[5]) || 0,
    });
  }
  return out;
}

/** Highest page number referenced by uChangePage(N) links (>=1). */
function parseMaxPage(html: string): number {
  let max = 1;
  for (const m of html.matchAll(/uChangePage\((\d+)\)/g)) {
    max = Math.max(max, Number(m[1]));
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
    if (words.length === 2 && words[0] === words[1]) {
      return { value: o.value, text: words[0] };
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
      (words[0].endsWith('학부') || words[0].endsWith('학과'))
    ) {
      headHasTrack.add(words[0]);
    }
  }

  for (const o of cleaned) {
    const words = o.text.split(/\s+/);
    const head = words[0];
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

/** Conservative placeholder thresholds; refined later with [별표 1]. */
function placeholderThresholds(): MajorThresholds {
  return {
    genReq: 0,
    genElec: 0,
    majorReq: 0,
    majorElec: 0,
    majorAdv: 0,
    genSelect: 0,
    total: 130,
    minGpa: 1.75,
    genMax: 45,
    secondMajor: 0,
    minorCredits: 0,
  };
}

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_');
}

interface OutCourse {
  year: number;
  term: number;
  reqCategory: string;
  title: string;
  code: string;
  credits: number;
  note?: string;
}

interface OutTrack {
  name: string;
  thresholds?: MajorThresholds;
}

interface OutCatalog {
  id: string;
  displayName: string;
  defaultThresholds: MajorThresholds;
  noSecondMajor?: boolean;
  tracks?: OutTrack[];
  courses: OutCourse[];
}

/**
 * 보호 대상 카탈로그를 덮어쓰지 않고, 크롤 결과의 (code, note) 집합이 기존 파일과
 * 일치하는지 검증한다. note 는 트랙 순서 차이를 무시하기 위해 토큰 집합으로 비교.
 */
function verifyAgainstExisting(
  base: string,
  file: string,
  crawled: OutCourse[],
): void {
  const path = resolve(OUT_MAJORS_DIR, file);
  let existing: OutCatalog;
  try {
    existing = JSON.parse(readFileSync(path, 'utf-8')) as OutCatalog;
  } catch {
    console.log(`    - ${base}: [검증] 기존 파일 없음(skip)`);
    return;
  }
  const norm = (note?: string): string =>
    (note ?? '').split(', ').filter(Boolean).sort().join(',');
  const toSet = (cs: OutCourse[]): Set<string> =>
    new Set(cs.map((c) => `${c.code}|${norm(c.note)}`));
  const ex = toSet(existing.courses);
  const cr = toSet(crawled);
  const onlyEx = [...ex].filter((x) => !cr.has(x));
  const onlyCr = [...cr].filter((x) => !ex.has(x));
  if (onlyEx.length === 0 && onlyCr.length === 0) {
    console.log(
      `    - ${base}: [검증] 일치 OK (${crawled.length}과목, 미저장)`,
    );
  } else {
    console.log(
      `    - ${base}: [검증] 불일치! 기존 ${existing.courses.length} / 크롤 ${crawled.length}`,
    );
    if (onlyEx.length) console.log(`        기존에만: ${onlyEx.join(' ')}`);
    if (onlyCr.length) console.log(`        크롤에만: ${onlyCr.join(' ')}`);
  }
}

/** 병렬 group 처리 결과. main 에서 순서대로 로그/저장한다. */
interface GroupResult {
  base: string;
  name: string;
  file: string;
  catalog: OutCatalog | null;
  courses: OutCourse[];
  trackCount: number;
  hasTracks: boolean;
  protectedName: boolean;
  /** 연계전공(별도 디렉터리 + index) 여부. */
  linked: boolean;
}

/** 한 학과/학부 group 의 과목을 크롤해 카탈로그를 만든다(파일 I/O 없음). */
async function buildGroup(
  collCode: string,
  g: DeptGroup,
): Promise<GroupResult> {
  const hasTracks = g.tracks.length > 0;
  // code -> merged course. 공통에 있으면 note="공통"으로 고정하고, 없으면
  // 등장한 트랙들을 note 에 누적("전자공학, 시스템반도체" 방식). 같은 코드는
  // 한 행으로 합쳐 기존 카탈로그(과목당 1행)와 동일한 형태를 만든다.
  const byCode = new Map<string, OutCourse>();
  const commonCodes = new Set<string>();

  for (const divCode of g.divisionCodes) {
    await delay(REQUEST_DELAY);
    const list = await crawlCourses(collCode, divCode);
    if (list.length === 0) continue; // 빈 후보 코드는 건너뛴다.
    for (const c of list) {
      commonCodes.add(c.code);
      byCode.set(c.code, {
        year: c.year,
        term: c.term,
        reqCategory: '',
        title: c.title,
        code: c.code,
        credits: c.credits,
        ...(hasTracks ? { note: '공통' } : {}),
      });
    }
    break; // 과목이 나온 첫 후보 코드만 사용.
  }

  const trackCourseCount = new Map<string, number>();
  {
    for (const t of g.tracks) {
      await delay(REQUEST_DELAY);
      const list = await crawlCourses(collCode, t.code);
      trackCourseCount.set(t.name, list.length);
      for (const c of list) {
        if (commonCodes.has(c.code)) continue; // 공통이 우선.
        const existing = byCode.get(c.code);
        if (existing) {
          const tracks = (existing.note ?? '').split(', ').filter(Boolean);
          if (!tracks.includes(t.name)) tracks.push(t.name);
          existing.note = tracks.join(', ');
        } else {
          byCode.set(c.code, {
            year: c.year,
            term: c.term,
            reqCategory: '',
            title: c.title,
            code: c.code,
            credits: c.credits,
            note: t.name,
          });
        }
      }
    }
  }

  // 트랙별 과목 note 정리: 모든 트랙에 등장하면 "공통"으로 승격, 아니면 트랙
  // 이름을 드롭다운 순서로 정렬해 안정적으로 표기.
  if (hasTracks) {
    const trackOrder = g.tracks.map((t) => t.name);
    for (const c of byCode.values()) {
      if (c.note === '공통' || !c.note) continue;
      const owned = c.note.split(', ').filter(Boolean);
      if (owned.length === trackOrder.length) {
        c.note = '공통';
      } else {
        c.note = trackOrder.filter((t) => owned.includes(t)).join(', ');
      }
    }
  }

  const courses = [...byCode.values()];

  // 트랙 목록: 2026 미개설(과목 0개)인 세부전공은 "(데이터 없음)"으로 명시해
  // 드롭다운에서 구분되게 한다(트랙 자체는 유지). thresholds 는 크롤로 알 수 없어
  // 비워 두고, 이후 [별표 1] 기반 분류 작업에서 채운다(MajorTrack.thresholds).
  const trackList: OutTrack[] = g.tracks.map((t) => ({
    name:
      (trackCourseCount.get(t.name) ?? 0) === 0
        ? `${t.name} (데이터 없음)`
        : t.name,
  }));

  // 연계전공: 이름의 "연계전공 " 접두어와 꼬리 "연계전공" 을 벗겨 짧게 쓴다
  // (예: "세무학연계전공" -> "세무학"). 별도 디렉터리(연계전공/)로 저장된다.
  const linked = collCode === LINKED_COLLEGE;

  // 여수 캠퍼스 학과명에 "(여수)" 접미어. 보호 대상 검증은 원래 base 로 한다.
  const isYeosu = YEOSU_COLLEGES.has(collCode) || YEOSU_DEPTS.has(g.base);
  const name = linked
    ? g.base.replace(/^연계전공\s+/, '').replace(/연계전공$/, '')
    : isYeosu
      ? `${g.base}${YEOSU_SUFFIX}`
      : g.base;

  const noSecondMajor = NO_SECOND_MAJOR.has(g.base);

  const catalog: OutCatalog | null =
    courses.length === 0
      ? null
      : {
          id: name,
          displayName: name,
          defaultThresholds: placeholderThresholds(),
          ...(noSecondMajor ? { noSecondMajor: true } : {}),
          ...(hasTracks ? { tracks: trackList } : {}),
          courses,
        };

  return {
    base: g.base,
    name,
    linked,
    file: `${sanitizeFileName(name)}.json`,
    catalog,
    courses,
    trackCount: g.tracks.length,
    hasTracks,
    protectedName: PROTECTED.has(g.base),
  };
}

/** ------------------------------- main ----------------------------------- */
async function main(): Promise<void> {
  const colleges = ONLY_COLL
    ? [{ value: ONLY_COLL, text: `(coll ${ONLY_COLL})` }]
    : await crawlColleges();
  console.log(`대학 ${colleges.length}개 (대학원 제외)`);

  let fileCount = 0;
  let courseCount = 0;
  /** 연계전공 카탈로그의 index 항목(별도 index.json 으로 저장). */
  const linkedIndex: CatalogIndexEntry[] = [];

  for (const coll of colleges) {
    await delay(REQUEST_DELAY);
    const depts = await crawlDepts(coll.value);
    if (depts.length === 0) {
      console.log(`  [${coll.text}] 학과 없음(skip)`);
      continue;
    }
    const groups = groupDepts(depts);
    console.log(`  [${coll.text}] 학과/학부 ${groups.length}개`);

    // 학과 group 을 동시성 CONCURRENCY 로 병렬 크롤. 결과는 입력 순서대로 처리.
    const results = await mapPool(groups, CONCURRENCY, (g) =>
      buildGroup(coll.value, g),
    );

    for (const r of results) {
      if (r.courses.length === 0) {
        console.log(`    - ${r.base}: 과목 0개(skip)`);
        continue;
      }

      // 보호 대상(이미 분류됨): 덮어쓰지 않고 (code, note) 집합만 검증.
      if (r.protectedName) {
        verifyAgainstExisting(
          r.base,
          `${sanitizeFileName(r.base)}.json`,
          r.courses,
        );
        continue;
      }

      const outDir = r.linked ? OUT_LINKED_DIR : OUT_MAJORS_DIR;
      console.log(
        `    - ${r.name}: ${r.courses.length}과목${r.hasTracks ? ` (트랙 ${r.trackCount})` : ''}${r.linked ? ' [연계전공]' : ''} -> ${r.file}`,
      );
      courseCount += r.courses.length;
      fileCount++;
      if (r.linked && r.catalog) {
        linkedIndex.push({
          id: r.catalog.id,
          displayName: r.catalog.displayName,
          file: r.file,
        });
      }
      if (!DRY && r.catalog) {
        if (r.linked) mkdirSync(OUT_LINKED_DIR, { recursive: true });
        writeFileSync(
          resolve(outDir, r.file),
          JSON.stringify(r.catalog, null, 2) + '\n',
          'utf-8',
        );
      }
    }
  }

  // 연계전공 index.json (부/복수/연계 행 전용 목록). 이름순 정렬.
  if (!DRY && linkedIndex.length > 0) {
    linkedIndex.sort((a, b) =>
      a.displayName.localeCompare(b.displayName, 'ko'),
    );
    mkdirSync(OUT_LINKED_DIR, { recursive: true });
    writeFileSync(
      resolve(OUT_LINKED_DIR, 'index.json'),
      JSON.stringify(linkedIndex, null, 2) + '\n',
      'utf-8',
    );
    console.log(`\n연계전공 index.json: ${linkedIndex.length}개`);
  }

  console.log(
    `\n완료: ${fileCount}개 파일 / ${courseCount}개 과목${DRY ? ' (dry-run, 미저장)' : ''}`,
  );
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
