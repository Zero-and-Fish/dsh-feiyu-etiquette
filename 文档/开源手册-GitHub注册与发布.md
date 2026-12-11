# 开源手册：GitHub 注册与「肥鱼社交礼仪」DSH 插件发布

> 写给零点本人看的操作手册。目标：把「肥鱼社交礼仪」写成独立 DSH 插件，以 MIT 许可开源到 GitHub，并可选发布到 npm。
> 本机环境（实测）：Windows、DSH 0.2.2-rc.1、Node v24.19.0、npm 11.17.0、git 2.56.0、OpenSSH 9.5p2、PowerShell 7.6.10；**未安装 `gh`**。
> 事实标注：**【官方】= 官方文档原文；【实测】= 本机/本仓库实测；【社区】= 社区通行说法；【推断】= 肥鱼推断。**
> 来源访问日期：2026-12-10（除另行标注）。

---

## 0. 一页速览

| 事项 | 结论 | 依据 |
|---|---|---|
| GitHub 注册要什么 | 一个能收验证邮件的邮箱；注册时**必须验证邮箱**；支持 Google/Apple 社交登录 | 【官方】docs.github.com/…/creating-an-account-on-github |
| 2FA 是否强制 | **发布 Release、发布 npm 包的人会被选中强制 2FA**：45 天内启用 + 7 天宽限，逾期无法登录；SSO 不免除 | 【官方】about-mandatory-two-factor-authentication |
| 仓库单文件上限 | 硬上限 **100 MiB**；超过 50 MiB 警告；网页上传 25 MiB | 【官方】github/docs 变量文件（见 §3.1） |
| Release 附件上限 | 每个文件 **< 2 GB**；单个 Release 最多 **1000 个附件**；总量与带宽不限 | 【官方】about-releases 原文 |
| 1.1 GB 模型怎么办 | **1.1 GB < 2 GB，直接放 Release 附件即可**；也可放 HuggingFace（免费公开仓库）或网盘 | 【官方】+【推断】 |
| npm 发布 | `npm login` → `npm publish --access public`；**发布必须 2FA（或绕不过去的 token 不行）** | 【官方】npm 2FA 文档 |
| DSH 插件怎么被安装 | 用户的 DSH 用 `dsh plugin add <包名>`（内部转发 pnpm）；**目前没有官方市场**，只有第三方索引机制 | 【官方】DSH `docs/user/develop/basic/publish.zh.md` + 索引格式说明 |
| 本机的坑 | 新增 bundle 走宿主通道不用重启，手工改 profile 清单要重启；`npm pack` 不跑构建链，构建产物必须进 `files` | 【实测】记忆 L7/L76/L184 |

---

## 1. GitHub 账号注册（2026-12 现状）

### 1.1 准备材料（【官方】）

- 一个能收信的邮箱（Gmail / Outlook / QQ 邮箱都行，用你常看的那个）。
- 用户名（username）：全小写英文、数字、连字符最稳。**GitHub 用户名先到先得、不回收**；官方建议「加数字、连字符或换拼写」来避开重名；**禁止抢注（name squatting）**，长期不用可能被改名。
  - 【官方】https://docs.github.com/en/site-policy/other-site-policies/github-username-policy
  - 字符长度与允许字符以注册页输入框实时提示为准（注册页会当场校验）。
- 手机号：**注册本身不强制手机号**；强制 2FA 时推荐用 TOTP（Authenticator 类 App），手机号只作为可选备份方式（SMS 在部分国家/运营商不可靠）。

### 1.2 注册步骤（界面路径）

1. 打开 `https://github.com/signup`。
2. 填邮箱 → 设密码（长度与复杂度按注册页实时提示）→ 填用户名 → 完成人机验证。
3. 收邮件，点验证链接。**不验证邮箱，账号功能受限。**
4. 登录后进 `Settings`（右上角头像）→ `Password and authentication`，先记下「恢复代码（recovery codes）」。

> 【官方】注册流程原文：https://docs.github.com/en/account-and-profile/how-tos/account-management/creating-an-account-on-github
> 【官方】2FA 方法：https://docs.github.com/en/authentication/securing-your-account-with-two-factor-authentication-2fa/configuring-two-factor-authentication

### 1.3 2FA（两步验证）到底强不强制

【官方】原文要点（2026-12-10 抓取）：

- **触发条件**：你在 GitHub 上做过「贡献者行为」就会被选中强制 2FA。原文列举包括：
  - 为他人发布 app 或 action；
  - **为自己的仓库创建 Release（release）**；
  - 给高重要性仓库（如 OpenSSF 跟踪的项目）贡献；
  - 是高重要性仓库的管理员/贡献者；
  - 是组织所有者；
  - **是发布过包的仓库的管理员/贡献者**；
  - 是企业管理员。
- **时限**：45 天设置期 + 7 天宽限期；都过了还没开 2FA，就**无法访问 GitHub**，直到开启。
- **SSO 不免除**：即使公司/组织用 SSO + 2FA，个人账号仍要自己开。
- 方法：TOTP App（推荐）、安全密钥（security key）、SMS；开启后务必保存恢复代码。

