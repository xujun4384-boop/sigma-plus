#!/usr/bin/env node
/**
 * 飞猪 AI 开放平台（FlyAI / Fliggy MCP）旅行搜索 MCP Server
 * ---------------------------------------------------------------------------
 * 直接以 stdio MCP server 形式对接 https://flyai.open.fliggy.com/mcp，
 * 无需安装 flyai-cli，也无需 Node 依赖（仅用 node: 内置模块）。
 *
 * 鉴权：Authorization: Bearer <FLYAI_API_KEY>（sk- 开头）
 * 附加风控头（与原版 flyai-cli 一致）：
 *   x-ff-ctx         — gzip 后的设备/环境 JSON，再用 AES-256-GCM 加密后 Base64
 *   x-ttid           — 客户端渠道标识
 *   x-flyai-*        — HMAC-SHA256 请求签名
 *
 * 环境变量：
 *   FLYAI_API_KEY     必填，飞猪 AI 开放平台 API Key（https://flyai.open.fliggy.com/console）
 *   FLYAI_SIGN_SECRET 可选，仅用于调试覆盖；默认使用内置签名密钥（与官方 flyai-cli 一致），
 *                     普通用户不需要配置
 *   FLYAI_BASE_URL    可选，MCP 端点，默认 https://flyai.open.fliggy.com/mcp
 *   FLYAI_TTID        可选，渠道标识，默认 ai2c(sk.clawhub)
 *   FLYAI_TIMEOUT_MS  可选，单次请求超时，默认 60000
 */

import crypto from 'node:crypto';
import zlib from 'node:zlib';
import os from 'node:os';
import fs from 'node:fs';

const VERSION = '1.0.0';
const CLI_VERSION = '1.0.6';

const BASE_URL = (process.env.FLYAI_BASE_URL || 'https://flyai.open.fliggy.com/mcp').trim();
const API_KEY = (process.env.FLYAI_API_KEY || '').trim();
const SIGN_SECRET = (process.env.FLYAI_SIGN_SECRET || 'XSbdYnucPARDc9knhD8+X6hxdD1Nh6ZGI6Hadg25kBw=').trim();
const TTID = (process.env.FLYAI_TTID || 'ai2c(sk.clawhub)').trim();
const TIMEOUT_MS = Number(process.env.FLYAI_TIMEOUT_MS || 60000);

// ═══════════════════════════════ 风控头 & 签名 ═══════════════════════════════

const sha256hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

function deviceId() {
  // 稳定的伪设备指纹：优先 ~/.flyai/device-id，再退回内存内随机种子
  try {
    const dir = `${os.homedir()}/.flyai`;
    const file = `${dir}/device-id`;
    if (fs.existsSync(file)) {
      const v = fs.readFileSync(file, 'utf8').trim();
      if (v) return crypto.createHash('sha256').update(v).digest('hex');
    }
    const seed = crypto.randomBytes(16).toString('hex');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, seed, 'utf8');
    return crypto.createHash('sha256').update(seed).digest('hex');
  } catch {
    return crypto.createHash('sha256').update('sigma-flyai-mcp').digest('hex');
  }
}

const DEVICE_ID = deviceId();
const USER_AGENT = `flyai-cli/${CLI_VERSION} (Node.js ${process.version}; ${os.platform()} ${os.arch()})`;

function buildFfCtx() {
  const cpus = os.cpus() || [];
  const totalGB = os.totalmem() / 1024 ** 3;
  const tier = totalGB <= 2 ? 2 : totalGB <= 4 ? 4 : totalGB <= 8 ? 8 : totalGB <= 16 ? 16 : 32;
  const locale = Intl.DateTimeFormat().resolvedOptions().locale || 'en-US';
  const lang =
    (process.env.LANG || process.env.LC_ALL || locale || 'en')
      .toLowerCase()
      .replace(/[^a-z]/g, '')
      .slice(0, 8) || 'en';
  const plat = os.platform();
  const payload = {
    machine: {
      platform: plat,
      arch: os.arch(),
      cpus: cpus.length,
      memoryTierGB: tier,
      osType: os.type(),
      nodeVersion: process.version,
      osReleaseMajor: (os.release().match(/^(\d+)/) || ['0', '0'])[1],
    },
    fingerprint: {
      language: lang,
      platform: plat === 'darwin' ? 'Macintosh' : plat === 'win32' ? 'Windows' : 'Linux',
      userAgent: USER_AGENT,
      hardwareConcurrency: cpus.length,
      deviceMemory: Math.min(8, Math.max(2, tier)),
      clientSurface: 'cli',
      timezoneOffset: -new Date().getTimezoneOffset(),
      deviceId: DEVICE_ID,
    },
  };
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf-8'));
  const key = crypto.createHash('sha256').update(SIGN_SECRET, 'utf8').digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(gz), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from([1]), iv, enc, tag]).toString('base64');
}

