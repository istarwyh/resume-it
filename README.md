resume-it
======

一个灵活的数据模板分离的在线简历生成器,效果：https://istarwyh.github.io/resume-it/

## 面试驱动进步

运行 `npm run interview` 打开本地面试工作台。每次接洽用一份档案串起简历准备、面试准备和面试反思。SQLite 保存笔记和转写，录音与 PDF 存在仓库外。见[使用说明](docs/interviews.md)和[技术方案](docs/tech/202612/interview-driven-growth.md)。

## 项目目录

| 位置 | 用途 |
| --- | --- |
| `data.yaml`、`data-en.yaml`、`data-sources.json` | 中英文简历资料和经历来源索引 |
| `profiles/`、`template/`、`src/` | 公开简历的选材配置、页面模板和资源 |
| `applications/` | 已选择公开的岗位、定制版本和 PDF |
| `archive/` | [历史简历资料及重复快照索引](archive/README.md) |
| `lib/`、`scripts/` | 简历渲染和岗位工作台代码 |
| `interview/`、`lib/interview/` | 面试工作台页面、本地服务和 SQLite 存储 |
| `examples/resume-workspace/`、`examples/interviews/` | 工作台的虚构 JSON 示例和空白面试档案模板 |
| `docs/`、`tests/` | 使用说明和回归检查 |

## 岗位简历与面试反馈

支持一个公开默认简历，以及每个岗位独立的简历版本。共用项目事实 ID，记录 JD 要求、选材和改写理由；导出 HTML/PDF，冻结每次实际投递的文件，并把面试反馈转为可审阅的修改提案。

详见 [简历工作台使用与设计](docs/resume-workspace.md)。`npm run resume -- help` 查看命令，`npm run demo` 在仓库外的 `RESUME_WORKSPACE` 创建两个虚构岗位示例。需要 Node.js 22+。

默认页面仍从 `data.yaml` / `data-en.yaml` 构建；岗位工作台可放在仓库内（例如 `applications/`）或仓库外；是否提交由使用者决定。构建不再自动生成日期档案，公开发布会校验产物清单。

原始经历资料以本人博客 [xiaohui.cool](https://xiaohui.cool) 为起点，双语 YAML 是人工整理的事实视图。`data-sources.json` 保存各项目的博文出处、已阅读版本和未核实范围；`catalog` / `inspect` 可查看。博客更新不会自动覆盖履历，详见工作台文档的来源更新流程。

## 智慧芽英文岗位版本

[岗位记录与使用说明](applications/README.md) · [主页同版式 PDF](applications/documents/Wang-Yihui-Patsnap-Agent-Systems-EN-Homepage.pdf) · [A4 PDF](applications/documents/Wang-Yihui-Patsnap-Agent-Systems-EN.pdf)

该版本独立于默认简历，共用模板与事实 ID；提交到仓库不代表已投递。

## 风格参考
[![FOSSA Status](https://app.fossa.io/api/projects/git%2Bgithub.com%2Fxiao555%2Fresume-it.svg?type=shield)](https://app.fossa.io/projects/git%2Bgithub.com%2Fxiao555%2Fresume-it?ref=badge_shield)

[@DIYgod](http://html.love/)

## Configuration

### 使用默认模板

这个默认模板是参考@[DIYgod](http://html.love/) 的，如果直接用的话只需要修改 `data.yaml` 里的数据即可。

1. YAML语法可以参考[这里](http://www.ruanyifeng.com/blog/2016/07/yaml.html)
2. 如果需要用到Markdown语法，请在字段开头加上 `!!md `，相应的前端模板要渲染md的话请加上safe过滤：`{{ example | safe}}`

### 使用自定义模板

#### 1. HTML
html部分在`template/index.html`，这一部分是页面body的内容，采用[Nunjucks](https://mozilla.github.io/nunjucks/)模板引擎，如果需要修改head，请前往`template/base.html`.

注：写模板的时候请在必要的地方用一下判断，有的地方可能没有数据。

#### 2. CSS

css部分在`src/styles/stylus`, 默认用stylus写。

注：
1. 已经加载了font-awesome，可以直接用
2. 加载了autoprefixer插件自动补全前缀

#### 3. 其他文件

本项目使用gulp打包，如果要添加其他文件的话需要写一下配置文件`gulpfile.js`, 暂时没有提供打包其他文件的task

## Usage

### 安装依赖

```javascript
npm i
```

### Dev

```javascript
npm start
```
自动打开浏览器访问：`http://localhost:3000/`。 Browsersync 带热重载功能。

打印版: 首页最下面有个打印版链接 或者 访问 `http://localhost:3000/print.html`，直接打印即可，注意勾选背景图片

### Publish

1. 在`publish.ts` 里配好repo地址

2. 运行
```javascript
npm run publish
```
这样会重新构建默认简历、验证公开文件清单，然后**强制**提交到 `gh-pages` 分支。工作台不会自动加入 GitHub Pages 发布。

3. 使用github的Pages 功能发布GitHub Pages静态页面
(借助`Deploy to GitHub Pages` extension 可直接发布静态页面)

## TODO

1. 多模板
2. 在线编辑+发布+导出
3. 增加对于技术栈标记Tag的功能

## 更新日志

2022.05.05

相比原项目,更改后的项目更适合社招同学.

2017.6.18
  调整结构，采用 Gulp 打包，public 用 `simple-git`, 不用shell脚本了

## LICENSE

MIT

[![FOSSA Status](https://app.fossa.io/api/projects/git%2Bgithub.com%2Fxiao555%2Fresume-it.svg?type=large)](https://app.fossa.io/projects/git%2Bgithub.com%2Fxiao555%2Fresume-it?ref=badge_large)
