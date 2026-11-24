---
name: baidu-map
description: 百度地图 Agent Plan：语义化路线规划（驾车/步行/骑行/公交、沿途 POI）、地点检索、地理编码、逆地理编码、天气与地图展示链接。
whenToUse: 需要查真实路线、从当前位置到某地怎么走、沿途顺路办事、地点消歧、地址与坐标互转或天气时使用。
---

# 百度地图（baidu-map）

由 **baidu-map MCP server** 提供能力，工具前缀 `baidu_map_`，使用百度地图 **Agent Plan** 语义接口。

## 工具

| 工具 | 用途 |
| --- | --- |
| `baidu_map_direction` | 语义化路线规划：驾车/步行/骑行/公交，支持沿途 POI |
| `baidu_map_place` | 语义化地点检索：评分最高、最近、3 公里内等 |
| `baidu_map_geocoding` | 地址 → 坐标 |
| `baidu_map_reverse_geocoding` | 坐标 → 地址 |
| `baidu_map_weather` | 天气查询 |
| `baidu_map_render` | 把 `resource_key` 转成百度地图展示链接 |
| `baidu_map_status` | 查看 Token、端点、超时 |

## 坐标约定

百度 Agent Plan 使用 **`lat,lng`（纬度在前，经度在后）**，GCJ-02，例如：

```
39.915,116.404
```

注意和高德的 `lng,lat` 相反，不要把两边的坐标直接混用。

## 路线规划流程

1. 用户给了地址而不是坐标：先 `baidu_map_geocoding` 转成坐标。
2. 用户当前位置必须提供 `location`（`lat,lng`）；没有就向用户要，不要编造。
3. 调 `baidu_map_direction`，`user_raw_request` 原样保留用户约束，例如“最快路线”“少收费”“路上买杯咖啡”。
4. 如果返回 `answer_type` 是 `gptmodel_poi_clarify` / `gptmodel_onway_search_clarify`：
   - 说明起点/终点/沿途点有歧义；
   - 把候选地点列给用户确认；
   - 用户确认后，把候选按 `名称:uid,纬度,经度;...` 写进 `refer_pois` 重新调用。
5. 用户明确要“在地图上查看”时，用返回的 `resource_key` 调 `baidu_map_render` 生成链接。

## 示例

从当前位置到颐和园：

```json
{"user_raw_request": "从当前位置去颐和园，走最快路线", "location": "39.915,116.404"}
```

沿途买咖啡：

```json
{"user_raw_request": "从公司去机场，路上顺便买一杯咖啡，别绕太远", "location": "39.915,116.404"}
```

地点消歧后重新规划：

```json
{"user_raw_request": "去国贸", "location": "39.915,116.404", "refer_pois": "国贸商城:uid123,39.908,116.458"}
```

地点检索：

```json
{"user_raw_request": "找评分最高的火锅店", "region": "北京市", "center": "39.915,116.404", "sort": "distance"}
```

地址转坐标：

```json
{"address": "北京市海淀区颐和园路5号", "region": "北京市"}
```

地图展示：

```json
{"resource_key": "从 direction 或 place 响应中取到的 resource_key"}
```

## 配置

- **Agent Plan Token（必填）**：`BAIDU_MAP_AUTH_TOKEN`
- **申请地址**：https://lbs.baidu.com/apiconsole/agentplan
- **服务端点（可选）**：默认 `https://api.map.baidu.com`

Token 通过 `Authorization: Bearer <token>` 发送，不是普通百度地图 AK。不要把 Token 写进提示词或文件。

## 注意

- 路线规划依赖真实当前位置；用户没给坐标时先问，不能猜测。
- `sort=distance` 时必须提供 `center`。
- `resource_key` 有有效期，拿到后尽快展示；`baidu_map_render` 只返回链接，不会自动打开浏览器。
- 百度 Agent Plan 与普通百度地图 Web 服务 AK 是两套体系；本 MCP 用 Agent Plan Token。
- 需要真实地图**视频**时用 `amap-video`；本 MCP 只做路线与地点数据。
