import {
  CompositeAttachmentAdapter,
  SimpleImageAttachmentAdapter,
  SimpleTextAttachmentAdapter,
  type Attachment,
  type CompleteAttachment,
  type PendingAttachment,
} from '@assistant-ui/react'
import type { AddFile } from './ui'

class ClaudeImageAdapter extends SimpleImageAttachmentAdapter {
  override accept = 'image/png,image/jpeg,image/gif,image/webp'

  override async add({ file }: { file: File }) {
    if (file.size > 5 * 1024 * 1024 - 10000) throw Error(file.name + ' · 单张图片不能超过 5 MB')
    return super.add({ file })
  }
}

// Source files often have no MIME type. Validate their contents before accepting
// them, then reuse the decoded text with Claude's existing attachment format.
class SourceFileAdapter extends SimpleTextAttachmentAdapter {
  override accept = '*/*'

  override async add({ file }: { file: File }): Promise<PendingAttachment> {
    if (file.size > 256 * 1024) throw Error(file.name + ' · 文本附件不能超过 256 KB，可用 @ 引用项目文件')
    const text = await file.text()
    if (text.includes('\0') || text.includes('\uFFFD'))
      throw Error(file.name + ' · 请使用 UTF-8 文本或 PNG、JPG、WebP、GIF 图片')
    return { ...(await super.add({ file })), content: [{ type: 'text', text }] }
  }

  override async send(attachment: PendingAttachment): Promise<CompleteAttachment> {
    return { ...attachment, status: { type: 'complete' }, content: attachment.content! }
  }
}

export const attachmentAdapter = new CompositeAttachmentAdapter([
  new ClaudeImageAdapter(),
  new SourceFileAdapter(),
])

// One picker action, paste or drop can add many files in parallel. The composer's
// ordered draft is the source of truth for limits, including drafts restored after cancellation.
export function attachmentLimit(draft: readonly Attachment[]) {
  let images = 0,
    text = 0
  for (const [index, attachment] of draft.entries()) {
    if (index >= 12) return { index, message: '每次最多添加 12 个附件' }
    const part = attachment.content?.[0]
    if (part?.type === 'text') text += part.text.length
    else if (part?.type === 'image') images += part.image.length
    else if (attachment.file && attachment.type === 'image') {
      images += 4 * Math.ceil(attachment.file.size / 3) + attachment.file.type.length + 13
    }
    if (images > 25_000_000 || text > 1_800_000) return { index, message: '附件总量过大，请分批发送' }
  }
}

export function rejectedFiles(draft: readonly Attachment[]) {
  const kept: Attachment[] = []
  return draft.flatMap((file) => {
    const limit = attachmentLimit([...kept, file])
    if (limit) return [{ id: file.id, error: file.name + ' · ' + limit.message }]
    kept.push(file)
    return []
  })
}

export function toFiles(attachments: readonly CompleteAttachment[] = []): AddFile[] {
  return attachments.flatMap<AddFile>(({ name, content }) => {
    const part = content[0]
    if (part?.type === 'text') return [{ name, text: part.text }]
    if (part?.type === 'image') return [{ name, dataUrl: part.image }]
    return []
  })
}
