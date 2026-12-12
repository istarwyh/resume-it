'use strict';

async function request(url, method = 'GET', data, type = 'application/json') {
  const options = { method };
  if (data !== undefined) {
    options.headers = { 'Content-Type': type };
    options.body = type === 'application/json' ? JSON.stringify(data) : data;
  }
  const response = await fetch(url, options);
  const value = await response.json();
  if (!response.ok) {
    const error = new Error(value.error || '操作失败');
    error.latest = value.latest;
    throw error;
  }
  return value;
}

function node(tag, value = '', className = '') {
  const item = document.createElement(tag);
  item.textContent = value;
  item.className = className;
  return item;
}
function status(target, value, error = false) {
  target.textContent = value;
  target.classList.toggle('error', error);
}
function fail(target, error) {
  status(target, error.message, true);
  if (error.latest) {
    const details = node('details');
    details.append(node('summary', '查看最新版本'), node('pre', JSON.stringify(error.latest, null, 2), 'conflict'));
    target.append(details);
  }
}
function save(form, run) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const buttons = [...form.querySelectorAll('button[type="submit"], button:not([type])')];
    const output = form.querySelector('[data-result]');
    buttons.forEach(button => { button.disabled = true; });
    status(output, '处理中…');
    try { await run(event.submitter, output); }
    catch (error) { fail(output, error); }
    finally { buttons.forEach(button => { button.disabled = false; }); }
  });
}
function timeValue(input) {
  if (input === '') return null;
  return Math.round(Number(input) * 1000);
}
function parsedSegments(text) {
  const marker = /^\s*\[?((?:\d+:)?\d{1,3}:\d{2}(?:[.,]\d{1,3})?)\]?\s*(.*)$/;
  const raw = [];
  const milliseconds = value => {
    const parts = value.replace(',', '.').split(':').map(Number);
    return Math.round(parts.reduce((total, time) => total * 60 + time, 0) * 1000);
  };
  for (const line of text.split(/\r?\n/)) {
    const found = line.match(marker);
    if (found) {
      const info = found[2].match(/^-->\s*((?:\d+:)?\d+:\d{2}(?:[.,]\d+)?)\s*.*$/);
      raw.push({ startMs: milliseconds(found[1]), endMs: info ? milliseconds(info[1]) : null, text: info ? '' : found[2] });
    } else if (raw.length && line.trim() && !/^\d+$/.test(line.trim())) {
      raw.at(-1).text += '\n' + line;
    }
  }
  return raw.map((item, index) => ({
    ...item, endMs: item.endMs || Math.max(item.startMs + 1, raw[index + 1]?.startMs ?? item.startMs + 1000),
    text: item.text.trim()
  })).filter(item => item.text);
}

function requirementRow(item = {}, mapping = {}) {
  const card = node('div', '', 'requirement');
  const control = (name, value, textarea = false) => {
    const label = node('label', name);
    const input = document.createElement(textarea ? 'textarea' : 'input');
    if (textarea) input.rows = 2;
    input.value = value || '';
    label.append(input);
    card.append(label);
    return input;
  };
  const requirement = control('要求', item.text, true);
  requirement.dataset.requiredText = '';
  const label = node('label', '证据结论');
  const select = document.createElement('select');
  select.dataset.requiredStatus = '';
  for (const [value, name] of [['unknown', '待核实'], ['partial', '部分覆盖'], ['supported', '已有证据']]) {
    const option = node('option', name);
    option.value = value;
    option.selected = mapping.status === value;
    select.append(option);
  }
  label.append(select);
  card.append(label);
  control('项目 ID（用空格或逗号分开）', mapping.evidenceIds?.join(' ')).dataset.requiredEvidence = '';
  control('依据或缺口', mapping.note).dataset.requiredNote = '';
  const hard = node('label', '硬性要求', 'choice');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = Boolean(item.hard);
  checkbox.dataset.hard = '';
  hard.prepend(checkbox);
  const remove = node('button', '移除这条要求', 'subtle');
  remove.type = 'button';
  remove.addEventListener('click', () => card.remove());
  card.append(hard, remove);
  return card;
}
function setRequirements(form, requirements, mappings) {
  form.querySelector('[data-requirement-list]').replaceChildren(...requirements.map(item =>
    requirementRow(item, mappings.find(mapping => mapping.requirementId === item.id))));
}
function updateProjects(form, items, selected) {
  const list = form.querySelector('[data-projects]');
  list.replaceChildren(...items.map(project => {
    const label = node('label', project.name);
    label.title = project.id + ' · ' + (project.provenance?.note || '');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.name = 'projectIds';
    input.value = project.id;
    input.checked = selected.includes(project.id);
    label.prepend(input);
    return label;
  }));
}
for (const form of document.querySelectorAll('[data-draft]')) {
  setRequirements(form, JSON.parse(form.dataset.requirements), JSON.parse(form.dataset.mappings));
  // Render IDs on first load too, so they can be used in requirement mappings.
  for (const input of form.querySelectorAll('[name="projectIds"]')) input.parentElement.title = input.value;
  form.querySelector('[data-add-requirement]').addEventListener('click', () => {
    form.querySelector('[data-requirement-list]').append(requirementRow());
  });
  form.elements.locale.addEventListener('change', async () => {
    const locale = form.elements.locale.value;
    const output = form.querySelector('[data-result]');
    try {
      const [items, draft] = await Promise.all([
        request('/api/resume/catalog?locale=' + locale),
        request(form.dataset.api + '?locale=' + locale)
      ]);
      if (locale !== form.elements.locale.value) return;
      const checked = new FormData(form).getAll('projectIds');
      updateProjects(form, items, draft?.v.projectIds || checked);
      form.elements.variantDigest.value = draft?.digest || '';
      form.elements.reason.value = draft?.v.reason || '';
      form.elements.sourceUrl.value = draft?.t.sourceUrl || '';
      setRequirements(form, draft?.t.requirements || [], draft?.v.requirementMapping || []);
      status(output, '');
    } catch (error) { fail(output, error); }
  });
}

