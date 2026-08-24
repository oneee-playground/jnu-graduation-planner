/**
 * [UNSTABLE] 전남대 강의시간표(hakstd) 학부시간표 전수조회(Suup030_C.aspx)로
 * 개설 강좌의 교과구분(전필/전선/교선/일선/전공)을 수집해, 기존 카탈로그
 * (`data/majors/<year>/*.json`)의 각 과목 `reqCategory`를 채우는 스크립트.
 *
 * ── 왜 "unstable" 인가 ──────────────────────────────────────────────────────
 * hakstd 교과구분은 "실제 개설된 강좌 스냅샷" 이라 교육과정 편성표와 100% 일치하지
 * 않는다. 확인된 한계:
 *   1) 미개설 과목은 교과구분을 알 수 없어 채워지지 않는다(여러 학년도·학기를
 *      순회해 커버리지를 높이지만 여전히 빈칸이 남을 수 있다).
 *   2) 같은 학수번호라도 학과·트랙·연도에 따라 전필/전선이 갈릴 수 있다(전자컴퓨터
 *      공학부에서 자료구조가 트랙에 따라 전필/전선으로 상이하게 나온 사례).
 *   3) 교양 편성(교필 vs 교선) 표기가 편람과 어긋날 수 있다.
 * 따라서 이 결과는 "1차 자동 채움" 이며, 이후 수동 검토로 바로잡는 것을 전제로 한다.
 *
 * 이미 사람이 분류를 확정한 카탈로그(PROTECTED)는 건드리지 않는다.
 *
 * ── 크롤 메커니즘(검증됨) ───────────────────────────────────────────────────
 * 컨트롤 접두어 P = 'ctl00$ctl00$ContentPlaceHolder$ContentPlaceHolderSub$'.
 * 순수 WebForms 포스트백(AJAX 아님). 브라우저 UA 로 GET → ASP.NET_SessionId 확보.
 * 드롭다운 연쇄 포스트백으로 학과 옵션을 채운다:
 *   ddlYear → ddlTerm → ddlSubj(=2 전공/학부) → ddlDaesang(=1 광주/2 여수)
 *   → ddlColl(대학) → ddlDept(학과)
 * 조회 트리거는 lBtnLst 포스트백. 단, 서버는 드롭다운이 아니라 CheckVal() 이
 * 세팅하는 hidden 필드를 읽으므로 아래 hidden 을 직접 채워 보내야 그리드가 나온다:
 *   hdYY, hdTerm, hdCURR_KIND(=ddlSubj), hdCAMPUS_FG(=ddlDaesang),
 *   hdNOW_GRADE(=0), hdCOLL, hdDEPT, hdYY_FG=' ', hdSTUDY_AREA=' ',
 *   hdDETAIL_AREA=' '.
 * 결과 그리드 gvData 14열: 수업장소|교과목명|교과목번호-분반|교과구분|대상학년|
 *   수업계획서|Syllabus|학점|여석|수강대상|담당교수|강의시간|강의실|비고.
 *   교과구분 = cell[3], 학수번호 = cell[2].split('-')[0].
 *
 * 실행:
 *   ./node_modules/.bin/tsx scripts/crawl-reqcategory-unstable.ts \
 *       [--year 2026] [--terms 1,2] [--back-years 2] [--coll <코드>] [--dry]
 *   --year       카탈로그 편성 연도(파일 디렉터리). 기본 2026.
 *   --terms      순회할 학기. 기본 "1,2".
 *   --back-years 조회 학년도를 YEAR 부터 몇 년 뒤로 더 볼지. 기본 2 (YEAR, YEAR-1, YEAR-2).
 *   --coll       단일 대학 코드만(디버그).
 *   --dry        파일을 쓰지 않고 매칭/충돌 리포트만 출력.
 */

import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

const BASE = 'https://hakstd.jnu.ac.kr/web/Suup/TimeTable/Suup030_C.aspx';
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
/** ASP.NET 컨트롤 이름 접두어. */
const P = 'ctl00$ctl00$ContentPlaceHolder$ContentPlaceHolderSub$';

