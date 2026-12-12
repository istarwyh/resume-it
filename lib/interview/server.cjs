const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const nunjucks = require('nunjucks');
const MarkdownIt = require('markdown-it');
const { root, digest } = require('../resume.cjs');
const { openStore, RequestError } = require('./store.cjs');
const records = require('./records.cjs');
const { createResumes } = require('./resume.cjs');
const { createMedia, audioSettings, transcriptionOptions, transcribe, normalizeSegments, pdfPageCount, renderPdfPage } = require('./media.cjs');

const ui = path.join(root, 'interview');
const markdown = new MarkdownIt({ html: false, breaks: true });
const mimeTypes = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
const csp = "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; media-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

function reply(response, value, status = 200, type = 'application/json; charset=utf-8') {
  response.writeHead(status, { 'Content-Type': type });
  response.end(type.startsWith('application/json') ? JSON.stringify(value) : value);
}
async function input(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) {
    throw new RequestError(415, '请求需要 JSON');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 8 * 1024 * 1024) throw new RequestError(413, '文本内容过长');
    chunks.push(chunk);
  }
  try {
    const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Object required');
    return result;
  } catch {
    throw new RequestError(400, '请求内容格式无效');
  }
}

async function serveFile(request, response, file, type, ranges = false) {
  const size = fs.statSync(file).size;
  const headers = { 'Content-Type': type || mimeTypes[path.extname(file)] || 'application/octet-stream', 'Content-Length': size };
  let options;
  if (ranges) {
    headers['Accept-Ranges'] = 'bytes';
    if (request.headers.range) {
      const match = request.headers.range.match(/^bytes=(\d*)-(\d*)$/);
      const start = match?.[1] ? Number(match[1]) : Math.max(0, size - Number(match?.[2]));
      const end = match?.[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      if (!match || (!match[1] && !match[2]) || !Number.isSafeInteger(start) || start > end) {
        response.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
        return;
      }
      options = { start, end };
      headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
      headers['Content-Length'] = end - start + 1;
    }
  }
  response.writeHead(options ? 206 : 200, headers);
  if (request.method === 'HEAD') response.end();
  else await pipeline(fs.createReadStream(file, options), response);
}

function createInterviewServer(options = {}) {
  const requested = options.directory || process.env.INTERVIEW_HOME || path.join(os.homedir(), '.local/share/resume-it/interviews');
  if (!path.isAbsolute(requested)) throw new Error('INTERVIEW_HOME 必须是绝对路径');
  // Check existing ancestors before creation so a misconfigured private root never writes into the repository.
  let parent = path.resolve(requested);
  while (!fs.existsSync(parent)) parent = path.dirname(parent);
  const directory = path.resolve(fs.realpathSync(parent), path.relative(parent, path.resolve(requested)));
  if (directory === root || directory.startsWith(root + path.sep)) throw new Error('面试资料目录必须位于仓库外');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const filename = path.join(directory, 'interviews.sqlite');
  const handle = fs.openSync(filename, fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600);
  fs.closeSync(handle);
  const store = openStore(filename);
  const media = createMedia(store, path.join(directory, 'assets'));
  const work = path.join(directory, '.work');
  fs.mkdirSync(work, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(work).isSymbolicLink()) throw new Error('临时目录不能是符号链接');
  const resumes = createResumes(store, directory);
  const settings = { ...audioSettings(directory), ...options.audio };
  const templates = nunjucks.configure(ui, { autoescape: true, noCache: true });
  templates.addFilter('preparedMarkdown', value => markdown.render(value || ''));
  templates.addFilter('json', value => JSON.stringify(value));
  let running;
  let stopping = false;
  let claimed = false;
  try {
    store.claimService();
    claimed = true;
  } catch (error) {
    store.close();
    throw error;
  }

  function enqueue(kind, caseId, roundId, params) {
    const { assetId, ...hashSettings } = params;
    const key = digest([kind, caseId, roundId, kind === 'transcribe' ? hashSettings : params]);
    let job = store.one('SELECT * FROM jobs WHERE key = ?', key);
    if (!job) job = store.create('jobs', { caseId, roundId, kind, key, status: 'queued', options: params });
    else if (job.status === 'failed') job = store.edit('jobs', job.id, job.revision, { status: 'queued', error: null });
    pump();
    return job;
  }

  function pump() {
    if (running || stopping) return;
    const queued = store.one("SELECT * FROM jobs WHERE status = 'queued' ORDER BY createdAt LIMIT 1");
    if (!queued) return;
    const job = store.edit('jobs', queued.id, queued.revision, { status: 'running', attempts: queued.attempts + 1 });
    running = (async () => {
      try {
        if (job.kind === 'resume') {
          const result = await resumes.runExport(job);
          store.edit('jobs', job.id, job.revision, { result, status: 'done' });
        } else {
          const segments = await transcribe(settings, media, job, work);
          store.transaction(() => {
            const transcript = store.create('transcripts', {
              roundId: job.roundId, jobId: job.id, assetId: job.options.assetId, segments
            });
            store.edit('jobs', job.id, job.revision, { result: { transcriptId: transcript.id }, status: 'done' });
          });
        }
      } catch (error) {
        const message = error.status ? error.message : (job.kind === 'resume'
          ? '简历导出失败。请检查 Playwright Chromium 和当前岗位版本' : '转写任务失败，请重试');
        store.edit('jobs', job.id, job.revision, { status: 'failed', error: message });
      }
    })().finally(() => { running = null; pump(); });
  }
  function caseList(query) {
    const q = records.text(query, '搜索词', 300).toLowerCase();
    return store.all('SELECT * FROM cases ORDER BY updatedAt DESC').filter(item => [item.company, item.role, item.tags, item.jd]
      .some(value => value.toLowerCase().includes(q)));
  }
  function loadCase(caseId) {
    const record = records.getCase(store, caseId);
    let resumeError;
    let resume;
    if (record.resumeRef) {
      try { resume = resumes.getVariant(record.resumeRef); }
      catch (error) { resumeError = error.code === 'ENOENT' ? '找不到已关联的岗位版本' : error.message; }
    }
    return { ...record, resume, resumeError, submissions: resumes.submissions(record) };
  }
  function roundFor(caseId, roundId) {
    const round = store.requireRow('rounds', roundId);
    if (round.caseId !== caseId) throw new RequestError(404, '轮次不存在');
    return round;
  }
  function audioFor(caseId, roundId, id) {
    const audio = media.read(caseId, id);
    if (audio.roundId !== roundId || audio.kind !== 'audio') throw new RequestError(400, '请选择本轮录音');
    return audio;
  }
  function resumeDocument(record, selection) {
    if (typeof selection?.id !== 'string') throw new RequestError(400, '请选择待提交的简历 PDF');
    if (selection.kind === 'asset') {
      const asset = media.read(record.id, selection.id);
      if (asset.kind === 'pdf') return { name: asset.name, file: asset.file };
    }
    if (selection.kind === 'export') {
      const file = resumeRequest(() => resumes.exportFile(record, selection.id, ['resume.pdf']));
      return { name: record.company + ' · ' + record.role + '.pdf', file };
    }
    throw new RequestError(400, '请选择待提交的简历 PDF');
  }
  const render = (response, name, data) => reply(response, templates.render(name, data), 200, 'text/html; charset=utf-8');
  const segmentsWithLabels = (segments) => segments.map(part => ({ ...part, label: timeLabel(part.startMs) }));
  const routes = [];
  const route = (method, pattern, serve) => routes.push({ method, pattern, serve });
  route('GET', /^\/$/, ({ response, query }) => {
    const q = query.get('q') || '';
    render(response, 'home.njk', { cases: caseList(q), q });
  });
  route('GET', /^\/cases\/([^/]+)$/, async ({ response, query, params: [caseId] }) => {
    const record = loadCase(caseId);
    const round = record.rounds.find(item => item.id === query.get('round')) || record.rounds[0];
    const tab = ['role', 'resume', 'prepare', 'reflect'].includes(query.get('tab')) ? query.get('tab') : 'role';
    const manageResume = tab === 'resume' && query.get('manage') === '1';
    const transcripts = tab === 'reflect' && round ? store.all('SELECT * FROM transcripts WHERE roundId = ? ORDER BY createdAt DESC', round.id)
      .map(item => ({ ...item, segments: segmentsWithLabels(item.segments) })) : [];
    let preparedDocument;
    let preparedError;
    if (tab === 'resume' && !manageResume && record.preparedResume) {
      try {
        const { name, file } = resumeDocument(record, record.preparedResume);
        const count = await pdfPageCount(file);
        const { kind, id } = record.preparedResume;
        const url = '/api/cases/' + caseId + '/prepared-resume/' + kind + '/' + id;
        preparedDocument = { name, url, pages: Array.from({ length: count }, (_, index) => index + 1) };
      } catch (error) {
        if (!error.status) throw error;
        preparedError = error.message;
      }
    }
    render(response, 'case.njk', { record, round, tab, transcripts, aliases: resumes.aliases, timeLabel,
      manageResume, preparedDocument, preparedError,
      catalog: manageResume ? resumes.evidence(record.resume?.v.locale || 'zh') : [], modelReady: fs.existsSync(settings.model) });
  });
  route('GET', /^\/(app\.js|style\.css)$/, ({ request, response, params: [name] }) => serveFile(request, response, path.join(ui, name)));
  route('GET', /^\/api\/cases$/, ({ response, query }) => reply(response, caseList(query.get('q') || '')));
  route('POST', /^\/api\/cases$/, async ({ request, response }) => reply(response, records.createCase(store, await input(request)), 201));
  route('POST', /^\/api\/cases\/import$/, async ({ request, response }) => reply(response, records.importMarkdown(store, await input(request)), 201));
  route('GET', /^\/api\/cases\/([^/]+)$/, ({ response, params: [id] }) => reply(response, loadCase(id)));
  route('PATCH', /^\/api\/cases\/([^/]+)$/, async ({ request, response, params: [id] }) => reply(response, records.editCase(store, id, await input(request))));
  route('PUT', /^\/api\/cases\/([^/]+)\/prepared-resume$/, async ({ request, response, params: [id] }) => {
    const { revision, selection } = await input(request);
    const record = store.requireRow('cases', id);
    resumeDocument(record, selection);
    reply(response, store.edit('cases', id, revision, { preparedResume: { kind: selection.kind, id: selection.id } }));
  });
  route('GET', /^\/api\/cases\/([^/]+)\/prepared-resume\/(asset|export)\/([^/]+)(?:\/pages\/(\d+))?$/,
    async ({ request, response, params: [caseId, kind, id, page] }) => {
      const record = store.requireRow('cases', caseId);
      const selection = record.preparedResume;
      if (selection?.kind !== kind || selection.id !== id) throw new RequestError(404, '找不到待提交的简历');
      const { file } = resumeDocument(record, selection);
      if (page) return reply(response, await renderPdfPage(file, Number(page)), 200, 'image/png');
      response.setHeader('Content-Security-Policy', csp.replace("frame-ancestors 'none'", "frame-ancestors 'self'"));
      return serveFile(request, response, file, 'application/pdf', true);
    });
  route('GET', /^\/api\/cases\/([^/]+)\/export\.md$/, ({ response, params: [id] }) => {
    response.setHeader('Content-Disposition', 'attachment; filename="dossier.md"');
    reply(response, records.exportMarkdown(records.getCase(store, id), media.relativePath), 200, 'text/markdown; charset=utf-8');
  });
  route('GET', /^\/api\/resume\/catalog$/, ({ response, query }) => reply(response, resumes.evidence(query.get('locale') || 'zh')));
  route('GET', /^\/api\/cases\/([^/]+)\/resume$/, ({ response, query, params: [id] }) =>
    reply(response, resumeRequest(() => resumes.draft(id, query.get('locale') || 'zh'))));
  route('PUT', /^\/api\/cases\/([^/]+)\/resume$/, async ({ request, response, params: [id] }) => {
    const body = await input(request);
    reply(response, resumeRequest(() => resumes.revise(id, body)));
  });
  route('POST', /^\/api\/cases\/([^/]+)\/resume\/actions$/, async ({ request, response, params: [id] }) => {
    const body = await input(request);
    const result = resumeRequest(() => resumes.action(store.requireRow('cases', id), body));
    if (['preview', 'export'].includes(body.action)) return reply(response, enqueue('resume', id, null, result), 202);
    reply(response, result);
  });
  route('GET', /^\/cases\/([^/]+)\/exports\/([^/]+)\/(.+)$/, ({ request, response, params: [id, exportId, name] }) => {
    const file = resumeRequest(() => resumes.exportFile(store.requireRow('cases', id), exportId, name.split('/')));
    if (file.endsWith('.html')) response.setHeader('Content-Security-Policy', csp.replace("style-src 'self'", "style-src 'self' 'unsafe-inline'"));
    return serveFile(request, response, file, null, file.endsWith('.pdf'));
  });
  route('GET', /^\/api\/cases\/([^/]+)\/submissions\/([^/]+)\/([^/]+)$/, ({ request, response, params: [id, alias, key] }) => {
    const submission = resumeRequest(() => resumes.allowedSubmission(id, { alias, id: key }));
    return serveFile(request, response, submission.file, 'application/pdf', true);
  });
  const roundRoute = async ({ request, response, params: [caseId, roundId] }) => reply(response,
    records.saveRound(store, caseId, roundId, await input(request),
      (id, selection) => resumeRequest(() => resumes.allowedSubmission(id, selection))), roundId ? 200 : 201);
  route('POST', /^\/api\/cases\/([^/]+)\/rounds$/, roundRoute);
  route('PATCH', /^\/api\/cases\/([^/]+)\/rounds\/([^/]+)$/, roundRoute);
  route('POST', /^\/api\/rounds\/([^/]+)\/reflections$/, async ({ request, response, params: [id] }) =>
    reply(response, records.saveReflection(store, id, null, await input(request)), 201));
  route('PATCH', /^\/api\/reflections\/([^/]+)$/, async ({ request, response, params: [id] }) => {
    const body = await input(request);
    const item = store.requireRow('reflection_items', id);
    reply(response, records.saveReflection(store, item.roundId, item, body));
  });
  route('POST', /^\/api\/cases\/([^/]+)\/assets$/, async ({ request, response, query, params: [id] }) => {
    if (request.headers['content-type'] !== 'application/octet-stream') throw new RequestError(415, '请选择本地文件');
    reply(response, await media.upload(id, query.get('roundId'), query.get('name'), request), 201);
  });
  route('GET', /^\/api\/cases\/([^/]+)\/assets\/([^/]+)$/, ({ request, response, params: [caseId, id] }) => {
    const asset = media.read(caseId, id);
    return serveFile(request, response, asset.file, asset.mime, true);
  });
  route('POST', /^\/api\/cases\/([^/]+)\/rounds\/([^/]+)\/transcriptions$/, async ({ request, response, params: [caseId, roundId] }) => {
    const body = await input(request);
    roundFor(caseId, roundId);
    const audio = body.assetId ? audioFor(caseId, roundId, body.assetId) : null;
    if (body.text !== undefined || body.segments !== undefined) {
      const notes = records.text(body.text || '', '转写文本', 2_000_000);
      const segments = normalizeSegments(body.segments || []);
      if (!notes && !segments.length) throw new RequestError(400, '请填写转写文本');
      return reply(response, store.create('transcripts', { roundId, assetId: audio?.id || null, segments, text: notes }), 201);
    }
    if (!audio) throw new RequestError(400, '请先选择录音');
    const params = await transcriptionOptions(settings, audio, body.language || 'auto');
    reply(response, enqueue('transcribe', caseId, roundId, params), 202);
  });
  route('GET', /^\/api\/jobs\/([^/]+)$/, ({ response, params: [id] }) => reply(response, store.requireRow('jobs', id)));
  route('GET', /^\/api\/context$/, ({ response, query }) => reply(response,
    records.searchContext(store, query.get('caseId'), query.get('roundId'), query.get('q') || '')));
  route('POST', /^\/api\/markdown$/, async ({ request, response }) => reply(response, {
    html: markdown.render(records.text((await input(request)).text, '笔记'))
  }));

  const server = http.createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', csp);
    try {
      const port = server.address().port;
      const host = request.headers.host;
      if (!['127.0.0.1:' + port, 'localhost:' + port].includes(host)) throw new RequestError(403, '仅允许本机访问');
      const method = request.method === 'HEAD' ? 'GET' : request.method;
      if (method !== 'GET' && request.headers.origin !== 'http://' + host) throw new RequestError(403, '请求来源无效');
      if (!request.url.startsWith('/') || request.url.startsWith('//')) throw new RequestError(400, '路径无效');
      const url = new URL(request.url, 'http://' + host);
      for (const { method: expected, pattern, serve } of routes) {
        const match = method === expected && url.pathname.match(pattern);
        if (match) {
          await serve({ request, response, query: url.searchParams, params: match.slice(1) });
          return;
        }
      }
      throw new RequestError(404, '页面不存在');
    } catch (error) {
      if (response.headersSent || response.destroyed) return;
      const status = error.status || 500;
      if (status === 500) console.error('Interview request failed:', error.code || error.name);
      reply(response, { error: status === 500 ? '操作失败，请重试' : error.message, latest: error.latest }, status);
    }
  });
  server.on('listening', () => {
    for (const job of store.all("SELECT * FROM jobs WHERE status = 'running'")) {
      store.edit('jobs', job.id, job.revision, { status: 'failed', error: '服务中断，可重新发起任务' });
    }
    const leftovers = media.leftovers();
    if (leftovers) console.warn('有 ' + leftovers + ' 个未登记的附件或暂存文件，原件已保留');
    pump();
  });
  async function close() {
    stopping = true;
    if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await running;
    if (claimed) store.close(true);
    claimed = false;
  }
  return { server, close };
}

function resumeRequest(work) {
  try { return work(); }
  catch (error) {
    if (error.status) throw error;
    if (error.code === 'ENOENT') throw new RequestError(404, '找不到对应的简历记录');
    if (!error.code) throw new RequestError(400, error.message);
    throw error;
  }
}

function timeLabel(ms) {
  const seconds = Math.floor(ms / 1000);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

module.exports = { createInterviewServer };
