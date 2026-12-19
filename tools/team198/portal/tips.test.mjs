import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';

const source = readFileSync(new URL('./tips.js', import.meta.url), 'utf8');

function openGuide(t, note = '') {
  const { window } = new JSDOM(
    '<a data-launch data-topic="C" href="#activity">打开 C</a>' +
      '<form id="quick" data-number="09"><select name="subject"><option>B</option><option>C</option></select>' +
      '<input name="device" value="手机"><textarea name="note"></textarea></form><span id="which"></span>',
    { runScripts: 'outside-only', url: 'https://guide.invalid/' },
  );
  t.after(() => window.close());
  window.eval(source);
  const pick = (s) => window.document.querySelector(s);
  pick('textarea').value = note;
  return { window, pick };
}

test('打开 C 前同步返回页的反馈主题、标题和本标签记录', (t) => {
  const { window, pick } = openGuide(t);
  pick('a').click();
  assert.equal(pick('select').value, 'C');
  assert.equal(pick('#which').textContent, '09 号 · C · 手机');
  assert.equal(JSON.parse(window.sessionStorage.getItem('team198-guide-last-09')).step, 'C');
});

test('已写的 B 场反馈不被下一次点击挪到 C 场', (t) => {
  const { window, pick } = openGuide(t, '没找到');
  pick('a').click();
  assert.equal(pick('select').value, 'B');
  assert.equal(pick('textarea').value, '没找到');
  assert.equal(window.sessionStorage.length, 0);
});

test('另开标签的点击不改变原页', (t) => {
  const { window, pick } = openGuide(t);
  pick('a').dispatchEvent(new window.MouseEvent('click', { ctrlKey: true }));
  assert.equal(pick('select').value, 'B');
  assert.equal(window.sessionStorage.length, 0);
});