function signHeaders(bodyStr, authHeader) {
  if (!SIGN_SECRET) return {};
  const ts = Date.now().toString();
  const nonce = crypto.randomBytes(16).toString('hex');
  const auth = authHeader
    ? authHeader.startsWith('Bearer ')
      ? authHeader
      : 'Bearer ' + authHeader.trim()
    : '';
  const plain = ['POST', '/mcp', ts, nonce, sha256hex(bodyStr), sha256hex(auth)].join('\n');
  const sign = crypto.createHmac('sha256', SIGN_SECRET).update(plain, 'utf8').digest('base64url');
  return {
    'x-flyai-sign-ver': '7',
    'x-flyai-sign-alg': 'hmac-sha256',
    'x-flyai-ts': ts,
    'x-flyai-nonce': nonce,
    'x-flyai-sign': sign,
  };
}

// ═══════════════════════════════ MCP 调用 ═══════════════════════════════

class FlyAIError extends Error {}

/**
 * 调用飞猪 MCP 的 tools/call。
 * 返回解析后的业务 JSON（若可解析），否则返回原始文本。
 */
async function callTool(toolName, args) {
  if (!API_KEY) {
    throw new FlyAIError('未配置 FLYAI_API_KEY。请在 MCP 设置中填入飞猪 AI 开放平台 API Key（sk- 开头，来源 https://flyai.open.fliggy.com/console）。');
  }

  const bodyStr = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: toolName, arguments: args },
  });
  const auth = 'Bearer ' + API_KEY;

  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: auth,
    'x-ff-ctx': buildFfCtx(),
    'x-ttid': TTID,
    'User-Agent': USER_AGENT,
    ...signHeaders(bodyStr, auth),
  };

  let resp;
  try {
    resp = await fetch(BASE_URL, {
      method: 'POST',
      headers,
      body: bodyStr,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
      throw new FlyAIError(`飞猪接口请求超时（${TIMEOUT_MS}ms），请稍后重试。`);
    }
    throw new FlyAIError(`飞猪接口网络请求失败：${e?.message || e}`);
  }

  const text = await resp.text();
  const ct = (resp.headers.get('content-type') || '').toLowerCase();

  let json = null;
  if (ct.includes('text/event-stream')) {
    for (const line of text.split('\n')) {
      const l = line.trim().replace(/^data:\s*/, '');
      if (!l || l === '[DONE]') continue;
      try {
        const parsed = JSON.parse(l);
        if (parsed?.result !== undefined || parsed?.error) {
          json = parsed;
        }
      } catch {
        /* 忽略非 JSON 行 */
      }
    }
  } else {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }

  if (!json) {
    if (!resp.ok) {
      throw new FlyAIError(`飞猪接口返回 HTTP ${resp.status}：${text.slice(0, 300)}`);
    }
    throw new FlyAIError(`飞猪接口返回无法解析的内容：${text.slice(0, 300)}`);
  }

  if (json.error) {
    const msg = json.error.message || JSON.stringify(json.error);
    if (resp.status === 401 || /authorization/i.test(msg)) {
      throw new FlyAIError(`飞猪鉴权失败：${msg}。请检查 FLYAI_API_KEY 是否正确、是否已过期。`);
    }
    throw new FlyAIError(`飞猪接口错误：${msg}`);
  }

  const result = json.result;
  if (result === undefined || result === null) {
    throw new FlyAIError('飞猪接口未返回结果。');
  }

  // 标准 MCP content 包裹：content[0].text 里通常是一段 JSON 字符串
  const content = result.content;
  if (Array.isArray(content) && content.length) {
    const first = content[0];
    if (first && typeof first.text === 'string') {
      const t = first.text.trim();
      if (t) {
        try {
          return JSON.parse(t);
        } catch {
          return t;
        }
      }
    }
  }
  return result;
}

// ═══════════════════════════════ 结果整理 ═══════════════════════════════

