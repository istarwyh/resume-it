const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createInterviewServer } = require('../lib/interview/server.cjs');
const { openStore } = require('../lib/interview/store.cjs');

test('interview workflow persists notes, protects original evidence and reuses questions', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'interview-test-'));
  let app;
  async function start() {
    app = createInterviewServer({ directory });
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    return 'http://127.0.0.1:' + app.server.address().port;
  }
  t.after(async () => {
    if (app) await app.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  let base = await start();
  assert.throws(() => createInterviewServer({ directory }), /已有面试服务在运行/);
  async function api(url, method = 'GET', body, status = 200) {
    const headers = { Origin: base, 'Content-Type': 'application/json' };
    if (Buffer.isBuffer(body)) headers['Content-Type'] = 'application/octet-stream';
    const response = await fetch(base + '/api' + url, {
      method, headers, body: Buffer.isBuffer(body) ? body : JSON.stringify(body)
    });
    const value = await response.json();
    assert.equal(response.status, status, JSON.stringify(value));
    return value;
  }

  const blocked = await fetch(base + '/api/cases', { method: 'POST', body: '{}' });
  assert.equal(blocked.status, 403);
  const old = await api('/cases', 'POST', { company: '示例甲', role: 'Agent 工程师', tags: 'Agent' }, 201);
  const round = await api('/cases/' + old.id + '/rounds', 'POST', { name: '技术一面', date: '2026-12-12' }, 201);
  const audio = Buffer.concat([Buffer.from('RIFF0000WAVE'), Buffer.alloc(60)]);
  const uploaded = await api('/cases/' + old.id + '/assets?roundId=' + round.id + '&name=evidence.wav', 'POST', audio, 201);
  const assetURL = base + '/api/cases/' + old.id + '/assets/' + uploaded.id;
  const partial = await fetch(assetURL, { headers: { Range: 'bytes=0-11' } });
  assert.equal(partial.status, 206);
  assert.equal(Buffer.from(await partial.arrayBuffer()).toString(), 'RIFF0000WAVE');
  assert.deepEqual(fs.readFileSync(path.join(directory, 'assets', uploaded.filename)), audio);
  const transcript = await api('/cases/' + old.id + '/rounds/' + round.id + '/transcriptions', 'POST', {
    assetId: uploaded.id, segments: [{ startMs: 1000, endMs: 3000, text: '怎么定位工具超时？' }]
  }, 201);
  assert.equal(transcript.segments[0].endMs, 3000);

  const item = await api('/rounds/' + round.id + '/reflections', 'POST', {
    question: '怎么定位工具超时？', answer: '先看链路和耗时', goal: '讲清判断指标',
    assetId: uploaded.id, startMs: 1000, endMs: 3000
  }, 201);
  await api('/reflections/' + item.id, 'PATCH', { revision: item.revision, practiceResult: '两分钟内讲完' });
  const conflict = await api('/reflections/' + item.id, 'PATCH', { revision: item.revision, practiceResult: '过期写入' }, 409);
  assert.equal(conflict.latest.practiceResult, '两分钟内讲完');

  const next = await api('/cases', 'POST', { company: '示例乙', role: 'Agent 后端', tags: 'Agent' }, 201);
  const hits = await api('/context?caseId=' + next.id + '&q=' + encodeURIComponent('工具超时'));
  assert.equal(hits[0].reflectionId, item.id);
  assert.equal(hits[0].roundId, round.id);
  assert.equal((await fetch(base + '/api/cases/' + next.id + '/assets/' + uploaded.id)).status, 404);

  const reflectPage = await fetch(base + '/cases/' + old.id + '?tab=reflect&round=' + round.id);
  assert.equal(reflectPage.status, 200);
  assert.match(await reflectPage.text(), /data-seek=.*怎么定位工具超时/s);
  const resumePage = await fetch(base + '/cases/' + old.id);
  assert.equal(resumePage.status, 200);
  assert.match(await resumePage.text(), /保存岗位版本/);
  const exported = await fetch(base + '/api/cases/' + old.id + '/export.md');
  const exportedText = await exported.text();
  assert.match(exportedText, /讲清判断指标/);
  const imported = await api('/cases/import', 'POST', { markdown: exportedText }, 201);
  assert.match(imported.importedMarkdown, /怎么定位工具超时/);
  assert.equal((await api('/cases/' + imported.id)).rounds[0].name, '技术一面');

  await app.close();
  app = null;
  const offline = openStore(path.join(directory, 'interviews.sqlite'));
  const interrupted = offline.create('jobs', {
    caseId: old.id, roundId: round.id, kind: 'transcribe', key: 'interrupted', status: 'running', options: {}
  });
  offline.close();
  base = await start();
  const reopened = await api('/cases/' + old.id);
  assert.equal(reopened.rounds[0].reflections[0].practiceResult, '两分钟内讲完');
  assert.equal(reopened.assets[0].sha256, uploaded.sha256);
  assert.equal((await api('/jobs/' + interrupted.id)).status, 'failed');
});
