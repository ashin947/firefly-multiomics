/**
 * 极简 .docx 写出器（论文 Methods 导出用）。
 *
 * ## 为什么自己拼 OOXML 而不是引一个库
 *
 * 只需要「若干段落、纯文本、A4 默认样式」。引 `docx` 这种库会带进来几 MB 依赖，
 * 而我们已经有 `jszip`（xlsx 导出在用）。一个 40 行的 OOXML 生成器足够，
 * 而且是**真正的 .docx**（Word / WPS 都能直接打开），不是改后缀的 HTML。
 *
 * ## 结构（OOXML 的最小合法集）
 *
 *   [Content_Types].xml            声明 docx 类型
 *   _rels/.rels                    指向 word/document.xml
 *   word/document.xml              正文
 *   word/_rels/document.xml.rels   （空关系表，某些 Word 版本要求存在）
 *
 * 正文按空行切成多个 `<w:p>`；单段落内的换行用 `<w:br/>`。
 */
import fs from 'node:fs'
import path from 'node:path'
import JSZip from 'jszip'

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function paragraphXml(text: string): string {
  const runs = text
    .split('\n')
    .map((line) => `<w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r>`)
    .join('<w:r><w:br/></w:r>')
  return `<w:p>${runs}</w:p>`
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`

const DOCUMENT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`

/** 把纯文本写成 .docx（按空行分段） */
export async function writeDocx(outPath: string, text: string): Promise<{ outPath: string; bytes: number }> {
  const paragraphs = text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0)

  const body = paragraphs.map(paragraphXml).join('')
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body>
</w:document>`

  const zip = new JSZip()
  zip.file('[Content_Types].xml', CONTENT_TYPES)
  zip.file('_rels/.rels', ROOT_RELS)
  zip.file('word/document.xml', document)
  zip.file('word/_rels/document.xml.rels', DOCUMENT_RELS)
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, buffer)
  return { outPath, bytes: buffer.byteLength }
}
