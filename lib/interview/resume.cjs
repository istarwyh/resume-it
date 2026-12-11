const fs = require('node:fs');
const path = require('node:path');
const workspace = require('../workspace.cjs');
const { id, catalog, projects, digest, variantDigest } = require('../resume.cjs');
const { RequestError } = require('./store.cjs');
const { text, required } = require('./records.cjs');
const { checkedFile } = require('./media.cjs');

function createResumes(store, directory) {
  const privateWorkspace = path.join(directory, 'resume-workspace');
  const mounts = { local: privateWorkspace, ...JSON.parse(process.env.INTERVIEW_RESUME_WORKSPACES || '{}') };
  mounts.local = privateWorkspace;
  if (process.env.RESUME_WORKSPACE) mounts.existing = process.env.RESUME_WORKSPACE;

  function location(alias) {
    if (typeof alias !== 'string' || !Object.hasOwn(mounts, alias)) throw new RequestError(404, '简历工作台不存在');
    const target = mounts[alias];
    if (alias === 'local') return workspace.workspace(target, true);
    // Historical records may omit empty runtime directories in a Git checkout.
    if (!path.isAbsolute(target) || workspace.read(path.join(target, 'workspace.json')).schemaVersion !== 1) {
      throw new RequestError(400, '简历工作台配置无效');
    }
    return fs.realpathSync(target);
  }
  function getVariant(ref) {
    const mount = location(ref.alias);
    const v = workspace.read(workspace.file(mount, 'variants', ref.id));
    const t = workspace.read(workspace.file(mount, 'targets', v.targetId));
    const digestValue = digest(v);
    const stale = v.baseHash !== catalog(v.locale).hash || v.targetHash !== digest(t);
    return { ref, v, t, digest: digestValue, stale, reviewed: !stale && v.review?.digest === variantDigest(v) };
  }
  function evidence(locale) {
    if (!['zh', 'en'].includes(locale)) throw new RequestError(400, '简历语言无效');
    const result = catalog(locale);
    return projects(result.data).map(item => ({ id: item.id, name: item.name, provenance: result.provenance.projects[item.id] }));
  }
  function draft(caseId, locale) {
    store.requireRow('cases', caseId);
    if (!['zh', 'en'].includes(locale)) throw new RequestError(400, '简历语言无效');
    const ref = { alias: 'local', id: caseId + '-' + locale };
    const mount = location(ref.alias);
    return fs.existsSync(workspace.file(mount, 'variants', ref.id)) ? getVariant(ref) : null;
  }
  function revise(caseId, body) {
    const record = store.requireRow('cases', caseId);
    if (body.revision !== record.revision) throw new RequestError(409, '档案已更新，请重新读取', record);
    if (body.attach) {
      const resume = getVariant({ alias: body.attach.alias, id: body.attach.id });
      return store.edit('cases', caseId, record.revision, { resumeRef: resume.ref, projectIds: resume.v.projectIds });
    }
    const locale = body.locale;
    evidence(locale);
    const key = caseId + '-' + locale;
    const requirements = body.requirements || [];
    if (!Array.isArray(requirements) || requirements.length > 100) throw new RequestError(400, '岗位要求格式无效');
    const selected = body.projectIds;
    if (!Array.isArray(selected) || !selected.length) throw new RequestError(400, '请选择至少一个项目');
    const mapping = requirements.map((item, index) => {
      const requirementId = 'req-' + (index + 1);
      const evidenceIds = item.evidenceIds || [];
      if (!Array.isArray(evidenceIds) || !evidenceIds.every(project => selected.includes(project))) {
        throw new RequestError(400, '请从已选项目中关联要求的证据');
      }
      return {
        requirement: { id: requirementId, text: required(item.text, '岗位要求', 2000), hard: Boolean(item.hard) },
        mapping: { requirementId, evidenceIds, status: item.status || 'unknown', note: item.note || '待核实' }
      };
    });
    const priorPath = workspace.file(location('local'), 'variants', key);
    const expectedDigest = body.variantDigest || null;
    if (!fs.existsSync(priorPath) && expectedDigest) throw new RequestError(409, '岗位版本不存在，请重新读取');
    workspace.saveDraft(location('local'), key, key, {
      company: record.company, role: record.role, jd: required(record.jd, 'JD'),
      sourceUrl: text(body.sourceUrl || '', 'JD 链接', 2000), location: text(body.location || '', '工作地点', 300),
      requirements: mapping.map(item => item.requirement)
    }, {
      locale, projectIds: selected, reason: required(body.reason, '选材理由'),
      requirementMapping: mapping.map(item => item.mapping), overrides: body.overrides
    }, expectedDigest);
    return store.edit('cases', caseId, record.revision, { resumeRef: { alias: 'local', id: key }, projectIds: selected });
  }
  function verifySubmission(alias, key) {
    id(key);
    const base = path.join(location(alias), 'submissions');
    const dir = path.join(base, key);
    const metadata = checkedFile(path.join(dir, 'submission.json'), base);
    workspace.verify(dir);
    return { ...workspace.read(metadata), alias, file: checkedFile(path.join(dir, 'artifact', 'resume.pdf'), dir) };
  }
  function allowedSubmission(caseId, selection) {
    const record = store.requireRow('cases', caseId);
    const submission = verifySubmission(selection.alias, selection.id);
    const saved = store.all('SELECT sentResume FROM rounds WHERE caseId = ?', caseId);
    if (saved.some(row => row.sentResume?.alias === selection.alias && row.sentResume?.id === selection.id)
      || ownsSubmission(record, submission)) return submission;
    throw new RequestError(404, '此档案没有对应的投递快照');
  }
  function ownsSubmission(record, submission) {
    return (submission.alias === 'local' && ['zh', 'en'].some(locale => submission.variantId === record.id + '-' + locale))
      || (submission.alias === record.resumeRef?.alias && submission.variantId === record.resumeRef?.id);
  }
  function submissions(record) {
    const saved = store.all('SELECT sentResume FROM rounds WHERE caseId = ?', record.id).map(row => row.sentResume);
    const aliases = new Set(['local', record.resumeRef?.alias, ...saved.map(ref => ref?.alias)].filter(Boolean));
    const rows = [];
    for (const alias of aliases) {
      let directory;
      try { directory = path.join(location(alias), 'submissions'); }
      catch (error) {
        if (alias === 'local') throw error;
        continue;
      }
      if (!fs.existsSync(directory)) continue;
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (!entry.isDirectory() || !entry.name.startsWith('submission-')) continue;
        try {
          const value = workspace.read(checkedFile(path.join(directory, entry.name, 'submission.json'), directory));
          if (ownsSubmission(record, { ...value, alias }) || saved.some(ref => ref?.alias === alias && ref.id === value.id)) {
            rows.push({ alias, id: value.id, submittedAt: value.submittedAt, channel: value.channel });
          }
        } catch { /* Existing workspaces can contain incomplete records. */ }
      }
    }
    return rows.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
  }
  function action(record, body) {
    const ref = record.resumeRef;
    if (ref?.alias !== 'local') throw new RequestError(400, '请先在本地工作台创建岗位版本');
    const resume = getVariant(ref);
    const mount = location(ref.alias);
    if (body.action === 'snapshot') {
      id(body.exportId);
      const exportDir = path.join(mount, 'exports', body.exportId);
      const manifest = workspace.verify(exportDir);
      if (manifest.variantId !== ref.id) throw new RequestError(404, '导出不属于当前岗位版本');
      const channel = required(body.channel, '投递渠道', 160);
      const at = required(body.submittedAt, '实际投递时间', 50);
      const existing = submissions(record).filter(item => item.channel === channel && item.submittedAt === at)
        .map(item => verifySubmission(item.alias, item.id)).find(item => item.exportId === body.exportId);
      return existing ? { submissionId: existing.id } : workspace.snapshot(mount, body.exportId, channel, at);
    }
    if (['jd', 'company', 'role'].some(field => record[field] !== resume.t[field])) {
      throw new RequestError(409, '岗位资料已变化，请重新保存岗位版本');
    }
    if (resume.digest !== body.variantDigest) throw new RequestError(409, '岗位版本已更新，请重新读取', resume);
    if (body.action === 'refresh') return workspace.refresh(mount, ref.id, required(body.reason, '刷新说明'));
    if (body.action === 'review') return workspace.review(mount, ref.id, required(body.reviewer, '审阅人', 160));
    if (body.action === 'export' || body.action === 'preview') {
      workspace.current(mount, ref.id, body.action === 'export');
      return { alias: ref.alias, variantId: ref.id, digest: resume.digest, pdf: body.action === 'export' };
    }
    throw new RequestError(400, '简历操作无效');
  }
  async function runExport(job) {
    const { alias, variantId, digest: expectedDigest, pdf } = job.options;
    const ref = store.requireRow('cases', job.caseId).resumeRef;
    if (ref?.alias !== alias || ref?.id !== variantId || getVariant(ref).digest !== expectedDigest) {
      throw new RequestError(409, '岗位版本已变化，请重新导出');
    }
    const mount = location(alias);
    const result = pdf ? await workspace.build(mount, variantId, true) : await workspace.preview(mount, variantId);
    return { exportId: result.exportId, locale: getVariant(ref).v.locale, pdf };
  }
  function exportFile(record, exportId, segments) {
    id(exportId);
    const job = store.all("SELECT * FROM jobs WHERE caseId = ? AND kind = 'resume' AND status = 'done'", record.id)
      .find(item => item.result?.exportId === exportId);
    if (!job) throw new RequestError(404, '导出不存在');
    const suffix = job.result.locale === 'en' ? '-en' : '';
    const name = segments.join('/');
    if (![ 'index' + suffix + '.html', 'print' + suffix + '.html', 'resume.pdf', 'assets/styles.css', 'assets/scripts.js' ].includes(name)
      && !/^assets\/images\/[a-zA-Z0-9_-]+\.(png|jpg|webp)$/.test(name)
      && !/^fonts\/fontawesome-webfont\.(woff2?|ttf|svg|eot)$/.test(name)) {
      throw new RequestError(404, '导出文件不存在');
    }
    const mount = location(job.options.alias);
    const directory = path.join(mount, 'exports', exportId);
    return checkedFile(path.join(directory, name), mount);
  }

  return { aliases: Object.keys(mounts), evidence, draft, getVariant, revise, action, runExport, submissions, allowedSubmission, exportFile };
}

module.exports = { createResumes };