> 来源：https://docs.github.com/en/authentication/securing-your-account-with-two-factor-authentication-2fa/about-mandatory-two-factor-authentication

**给你的建议**：注册完第一件事就开 TOTP 2FA，不要等 GitHub 选中你、再被 45 天倒计时逼着开。发布 Release 和 npm 包是必然触发项。

### 1.4 中国网络访问注意

> 【社区/推断】以下是社区经验与肥鱼推断，GitHub 官方不会写这些。

- GitHub 网页偶尔打不开、图片加载慢是常见现象；**git push/pull 走 HTTPS 或 SSH 都可能间歇性失败**。
- 判断是不是「加速器/代理改了 hosts」：在 PowerShell 里跑
  ```powershell
  node -e "require('dns').lookup('github.com',{all:true},(e,a)=>console.log(e||a))"
  ```
  解析到公网 IP 才正常。若解析到 `127.0.0.1`，先关掉 Watt Toolkit（Steam++）之类的加速再试。
  - 【实测】记忆 L39：Watt 加速开着时会写 hosts `127.0.0.1 api.github.com`。
- 【实测】本机 2026-12-10：`api.github.com`、`raw.githubusercontent.com`、`docs.github.com` 的文档抓取正常；`registry.npmjs.org` 下载大包曾只有约 120 KB/s（记忆 L89）。
- npm 下载慢时可用镜像 `https://registry.npmmirror.com`，但**发布（publish）不能走镜像**，必须登录 `registry.npmjs.org`。
- HuggingFace 国内直连不稳定（【实测】记忆 L39：2026-10 记录不可达）；上传/下载大模型前先测。

### 1.5 SSH key 配置（用于 git push）

界面路径：`Settings` → `SSH and GPG keys` → `New SSH key`。

命令（PowerShell 或 Git Bash 均可）：

```powershell
ssh-keygen -t ed25519 -C "你的GitHub邮箱"
# 一路回车；密钥在 C:\Users\18025\.ssh\id_ed25519 与 id_ed25519.pub
Get-Content $env:USERPROFILE\.ssh\id_ed25519.pub
# 把整行复制到 GitHub 的 New SSH key 页面
ssh -T git@github.com
# 首次会问 yes，成功提示 Hi <用户名>!
```

> 【官方】https://docs.github.com/en/authentication/connecting-to-github-with-ssh/generating-a-new-ssh-key-and-adding-it-to-the-ssh-agent
> 注意：DSA 密钥 2022-03-15 起不再支持；新生成的 RSA 必须用 SHA-2 签名。

### 1.6 `gh` 命令行（可选，但很省事）

本机**未安装** `gh`（实测 `gh: command not found`）。要用就装：

```powershell
winget install --id GitHub.cli
# 装完重开终端
gh auth login
# 依次选：GitHub.com → SSH（或 HTTPS）→ 用浏览器登录 → 粘贴一次性代码
gh auth status
```

也可以手工创建 Token（不装 gh 时）：`Settings` → `Developer settings` → `Personal access tokens` → `Tokens (classic)` 或 Fine-grained token，勾 `repo` + `workflow`。**Token 只显示一次，存进密码管理器，不要写进仓库。**

> 【官方】gh 手册：https://cli.github.com/manual/gh_auth_login

---

## 2. 建仓库（Repository）

### 2.1 网页创建 + 本地首推

1. 登录后点右上角 `+` → `New repository`。
2. 填写：
   - `Repository name`：`dsh-feiyu-etiquette`（全小写、连字符）。
   - `Description`：一句话，如「DSH 插件：肥鱼社交礼仪」。
   - 选 `Public`，**不要勾** `Add a README file`（本地已有就推上去；没有也行，GitHub 会自动生成）。
   - `Add .gitignore` / `Choose a license` 可以先不选，因为要用自己写的。
3. 点 `Create repository`。

本地命令（在 `C:\Users\18025\Desktop\肥鱼重工\_work\feiyu-etiquette` 下）：

```powershell
cd "C:\Users\18025\Desktop\肥鱼重工\_work\feiyu-etiquette"
git init
git add .
git commit -m "初始化：肥鱼社交礼仪 DSH 插件"
git branch -M main
git remote add origin git@github.com:<你的用户名>/dsh-feiyu-etiquette.git
git push -u origin main
```

> 如果 SSH 没配好，可临时用 HTTPS：`git remote set-url origin https://github.com/<用户名>/dsh-feiyu-etiquette.git`，push 时用 Token 当密码。

### 2.2 README 一页式结构（直接抄）

