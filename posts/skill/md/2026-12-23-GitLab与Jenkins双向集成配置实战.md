---
title: GitLab 与 Jenkins 双向集成配置实战
date: 2026-12-23
category: 架构与工程
tags: [GitLab, Jenkins, CI/CD, Webhook]
excerpt: 结合原始截图和日志，记录自建 GitLab 与 Jenkins 的 Webhook 触发、HTTP 克隆、SSH 认证和 API 回写排查过程。
---

<link rel="stylesheet" href="../md/assets/git-jenkins/guide.css">

*CI/CD · 实战操作手册*

GitLab Webhook 自动触发 Jenkins 构建，以及 Jenkins 拉取 GitLab 仓库与 API 连接配置

> **适用环境**：GitLab 自建实例、Jenkins Freestyle Job（也说明 Pipeline 方式），采用 GitLab Plugin 和 Git Plugin。本文结合三段原始对话整理，使用实际内网地址、仓库和 Job 进行配置讲解，附带原始截图（已截去敏感令牌区域）及补充操作示意图。历史记录已证实 Jenkins 接口认证和 GitLab HTTP clone 的部分环节，完整的 GitLab Webhook 自动构建、SSH 公钥认证及 API 状态回写仍需要实际验收。

- [集成原理](#overview)
- [一、GitLab 配置 Webhook](#gitlab)
- [二、Jenkins 配置 GitLab](#jenkins)
- [完整图文流程](#walkthrough)
- [故障排查](#troubleshoot)

<h2 id="overview">集成原理与参数准备</h2>

GitLab 保存源代码。开发人员向仓库推送提交后，GitLab 通过 Webhook 将事件发送给 Jenkins。Jenkins 收到请求并确认触发条件后启动对应任务，再使用仓库凭据拉取代码、执行构建。若需要在 GitLab 合并请求中查看构建状态，可另外配置 GitLab API 连接。

<figure class="ci-guide"><div class="diagram"><div class="flow"><div class="node">开发人员<small>git push main</small></div><div class="arrow">→</div><div class="node">GitLab<small>代码仓库 / Push Event</small></div><div class="arrow">→<small>POST Webhook</small></div><div class="node">Jenkins<small>接收事件 / 调度 Job</small></div></div><hr class="divider"><div class="flow"><div class="node">GitLab<small>仓库 / API</small></div><div class="arrow">←<small>Git fetch / clone<br>可选：状态回写</small></div><div class="node">Jenkins Agent<small>检出代码 / 测试 / 构建</small></div></div></div><figcaption>图 1　双向集成架构，Webhook 通知与 Git 代码检出是两条连接。</figcaption></figure>

| 参数 | 案例配置 | 实际填写依据 |
| --- | --- | --- |
| GitLab HTTP 服务地址 | `http://192.168.0.72` | GitLab 实例根地址 |
| 仓库 HTTP URL | `http://192.168.0.72/zhaojie/aicode.git` | 项目 Code → Clone with HTTP/HTTPS |
| Jenkins 服务地址 | `http://192.168.0.230:8080` | GitLab 服务器应能够访问的 Jenkins 地址（含实际上下文路径），本案例出站策略待放行 |
| Jenkins Job | `tag` | 实际 Jenkins 任务名称 |
| 构建分支 | `main` | 仓库真实分支，如 master、develop |

### 实际环境与历史验证状态

| 项目 | 实际值 / 记录 | 状态 |
| --- | --- | --- |
| GitLab HTTP | `http://192.168.0.72/` | HTTP clone 已由用户确认成功 |
| GitLab SSH | `192.168.0.72:35072` | SSH 握手及主机密钥验证通过，用户公钥认证未通过 |
| 仓库 | `zhaojie/aicode`（源码检出）；`zhaojie/ai-test`（Webhook 调试） | 两个项目按实际业务选择 |
| Jenkins | `http://192.168.0.230:8080/`，Docker 环境；Job `tag` | Job 后续明确为 Freestyle；原对话较早页面也提到 Pipeline from SCM |
| Jenkins 用户 | `admin` | 普通 API 查询和 Job 构建 API 已验证 |
| Webhook URL | `http://192.168.0.230:8080/project/tag` | Job Secret Token 手工 POST 测试 HTTP 200 |
| GitLab 出站策略 | 内网 Webhook 被拒，管理员网络设置访问 404 | 待管理员配置并重新验证实际投递 |

### 四种凭据如何使用

| 凭据 | 生成位置 | 填入位置 | 用途 |
| --- | --- | --- | --- |
| Jenkins 用户 API Token | Jenkins 用户 Configure → API Token | GitLab Jenkins Integration 的 Username / Password | Basic Auth 调用 Jenkins API 或插件全局认证 |
| Webhook Secret Token | Jenkins Job 的触发器高级设置 | GitLab Webhook 的 Secret token | 验证从 GitLab 发来的请求 |
| 仓库读取 Token / SSH 私钥 | GitLab Access Token / 部署密钥 | Jenkins Credentials，Job SCM 选择对应 ID | clone、fetch、checkout |
| GitLab API Token（可选） | GitLab Access Token，按插件要求授予 api 权限 | Jenkins 全局 GitLab 连接 | API Test Connection、构建状态回写 |

<h2 id="gitlab">一、GitLab 配置 Jenkins 的 Webhook</h2>

**连接方向　GitLab → Jenkins**

### 1.1 Jenkins 安装插件并创建 Job

1. 进入 Jenkins → Manage Jenkins → Plugins，确认已安装 GitLab Plugin、Git Plugin 和 Credentials 相关插件。若需要 Pipeline，再确认 Pipeline 插件已安装。
2. 案例中已有 `tag` 任务，后续确认其类型为 Freestyle Project。新建时可选择 Freestyle project，使用 Pipeline 的项目按相应配置项操作。
3. 进入 Job → Configure → Build Triggers，启用由 GitLab 事件触发构建的选项。复制插件页面显示的 webhook URL。
4. 选择 Push Events，按业务需要选择 Merge Request 等事件。示例只使用 main 分支的 Push Events。若支持分支过滤，选择按名称过滤并填写 main。
5. 展开 Advanced，在 Secret Token 处生成令牌，立即复制并保存 Job。

普通 GitLab Plugin 的 Job 触发入口采用 `/project/` 路径。若 Jenkins 位于反向代理路径 `/jenkins` 下，则入口也应包含该路径；以 Job 页面显示的 URL 为准。[官方配置说明](https://plugins.jenkins.io/gitlab-plugin/)

### 1.2 在 GitLab 新建 Webhook

在 GitLab 项目 ai-test 内进入 Settings → Webhooks → Add new webhook。项目通常需要 Maintainer 或 Owner 权限。输入以下参数，保存。

| GitLab 字段 | 填写示例 | 说明 |
| --- | --- | --- |
| URL | `http://192.168.0.230:8080/project/tag` | 直接复制 Jenkins Job 的 webhook URL |
| Name / Description | Jenkins tag CI / main 自动构建 | 用于识别用途，按版本选填 |
| Secret token | Job 高级设置生成的 Token | 与 Jenkins 一致。兼容本文 GitLab Plugin 的认证方式 |
| Trigger | Push events，过滤 main（可选） | 只触发所需事件，GitLab 与 Jenkins 过滤需一致 |
| SSL verification | HTTP 场景不适用 | 正式 HTTPS 环境使用受信任的证书和完整证书链 |

较新 GitLab 版本还可能提供 Signing token。本文使用 Jenkins GitLab Plugin 文档所述的 Secret token 认证模式，其他签名机制需确认接收插件版本的支持情况。[GitLab Webhook 文档](https://docs.gitlab.com/user/project/integrations/webhooks/)

### 1.3 测试 Webhook

保存后在 Webhooks 列表选择 Test → Push events，查看请求结果。返回 2xx 表示事件请求成功送到 Jenkins；然后查看 Jenkins Job 的 Build History、队列和 Console Output，确认确实触发任务。测试事件可能使用现有分支，分支过滤不匹配时可能不会调度构建。完成第二部分的仓库配置后，再进行实际提交测试。

### 1.4 实际排障过程：Jenkins 集成与 Webhook 的认证差异

在「解释填写方式」对话中，用户先使用 GitLab 项目 Settings → Integrations → Jenkins。页面的服务器地址、Project name、用户名与新建 API Token 均已核对，但测试仍失败。

<figure class="ci-guide"><div class="panel"><div class="panel-title">GitLab · Jenkins Integration（根据原对话字段重绘）</div><div class="body"><p class="crumb">项目 / Settings / Integrations / Jenkins</p><div class="field"><span>Active / Trigger</span><div class="input">☑ Active　☑ Push</div></div><div class="field"><span>Jenkins Server URL</span><div class="input on">http://192.168.0.230:8080</div></div><div class="field"><span>Project name</span><div class="input on">tag</div></div><div class="field"><span>Username</span><div class="input">admin（Jenkins 用户）</div></div><div class="field"><span>Password</span><div class="input">Jenkins 用户 API Token（已脱敏）</div></div><div class="field"><span>SSL verification</span><div class="input">HTTP 场景不适用</div></div><span class="button">Test settings</span></div></div><figcaption>案例图 A　GitLab Jenkins Integration 的表单配置。Server URL 使用 Jenkins 根地址，Project name 填 tag。</figcaption></figure>

为排除网络、API Token 与 Job 权限问题，先执行以下测试。使用 `-u admin` 时 curl 会交互提示输入 API Token。第三条可能实际触发构建。

```bash
curl -i -u admin http://192.168.0.230:8080/api/json
curl -i -u admin http://192.168.0.230:8080/job/tag/api/json
curl -i -u admin -X POST http://192.168.0.230:8080/job/tag/build
curl -i -u admin -X POST \
  -H 'Content-Type: application/json' \
  -H 'X-Gitlab-Event: Push Hook' -d '{}' \
  http://192.168.0.230:8080/project/tag
```

| 接口 | 实际返回 | 诊断结论 |
| --- | --- | --- |
| `/api/json` | 200 | Jenkins 用户 API 认证成功 |
| `/job/tag/api/json` | 200 | Job 可读取 |
| `/job/tag/build` | 201 | 构建请求已接受 |
| `/project/tag`（Basic Auth） | 401 Invalid token | GitLab Plugin 专用入口认证未通过 |

```text
HTTP/1.1 401 Unauthorized
HTTP ERROR 401 Invalid token
URL: /project/tag
MESSAGE: Invalid token
SERVLET: Stapler
```

处理步骤为 Jenkins → tag → Configure → Build Triggers → 启用 GitLab trigger → Advanced → Secret Token → Generate → Save，改用 Job 专属 Token 验证。以下复现原对话测试（输入时隐藏 Token，命令适用于 Bash）：

```bash
read -rs -p 'Job Secret Token: ' JOB_SECRET; echo
curl -i -X POST \
  -H 'Content-Type: application/json' \
  -H 'X-Gitlab-Event: Push Hook' \
  -H "X-Gitlab-Token: $JOB_SECRET" \
  -d '{}' \
  http://192.168.0.230:8080/project/tag
unset JOB_SECRET
```

实际响应为 `HTTP/1.1 200 OK`、`Server: Jetty(12.1.14)`、`Content-Length: 0`，证明专用端点接受了 Job Token 认证请求。空 JSON 仅用于端点和认证验证，真实 Push Hook 事件调度和构建成功仍须在 GitLab 端测试。

<figure class="ci-guide"><img src="assets/git-jenkins/jenkins-1.png" alt="Jenkins webhook HTTP 200 响应"><figcaption>案例图 B　原对话截图节选（去除令牌所在区域）：/project/tag 返回 HTTP 200。</figcaption></figure>

### 1.5 实际排障过程：Webhook 网络异常与 GitLab 内网访问限制

「Jenkins Git连接排查」与「解释填写方式」对话均记录 GitLab 项目 Webhook 出现以下错误，且一度显示 `Project Hooks: 0`：

```text
Url is blocked: Requests to the local network are not allowed
```

普通 curl 可达 Jenkins，Job Secret Token 的手工 POST 也返回 200，但 GitLab 应用仍可能在保存或投递前按其出站请求策略拒绝私有地址。GitLab 管理员应从 Admin Area → Settings → Network → Outbound requests，将目标 `192.168.0.230:8080` 加入 Webhook 和 integrations 可访问的本地 IP/域名允许列表（如版本支持带端口的精确规则），保存并重新测试。

<figure class="ci-guide"><div class="panel"><div class="panel-title">GitLab · 出站请求管理（操作示意，待管理员配置）</div><div class="body"><p class="crumb">Admin Area / Settings / Network / Outbound requests</p><div class="field"><span>Local IP addresses and domain names that hooks and integrations can access</span><div class="input on">192.168.0.230:8080</div></div><div class="field"><span>Allow requests to the local network</span><div class="input">按组织策略评估，仅放行必要目标</div></div><span class="button">Save changes</span></div></div><figcaption>案例图 C　仅允许 Jenkins 所在目标的建议配置。</figcaption></figure>

实际访问 `http://192.168.0.72/admin/application_settings/network` 出现 404。账号 `zhaojie` 是否具备 GitLab 实例管理员权限尚未确认，应检查 Admin Area 入口，并由有权限的管理员按当前版本配置。原对话截至此处没有管理员放行成功后的回测结果。

### 1.6 为什么 GitLab JSON 文件地址能被保存？

原对话另一轮曾发现 Project Hooks 已变为 1，记录的目标地址是：

```text
http://192.168.0.72/zhaojie/ai-test/-/blob/main/pipeline-projects.json
```

这是 GitLab 的文件浏览地址。保存成功只表明表单接受了该 URL，无法证明事件到达 Jenkins，GitLab 允许该地址的具体规则在历史中也未核实。正确的触发 URL 是 Jenkins 插件显示的 `http://192.168.0.230:8080/project/tag`。如果 `pipeline-projects.json` 用于项目路由，Jenkins 可在构建时检出并解析它。`Jenkinsfile` 负责定义流水线阶段。

<h2 id="jenkins">二、Jenkins 配置 GitLab 仓库与 API 连接</h2>

**连接方向　Jenkins → GitLab**

### 2.1 在 GitLab 中获取仓库地址与读取凭据

打开仓库首页的 Code 菜单，复制 Clone with HTTP/HTTPS 地址。案例中 HTTP clone 已经成功，以下以经典 Personal Access Token 说明如何在 Jenkins 中配置私有仓库的 HTTP/HTTPS 读取凭据。正式环境建议部署 HTTPS，确保令牌和代码传输加密。

1. 打开 GitLab 用户头像菜单 → Edit profile / Preferences → Access → Personal access tokens（不同版本菜单略有差异）。
2. 新建 Token，填写名称 `jenkins-repo-read`、有效期，并勾选 `read_repository`。
3. 生成后立即保存 Token。令牌所在账号需对该仓库具备读取权限。也可以采用项目级访问令牌或只读 Deploy Token，后者须使用生成时提供的用户名。

对于 SSH 接入方式，在 Jenkins 执行环境的安全位置生成专用 SSH 密钥并将公钥添加到 GitLab 项目的 Settings → Repository → Deploy keys，私钥存入 Jenkins 的 SSH Username with private key 凭据，用户名通常为 `git`，同时确保 SSH host key 已可信配置。[Personal access tokens](https://docs.gitlab.com/user/profile/personal_access_tokens/) · [Deploy keys](https://docs.gitlab.com/user/project/deploy_keys/)

### 2.2 Jenkins 添加仓库凭据

进入 Manage Jenkins → Credentials → System → Global credentials → Add Credentials。HTTP/HTTPS 的凭据类型选择 Username with password，使用 GitLab 用户名和刚生成的仓库读取 Token，凭据 ID 填写 `gitlab-aicode-read`。范围 Global 使 Job 能够使用该凭据；使用文件夹凭据时则在对应目录中创建。

| 字段 | 填写内容 |
| --- | --- |
| Kind | Username with password |
| Scope | Global |
| Username | GitLab 账号用户名 / Deploy Token 指定用户名 |
| Password | 仓库读取 Token |
| ID | `gitlab-aicode-read` |
| Description | GitLab aicode repository read |

Jenkins Git Plugin 对 HTTP/HTTPS 使用用户名密码型凭据，对 SSH 使用私钥型凭据。Token 放在凭据管理器中，仓库 URL 保持为正常 clone 地址。[Git Plugin](https://plugins.jenkins.io/git/) · [Jenkins 凭据说明](https://www.jenkins.io/doc/book/using/using-credentials/)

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

1. 连接名称填 `gitlab-server`，GitLab host URL 填 `http://192.168.0.72`。
2. Credentials 下新增 GitLab API token 类型凭据，输入 API Token，ID 示例为 `gitlab-api-token`。
3. 选择该凭据后点击 Test Connection，成功后保存全局设置。
4. 进入 Job 配置的 GitLab connection 字段选择 `gitlab-server`。需要状态回写时，在 Freestyle 添加相应构建后操作，或在 Pipeline 按插件说明调用 `gitlabCommitStatus` 等步骤。

API Test Connection 验证 Jenkins 访问 GitLab REST API 的能力；仓库检出是否成功，通过 Job 的 Build Now / Checkout 日志确认。[GitLab Plugin API 与状态回写说明](https://plugins.jenkins.io/gitlab-plugin/)

### 2.5 实际排障过程：SSH 自定义端口、主机验证与公钥认证

「Jenkins Git连接排查」最初使用的仓库地址为 `git@192.168.0.72:zhaojie/aicode.git/`，Jenkins 在表单校验仓库时返回 status code 128，并提示 22 端口被拒绝。

<figure class="ci-guide"><img src="assets/git-jenkins/jenkins-2.webp" alt="Jenkins Repository URL 红色报错，SSH port 22 Connection refused"><figcaption>案例图 D-1　原对话截图：Repository URL 校验时 SSH 22 端口连接被拒。</figcaption></figure>

```text
ssh: connect to host 192.168.0.72 port 22: Connection refused
fatal: Could not read from remote repository.
```

随后用户明确 SSH 端口为 35072，一度填写 `git@192.168.0.72:35072/zhaojie/aicode.git`，但 Git 将冒号后内容解析为仓库路径，仍连接默认 22 端口。因此正确写法为：

<figure class="ci-guide"><img src="assets/git-jenkins/jenkins-3.webp" alt="SSH 简写地址误将 35072 当作路径"><figcaption>案例图 D-2　原对话截图：在 SSH 简写中插入 35072 后仍连接 22 端口。</figcaption></figure>

```text
ssh://git@192.168.0.72:35072/zhaojie/aicode.git
```

<figure class="ci-guide"><div class="panel"><div class="panel-title">Jenkins · Git SCM（SSH 配置操作示意）</div><div class="body"><p class="crumb">tag / Configure / Source Code Management / Git</p><div class="field"><span>Repository URL</span><div class="input on">ssh://git@192.168.0.72:35072/zhaojie/aicode.git</div></div><div class="field"><span>Credentials</span><div class="input on">gitlab-ssh-key（SSH Username with private key）</div></div><div class="field"><span>Branches to build</span><div class="input">*/main（按实际仓库分支）</div></div><span class="button">Save</span></div></div><figcaption>案例图 E　使用完整 SSH URL 显式指定 35072 端口。</figcaption></figure>

**SSH 密钥与凭据配置。** 实际在 Jenkins Docker 容器 Exec 中发现相对路径文件不存在，随后在 `/tmp/jenkins_gitlab_ed25519` 生成 ED25519 密钥。原对话确认用户级 SSH Keys 中已有 `jenkins-gitlab`，且公钥指纹一致。生成时建议在受限目录保存私钥，录入 Jenkins Credentials 后妥善清理临时文件。

```bash
ssh-keygen -t ed25519 -C 'jenkins-gitlab' \
  -f /tmp/jenkins_gitlab_ed25519
ssh-keygen -E md5 -lf /tmp/jenkins_gitlab_ed25519.pub
```

<figure class="ci-guide"><img src="assets/git-jenkins/jenkins-4.png" alt="ED25519 密钥生成终端记录"><figcaption>案例图 F　原对话截图节选：容器中的 ED25519 密钥生成与指纹输出。</figcaption></figure>

GitLab → 用户设置 → SSH Keys，添加 `.pub` 公钥，或在项目 Settings → Repository → Deploy Keys 添加只读部署密钥。Jenkins → Manage Jenkins → Credentials → System → Global credentials → Add Credentials，Kind 选 **SSH Username with private key**，Username 为 `git`，Private Key 录入对应私钥，ID 建议 `gitlab-ssh-key`。此 ID 为 Jenkins 自定义名称。原对话还确认 Job 的 Credentials 下拉框已显示 `git (gitlab-ssh-key)`，但校验仍报公钥认证失败。

**Host Key Verification。** 用户在 Job 配置页找不到此项。实际入口在 Manage Jenkins → Security → Git Host Key Verification Configuration。选择 Manually provided keys，把从可信渠道核验后的 GitLab SSH 主机公钥添加进去。示例格式如下：

```bash
ssh-keyscan -p 35072 192.168.0.72
# 核验后填入类似：
[192.168.0.72]:35072 ssh-ed25519 <verified-host-key>
```

**公钥认证继续失败。** 容器 SSH debug 日志表明已验证主机密钥、加载并发送正确公钥，但服务器拒绝。

```text
Offering public key: /tmp/jenkins_gitlab_ed25519 ED25519 ...
we sent a publickey packet, wait for reply
receive packet: type 51
Authentications that can continue: publickey
Permission denied (publickey)
```

<figure class="ci-guide"><img src="assets/git-jenkins/jenkins-5.png" alt="SSH debug 日志显示 Offering public key 及 Permission denied"><figcaption>案例图 G　原对话截图节选：客户端发送公钥后收到 type 51，SSH 公钥认证失败。</figcaption></figure>

已排除端口连接失败和已核对的公钥不一致。尚需在 GitLab 服务器确认 35072 是否映射到 GitLab Shell 实际使用的 SSH 服务，以及 GitLab SSH 授权日志是否正常。该根因在历史对话中仍未确认。

```bash
# Jenkins 容器/Agent：强制公钥认证
ssh -vvv -p 35072 -i /tmp/jenkins_gitlab_ed25519 \
  -o IdentitiesOnly=yes -o PreferredAuthentications=publickey \
  -o PasswordAuthentication=no git@192.168.0.72

# GitLab 宿主机：检查监听与 Docker 端口映射（如适用）
sudo ss -lntp | grep 35072
docker ps --format 'table {{.Names}}\t{{.Ports}}'
```

**临时接入路径：HTTP + PAT。** 用户纠正说实际成功执行过 `git clone http://192.168.0.72/zhaojie/aicode.git`。因此可先使用 HTTP 仓库 URL 配置 Jenkins，加上 GitLab 用户 `zhaojie` 和 `read_repository` PAT（需要认证时），以 Build Now 验证 Jenkins 自身的检出能力。

> **当前结论：** HTTP clone 已明确成功。SSH 公钥认证、Jenkins Job 的 HTTP Checkout 和完整自动触发构建仍需验证。

### 2.6 实际排障过程：Jenkins GitLab Connections 两个必填项

「填写 GitLab 必填项」记录 Jenkins 全局 GitLab 配置缺少 Connection name 与 Credentials。按当时建议，Connection name 填 `gitlab-server`，GitLab host URL 填 `http://192.168.0.72/`，API-Level 选择 autodetect（若该版本提供），GitLab 中创建 `jenkins-api-token` 且 scope 为 `api` 的 PAT，Jenkins 凭据 ID 建议 `gitlab-api-token`。后续另一个页面提及已有凭据 `git-token`；其具体值和 Test Connection 的成功结果未见确认。此处按 GitLab Plugin 官方说明使用 GitLab API token 凭据类型，安装版本下拉框只显示兼容类型时以插件实际支持为准。

<h2 id="walkthrough">完整图文操作演示</h2>

按下列图文流程完成配置。界面字段的位置会因版本、语言及插件变化，图中使用案例参数和英文原始字段，原对话中的页面读取、截图及补充示意图分别标注。

<figure class="ci-guide"><div class="panel"><div class="panel-title">01　Jenkins · Job 触发器设置</div><div class="body"><p class="crumb">Dashboard / tag / Configure / Build Triggers</p><div class="field"><span>GitLab trigger</span><div class="input on">☑ Build when a change is pushed to GitLab</div></div><div class="field"><span>Webhook URL</span><div class="input on">http://192.168.0.230:8080/project/tag</div></div><div class="field"><span>Events</span><div class="input">☑ Push Events　☐ Merge Request Events</div></div><div class="field"><span>Branch filter</span><div class="input">main</div></div><div class="field"><span>Advanced / Secret Token</span><div class="input on">••••••••••••　［Generate］ → 复制 Token</div></div><span class="button">Save</span></div></div><figcaption>图 2　启用 GitLab 触发器后复制 URL，生成 Secret Token，再保存。</figcaption></figure>

<figure class="ci-guide"><div class="panel"><div class="panel-title">02　GitLab · 新建 Webhook</div><div class="body"><p class="crumb">ai-test / Settings / Webhooks / Add new webhook</p><div class="field"><span>URL *</span><div class="input on">http://192.168.0.230:8080/project/tag</div></div><div class="field"><span>Name</span><div class="input">Jenkins tag CI</div></div><div class="field"><span>Secret token</span><div class="input on">粘贴图 2 生成的 Token</div></div><div class="field"><span>Trigger</span><div class="input on">☑ Push events　 branch filter: main</div></div><div class="field"><span>Enable SSL verification</span><div class="input">☐ HTTP 场景不适用</div></div><span class="button">Add webhook</span></div></div><figcaption>图 3　URL、Secret token、触发事件是 Webhook 的核心配置（原对话参数重绘）。</figcaption></figure>

<figure class="ci-guide"><div class="panel"><div class="panel-title">03　GitLab · 创建仓库读取 Token</div><div class="body"><p class="crumb">User settings / Access tokens / Add new token</p><div class="field"><span>Token name *</span><div class="input">jenkins-repo-read</div></div><div class="field"><span>Expiration date</span><div class="input">按组织规定设置有效期</div></div><div class="field"><span>Scopes</span><div class="input on">☑ read_repository　☐ write_repository　☐ api</div></div><span class="button">Create token</span><p class="result">创建成功后立即复制 Token，下一步录入 Jenkins 凭据。</p></div></div><figcaption>图 4　仅供读取 Git 仓库使用的经典 Access Token 设置。</figcaption></figure>

<figure class="ci-guide"><div class="panel"><div class="panel-title">04　Jenkins · 录入 Git 仓库凭据</div><div class="body"><p class="crumb">Manage Jenkins / Credentials / System / Global credentials / Add Credentials</p><div class="field"><span>Kind</span><div class="input on">Username with password</div></div><div class="field"><span>Scope</span><div class="input">Global</div></div><div class="field"><span>Username</span><div class="input">zhaojie（案例账号）</div></div><div class="field"><span>Password</span><div class="input on">粘贴图 4 的仓库读取 Token</div></div><div class="field"><span>ID</span><div class="input on">gitlab-aicode-read</div></div><div class="field"><span>Description</span><div class="input">GitLab aicode repository read</div></div><span class="button">Create</span></div></div><figcaption>图 5　凭据类型选 Username with password，ID 用于在 Job 中引用。</figcaption></figure>

<figure class="ci-guide"><div class="panel"><div class="panel-title">05　Jenkins · 配置 Pipeline SCM</div><div class="body"><p class="crumb">Dashboard / tag / Configure / Pipeline</p><div class="field"><span>Definition</span><div class="input">Pipeline script from SCM</div></div><div class="field"><span>SCM</span><div class="input">Git</div></div><div class="field"><span>Repository URL</span><div class="input on">http://192.168.0.72/zhaojie/aicode.git</div></div><div class="field"><span>Credentials</span><div class="input on">gitlab-aicode-read</div></div><div class="field"><span>Branch Specifier</span><div class="input">*/main</div></div><div class="field"><span>Script Path</span><div class="input">Jenkinsfile</div></div><span class="button">Save</span> <span class="button">Build Now</span></div></div><figcaption>图 6　Pipeline SCM 配置示意。实际 tag Job 后续确认为 Freestyle，在 Source Code Management → Git 配置对应字段即可。</figcaption></figure>

<figure class="ci-guide"><div class="panel"><div class="panel-title">06　Jenkins · 全局 GitLab API 连接（可选）</div><div class="body"><p class="crumb">Manage Jenkins / System / GitLab</p><div class="field"><span>Connection name</span><div class="input">gitlab-server</div></div><div class="field"><span>GitLab host URL</span><div class="input on">http://192.168.0.72/</div></div><div class="field"><span>Credentials</span><div class="input on">gitlab-api-token（GitLab API token）</div></div><span class="button">Test Connection</span> <span class="button">Save</span><p class="result">待验证：点击 Test Connection 后检查实际返回结果。</p></div></div><figcaption>图 7　使用 API Token 测试 Jenkins 与 GitLab 实例的 API 连接（按原对话建议值绘制）。</figcaption></figure>

<figure class="ci-guide"><div class="panel"><div class="panel-title">07　Jenkins / GitLab · 联调验证</div><div class="body"><div class="chain"><div class="step"><b>① Jenkins</b>Build Now<br><small>Console Output 检出成功</small></div><div class="step"><b>② GitLab</b>Webhooks → Test → Push events<br><small>Recent events 返回 2xx</small></div><div class="step"><b>③ Jenkins</b>Build History 出现新构建<br><small>核对触发来源及提交 SHA</small></div></div><p class="result">预期结果示例：Started by GitLab push → Checkout → Verify → Finished: SUCCESS</p></div></div><figcaption>图 8　通过手动构建、Webhook 测试和真实提交逐步验证。</figcaption></figure>

### 真实推送验证（待验收）

在已签出 main 且允许测试的仓库中执行以下命令。若 main 为受保护分支，应改用团队允许的测试分支并调整 Webhook 与 Job 的过滤条件，或通过合并请求完成推送。

```bash
git status
git branch --show-current
git commit --allow-empty -m "test: Jenkins webhook trigger"
git push origin main
```

确认 GitLab 项目的提交记录中存在本次提交，Webhook 投递成功，Jenkins 自动新增一次构建。若触发仓库与检出仓库相同，再核对 Console Output 中检出的提交 SHA 是否与本次提交一致。若 ai-test 负责触发、aicode 负责构建，则需按各自仓库和任务设计核对提交。最终构建结果应为 SUCCESS。若配置了状态回写，则同时检查 GitLab 提交或合并请求的状态。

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
curl -I --connect-timeout 5 http://192.168.0.230:8080/

# Jenkins controller / Agent 侧：能否连接 GitLab 与读取仓库
curl -I --connect-timeout 5 http://192.168.0.72/
git --version
git ls-remote http://192.168.0.72/zhaojie/aicode.git
```

私有仓库执行 git ls-remote 时使用授权的凭据，在提示中输入 Token；避免把 Token 写在命令行或仓库地址中。涉及 GitLab 对内网目标的出站限制时，应由管理员根据环境配置允许规则。[GitLab 出站请求过滤](https://docs.gitlab.com/security/webhooks/)

### 最终验收清单

- ☐ Jenkins Job 已启用 GitLab 触发器，Webhook URL 与 Secret Token 配对（手工 POST 已返回 200）。
- ☐ GitLab Webhook 已保存，Test → Push events 投递成功（历史未证实，待验证）。
- ☐ Jenkins Job 的仓库地址、凭据 ID、分支及 Jenkinsfile 路径准确，Build Now 执行成功。
- ☐ 实际 git push 可自动触发目标 Job，检出的提交 SHA 与预期一致。
- ☐ 如配置 API 回写，Test Connection 成功且 GitLab 显示构建状态。

> **插件适用范围**：本文针对普通 Job 的 GitLab Plugin。若使用 GitLab Branch Source 与 Multibranch Pipeline，其 webhook 常见入口为 `/gitlab-webhook/post`，需要采用对应插件的分支发现与触发配置。[GitLab Branch Source](https://plugins.jenkins.io/gitlab-branch-source/)

<h2>原始对话与参考资料</h2>

- [解释填写方式](https://chatgpt.com/c/6b2b6fdb-9a38-83ec-91ea-75a13e370d08) — Integration 字段、Jenkins API 测试、Job Token 认证与管理员设置 404
- [Jenkins Git连接排查](https://chatgpt.com/c/6b2a224d-5e08-83ec-9372-0d09d3b8ae55) — SSH 自定义端口、主机密钥、公钥拒绝、HTTP clone、Webhook 内网限制与 JSON 文件误用
- [填写 GitLab 必填项](https://chatgpt.com/c/6b2b6c84-c538-83ec-a0b5-953b13f4af38) — Jenkins 全局 GitLab Connection name 和 Credentials

### 官方技术文档

- [Jenkins GitLab Plugin](https://plugins.jenkins.io/gitlab-plugin/) — 任务触发、认证、GitLab API 连接与状态回写
- [Jenkins Git Plugin](https://plugins.jenkins.io/git/) — 源码检出与凭据类型
- [GitLab Webhooks](https://docs.gitlab.com/user/project/integrations/webhooks/) — 项目 Webhook 配置与投递验证
- [GitLab Filtering outbound requests](https://docs.gitlab.com/security/webhooks/) — 自建实例内网访问控制
- [Jenkins Using credentials](https://www.jenkins.io/doc/book/using/using-credentials/) — 凭据管理
- [GitLab Personal access tokens](https://docs.gitlab.com/user/profile/personal_access_tokens/) — 令牌权限及认证
