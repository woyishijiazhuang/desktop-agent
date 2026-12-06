import { ref, type Ref } from 'vue'
import type { MessageApi } from 'naive-ui'
import type { ComposerAttachment } from '@renderer/store/useChatStore'
import { mainClient } from '@renderer/utils/main-client'

/** 附件大小上限（与主进程一致）。 */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
/**
 * 纯文本「直接读成字符串内联」的上限，与主进程的 INLINE_MAX_BYTES 对齐。
 * 超过则改走「原始字节落盘 + 路径引用」，不在这里解码：读进来动辄几十万字符，
 * 内联进消息等于几万 tokens 永久驻留，且 GBK / UTF-16 文件会被 UTF-8 解码毁掉。
 */
const INLINE_TEXT_BYTES = 8 * 1024
/** 落盘型附件（文档 / 大文本）的上限。 */
const MAX_DOC_BYTES = 20 * 1024 * 1024

/** 一律落盘、由模型按需 read_file 解析的文档扩展名（与主进程 doc-parser 保持一致）。 */
const DOC_EXTS = ['docx', 'pdf', 'xlsx', 'pptx', 'csv']

function isDocumentName(name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  return DOC_EXTS.includes(ext)
}

let uidCounter = 0
function uid(): string {
  uidCounter += 1
  return `att-${Date.now().toString(36)}-${uidCounter}`
}

/** 读 File 为 base64（无 data: 前缀）。二进制走 DataURL 读法，避免手写 btoa 爆栈。 */
function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(reader.error ?? new Error('读取失败'))
    reader.readAsDataURL(file)
  })
}

/**
 * 附件管理 composable：收集待发送的图片 / 文本 / 文档附件。
 * - 图片转 dataURL（base64），剪贴板截图兜底走主进程
 * - 小文本（≤ INLINE_TEXT_BYTES）内联，文档与大文本只传原始字节、由主进程落盘给路径
 * - 支持拖拽 / 粘贴 / 文件选择三种收集入口
 * - 图片输入受模型多模态能力约束（imageDisabled 由调用方实时传入）
 */
