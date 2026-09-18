// Form driver for the client-side planner generator. Loads the bundled API
// (generate.bundle.js sets window.JnuPlanner) and wires the major picker +
// generate button. All .xlsx generation happens in the browser; no backend.

import './generate.bundle.js';

// Roles selectable in the repeatable secondary-major list (주전공 is a single
// dropdown handled separately). 부전공/복수/연계 are all unlimited. 참고전공은 졸업
// 요건에 반영되지 않는 과목 참조용 전공(자기설계전공 등에서 다른 학과 교육과정을
// 과목명·학점 자동완성용으로 끌어올 때 사용)으로, 개수 제한 없이 추가할 수 있다.
const EXTRA_ROLES = ['복수전공', '부전공', '연계전공', '참고전공'];

// 주전공으로 고르면 복수전공(제2전공) 이수가 졸업 필수인 학과의 카탈로그 id.
// src/lib/majors.ts 의 REQUIRES_SECOND_MAJOR_IDS 와 반드시 일치시킨다.
const REQUIRES_SECOND_MAJOR_IDS = ['자율전공학부'];

const statusEl = document.getElementById('status');
const primarySel = document.getElementById('primary-major');
const primaryTrackField = document.getElementById('primary-track-field');
const primaryTrackSel = document.getElementById('primary-track');
const extrasEl = document.getElementById('extra-majors');
const addBtn = document.getElementById('add-major');
const form = document.getElementById('gen-form');

// 주전공 카탈로그(연계전공 제외). 연계전공은 별도 index(linkedIndex)로 관리하며
// 부/복수/연계 행에서만 고를 수 있다(학칙 §50② — 단독 졸업 불가).
let catalogIndex = [];
// 연계전공 카탈로그. role="연계전공" 행의 드롭다운에만 쓰인다.
let linkedIndex = [];

function setStatus(msg, kind) {
  statusEl.textContent = msg;
  statusEl.className = 'status' + (kind ? ` status--${kind}` : '');
}

/** All entries referenced anywhere in the form, for id→entry lookup. */
function allEntries() {
  return [...catalogIndex, ...linkedIndex];
}

/**
 * The catalog list a given role may pick from:
 *  - 연계전공 → 연계전공 index.
 *  - 부전공 → 주전공 카탈로그 중 부·복수 불가 학과(noSecondMajor)를 뺀 것. 부전공
 *    전용 학과(minorOnly, 예: 양자보안차세대통신융합전공)는 여기에만 나타난다.
 *  - 복수전공 / 참고전공 → 주전공 카탈로그 중 noSecondMajor·minorOnly 를 모두 뺀 것.
 *    (참고전공은 순수 과목 참조용이지만, 참조 대상은 복수전공 이수 가능 학과와 같은
 *    범위로 노출한다 — 부전공 전용(minorOnly)·자체 학위 불가 학과(noSecondMajor)는 제외.)
 *  - else (주전공) → 주전공 카탈로그 중 minorOnly(부전공 전용)를 뺀 것.
 */
function entriesForRole(role) {
  if (role === '연계전공') return linkedIndex;
  if (role === '부전공') {
    return catalogIndex.filter((e) => !e.noSecondMajor);
  }
  if (role === '복수전공' || role === '참고전공') {
    return catalogIndex.filter((e) => !e.noSecondMajor && !e.minorOnly);
  }
  return catalogIndex.filter((e) => !e.minorOnly);
}

/** Fills a <select> with the given catalog entries (clearing it first). */
function fillCatalogOptions(select, entries) {
  select.innerHTML = '';
  for (const entry of entries) {
    const opt = document.createElement('option');
    opt.value = entry.id;
    opt.textContent = entry.displayName;
    select.appendChild(opt);
  }
}

/** Returns the track (세부전공) names of a catalog by id, fetching+caching as needed. */
async function tracksForCatalog(catalogId) {
  const entry = allEntries().find((e) => e.id === catalogId);
  if (!entry) return [];
  const catalog = await window.JnuPlanner.loadCatalog(entry);
  // tracks are MajorTrack objects ({ name, thresholds? }); the UI only needs names.
  return Array.isArray(catalog.tracks) ? catalog.tracks.map((t) => t.name) : [];
}

/**
 * Populates a 세부전공 <select> from a catalog's tracks and shows/hides its
 * wrapper. When the catalog is a single 학과 (no tracks), the field is hidden
 * and cleared (no track flows into config). When `suffix` is true the option
 * label gets a "전공" suffix; this is used for both the 주전공 selector and the
 * compact 복수/부전공 rows.
 */
async function syncTrackField(catalogId, fieldEl, selectEl, suffix = false) {
  const tracks = await tracksForCatalog(catalogId);
  selectEl.innerHTML = '';
  if (tracks.length === 0) {
    fieldEl.hidden = true;
    return;
  }
  for (const t of tracks) {
    const opt = document.createElement('option');
    opt.value = t;
    opt.textContent = suffix && !t.endsWith('전공') ? `${t}전공` : t;
    selectEl.appendChild(opt);
  }
  fieldEl.hidden = false;
}

/**
 * Builds one repeatable 복수/연계전공 row: catalog + 세부전공(학부일 때) + 전공종류
 * (role) + remove. The 세부전공 select carries no label and its options use the
 * "전공" suffix; it sits before the role select.
 */
