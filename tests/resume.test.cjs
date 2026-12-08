const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const nunjucks = require('nunjucks');
const env = nunjucks.configure('template', { autoescape: true });
const { publicPages: pages, publicViews } = require('../lib/public-resume.cjs');
const views = () => Object.fromEntries(publicViews().flatMap(({pages, templates, data}) =>
  pages.map((page, i) => [page, { template: templates[i], data }])));
function archiveSnapshot() {
  return fs.readdirSync('archive').sort().map(name => {
    const file = path.join('archive', name);
    return {
      name,
      sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
      mtimeNs: fs.statSync(file, { bigint: true }).mtimeNs
    };
  });
}
let archiveBeforeBuild;
let archiveAfterBuild;
test.before(() => {
  archiveBeforeBuild = archiveSnapshot();
  execFileSync(process.execPath, [require.resolve('gulp/bin/gulp.js'), 'build'], {
    env: { ...process.env, NODE_ENV: 'production' }, stdio: 'inherit'
  });
  archiveAfterBuild = archiveSnapshot();
});
test('test build does not create or overwrite resume archives', () => {
  assert.deepEqual(archiveAfterBuild, archiveBeforeBuild);
});
function load(page) { return views()[page].data; }
function projects(data) {
  return data.experience.flatMap(section => section.project || section.expert.flatMap(employer => employer.project));
}
function text(html) {
  return html.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&#39;|&#x27;/g, "'")
    .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
}
for (const page of pages) {
  test(page + ': all projects appear in built output', () => {
    const html = fs.readFileSync(path.join('dist', page), 'utf8');
    const headings = [...html.matchAll(/<h4\b[^>]*>([\s\S]*?)<\/h4>/g)].map(match => text(match[1]));
    for (const project of projects(load(page))) {
      assert.ok(headings.some(heading => heading.startsWith(project.name)), project.name + ' is missing');
    }
    const isTailored = ['index-en.html', 'print-en.html'].includes(page);
    assert.ok(html.includes('MCPAdvisor'));
    assert.equal(headings.filter(h => h.startsWith('WritingHelper')).length, isTailored ? 0 : 1);
    if (isTailored) {
      assert.match(html, /AI Application Engineer/);
      assert.match(html, /Settlement, Billing, and Supplier Invoicing|Money-Bill-Invoice/);
      assert.match(html, /\.\/index-en-general\.html/);
      assert.ok(html.includes('Last updated on: ' + load(page).update_time));
      assert.doesNotMatch(html, /200689017|Lynn Zhang|Apple-Resume-Workspace|jobs\.apple\.com/);
    }
    if (page.includes('-general')) {
      assert.match(html, /Agent Architect \/ Agent Application Lead/);
      assert.match(html, /\.\/print-en-general\.html\?autoprint=1/);
      assert.match(html, /\.\/index-en\.html[^>]*>AI Application Engineer/);
    }
    assert.ok(!html.includes('One-Page A4') && !html.includes('一页 A4'));
    assert.match(html, page.includes('-en') ? /<html lang="en">/ : /<html lang="zh-CN">/);
    if (page.includes('-en')) assert.ok(!/>\s*说明\s*<|>\s*源码\s*</.test(html));
  });
  test(page + ': section labels do not control project rendering', () => {
    const data = load(page);
    data.experience.forEach((section, i) => { section.section = 'Renamed section ' + i; });
    const html = env.render(views()[page].template, data);
    const headings = [...html.matchAll(/<h4\b[^>]*>([\s\S]*?)<\/h4>/g)].map(match => text(match[1]));
    for (const project of projects(data)) assert.ok(headings.some(heading => heading.startsWith(project.name)));
  });
  test(page + ': profile links work for bare and absolute URLs', () => {
    for (const prefix of ['', 'https://']) {
      const data = load(page);
      data.github = prefix + 'github.com/example';
      data.online = prefix + 'example.github.io/resume';
      data.blog.url = prefix + 'example.com';
      const html = env.render(views()[page].template, data);
      for (const href of ['https://github.com/example', 'https://example.github.io/resume', 'https://example.com']) {
        assert.ok(html.includes('href="' + href + '"'), href);
      }
      assert.ok(!html.includes('https://https://'));
    }
  });
}
test('print does not restore whole-page zoom or fixed-height clipping', () => {
  const script = fs.readFileSync('src/scripts/index.js', 'utf8');
  const styles = fs.readFileSync('src/styles/stylus/print.styl', 'utf8');
  assert.doesNotMatch(script + styles, /fit-a4|--a4-scale|fitPrintResumeToA4/);
  assert.doesNotMatch(styles, /overflow\s*:\s*hidden|height\s*:\s*297mm/);
  assert.match(styles, /font-size:\s*10\.5pt/);
  assert.match(styles, /break-after:\s*avoid/);
});