export function useAttachments(options: {
  /** 待发送附件容器（由调用方提供，按会话独立：切换会话时指向对应草稿）。 */
  attachments: Ref<ComposerAttachment[]>
  /** 当前模型是否不支持图片（返回布尔，随模型切换实时生效）。 */
  imageDisabled: () => boolean
  message: MessageApi
}): {
  dragOver: Ref<boolean>
  onDrop: (e: DragEvent) => void
  onPaste: (e: ClipboardEvent) => void
  onFileInputChange: (e: Event) => void
  removeAttachment: (id: string) => void
} {
  /** 待发送附件（图片 / 纯文本），发送成功或移除后清空。 */
  const attachments = options.attachments
  /** 拖拽悬停高亮。 */
  const dragOver = ref(false)

  /** 从 File 对象读取为附件：图片转 dataURL，小文本内联，文档与大文本走字节通道。 */
  function addFile(file: File): void {
    const isImage = file.type.startsWith('image/')
    if (isImage) {
      // 当前模型不支持多模态：禁止图片输入（未选模型不限制）
      if (options.imageDisabled()) {
        options.message.warning('当前模型不支持图片，请切换支持多模态的模型')
        return
      }
      if (file.size > MAX_IMAGE_BYTES) {
        options.message.error(`图片过大（超过 10MB 上限）：${file.name}`)
        return
      }
      const reader = new FileReader()
      reader.onload = () => {
        const dataUrl = reader.result as string
        const base64 = dataUrl.split(',')[1] ?? ''
        attachments.value.push({
          id: uid(),
          kind: 'image',
          name: file.name,
          size: file.size,
          mimeType: file.type || 'image/png',
          base64,
          dataUrl
        })
      }
      reader.onerror = () => options.message.error(`读取图片失败：${file.name}`)
      reader.readAsDataURL(file)
      return
    }
    // 文档（docx/pdf/xlsx/pptx/csv）与超过内联阈值的纯文本：原文落盘，AI 按需 read_file
    if (isDocumentName(file.name)) {
      void addAttachmentFile(file)
      return
    }
    // 超过内联阈值的文本不再读成字符串：走「原始字节」通道落盘，避免 UTF-8 解码
    // 把 GBK / UTF-16 的日志与源码转成乱码副本（落盘的是解码再编码的字节）。
    if (file.size > INLINE_TEXT_BYTES) {
      void addAttachmentFile(file)
      return
    }
    void addInlineText(file)
  }

  /**
   * 小文本附件：读成字符串供内联，**同时**带上原始字节。
   *
   * 带字节是为了让 main 在「行数超限 / 累计超预算」放弃内联、改落盘时，
   * 写下去的是原文件字节而不是 UTF-8 重编码后的字符串——否则一个 GBK 的
   * 小日志会被转成乱码留在磁盘上，模型 read_file 读回来也还是乱码。
   */
  async function addInlineText(file: File): Promise<void> {
    try {
      const [content, bytesBase64] = await Promise.all([file.text(), readAsBase64(file)])
      if (content.includes('\u0000')) {
        options.message.error('不支持的二进制文件，仅支持图片、文档与纯文本文件')
        return
      }
      attachments.value.push({
        id: uid(),
        kind: 'file',
        name: file.name,
        size: file.size,
        text: content,
        bytesBase64
      })
    } catch (err) {
      options.message.error(
        `读取文件失败（${file.name}）：${err instanceof Error ? err.message : err}`
      )
    }
  }

  /**
   * 「引用型」附件（文档与超大文本）：不解析、不读成字符串，只把原始字节读成 base64
   * 交给 main 侧落盘，消息里只带路径。
   *
   * 改成「原文 + 路径引用」而不是「解析成 Markdown 内联」的原因：
   * 一份 PDF 解析后可达 30 万字符（doc-parser 上限），内联就是几万 tokens 永久驻留，
   * 压缩时还会被抄进摘要。落盘后模型需要时 read_file 按需读取（自带 pdf/docx 解析、
   * 50KB/2000 行截断与 offset 分段）。
   *
   * 代价：拖进来时不再当场校验能否解析（格式损坏要到模型读取时才暴露），
   * 换来的是不解析 20MB 文档的等待时间与上下文占用。
   */
  async function addAttachmentFile(file: File): Promise<void> {
    if (file.size > MAX_DOC_BYTES) {
      options.message.error(`文件过大（超过 20MB 上限）：${file.name}`)
      return
    }
    try {
      const bytesBase64 = await readAsBase64(file)
      attachments.value.push({
        id: uid(),
        kind: 'file',
        name: file.name,
        size: file.size,
        text: '',
        bytesBase64
      })
    } catch (err) {
      options.message.error(
        `读取文件失败（${file.name}）：${err instanceof Error ? err.message : err}`
      )
    }
  }

  /** 剪贴板截图兜底：文件型剪贴板读不到时经主进程读。 */
  async function addClipboardImage(): Promise<void> {
    // 当前模型不支持多模态：禁止粘贴截图
    if (options.imageDisabled()) {
      options.message.warning('当前模型不支持图片，请切换支持多模态的模型')
      return
    }
    try {
      const img = await mainClient.agent.readClipboardImage()
      if (!img) return
      attachments.value.push({
        id: uid(),
        kind: 'image',
        name: '截图.png',
        size: 0,
        mimeType: img.mimeType,
        base64: img.base64,
        dataUrl: `data:${img.mimeType};base64,${img.base64}`
      })
    } catch {
      // 剪贴板无图或读取失败：静默忽略
    }
  }

  function onDrop(e: DragEvent): void {
    dragOver.value = false
    const files = e.dataTransfer?.files
    if (!files || files.length === 0) return
    e.preventDefault()
    for (const f of Array.from(files)) addFile(f)
  }

  function onPaste(e: ClipboardEvent): void {
    const clipboardData = e.clipboardData
    if (!clipboardData) return
    // 1. 从文件管理器复制的文件 → 直接读取
    const files = Array.from(clipboardData.files)
    if (files.length > 0) {
      e.preventDefault()
      for (const f of files) addFile(f)
      return
    }
    // 2. 截图复制（item 为 image 类型，可取 File）
    const imageItems = Array.from(clipboardData.items).filter(
      (i) => i.kind === 'file' && i.type.startsWith('image/')
    )
    for (const item of imageItems) {
      const f = item.getAsFile()
      if (f) {
        e.preventDefault()
        addFile(f)
        return
      }
    }
    // 3. 兜底：某些平台 item 无 file，主进程读系统剪贴板
    if (Array.from(clipboardData.items).some((i) => i.type.startsWith('image/'))) {
      e.preventDefault()
      void addClipboardImage()
    }
  }

  function onFileInputChange(e: Event): void {
    const input = e.target as HTMLInputElement
    for (const f of Array.from(input.files ?? [])) addFile(f)
    input.value = ''
  }

  function removeAttachment(id: string): void {
    attachments.value = attachments.value.filter((a) => a.id !== id)
  }

  return {
    dragOver,
    onDrop,
    onPaste,
    onFileInputChange,
    removeAttachment
  }
}