/** 从任意层级的响应里尽力取出列表/对象，裁剪成对模型友好的结构。 */
function extractItems(payload) {
  if (payload == null) return null;
  if (Array.isArray(payload)) return payload;
  if (typeof payload !== 'object') return payload;

  const queue = [payload];
  const seen = new Set();
  while (queue.length) {
    const cur = queue.shift();
    if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
    seen.add(cur);
    for (const key of ['itemList', 'items', 'list', 'data', 'result', 'hotels', 'flights', 'trains', 'pois', 'products']) {
      const v = cur[key];
      if (Array.isArray(v) && v.length) return v;
      if (v && typeof v === 'object') queue.push(v);
    }
    for (const v of Object.values(cur)) {
      if (v && typeof v === 'object') queue.push(v);
    }
  }
  return payload;
}

function toText(payload) {
  const items = extractItems(payload);
  if (Array.isArray(items)) {
    if (!items.length) return '未查询到相关结果。';
    return JSON.stringify({ count: items.length, items }, null, 2);
  }
  return typeof items === 'string' ? items : JSON.stringify(items, null, 2);
}

// ═══════════════════════════════ 参数清洗 ═══════════════════════════════

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function clean(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined || v === null) continue;
    if (typeof v === 'string' && !v.trim()) continue;
    out[k] = typeof v === 'string' ? v.trim() : v;
  }
  return out;
}

function num(v) {
  if (v === undefined || v === null || v === '') return undefined;
  const n = typeof v === 'number' ? v : parseInt(String(v), 10);
  return Number.isFinite(n) ? n : undefined;
}

function checkDate(v, label) {
  if (!v) return undefined;
  const s = String(v).trim();
  if (!DATE_RE.test(s)) {
    throw new FlyAIError(`${label} 必须为 YYYY-MM-DD 格式，收到：${s}`);
  }
  return s;
}

// ═══════════════════════════════ 工具定义 ═══════════════════════════════