```markdown
# dsh-feiyu-etiquette（肥鱼社交礼仪）

一句话：给 DSH 智能体加上「中文社交礼仪」行为准则的插件。

## 安装

```sh
dsh plugin add dsh-feiyu-etiquette
# 或从 GitHub（需自行构建）：
# dsh plugin add git+https://github.com/<用户名>/dsh-feiyu-etiquette.git
```

要求：DSH ≥ 0.2.0（见 package.json 的 `engines.dsh`）。

## 设置

在 `~/.dsh/cordis.yml` 或 profile 的 `cordis.patch.yml` 中启用……（写清楚插件配置项）。

## 示例

```text
用户：帮我把这句话发到群里。
智能体（启用插件后）：……
```

## 许可

MIT。见 [LICENSE](./LICENSE)。
```

要点（【官方】DSH 发布文档要求）：

- 插件名 + 一句话 + **安装命令必须能直接复制**。
- 写清 `engines.dsh` 版本要求；版本不满足时 DSH 会拒绝安装。
- 设置项写「字段名 / 默认值 / 作用」，不要写「大概在设置里」。
- 示例给「用户输入 → 期望行为」，便于验收。
- 许可单独一节，指向 LICENSE 文件。

### 2.3 LICENSE（MIT）

MIT 全文要点（【官方】OSI 原文）：

- 允许：使用、复制、修改、合并、发布、分发、再许可、出售。
- 要求：**保留版权声明与许可声明**（复制到副本/实质部分里）。
- 免责：软件「按原样」提供，**不提供任何担保**；作者不对任何索赔/损害负责。

放法：仓库根目录建 `LICENSE`，第一行版权年与名字：

```text
MIT License

Copyright (c) 2026 零点重工

Permission is hereby granted, free of charge, to any person obtaining a copy
...
```

> 直接复制官方模板最稳：https://opensource.org/license/mit （【官方】）
> GitHub 也能在仓库里一键加：仓库首页 `Add file` → `Create new file`，文件名输 `LICENSE`，会弹出模板选择器。

### 2.4 `.gitignore`（模型、DSH_HOME 数据、密钥）

```gitignore
# 依赖与构建
node_modules/
dist/
*.tsbuildinfo

# 模型文件（1.1 GB 那个，绝不进 git）
models/
*.gguf
*.bin
*.safetensors
*.pt
*.onnx

# 本地 DSH 数据（DSH_HOME，默认 C:\Users\<你>\.dsh）
.dsh/
*.log

# 密钥与凭据
.env
.env.*
*.pem
*.key
*.p12
cookies*
cookie*.json
secrets.json

# 系统垃圾（个人路径不靠 .gitignore，靠 §6.2 的 grep 自查）
.DS_Store
Thumbs.db
__pycache__/
.venv/
```

> 注意：`.gitignore` 只是「以后不跟踪」，**已经提交过的文件不会被删掉**；误提交要清历史（见 §6.3）。

### 2.5 一次推送

```powershell
git add -A
git commit -m "docs: README/ LICENSE/ .gitignore"
git push
```

---

## 3. 发布 Release 与 1.1 GB 模型分发

### 3.1 大小限制（先记住这张表）

| 限制项 | 数值 | 说明 |
|---|---|---|
| 仓库内单个文件 | **100 MiB** 硬上限 | 超过 50 MiB 给警告；网页上传 25 MiB | 
| Release 单个附件 | **2 GB 以下** | 官方原文「每个文件必须小于 max_file_size」 |
| 单个 Release 附件数量 | **变量 `release_asset_limit`（当前为 1000 个）** | 官方原文 |
| Release 总大小 / 下载带宽 | **不限** | 官方原文 |

> 【官方】GitHub docs 变量文件：`warning_size: 50 MiB`、`max_github_size: 100 MiB`、`max_github_browser_size: 25 MiB`（https://github.com/github/docs/blob/main/data/variables/large_files.yml）
> 【官方】Release 原文：https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases
> 说明：2 GB 在官方文档里以变量 `max_file_size` 渲染；社区与 GitHub 历史公告一致引用 2 GB。以你上传时页面的报错为准。

**结论：1.1 GB 的模型文件本身就能放进 Release 附件（< 2 GB），不需要分卷。** 分卷只是备选（见 §3.4）。

### 3.2 打 tag + 建 Release（网页）

1. 本地先确认代码已推送。
2. 打 tag 并推送：
   ```powershell
   git tag -a v0.1.0 -m "首个可安装版本"
   git push origin v0.1.0
   ```
3. 网页：仓库首页右侧 `Releases` → `Draft a new release`。
4. `Choose a tag` 选 `v0.1.0`；标题写 `v0.1.0`；说明写「新增 / 变更 / 修复」。
5. 附件区拖入 `dsh-feiyu-etiquette-0.1.0.tgz`（`pnpm pack` 产物）和模型文件（如放这里）。
6. 点 `Publish release`。

### 3.3 用 `gh` 发 Release（可选）

```powershell
gh release create v0.1.0 .\dsh-feiyu-etiquette-0.1.0.tgz `
  --title "v0.1.0" --notes-file .\文档\发版说明-v0.1.0.md
