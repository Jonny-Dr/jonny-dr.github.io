---
title: GitLab 与 Jenkins 双向集成配置实战
date: 2026-12-23
category: 架构与工程
tags: [GitLab, Jenkins, CI/CD, Webhook]
excerpt: 以示例仓库演示如何配置 GitLab Webhook、Jenkins 构建触发器、仓库读取凭据和 API 连接。
---

<link rel="stylesheet" href="../md/assets/git-jenkins/guide.css">

*CI/CD · 实战操作手册*

GitLab Webhook 自动触发 Jenkins 构建，以及 Jenkins 拉取 GitLab 仓库与 API 连接配置

> **适用环境**：GitLab 自建实例或 GitLab.com、Jenkins 普通 Pipeline / Freestyle Job，采用 GitLab Plugin 和 Git Plugin。本文中的地址、名称和图片均为操作示例，按实际环境替换。三段历史对话暂未成功读取，以下流程依据官方文档整理，待原始对话可用后可补入具体排障记录。

- [集成原理](#overview)
- [一、GitLab 配置 Webhook](#gitlab)
- [二、Jenkins 配置 GitLab](#jenkins)
- [完整图文流程](#walkthrough)
- [故障排查](#troubleshoot)

<h2 id="overview">集成原理与参数准备</h2>

GitLab 保存源代码。开发人员向仓库推送提交后，GitLab 通过 Webhook 将事件发送给 Jenkins。Jenkins 收到请求并确认触发条件后启动对应任务，再使用仓库凭据拉取代码、执行构建。若需要在 GitLab 合并请求中查看构建状态，可另外配置 GitLab API 连接。

<figure class="ci-guide"><div class="diagram"><div class="flow"><div class="node">开发人员<small>git push main</small></div><div class="arrow">→</div><div class="node">GitLab<small>代码仓库 / Push Event</small></div><div class="arrow">→<small>POST Webhook</small></div><div class="node">Jenkins<small>接收事件 / 调度 Job</small></div></div><hr class="divider"><div class="flow"><div class="node">GitLab<small>仓库 / API</small></div><div class="arrow">←<small>Git fetch / clone<br>可选：状态回写</small></div><div class="node">Jenkins Agent<small>检出代码 / 测试 / 构建</small></div></div></div><figcaption>图 1　双向集成架构，Webhook 通知与 Git 代码检出是两条连接。</figcaption></figure>

| 参数 | 本文示例 | 实际填写依据 |
| --- | --- | --- |
| GitLab 服务地址 | `https://gitlab.example.com` | GitLab 实例根地址 |
| 仓库 HTTPS URL | `https://gitlab.example.com/dev/demo-app.git` | 项目 Code → Clone with HTTPS |
| Jenkins 服务地址 | `https://jenkins.example.com` | GitLab 服务器能够访问的 Jenkins 地址（含实际上下文路径） |
| Jenkins Job | `demo-app-ci` | 实际 Jenkins 任务名称 |
| 构建分支 | `main` | 仓库真实分支，如 master、develop |

### 三种凭据如何使用

| 凭据 | 生成位置 | 填入位置 | 用途 |
| --- | --- | --- | --- |
| Webhook Secret Token | Jenkins Job 的触发器高级设置 | GitLab Webhook 的 Secret token | 验证从 GitLab 发来的请求 |
| 仓库读取 Token / SSH 私钥 | GitLab Access Token / 部署密钥 | Jenkins Credentials，Job SCM 选择对应 ID | clone、fetch、checkout |
| GitLab API Token（可选） | GitLab Access Token，按插件要求授予 api 权限 | Jenkins 全局 GitLab 连接 | API Test Connection、构建状态回写 |

<h2 id="gitlab">一、GitLab 配置 Jenkins 的 Webhook</h2>

**连接方向　GitLab → Jenkins**

### 1.1 Jenkins 安装插件并创建 Job

1. 进入 Jenkins → Manage Jenkins → Plugins，确认已安装 GitLab Plugin、Git Plugin 和 Credentials 相关插件。若需要 Pipeline，再确认 Pipeline 插件已安装。
2. 从首页选择 New Item，输入 `demo-app-ci`，选择 Pipeline（或 Freestyle project），创建任务。
3. 进入 Job → Configure → Build Triggers，启用由 GitLab 事件触发构建的选项。复制插件页面显示的 webhook URL。
4. 选择 Push Events，按业务需要选择 Merge Request 等事件。示例只使用 main 分支的 Push Events。若支持分支过滤，选择按名称过滤并填写 main。
5. 展开 Advanced，在 Secret Token 处生成令牌，立即复制并保存 Job。

普通 GitLab Plugin 的 Job 触发入口采用 `/project/` 路径。若 Jenkins 位于反向代理路径 `/jenkins` 下，则入口也应包含该路径；以 Job 页面显示的 URL 为准。[官方配置说明](https://plugins.jenkins.io/gitlab-plugin/)

### 1.2 在 GitLab 新建 Webhook

在 GitLab 项目内进入 Settings → Webhooks → Add new webhook。项目通常需要 Maintainer 或 Owner 权限。输入以下参数，保存。

| GitLab 字段 | 填写示例 | 说明 |
| --- | --- | --- |
| URL | `https://jenkins.example.com/project/demo-app-ci` | 直接复制 Jenkins Job 的 webhook URL |
| Name / Description | Jenkins demo-app CI / main 自动构建 | 用于识别用途，按版本选填 |
| Secret token | Job 高级设置生成的 Token | 与 Jenkins 一致。兼容本文 GitLab Plugin 的认证方式 |
| Trigger | Push events，过滤 main（可选） | 只触发所需事件，GitLab 与 Jenkins 过滤需一致 |
| SSL verification | 启用 | HTTPS 使用受信任的证书和完整证书链 |

较新 GitLab 版本还可能提供 Signing token。本文使用 Jenkins GitLab Plugin 文档所述的 Secret token 认证模式，其他签名机制需确认接收插件版本的支持情况。[GitLab Webhook 文档](https://docs.gitlab.com/user/project/integrations/webhooks/)

### 1.3 测试 Webhook

保存后在 Webhooks 列表选择 Test → Push events，查看请求结果。返回 2xx 表示事件请求成功送到 Jenkins；然后查看 Jenkins Job 的 Build History、队列和 Console Output，确认确实触发任务。测试事件可能使用现有分支，分支过滤不匹配时可能不会调度构建。完成第二部分的仓库配置后，再进行实际提交测试。

<h2 id="jenkins">二、Jenkins 配置 GitLab 仓库与 API 连接</h2>

**连接方向　Jenkins → GitLab**

### 2.1 在 GitLab 中获取仓库地址与读取凭据

打开仓库首页的 Code 菜单，复制 Clone with HTTPS 地址。本文演示用经典 Personal Access Token 通过 HTTPS 读取仓库。

1. 打开 GitLab 用户头像菜单 → Edit profile / Preferences → Access → Personal access tokens（不同版本菜单略有差异）。
2. 新建 Token，填写名称 `jenkins-repo-read`、有效期，并勾选 `read_repository`。
3. 生成后立即保存 Token。令牌所在账号需对该仓库具备读取权限。也可以采用项目级访问令牌或只读 Deploy Token，后者须使用生成时提供的用户名。

对于 SSH 接入方式，在 Jenkins 执行环境的安全位置生成专用 SSH 密钥并将公钥添加到 GitLab 项目的 Settings → Repository → Deploy keys，私钥存入 Jenkins 的 SSH Username with private key 凭据，用户名通常为 `git`，同时确保 SSH host key 已可信配置。[Personal access tokens](https://docs.gitlab.com/user/profile/personal_access_tokens/) · [Deploy keys](https://docs.gitlab.com/user/project/deploy_keys/)

### 2.2 Jenkins 添加仓库凭据

进入 Manage Jenkins → Credentials → System → Global credentials → Add Credentials。HTTPS 的凭据类型选择 Username with password，使用 GitLab 用户名和刚生成的仓库读取 Token，凭据 ID 填写 `gitlab-demo-read`。范围 Global 使 Job 能够使用该凭据；使用文件夹凭据时则在对应目录中创建。

| 字段 | 填写内容 |
| --- | --- |
| Kind | Username with password |
| Scope | Global |
| Username | GitLab 账号用户名 / Deploy Token 指定用户名 |
| Password | 仓库读取 Token |
| ID | `gitlab-demo-read` |
| Description | GitLab demo-app repository read |

Jenkins Git Plugin 对 HTTPS 使用用户名密码型凭据，对 SSH 使用私钥型凭据。Token 放在凭据管理器中，仓库 URL 保持为正常 clone 地址。[Git Plugin](https://plugins.jenkins.io/git/) · [Jenkins 凭据说明](https://www.jenkins.io/doc/book/using/using-credentials/)

### 2.3 在 Job 配置 Git 仓库

**Pipeline Job**：进入 Job → Configure → Pipeline，选择 Pipeline script from SCM，SCM 选择 Git，填写 Repository URL、Credentials、Branch Specifier 和 Script Path。示例分支填写 `*/main`，脚本路径填写仓库根目录的 `Jenkinsfile`。如果 Jenkinsfile 放在子目录，填写相对于仓库根目录的路径，如 `ci/Jenkinsfile`。

**Freestyle Job**：进入 Configure → Source Code Management，选择 Git，设置同样的 URL、Credentials、分支，然后在 Build Steps 添加 shell / batch 等构建命令。

本文的示例 Jenkinsfile 仅验证源码检出流程，实际项目可在 Checkout 后增加 Maven、Gradle、npm、Docker 等构建和测试阶段。

```groovy
pipeline {
    agent any
    options { skipDefaultCheckout() }
    stages {
        stage('Checkout') {
            steps {
                checkout scm
            }
        }
        stage('Verify') {
            steps {
                echo 'Repository checkout completed.'
                sh 'git rev-parse --short HEAD'
            }
        }
    }
}
```

此脚本适用于 Linux / Unix Agent 上的 Pipeline script from SCM；Windows Agent 将 `sh` 改为 `bat`。保存后先执行一次 Build Now，检查 Console Output 是否完成检出。[Pipeline as Code](https://www.jenkins.io/doc/book/pipeline/pipeline-as-code/)

### 2.4 可选：配置 Jenkins 全局 GitLab API 连接

需要通过插件验证 GitLab API 或回写构建状态时，在 GitLab 创建另外一个用于 API 的令牌，按插件要求选择 `api` 权限并确保账号有相应项目权限。进入 Jenkins Manage Jenkins → System → GitLab。

1. 连接名称填 `gitlab-main`，GitLab host URL 填 `https://gitlab.example.com`。
2. Credentials 下新增 GitLab API token 类型凭据，输入 API Token，ID 示例为 `gitlab-api-status`。
3. 选择该凭据后点击 Test Connection，成功后保存全局设置。
4. 进入 Job 配置的 GitLab connection 字段选择 `gitlab-main`。需要状态回写时，在 Freestyle 添加相应构建后操作，或在 Pipeline 按插件说明调用 `gitlabCommitStatus` 等步骤。

API Test Connection 验证 Jenkins 访问 GitLab REST API 的能力；仓库检出是否成功，通过 Job 的 Build Now / Checkout 日志确认。[GitLab Plugin API 与状态回写说明](https://plugins.jenkins.io/gitlab-plugin/)

<h2 id="walkthrough">完整图文操作演示</h2>

按顺序完成下面的七张操作示意图。界面字段的位置会因版本、语言及插件变化，图中以英文原始名称与示例值进行标注。

<figure class="ci-guide"><div class="panel"><div class="panel-title">01　Jenkins · Job 触发器设置</div><div class="body"><p class="crumb">Dashboard / demo-app-ci / Configure / Build Triggers</p><div class="field"><span>GitLab trigger</span><div class="input on">☑ Build when a change is pushed to GitLab</div></div><div class="field"><span>Webhook URL</span><div class="input on">https://jenkins.example.com/project/demo-app-ci</div></div><div class="field"><span>Events</span><div class="input">☑ Push Events　☐ Merge Request Events</div></div><div class="field"><span>Branch filter</span><div class="input">main</div></div><div class="field"><span>Advanced / Secret Token</span><div class="input on">••••••••••••　［Generate］ → 复制 Token</div></div><span class="button">Save</span></div></div><figcaption>图 2　启用 GitLab 触发器后复制 URL，生成 Secret Token，再保存。</figcaption></figure>

<figure class="ci-guide"><div class="panel"><div class="panel-title">02　GitLab · 新建 Webhook</div><div class="body"><p class="crumb">demo-app / Settings / Webhooks / Add new webhook</p><div class="field"><span>URL *</span><div class="input on">https://jenkins.example.com/project/demo-app-ci</div></div><div class="field"><span>Name</span><div class="input">Jenkins demo-app CI</div></div><div class="field"><span>Secret token</span><div class="input on">粘贴图 2 生成的 Token</div></div><div class="field"><span>Trigger</span><div class="input on">☑ Push events　 branch filter: main</div></div><div class="field"><span>Enable SSL verification</span><div class="input">☑ Enabled</div></div><span class="button">Add webhook</span></div></div><figcaption>图 3　URL、Secret token、触发事件是 Webhook 的核心配置。</figcaption></figure>

<figure class="ci-guide"><div class="panel"><div class="panel-title">03　GitLab · 创建仓库读取 Token</div><div class="body"><p class="crumb">User settings / Access tokens / Add new token</p><div class="field"><span>Token name *</span><div class="input">jenkins-repo-read</div></div><div class="field"><span>Expiration date</span><div class="input">按组织规定设置有效期</div></div><div class="field"><span>Scopes</span><div class="input on">☑ read_repository　☐ write_repository　☐ api</div></div><span class="button">Create token</span><p class="result">创建成功后立即复制 Token，下一步录入 Jenkins 凭据。</p></div></div><figcaption>图 4　仅供读取 Git 仓库使用的经典 Access Token 设置。</figcaption></figure>

<figure class="ci-guide"><div class="panel"><div class="panel-title">04　Jenkins · 录入 Git 仓库凭据</div><div class="body"><p class="crumb">Manage Jenkins / Credentials / System / Global credentials / Add Credentials</p><div class="field"><span>Kind</span><div class="input on">Username with password</div></div><div class="field"><span>Scope</span><div class="input">Global</div></div><div class="field"><span>Username</span><div class="input">ci-bot（示例账号）</div></div><div class="field"><span>Password</span><div class="input on">粘贴图 4 的仓库读取 Token</div></div><div class="field"><span>ID</span><div class="input on">gitlab-demo-read</div></div><div class="field"><span>Description</span><div class="input">GitLab demo-app repository read</div></div><span class="button">Create</span></div></div><figcaption>图 5　凭据类型选 Username with password，ID 用于在 Job 中引用。</figcaption></figure>

<figure class="ci-guide"><div class="panel"><div class="panel-title">05　Jenkins · 配置 Pipeline SCM</div><div class="body"><p class="crumb">Dashboard / demo-app-ci / Configure / Pipeline</p><div class="field"><span>Definition</span><div class="input">Pipeline script from SCM</div></div><div class="field"><span>SCM</span><div class="input">Git</div></div><div class="field"><span>Repository URL</span><div class="input on">https://gitlab.example.com/dev/demo-app.git</div></div><div class="field"><span>Credentials</span><div class="input on">gitlab-demo-read</div></div><div class="field"><span>Branch Specifier</span><div class="input">*/main</div></div><div class="field"><span>Script Path</span><div class="input">Jenkinsfile</div></div><span class="button">Save</span> <span class="button">Build Now</span></div></div><figcaption>图 6　配置源码地址、凭据、目标分支和脚本路径，先手工构建验证拉取。</figcaption></figure>

<figure class="ci-guide"><div class="panel"><div class="panel-title">06　Jenkins · 全局 GitLab API 连接（可选）</div><div class="body"><p class="crumb">Manage Jenkins / System / GitLab</p><div class="field"><span>Connection name</span><div class="input">gitlab-main</div></div><div class="field"><span>GitLab host URL</span><div class="input on">https://gitlab.example.com</div></div><div class="field"><span>Credentials</span><div class="input on">gitlab-api-status（GitLab API token）</div></div><span class="button">Test Connection</span> <span class="button">Save</span><p class="result">预期结果：连接成功，可按需配置构建状态回写。</p></div></div><figcaption>图 7　使用 API Token 测试 Jenkins 与 GitLab 实例的 API 连接。</figcaption></figure>

<figure class="ci-guide"><div class="panel"><div class="panel-title">07　Jenkins / GitLab · 联调验证</div><div class="body"><div class="chain"><div class="step"><b>① Jenkins</b>Build Now<br><small>Console Output 检出成功</small></div><div class="step"><b>② GitLab</b>Webhooks → Test → Push events<br><small>Recent events 返回 2xx</small></div><div class="step"><b>③ Jenkins</b>Build History 出现新构建<br><small>核对触发来源及提交 SHA</small></div></div><p class="result">预期结果示例：Started by GitLab push → Checkout → Verify → Finished: SUCCESS</p></div></div><figcaption>图 8　通过手动构建、Webhook 测试和真实提交逐步验证。</figcaption></figure>

### 真实推送验证

在已签出 main 且允许测试的仓库中执行以下命令。若 main 为受保护分支，应改用团队允许的测试分支并调整 Webhook 与 Job 的过滤条件，或通过合并请求完成推送。

```bash
git status
git branch --show-current
git commit --allow-empty -m "test: Jenkins webhook trigger"
git push origin main
```

确认 GitLab 项目的提交记录中存在本次提交，Webhook 投递成功，Jenkins 自动新增一次构建，Console Output 中检出的提交 SHA 对应本次提交，最终构建结果为 SUCCESS。若配置了状态回写，则同时检查 GitLab 提交或合并请求的状态。

<h2 id="troubleshoot">连接失败与常见问题排查</h2>

| 现象 | 排查方向 | 处理办法 |
| --- | --- | --- |
| Webhook URL 填写后报 URL 无效或 local network blocked | GitLab 服务器出站网络与安全策略 | 核对真实 Jenkins URL、DNS、端口和路径。自建 GitLab 由管理员检查 Admin → Settings → Network → Outbound requests，按实际版本使用最小范围的目标允许列表。 |
| 连接超时 / Connection refused | 服务监听、网络策略、反向代理 | 从发起请求的一端测试对端域名、端口和 HTTPS，检查防火墙及代理路由。 |
| Webhook 返回 401 / 403 | 触发器认证或反向代理权限 | 确认 Job Secret Token 与 GitLab 一致、GitLab 触发器已保存，代理允许请求到达插件端点。 |
| Webhook 返回 404 | Job 名、上下文路径、端点类型 | 直接复制 Jenkins 页面显示的 webhook URL。检查 Job 是否移动、重命名，插件是否匹配。 |
| Webhook 2xx，但 Job 没有构建 | 事件、分支过滤、任务状态 | 检查 Push Events、分支过滤、Job 是否启用、队列和 GitLab 插件日志；确认测试事件分支匹配。 |
| Git 报 Authentication failed / HTTP Basic: Access denied | SCM 认证 | 检查 Jenkins 选中的凭据类型、Token 过期情况及 read_repository 权限，确认账号可以读取仓库。 |
| Git 报 repository not found / HTTP 404 | 地址或项目访问权限 | 从 GitLab Code 菜单重新复制 Clone URL，检查 namespace、项目名称、凭据权限。 |
| Couldn't find any revision to build | 构建分支或 refspec | 确认远端实际存在 main / master 等目标分支，检查 Branch Specifier 与 Refspec。 |
| SSL certificate problem / PKIX 错误 | 证书信任 | 部署有效证书链，把内部 CA 安装到相应 GitLab、Jenkins JVM 或 Agent 的信任存储。 |
| API Test Connection 成功，Checkout 失败 | API 与 SCM 使用不同凭据 | 检查 Job 的 Git Credentials 和 Agent 到 GitLab 的网络，执行手动构建观察日志。 |
| Jenkinsfile not found | 目标分支与脚本路径 | 确认目标分支存在 Jenkinsfile，文件名及路径大小写正确。 |

### 连通性检查命令

分别在 GitLab 服务器运行第一组，在 Jenkins controller / 实际构建 Agent 或对应容器运行第二组。`curl` GET 只用于检查网络与 HTTP 响应，真正的 Webhook 测试应通过 GitLab Test 发起 POST 请求。

```bash
# GitLab 侧：能否连接 Jenkins
curl -I --connect-timeout 5 https://jenkins.example.com/

# Jenkins controller / Agent 侧：能否连接 GitLab 与读取仓库
curl -I --connect-timeout 5 https://gitlab.example.com/
git --version
git ls-remote https://gitlab.example.com/dev/demo-app.git
```

私有仓库执行 git ls-remote 时使用授权的凭据，在提示中输入 Token；避免把 Token 写在命令行或仓库地址中。涉及 GitLab 对内网目标的出站限制时，应由管理员根据环境配置允许规则。[GitLab 出站请求过滤](https://docs.gitlab.com/security/webhooks/)

### 最终验收清单

- ☐ Jenkins Job 已启用 GitLab 触发器，Webhook URL 与 Secret Token 配对。
- ☐ GitLab Webhook 已保存，Test → Push events 投递成功。
- ☐ Jenkins Job 的仓库地址、凭据 ID、分支及 Jenkinsfile 路径准确，Build Now 执行成功。
- ☐ 实际 git push 可自动触发目标 Job，检出的提交 SHA 与预期一致。
- ☐ 如配置 API 回写，Test Connection 成功且 GitLab 显示构建状态。

> **插件适用范围**：本文针对普通 Job 的 GitLab Plugin。若使用 GitLab Branch Source 与 Multibranch Pipeline，其 webhook 常见入口为 `/gitlab-webhook/post`，需要采用对应插件的分支发现与触发配置。[GitLab Branch Source](https://plugins.jenkins.io/gitlab-branch-source/)

<h2>参考资料</h2>

- [Jenkins GitLab Plugin](https://plugins.jenkins.io/gitlab-plugin/) — 任务触发、认证、GitLab API 连接与状态回写
- [Jenkins Git Plugin](https://plugins.jenkins.io/git/) — 源码检出与凭据类型
- [GitLab Webhooks](https://docs.gitlab.com/user/project/integrations/webhooks/) — 项目 Webhook 配置与投递验证
- [GitLab Filtering outbound requests](https://docs.gitlab.com/security/webhooks/) — 自建实例内网访问控制
- [Jenkins Using credentials](https://www.jenkins.io/doc/book/using/using-credentials/) — 凭据管理
- [GitLab Personal access tokens](https://docs.gitlab.com/user/profile/personal_access_tokens/) — 令牌权限及认证
