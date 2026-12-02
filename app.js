/* ============================================================================
 * XLayer Shield — X Layer 链上风险预警（骨架版本）
 *
 * 原则：
 *  1. 纯前端、零后端、零钱包、零写操作。所有链上事实都来自 X Layer 公开 RPC
 *     的只读 JSON-RPC 调用，不用任何需要 API key 的服务。
 *  2. 评分 = 100 起步、逐条公开规则扣分。每项扣分都有证据与 OKX 浏览器链接。
 *     绝不输出无法解释的 "AI 评分"，绝不编造准确率数字。
 *  3. TapeOut 工厂 / 处理器合约地址在复核通过前一律不写死（见下方常量）。
 * ========================================================================== */

'use strict';

/* ---------------- 配置 ---------------- */
const RPC_URL = 'https://rpc.xlayer.tech';      // X Layer 主网公开 RPC
const CHAIN_ID = 196;                          // 0xc4
const CHAIN_ID_HEX = '0xc4';
const EXPLORER = 'https://www.okx.com/web3/explorer/xlayer';
const RPC_TIMEOUT_MS = 15000;                  // 单次 RPC 调用超时
// eth_getLogs 单次查询范围限制（实测）：rpc.xlayer.tech 要求 block range ≤ 100，
// 且 toBlock 用 'latest' 时链在推进会把范围撑过 100 而报错；因此一律用显式
// toBlock（已取到的最新块号）固定范围。窗口按 ladder 逐级缩小；成功后用批量
// 再向前扫最多 MAX_BACK_WINDOWS 个同尺寸窗口扩展覆盖。
const LOG_WINDOW_LADDER = [1000, 500, 90];      // 单次 eth_getLogs 查询窗口（块）
const LOG_MAX_BACK_WINDOWS = 10;                // 向前扩展的同尺寸窗口数（含首个窗口）

// TapeOut 在 X Layer 的工厂 / 处理器合约地址：待链上复核。
// 第三方文章给出的候选地址未经 OKX 浏览器核实，复核通过前不得写入此处。
// 另有浏览器任务正在 OKX 浏览器上复核，结果出来后由人工填入。
const TAPEOUT_FACTORY_ADDRESS = null;          // 待链上复核
const TAPEOUT_MARKET_ADDRESS = null;           // 待链上复核

// 已公开记录的钓鱼域名（来源见 verification-set.md；每条都有公开出处）。
// 命中即直接判高风险。只收已公开记录的，不凭猜测加。
const KNOWN_BAD_DOMAINS = [
  { host: 'okx-web3-tron-usdt-00000008.pages.dev',
    source: 'https://phishdestroy.io/domain/okx-web3-tron-usdt-00000008.pages.dev/' },
  { host: 'app-xlayer.com',
    source: 'https://phishdestroy.io/domain/app-xlayer.com/' },
  { host: 'okxscam.com',
    source: 'https://phishdestroy.io/domain/okxscam.com/' },
  { host: 'web3-okx-trc20-usdt-wellk.pages.dev',
    source: 'https://phishdestroy.io/domain/web3-okx-trc20-usdt-wellk.pages.dev/' },
  { host: 'okx-web-client.pages.dev',
    source: 'https://phishdestroy.io/domain/okx-web-client.pages.dev/' },
];
// 已公开记录的钓鱼地址：验证集建立前为空，样本填入 verification-set.md 后同步到这里。
const KNOWN_BAD_ADDRESSES = []; // 例：{ address: '0x…', source: 'https://…' }

/* ---------------- 工具 ---------------- */
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hexToInt = (h) => (h === null || h === undefined ? null : parseInt(h, 16));
const isAddress = (s) => /^0x[0-9a-fA-F]{40}$/.test(s || '');
const isTxHash = (s) => /^0x[0-9a-fA-F]{64}$/.test(s || '');
const padTopic = (addr) => '0x000000000000000000000000' + addr.slice(2).toLowerCase();
const explorerAddress = (a) => `${EXPLORER}/address/${a}`;
const explorerTx = (h) => `${EXPLORER}/tx/${h}`;
const explorerBlock = (n) => `${EXPLORER}/block/${n}`;
const phishDestroyLink = (host) => `https://phishdestroy.io/domain/${host}/`;
const shortAddr = (a) => a ? a.slice(0, 6) + '…' + a.slice(-4) : a;
const fmtOKB = (weiHex) => {
  try {
    const wei = BigInt(weiHex);
    const whole = wei / 10n ** 18n;
    const frac = (wei % 10n ** 18n).toString().padStart(18, '0').slice(0, 4);
    return `${whole}.${frac} OKB`;
  } catch { return '—'; }
};
const fmtTime = (unixSec) => new Date(unixSec * 1000).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let rpcId = 0;

