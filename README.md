# XLayer Shield — X Layer 链上风险预警

OKX Crypto Hackathon（X Layer TapeOut Accelerate）参赛作品，可提交版本（2026-12-02）。
英文工作标题：**XLayer Shield — Real-time Phishing & Risk Screening for X Layer, Read Straight from the Chain**

粘贴一个 X Layer 地址、交易哈希或链接，30 秒内出带证据的风险报告。
纯前端、零后端、不连钱包、不签名、不发交易、不花钱。

## 部署

- 公开访问链接：https://waw666waw666.github.io/xlayer-shield/
- 代码仓库：https://github.com/waw666waw666/xlayer-shield
- 部署方式：GitHub Pages（main 分支、根目录），2026-12-02 09:20（北京时间）部署
- 实测结果（2026-12-02 09:20，curl）：`/` 返回 HTTP 200（text/html，4169 字节，含 `<script src="app.js"></script>` 与 XLayer Shield 标题）；`/app.js` 返回 HTTP 200（33766 字节，与本地文件逐字节一致）；`/style.css` 返回 HTTP 200；Pages 构建状态 built（commit cf60046f2074）。
- 部署文件：`index.html`、`app.js`、`style.css`、`README.md`（test.mjs 等开发文件未推）。

## 本地运行

```bash
cd okx-shield
python3 -m http.server 8931 --bind 127.0.0.1
# 打开 http://127.0.0.1:8931/
```

也可以用任何静态托管（GitHub Pages 等）直接部署三个文件：
`index.html`、`app.js`、`style.css`。无构建步骤，无依赖。

## 如何验证

### 1. 静态站能跑（已验证 ✅）

```bash
node --check app.js            # 语法通过
python3 -m http.server 8931    # 本地起服
curl http://127.0.0.1:8931/index.html   # 200
curl http://127.0.0.1:8931/app.js      # 200
curl http://127.0.0.1:8931/style.css   # 200
```

### 2. 域名启发式逻辑（已验证 ✅，10/10 通过）

```bash
node /tmp/test_domain.mjs
```

- 已公开记录的钓鱼域名（`okx-web3-tron-usdt-00000008.pages.dev`、
  `app-xlayer.com`、`okxscam.com`）→ critical
- 官方域名（`okx.com`、`web3.okx.com`、`xlayer.tech`）→ official
- 仿冒组合（`okx-support-verify-2026.xyz`、`login-okx-bonus.pages.dev`）→ strong / critical
- 无品牌词域名 → none（不误判）

### 3. 端到端验证集跑通（已验证 ✅，14/14，2026-12-02 08:48）

```bash
node test.mjs --deep   # 真 RPC + 全验证集，退出码 0 为全部通过
```

- 钓鱼域名 A1–A5 全部判高风险（10 分）；官方域名 B1–B2 与正常地址 B3–B6、B8–B10 全部判低风险（100 分）。
- 无效输入优雅报错，不抛未捕获异常。
- USDT 深度溯源：二分查找首次活动区块 #10,728（18.0 秒，约 27 次 RPC 调用），判低 100 分。
- 真实交易哈希（0x23d8d24a…ae8f8182f，USDT 近 90 块内 Transfer）单独验证通过，判低 100 分。
- 完整记录见 `verification-set.md` C 节；结果 JSON 在 `/tmp/okx-test-results.json`。
- 测试中修掉的两个真 bug（见“修掉的 bug”一节）：R2 合约 nonce 误判、R3/R4 双向统计误判；修后重跑 16/16 通过。

### 4. X Layer 公开 RPC 只读链路（已验证 ✅，2026-12-02 08:40 复测通过）

2026-12-02 04:50–05:05（北京时间）本机 VM 上实测曾全部超时：

| 测试 | 结果 |
|------|------|
| `eth_chainId` → `https://rpc.xlayer.tech`（10 秒超时） | 超时，0 字节返回 |
| `eth_chainId` → `https://rpc.xlayer.tech`（40 秒超时） | 超时，0 字节返回 |
| `eth_blockNumber` → `https://rpc.xlayer.tech`（40 秒超时） | 超时，0 字节返回 |
| `eth_chainId` → `https://testrpc.xlayer.tech/terigon`（40 秒超时） | 超时，0 字节返回 |
| `eth_chainId` → `https://xlayer.drpc.org`（40 秒超时） | 超时，0 字节返回 |
| `eth_chainId` → `https://cloudflare-eth.com`（40 秒超时） | 超时，0 字节返回 |
| `eth_chainId` → `https://eth.llamarpc.com`（40 秒超时） | 超时，0 字节返回 |
| POST → `https://httpbin.org/post`（15 秒超时） | 超时，0 字节返回 |
| GET → `https://httpbin.org/get` | ✅ 正常返回 |
| GET → `https://example.com` | ✅ 200 |