```

> 【官方】gh release create：https://cli.github.com/manual/gh_release_create

### 3.4 1.1 GB 模型的三条分发路

| 方案 | 做法 | 优点 | 注意 |
|---|---|---|---|
| **A. Release 附件（首选）** | 直接把模型文件拖进 Release 附件 | 最简单；1.1 GB < 2 GB 合法；下载带宽不限 | 国内下载速度一般；文件更新要发新 Release |
| **B. HuggingFace** | 新建 Model 仓库 → 网页上传或 git LFS 推送 | 模型托管正规；有版本、下载统计；免费公开仓库「尽力而为」存储 | 国内直连不稳定 |
| **C. 网盘 + README 链接** | 阿里云盘/百度网盘分享，README 写提取码 | 国内下载快 | 可能失效；无版本管理；不推荐做唯一渠道 |
| **D. Release 分卷 zip（备选）** | 7-Zip 分卷（每卷 < 2 GB）或 `split` | 超过 2 GB 时唯一能放 Release 的办法 | 用户要手动合并；1.1 GB 用不上 |

**方案 B 步骤（HuggingFace，【官方】）**：

1. 注册 https://huggingface.co/join。
2. 右上角 `New` → `Model`，填名字（如 `feiyu-etiquette-model`），选 Public。
3. 网页 `Files` → `Add file` → `Upload files`，拖入模型；或本机用 git：
   ```powershell
   git lfs install
   git clone https://huggingface.co/<你的用户名>/feiyu-etiquette-model
   copy "D:\模型路径\model.bin" .\feiyu-etiquette-model\
   cd .\feiyu-etiquette-model
   git add .
   git commit -m "add model"
   git push
   ```
4. README（Model Card）里写清用途与来源。

> 【官方】HuggingFace 存储限制：公开仓库免费「best-effort」，私有仓库 100 GB（https://huggingface.co/docs/hub/storage-limits）
> 【官方】模型上传：https://huggingface.co/docs/hub/models-uploading

**方案 D 命令（真要分卷时）**：

```powershell
# 7-Zip 分卷，每卷 1900 MB（确保小于 2 GB）
7z a -v1900m feiyu-model.7z .\model.bin
# 用户下载全部 .7z.001/.002/... 后右键解压即可
```

> 【推断】分卷阈值取 1900 MB 留余量，避免踩 2 GB 边界。

---

## 4. npm 发布 DSH 插件

### 4.1 `package.json` 必备字段（模板）

```json
{
  "name": "dsh-feiyu-etiquette",
  "version": "0.1.0",
  "description": "DSH 插件：肥鱼社交礼仪",
  "type": "module",
  "main": "./index.js",
  "exports": {
    ".": "./index.js",
    "./package.json": "./package.json"
  },
  "files": [
    "index.js",
    "cordis.patch.yml",
    "README.md",
    "LICENSE"
  ],
  "dsh": {
    "bundle": {
      "patch": "./cordis.patch.yml"
    },
    "client": {
      "platform": "web",
      "inject": ["@deepseek-ai/dsh-client-runtime"]
    }
  },
  "engines": {
    "dsh": ">=0.2.0 <0.3.0"
  },
  "peerDependencies": {
    "@deepseek-ai/dsh": ">=0.2.0 <0.3.0"
  },
  "publishConfig": {
    "access": "public",
    "registry": "https://registry.npmjs.org/"
  },
  "license": "MIT",
  "repository": {
    "type": "git",
    "url": "https://github.com/<用户名>/dsh-feiyu-etiquette.git"
  },
  "keywords": ["dsh", "dsh-plugin", "etiquette"]
}
```

逐项说明（【官方】DSH 发布文档 + npm 文档）：

- `dsh.bundle.patch`：**核心**。指向 patch 文件（`cordis.patch.yml`），DSH 靠它识别这是「组合包（bundle）」并激活层。没有这个字段的包仍可安装，但只当普通依赖，**不会激活任何层**（DSH 会打印警告）。
- `dsh.client`：如果你的插件有 Web 前端（设置页等）才需要；纯后端插件可省略。
- `engines.dsh`：SemVer 范围。安装与 profile 启动都会校验，不满足直接拒绝；没有 `engines.dsh` 时退而检查 `@deepseek-ai/dsh*` 的 peer 依赖范围。
- `files`：发布白名单。**构建产物必须真的存在且列进来**；漏 `cordis.patch.yml` 或 `index.js` 会导致用户装完不生效。
- `publishConfig.access: "public"`：作用域包（`@scope/name`）默认私有、需付费；公开必须显式写 `public` 或命令行带 `--access public`。
- `publishConfig.registry`：固定发布到官方源 `https://registry.npmjs.org/`，防止本机配了 npmmirror 镜像时发布到错误地址（先例仓库就是这么写的，见附 A）。
- `engines.node`：DSH 插件运行在 Node 上，建议写 `">=22"`。
- `peerDependencies`：与宿主共享实例的 DSH 包，必须同时出现在 `peerDependencies` 与 `devDependencies`。

> 【官方】DSH 打包与安装：https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.zh.md
> 【官方】npm package.json：https://docs.npmjs.com/cli/v11/configuring-npm/package-json

