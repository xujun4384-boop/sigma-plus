/**
 * 文件树的行内图标与配色。
 * 按扩展名归类，保证「同类型同颜色、同类型同图标」，新增类型只需在这里加表项。
 */

export interface FileTypeStyle {
  /** 类型 id，同时作为 DOM 的 data-kind 与 CSS class 后缀 */
  kind: string
  color: string
  /** 24x24 viewBox 的 SVG 子节点（stroke=currentColor） */
  icon: string
}

const ICONS = {
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h3.3l1.7 2h8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  folderOpen: '<path d="M3.5 7.5a2 2 0 0 1 2-2h3.3l1.7 2h8a2 2 0 0 1 2 2v1H3.5z"/><path d="M3.5 9.5h17l-1.6 7.2a2 2 0 0 1-2 1.6H5.5a2 2 0 0 1-2-1.7z"/>',
  file: '<path d="M13.5 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9z"/><path d="M13.5 3.5V9h5.5"/>',
  fileText: '<path d="M13.5 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9z"/><path d="M13.5 3.5V9h5.5"/><path d="M8.5 13h7M8.5 16.5h5"/>',
  table: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M9.5 9.5v10M15 9.5v10"/>',
  presentation: '<rect x="3.5" y="4" width="17" height="12" rx="2"/><path d="M12 16v3.5M8.5 22l3.5-2.5 3.5 2.5"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4.5 17l4.5-4.5 3.5 3.5 2.5-2.5 4.5 4.5"/>',
  film: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7.5 5v14M16.5 5v14M3 9.5h4.5M3 14.5h4.5M16.5 9.5H21M16.5 14.5H21"/>',
  music: '<path d="M9 18V6.5l10-2V16"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  code: '<path d="M9 7.5L4.5 12 9 16.5M15 7.5L19.5 12 15 16.5"/>',
  braces: '<path d="M8.5 4.5C6.5 4.5 6 6 6 8v1.5c0 1.2-.8 2-2.5 2.5 1.7.5 2.5 1.3 2.5 2.5V16c0 2 .5 3.5 2.5 3.5M15.5 4.5c2 0 2.5 1.5 2.5 3.5v1.5c0 1.2.8 2 2.5 2.5-1.7.5-2.5 1.3-2.5 2.5V16c0 2-.5 3.5-2.5 3.5"/>',
  archive: '<rect x="3.5" y="4.5" width="17" height="5" rx="1.5"/><path d="M5 9.5v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8"/><path d="M10 13.5h4"/>',
} as const

const COLORS = {
  folder: '#dcb67a',
  extraRoot: '#ffab40',
  doc: '#4a90d9',
  text: '#9aa0a6',
  md: '#90caf9',
  table: '#4caf50',
  slide: '#ff6d3a',
  pdf: '#e74c3c',
  image: '#a5d6a7',
  video: '#9b59b6',
  audio: '#e67e22',
  codePy: '#4fc3f7',
  codeJs: '#ffd54f',
  codeWeb: '#ef9a9a',
  code: '#aed581',
  data: '#b0bec5',
  archive: '#b39ddb',
  file: '#9aa0a6',
} as const

interface TypeSpec {
  kind: string
  color: string
  icon: string
}