当时结论：本机 VM 的出网代理能建 TLS、能发请求、GET 正常，但所有 JSON POST 请求都收不到任何响应字节（连 httpbin.org 的 POST 也一样）。`curl -v` 显示 TLS 握手成功、请求已发出，之后 0 字节返回直至超时。

**2026-12-02 08:40 复测：POST 已通。** `eth_chainId` 返回 `0xc4`（196），`eth_blockNumber` 正常，`eth_getCode` / `eth_getTransactionCount` / `eth_getBalance` / `eth_getLogs` 均正常返回。全部 14 条验证样本均用真实 RPC 跑通（见第 3 节），不再需要“在他本机 Chrome 补做”。

**RPC 的两个实测限制（代码已适配，见“修掉的 bug”）：**

- `eth_getLogs` 单次查询 block range ≤ 100 块（超了报 `block range greater than 100 max`）；且 toBlock 用 `'latest'` 时链在推进会把范围撑过 100 而报错。代码改用显式 toBlock（已取到的最新块号）+ 窗口 ladder [1000, 500, 90]，成功后逐条串行向前扩展到最多 10 个窗口，总覆盖约 900 块（约 30 分钟）。
- 并发批量 JSON-RPC 调用会被限流（实测 9 条一批时第 6 条起报 `over rate limit`）；串行逐条调用 10/10 通过。扩展窗口已改串行，单条失败即停、不报错。

应用设计运行在**用户浏览器**里（或部署后的 GitHub Pages 上），那里的网络不走这台 VM 的出网代理。应用内单次 RPC 调用有 15 秒超时与明确报错，查不到就明说查不到，不伪造结果。

## 规则说明（全部公开、可解释，见 `app.js`）

分数 = 100 起步，逐条规则扣分；每项扣分都附证据与 OKX 浏览器链接。

| 规则 | 内容 | 扣分 |
|------|------|------|
| R1 新部署合约 | 合约首次活动在 7 天内 / 30 天内（须勾选“深度溯源”才查） | 30 / 15 |
| R2 交易次数极少 | 只对钱包地址：发出交易 < 3 笔；合约地址的 eth_getTransactionCount 是 nonce 而非交易次数，本项不扣分 | 10 |
| R3 无限授权 | 该地址作为授权方发出的无限授权（额度 2^256-1），只计授权方方向 | 15/条，上限 30 |
| R4 授权对象为合约 | 该地址作为授权方、授权对象为合约的记录，只计授权方方向 | 5/条，上限 10 |
| R5 域名仿冒信号 | critical / strong / weak（品牌词+免费托管后缀、连字符堆叠、可疑顶级域等） | 40 / 25 / 10 |
| R6 已知钓鱼记录匹配 | 地址或域名命中已公开记录的钓鱼库 | 50，直接判高风险 |
| R7 TapeOut 生态关联 | 地址是已复核的 TapeOut 合约时仅作信息展示，不加分、不扣分 | 0 |

定级：≥ 80 低风险，50–79 中风险，< 50 高风险；R6 命中直接判高风险。
**绝不输出无法解释的“AI 评分”，绝不编造准确率数字。**

## 修掉的 bug（2026-12-02 测试轮，如实记录）

1. **R2 合约 nonce 误判**：`eth_getTransactionCount` 对合约地址返回的是合约 nonce（创建过的合约数 + 1），不是交易次数。旧版用它判“合约交易 < 5 扣 15 分”，USDT 合约（nonce=1）会被错扣。已修：R2 只对钱包地址生效，合约本项记 info、不扣分，新旧程度改由 R1（部署时间）判断。
2. **R3/R4 双向统计误判**：旧版把“别人授权给该地址”的记录也算成该地址自身的风险。实测 USDT0/USDC 近 900 块内各有 13/12 条 max 授权，全是用户授权给代币合约做跨链铸造（正常业务），旧版误扣 35 分、把两个正常合约判成中风险。已修：R3/R4 只计授权方方向（该地址发出的授权），反方向不计入；怀疑某地址是盗取者时，请到 OKX 浏览器看是谁授权给了它。
3. **eth_getLogs 窗口超限致整单失败**：旧版默认窗口 100,000 块、下限 5,000 块，而公开 RPC 单次限 100 块，任何地址检查都会在授权查询一步抛错、整单失败。已修：显式 toBlock + 窗口 ladder [1000, 500, 90]，成功后逐条串行向前扩展到最多 10 个窗口（总覆盖约 900 块）。
4. **批量调用触发限流**：旧版用一次批量调用扩展窗口，实测 9 条一批时第 6 条起报 `over rate limit`，扩展静默失败、覆盖只剩 90 块。已修：扩展改串行逐条，单条失败即停、保留已有结果。

