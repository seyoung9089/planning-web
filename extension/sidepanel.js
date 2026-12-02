import 'pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css';
import '../src/shared/base.css';
import './sidepanel.css';
import { onAuthChange, signOut, subscribeChanges, listEventsBetween, listTodos, addEvent, addTodo, addRepeatEvents, addRepeat, addNote, subscribeNotes, subscribeDiary } from '../src/shared/api.js';
import { createDiary } from '../src/shared/diary.js';
import { periodLabel, isTimetable } from '../src/shared/timetable.js';
import { renderAuthForm, createTodoList, attachDuePopup } from '../src/shared/ui.js';
import { parseQuick, parseNote } from '../src/shared/quickParse.js';
import { previewOf, EMPTY_HINT } from '../src/shared/preview.js';
import { createNotePad } from './notepad.js';
import { createEventAdder } from './eventAdder.js';
import { findGaps, groupOverlaps } from '../src/shared/freeTime.js';
import { toDateKey, addDays, fromKeys } from '../src/shared/dates.js';

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const app = document.getElementById('app');
const logoutButton = document.getElementById('logout');
const todayTitle = document.getElementById('today-title');
let unsubscribe = null;
let unsubscribeNotes = null;
let unsubscribeDiary = null;
let ticker = null;
let currentUserId; // 처음엔 undefined여야 "로그아웃 상태"도 한 번 그려집니다

logoutButton.addEventListener('click', signOut);

const pad = (n) => String(n).padStart(2, '0');
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;


// 백그라운드에 알림 예약을 다시 하라고 알려 줍니다
function notifyBackground() {
  chrome.runtime?.sendMessage?.({ type: 'schedule-changed' }).catch?.(() => {});
}