/** hakstd 교과구분 → 카탈로그 reqCategory. 신뢰 못 할 값은 매핑에서 제외. */
const KIND_MAP: Record<string, string> = {
  전필: '전필',
  전선: '전선',
  교필: '교필',
  교선: '교선',
};

/** 사람이 분류를 확정한 카탈로그(덮어쓰지 않음). */
const PROTECTED = new Set(['전자컴퓨터공학부', '인공지능학부']);

/** 학부 대학 코드만: 30xxxxxx (대학원 2000xxxx / 협약대학 30890001 제외). */
function isUndergradColl(code: string): boolean {
  return /^30\d{6}$/.test(code) && code !== '30890001';
}

/** ------------------------------- CLI args ------------------------------- */
const args = process.argv.slice(2);
function argVal(flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}
const YEAR = argVal('--year') ?? '2026';
const TERMS = (argVal('--terms') ?? '1,2').split(',').map((s) => s.trim());
const BACK_YEARS = Number(argVal('--back-years') ?? '2');
const ONLY_COLL = argVal('--coll');
const DRY = args.includes('--dry');

/** 조회할 (학년도, 학기) 쌍. YEAR 부터 BACK_YEARS 만큼 뒤로. */
const YEAR_TERMS: [string, string][] = [];
for (let y = Number(YEAR); y >= Number(YEAR) - BACK_YEARS; y--) {
  for (const t of TERMS) YEAR_TERMS.push([String(y), t]);
}

const OUT_MAJORS_DIR = resolve(REPO_ROOT, 'data/majors', YEAR);

/** ------------------------------ HTTP layer ------------------------------ */
let cookie = '';

async function http(method: 'GET' | 'POST', body?: string): Promise<string> {
  const res = await fetch(BASE, {
    method,
    headers: {
      'User-Agent': UA,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(method === 'POST'
        ? {
            'Content-Type': 'application/x-www-form-urlencoded',
            Referer: BASE,
          }
        : {}),
    },
    ...(body ? { body } : {}),
    redirect: 'manual',
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) {
    const m = /ASP\.NET_SessionId=[^;]+/.exec(setCookie);
    if (m) cookie = m[0];
  }
  if (res.status >= 300 && res.status < 400) {
    throw new Error(`Unexpected redirect ${res.status} (session lost?)`);
  }
  return res.text();
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
const REQUEST_DELAY = 120;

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

/** 페이지의 모든 hidden input 을 name→value 로 수집(순서 무관 속성 대응). */
function hiddenFields(html: string): Record<string, string> {
  const f: Record<string, string> = {};
  for (const m of html.matchAll(/<input\b[^>]*>/g)) {
    const tag = m[0];
    if (!/type="hidden"/.test(tag)) continue;
    const name = /name="([^"]+)"/.exec(tag)?.[1];
    const value = /value="([^"]*)"/.exec(tag)?.[1] ?? '';
    if (name) f[name] = value;
  }
  return f;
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
    if (o[1]) opts.push({ value: o[1], text: decodeEntities(o[2]) });
  }
  return opts;
}

/** __EVENTTARGET/ARGUMENT + hidden + overrides 를 폼 바디로 인코딩. */
function encodeForm(
  hidden: Record<string, string>,
  target: string,
  overrides: Record<string, string>,
): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(hidden)) p.set(k, v);
  for (const [k, v] of Object.entries(overrides)) p.set(k, v);
  p.set('__EVENTTARGET', target);
  p.set('__EVENTARGUMENT', '');
  return p.toString();
}

interface GridRow {
  code: string;
  kind: string;
}
/** 결과 그리드 gvData 파싱. 학수번호 code + 교과구분 kind. */
function parseGrid(html: string): GridRow[] {
  const out: GridRow[] = [];
  const gv = /id="[^"]*gvData"[\s\S]*?<\/table>/.exec(html);
  const scope = gv ? gv[0] : html;
  for (const tr of scope.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) =>
      stripTags(c[1]),
    );
    if (cells.length < 4) continue;
    const code = cells[2].split('-')[0].trim();
    const kind = cells[3].trim();
    if (!/^[A-Z]{2,4}\d/.test(code)) continue;
    out.push({ code, kind });
  }
  return out;
}

