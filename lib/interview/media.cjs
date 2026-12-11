const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { RequestError } = require('./store.cjs');
const run = promisify(execFile);
const maxUpload = 1024 ** 3;

function checkedFile(file, directory) {
  try {
    const actual = fs.realpathSync(file);
    const relative = path.relative(fs.realpathSync(directory), actual);
    if (relative && !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)
      && !fs.lstatSync(file).isSymbolicLink() && fs.statSync(actual).isFile()) return actual;
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  }
  throw new RequestError(404, '找不到文件原件');
}

function detect(header) {
  const start = header.toString('latin1');
  if (start.startsWith('%PDF-')) return ['pdf', 'application/pdf'];
  if (start.startsWith('RIFF') && start.slice(8, 12) === 'WAVE') return ['wav', 'audio/wav', 'wav'];
  if (start.slice(4, 8) === 'ftyp') return ['m4a', 'audio/mp4', 'mov'];
  if (start.startsWith('ID3') || (header[0] === 255 && (header[1] & 224) === 224)) return ['mp3', 'audio/mpeg', 'mp3'];
  if (start.startsWith('OggS')) return ['ogg', 'audio/ogg', 'ogg'];
  if (start.startsWith('fLaC')) return ['flac', 'audio/flac', 'flac'];
  if (header.subarray(0, 4).toString('hex') === '1a45dfa3') return ['webm', 'audio/webm', 'matroska'];
  throw new RequestError(415, '请选择 PDF 或 M4A、MP3、WAV、Ogg、FLAC、WebM 录音');
}

function createMedia(store, directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(directory).isSymbolicLink()) throw new Error('附件目录不能是符号链接');

  async function upload(caseId, roundId, name, request) {
    store.requireRow('cases', caseId);
    if (roundId && store.requireRow('rounds', roundId).caseId !== caseId) throw new RequestError(404, '轮次不存在');
    if (Number(request.headers['content-length']) > maxUpload) throw new RequestError(413, '单个附件最多 1 GiB');
    const id = randomUUID();
    const temp = path.join(directory, '.upload-' + id);
    const hash = createHash('sha256');
    let header = Buffer.alloc(0);
    let size = 0;
    const inspect = new Transform({
      transform(chunk, encoding, callback) {
        size += chunk.length;
        if (size > maxUpload) return callback(new RequestError(413, '单个附件最多 1 GiB'));
        if (header.length < 16) header = Buffer.concat([header, chunk.subarray(0, 16 - header.length)]);
        hash.update(chunk);
        callback(null, chunk);
      }
    });
    try {
      await pipeline(request, inspect, fs.createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
      const [extension, mime] = detect(header);
      const kind = extension === 'pdf' ? 'pdf' : 'audio';
      if (kind === 'audio' && !roundId) throw new RequestError(400, '请先选择录音所属的轮次');
      const filename = id + '.' + extension;
      const final = path.join(directory, filename);
      fs.renameSync(temp, final);
      try {
        return store.create('assets', {
          caseId, roundId, kind, name: path.basename(name || filename).slice(0, 255), filename, mime, size,
          sha256: hash.digest('hex')
        }, id);
      } catch (error) {
        fs.unlinkSync(final);
        throw error;
      }
    } finally {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
  }

  function read(caseId, id) {
    const asset = store.requireRow('assets', id);
    if (asset.caseId !== caseId) throw new RequestError(404, '附件不存在');
    return { ...asset, file: checkedFile(path.join(directory, asset.filename), directory) };
  }

  function leftovers() {
    const known = new Set(store.all('SELECT filename FROM assets').map(asset => asset.filename));
    return fs.readdirSync(directory).filter(name => !known.has(name)).length;
  }

  return { upload, read, leftovers };
}

function audioSettings(dataDirectory) {
  return {
    ffmpeg: process.env.INTERVIEW_FFMPEG || 'ffmpeg',
    engine: process.env.INTERVIEW_WHISPER || 'whisper-cli',
    model: process.env.INTERVIEW_WHISPER_MODEL || path.join(dataDirectory, '..', 'models', 'ggml-tiny.bin')
  };
}

async function transcriptionOptions(config, asset, language) {
  if (!['auto', 'zh', 'en'].includes(language)) throw new RequestError(400, '转写语言无效');
  if (!path.isAbsolute(config.model) || !fs.existsSync(config.model) || !fs.statSync(config.model).isFile()) {
    throw new RequestError(422, '请设置 INTERVIEW_WHISPER_MODEL 指向本地多语言模型');
  }
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(config.model)) hash.update(chunk);
  let engineFingerprint;
  try {
    const { stdout, stderr } = await run(config.engine, ['--help'], { timeout: 5000, maxBuffer: 1024 * 1024 });
    engineFingerprint = createHash('sha256').update(stdout + stderr).digest('hex');
  } catch {
    throw new RequestError(422, '找不到 whisper-cli，或无法执行该程序');
  }
  return { language, assetId: asset.id, assetHash: asset.sha256, modelHash: hash.digest('hex'), engineFingerprint };
}

function normalizeSegments(segments) {
  if (!Array.isArray(segments) || segments.length > 100_000) throw new RequestError(400, '转写片段格式无效');
  return segments.map(part => {
    const { startMs, endMs, text } = part || {};
    if (!Number.isSafeInteger(startMs) || startMs < 0 || !Number.isSafeInteger(endMs) || endMs <= startMs
      || typeof text !== 'string' || text.length > 32_000) throw new RequestError(400, '转写时间戳或文本无效');
    return { startMs, endMs, text: text.trim() };
  }).sort((a, b) => a.startMs - b.startMs);
}

async function transcribe(config, media, job, workDirectory) {
  const asset = media.read(job.caseId, job.options.assetId);
  const settings = await transcriptionOptions(config, asset, job.options.language);
  if (Object.keys(settings).some(key => settings[key] !== job.options[key])) {
    throw new RequestError(409, '转写配置已变化，请发起新的任务');
  }
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(asset.file)) hash.update(chunk);
  if (hash.digest('hex') !== asset.sha256) throw new RequestError(409, '录音原件已变化，请重新导入');
  const directory = fs.mkdtempSync(path.join(workDirectory, 'transcribe-'));
  const wav = path.join(directory, 'input.wav');
  const output = path.join(directory, 'transcript');
  try {
    const handle = fs.openSync(asset.file, 'r');
    const header = Buffer.alloc(16);
    try { fs.readSync(handle, header); } finally { fs.closeSync(handle); }
    const [, , format] = detect(header);
    try {
      await run(config.ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file',
        '-f', format, '-i', asset.file, '-map', '0:a:0', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav],
      { timeout: 20 * 60_000 });
    } catch {
      throw new RequestError(422, 'FFmpeg 未能读取录音。请检查工具和音频格式');
    }
    try {
      await run(config.engine, ['-m', config.model, '-f', wav, '-l', job.options.language, '-oj', '-of', output],
        { timeout: 4 * 60 * 60_000, maxBuffer: 32 * 1024 * 1024 });
      const data = JSON.parse(fs.readFileSync(output + '.json', 'utf8'));
      return normalizeSegments(data.transcription.map(part => ({
        startMs: part.offsets.from, endMs: part.offsets.to, text: part.text
      })).filter(part => part.endMs > part.startMs));
    } catch {
      throw new RequestError(422, '本地转写失败。请检查 whisper-cli 和模型后重试');
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

module.exports = { checkedFile, createMedia, audioSettings, transcriptionOptions, normalizeSegments, transcribe };