### 4.2 包名冲突与 scope

- 先查是否已被占用：
  ```powershell
  npm view dsh-feiyu-etiquette version
  # 返回 404 / E404 才是可用
  ```
- 被占用就加 scope（例如 `@zero-feiyu/dsh-feiyu-etiquette`），scope 要在你的 npm 账号下先有（发布时自动归属）。
- npm 包名规则（【官方】）：全小写、URL 安全字符、不能以点或下划线开头、长度不超过 214 字符；scope 以 `@` 开头后跟 `/`。
- **name + version 一旦发布不可复用**；升级必须改 `version`。

> 【官方】scope：https://docs.npmjs.com/cli/v11/using-npm/scope

### 4.3 `npm login` 与 2FA

```powershell
npm login
# 浏览器打开 npmjs.com 登录授权；或按提示输入用户名/密码/OTP
npm whoami
```

【官方】npm 2FA 现状（2026-12-10 抓取）：

- 发布包（`npm publish`）**必须**启用 2FA，或使用可绕过 2FA 的细粒度 token（bypass-2FA token）。
- 安全方式：`npm profile enable-2fa auth-and-writes`（写操作 + 登录都要 2FA）。
- 2026-08 起，修改账号身份/治理设置等动作**不再接受** bypass-2FA token。

> 来源：npm 官方文档 `about-two-factor-authentication`（https://docs.npmjs.com/about-two-factor-authentication）与 `requiring-2fa-for-package-publishing-and-settings-modification`

### 4.4 构建 → 打包 → 发布

```powershell
# 1) 构建（如果你有 TypeScript/打包步骤）
pnpm build

# 2) 检查将发布的内容（这一步是 L184 的教训：pack 不跑构建链）
pnpm pack --dry-run
# 确认列表里有 index.js / cordis.patch.yml / README.md / LICENSE，且没有 node_modules、模型、.env

# 3) 发布（pnpm publish 会按 publishConfig 处理，且默认带构建）
pnpm publish --access public
# 或 npm publish --access public
```

【实测】记忆 L184：`npm pack` 会跳过部分构建链——发布包里的东西以 `files` 白名单 + 磁盘上真实存在的产物为准。**先构建、再 dry-run、再发布**，不要反过来。

### 4.5 发布后验证

```powershell
npm view dsh-feiyu-etiquette version dist.tarball
npm view @scope/name --json | Select-String "version"
```

然后在 DSH 里安装（见 §5.1）：

```powershell
dsh plugin --profile web add dsh-feiyu-etiquette
dsh --profile web --dump-config | Select-String "dsh-feiyu-etiquette"
```

**更稳的分发方式：Release 的 tgz 直链。** 先例仓库把「Release 附件直链」列为首选安装方式——不依赖 npm、不需要 git、也不会被 pnpm 10 的构建脚本拦截：

```powershell
dsh plugin --profile web add https://github.com/<用户名>/dsh-feiyu-etiquette/releases/download/v0.1.0/dsh-feiyu-etiquette-0.1.0.tgz
```

所以 README 的「安装」一节建议同时给出三条：npm 包名、Release tgz 直链、git 方式（并注明 git 方式在 pnpm 10 上可能拦构建脚本）。

### 4.6 常见坑

| 现象 | 原因 | 处理 |
|---|---|---|
| `E403` / `E402` 权限不足 | 名字被占 / scope 不属于你 / 没带 `--access public` | 改名或改 scope；命令带 `--access public` |
| `EOTP` / 提示输入一次性密码 | 账号开了 2FA | 输入 Authenticator 的 6 位码；或用 bypass-2FA token（发布专用） |
| 发布成功但装完不生效 | 漏了 `dsh.bundle.patch` 或 patch 文件没进 `files` | 补字段、补白名单，改 version 重发 |
| 装的时候报版本不满足 | `engines.dsh` 范围与用户 DSH 不符 | 放宽范围或说明最低版本 |

---

## 5. DSH 插件上架 / 安装须知

### 5.1 本机 DSH 0.2.2-rc.1 的安装通道（【实测】）

| 通道 | 做法 | 特点 |
|---|---|---|
| 命令行 | `dsh plugin --profile web add <包名或路径>` | 转发给 pnpm；会写依赖与 bundles |
| 本地链接 | `dsh plugin --profile web add ./vendor/dsh-xxx` | 开发期用；link 保留自己的 node_modules |
| 插件管理器 | `plugin_manager` 工具 `action:"install_bundle"`、`target:"link:vendor/xxx"` | **走宿主通道，热加载，不用重启** |
| 手工改清单 | 改 `profiles/web/package.json` 的 `dsh.profile.bundles` | **必须重启 DSH 才生效**（记忆 L76） |

验证是否真的在跑：**不要看 `--dump-config` 就下结论**（它另起进程重读清单）——要打插件自己的 HTTP 路由（404 → 200 才算数）。

> 【实测】记忆 L7 / L76 / L12：新增 bundle 走 `plugin_manager` 不用重启；手工改 profile 清单要重启；改插件 JS 也要重启。