/** --------------------------- crawl: drilldown --------------------------- */
/** 광주(1)·여수(2) 각각에 대해 대학/학과 드롭다운을 세팅하는 세션 상태. */
interface DrillState {
  hidden: Record<string, string>;
  overrides: Record<string, string>;
}

/** GET → ddlYear→ddlTerm→ddlSubj→ddlDaesang 까지 포스트백. 대학 옵션 확보. */
async function openSession(
  year: string,
  term: string,
  campus: '1' | '2',
): Promise<{ state: DrillState; html: string }> {
  let html = await http('GET');
  let hidden = hiddenFields(html);
  const ov: Record<string, string> = {};

  ov[`${P}ddlYear`] = year;
  html = await http('POST', encodeForm(hidden, `${P}ddlYear`, ov));
  hidden = hiddenFields(html);

  ov[`${P}ddlTerm`] = term;
  html = await http('POST', encodeForm(hidden, `${P}ddlTerm`, ov));
  hidden = hiddenFields(html);

  ov[`${P}ddlSubj`] = '2'; // 전공(학부)
  html = await http('POST', encodeForm(hidden, `${P}ddlSubj`, ov));
  hidden = hiddenFields(html);

  ov[`${P}ddlDaesang`] = campus; // 1 광주 / 2 여수
  html = await http('POST', encodeForm(hidden, `${P}ddlDaesang`, ov));
  hidden = hiddenFields(html);

  return { state: { hidden, overrides: ov }, html };
}

/** ddlColl 포스트백 → 학과(ddlDept) 옵션 반환 + state 갱신. */
async function selectColl(
  state: DrillState,
  collCode: string,
): Promise<Option[]> {
  state.overrides[`${P}ddlColl`] = collCode;
  const html = await http(
    'POST',
    encodeForm(state.hidden, `${P}ddlColl`, state.overrides),
  );
  state.hidden = hiddenFields(html);
  return parseSelect(html, 'ddlDept');
}

/** ddlDept 포스트백 → lBtnLst 조회 → 그리드 행 반환. */
async function queryDept(
  state: DrillState,
  year: string,
  term: string,
  campus: '1' | '2',
  collCode: string,
  deptCode: string,
): Promise<GridRow[]> {
  state.overrides[`${P}ddlDept`] = deptCode;
  let html = await http(
    'POST',
    encodeForm(state.hidden, `${P}ddlDept`, state.overrides),
  );
  state.hidden = hiddenFields(html);

  // CheckVal() 이 세팅하는 hidden 을 직접 채워 lBtnLst 조회.
  const searchOv: Record<string, string> = {
    ...state.overrides,
    [`${P}hdYY`]: year,
    [`${P}hdTerm`]: term,
    [`${P}hdCURR_KIND`]: '2',
    [`${P}hdCAMPUS_FG`]: campus,
    [`${P}hdNOW_GRADE`]: '0',
    [`${P}hdCOLL`]: collCode,
    [`${P}hdDEPT`]: deptCode,
    [`${P}hdYY_FG`]: ' ',
    [`${P}hdSTUDY_AREA`]: ' ',
    [`${P}hdDETAIL_AREA`]: ' ',
  };
  html = await http('POST', encodeForm(state.hidden, `${P}lBtnLst`, searchOv));
  state.hidden = hiddenFields(html);
  return parseGrid(html);
}

/** ---------------------------- name grouping ----------------------------- */
/**
 * 학과 옵션명을 카탈로그 파일명과 맞춰 그룹핑한다. crawl-curriculum.ts 의 학부+
 * 트랙 묶음 규칙과 동일: "인공지능학부" + "인공지능학부 소프트웨어전공" → head
 * "인공지능학부" 하나로 묶고 트랙 코드도 함께 조회한다. 단일 학과는 그대로.
 * (교과구분 수집이 목적이므로 트랙 note 는 신경 쓰지 않고 code→kind 만 모은다.)
 */