/** 单次 JSON-RPC 调用（带超时）。失败时抛错，由上层展示。 */
async function rpc(method, params = []) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), RPC_TIMEOUT_MS);
  try {
    const res = await fetch(RPC_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method, params, id: ++rpcId }),
      signal: ctl.signal,
    });
    if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
    const json = await res.json();
    if (json.error) throw new Error(`RPC 错误 ${json.error.code}: ${json.error.message}`);
    return json.result;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`RPC 调用超时（>${RPC_TIMEOUT_MS / 1000} 秒无响应）：${method}`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** 批量 JSON-RPC 调用（一次 HTTP 往返发多条；失败则逐条重试一次）。 */
async function rpcBatch(calls) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), RPC_TIMEOUT_MS);
  try {
    const body = calls.map(([method, params]) => ({ jsonrpc: '2.0', method, params, id: ++rpcId }));
    const res = await fetch(RPC_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
    const json = await res.json();
    const arr = Array.isArray(json) ? json : [json];
    return arr.map((r) => {
      if (r.error) throw new Error(`RPC 错误 ${r.error.code}: ${r.error.message}`);
      return r.result;
    });
  } catch (e) {
    // 批量不支持时退回逐条调用
    const out = [];
    for (const [method, params] of calls) out.push(await rpc(method, params));
    return out;
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- 域名仿冒启发式 ---------------- */
const BRAND_WORDS = ['okx', 'xlayer', 'x-layer', 'tapeout', 'okex', 'web3'];
const OFFICIAL_HOSTS = ['okx.com', 'web3.okx.com', 'xlayer.tech', 'tapeout.net'];
const FREE_HOST_SUFFIXES = [
  'pages.dev', 'vercel.app', 'netlify.app', 'github.io', 'web.app',
  'firebaseapp.com', 'workers.dev', 'repl.co', 'glitch.me', 'onrender.com',
  'streamlit.app', 'surge.sh', 'neocities.org', 'weebly.com', 'wixsite.com',
];
const SUSPICIOUS_TLDS = ['xyz', 'top', 'buzz', 'click', 'live', 'online', 'site', 'icu', 'sbs'];

/**
 * 对一个主机名做品牌仿冒启发式检查。返回 { level, signals[] }。
 * level: 'official' | 'none' | 'weak' | 'strong' | 'critical'
 * 这是启发式，不是黑名单：命中只说明"像钓鱼"，不等于定罪。
 */
function checkDomain(hostRaw) {
  const host = (hostRaw || '').toLowerCase().replace(/^www\./, '');
  const signals = [];
  if (!host) return { level: 'none', signals, host };

  const isOfficial = OFFICIAL_HOSTS.some((o) => host === o || host.endsWith('.' + o));
  if (isOfficial) {
    return { level: 'official', signals: [{ text: '官方域名', detail: `${host} 属于 OKX / X Layer / TapeOut 官方域名。` }], host };
  }

  const hasBrand = BRAND_WORDS.some((b) => host.includes(b));
  const freeSuffix = FREE_HOST_SUFFIXES.find((s) => host.endsWith('.' + s) || host === s);
  const tld = host.split('.').pop();
  const hyphenCount = (host.match(/-/g) || []).length;
  const labels = host.split('.');
  const brandLabel = labels.find((l) => BRAND_WORDS.some((b) => l.includes(b)));

  // 已公开记录的钓鱼域名：直接命中
  const known = KNOWN_BAD_DOMAINS.find((k) => host === k.host || host.endsWith('.' + k.host));
  if (known) {
    signals.push({ text: '已公开记录的钓鱼域名', detail: `该域名在 PhishDestroy 有公开钓鱼记录。`, link: known.source });
  }
  // 数字替字母的仿冒：0kx / okex 变形
  if (/\b0kx\b/.test(host) || host.includes('0kx') || host.includes('okx0') || host.includes('0kex')) {
    signals.push({ text: '品牌词被数字替换', detail: '用 0 代替 o 等变形是典型仿冒手法。' });
  }
  // punycode
  if (host.includes('xn--')) {
    signals.push({ text: '含 punycode（xn--）', detail: '国际化域名常被用来伪装成品牌域名。' });
  }
  // 免费托管后缀 + 品牌词：最典型的钓鱼站组合
  if (hasBrand && freeSuffix) {
    signals.push({ text: `品牌词 + 免费托管后缀 .${freeSuffix}`, detail: '官方不会把站点放在 pages.dev / vercel.app 这类免费托管上。' });
  }
  // 品牌词不在主域名、只在子域名里（okx.随机域名.com）
  if (brandLabel && labels.indexOf(brandLabel) < labels.length - 2) {
    signals.push({ text: '品牌词只出现在子域名', detail: `主域名是 ${labels.slice(-2).join('.')}，品牌词 ${brandLabel} 只是它的子域名。` });
  }
  // 连字符堆叠：okx-web3-tron-usdt-00000008
  if (hasBrand && hyphenCount >= 3) {
    signals.push({ text: `连字符堆叠（${hyphenCount} 个 -）`, detail: '品牌词 + 多个连字符 + 随机词/数字是钓鱼站的常见命名。' });
  }
  // 可疑顶级域 + 品牌词
  if (hasBrand && SUSPICIOUS_TLDS.includes(tld)) {
    signals.push({ text: `品牌词 + 可疑顶级域 .${tld}`, detail: '官方域名不会用这类低价顶级域。' });
  }
  // 品牌词 + 诱导词
  if (hasBrand && /(claim|airdrop|verify|wallet|connect|bonus|gift|free|support|login)/.test(host)) {
    signals.push({ text: '品牌词 + 诱导词', detail: '域名里同时出现品牌词和 claim / airdrop / verify 等诱导词。' });
  }
  // 域名里完全没有品牌词：无法从域名判断
  if (!hasBrand && signals.length === 0) {
    return { level: 'none', signals: [{ text: '域名无品牌仿冒信号', detail: '域名里没有 okx / xlayer 等品牌词，启发式无法判断；仍需核对链上地址。' }], host };
  }

  // 定级：已知记录或"免费托管+品牌"为 critical；其余按信号数
  let level = 'weak';
  if (known || (hasBrand && freeSuffix)) level = 'critical';
  else if (signals.length >= 2) level = 'strong';
  else if (signals.length === 1) level = 'weak';
  return { level, signals, host };
}

/* ---------------- 评分规则 ----------------
 * 每条规则：{ id, name, points（扣分，正数）, status, detail, evidence[] }
 * status: 'hit'（命中扣分）/ 'ok'（未命中）/ 'info'（仅提示不扣分）/ 'unknown'（查不到）
 * 分数 = 100 - 命中扣分之和；等级：>=80 低 / 50–79 中 / <50 高；已知钓鱼命中直接判高。
 */
function rule(id, name, points, status, detail, evidence = []) {
  return { id, name, points, status, detail, evidence };
}

const RULES_DOC = [
  ['R1', '新部署合约', '合约首次活动在 7 天内扣 30 分，30 天内扣 15 分。未做深度溯源时为“未知”，不扣分。'],
  ['R2', '交易次数极少', '只对钱包地址：发出交易 < 3 笔扣 10 分。合约地址的 eth_getTransactionCount 返回的是 nonce 而非交易次数，本项不扣分。'],
  ['R3', '无限授权（approve max）', '该地址作为授权方发出的无限授权（额度 2^256-1）：每条扣 15 分，上限 30 分。只计授权方方向——别人授权给该地址不计入。'],
  ['R4', '授权对象为合约', '该地址作为授权方、授权对象为合约的记录：每条扣 5 分，上限 10 分（授权给合约比授权给钱包更危险）。只计授权方方向。'],
  ['R5', '域名仿冒信号', 'critical 扣 40 分，strong 扣 25 分，weak 扣 10 分。'],
  ['R6', '已知钓鱼记录匹配', '地址或域名命中已公开记录的钓鱼库，直接判高风险（扣 50 分）。'],
  ['R7', 'TapeOut 生态关联', '地址是已复核的 TapeOut 工厂/处理器合约时仅作信息展示，不加分、不扣分；复核前不显示。'],
];

/* ---------------- 链上查询 ---------------- */
const APPROVAL_TOPIC = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925'; // Approval(address,address,uint256)
const MAX_UINT256_HEX = '0x' + 'f'.repeat(64);

/** 查地址的当前状态：是否合约、交易数、余额。 */
async function fetchAddressState(address) {
  const [code, txCountHex, balanceHex] = await rpcBatch([
    ['eth_getCode', [address, 'latest']],
    ['eth_getTransactionCount', [address, 'latest']],
    ['eth_getBalance', [address, 'latest']],
  ]);
  return {
    isContract: code && code !== '0x' && code !== '0x0',
    codeLen: code ? (code.length - 2) / 2 : 0,
    txCount: hexToInt(txCountHex),
    balanceHex,
  };
}

/** 查最近窗口内的 Approval 事件——只查该地址作为授权方（owner）发出的授权。
 * 返回 { logs, window（实际覆盖的总块数）, fromBlockNum }。
 * 为什么只查 owner 方向：R3/R4 问的是“这个地址把授权给出去了吗”，风险属于
 * 授权方自己的资金。反方向（别人授权给该地址）反映的是别人对它的信任——
 * 对 USDT0/USDC 这类代币合约，被授权是其正常业务（跨链铸造/桥接），计入
 * 会把正常合约误判为中风险（2026-12-02 实测：USDT0/USDC 各 13 条 max
 * 授权全是用户授权给代币合约，被旧版双向统计误扣 35 分）。怀疑某地址是
 * 盗取者时，请到 OKX 浏览器看是谁授权给了它。
 * 公开 RPC 单次 eth_getLogs 限 100 块：先按 ladder 找一个能用的窗口尺寸，
 * 再逐条串行把同尺寸窗口向前扩展到最多 LOG_MAX_BACK_WINDOWS 个，
 * 总覆盖约 900 块（约 30 分钟）。更早的授权请到 OKX 浏览器核对。 */
async function fetchApprovals(address, latestBlock) {
  const toBlockHex = (n) => '0x' + Math.max(0, n).toString(16);
  for (const w of LOG_WINDOW_LADDER) {
    // 先试单个窗口能否查通
    try {
      const probe = await rpc('eth_getLogs', [{ fromBlock: toBlockHex(latestBlock - w), toBlock: toBlockHex(latestBlock), topics: [APPROVAL_TOPIC, padTopic(address)] }]);
      // 能查通：再逐个向前扩展窗口。注意：公开 RPC 对并发批量调用限流
      // （实测 9 条一批时第 6 条起报 over rate limit），扩展必须逐条串行，
      // 单条失败即停止扩展、保留已有结果，不报错。
      let logs = [...(probe || [])];
      let covered = w;
      for (let i = 1; i < LOG_MAX_BACK_WINDOWS; i++) {
        const hi = latestBlock - i * w;
        const lo = hi - w;
        if (lo < 0) break;
        try {
          const more = await rpc('eth_getLogs', [{ fromBlock: toBlockHex(lo), toBlock: toBlockHex(hi), topics: [APPROVAL_TOPIC, padTopic(address)] }]);
          logs.push(...(more || []));
          covered = w * (i + 1);
        } catch (e) {
          break; // 扩展失败不致命：保留已有窗口的结果
        }
      }
      return { logs, window: covered, fromBlockNum: latestBlock - covered };
    } catch (e) {
      // 该窗口尺寸被拒，换更小的再试
      continue;
    }
  }
  throw new Error('eth_getLogs 多次重试失败：公开 RPC 限制了日志查询范围（实测单次 ≤100 块）');
}

/** 二分查找首次活动区块：合约按 code 首次非空，钱包按 nonce 首次 > 0（即首次对外交易）。 */
async function findFirstActivityBlock(address, isContract, latestBlock, onStep) {
  let lo = 0, hi = latestBlock, probes = 0;
  const probe = async (block) => {
    probes++;
    if (isContract) {
      const code = await rpc('eth_getCode', [address, '0x' + block.toString(16)]);
      return code && code !== '0x' && code !== '0x0';
    }
    const n = await rpc('eth_getTransactionCount', [address, '0x' + block.toString(16)]);
    return hexToInt(n) > 0;
  };
  // 先确认最新块有活动，否则说明从未活动
  if (!(await probe(hi))) return { firstBlock: null, probes, note: '该地址至今没有任何链上活动（合约未部署 / 钱包未发过交易）' };
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const active = await probe(mid);
    if (onStep) onStep(probes, mid, active);
    if (active) hi = mid; else lo = mid + 1;
  }
  const block = await rpc('eth_getBlockByNumber', ['0x' + lo.toString(16), false]);
  return { firstBlock: lo, firstBlockTime: hexToInt(block.timestamp), probes };
}

/* ---------------- 主流程 ---------------- */
function setStatus(text, progress = '') {
  $('status-card').classList.remove('hidden');
  $('status').textContent = text;
  $('progress').textContent = progress;
}

async function runCheck(rawInput) {
  const input = (rawInput || '').trim();
  $('result-card').classList.add('hidden');
  $('check-btn').disabled = true;
  const deepTrace = $('deep-trace').checked;
  const facts = [];       // { k, v, link? }
  const rules = [];
  let domainResult = null;
  let subjectAddress = null; // 本次评分的主体地址
  let score = 100;
  let forcedHigh = false;

  try {
    // ---- 解析输入 ----
    let inputKind = '';
    let urlObj = null;
    let txHash = null;
    if (isAddress(input)) { inputKind = 'address'; subjectAddress = input.toLowerCase(); }
    else if (isTxHash(input)) { inputKind = 'tx'; txHash = input.toLowerCase(); }
    else if (/^https?:\/\//i.test(input)) {
      inputKind = 'url';
      try { urlObj = new URL(input); } catch { throw new Error('链接解析失败：请粘贴完整的 https:// 链接。'); }
      // 链接里可能嵌着地址（钓鱼链接常带受害者地址参数），有就一并查
      const m = input.match(/0x[0-9a-fA-F]{40}/);
      if (m) subjectAddress = m[0].toLowerCase();
    } else {
      throw new Error('无法识别输入：请粘贴 X Layer 地址（0x…40 位）、交易哈希（0x…64 位）或完整链接。');
    }

    setStatus('正在连接 X Layer 公开 RPC…');
    const latestHex = await rpc('eth_blockNumber', []);
    const latestBlock = hexToInt(latestHex);
    facts.push({ k: '链', v: `X Layer 主网（Chain ID 196）`, link: EXPLORER });
    facts.push({ k: '当前区块', v: `#${latestBlock.toLocaleString()}`, link: explorerBlock(latestBlock) });

    // ---- 交易哈希：先取交易，再查其目标地址 ----
    if (inputKind === 'tx') {
      setStatus('正在取交易详情…');
      const tx = await rpc('eth_getTransactionByHash', [txHash]);
      if (!tx) throw new Error('该交易哈希在 X Layer 上不存在（可能哈希有误或交易尚未上链）。');
      facts.push({ k: '交易哈希', v: txHash, link: explorerTx(txHash) });
      facts.push({ k: '发送方', v: tx.from, link: explorerAddress(tx.from) });
      facts.push({ k: '接收方', v: tx.to || '（合约创建交易，无接收方）', link: tx.to ? explorerAddress(tx.to) : null });
      facts.push({ k: '所在区块', v: `#${hexToInt(tx.blockNumber).toLocaleString()}`, link: explorerBlock(hexToInt(tx.blockNumber)) });
      subjectAddress = (tx.to || tx.from).toLowerCase();
    }

    // ---- 链接：先做域名检查 ----
    if (inputKind === 'url') {
      domainResult = checkDomain(urlObj.hostname);
      facts.push({ k: '链接', v: input });
      facts.push({ k: '域名', v: domainResult.host, link: phishDestroyLink(domainResult.host) });
      const d = domainResult;
      if (d.level === 'official') {
        rules.push(rule('R5', '域名仿冒信号', 0, 'ok', '官方域名，未发现仿冒信号。'));
      } else if (d.level === 'none') {
        rules.push(rule('R5', '域名仿冒信号', 0, 'info', '域名无品牌仿冒信号（启发式无法判断），仍需核对链上地址。'));
      } else {
        const pts = d.level === 'critical' ? 40 : d.level === 'strong' ? 25 : 10;
        rules.push(rule('R5', '域名仿冒信号', pts, 'hit',
          `命中 ${d.signals.length} 条仿冒信号：${d.signals.map((s) => s.text).join('；')}。`,
          [{ label: 'PhishDestroy 公开查询页', href: phishDestroyLink(d.host) }]));
        if (d.level === 'critical') forcedHigh = true;
      }
      if (KNOWN_BAD_DOMAINS.some((k) => d.host === k.host || d.host.endsWith('.' + k.host))) {
        rules.push(rule('R6', '已知钓鱼记录匹配', 50, 'hit',
          '该域名在 PhishDestroy 有公开钓鱼记录。',
          [{ label: '公开记录', href: phishDestroyLink(d.host) }]));
        forcedHigh = true;
      }
    }

    // ---- 地址：链上事实 ----
    if (subjectAddress) {
      setStatus('正在查地址链上状态…', 'eth_getCode / eth_getTransactionCount / eth_getBalance');
      const st = await fetchAddressState(subjectAddress);
      facts.push({ k: '检查地址', v: subjectAddress, link: explorerAddress(subjectAddress) });
      facts.push({ k: '类型', v: st.isContract ? `合约（字节码 ${st.codeLen.toLocaleString()} 字节）` : '钱包地址（EOA）' });
      facts.push({ k: '交易次数', v: String(st.txCount) });
      facts.push({ k: '余额', v: fmtOKB(st.balanceHex) });

      // 已知钓鱼地址
      const knownAddr = KNOWN_BAD_ADDRESSES.find((k) => k.address.toLowerCase() === subjectAddress);
      if (knownAddr) {
        rules.push(rule('R6', '已知钓鱼记录匹配', 50, 'hit', '该地址在已公开记录的钓鱼库中。',
          [{ label: '公开记录', href: knownAddr.source }]));
        forcedHigh = true;
      }

      // R2 交易次数：只对钱包地址有效。合约地址的 eth_getTransactionCount
      // 返回的是合约 nonce（创建过的合约数 + 1），不是交易次数，不能当作
      // “交易极少”的证据；对合约本项不扣分，改由 R1（部署时间）判断新旧。
      if (st.isContract) {
        rules.push(rule('R2', '交易次数极少', 0, 'info',
          '合约地址的 eth_getTransactionCount 返回的是合约 nonce，不是交易次数，本项不扣分；新旧程度看 R1 部署时间。'));
      } else if (st.txCount > 0 && st.txCount < 3) {
        rules.push(rule('R2', '交易次数极少', 10, 'hit', `该钱包至今只发过 ${st.txCount} 笔交易。`,
          [{ label: 'OKX 浏览器地址页', href: explorerAddress(subjectAddress) }]));
      } else if (!st.isContract && st.txCount === 0) {
        rules.push(rule('R2', '交易次数极少', 0, 'info', '该钱包至今未发过任何交易（空地址 / 从未使用）。'));
      } else {
        rules.push(rule('R2', '交易次数极少', 0, 'ok', `交易次数 ${st.txCount}，未触发“极少”阈值。`));
      }

      // R1 首次活动（深度溯源可选）
      if (deepTrace) {
        setStatus('正在二分查找首次活动区块…', '约 20 次 RPC 调用，请稍候');
        const first = await findFirstActivityBlock(subjectAddress, st.isContract, latestBlock,
          (p, mid, active) => { $('progress').textContent = `已探测 ${p} 次，当前二分点 #${mid.toLocaleString()}：${active ? '已有活动' : '尚无活动'}`; });
        if (first.firstBlock === null) {
          rules.push(rule('R1', '新部署合约', 0, 'info', first.note));
        } else {
          const ageDays = (Date.now() / 1000 - first.firstBlockTime) / 86400;
          facts.push({ k: '首次活动区块', v: `#${first.firstBlock.toLocaleString()}（${fmtTime(first.firstBlockTime)}）`, link: explorerBlock(first.firstBlock) });
          facts.push({ k: '首次活动距今', v: st.isContract ? `合约部署约 ${ageDays.toFixed(1)} 天前` : `首次对外交易约 ${ageDays.toFixed(1)} 天前` });
          if (st.isContract && ageDays <= 7) {
            rules.push(rule('R1', '新部署合约', 30, 'hit', `合约部署仅 ${ageDays.toFixed(1)} 天前，属新部署合约。`,
              [{ label: '首次活动区块', href: explorerBlock(first.firstBlock) }]));
          } else if (st.isContract && ageDays <= 30) {
            rules.push(rule('R1', '新部署合约', 15, 'hit', `合约部署约 ${ageDays.toFixed(1)} 天前，仍在 30 天内。`,
              [{ label: '首次活动区块', href: explorerBlock(first.firstBlock) }]));
          } else {
            rules.push(rule('R1', '新部署合约', 0, 'ok', st.isContract ? `合约已部署 ${ageDays.toFixed(0)} 天，不算新部署。` : '非合约地址，本规则不适用。'));
          }
        }
      } else {
        rules.push(rule('R1', '新部署合约', 0, 'unknown',
          '未做深度溯源：勾选“深度溯源首次活动区块”后才会查部署时间。本项不扣分。',
          [{ label: 'OKX 浏览器地址页（人工核对部署时间）', href: explorerAddress(subjectAddress) }]));
      }

      // R3/R4 授权记录
      setStatus('正在查近期授权记录…', `eth_getLogs（Approval 事件，公开 RPC 单次限 100 块，向前最多扩展 ${LOG_MAX_BACK_WINDOWS} 个窗口）`);
      const { logs, window } = await fetchApprovals(subjectAddress, latestBlock);
      facts.push({ k: '近期授权记录', v: `最近 ${window.toLocaleString()} 个区块内该地址作为授权方发出的 ${logs.length} 条 Approval 事件` });
      const maxApprovals = logs.filter((l) => (l.data || '').toLowerCase() === MAX_UINT256_HEX);
      if (maxApprovals.length > 0) {
        const pts = Math.min(30, 15 * maxApprovals.length);
        rules.push(rule('R3', '无限授权（approve max）', pts, 'hit',
          `该地址作为授权方发出了 ${maxApprovals.length} 条额度为最大值 2^256-1 的授权（无限授权），一旦授权对象作恶可转走该地址的全部对应代币余额。`,
          maxApprovals.slice(0, 3).map((l) => ({ label: `授权交易 ${shortAddr(l.transactionHash)}`, href: explorerTx(l.transactionHash) }))));
      } else {
        rules.push(rule('R3', '无限授权（approve max）', 0, logs.length ? 'ok' : 'info',
          logs.length ? `该地址发出的 ${logs.length} 条授权均非无限额度。` : '该地址最近窗口内未发出 Approval 事件（更早的授权请到浏览器核对）。'));
      }
      // 授权对象是否为合约
      const spenders = [...new Set(logs.map((l) => '0x' + (l.topics[2] || '').slice(26)))].filter(isAddress);
      if (spenders.length > 0) {
        const codes = await rpcBatch(spenders.map((s) => ['eth_getCode', [s, 'latest']]));
        const contractSpenders = spenders.filter((s, i) => codes[i] && codes[i] !== '0x' && codes[i] !== '0x0');
        if (contractSpenders.length > 0) {
          const pts = Math.min(10, 5 * contractSpenders.length);
          rules.push(rule('R4', '授权对象为合约', pts, 'hit',
            `该地址发出的授权中，${contractSpenders.length} 个授权对象是合约地址（${contractSpenders.map(shortAddr).join('、')}），授权给合约比授权给钱包更危险。`,
            contractSpenders.slice(0, 3).map((s) => ({ label: `授权对象 ${shortAddr(s)}`, href: explorerAddress(s) }))));
        } else {
          rules.push(rule('R4', '授权对象为合约', 0, 'ok', '授权对象均为钱包地址，未发现授权给合约。'));
        }
      } else {
        rules.push(rule('R4', '授权对象为合约', 0, 'info', '最近窗口内无授权记录，本项无数据。'));
      }

      // R7 TapeOut 生态关联（地址待复核：复核前不显示、不扣分）
      if (TAPEOUT_FACTORY_ADDRESS && subjectAddress === TAPEOUT_FACTORY_ADDRESS.toLowerCase()) {
        rules.push(rule('R7', 'TapeOut 生态关联', 0, 'info', '该地址是已复核的 TapeOut 工厂合约（生态内地址，仅作信息展示）。'));
      } else if (TAPEOUT_MARKET_ADDRESS && subjectAddress === TAPEOUT_MARKET_ADDRESS.toLowerCase()) {
        rules.push(rule('R7', 'TapeOut 生态关联', 0, 'info', '该地址是已复核的 TapeOut 市场合约（生态内地址，仅作信息展示）。'));
      }
    }

    // ---- 算分与定级 ----
    for (const r of rules) if (r.status === 'hit') score -= r.points;
    score = Math.max(0, score);
    const level = forcedHigh || score < 50 ? 'high' : score < 80 ? 'medium' : 'low';

    renderResult({ input, inputKind, facts, rules, domainResult, score, level });
    // 可分享链接
    history.replaceState(null, '', '#check=' + encodeURIComponent(input));
  } catch (e) {
    setStatus('检查失败', '');
    $('status').innerHTML = `<span class="error">检查失败：${esc(e.message)}</span>`;
    $('progress').textContent = '可能原因：X Layer 公开 RPC 暂时无响应 / 输入有误 / 网络受限。\n可直接到 OKX 浏览器人工核对：' + EXPLORER + '\n（本工具不伪造结果：查不到就明说查不到。）';
  } finally {
    $('check-btn').disabled = false;
  }
}

/* ---------------- 渲染 ---------------- */
function renderResult({ input, inputKind, facts, rules, domainResult, score, level }) {
  $('status-card').classList.add('hidden');
  const card = $('result-card');
  card.classList.remove('hidden');

  const levelText = { high: '高风险', medium: '中风险', low: '低风险' }[level];
  const levelAdvice = {
    high: '不要向该地址转账、不要授权。先到官方渠道核对，确认是钓鱼就向 PhishDestroy / OKX 举报。',
    medium: '谨慎：先小额测试、核对官方渠道，不要做无限授权；确认无误再继续。',
    low: '本次检查未发现明显风险信号。但“低风险”不等于“安全”：转账与授权前仍请通过官方渠道二次核对。',
  }[level];

  $('verdict').innerHTML = `
    <div class="verdict ${level}">
      <h2>${level === 'high' ? '⛔' : level === 'medium' ? '⚠️' : '✅'} ${levelText}</h2>
      <div class="score">规则得分 <b>${score}</b> / 100（100 起步，逐条规则扣分；扣分明细见下）</div>
      <p>${esc(levelAdvice)}</p>
    </div>`;

  $('facts').innerHTML = `<h3>链上事实（直读 X Layer 公开 RPC）</h3>
    <table><tr><th>项目</th><th>事实</th></tr>
    ${facts.map((f) => `<tr><td>${esc(f.k)}</td><td class="mono">${f.link ? `<a href="${esc(f.link)}" target="_blank" rel="noopener">${esc(f.v)}</a>` : esc(f.v)}</td></tr>`).join('')}
    </table>`;

  const order = { hit: 0, unknown: 1, info: 2, ok: 3 };
  const sorted = [...rules].sort((a, b) => order[a.status] - order[b.status]);
  $('rules').innerHTML = `<h3>规则扣分明细（全部公开、可复核）</h3>` + sorted.map((r) => `
    <div class="rule ${r.status === 'hit' ? 'hit' : r.status === 'ok' ? 'ok' : 'info'}">
      <div class="rule-head">${esc(r.id)} · ${esc(r.name)}
        <span class="pts ${r.points === 0 ? 'zero' : ''}">${r.status === 'hit' ? `−${r.points} 分` : r.status === 'unknown' ? '未知' : '0 分'}</span>
      </div>
      <p>${esc(r.detail)}</p>
      ${r.evidence.map((e) => `<div class="evidence">证据：<a href="${esc(e.href)}" target="_blank" rel="noopener">${esc(e.label)}</a></div>`).join('')}
    </div>`).join('');

  $('domain').innerHTML = domainResult ? `<h3>域名仿冒检查</h3>
    <div class="rule ${domainResult.level === 'critical' || domainResult.level === 'strong' ? 'hit' : 'info'}">
      <div class="rule-head">域名 ${esc(domainResult.host)}</div>
      ${domainResult.signals.map((s) => `<p>• <b>${esc(s.text)}</b> — ${esc(s.detail)}${s.link ? ` <a href="${esc(s.link)}" target="_blank" rel="noopener">公开记录</a>` : ''}</p>`).join('')}
      <div class="evidence">交叉引用（只引用，不爬取）：<a href="${esc(phishDestroyLink(domainResult.host))}" target="_blank" rel="noopener">PhishDestroy 公开查询页</a></div>
    </div>` : '';

  $('actions').innerHTML = `<h3>建议动作</h3>
    <ul>
      ${level === 'high' ? '<li>不要转账、不要授权、不要连接钱包。</li><li>如已授权，到 revoke.cash 或 OKX 浏览器核对并取消授权。</li><li>确认是钓鱼后，向 PhishDestroy 与 OKX 举报该域名/地址。</li>' : ''}
      ${level === 'medium' ? '<li>先小额测试，不要做无限授权（approve max）。</li><li>通过官方渠道（OKX 官网 / 官方 X 账号）核对该地址或域名。</li>' : ''}
      ${level === 'low' ? '<li>本次未发现明显风险，但仍建议转账前复核一次官方渠道。</li>' : ''}
      <li>核对官方渠道：<a href="https://www.okx.com/" target="_blank" rel="noopener">OKX 官网</a> · <a href="${EXPLORER}" target="_blank" rel="noopener">OKX X Layer 浏览器</a></li>
    </ul>`;

  const shareUrl = location.href;
  $('share').innerHTML = `<h3>分享这次检查</h3>
    <input type="text" readonly value="${esc(shareUrl)}" onclick="this.select()">`;

  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* ---------------- 规则说明（页面底部静态列表） ---------------- */
$('rule-list').innerHTML = RULES_DOC.map(([id, name, text]) =>
  `<li><b>${id} · ${name}</b>：${esc(text)}</li>`).join('') +
  `<li><b>定级</b>：得分 ≥ 80 为低风险，50–79 为中风险，&lt; 50 为高风险；命中已知钓鱼记录直接判高风险。</li>`;

/* ---------------- 事件 ---------------- */
$('check-btn').addEventListener('click', () => runCheck($('query').value));
$('query').addEventListener('keydown', (e) => { if (e.key === 'Enter') runCheck($('query').value); });
document.querySelectorAll('.ex-btn').forEach((b) =>
  b.addEventListener('click', () => { $('query').value = b.dataset.q; runCheck(b.dataset.q); }));

// 从分享链接自动恢复检查
if (location.hash.startsWith('#check=')) {
  const q = decodeURIComponent(location.hash.slice(7));
  if (q) { $('query').value = q; runCheck(q); }
}