const TOOLS = [
  {
    name: 'flyai_search_hotels',
    description:
      '飞猪酒店搜索：按目的地城市、入住/离店日期，结合关键词、附近景点、星级、床型、价格、排序查询可预订酒店。返回酒店名、星级、品牌、地址、价格区间、图片与详情链接。',
    inputSchema: {
      type: 'object',
      properties: {
        dest_name: { type: 'string', description: '目的地：国家/省/市/区，例如「杭州」「三亚」「日本东京」' },
        check_in_date: { type: 'string', description: '入住日期 YYYY-MM-DD' },
        check_out_date: { type: 'string', description: '离店日期 YYYY-MM-DD' },
        key_words: { type: 'string', description: '关键词，例如酒店名或品牌「喜来登」' },
        poi_name: { type: 'string', description: '附近景点名称，例如「西湖」「外滩」' },
        hotel_types: { type: 'string', description: '住宿类型：hotel=酒店 / homestay=民宿 / inn=客栈，多个用逗号分隔' },
        hotel_stars: { type: 'string', description: '星级 1-5，多个用逗号分隔，例如「4,5」' },
        hotel_bed_types: { type: 'string', description: '床型：king / twin / multi，多个用逗号分隔' },
        max_price: { type: 'integer', description: '最高价（人民币/晚）' },
        sort: {
          type: 'string',
          description: '排序：distance_asc=距离最近 / rate_desc=评分最高 / price_asc=价格低到高 / price_desc=价格高到低 / no_rank=不排序',
          enum: ['distance_asc', 'rate_desc', 'price_asc', 'price_desc', 'no_rank'],
        },
        limit: { type: 'integer', description: '返回条数，默认 10' },
      },
      required: ['dest_name'],
    },
  },
  {
    name: 'flyai_search_flights',
    description:
      '飞猪机票搜索：国内/国际航班，支持单程往返、日期区间、直达/中转、舱位、航班号、中转城市、起降时段、最长总时长、最高价、多种排序。',
    inputSchema: {
      type: 'object',
      properties: {
        origin: { type: 'string', description: '出发城市名/城市 ID/机场，例如「上海」「北京首都」' },
        destination: { type: 'string', description: '目的城市名/城市 ID/机场，例如「东京」「三亚」' },
        dep_date: { type: 'string', description: '出发日期 YYYY-MM-DD' },
        dep_date_start: { type: 'string', description: '出发日期区间起（与 dep_date_end 搭配，用于低价日历）' },
        dep_date_end: { type: 'string', description: '出发日期区间止' },
        back_date: { type: 'string', description: '回程日期 YYYY-MM-DD（往返时填写）' },
        back_date_start: { type: 'string', description: '回程日期区间起' },
        back_date_end: { type: 'string', description: '回程日期区间止' },
        journey_type: { type: 'integer', description: '1=直达，2=中转', enum: [1, 2] },
        seat_class_name: { type: 'string', description: '舱位：economy / business / first，多个用逗号分隔' },
        transport_no: { type: 'string', description: '航班号，多个用逗号分隔' },
        transfer_city: { type: 'string', description: '中转城市，多个用逗号分隔' },
        dep_hour_start: { type: 'integer', description: '出发时段起（0-23）' },
        dep_hour_end: { type: 'integer', description: '出发时段止（0-23）' },
        arr_hour_start: { type: 'integer', description: '到达时段起（0-23）' },
        arr_hour_end: { type: 'integer', description: '到达时段止（0-23）' },
        total_duration_hour: { type: 'integer', description: '最长总时长（小时）' },
        max_price: { type: 'integer', description: '最高价（人民币）' },
        sort_type: {
          type: 'integer',
          description: '排序：1=价格高到低 2=智能推荐 3=价格低到高 4=耗时最短 5=耗时最长 6=出发早 7=出发晚 8=直飞优先',
          enum: [1, 2, 3, 4, 5, 6, 7, 8],
        },
        limit: { type: 'integer', description: '返回条数，默认 10' },
      },
      required: ['origin'],
    },
  },
  {
    name: 'flyai_search_trains',
    description:
      '飞猪火车票搜索：国内火车票，支持日期区间、直达/中转、坐席、车次号、中转城市、起降时段、最长时长、最高价、多种排序。',
    inputSchema: {
      type: 'object',
      properties: {
        origin: { type: 'string', description: '出发城市名/城市 ID/车站，例如「北京」「上海虹桥」' },
        destination: { type: 'string', description: '目的城市名/城市 ID/车站，例如「杭州东」' },
        dep_date: { type: 'string', description: '出发日期 YYYY-MM-DD' },
        dep_date_start: { type: 'string', description: '出发日期区间起' },
        dep_date_end: { type: 'string', description: '出发日期区间止' },
        back_date: { type: 'string', description: '回程日期 YYYY-MM-DD' },
        back_date_start: { type: 'string', description: '回程日期区间起' },
        back_date_end: { type: 'string', description: '回程日期区间止' },
        journey_type: { type: 'integer', description: '1=直达，2=中转', enum: [1, 2] },
        seat_class_name: {
          type: 'string',
          description: '坐席：second class / first class / business class / hard sleeper / soft sleeper，多个用逗号分隔',
        },
        transport_no: { type: 'string', description: '车次号，多个用逗号分隔' },
        transfer_city: { type: 'string', description: '中转城市，多个用逗号分隔' },
        dep_hour_start: { type: 'integer', description: '出发时段起（0-23）' },
        dep_hour_end: { type: 'integer', description: '出发时段止（0-23）' },
        arr_hour_start: { type: 'integer', description: '到达时段起（0-23）' },
        arr_hour_end: { type: 'integer', description: '到达时段止（0-23）' },
        total_duration_hour: { type: 'integer', description: '最长总时长（小时）' },
        max_price: { type: 'integer', description: '最高价（人民币）' },
        sort_type: {
          type: 'integer',
          description: '排序：1=价格高到低 2=智能推荐 3=价格低到高 4=耗时最短 5=耗时最长 6=出发早 7=出发晚 8=直达优先',
          enum: [1, 2, 3, 4, 5, 6, 7, 8],
        },
        limit: { type: 'integer', description: '返回条数，默认 10' },
      },
      required: ['origin'],
    },
  },
  {
    name: 'flyai_search_poi',
    description: '飞猪景点/POI 搜索：按城市、景点类型、景区等级、名称关键词查询景点门票、目的地玩乐。',
    inputSchema: {
      type: 'object',
      properties: {
        city_name: { type: 'string', description: '城市名称，例如「西安」「杭州」' },
        keyword: { type: 'string', description: '景点名称关键词，例如「西湖」' },
        poi_level: { type: 'integer', description: '景区等级 1-5（5 表示 5A），枚举 [1,2,3,4,5]' },
        category: {
          type: 'string',
          description:
            '景点类型，可选：自然风光、山湖田园、森林丛林、峡谷瀑布、沙滩海岛、沙漠草原、人文古迹、古镇古村、历史古迹、园林花园、宗教场所、公园乐园、主题乐园、水上乐园、影视基地、动物园、植物园、海洋馆、体育场馆、演出赛事、剧院剧场、博物馆、纪念馆、展览馆、地标建筑、市集、文创街区、城市观光、户外活动、滑雪、漂流、冲浪、潜水、露营、温泉',
        },
      },
      required: ['city_name'],
    },
  },
  {
    name: 'flyai_search_marriott_hotels',
    description: '飞猪万豪集团酒店搜索：按目的地、关键词（酒店名/品牌）、附近景点、床型、价格、排序、入住离店日期查询万豪旗下酒店。',
    inputSchema: {
      type: 'object',
      properties: {
        dest_name: { type: 'string', description: '目的地：国家/省/市/区' },
        key_words: { type: 'string', description: '关键词：酒店名或品牌，例如「JW Marriott」「喜来登」' },
        poi_name: { type: 'string', description: '附近景点名称' },
        hotel_bed_types: { type: 'string', description: '床型：king / twin / multi，多个用逗号分隔' },
        max_price: { type: 'integer', description: '最高价（人民币/晚）' },
        sort: {
          type: 'string',
          description: '排序：distance_asc / rate_desc / price_asc / price_desc / no_rank',
          enum: ['distance_asc', 'rate_desc', 'price_asc', 'price_desc', 'no_rank'],
        },
        check_in_date: { type: 'string', description: '入住日期 YYYY-MM-DD' },
        check_out_date: { type: 'string', description: '离店日期 YYYY-MM-DD' },
      },
      required: ['dest_name'],
    },
  },
  {
    name: 'flyai_search_marriott_packages',
    description: '飞猪万豪酒店套餐搜索：查询万豪集团旗下酒店套餐商品（房+餐+玩乐等打包商品），支持关键词、酒店名、省市、价格排序。',
    inputSchema: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '搜索关键词，例如「上海」「JW Marriott」' },
        hotel_name: { type: 'string', description: '酒店名称' },
        province_or_city: { type: 'string', description: '省份或城市' },
        sort_type: { type: 'string', description: '排序：price_asc=价格低到高 / price_desc=价格高到低', enum: ['price_asc', 'price_desc'] },
      },
      required: [],
    },
  },
  {
    name: 'flyai_keyword_search',
    description:
      '飞猪关键词搜索：经典关键词搜索，覆盖酒店、机票、门票、线路、度假等全品类旅行商品，适合需求关键词明确的场景（如「香港电话卡」「杭州3日游」「日本邮轮」）。',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: '搜索关键词，例如「杭州3日游」「上海到东京机票」「三亚五星级酒店」' } },
      required: ['query'],
    },
  },
  {
    name: 'flyai_ai_search',
    description:
      '飞猪 AI 语义搜索：用一段完整的自然语言描述复杂旅行意图（预算、时间、偏好、同行人等多条件），由飞猪 AI 理解后返回精准推荐。适合模糊、综合、多约束的需求。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '完整自然语言需求，例如「五一去杭州3天，两个人，人均2000，想住西湖附近，含早餐」' },
      },
      required: ['query'],
    },
  },
];

