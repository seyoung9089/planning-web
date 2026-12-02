import { addEvent } from '../src/shared/api.js';
import { PERIODS, busyByPeriod, findPeriodIndexes } from '../src/shared/timetable.js';
import { fromKeys, addDays, parseTime } from '../src/shared/dates.js';

// 사이드 패널 「일정」 칸 안에서 펼치는 일정 추가 칸.
// 제목·시간을 직접 쓰거나, 교시를 눌러 시간을 채웁니다 (여러 교시는 첫 교시와 마지막 교시를 차례로).
// 이미 일정이 있는 교시도 그대로 고를 수 있어 겹쳐서(중복으로) 넣을 수 있습니다.
export function createEventAdder(container, { onSaved }) {
  container.innerHTML = `
    <form class="ev-add" autocomplete="off">
      <input name="title" class="ev-title" placeholder="일정 이름" maxlength="200" />
      <div class="ev-when">
        <input name="start" class="ev-time" placeholder="13:05" maxlength="12" aria-label="시작 시간" />
        <span class="dash">–</span>
        <input name="end" class="ev-time" placeholder="14:00" maxlength="12" aria-label="끝 시간" />
        <label class="ev-allday"><input name="allDay" type="checkbox" /> 종일</label>
      </div>
      <ol class="ev-periods"></ol>
      <p class="ev-hint">교시를 누르면 시간이 채워져요. 일정이 있는 교시도 겹쳐서 넣을 수 있어요.</p>
      <p class="ev-msg" role="status"></p>
      <div class="ev-actions">
        <button type="button" data-action="cancel">취소</button>
        <button type="submit" class="primary">추가</button>
      </div>
    </form>`;
  const form = container.querySelector('form');
  const periodsEl = form.querySelector('.ev-periods');
  const msg = form.querySelector('.ev-msg');
  let dayKey = null;
  let selection = null; // [첫 교시, 마지막 교시]

  periodsEl.innerHTML = PERIODS.map(
    (p, i) => `<li><button type="button" data-index="${i}">
      <span class="p-name">${p.label}</span><span class="p-time">${p.start}–${p.end}</span><span class="p-busy"></span>
    </button></li>`,
  ).join('');

  periodsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-index]');
    if (!btn) return;
    const i = Number(btn.dataset.index);
    if (!selection || selection[0] !== selection[1]) selection = [i, i];
    else if (i === selection[0]) selection = null; // 같은 칸을 다시 누르면 해제
    else selection = [Math.min(i, selection[0]), Math.max(i, selection[0])];
    if (selection) {
      form.start.value = PERIODS[selection[0]].start;
      form.end.value = PERIODS[selection[1]].end;
      form.allDay.checked = false;
      syncAllDay();
      for (const input of [form.start, form.end]) input.classList.remove('invalid');
    }
    renderSelection();
    if (!form.title.value.trim()) form.title.focus();
  });

  // 시간을 직접 고치면 그 시간이 교시와 딱 맞을 때만 교시를 칠해 둡니다
  for (const input of [form.start, form.end]) {
    input.addEventListener('input', () => {
      input.classList.remove('invalid');
      const s = parseTime(form.start.value);
      const t = parseTime(form.end.value);
      selection = s && t && dayKey ? findPeriodIndexes(fromKeys(dayKey, s), fromKeys(dayKey, t)) : null;
      renderSelection();
    });
  }

  function syncAllDay() {
    form.classList.toggle('all-day', form.allDay.checked);
  }
  form.allDay.addEventListener('change', () => {
    if (form.allDay.checked) selection = null;
    syncAllDay();
    renderSelection();
  });

  function renderSelection() {
    for (const btn of periodsEl.querySelectorAll('[data-index]')) {
      const i = Number(btn.dataset.index);
      btn.classList.toggle('selected', !!selection && i >= selection[0] && i <= selection[1]);
    }
  }

  form.querySelector('[data-action="cancel"]').addEventListener('click', close);
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    msg.textContent = '';
    const title = form.title.value.trim();
    if (!title) {
      msg.textContent = '일정 이름을 써 주세요.';
      form.title.focus();
      return;
    }
    let startAt;
    let endAt;
    const allDay = form.allDay.checked;
    if (allDay) {
      startAt = fromKeys(dayKey);
      endAt = addDays(startAt, 1);
    } else {
      const s = parseTime(form.start.value);
      form.start.classList.toggle('invalid', !s);
      if (!s) {
        msg.textContent = '시작 시간을 13:05처럼 쓰거나 교시를 눌러 주세요.';
        form.start.focus();
        return;
      }
      form.start.value = s;
      startAt = fromKeys(dayKey, s);
      if (form.end.value.trim()) {
        const t = parseTime(form.end.value);
        form.end.classList.toggle('invalid', !t);
        if (!t) {
          msg.textContent = '끝 시간을 14:00처럼 써 주세요.';
          form.end.focus();
          return;
        }
        form.end.value = t;
        endAt = fromKeys(dayKey, t);
      } else {
        endAt = new Date(startAt.getTime() + 60 * 60000); // 끝 시간을 비우면 1시간짜리로
      }
      if (endAt <= startAt) {
        form.end.classList.add('invalid');
        msg.textContent = '끝 시간이 시작 시간보다 늦어야 해요.';
        form.end.focus();
        return;
      }
    }
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      await addEvent({ title, startAt, endAt, allDay });
      close();
      onSaved?.();
    } catch (err) {
      msg.textContent = '추가 실패: ' + err.message;
    } finally {
      submit.disabled = false;
    }
  });

  function reset() {
    form.reset();
    selection = null;
    msg.textContent = '';
    for (const input of [form.start, form.end]) input.classList.remove('invalid');
    syncAllDay();
    renderSelection();
  }

  function close() {
    container.hidden = true;
    reset();
  }

  // 그날 일정을 받아 교시마다 무엇이 있는지 작게 적어 둡니다 (막지는 않습니다)
  function setDay(key, items) {
    dayKey = key;
    const timed = items
      .filter((it) => !it.all_day)
      .map((it) => ({ title: it.title, start: new Date(it.start_at), end: new Date(it.end_at) }));
    const busy = busyByPeriod(key, timed);
    periodsEl.querySelectorAll('[data-index]').forEach((btn, i) => {
      btn.classList.toggle('busy', busy[i].length > 0);
      btn.querySelector('.p-busy').textContent = busy[i].join(', ');
      btn.title = busy[i].length ? `이미 있음: ${busy[i].join(', ')} (겹쳐서 넣을 수 있어요)` : '';
    });
  }

  return {
    open() {
      container.hidden = false;
      form.title.focus();
    },
    toggle() {
      if (container.hidden) this.open();
      else close();
    },
    close,
    setDay,
    get isOpen() {
      return !container.hidden;
    },
  };
}
