/**
 * 技能契约。
 *
 * 技能只是「一份可加载的说明」：不含可执行代码，也不绑定工具。
 * 发现方（例如 skill-filesystem）提供 skills 服务；消费方（例如 tool-skill）
 * 把目录呈现给模型、按需取回正文。工具与依赖各自独立存在。
 */

export interface SkillSummary {
  /** 技能名，模型调用加载时使用。 */
  name: string
  /** 一句话说明：用来判断"这件事要不要用它"，不是使用说明。 */
  description: string
  /** 适用场景；缺省时由发现方从正文推导或留空。 */
  whenToUse?: string
  /** 指令文件位置，供排查与预览。 */
  path?: string
  /** 来源标签，例如 filesystem。 */
  source?: string
  /**
   * 是否允许模型自动调用。省略视为允许。
   * 为 false 时仍可被显式加载（例如用户主动调用），但不应出现在模型侧目录里。
   */
  modelInvocable?: boolean
}

export interface SkillDefinition extends SkillSummary {
  /** 完整说明正文（已剥离 frontmatter）。 */
  body: string
  /** 正文所在的目录：文中提到的相对路径（脚本、模板）以此为基准。 */
  baseDir: string
}

/**
 * 技能目录。带 cwd 是因为技能可能按项目组织：
 * 同一份配置在不同会话里看到的技能集合可以不同。
 */
export interface SkillRegistry {
  list(cwd: string): Promise<SkillSummary[]>
  load(cwd: string, name: string): Promise<SkillDefinition | undefined>
}