const FILE_TYPES: Record<string, TypeSpec> = {
  // 文档
  doc: { kind: 'doc', color: COLORS.doc, icon: ICONS.fileText },
  docx: { kind: 'doc', color: COLORS.doc, icon: ICONS.fileText },
  rtf: { kind: 'doc', color: COLORS.doc, icon: ICONS.fileText },
  odt: { kind: 'doc', color: COLORS.doc, icon: ICONS.fileText },
  tex: { kind: 'doc', color: COLORS.doc, icon: ICONS.fileText },
  // 纯文本
  txt: { kind: 'text', color: COLORS.text, icon: ICONS.fileText },
  log: { kind: 'text', color: COLORS.text, icon: ICONS.fileText },
  // Markdown
  md: { kind: 'md', color: COLORS.md, icon: ICONS.fileText },
  markdown: { kind: 'md', color: COLORS.md, icon: ICONS.fileText },
  mdx: { kind: 'md', color: COLORS.md, icon: ICONS.fileText },
  // 表格
  xlsx: { kind: 'table', color: COLORS.table, icon: ICONS.table },
  xls: { kind: 'table', color: COLORS.table, icon: ICONS.table },
  xlsm: { kind: 'table', color: COLORS.table, icon: ICONS.table },
  csv: { kind: 'table', color: COLORS.table, icon: ICONS.table },
  tsv: { kind: 'table', color: COLORS.table, icon: ICONS.table },
  ods: { kind: 'table', color: COLORS.table, icon: ICONS.table },
  // 演示
  pptx: { kind: 'slide', color: COLORS.slide, icon: ICONS.presentation },
  ppt: { kind: 'slide', color: COLORS.slide, icon: ICONS.presentation },
  odp: { kind: 'slide', color: COLORS.slide, icon: ICONS.presentation },
  key: { kind: 'slide', color: COLORS.slide, icon: ICONS.presentation },
  // PDF
  pdf: { kind: 'pdf', color: COLORS.pdf, icon: ICONS.fileText },
  // 图片
  png: { kind: 'image', color: COLORS.image, icon: ICONS.image },
  jpg: { kind: 'image', color: COLORS.image, icon: ICONS.image },
  jpeg: { kind: 'image', color: COLORS.image, icon: ICONS.image },
  gif: { kind: 'image', color: COLORS.image, icon: ICONS.image },
  webp: { kind: 'image', color: COLORS.image, icon: ICONS.image },
  bmp: { kind: 'image', color: COLORS.image, icon: ICONS.image },
  ico: { kind: 'image', color: COLORS.image, icon: ICONS.image },
  svg: { kind: 'image', color: COLORS.image, icon: ICONS.image },
  avif: { kind: 'image', color: COLORS.image, icon: ICONS.image },
  tif: { kind: 'image', color: COLORS.image, icon: ICONS.image },
  tiff: { kind: 'image', color: COLORS.image, icon: ICONS.image },
  psd: { kind: 'image', color: COLORS.image, icon: ICONS.image },
  // 视频
  mp4: { kind: 'video', color: COLORS.video, icon: ICONS.film },
  webm: { kind: 'video', color: COLORS.video, icon: ICONS.film },
  mov: { kind: 'video', color: COLORS.video, icon: ICONS.film },
  m4v: { kind: 'video', color: COLORS.video, icon: ICONS.film },
  mkv: { kind: 'video', color: COLORS.video, icon: ICONS.film },
  avi: { kind: 'video', color: COLORS.video, icon: ICONS.film },
  ogv: { kind: 'video', color: COLORS.video, icon: ICONS.film },
  wmv: { kind: 'video', color: COLORS.video, icon: ICONS.film },
  flv: { kind: 'video', color: COLORS.video, icon: ICONS.film },
  // 音频
  mp3: { kind: 'audio', color: COLORS.audio, icon: ICONS.music },
  wav: { kind: 'audio', color: COLORS.audio, icon: ICONS.music },
  m4a: { kind: 'audio', color: COLORS.audio, icon: ICONS.music },
  aac: { kind: 'audio', color: COLORS.audio, icon: ICONS.music },
  flac: { kind: 'audio', color: COLORS.audio, icon: ICONS.music },
  ogg: { kind: 'audio', color: COLORS.audio, icon: ICONS.music },
  oga: { kind: 'audio', color: COLORS.audio, icon: ICONS.music },
  opus: { kind: 'audio', color: COLORS.audio, icon: ICONS.music },
  wma: { kind: 'audio', color: COLORS.audio, icon: ICONS.music },
  aif: { kind: 'audio', color: COLORS.audio, icon: ICONS.music },
  aiff: { kind: 'audio', color: COLORS.audio, icon: ICONS.music },
  // 代码：Python
  py: { kind: 'code-py', color: COLORS.codePy, icon: ICONS.code },
  pyw: { kind: 'code-py', color: COLORS.codePy, icon: ICONS.code },
  // 代码：JS / TS
  js: { kind: 'code-js', color: COLORS.codeJs, icon: ICONS.code },
  mjs: { kind: 'code-js', color: COLORS.codeJs, icon: ICONS.code },
  cjs: { kind: 'code-js', color: COLORS.codeJs, icon: ICONS.code },
  jsx: { kind: 'code-js', color: COLORS.codeJs, icon: ICONS.code },
  ts: { kind: 'code-js', color: COLORS.codeJs, icon: ICONS.code },
  tsx: { kind: 'code-js', color: COLORS.codeJs, icon: ICONS.code },
  mts: { kind: 'code-js', color: COLORS.codeJs, icon: ICONS.code },
  cts: { kind: 'code-js', color: COLORS.codeJs, icon: ICONS.code },
  // 代码：Web
  html: { kind: 'code-web', color: COLORS.codeWeb, icon: ICONS.code },
  htm: { kind: 'code-web', color: COLORS.codeWeb, icon: ICONS.code },
  css: { kind: 'code-web', color: COLORS.codeWeb, icon: ICONS.code },
  scss: { kind: 'code-web', color: COLORS.codeWeb, icon: ICONS.code },
  sass: { kind: 'code-web', color: COLORS.codeWeb, icon: ICONS.code },
  less: { kind: 'code-web', color: COLORS.codeWeb, icon: ICONS.code },
  vue: { kind: 'code-web', color: COLORS.codeWeb, icon: ICONS.code },
  svelte: { kind: 'code-web', color: COLORS.codeWeb, icon: ICONS.code },
  // 代码：其它语言
  java: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  kt: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  c: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  h: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  cpp: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  cc: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  hpp: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  cs: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  go: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  rs: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  rb: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  php: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  swift: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  sh: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  bash: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  zsh: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  ps1: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  bat: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  cmd: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  sql: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  lua: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  dart: { kind: 'code', color: COLORS.code, icon: ICONS.code },
  // 数据与配置
  toml: { kind: 'data', color: COLORS.data, icon: ICONS.braces },
  json: { kind: 'data', color: COLORS.data, icon: ICONS.braces },
  jsonc: { kind: 'data', color: COLORS.data, icon: ICONS.braces },
  xml: { kind: 'data', color: COLORS.data, icon: ICONS.braces },
  yaml: { kind: 'data', color: COLORS.data, icon: ICONS.braces },
  yml: { kind: 'data', color: COLORS.data, icon: ICONS.braces },
  ini: { kind: 'data', color: COLORS.data, icon: ICONS.braces },
  cfg: { kind: 'data', color: COLORS.data, icon: ICONS.braces },
  env: { kind: 'data', color: COLORS.data, icon: ICONS.braces },
  conf: { kind: 'data', color: COLORS.data, icon: ICONS.braces },
  properties: { kind: 'data', color: COLORS.data, icon: ICONS.braces },
  // 压缩包
  zip: { kind: 'archive', color: COLORS.archive, icon: ICONS.archive },
  tar: { kind: 'archive', color: COLORS.archive, icon: ICONS.archive },
  gz: { kind: 'archive', color: COLORS.archive, icon: ICONS.archive },
  rar: { kind: 'archive', color: COLORS.archive, icon: ICONS.archive },
  '7z': { kind: 'archive', color: COLORS.archive, icon: ICONS.archive },
  bz2: { kind: 'archive', color: COLORS.archive, icon: ICONS.archive },
  xz: { kind: 'archive', color: COLORS.archive, icon: ICONS.archive },
}