function renderPanel() {
  app.innerHTML = `
    <form class="quick">
      <input name="text" placeholder="예: 내일 7시 학원 / 금요일 수행평가" autocomplete="off" maxlength="200" autofocus />
      <p class="preview" aria-live="polite"></p>
    </form>
    <section class="memo" id="memo"></section>
    <section id="diary"></section>
    <section class="day">
      <div class="day-head">
        <button type="button" class="day-nav" data-move="-1" aria-label="이전 날" title="이전 날">‹</button>
        <h2 class="day-title"></h2>
        <button type="button" class="day-nav" data-move="1" aria-label="다음 날" title="다음 날">›</button>
        <span class="day-spacer"></span>
        <button type="button" class="day-today" hidden>오늘</button>
        <button type="button" class="day-add" aria-expanded="false">+ 일정</button>
      </div>
      <div class="ev-add-wrap" hidden></div>
      <ul class="events"></ul>
    </section>
    <section>
      <h2>할 일</h2>
      <div id="todo-list"></div>
    </section>`;

  const form = app.querySelector('.quick');
  const preview = app.querySelector('.preview');
  const eventList = app.querySelector('.events');
  const dayTitle = app.querySelector('.day-title');
  const todayButton = app.querySelector('.day-today');
  const addButton = app.querySelector('.day-add');
  let todayEvents = []; // 지금 보고 있는 날의 일정
  let viewKey = toDateKey(new Date()); // 지금 보고 있는 날 (‹ › 로 하루씩 넘깁니다)

  const adderWrap = app.querySelector('.ev-add-wrap');
  const adder = createEventAdder(adderWrap, {
    onSaved: () => {
      refreshEvents();
      notifyBackground();
      syncAddButton();
    },
  });
  function syncAddButton() {
    addButton.setAttribute('aria-expanded', String(adder.isOpen));
    addButton.classList.toggle('on', adder.isOpen);
  }
  addButton.addEventListener('click', () => {
    adder.toggle();
    syncAddButton();
  });
  adderWrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-action="cancel"]')) syncAddButton();
  });
  adderWrap.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') requestAnimationFrame(syncAddButton);
  });

  // 「오늘 일정」 / 「내일 일정」 / 「12월 4일 (금)」
  function renderDayTitle() {
    const todayKey = toDateKey(new Date());
    const day = fromKeys(viewKey);
    const diff = Math.round((day - fromKeys(todayKey)) / 86400000);
    const date = `${day.getMonth() + 1}월 ${day.getDate()}일 (${WEEKDAYS[day.getDay()]})`;
    const name = { '-1': '어제', 0: '오늘', 1: '내일', 2: '모레' }[diff];
    dayTitle.innerHTML = '';
    dayTitle.append(name ? `${name} 일정` : date);
    if (name) {
      const small = document.createElement('small');
      small.textContent = date;
      dayTitle.append(' ', small);
    }
    todayButton.hidden = diff === 0;
    dayTitle.closest('.day').classList.toggle('other-day', diff !== 0);
  }
  function moveDay(days) {
    viewKey = days === 0 ? toDateKey(new Date()) : toDateKey(addDays(fromKeys(viewKey), days));
    renderDayTitle();
    eventList.classList.add('loading');
    refreshEvents();
  }
  app.querySelector('.day-head').addEventListener('click', (e) => {
    const nav = e.target.closest('[data-move]');
    if (nav) moveDay(Number(nav.dataset.move));
  });
  todayButton.addEventListener('click', () => moveDay(0));
  renderDayTitle();

  // 입력하는 동안 어떻게 저장될지 미리 보여 줍니다
  function showPreview() {
    const p = previewOf(form.text.value);
    preview.innerHTML = '';
    const chip = document.createElement('span');
    if (!p) {
      chip.className = 'hint';
      chip.textContent = EMPTY_HINT + ' (「메모 …」는 메모장으로)';
    } else {
      chip.className = 'chip ' + (p.kind === 'repeat' ? 'event' : p.kind);
      chip.textContent = p.text;
    }
    preview.append(chip);
  }
  form.text.addEventListener('input', showPreview);
  showPreview();

  // 오른쪽 클릭 메뉴로 넣은 글이 있으면 입력 칸을 미리 채웁니다 (저장은 Enter로)
  async function fillPending() {
    try {
      const { pendingQuick } = await chrome.storage.local.get('pendingQuick');
      if (!pendingQuick || Date.now() - pendingQuick.at > 60000) return;
      await chrome.storage.local.remove('pendingQuick');
      form.text.value = pendingQuick.text;
      pendingUrl = pendingQuick.url || null;
      showPreview();
      if (pendingUrl) preview.insertAdjacentHTML('beforeend', '<span class="hint">· 주소는 메모에 함께 저장돼요</span>');
      form.text.focus();
      form.text.setSelectionRange(form.text.value.length, form.text.value.length);
    } catch {
      /* 저장소를 못 읽으면 그냥 넘어갑니다 */
    }
  }
  let pendingUrl = null;
  fillPending();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') fillPending();
  });

  // 사이트 할 일 칸과 똑같이: 날짜·시간 없이 할 일을 쓰고 Enter → 마감일 팝업 → 날짜 쓰고 Enter로 저장
  // (비우면 오늘, Esc 취소). 날짜·시간·교시·'매주'를 이미 썼으면 팝업 없이 바로 저장합니다
  const needsDue = (text) => previewOf(text)?.needsDue === true;
  const duePopup = attachDuePopup(form, form.text, ({ date, schedule }) => save({ dueDate: date, schedule }));

  form.text.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    const text = form.text.value.trim();
    if (!text) return;
    if (parseNote(text)) saveNote();
    else if (needsDue(text)) duePopup.open();
    else save();
  });
  form.addEventListener('submit', (e) => e.preventDefault());

  // 「메모 …」로 쓴 글은 할 일 대신 메모장에 넣습니다
  async function saveNote() {
    const body = parseNote(form.text.value);
    if (!body) return;
    try {
      await addNote(body);
      form.text.value = '';
      showPreview();
      preview.insertAdjacentHTML('afterbegin', '<span class="saved">✓ 메모장에 넣었어요</span>');
      notePad.refresh();
    } catch (err) {
      preview.textContent = '메모 저장 실패: ' + err.message;
    }
  }

  async function save(due = null) {
    const text = form.text.value.trim();
    if (!text) return;
    const parsed = parseQuick(text);
    try {
      if (parsed.kind === 'repeatTodo') {
        await addRepeat(parsed);
      } else if (parsed.kind === 'weekly') {
        await addRepeatEvents(parsed);
      } else if (parsed.kind === 'event') {
        await addEvent({ title: parsed.title, startAt: parsed.startAt, endAt: parsed.endAt, location: parsed.location });
      } else {
        const dueDate = due ? due.dueDate : parsed.dueDate;
        const schedule = due ? due.schedule : parsed.schedule;
        await addTodo(parsed.title, dueDate ? toDateKey(dueDate) : null, schedule);
        // 오른쪽 클릭으로 넣은 할 일은 그 페이지 주소를 메모로 함께 남깁니다
        if (pendingUrl) await addNote(`${parsed.title}\n${pendingUrl}`);
      }
      form.text.value = '';
      pendingUrl = null;
      showPreview();
      preview.insertAdjacentHTML('afterbegin', '<span class="saved">✓ 추가했어요</span>');
      refreshAll();
      notifyBackground();
    } catch (err) {
      preview.textContent = '추가 실패: ' + err.message;
    }
  }

  function renderEvents() {
    eventList.innerHTML = '';
    if (todayEvents.length === 0) {
      const empty = viewKey === toDateKey(new Date()) ? '오늘 일정이 없습니다.' : '이 날은 일정이 없습니다.';
      eventList.innerHTML = `<li class="empty">${empty}</li>`;
      return;
    }
    const now = Date.now();
    // 시간이 겹치는 일정은 한 줄에 옆으로 나란히, 일정 사이 빈 시간(10분 이상)은 시간만 적힌 빈 칸으로 끼워 넣습니다
    const rows = [
      ...groupOverlaps(todayEvents).map((group) => ({ group, allDay: group[0].all_day, start: new Date(group[0].start_at) })),
      ...findGaps(todayEvents).map((gap) => ({ gap, allDay: false, start: gap.start })),
    ].sort((a, b) => (a.allDay !== b.allDay ? (a.allDay ? -1 : 1) : a.start - b.start));
    const timeText = (ev) => (ev.all_day ? '종일' : `${hm(new Date(ev.start_at))}–${hm(new Date(ev.end_at))}`);
    for (const { group, gap } of rows) {
      if (gap) {
        const li = document.createElement('li');
        li.className = 'gap';
        li.innerHTML = '<span class="time"></span><span class="title"></span>';
        li.querySelector('.time').textContent = `${hm(gap.start)}–${hm(gap.end)}`;
        eventList.append(li);
        continue;
      }
      if (group.length === 1) {
        const li = eventCell(group[0], now, 'li');
        li.prepend(timeSpan(timeText(group[0])));
        eventList.append(li);
        continue;
      }
      // 겹치는 묶음: 시간이 모두 같으면 왼쪽에 시간 한 번, 다르면 칸마다 시간을 위에 작게
      const li = document.createElement('li');
      li.className = 'overlap';
      const sameTime = group.every((ev) => timeText(ev) === timeText(group[0]));
      if (sameTime) li.append(timeSpan(timeText(group[0])));
      const cells = document.createElement('div');
      cells.className = 'cells';
      cells.style.setProperty('--n', group.length);
      for (const ev of group) {
        const cell = eventCell(ev, now, 'div');
        cell.classList.add('cell');
        if (!sameTime) cell.prepend(timeSpan(timeText(ev)));
        cells.append(cell);
      }
      li.append(cells);
      eventList.append(li);
    }
  }

  function timeSpan(text) {
    const span = document.createElement('span');
    span.className = 'time';
    span.textContent = text;
    return span;
  }

  // 일정 하나의 칸(색·제목·장소). 시간 글자는 부르는 쪽에서 붙입니다
  function eventCell(ev, now, tag) {
    const el = document.createElement(tag);
    // 수업 시간표는 지나간 것도 흐리게 하지 않습니다
    el.classList.toggle('past', new Date(ev.end_at).getTime() < now && !isTimetable(ev));
    el.classList.toggle('todo', ev.kind === 'todo');
    el.style.setProperty('--ev', ev.color || '#2383e2');
    const title = document.createElement('span');
    title.className = 'title';
    const start = new Date(ev.start_at);
    const end = new Date(ev.end_at);
    title.textContent = ev.kind === 'todo' ? `○ ${ev.title} · ${periodLabel(start, end)}` : ev.title;
    el.append(title);
    if (ev.location) {
      const where = document.createElement('span');
      where.className = 'ev-place';
      where.textContent = ev.location;
      el.append(where);
    }
    return el;
  }

  let loadToken = 0; // 날짜를 빠르게 넘길 때 늦게 온 응답은 버립니다
  async function refreshEvents() {
    const key = viewKey;
    const token = ++loadToken;
    const from = fromKeys(key);
    const to = addDays(from, 1);
    const [events, todos] = await Promise.all([listEventsBetween(from, to), listTodos()]);
    if (token !== loadToken) return;
    // 오늘 몇 교시에 하기로 정한 할 일도 일정처럼 함께 보여 줍니다
    const scheduledTodos = todos
      .filter((t) => !t.done && t.scheduled_start && new Date(t.scheduled_start) < to && new Date(t.scheduled_end) > from)
      .map((t) => ({
        id: t.id,
        title: t.title,
        start_at: t.scheduled_start,
        end_at: t.scheduled_end,
        all_day: false,
        kind: 'todo',
      }));
    todayEvents = [...events, ...scheduledTodos].sort((a, b) => {
      if (a.all_day !== b.all_day) return a.all_day ? -1 : 1;
      return new Date(a.start_at) - new Date(b.start_at);
    });
    eventList.classList.remove('loading');
    adder.setDay(key, todayEvents);
    renderEvents();
  }

  const notePad = createNotePad(document.getElementById('memo'));
  // 「지금/다음」 칸이 있던 자리: 접었다 펴는 일기장 (사이트 「일기」 탭과 같은 내용)
  const diary = createDiary(document.getElementById('diary'), { collapsible: true, rows: 7 });

  const todoList = createTodoList(document.getElementById('todo-list'), {
    showForm: false,
    onChange: () => {
      refreshEvents();
      notifyBackground();
    },
  });
  function refreshAll() {
    refreshEvents();
    todoList.refresh();
    notePad.refresh();
    diary.refresh();
  }

  refreshAll();
  // 1분마다 지난 일정을 흐리게 다시 그리고, 날짜가 바뀌면 오늘 일정을 다시 읽습니다
  let shownDay = toDateKey(new Date());
  ticker = setInterval(() => {
    updateTitle();
    if (toDateKey(new Date()) !== shownDay) {
      if (viewKey === shownDay) viewKey = toDateKey(new Date()); // 오늘을 보고 있었으면 새 오늘로 따라갑니다
      shownDay = toDateKey(new Date());
      renderDayTitle();
      refreshAll();
    } else {
      renderEvents();
    }
  }, 60000);
  // Alt+S로 패널을 열면 클릭하지 않아도 바로 쓸 수 있게 입력 칸에 커서를 둡니다
  const focusInput = () => {
    if (document.activeElement?.closest?.('#todo-list, .due-popup, .memo, .diary, .day')) return; // 할 일 목록·마감일 팝업·메모장·일기를 쓰는 중이면 그대로 둡니다
    window.focus();
    form.text.focus();
  };
  focusInput();
  requestAnimationFrame(focusInput);
  window.addEventListener('focus', focusInput);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') focusInput();
  });
  return { refreshAll, refreshNotes: notePad.refresh, refreshDiary: diary.refresh };
}