interface DeptGroup {
  base: string;
  codes: string[]; // 학부 본체 + 트랙 dept 코드 전부
}
function groupDepts(opts: Option[]): DeptGroup[] {
  const cleaned = opts.map((o) => {
    const w = o.text.split(/\s+/);
    if (w.length === 2 && w[0] === w[1]) return { value: o.value, text: w[0] };
    return o;
  });
  const headHasTrack = new Set<string>();
  for (const o of cleaned) {
    const w = o.text.split(/\s+/);
    if (w.length > 1 && (w[0].endsWith('학부') || w[0].endsWith('학과')))
      headHasTrack.add(w[0]);
  }
  const groups = new Map<string, DeptGroup>();
  const order: string[] = [];
  for (const o of cleaned) {
    const w = o.text.split(/\s+/);
    const head = w[0];
    const key = headHasTrack.has(head) ? head : o.text;
    if (!groups.has(key)) {
      groups.set(key, { base: key, codes: [] });
      order.push(key);
    }
    groups.get(key)!.codes.push(o.value);
  }
  return order.map((k) => groups.get(k)!);
}

/**
 * 이름 매칭용 정규화. 여수 접미어 "(여수)" 와 연계전공 접두/접미어를 제거해
 * hakstd 학과명("시설경영연계전공")과 카탈로그 파일명("시설경영")을 맞춘다.
 * (crawl-curriculum.ts 의 연계전공 이름 규칙과 동일.)
 */
const YEOSU_SUFFIX = '(여수)';
function normalizeName(name: string): string {
  let s = name;
  if (s.endsWith(YEOSU_SUFFIX)) s = s.slice(0, -YEOSU_SUFFIX.length);
  s = s.replace(/^연계전공\s+/, '').replace(/연계전공$/, '');
  return s.trim();
}

/** ---------------------------- catalog index ----------------------------- */
interface Course {
  reqCategory: string;
  title: string;
  code: string;
  [k: string]: unknown;
}
interface Catalog {
  id: string;
  displayName: string;
  courses: Course[];
  [k: string]: unknown;
}

/**
 * 카탈로그 파일(주전공 + 연계전공 하위 디렉터리)을 로드해 정규화 이름 → 파일들 로
 * 색인. 이름 매칭은 여수 접미어·연계전공 접두/접미어를 벗긴 base 로 한다.
 */
function loadCatalogs(dirs: string[]): {
  byBase: Map<string, { path: string; cat: Catalog }[]>;
} {
  const byBase = new Map<string, { path: string; cat: Catalog }[]>();
  for (const dir of dirs) {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith('.json') || name === 'index.json') continue;
      const path = resolve(dir, name);
      const cat = JSON.parse(readFileSync(path, 'utf-8')) as Catalog;
      if (!Array.isArray(cat.courses)) continue;
      const base = normalizeName(cat.displayName);
      const arr = byBase.get(base) ?? [];
      arr.push({ path, cat });
      byBase.set(base, arr);
    }
  }
  return { byBase };
}