### 5.2 官方市场现状（重要）

【官方】DSH 文档（`docs/user/guide/plugin-market.zh.md`，2026-10 更新）写明：

- DSH 目前**只能从用户已知的 spec 安装**（npm 包名、Git URL、tarball、本地路径），**没有官方市场**，以后可能会增加。
- 因此市场机制支持第三方索引：一份 JSON 索引，列出插件元数据、版本、来源。
- 索引来源两种：`{"type":"npm","registry"?:url}` 或 `{"type":"git","url":https地址,"commit":40位SHA,"path"?:目录}`。
- DSH 安装 npm 版本用 `name@version`；Git 版本用 `git+<url>.git#<commit>`。

**对你的含义**：插件发到 npm 之后，用户靠 `dsh plugin add <包名>` 安装；「上架商城」目前不是一条官方通道，最多是自己托管一份索引 JSON（GitHub Pages）供第三方市场读取。

> 【实测】本机 `@deepseek-ai/dsh` 安装包内**没有独立 docs 目录**（只有 `README` 与 `lib`）；插件相关说明在子包 README（`dsh-plugin-market`、`dsh-plugin-market-index`）与源码里。本手册的 DSH 部分来自：本机子包 README + 校验器源码（实测）+ 官方仓库 `docs/user/` 同版本源文档。

### 5.3 索引预检规则（任务里说的「商城预检正则坑」）

【实测】本机 `dsh-plugin-market-index` 校验器源码（`lib/index.js`）的硬规则——写索引/改插件清单时逐条过：

| 校验项 | 规则 |
|---|---|
| URL | 必须是绝对 URL；`git` 来源必须 `https:`；**不能带 `?` 查询或 `#` 片段**（icon 例外，icon 要求 png/svg） |
| Git URL | 必须是 https、规范化、**至少两段路径**（`/owner/repo`）；不能是 `.tgz`/`.tar.gz` |
| commit | 必须是 **40 位小写十六进制** SHA |
| 子目录 `path` | 每段只允许字母、数字、`.` `_` `@` `+` `-`；不能出现 `.` 或 `..` |
| 排序值 `sortKeys` | 必须是有限数字；`null` 表示缺失 |
| 本地化文本 | 必须以小写语言 id 为键，且**必须包含 `en`** |
| 分类/标签 id | 不能为空字符串；同一标签集合内不能重复 |
| `version` | 精确 SemVer，插件内唯一 |
| `publishTimestamp` | Unix 秒 |
| `engines.dsh` | 合法 SemVer 范围；不能是 `workspace:` |

> 来源：本机 `@deepseek-ai/dsh-plugin-market-index/lib/index.js`（2026-12-10 读取）；格式设计说明：https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/notes/implemented/feature/2026-10-02-plugin-market-index-format.zh.md

### 5.4 两个记忆点澄清

任务里提到的「记忆 L55 / L184」：记忆库中——

- **L55** 是「装 DSH 插件（尤其 `link:` 目录）的三个坑」；**L184** 才是「npm pack 跳过构建链、发布包里 lib/sourcemap 白名单」。**没有单独一条「商城预检正则」的记忆条目**；对应事实来源是 §5.3 的校验器源码（本次实测读取）。
- **L226**：记忆库里是 B 站门禁判据相关；如果你指的是「发布 DSH 插件」相关的旧记录，请以本手册 §4/§5 为准。

---

## 6. 隐私与安全 checklist

### 6.1 绝不能提交的东西

- **密钥/Token**：`sk-*`、`ghp_*`、`gho_*`、`npm_*`、私钥文件（`*.pem`、`*.key`）。
- **Cookie / 登录态**：`cookies*.txt`、浏览器导出的 JSON。
- **模型文件**：1.1 GB 那个；以及任何权重/缓存。
- **个人路径**：`C:\Users\18025\…`、学号、真实姓名、手机号（【实测】记忆 A33：真名与学号不外泄）。
- **DSH_HOME 数据**：`~/.dsh` 下的会话、profile、日志、配置。
- **第三方版权内容**：从别处复制的代码/提示词，没授权不能带 MIT 发布。

### 6.2 发布前 grep 自查（PowerShell）

```powershell
cd "C:\Users\18025\Desktop\肥鱼重工\_work\feiyu-etiquette"

# 1) 个人路径 / 用户名
Get-ChildItem -Recurse -File | Where-Object { $_.FullName -notmatch '\\node_modules\\|\\\.git\\' } |
  Select-String -Pattern 'C:\\Users\\|18025|零点的真名|学号' -SimpleMatch

# 2) 密钥与 token
Get-ChildItem -Recurse -File | Where-Object { $_.FullName -notmatch '\\node_modules\\|\\\.git\\' } |
  Select-String -Pattern 'ghp_|gho_|npm_|sk-|api[_-]?key|token\s*=|password\s*=' -SimpleMatch

# 3) cookie / 模型
Get-ChildItem -Recurse -File -Include *.bin,*.gguf,*.safetensors,*.pt,*.onnx,cookies* |
  Select-Object FullName
```