// 사이트에 올려 둔 /extension/version.json과 지금 깔린 버전을 견줘, 더 새 버전이 있으면 위에 작은 띠를 보여 줍니다
async function checkNewVersion() {
  const mine = chrome.runtime.getManifest?.().version;
  if (!mine) return;
  try {
    const res = await fetch('https://planning-web.pages.dev/extension/version.json', { cache: 'no-store' });
    const { version } = await res.json();
    if (version && isOlder(mine, version)) {
      const banner = document.getElementById('update-banner');
      banner.hidden = false;
      banner.title = `지금 ${mine} → 새 버전 ${version}`;
    }
  } catch {
    /* 인터넷이 안 되면 그냥 넘어갑니다 */
  }
}

// "0.2.9"보다 "0.2.10"이 새 버전입니다 (글자 비교가 아니라 숫자로 견줍니다)
export function isOlder(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x < y;
  }
  return false;
}
checkNewVersion();

function updateTitle() {
  const d = new Date();
  todayTitle.textContent = `📅 ${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAYS[d.getDay()]})`;
}
updateTitle();

onAuthChange((session) => {
  const userId = session?.user.id ?? null;
  if (userId === currentUserId) return;
  currentUserId = userId;

  unsubscribe?.();
  unsubscribe = null;
  unsubscribeNotes?.();
  unsubscribeNotes = null;
  unsubscribeDiary?.();
  unsubscribeDiary = null;
  clearInterval(ticker);
  logoutButton.hidden = !session;
  notifyBackground();

  if (!session) {
    renderAuthForm(app);
    return;
  }
  const { refreshAll, refreshNotes, refreshDiary } = renderPanel();
  unsubscribe = subscribeChanges(() => {
    refreshAll();
    notifyBackground();
  });
  unsubscribeNotes = subscribeNotes(refreshNotes);
  unsubscribeDiary = subscribeDiary(refreshDiary);
});