/** ------------------------------- main ----------------------------------- */
async function main(): Promise<void> {
  console.log(
    `[UNSTABLE] hakstd 교과구분 수집 → data/majors/${YEAR}/*.json reqCategory 채움`,
  );
  console.log(
    `조회 학년도·학기: ${YEAR_TERMS.map((yt) => yt.join('/')).join(', ')}`,
  );
  console.log(`PROTECTED(건드리지 않음): ${[...PROTECTED].join(', ')}`);
  console.log(DRY ? '*** DRY-RUN: 파일 미저장 ***\n' : '');

  // 1) hakstd 전수조회: base 학과명 → Map<code, Map<kind, count>>
  const kindsByBase = new Map<string, Map<string, Map<string, number>>>();
  const addKind = (base: string, code: string, kind: string): void => {
    let byCode = kindsByBase.get(base);
    if (!byCode) {
      byCode = new Map();
      kindsByBase.set(base, byCode);
    }
    let byKind = byCode.get(code);
    if (!byKind) {
      byKind = new Map();
      byCode.set(code, byKind);
    }
    byKind.set(kind, (byKind.get(kind) ?? 0) + 1);
  };

  for (const [year, term] of YEAR_TERMS) {
    // 캠퍼스1(광주)로 세션을 열어 전 대학 목록을 얻고, 각 대학이 여수 캠퍼스면
    // 그 대학만 캠퍼스2 세션으로 다시 조회한다(불필요한 교차 조회 방지).
    await delay(REQUEST_DELAY);
    const { html: html1 } = await openSession(year, term, '1');
    const allColls = parseSelect(html1, 'ddlColl').filter((c) =>
      ONLY_COLL ? c.value === ONLY_COLL : isUndergradColl(c.value),
    );
    const seenColl = new Set<string>();
    const colls = allColls.filter((c) => {
      if (seenColl.has(c.value)) return false;
      seenColl.add(c.value);
      return true;
    });

    for (const coll of colls) {
      // 대학명에 "[여수]" 가 있으면 여수 캠퍼스(2), 아니면 광주(1).
      const campus: '1' | '2' = /\[여수\]/.test(coll.text) ? '2' : '1';
      // 각 대학마다 그 캠퍼스로 새 세션(드롭다운 상태를 캠퍼스별로 확립).
      await delay(REQUEST_DELAY);
      const { state } = await openSession(year, term, campus);
      const depts = await selectColl(state, coll.value);
      if (depts.length === 0) continue;
      const groups = groupDepts(depts);
      let rows = 0;
      for (const g of groups) {
        for (const deptCode of g.codes) {
          await delay(REQUEST_DELAY);
          const grid = await queryDept(
            state,
            year,
            term,
            campus,
            coll.value,
            deptCode,
          );
          for (const r of grid) {
            addKind(normalizeName(g.base), r.code, r.kind);
            rows++;
          }
        }
      }
      console.log(
        `  ${year}/${term} 캠퍼스${campus} [${coll.text}] ${groups.length}그룹 → ${rows}행`,
      );
    }
  }

  // 2) 카탈로그 조인(주전공 + 연계전공): base 이름 매칭 → code 별 최빈 교과구분.
  const { byBase } = loadCatalogs([
    OUT_MAJORS_DIR,
    resolve(OUT_MAJORS_DIR, '연계전공'),
  ]);

  let filesTouched = 0;
  let filled = 0;
  let overwriteConflicts = 0;
  let unmatchedBases = 0;

  for (const [base, entries] of byBase) {
    const byCode = kindsByBase.get(base);
    for (const { path, cat } of entries) {
      if (PROTECTED.has(cat.displayName) || PROTECTED.has(base)) continue;
      if (!byCode) {
        unmatchedBases++;
        continue;
      }
      let changed = false;
      let fileFilled = 0;
      let fileConflict = 0;
      for (const course of cat.courses) {
        const byKind = byCode.get(course.code);
        if (!byKind) continue;
        // 최빈 교과구분 선택(동률이면 전필>전선>교필>교선 우선).
        const priority = ['전필', '전선', '교필', '교선'];
        let best = '';
        let bestN = -1;
        for (const [kind, n] of byKind) {
          const mapped = KIND_MAP[kind];
          if (!mapped) continue;
          const better =
            n > bestN ||
            (n === bestN && priority.indexOf(mapped) < priority.indexOf(best));
          if (better) {
            best = mapped;
            bestN = n;
          }
        }
        if (!best) continue;
        if (course.reqCategory && course.reqCategory !== best) {
          fileConflict++;
        }
        if (course.reqCategory !== best) {
          course.reqCategory = best;
          changed = true;
          fileFilled++;
        }
      }
      if (changed) {
        filesTouched++;
        filled += fileFilled;
        overwriteConflicts += fileConflict;
        console.log(
          `  ✎ ${cat.displayName}: ${fileFilled}과목 채움${
            fileConflict ? ` (기존값 변경 ${fileConflict})` : ''
          }`,
        );
        if (!DRY) {
          writeFileSync(path, JSON.stringify(cat, null, 2) + '\n', 'utf-8');
        }
      }
    }
  }

  console.log(
    `\n완료: ${filesTouched}개 파일 / ${filled}과목 채움 / 기존값 변경 ${overwriteConflicts} / 매칭 안 된 base ${unmatchedBases}${
      DRY ? ' (dry-run, 미저장)' : ''
    }`,
  );
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
