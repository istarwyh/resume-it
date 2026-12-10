# Patsnap: Lead Engineer, AI Agent Systems

English role-specific resume based on the December 8, 2026 English profile and the shared resume data.

- [Homepage layout PDF](documents/Wang-Yihui-Patsnap-Agent-Systems-EN-Homepage.pdf): one custom-size page with the portrait from the current public resume, green sidebar and project timeline.
- [A4 PDF](documents/Wang-Yihui-Patsnap-Agent-Systems-EN.pdf): two pages using the existing print template.
- [Target](targets/patsnap-lead-agent-systems.json)
- [English variant](variants/patsnap-lead-agent-systems-en.json)

The variant uses existing project IDs and records where the resume supports each JD requirement. The December update includes Insurance Quick Check's 8M monthly active users, Da Bao Super Harness's technical leadership and operating metrics, and the 100+ services exposed through MCP. The PDFs are local previews and `review` remains null pending the owner's fact check.

From the repository root:

```bash
npm install
export RESUME_WORKSPACE="$PWD/applications"
npm run resume -- init
npm run resume -- inspect patsnap-lead-agent-systems-en
# After personally checking the facts:
npm run resume -- review patsnap-lead-agent-systems-en --reviewer "your name"
npm run resume -- build patsnap-lead-agent-systems-en --pdf
```

`build --pdf` writes an A4 PDF to a new export directory. The homepage PDF is rendered separately from the English screen template, with the current public portrait copied into the local render assets. Git ignores generated exports, submission histories, feedback and decisions. GitHub Pages builds the default resume independently.