for (const form of document.querySelectorAll('[data-api]')) {
  save(form, async (submitter, output) => {
    const data = new FormData(form);
    if (submitter?.name) data.set(submitter.name, submitter.value);
    const body = Object.fromEntries(data);
    if ('revision' in body) body.revision = Number(body.revision);
    if ('sentResume' in body) body.sentResume = body.sentResume ? JSON.parse(body.sentResume) : null;
    if (form.hasAttribute('data-selection')) body.selection = JSON.parse(body.selection);
    if (form.hasAttribute('data-import')) {
      body.markdown = await body.file.text();
      delete body.file;
    }
    if (form.hasAttribute('data-draft')) {
      body.projectIds = data.getAll('projectIds');
      body.requirements = [...form.querySelectorAll('.requirement')].map(row => ({
        text: row.querySelector('[data-required-text]').value,
        status: row.querySelector('[data-required-status]').value,
        evidenceIds: row.querySelector('[data-required-evidence]').value.split(/[\s,，]+/).filter(Boolean),
        note: row.querySelector('[data-required-note]').value,
        hard: row.querySelector('[data-hard]').checked
      })).filter(item => item.text.trim());
    }
    if (form.hasAttribute('data-attach')) body.attach = { alias: body.alias, id: body.id };
    if (form.hasAttribute('data-reflection')) {
      body.startMs = timeValue(body.start);
      body.endMs = timeValue(body.end);
      delete body.start;
      delete body.end;
    }
    if (form.hasAttribute('data-transcript')) {
      if (body.file?.size) body.text = await body.file.text();
      body.segments = parsedSegments(body.text);
      delete body.file;
    }
    const localDate = form.dataset.localDate;
    if (localDate) body[localDate] = new Date(body[localDate]).toISOString();
    const result = await request(form.dataset.api, form.dataset.method || 'POST', body);
    if (form.dataset.next === 'case') location.assign('/cases/' + result.id);
    else if (form.dataset.next === 'round') location.assign(location.pathname + '?tab=' + form.dataset.tab + '&round=' + result.id);
    else if (form.hasAttribute('data-stay')) {
      for (const sibling of document.querySelectorAll('[data-api]')) {
        if ((sibling.dataset.api === form.dataset.api || sibling.dataset.api === form.dataset.api + '/resume')
          && sibling.elements.revision) sibling.elements.revision.value = result.revision;
      }
      status(output, '已保存');
      if (form.hasAttribute('data-preparation-form')) {
        const resumeLink = document.querySelector('[data-round-resume]');
        const sent = result.sentResume;
        const caseApi = form.dataset.api.split('/rounds/')[0];
        resumeLink.hidden = !sent;
        if (sent?.kind === 'asset') resumeLink.href = caseApi + '/assets/' + encodeURIComponent(sent.id);
        if (sent?.kind === 'submission') resumeLink.href = caseApi + '/submissions/'
          + encodeURIComponent(sent.alias) + '/' + encodeURIComponent(sent.id);
        try {
          const preview = await request('/api/markdown', 'POST', { text: result.preparation });
          const reading = document.querySelector('[data-preparation-reading]');
          reading.innerHTML = preview.html;
          reading.hidden = !result.preparation;
          formatQuestionCards(reading);
        } catch {
          reloadLink(output, '刷新阅读区');
        }
      }
    } else if (form.hasAttribute('data-job')) {
      await showJob(output, result);
    } else {
      location.reload();
    }
  });
}
for (const form of document.querySelectorAll('[data-upload]')) {
  save(form, async (_submitter, output) => {
    const file = form.elements.file.files[0];
    if (!file || !file.size) throw new Error('请选择一个非空文件');
    const query = new URLSearchParams({ name: file.name });
    if (form.dataset.round) query.set('roundId', form.dataset.round);
    const asset = await request(form.dataset.upload + '?' + query, 'POST', file, 'application/octet-stream');
    if (form.dataset.preparedUpload) {
      await request(form.dataset.preparedUpload, 'PUT', {
        revision: Number(form.elements.revision.value), selection: { kind: 'asset', id: asset.id }
      });
      location.reload();
      return;
    }
    status(output, '已导入');
    reloadLink(output, '查看附件');
  });
}
function reloadLink(target, label) {
  const link = node('a', label);
  link.href = location.href;
  link.addEventListener('click', event => { event.preventDefault(); location.reload(); });
  target.append(' ', link);
}
function formatQuestionCards(reading) {
  if (!reading) return;
  // A numbered question must carry both follow-up and preparation notes.
  const titles = reading.querySelectorAll(':scope > h3');
  let first = true;
  for (const title of titles) {
    if (!/^\d+\.\s/.test(title.textContent)) continue;
    const main = title.nextElementSibling;
    const followUp = main?.nextElementSibling;
    const evidence = followUp?.nextElementSibling;
    if (!main?.matches('p') || followUp?.firstElementChild?.textContent !== '追问'
      || evidence?.firstElementChild?.textContent !== '准备材料') continue;
    const check = evidence.nextElementSibling;
    const card = node('details', '', 'question-card');
    const content = node('div', '', 'question-content');
    card.open = first;
    first = false;
    card.append(node('summary', title.textContent), content);
    title.replaceWith(card);
    content.append(main, followUp, evidence);
    if (check?.matches('p') && check.firstElementChild?.textContent === '过关标准') content.append(check);
  }
}
document.querySelectorAll('[data-question-reading]').forEach(formatQuestionCards);

