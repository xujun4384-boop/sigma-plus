// qrcode-generator 的 ESM 入口没有随包提供相对路径类型声明，这里补一份最小声明。
declare const qrcode: (
  typeNumber: number,
  errorCorrectionLevel: 'L' | 'M' | 'Q' | 'H',
) => {
  addData(data: string): void
  make(): void
  createSvgTag(options?: { cellSize?: number; margin?: number; scalable?: boolean }): string
}

export default qrcode
