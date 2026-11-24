---
name: amap-video
description: 高德真实地图视频：真实驾车/步行/骑行路线、中国/省市行政区、世界版图、航线示意，渲染为 mp4。
whenToUse: 视频里需要真实地点、真实行程、真实路线、中国/世界行政区或航线示意时使用。
---

# 高德地图视频（amap-video）

移植自副本的 `map_video` 技能：**高德 JS API 2.0 + Playwright 逐帧截图 + ffmpeg**。
工具前缀 `map_video_`，输出 mp4。

## 工具

| 工具 | 用途 |
| --- | --- |
| `map_video_generate` | 按 spec 渲染地图视频，输出 mp4 |
| `map_video_status` | 查看 Key、Playwright、ffmpeg 是否就绪 |

## 和“风格化纸地图”的区别

| | 风格化纸地图 | amap-video |
| --- | --- | --- |
| 地理 | 不保证真实 | 真实经纬度、真实路线、真实行政区 |
| 画面 | 纸纹、虚线、插画 | 高德真实地图、逐段生长路线、地点标记 |
| 用途 | 虚构、隐喻、绘本叙事 | 行程、路线、地点、中国/世界版图、数据地图 |

用户说的是真实地点/行程/路线/中国或世界地图 → 用 `amap-video`；只想要“像地图的图形/纸图” → 用设计/绘图类工具。

## spec

`map_video_generate` 的核心参数是 `spec`：

```json
{
  "kind": "route | region | world | flight",
  "title": "标题",
  "subtitle": "副标题",
  "kicker": "顶部小标签",
  "theme": "dark | light",
  "city": "北京",
  "list": true,
  "markers": [
    {"name": "北京", "sub": "BEIJING", "coord": [116.4074, 39.9042], "side": "left-up"}
  ],
  "route": {
    "origin": "三里屯",
    "destination": "国贸",
    "mode": "driving | walking | riding",
    "origin_name": "起点显示名",
    "destination_name": "终点显示名"
  },
  "flight": {"from": "上海", "to": "大连", "arc": 0.16},
  "region": {
    "soc": "CHN",
    "name": "北京市",
    "adcode": "110000",
    "depth": 1,
    "bounds": [[73.502355, 3.83703], [135.09567, 53.563624]],
    "highlight": ["北京市", "上海市", "天津市", "重庆市"]
  },
  "world": {"highlight": ["CHN", "USA", "JPN"], "center": [0, 20]}
}
```

### route（行程/路线）

- `origin` / `destination` 可以是中文地名或 `[经度, 纬度]`。
- **强烈建议写 `city`**：同名地点很多，不写城市容易解析到错误地点。
- `mode`：`driving`（默认）/ `walking` / `riding`。
- 自动计算距离/时间；画面为真实路线逐段生长、镜头跟随、起终点标记。

### flight（航线示意）

- `from` / `to`：城市名或 `[经度,纬度]`；`arc` 控制弧线弯曲程度，默认 0.16。
- 画面：真实城市位置 + 弧线 + 飞机沿弧线飞 + 已飞轨迹 + 直线距离。
- 这是**航线示意**，不是真实航班轨迹，副标题会自动带“航线示意”。

### region（中国/省市行政区）

- 默认 `soc: "CHN"`、`depth: 1` 显示省级。
- `highlight` 写行政区名称或 adcode。
- 单省/单市用 `name` / `adcode` 定位到省级视图；具体行程用 `route`。

### world（世界版图）

- `highlight` 写国家 `SOC`（如 `CHN`、`USA`）或中文国名。
- 默认以 0° 经线居中、zoom 3，适合 1920×1080。
- 境外城市标记最好直接写 `coord`。

## 参数

- `spec`（必填）：上面的地图对象。
- `output_path`（必填）：输出 mp4 路径。
- `duration`（可选，默认 6）：2~60 秒。
- `width` / `height`（可选，默认 1920×1080）。
- `fps`（可选，默认 30）：12~60。
- `poster`（可选）：同时输出一张海报 jpg。

## 示例

真实路线开场：

```json
{"spec": {"kind": "route", "title": "从三里屯到国贸", "city": "北京", "route": {"origin": "三里屯", "destination": "国贸", "mode": "driving"}}, "output_path": "assets/map/route.mp4", "duration": 6}
```

中国版图高亮：

```json
{"spec": {"kind": "region", "title": "业务覆盖", "region": {"soc": "CHN", "depth": 1, "highlight": ["北京市", "上海市", "广东省"]}}, "output_path": "assets/map/china.mp4", "duration": 6}
```

航线示意：

```json
{"spec": {"kind": "flight", "title": "上海 → 大连", "flight": {"from": "上海", "to": "大连"}}, "output_path": "assets/map/flight.mp4", "duration": 6}
```

世界版图：

```json
{"spec": {"kind": "world", "title": "全球市场", "world": {"highlight": ["CHN", "USA", "JPN"]}}, "output_path": "assets/map/world.mp4", "duration": 6}
```

## 配置

- **高德 Web端(JS API) Key（必填）**：`AMAP_JS_KEY`
- **安全密钥 jscode（必填）**：`AMAP_SECURITY_CODE`
- **ffmpeg 路径（可选）**：`FFMPEG_BIN`，默认从 PATH 查找 `ffmpeg`

如果 Key 配了域名白名单，请允许 `127.0.0.1`（本引擎本地渲染）或清空白名单，否则会报 `INVALID_USER_DOMAIN` / 地图不加载。

### 依赖

```bash
python -m pip install playwright
python -m playwright install chromium
```

还需要系统里有 `ffmpeg`（或配置 `FFMPEG_BIN`）。

## 注意

- 渲染耗时随分辨率、时长、帧率增长；长时间渲染请把本 MCP 的调用超时调大或设为“不设超时”。
- 高德 logo 与审图号不能遮挡；本引擎会在左下角保留。
- 地图需要联网加载 JS API/瓦片/地理编码；离线不可用。
- 境外只有国界/洲名级别，没有境外街道细节。
- 只渲染地图画面，不生成旁白/字幕/BGM；这些由其它视频/音频工具负责。
- 不要把高德 Key 写进提示词、脚本或视频文件。
