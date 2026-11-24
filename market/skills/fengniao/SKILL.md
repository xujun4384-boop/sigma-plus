---
name: fengniao
description: 企业查询、工商查询、公司查询、企业风险查询（风鸟 Riskbird）：基本信息、法人、股东、高管、对外投资、工商变更，以及被执行、失信、限高、经营异常、严重违法、行政处罚。
whenToUse: 签合同前核查对方背景、供应商准入、企业尽调、合作方风险识别、查企业股东/法人/对外投资、查企业风险记录时使用。
---

# 风鸟企业查询

风鸟（Fengniao / Riskbird）提供中国企业工商与风险数据。相关查询由 **风鸟 MCP server** 提供，工具前缀 `fengniao_`。

## 使用流程

1. 先调用 `fengniao_search`，用中文企业简称或全称搜索，拿到 `entid`。
2. 返回多条结果时，先用 `ask_user_question` 让用户确认是哪一家，再继续。
3. 用 `entid` 调用对应维度：基本信息、股东、高管、对外投资、变更、被执行、失信、限高、经营异常、严重违法、行政处罚。
4. `entid` 是内部标识，不要在回复里展示给用户。
5. 企业名称统一使用工商登记全称，不用简称。

## 工具

| 工具 | 用途 |
| --- | --- |
| `fengniao_search` | 企业模糊搜索，获取 entid（必先调用） |
| `fengniao_basic_info` | 工商基本信息 |
| `fengniao_shareholders` | 股东信息 |
| `fengniao_executives` | 高级职员（董监高） |
| `fengniao_investments` | 对外投资 |
| `fengniao_changes` | 工商变更 |
| `fengniao_executed` | 被执行人 |
| `fengniao_dishonest` | 失信被执行人 |
| `fengniao_limit_consumption` | 限制高消费 |
| `fengniao_abnormal_operation` | 经营异常 |
| `fengniao_serious_illegal` | 严重违法 |
| `fengniao_admin_penalty` | 行政处罚 |

## 适用场景

- 签合同前查对方背景和风险
- 供应商准入核查
- 面试前了解目标公司的工商信息和法人
- 查企业股东、股权结构和对外投资
- 企业风险筛查（被执行、失信、限高、经营异常等）
- 企业尽调报告生成

## API Key

风鸟需要在 MCP 设置里填写 `FENGNIAO_API_KEY`（风鸟 Web 端「账户设置 > API Key」生成）。
不要把 key 写进提示词或对话；key 缺失时工具会返回明确提示，先让用户配置再调用。
