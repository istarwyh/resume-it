const fs = require('node:fs');
const path = require('node:path');
const { catalog, invariant, resolve } = require('./resume.cjs');

const routes = {
  zh: ['index.html', 'print.html'],
  en: ['index-en.html', 'print-en.html'],
  general: ['index-en-general.html', 'print-en-general.html'],
};
const publicPages = Object.values(routes).flat();

function tailoredEnglish(base) {
  const profile = JSON.parse(fs.readFileSync(path.join(__dirname, '../profiles/en-ai-application.json'), 'utf8'));
  invariant(Object.keys(profile).sort().join(',') === 'overrides,projectIds,updatedOn',
    'A public profile may contain only display copy, project selection and update date');
  invariant(/^\d{4}\.\d{2}\.\d{2}$/.test(profile.updatedOn), 'Invalid public profile date');
  const overrides = Object.fromEntries(Object.entries(profile.overrides).map(([field, text]) => [
    field, { text, evidenceIds: [field.startsWith('project:') ? field.slice(8) : profile.projectIds[0]],
      reason: 'Editorial selection for the public English view' },
  ]));
  const view = resolve({
    schemaVersion: 1, id: 'public-en', targetId: 'public-en', locale: 'en', baseHash: base.hash,
    reason: 'Public English view', requirementMapping: [], projectIds: profile.projectIds, overrides,
  }, { reviewed: false });
  // For a public view only. Never load role targets, approvals, or private exports.
  delete view.private_preview;
  view.description = view.description.trim().replace(/^<p>(.*)<\/p>$/, '$1');
  return { ...view, update_time: profile.updatedOn, ga_id: base.data.ga_id,
    alternate_english: { href: './index-en-general.html', label: 'General English résumé' } };
}

function generalResume(data) {
  const experience = data.experience.map(section => {
    if (!section.expert) return section;
    const expert = section.expert.map(employer => {
      const quickCheck = employer.project.find(project => project.id === 'insurance-quick-check');
      const retrieval = employer.project.find(project => project.id === 'chatbot');
      if (!quickCheck || !retrieval) return employer;
      const project = employer.project.filter(item => item.id !== retrieval.id).map(item =>
        item === quickCheck ? { ...item, des: item.des + retrieval.des } : item);
      return { ...employer, project };
    });
    return { ...section, expert };
  });
  return { ...data, experience };
}

function publicViews() {
  const base = catalog('en');
  return [
    { pages: routes.zh, templates: routes.zh, data: generalResume(catalog('zh').data) },
    { pages: routes.en, templates: routes.en, data: tailoredEnglish(base) },
    { pages: routes.general, templates: routes.en, data: { ...generalResume(base.data),
      print_page: routes.general[1],
      alternate_english: { href: './index-en.html', label: 'AI Application Engineer résumé' },
    } },
  ];
}

module.exports = { publicViews, publicPages };
