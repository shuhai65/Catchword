declare module '@gutenye/ocr-node' {
  export interface GutenOcrTextLine {
    text: string
    /** 识别置信度 0–1 */
    mean?: number
    score?: number
    /** 多边形四点框 [[x,y], ...]，原图像素坐标 */
    box: number[][]
  }

  export interface GutenOcrResult {
    texts: GutenOcrTextLine[]
    resizedImageWidth?: number
    resizedImageHeight?: number
  }

  export interface GutenOcrInstance {
    detect(imagePath: string): Promise<GutenOcrResult>
  }

  const Ocr: {
    create(options?: Record<string, unknown>): Promise<GutenOcrInstance>
  }
  export default Ocr
}