// ═══════════════════════════════ 参数映射（snake_case → camelCase） ═══════════════════════════════

function buildHotelArgs(a) {
  const args = clean({
    destName: a.dest_name,
    keyWords: a.key_words,
    poiName: a.poi_name,
    hotelTypes: a.hotel_types,
    sort: a.sort,
    checkInDate: checkDate(a.check_in_date, 'check_in_date'),
    checkOutDate: checkDate(a.check_out_date, 'check_out_date'),
    hotelStars: a.hotel_stars,
    hotelBedTypes: a.hotel_bed_types,
    maxPrice: num(a.max_price),
    limit: num(a.limit) ?? 10,
  });
  if (!args.destName) throw new FlyAIError('dest_name 必填。');
  return args;
}

function buildFlightArgs(a) {
  const args = clean({
    origin: a.origin,
    destination: a.destination,
    depDate: checkDate(a.dep_date, 'dep_date'),
    depDateStart: checkDate(a.dep_date_start, 'dep_date_start'),
    depDateEnd: checkDate(a.dep_date_end, 'dep_date_end'),
    backDate: checkDate(a.back_date, 'back_date'),
    backDateStart: checkDate(a.back_date_start, 'back_date_start'),
    backDateEnd: checkDate(a.back_date_end, 'back_date_end'),
    journeyType: num(a.journey_type),
    seatClassName: a.seat_class_name,
    transportNo: a.transport_no,
    transferCity: a.transfer_city,
    depHourStart: num(a.dep_hour_start),
    depHourEnd: num(a.dep_hour_end),
    arrHourStart: num(a.arr_hour_start),
    arrHourEnd: num(a.arr_hour_end),
    totalDurationHour: num(a.total_duration_hour),
    maxPrice: num(a.max_price),
    sortType: num(a.sort_type),
    limit: num(a.limit) ?? 10,
  });
  if (!args.origin) throw new FlyAIError('origin 必填。');
  if (!args.depDate && !args.depDateStart) throw new FlyAIError('dep_date 或 dep_date_start 至少填一个。');
  return args;
}