const FALLBACK: TypeSpec = { kind: 'file', color: COLORS.file, icon: ICONS.file }

/** 从文件名取扩展名：'.env' 视为 env，'a.tar.gz' 取 gz。 */
function extensionOf(name: string): string {
  const index = name.lastIndexOf('.')
  if (index < 0 || index === name.length - 1) return ''
  return name.slice(index + 1).toLowerCase()
}

export function fileTypeStyle(name: string): FileTypeStyle {
  const ext = extensionOf(name)
  const spec = (ext ? FILE_TYPES[ext] : undefined) ?? FALLBACK
  return { kind: spec.kind, color: spec.color, icon: spec.icon }
}

/** 界面分组用的大类：代码 / 文档 / 媒体 / 其它。 */
export type FileGroup = 'code' | 'document' | 'media' | 'other'

const GROUP_BY_KIND: Record<string, FileGroup> = {
  'code-py': 'code',
  'code-js': 'code',
  'code-web': 'code',
  code: 'code',
  doc: 'document',
  text: 'document',
  md: 'document',
  table: 'document',
  slide: 'document',
  pdf: 'document',
  image: 'media',
  video: 'media',
  audio: 'media',
}

/** 按文件类型 id 归类；新增扩展名只要归到既有 kind，就会自动落到对应分组。 */
export function fileGroupOf(kind: string): FileGroup {
  return GROUP_BY_KIND[kind] ?? 'other'
}

export function folderTypeStyle(open: boolean): FileTypeStyle {
  return { kind: 'folder', color: COLORS.folder, icon: open ? ICONS.folderOpen : ICONS.folder }
}

/** 附加目录的根节点用另一套颜色，和工作目录区分。 */
export function extraRootTypeStyle(open: boolean): FileTypeStyle {
  return { kind: 'extra-root', color: COLORS.extraRoot, icon: open ? ICONS.folderOpen : ICONS.folder }
}

/** 生成可直接 innerHTML 的图标（14px，跟随 currentColor）。 */
export function iconMarkup(style: FileTypeStyle, size = 14): string {
  return `<svg class="ft-icon ft-icon-${style.kind}" width="${size}" height="${size}" viewBox="0 0 24 24"`
    + ' fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"'
    + ` aria-hidden="true">${style.icon}</svg>`
}
