const { RequestError } = require('./store.cjs');

function text(value, label, limit = 100_000) {
  if (typeof value !== 'string' || value.length > limit) throw new RequestError(400, label + '格式或长度无效');
  return value.trim();
}
function required(value, label, limit) {
  const result = text(value, label, limit);
  if (!result) throw new RequestError(400, '请填写' + label);
  return result;
}
function date(value) {
  if (!value) return '';
  const input = text(value, '日期', 10);
  const parsed = new Date(input);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input) || isNaN(parsed) || parsed.toISOString().slice(0, 10) !== input) {
    throw new RequestError(400, '日期格式无效');
  }
  return input;
}
function fields(body, validators) {
  return Object.fromEntries(Object.entries(validators).filter(([key]) => Object.hasOwn(body, key))
    .map(([key, validator]) => [key, validator(body[key])]));
}

const caseFields = {
  company: value => required(value, '公司', 160),
  role: value => required(value, '岗位', 160),
  jd: value => text(value, 'JD'),
  tags: value => text(value, '标签', 1000),
  roleResearch: value => text(value, '岗位背调与分析'),
  commonQuestions: value => text(value, '岗位常见题'),
  resumeNotes: value => text(value, '简历准备')
};
const roundFields = {
  name: value => required(value, '轮次', 160),
  date,
  preparation: value => text(value, '面试准备'),
  notes: value => text(value, '复盘速记')
};
const reflectionFields = {
  question: value => text(value, '实际问题'), answer: value => text(value, '当时的回答'),
  feedback: value => text(value, '招聘方反馈'), observation: value => text(value, '我的判断'),
  goal: value => text(value, '复练目标'), practiceDate: date,
  practiceResult: value => text(value, '复练结果')
};

function createCase(store, body) {
  return store.create('cases', {
    ...fields(body, caseFields), company: caseFields.company(body.company), role: caseFields.role(body.role)
  });
}
function editCase(store, id, body) {
  return store.edit('cases', id, body.revision, fields(body, caseFields));
}
function saveRound(store, caseId, roundId, body, resolveSubmission) {
  store.requireRow('cases', caseId);
  const values = fields(body, roundFields);
  if (Object.hasOwn(body, 'sentResume')) {
    const selection = body.sentResume;
    if (!selection) {
      values.sentResume = null;
    } else if (selection.kind === 'asset') {
      const asset = store.requireRow('assets', selection.id);
      if (asset.kind !== 'pdf' || asset.caseId !== caseId || (asset.roundId && asset.roundId !== roundId)) {
        throw new RequestError(400, '请选择本档案的简历 PDF');
      }
      values.sentResume = { kind: 'asset', id: asset.id };
    } else if (selection.kind === 'submission') {
      const { alias, id } = resolveSubmission(caseId, selection);
      values.sentResume = { kind: 'submission', alias, id };
    } else {
      throw new RequestError(400, '简历引用类型无效');
    }
  }
  if (!roundId) {
    return store.create('rounds', { ...values, caseId, name: roundFields.name(body.name), date: values.date || '' });
  }
  const round = store.requireRow('rounds', roundId);
  if (round.caseId !== caseId) throw new RequestError(404, '轮次不存在');
  return store.edit('rounds', roundId, body.revision, values);
}
function saveReflection(store, roundId, item, body) {
  const round = store.requireRow('rounds', roundId);
  const values = fields(body, reflectionFields);
  const merged = { ...item, ...values };
  if (!['question', 'answer', 'feedback', 'observation', 'goal', 'practiceResult'].some(key => merged[key])) {
    throw new RequestError(400, '请写下至少一条问答、反馈或练习');
  }
  if (['assetId', 'startMs', 'endMs'].some(key => Object.hasOwn(body, key))) {
    const assetId = Object.hasOwn(body, 'assetId') ? body.assetId : item?.assetId;
    if (assetId) {
      const asset = store.requireRow('assets', assetId);
      if (asset.roundId !== round.id || asset.kind !== 'audio') throw new RequestError(400, '请选择本轮录音');
      values.assetId = asset.id;
      values.startMs = body.startMs ?? item?.startMs ?? null;
      values.endMs = Object.hasOwn(body, 'endMs') ? body.endMs : item?.endMs ?? null;
      if (!Number.isSafeInteger(values.startMs) || values.startMs < 0
        || (values.endMs !== null && (!Number.isSafeInteger(values.endMs) || values.endMs <= values.startMs))) {
        throw new RequestError(400, '录音起止时间无效');
      }
    } else {
      Object.assign(values, { assetId: null, startMs: null, endMs: null });
    }
  }
  return item ? store.edit('reflection_items', item.id, body.revision, values)
    : store.create('reflection_items', { ...values, roundId });
}

function getCase(store, id) {
  const record = store.requireRow('cases', id);
  const reflections = store.all('SELECT i.* FROM reflection_items i JOIN rounds r ON r.id = i.roundId '
    + 'WHERE r.caseId = ? ORDER BY i.createdAt', id);
  return {
    ...record,
    rounds: store.all('SELECT * FROM rounds WHERE caseId = ? ORDER BY date DESC, createdAt DESC', id)
      .map(round => ({ ...round, reflections: reflections.filter(item => item.roundId === round.id) })),
    assets: store.all('SELECT * FROM assets WHERE caseId = ? ORDER BY createdAt DESC', id),
    jobs: store.all('SELECT * FROM jobs WHERE caseId = ? ORDER BY createdAt DESC', id)
  };
}

