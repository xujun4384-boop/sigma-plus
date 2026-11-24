---
name: flyai
description: 飞猪 AI 开放平台旅行搜索：酒店、机票、火车票、景点门票、关键词/语义搜索、万豪酒店与套餐，返回可预订链接。
whenToUse: 用户询问旅游出行相关需求时使用：订酒店、查机票/火车票、找景点门票、做行程规划与差旅比价、查万豪酒店及套餐、用自然语言描述模糊旅行需求。
---

# 飞猪旅行（FlyAI）搜索

通过飞猪 AI 开放平台（游猪/Fliggy MCP）实时查询官方商品库与动态库存：酒店、机票、火车票、景点门票、万豪酒店与套餐。结果带可预订链接（`jumpUrl` / `detailUrl`）。

## 工具选择

| 用户意图 | 使用工具 |
|---|---|
| 明确城市+入住日期，找酒店 | `flyai_search_hotels` |
| "西湖附近""五星""预算 800 以内" | `flyai_search_hotels`（`poi_name` / `hotel_stars` / `max_price`） |
| 上海到东京的机票 | `flyai_search_flights` |
| 北京到杭州的火车票 | `flyai_search_trains` |
| 找景点、门票、5A 景区 | `flyai_search_poi` |
| 万豪旗下酒店 / 万豪套餐商品 | `flyai_search_marriott_hotels` / `flyai_search_marriott_packages` |
| 关键词明确的商品（"香港电话卡""杭州3日游"） | `flyai_keyword_search` |
| 一段完整自然语言的多条件需求 | `flyai_ai_search` |
| 模糊、综合、需要 AI 推荐的出行需求 | 优先 `flyai_ai_search`，再按品类补结构化查询 |

## 使用要点

1. **日期一律 `YYYY-MM-DD`，且必须是未来日期。** 用户说"下周""五一""明天"时先换算成具体日期再调用；无法确定年份/日期时直接问用户。
2. **城市名用中文全称**，如「杭州」「日本东京」。机场/车站可写「上海虹桥」「北京首都」。
3. **结构化优先**：需求明确时用结构化工具（酒店/机票/火车/景点），比关键词搜索更准；需求模糊或多约束时用 `flyai_ai_search`。
4. **价格是区间表达**：酒店 `price` 常返回「¥8xx」「¥1xxx」这类模糊档位，属于平台展示价，直接转述并提醒以详情页为准。
5. **预订入口**：把 `jumpUrl` 或 `detailUrl` 作为 Markdown 链接给用户，点击用系统浏览器打开。
6. **不要编造**：价格为 null / rate 为 null 时如实说明"该条暂无评分/报价"，不要补数。

## 典型组合

- 差旅：`flyai_search_flights`（去程）+ `flyai_search_flights`（回程）或一次往返 `back_date`，再 `flyai_search_hotels`（POI 选公司/展会附近）。
- 亲子出游：`flyai_search_poi`（主题乐园/动物园）+ `flyai_search_hotels`（`hotel_bed_types: "multi"`）。
- 高铁周边游：`flyai_search_trains`（`journey_type: 1` 直达，`sort_type: 4` 耗时最短）+ `flyai_search_hotels`。
- 模糊需求：`flyai_ai_search`（完整描述预算/天数/人数/偏好），据结果再补结构化比价。

## 配置

- `FLYAI_API_KEY`（必填）：`sk-` 开头。到 https://flyai.open.fliggy.com/console 注册申领（新用户有限时免费调用额度）。
- `FLYAI_TIMEOUT_MS`（可选）：单次请求超时，默认 60000。
- 请求签名密钥由客户端内置（与官方 flyai-cli 一致），**不需要用户填写**。
- 鉴权失败（HTTP 401 / Authorization verification failed）时提示用户检查 Key 是否有效或额度是否耗尽，不要重复重试。

## 常见错误

| 返回 | 处理 |
|---|---|
| 未配置 FLYAI_API_KEY | 引导用户到 MCP 设置填写 Key |
| 飞猪鉴权失败 | Key 无效/过期/无额度，提示去控制台核对 |
| 请求超时 | 网络或平台繁忙，换日期/减少筛选条件后重试一次 |
| 未查询到相关结果 | 如实告知，建议放宽日期、价格或改为关键词搜索 |