async function showJob(target, job) {
  status(target, job.status === 'queued' ? '已排队' : job.status === 'running' ? '正在处理…' : '');
  if (job.status === 'done') {
    status(target, '已完成。');
    reloadLink(target, '查看结果');
  } else if (job.status === 'failed') {
    status(target, job.error, true);
  } else {
    await new Promise(resolve => setTimeout(resolve, 1800));
    return showJob(target, await request('/api/jobs/' + job.id));
  }
}
for (const item of document.querySelectorAll('[data-job-status][data-status="queued"], [data-job-status][data-status="running"]')) {
  request('/api/jobs/' + item.dataset.jobStatus).then(job => showJob(item, job)).catch(error => fail(item, error));
}

for (const textarea of document.querySelectorAll('[data-markdown]')) {
  const button = node('button', '预览 Markdown', 'markdown-toggle');
  button.type = 'button';
  const preview = node('div', '', 'prose');
  preview.hidden = true;
  (textarea.closest('label') || textarea).after(button, preview);
  button.addEventListener('click', async () => {
    if (!preview.hidden) { preview.hidden = true; return; }
    try {
      preview.innerHTML = (await request('/api/markdown', 'POST', { text: textarea.value })).html;
    } catch (error) { preview.textContent = error.message; }
    preview.hidden = false;
  });
}
for (const form of document.querySelectorAll('[data-context]')) {
  save(form, async (_submitter, output) => {
    const query = new URLSearchParams({ caseId: form.dataset.context, roundId: form.dataset.round, q: form.elements.q.value });
    const hits = await request('/api/context?' + query);
    status(output, hits.length ? '' : '没有找到相关问答。可以换一个关键词。');
    document.querySelector('[data-context-results]').replaceChildren(...hits.map(item => {
      const container = node('article', '', 'hit');
      const link = node('a', [item.company, item.title].join(' · '));
      link.href = '/cases/' + item.caseId + '?tab=reflect&round=' + item.roundId
        + (item.reflectionId ? '#reflection-' + item.reflectionId : '');
      const add = node('button', '加入准备笔记', 'subtle');
      add.type = 'button';
      add.addEventListener('click', () => {
        const preparation = document.getElementById('preparation');
        document.querySelector('[data-preparation-editor]').open = true;
        preparation.value = preparation.value.trimEnd() + '\n\n> ' + item.excerpt.replaceAll('\n', '\n> ')
          + '\n\n[查看原始复盘](' + link.getAttribute('href') + ')';
        preparation.focus();
      });
      container.append(link, node('p', item.excerpt), add);
      return container;
    }));
  });
}

for (const button of document.querySelectorAll('[data-seek]')) {
  button.addEventListener('click', () => {
    const audio = document.getElementById('audio-' + button.dataset.seek);
    if (!audio) return;
    const start = Number(button.dataset.start) / 1000;
    audio.currentTime = start;
    audio.dataset.stopAt = button.dataset.end || '';
    audio.play().catch(() => audio.focus());
    audio.scrollIntoView({ block: 'nearest' });
  });
}
for (const audio of document.querySelectorAll('audio')) {
  audio.addEventListener('timeupdate', () => {
    if (audio.dataset.stopAt && audio.currentTime >= Number(audio.dataset.stopAt) / 1000) {
      audio.pause();
      audio.dataset.stopAt = '';
    }
  });
}
for (const button of document.querySelectorAll('[data-cite]')) {
  button.addEventListener('click', () => {
    const form = document.getElementById('new-reflection');
    form.elements.assetId.value = button.dataset.cite;
    form.elements.start.value = Number(button.dataset.start) / 1000;
    form.elements.end.value = Number(button.dataset.end) / 1000;
    form.elements.question.focus();
  });
}
if (location.hash.startsWith('#reflection-')) {
  const item = document.getElementById(location.hash.slice(1));
  if (item) { item.open = true; item.scrollIntoView(); }
}