function extraRow() {
  const row = document.createElement('div');
  row.className = 'major-row';

  // 전공종류(role) 먼저 정한다 — role 이 카탈로그 목록을 결정하기 때문.
  const roleSel = document.createElement('select');
  roleSel.className = 'major-role';
  for (const role of EXTRA_ROLES) {
    const opt = document.createElement('option');
    opt.value = role;
    opt.textContent = role;
    roleSel.appendChild(opt);
  }

  const catSel = document.createElement('select');
  catSel.className = 'major-catalog';

  // 세부전공 (학부일 때만 보임). No label; wrapper hides as a unit.
  const trackField = document.createElement('span');
  trackField.className = 'major-track-field';
  trackField.hidden = true;
  const trackSel = document.createElement('select');
  trackSel.className = 'major-track';
  trackField.append(trackSel);

  const rm = document.createElement('button');
  rm.type = 'button';
  rm.className = 'major-remove';
  rm.textContent = '삭제';
  rm.addEventListener('click', () => row.remove());

  // role 변경 → 카탈로그 목록을 다시 채우고 세부전공을 재동기화.
  roleSel.addEventListener('change', () => {
    fillCatalogOptions(catSel, entriesForRole(roleSel.value));
    void syncTrackField(catSel.value, trackField, trackSel, true);
  });
  catSel.addEventListener('change', () => {
    void syncTrackField(catSel.value, trackField, trackSel, true);
  });

  fillCatalogOptions(catSel, entriesForRole(roleSel.value));
  void syncTrackField(catSel.value, trackField, trackSel, true);

  // Order: 전공종류(role), catalog, 세부전공, remove.
  row.append(roleSel, catSel, trackField, rm);
  return row;
}

async function init() {
  try {
    setStatus('전공 목록을 불러오는 중…');
    [catalogIndex, linkedIndex] = await Promise.all([
      window.JnuPlanner.loadCatalogIndex(),
      window.JnuPlanner.loadLinkedCatalogIndex(),
    ]);
    if (catalogIndex.length === 0) {
      setStatus('등록된 전공 카탈로그가 없습니다.', 'error');
      return;
    }
    // 주전공 드롭다운은 주전공 카탈로그만(연계전공은 별도 index 라 자동 제외,
    // 부전공 전용 minorOnly 학과는 entriesForRole 에서 제외).
    fillCatalogOptions(primarySel, entriesForRole('주전공'));
    primarySel.addEventListener('change', () => {
      void syncTrackField(
        primarySel.value,
        primaryTrackField,
        primaryTrackSel,
        true,
      );
    });
    await syncTrackField(
      primarySel.value,
      primaryTrackField,
      primaryTrackSel,
      true,
    );
    setStatus('');
  } catch (err) {
    console.error(err);
    setStatus(`전공 목록을 불러오지 못했습니다: ${err.message}`, 'error');
  }
}

addBtn.addEventListener('click', () => {
  extrasEl.appendChild(extraRow());
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();

  // Ordered selections: 주전공 first, then all secondary majors in row order.
  const primary = { catalogId: primarySel.value, role: '주전공' };
  if (!primaryTrackField.hidden && primaryTrackSel.value) {
    primary.selectedTrack = primaryTrackSel.value;
  }
  const selections = [primary];
  for (const row of extrasEl.querySelectorAll('.major-row')) {
    const sel = {
      catalogId: row.querySelector('.major-catalog').value,
      role: row.querySelector('.major-role').value,
    };
    const trackField = row.querySelector('.major-track-field');
    const trackSel = row.querySelector('.major-track');
    if (trackField && !trackField.hidden && trackSel.value) {
      sel.selectedTrack = trackSel.value;
    }
    selections.push(sel);
  }

  // 자율전공학부 등 제2전공(복수전공) 의무 학과를 주전공으로 골랐으면, 복수전공이 최소
  // 하나 있어야 한다(학칙 제50조① 단서). 없으면 서버·CLI 와 동일하게 생성을 막는다.
  if (REQUIRES_SECOND_MAJOR_IDS.includes(primary.catalogId)) {
    const hasDouble = selections.some((s) => s.role === '복수전공');
    if (!hasDouble) {
      const name =
        allEntries().find((e) => e.id === primary.catalogId)?.displayName ??
        primary.catalogId;
      setStatus(
        `${name}은(는) 복수전공(제2전공)이 졸업 필수 요건입니다. '전공 추가'로 복수전공을 하나 이상 추가해 주세요.`,
        'error',
      );
      return;
    }
  }

  const student = {
    entryYear: Number(document.getElementById('entry-year').value),
    track: document.getElementById('track').value,
  };

  try {
    setStatus('플래너를 생성하는 중… (잠시만 기다려 주세요)');
    const config = await window.JnuPlanner.buildConfig(
      student,
      selections,
      allEntries(),
    );
    const name = await window.JnuPlanner.generateAndDownload(config);
    setStatus(`생성 완료: ${name} 을(를) 내려받았습니다.`, 'ok');
  } catch (err) {
    console.error(err);
    setStatus(`생성 실패: ${err.message}`, 'error');
  }
});

init();
