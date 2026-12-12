const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { createInterviewServer } = require('../lib/interview/server.cjs');

function recording() {
  const rate = 16_000;
  const dataSize = rate * 2 * 4;
  const wav = Buffer.alloc(44 + dataSize);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + dataSize, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(dataSize, 40);
  return wav;
}

async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'interview-browser-'));
  const app = createInterviewServer({ directory });
  let browser;
  try {
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const base = 'http://127.0.0.1:' + app.server.address().port;
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
    const page = await browser.newPage();
    page.setDefaultTimeout(12_000);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto(base);
    await page.getByLabel('公司', { exact: true }).fill('示例公司');
    await page.getByLabel('岗位', { exact: true }).fill('Agent 工程师');
    await page.getByLabel('标签', { exact: true }).fill('Agent');
    await page.getByRole('button', { name: '创建档案' }).click();
    await page.waitForURL('**/cases/*');

    await page.getByLabel('JD 与招聘方补充信息').fill('负责工具调用链路和评测');
    await page.getByLabel('背调与分析笔记').fill('## 岗位侧重点\n内部平台与工程可靠性。');
    await page.getByRole('button', { name: '保存岗位资料' }).click();
    await page.getByRole('heading', { name: '岗位侧重点' }).waitFor();
    await page.getByRole('link', { name: '简历准备', exact: true }).click();
    await page.getByRole('heading', { name: '待提交简历' }).waitFor();
    assert.equal(await page.getByRole('button', { name: '保存岗位版本' }).count(), 0);
    await page.getByRole('link', { name: '制作或管理简历' }).click();
    await page.getByRole('checkbox').first().check();
    await page.getByLabel('选材理由').fill('用真实项目说明工具调用');
    await page.getByRole('button', { name: '保存岗位版本' }).click();
    await page.getByLabel('审阅人').waitFor();
    await page.getByRole('button', { name: '生成预览' }).click();
    await page.getByRole('link', { name: '查看结果' }).first().click();
    const preview = page.getByRole('link', { name: '打开预览' });
    await preview.waitFor();
    assert.equal((await page.request.get(new URL(await preview.getAttribute('href'), base).href)).status(), 200);
    await page.getByLabel('审阅人').fill('本人');
    await page.getByRole('button', { name: '确认审阅' }).click();
    await page.getByRole('button', { name: '导出 PDF' }).click();
    await page.getByRole('link', { name: '查看结果' }).first().click();
    const pdf = page.getByRole('link', { name: '打开 PDF' });
    await pdf.waitFor();
    const pdfResponse = await page.request.get(new URL(await pdf.getAttribute('href'), base).href);
    assert.equal((await pdfResponse.body()).subarray(0, 5).toString(), '%PDF-');
    await page.getByText('记录已发送的 PDF', { exact: true }).click();
    await page.getByLabel('实际发送时间').fill('2026-12-12T10:00');
    await page.getByLabel('发送渠道').fill('邮件');
    await page.getByRole('button', { name: '记录实际投递' }).click();
    await page.getByRole('link', { name: /· 邮件$/ }).waitFor();
    await page.getByRole('link', { name: '返回待提交简历' }).click();
    const choice = page.getByLabel('已有 PDF', { exact: true });
    const option = choice.locator('option').filter({ hasText: '导出的 中文简历' });
    await option.waitFor({ state: 'attached' });
    await choice.selectOption(await option.getAttribute('value'));
    await page.getByRole('button', { name: '设为待提交' }).click();
    const original = page.getByRole('link', { name: '打开原始 PDF' });
    await original.waitFor();
    const selectedPdf = await page.request.get(new URL(await original.getAttribute('href'), base).href);
    assert.deepEqual(await selectedPdf.body(), await pdfResponse.body());
    const firstPage = page.getByRole('img', { name: '待提交简历第 1 页' });
    await firstPage.waitFor();
    await page.waitForFunction(() => {
      const image = document.querySelector('.resume-pages img');
      return image?.complete && image.naturalWidth > 0;
    });

    await page.getByRole('link', { name: '面试准备', exact: true }).click();
    await page.getByText('编辑常见问题', { exact: true }).click();
    await page.getByLabel('常见问题与来源（Markdown）').fill([
      '### 1. 消息确认丢失时如何处理？', '', '给出跨进程的处理方式。', '',
      '**追问**　为什么会重投？', '', '**准备材料**　相关岗位面经。'
    ].join('\n'));
    await page.getByRole('button', { name: '保存常见问题' }).click();
    await page.locator('#role-questions .question-card summary').waitFor();
    await page.getByLabel('轮次名称', { exact: true }).fill('技术一面');
    await page.getByRole('button', { name: '添加轮次' }).click();
    const sent = page.getByLabel('当轮实际发出的简历');
    await sent.waitFor();
    const options = await sent.locator('option').allTextContents();
    const mailed = options.find(label => label.includes('邮件'));
    assert.ok(mailed);
    await sent.selectOption({ label: mailed.trim() });
    await page.getByLabel('准备笔记', { exact: true }).fill('练习定位工具超时');
    await page.getByRole('button', { name: '保存面试准备' }).click();
    await page.getByText('已保存', { exact: true }).waitFor();
    await page.getByRole('link', { name: '打开实际发出的简历' }).waitFor();
    await page.getByRole('heading', { name: '个人经历深挖' }).waitFor();
    assert.equal(await page.locator('#role-questions .question-card').count(), 1);
    await page.getByRole('link', { name: '面试反思', exact: true }).click();
    await page.getByLabel('本轮录音', { exact: true }).setInputFiles({
      name: 'round.wav', mimeType: 'audio/wav', buffer: recording()
    });
    await page.getByRole('button', { name: '导入录音' }).click();
    await page.getByRole('link', { name: '查看附件' }).click();
    await page.getByText('导入已有转写', { exact: true }).click();
    await page.getByLabel('关联录音', { exact: true }).selectOption({ label: 'round.wav' });
    await page.getByLabel('或粘贴转写').fill('[00:01.200] 怎样定位工具超时？');
    await page.getByRole('button', { name: '保存转写' }).click();
    await page.getByRole('button', { name: '0:01', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('audio')?.currentTime >= 1.15);
    await page.getByRole('button', { name: '引用片段' }).click();
    assert.equal(await page.getByLabel('开始（秒）').inputValue(), '1.2');
    await page.getByLabel('真实问法', { exact: true }).fill('怎样定位工具超时？');
    await page.getByLabel('当时的回答', { exact: true }).fill('只描述了调用链路');
    await page.getByLabel('下次练什么，怎样验证').fill('补充可验证的指标');
    await page.getByRole('button', { name: '添加复盘' }).click();
    await page.getByText('怎样定位工具超时？', { exact: true }).first().waitFor();
    await page.getByLabel('复练结果').fill('补上了两个指标');
    await page.getByRole('button', { name: '保存复盘' }).click();
    await page.getByText(/怎样定位工具超时？ · 已复练/).waitFor();

    await page.getByRole('link', { name: '全部档案' }).click();
    await page.getByLabel('公司', { exact: true }).fill('下一家公司');
    await page.getByLabel('岗位', { exact: true }).fill('后端工程师');
    await page.getByRole('button', { name: '创建档案' }).click();
    await page.getByRole('link', { name: '面试准备', exact: true }).click();
    await page.getByLabel('轮次名称').fill('项目面');
    await page.getByRole('button', { name: '添加轮次' }).click();
    await page.getByLabel('查找真实问答').fill('工具超时');
    await page.getByRole('button', { name: '查找', exact: true }).click();
    await page.getByRole('button', { name: '加入准备笔记' }).click();
    const notes = await page.getByLabel('准备笔记', { exact: true }).inputValue();
    assert.match(notes, /怎样定位工具超时/);
    assert.match(notes, /查看原始复盘/);
    await page.getByLabel('准备笔记', { exact: true }).fill([
      '## 先练', '', '### 1. 盘前对账怎么重跑？', '', '讲清业务唯一键。', '',
      '**追问**　补数时如何验证？', '', '**准备材料**　钱账票。', '', '**过关标准**　说明一条不变量。', '',
      '个人笔记仍显示在题卡之外。', '', '### 2. 怎么定位工具超时？', '', '讲清观测口径。', '',
      '**追问**　怎样复现？', '', '**准备材料**　工具链。', '', '## 我的练习', '', notes
    ].join('\n'));
    await page.getByRole('button', { name: '保存面试准备' }).click();
    const reading = page.locator('[data-preparation-reading]');
    const cards = reading.locator('.question-card');
    await cards.nth(1).waitFor();
    assert.equal(await cards.count(), 2);
    assert.equal(await cards.first().getAttribute('open'), '');
    assert.equal(await cards.nth(1).getAttribute('open'), null);
    assert.equal(await reading.locator(':scope > p').filter({ hasText: '个人笔记仍显示在题卡之外' }).count(), 1);
    await page.reload();
    await reading.locator('.question-card summary').nth(1).click();
    assert.equal(await cards.nth(1).getAttribute('open'), '');
    assert.equal(await page.locator('[data-preparation-editor]').getAttribute('open'), null);
    await page.getByText('编辑准备笔记', { exact: true }).click();
    assert.match(await page.getByLabel('准备笔记', { exact: true }).inputValue(), /查看原始复盘/);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.deepEqual(pageErrors, []);
    console.log('Interview browser: PDF and submission, timestamp playback, reflection, practice, and context passed');
  } finally {
    try { if (browser) await browser.close(); }
    finally {
      await app.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