## 域名仿冒检查

输入链接时拆解域名，检查：品牌词（okx / xlayer / tapeout 等）+ 免费托管后缀
（pages.dev、vercel.app 等）、品牌词只在子域名、连字符堆叠、数字替字母
（0kx）、punycode、可疑顶级域、品牌词+诱导词（claim / airdrop / verify）。
命中后给出到 [PhishDestroy 公开查询页](https://phishdestroy.io/) 的引用链接
（只引用，不爬取）。启发式不是黑名单：命中只说明“像钓鱼”，没命中也不等于安全。

## TapeOut 生态地址

`app.js` 里的 `TAPEOUT_FACTORY_ADDRESS` / `TAPEOUT_MARKET_ADDRESS` 目前为 `null`，
即“待链上复核”。第三方文章给出的候选地址未经 OKX 浏览器核实，**不得写入代码**；
另有浏览器任务正在 OKX 浏览器上复核，结果出来后由人工填入。

## 已知限制（诚实写在前面）

- 验证集 14/20（见 verification-set.md）：钓鱼样本只有 5 条域名，地址样本 0 条——三路公开来源（ScamSniffer 5 条、PhishDestroy indicators、GACS 8 条）逐个在 X Layer 浏览器上核查后全部 0 交易，已收口、不编造。地址黑名单路径（`KNOWN_BAD_ADDRESSES` / R6 地址命中）代码已实现但无已核实样本覆盖。
- 首次活动区块默认不做深度溯源（勾选后才用二分查找，约 20 次 RPC 调用）；未溯源时 R1 按“未知”处理，不扣分也不加分。
- 授权记录只查最近约 900 个区块内该地址作为授权方发出的 `Approval` 事件（公开 RPC 单次限 100 块，串行扩展到 10 个窗口）；更早的授权请到 OKX 浏览器核对。
- R3/R4 只计授权方方向：别人授权给该地址的记录不计入（见“修掉的 bug”第 2 条）。
- `permit` 是链下签名，链上只能看到它被使用后的 `TransferFrom`，本工具不声称能直接检出未使用的 permit 授权。
- 域名检查是启发式，不是黑名单。
- TapeOut 工厂 / 处理器合约地址尚待链上复核，复核前不在代码与结果里显示；提交表单真实链接待从官网点提交按钮获取（见 OKX-选题.md 第二节）。
- 资金快进快出等需要转账图谱的规则尚未实现（不在本版本里假装有）。
- 本机 VM 的 JSON POST 在 2026-12-02 04:50–05:05 曾全部超时，08:40 复测已通；用户浏览器里的网络不走这台 VM 的代理。

## 文件清单

| 文件 | 说明 |
|------|------|
| `index.html` | 页面结构：输入框、选项、结果区、规则说明 |
| `app.js` | 全部逻辑：JSON-RPC 调用、规则打分、域名启发式、渲染 |
| `style.css` | 深色简洁样式 |
| `README.md` | 本文件：如何跑、如何验证、规则、限制 |
| `verification-set.md` | 验证集（14/20 已定格：5 钓鱼域名 + 9 正常样本，逐条贴来源；跑通记录见 C 节） |
| `test.mjs` | 代码级测试：`node test.mjs --deep`，真 RPC 跑全验证集，退出码 0 为全部通过 |
| `demo-script.md` | 演示视频脚本（3 分钟内，分镜 + 旁白稿） |

## 比赛信息

- 比赛：OKX Crypto Hackathon（X Layer TapeOut Accelerate），奖金池 100,000 USDT
- 官网：https://web3.okx.com/xlayer/build-x-series
- 提交截止：北京时间 2026-12-08 07:59（2026-12-07 23:59 UTC）；目标 12-07 白天提交
- 参赛身份：BA Clark（别名 BAClark），KellyEsparza1889@outlook.com，Sacramento, CA 95821
- 交付物进度见 `../OKX-选题.md` 第七节