Git Bash 版：

```bash
grep -rnE "C:\\\\Users|18025|ghp_|gho_|npm_|sk-|api[_-]?key|password" \
  --exclude-dir=node_modules --exclude-dir=.git .
```

### 6.3 万一已经提交了

```powershell
# 从历史中彻底移除（需先装 git-filter-repo）
pip install git-filter-repo
git filter-repo --path 泄露文件 --invert-paths
git push --force
# 然后立刻去对应平台吊销该 token / 改密码
```

> 【推断】`git filter-repo` 会重写历史，已 fork/已下载的副本无法收回；密钥必须吊销，不能只删文件。

---

## 7. 发布前 checklist（按顺序勾）

```text
[ ] 1. GitHub 账号注册完成，邮箱已验证
[ ] 2. 已开启 TOTP 2FA，恢复代码已存进密码管理器
[ ] 3. 本地 git 用户信息正确：git config user.name / user.email
[ ] 4. 仓库为 Public；LICENSE 是 MIT 且版权人写对
[ ] 5. README 五节齐全：插件名 / 一句话 / 安装 / 设置 / 示例 / 许可
[ ] 6. .gitignore 覆盖：模型、.dsh、密钥、个人路径、日志
[ ] 7. §6.2 grep 自查通过（无 token / cookie / 个人路径 / 模型）
[ ] 8. package.json 检查：name 未被占、version 已 bump、files 白名单完整、dsh.bundle.patch 存在
[ ] 9. pnpm build 成功；pnpm pack --dry-run 列表正确
[ ] 10. 本地安装验证：dsh plugin --profile web add .\ 或 tarball，路由/行为正常
[ ] 11. 打 tag v0.1.0 并 push
[ ] 12. 建 Release，上传 tarball；模型按 §3.4 选 A/B/C
[ ] 13. npm publish --access public 成功；npm view 能查到
[ ] 14. 在干净的 DSH profile 里从 npm 装一次，跑通示例
[ ] 15. 打开仓库首页看渲染效果（README 图片、链接、许可徽标）
```

---

## 8. 零点要做的事（必须你本人动手）

| # | 事项 | 为什么必须你来 | 卡点 |
|---|---|---|---|
| 1 | 注册 GitHub 账号 | 需要你的邮箱收验证码、设密码 | 1.2 |
| 2 | 开启 2FA（TOTP App） | 需要你的手机装 Authenticator 并扫码 | 1.3 |
| 3 | 开仓库（Public） | 你的账号才有权限；要定仓库名/描述 | 2.1 |
| 4 | 跑 `npm login` 并完成浏览器授权 | 需要你的 npm 账号密码与 OTP | 4.3 |
| 5 | 决定并执行 `npm publish` | 你的账号、你的包名归属；**发布不可撤回**（只能 deprecate） | 4.4 |
| 6 | 决定模型放哪（Release / HuggingFace / 网盘） | 涉及你的存储与分享偏好 | 3.4 |
| 7 | 确认用户名与仓库名 | 先到先得，不可回收 | 1.1 / 2.1 |
| 8 | 过一遍 §6.2 grep 结果 | 个人隐私只有你能判断 | 6.2 |

> 肥鱼可以代劳的部分：写 README/ LICENSE/ .gitignore 草稿、跑本地构建与 pack 检查、写发布说明、整理索引 JSON、做本地安装验证——**凡是需要你的账号登录或本人验证的，都留给你。**

---

## 附 A：先例仓库调查（c1overzz/dsh-bili-scroll）

【实测】2026-12-10 通过 GitHub API 与 raw 文件逐项读取。**结论先行：它是一个标准的、可 npm 发布的 DSH 组合包（bundle），可以直接当模板。**

### 仓库根目录

| 文件/目录 | 说明 |
|---|---|
| `package.json`（1.8 KB） | 标准 npm 包清单，含 `dsh.bundle.patch` |
| `cordis.patch.yml`（1.1 KB） | 自带的挂载声明（中文注释写得很清楚） |
| `index.js`（215 KB）/ `client.js`（78 KB） | 服务端与 Web 前端入口 |
| `lib/`、`prompts/`、`vendor/`、`test/`、`tools/` | 源码、提示词、第三方代码、测试、工具 |
| `profile-template/` | 随包分发的 profile 模板 |
| `README.md`（15 KB，中文） | 单文件说明；**没有 README.zh.md（404）** |
| `LICENSE`（MIT，© 2026 c1overzz）、`NOTICE.md` | 许可与第三方署名 |
| `CHANGELOG.md`（73 KB）、`RELEASE-2.0.0.md`、`发版清单-2.0.md` | 变更记录与发版清单 |
| `AGENTS.md`、`selfcheck.mjs`、`.gitignore`、`.npmignore` | 给 AI 的说明、自检脚本、忽略规则 |

### 它做对了什么（值得照抄）