function searchContext(store, caseId, roundId, query) {
  const active = store.requireRow('cases', caseId);
  const terms = text(query, '搜索词', 300).toLowerCase().split(/\s+/).filter(Boolean);
  const tags = active.tags.toLowerCase().split(/[\s,，、]+/).filter(Boolean);
  const cases = new Map(store.all('SELECT * FROM cases').map(record => [record.id, record]));
  const rounds = new Map(store.all('SELECT * FROM rounds').map(round => [round.id, round]));
  const hits = store.all('SELECT * FROM reflection_items').map(item => ({
    ...item, excerpt: [item.question, item.answer, item.feedback, item.observation, item.goal, item.practiceResult]
      .filter(Boolean).join('\n')
  }));
  for (const round of rounds.values()) {
    if (round.notes) hits.push({ roundId: round.id, excerpt: round.notes });
  }
  return hits.flatMap(item => {
    if (item.roundId === roundId) return [];
    const round = rounds.get(item.roundId);
    const record = cases.get(round.caseId);
    const sameProjects = record.projectIds.filter(id => active.projectIds.includes(id)).length;
    const recordTags = record.tags.toLowerCase().split(/[\s,，、]+/);
    const sameTags = tags.filter(tag => recordTags.includes(tag)).length;
    const searchable = [record.company, record.role, record.tags, round.name, item.excerpt].join(' ').toLowerCase();
    if (!terms.every(term => searchable.includes(term)) || (!terms.length && !sameProjects && !sameTags && record.id !== caseId)) return [];
    const offset = Math.max(0, item.excerpt.toLowerCase().indexOf(terms[0]) - 36);
    return [{
      caseId: record.id, roundId: round.id, reflectionId: item.id || null, company: record.company,
      role: record.role, date: round.date, title: (item.question || item.goal || round.name).slice(0, 180),
      excerpt: item.excerpt.slice(offset, offset + 320), score: sameProjects * 100 + sameTags
    }];
  }).sort((a, b) => b.score - a.score || b.date.localeCompare(a.date)).slice(0, 30);
}

const dossierSections = {
  '岗位 JD': 'jd', '岗位背调与分析': 'roleResearch', '岗位常见题': 'commonQuestions', '简历准备': 'resumeNotes'
};
const dossierVersion = '<!-- resume-it-dossier:2 -->';
function importMarkdown(store, body) {
  const markdown = required(body.markdown, 'Markdown', 1_000_000);
  const title = markdown.match(/^#\s+(.+)$/m)?.[1] || '';
  const [company, ...role] = title.split(/\s*[·｜|]\s*/);
  return store.transaction(() => {
    const record = createCase(store, {
      company: body.company || company,
      role: body.role || role.join(' · ')
    });
    const parts = markdown.split(/^##[ \t]+(.+)$/m);
    const grouped = parts[0].split(/\r?\n/).includes(dossierVersion);
    const sections = [];
    for (let index = 1; index < parts.length; index += 2) {
      const heading = parts[index].trim();
      const content = parts[index + 1];
      const field = Object.hasOwn(dossierSections, heading) && dossierSections[heading];
      const roundHeader = heading.match(/^(\d{4}-\d{2}-\d{2})\s*[·｜|]\s*(.+)$/);
      const roundSection = content.trimStart().match(/^###[ \t]+(面试准备|面试反思)[ \t]*(?:\r?\n|$)/);
      if (!grouped || field || roundHeader || roundSection || !sections.length) {
        sections.push({ heading, field, roundHeader, content });
      } else {
        sections.at(-1).content += '## ' + heading + content;
      }
    }
    const updated = store.edit('cases', record.id, record.revision, {
      importedMarkdown: markdown,
      ...Object.fromEntries(sections.filter(section => section.field).map(section => [section.field, section.content.trim()]))
    });
    for (const { heading, field, roundHeader, content } of sections) {
      if (field) continue;
      const parts = content.split(/^###[ \t]+(面试准备|面试反思)[ \t]*$/m);
      const preparation = parts.indexOf('面试准备');
      const reflection = parts.indexOf('面试反思');
      store.create('rounds', {
        caseId: record.id, name: roundHeader ? roundHeader[2] : heading, date: roundHeader ? date(roundHeader[1]) : '',
        preparation: preparation > 0 ? parts[preparation + 1].trim() : '',
        notes: reflection > 0 ? parts[reflection + 1].trim() : parts[0].trim()
      });
    }
    return updated;
  });
}

function exportMarkdown(record, assetPath) {
  const lines = ['# ' + record.company + ' · ' + record.role, '', dossierVersion];
  for (const [heading, field] of Object.entries(dossierSections)) {
    if (record[field]) lines.push('', '## ' + heading, '', record[field]);
  }
  for (const round of record.rounds.slice().reverse()) {
    lines.push('', '## ' + [round.date, round.name].filter(Boolean).join(' · '), '', '### 面试准备', '',
      round.preparation, '', '### 面试反思', '', round.notes);
    for (const item of round.reflections) {
      const labels = { question: '问法', answer: '回答', feedback: '招聘方反馈', observation: '我的判断',
        goal: '复练目标', practiceDate: '复练日期', practiceResult: '复练结果' };
      lines.push('', ...Object.entries(labels).filter(([key]) => item[key]).map(([key, label]) => '- **' + label + '** ' + item[key]));
      if (item.assetId) {
        const asset = record.assets.find(entry => entry.id === item.assetId);
        if (asset) lines.push('- [录音](assets/' + assetPath(asset) + '#t=' + item.startMs / 1000
          + (item.endMs === null ? '' : ',' + item.endMs / 1000) + ')');
      }
    }
  }
  return lines.join('\n').trimEnd() + '\n';
}

module.exports = { text, required, createCase, editCase, saveRound, saveReflection, getCase, searchContext, importMarkdown, exportMarkdown };
