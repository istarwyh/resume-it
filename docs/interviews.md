# 面试驱动进步

每次接洽建一份面试档案。按轮次保留当时的准备、真实问答和下一次练习目标。

## 启动本地工作台

使用 Node.js 22.13 或更高版本。在仓库根目录执行以下命令，再打开[本地工作台](http://127.0.0.1:4317/)。

```sh
npm install
PLAYWRIGHT_SKIP_BROWSER_GC=1 npx playwright install chromium
npm run interview
```

PDF 导出使用 Playwright Chromium。已有 PDF 可直接导入，当轮可以关联该 PDF 或实际发送后创建的投递快照。录音转写使用本机的 FFmpeg 和 `whisper-cli`。默认从 `~/.local/share/resume-it/models/ggml-tiny.bin` 读取多语言模型，也可用 `INTERVIEW_WHISPER_MODEL` 指定另一个本地模型的绝对路径。[模型说明](https://github.com/ggml-org/whisper.cpp/tree/master/models)

SQLite、附件和新建的岗位工作台保存在 `~/.local/share/resume-it/interviews/`。用 `INTERVIEW_HOME` 可指定另一个仓库外的目录。已有的简历工作台通过 `RESUME_WORKSPACE` 以 `existing` 别名关联，多个工作台可通过 `INTERVIEW_RESUME_WORKSPACES` 配置为别名到绝对路径的 JSON 对象。备份时先停服，再复制数据目录和所引用的外部工作台。

## 导入旧档案

在首页选择「导入旧 Markdown」，上传按[空白模板](../examples/interviews/dossier.md)写好的文件。导入保留原文，并识别已有的准备与反思段落。旧录音或 PDF 可在对应档案或轮次中另行导入。档案页可以导出为 Markdown。

## 旧版手工文件布局

此前手工记录的档案可以沿用下面的布局。该目录中的 Markdown 文件可按需导入网页。

```text
~/.local/share/resume-it/interviews/
└── YYYY-MM-DD-company-role/
    ├── dossier.md
    └── rounds/
        └── YYYY-MM-DD-technical-1/
            ├── recording.m4a
            └── transcript.md
```

在仓库根目录运行以下命令。把目录名换成实际的接洽日期、公司和岗位。

```sh
interview_case="$HOME/.local/share/resume-it/interviews/YYYY-MM-DD-company-role"
mkdir -p -m 700 "$interview_case"
if [ ! -e "$interview_case/dossier.md" ]; then
    cp -n examples/interviews/dossier.md "$interview_case/dossier.md"
fi
```

用链接引用已有的 JD、项目材料和岗位简历。有投递快照时，链接其中实际发出的 PDF。手头的 JD、简历或反馈如果只有一份原件，可以与 `dossier.md` 放在同一目录下。

## 使用档案

有新一轮时，在同一份档案中追加模板里的「日期 · 轮次」一节。

1. **简历准备。** 对照 JD 和招聘方补充的信息，记下最相关的项目和选材理由。发送简历后附上实际发出的版本。
2. **面试准备。** 每轮挑几道值得练的问题，写明可以用哪个真实案例，以及自己还讲不清的一点。相似岗位有档案时，带上相关的真实问法和未完成的练习。
3. **面试反思。** 选出值得回看的问答，写下当时怎么答、哪些回答可以复用、下一次具体练什么。把招聘方的反馈和自己的判断各自记下。

有录音时，保留原文件，另存一份带时间戳的转写。把档案里的关键问答和结论标到对应的 `mm:ss` 或时间范围，方便回听。不确定的说话人或听不清的内容可以直接在转写里标注。只有面后速记时，在档案里注明来源即可。