1. **`package.json` 字段齐**：`name`、`version`、中文 `description`、`keywords`（含 `dsh`、`dsh-plugin`）、`repository`/`homepage`/`bugs`、`license: MIT`、`type: module`、`exports`（`.`、`./client`、`./package.json`）、`files` 白名单、`engines`（`dsh: ">=0.1.7-rc.1"`、`node: ">=22"`）、`dsh.bundle.patch`、`dsh.client.inject`、`publishConfig`（`access: public` + `registry: https://registry.npmjs.org/`）。
2. **`cordis.patch.yml` 用 `insert` 声明一行**，并在注释里解释「bundle 的 patch 按 `dsh.profile.bundles` 顺序叠，再叠 profile 自己那层」——装完不用手改 profile。
3. **README 结构**：标题 + 一句话 → 它做什么 → 装之前 → 装（**首选 Release 的 tgz 直链**，备选 `dsh plugin --profile web add github:c1overzz/dsh-bili-scroll`，并注明 pnpm 10 可能拦构建脚本）→ 装不上的五条排查 → 首次使用 → 设置页表格 → 红线 → 它是怎么跑的 → 给 AI 助手的安装说明 → 依赖与致谢 → 路线图 → 许可证。
4. **`NOTICE.md`**：单独列 `vendor/` 里第三方代码（bilibili-mcp，MIT，© AGI_Ananas），明确「本文件不构成额外限制」。

### 对「肥鱼社交礼仪」的直接借鉴

- 目录骨架照抄：`package.json` + `cordis.patch.yml` + `index.js`（+ 可选 `client.js`）+ `lib/` + `README.md` + `LICENSE` + `NOTICE.md`。
- `publishConfig` 同时写 `access` 与 `registry`，避免镜像误发。
- README 的「安装」给**三条路**（npm 名 / Release tgz 直链 / git），并写清各自的坑。
- 用了别人的代码/提示词，单独写 `NOTICE.md` 列出来。

> 仓库地址：https://github.com/c1overzz/dsh-bili-scroll

---

## 附 B：来源清单（访问日期 2026-12-10）

| 主题 | 来源 | 层级 |
|---|---|---|
| 注册账号 / 邮箱验证 | https://docs.github.com/en/account-and-profile/how-tos/account-management/creating-an-account-on-github | 官方 |
| 2FA 方法 | https://docs.github.com/en/authentication/securing-your-account-with-two-factor-authentication-2fa/configuring-two-factor-authentication | 官方 |
| 强制 2FA（触发条件、45+7 天） | https://docs.github.com/en/authentication/securing-your-account-with-two-factor-authentication-2fa/about-mandatory-two-factor-authentication | 官方 |
| 用户名政策 | https://docs.github.com/en/site-policy/other-site-policies/github-username-policy | 官方 |
| SSH key | https://docs.github.com/en/authentication/connecting-to-github-with-ssh/generating-a-new-ssh-key-and-adding-it-to-the-ssh-agent | 官方 |
| gh 登录 | https://cli.github.com/manual/gh_auth_login | 官方 |
| 文件大小变量 | https://github.com/github/docs/blob/main/data/variables/large_files.yml | 官方 |
| Release 限制 | https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases | 官方 |
| MIT | https://opensource.org/license/mit | 官方 |
| npm 2FA | https://docs.npmjs.com/about-two-factor-authentication | 官方 |
| npm 发布 2FA 政策 | https://docs.npmjs.com/requiring-2fa-for-package-publishing-and-settings-modification | 官方 |
| npm publish | https://docs.npmjs.com/cli/v11/commands/npm-publish | 官方 |
| npm scope | https://docs.npmjs.com/cli/v11/using-npm/scope | 官方 |
| HuggingFace 存储限制 | https://huggingface.co/docs/hub/storage-limits | 官方 |
| HuggingFace 模型上传 | https://huggingface.co/docs/hub/models-uploading | 官方 |
| DSH 插件打包与安装 | https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.zh.md | 官方 |
| DSH 插件市场（无官方市场） | https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.zh.md | 官方 |
| DSH 索引格式 | https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/notes/implemented/feature/2026-10-02-plugin-market-index-format.zh.md | 官方 |
| DSH 索引校验器 | 本机 `@deepseek-ai/dsh-plugin-market-index/lib/index.js` | 实测 |
| 先例仓库 | https://github.com/c1overzz/dsh-bili-scroll | 实测 |
| 国内网络 / npm 速度 | 记忆 L39 / L89（本机实测记录） | 实测 |

---

## 附 C：术语对照

| 中文 | 英文原名 |
|---|---|
| 组合包 | bundle |
| 补丁层 | patch |
| 配置档 | profile |
| 插件市场 | plugin market |
| 索引 | index |
| 发布 | release |
| 附件 | release asset |
| 两步验证 | two-factor authentication, 2FA |
| 一次性密码 | one-time password, OTP |
| 作用域 | scope |
| 包 | package |
| 许可 | license |
| 仓库 | repository |
| 分支 | branch |
| 标签 | tag |