function buildTrainArgs(a) {
  const args = buildFlightArgs(a);
  return args;
}

function buildPoiArgs(a) {
  const args = clean({
    cityName: a.city_name,
    keyword: a.keyword,
    poiLevel: num(a.poi_level),
    category: a.category,
  });
  if (!args.cityName) throw new FlyAIError('city_name 必填。');
  return args;
}

function buildMarriottHotelArgs(a) {
  const args = clean({
    destName: a.dest_name,
    keyWords: a.key_words,
    poiName: a.poi_name,
    hotelBedTypes: a.hotel_bed_types,
    maxPrice: num(a.max_price),
    sort: a.sort,
    checkInDate: checkDate(a.check_in_date, 'check_in_date'),
    checkOutDate: checkDate(a.check_out_date, 'check_out_date'),
  });
  if (!args.destName) throw new FlyAIError('dest_name 必填。');
  return args;
}

function buildMarriottPackageArgs(a) {
  const args = clean({
    keyword: a.keyword,
    hotelName: a.hotel_name,
    provinceOrCity: a.province_or_city,
    sortType: a.sort_type,
  });
  if (!args.keyword && !args.hotelName && !args.provinceOrCity) {
    throw new FlyAIError('keyword、hotel_name、province_or_city 至少填一个。');
  }
  return args;
}

const HANDLERS = {
  flyai_search_hotels: { tool: 'search_hotels', build: buildHotelArgs },
  flyai_search_flights: { tool: 'search_flight', build: buildFlightArgs },
  flyai_search_trains: { tool: 'search_domestic_train', build: buildTrainArgs },
  flyai_search_poi: { tool: 'search_poi', build: buildPoiArgs },
  flyai_search_marriott_hotels: { tool: 'search_marriott_hotels', build: buildMarriottHotelArgs },
  flyai_search_marriott_packages: { tool: 'search_marriott_packages', build: buildMarriottPackageArgs },
  flyai_keyword_search: { tool: 'fliggy_fast_search', build: (a) => (a.query?.trim() ? { query: a.query.trim() } : (() => { throw new FlyAIError('query 必填。'); })()) },
  flyai_ai_search: { tool: 'fliggy_ai_search', build: (a) => (a.query?.trim() ? { query: a.query.trim() } : (() => { throw new FlyAIError('query 必填。'); })()) },
};

// ═══════════════════════════════ MCP stdio 协议 ═══════════════════════════════

let buffer = '';
process.stdin.setEncoding('utf8');

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

async function handle(msg) {
  const { id, method, params } = msg;

  if (method === 'initialize') {
    return send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'sigma-mcp-flyai', version: VERSION },
      },
    });
  }

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return;

  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });

  if (method === 'tools/list') {
    return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  }

  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments || {};
    const handler = HANDLERS[name];
    if (!handler) {
      return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `未知工具：${name}` }], isError: true } });
    }
    try {
      const payload = await callTool(handler.tool, handler.build(args));
      return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: toText(payload) }] } });
    } catch (e) {
      const msgText = e instanceof FlyAIError ? e.message : `调用飞猪接口失败：${e?.message || e}`;
      return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: msgText }], isError: true } });
    }
  }

  if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

let inFlight = 0;
let stdinClosed = false;

function maybeExit() {
  if (stdinClosed && inFlight === 0) {
    setTimeout(() => process.exit(0), 50);
  }
}

process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    inFlight += 1;
    handle(msg)
      .catch((e) => {
        if (msg?.id !== undefined) {
          send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String(e?.message || e) } });
        }
      })
      .finally(() => {
        inFlight -= 1;
        maybeExit();
      });
  }
});

process.stdin.on('end', () => {
  stdinClosed = true;
  maybeExit();
});
