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
  const old = await api('/cases', 'POST', {
    company: '示例甲', role: 'Agent 工程师', tags: 'Agent', jd: '示例 JD',
    roleResearch: '## 公司与业务\n示例公司研究', commonQuestions: '## 公开面经\n消息重复消费怎样处理？'
  }, 201);
  const round = await api('/cases/' + old.id + '/rounds', 'POST', { name: '技术一面', date: '2026-12-12' }, 201);
  const audio = Buffer.concat([Buffer.from('RIFF0000WAVE'), Buffer.alloc(60)]);
  const uploaded = await api('/cases/' + old.id + '/assets?roundId=' + round.id + '&name=evidence.wav', 'POST', audio, 201);
  const recordings = path.join(directory, 'assets', 'recordings');
  const storedAudio = path.join(recordings, uploaded.sha256 + '.wav');
  const repeated = await api('/cases/' + old.id + '/assets?roundId=' + round.id + '&name=copy.wav', 'POST', audio, 201);
  assert.equal(repeated.id, uploaded.id);
  assert.deepEqual(fs.readdirSync(recordings), [uploaded.sha256 + '.wav']);
  const assetURL = base + '/api/cases/' + old.id + '/assets/' + uploaded.id;
  const partial = await fetch(assetURL, { headers: { Range: 'bytes=0-11' } });
  assert.equal(partial.status, 206);
  assert.equal(Buffer.from(await partial.arrayBuffer()).toString(), 'RIFF0000WAVE');
  assert.deepEqual(fs.readFileSync(storedAudio), audio);
  await api('/cases/' + old.id + '/prepared-resume', 'PUT', {
    revision: old.revision, selection: { kind: 'asset', id: uploaded.id }
  }, 400);
  const draftPdf = Buffer.from('%PDF-1.4\nTest fixture');
  const pdf = await api('/cases/' + old.id + '/assets?name=resume.pdf', 'POST', draftPdf, 201);
  await api('/cases/' + old.id + '/prepared-resume', 'PUT', {
    revision: old.revision, selection: { kind: 'asset', id: pdf.id }
  });
  const selectedPdf = await fetch(base + '/api/cases/' + old.id + '/prepared-resume/asset/' + pdf.id);
  assert.equal(selectedPdf.status, 200);
  assert.deepEqual(Buffer.from(await selectedPdf.arrayBuffer()), draftPdf);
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
  const nextRound = await api('/cases/' + next.id + '/rounds', 'POST', { name: '另一轮次' }, 201);
  const shared = await api('/cases/' + next.id + '/assets?roundId=' + nextRound.id + '&name=practice.wav', 'POST', audio, 201);
  assert.notEqual(shared.id, uploaded.id);
  assert.equal(shared.sha256, uploaded.sha256);
  assert.deepEqual(fs.readdirSync(recordings), [uploaded.sha256 + '.wav']);
  const hits = await api('/context?caseId=' + next.id + '&q=' + encodeURIComponent('工具超时'));
  assert.equal(hits[0].reflectionId, item.id);
  assert.equal(hits[0].roundId, round.id);
  assert.equal((await fetch(base + '/api/cases/' + next.id + '/assets/' + uploaded.id)).status, 404);

  const reflectPage = await fetch(base + '/cases/' + old.id + '?tab=reflect&round=' + round.id);
  assert.equal(reflectPage.status, 200);
  assert.match(await reflectPage.text(), /data-seek=.*怎么定位工具超时/s);
  const rolePage = await fetch(base + '/cases/' + old.id);
  assert.match(await rolePage.text(), /示例公司研究/);
  const resumePage = await fetch(base + '/cases/' + old.id + '?tab=resume');
  assert.equal(resumePage.status, 200);
  assert.match(await resumePage.text(), /打开原始 PDF/);
  const exported = await fetch(base + '/api/cases/' + old.id + '/export.md');
  const exportedText = await exported.text();
  assert.match(exportedText, /讲清判断指标/);
  assert.ok(exportedText.includes('assets/recordings/' + uploaded.sha256 + '.wav#t=1,3'));
  const imported = await api('/cases/import', 'POST', { markdown: exportedText }, 201);
  assert.match(imported.importedMarkdown, /怎么定位工具超时/);
  assert.equal(imported.jd, old.jd);
  assert.equal(imported.roleResearch, old.roleResearch);
  assert.equal(imported.commonQuestions, old.commonQuestions);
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
  assert.equal(reopened.assets.find(asset => asset.id === uploaded.id).sha256, uploaded.sha256);
  assert.equal(reopened.preparedResume.id, pdf.id);
  assert.equal(reopened.rounds[0].sentResume, null);
  assert.equal((await api('/jobs/' + interrupted.id)).status, 'failed');
  fs.renameSync(storedAudio, path.join(directory, 'assets', uploaded.filename));
  const legacyResponse = await fetch(base + '/api/cases/' + old.id + '/assets/' + uploaded.id);
  assert.deepEqual(Buffer.from(await legacyResponse.arrayBuffer()), audio);
});
