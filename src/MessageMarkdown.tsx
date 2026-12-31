import { Children, createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { MarkdownTextPrimitive, memoizeMarkdownComponents } from '@assistant-ui/react-markdown'
import remarkGfm from 'remark-gfm'
import hljs from 'highlight.js/lib/common'
import { WrapText } from 'lucide-react'
import { api, CopyText, Icon } from './ui'
import { projectPath, fileReferences } from './messageUtils'

export const MessageWorkspace = createContext<{
  id: string
  path: string
  openFile: (path: string, line?: number) => void
} | null>(null)

const InLink = createContext(false)

export function FileLink({
  value,
  children,
  literal,
  line,
}: {
  value: string
  children: ReactNode
  literal?: boolean
  line?: number
}) {
  const workspace = useContext(MessageWorkspace)
  const nested = useContext(InLink)
  const [problem, setProblem] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      pending.current?.abort()
      pending.current = null
    },
    [workspace?.id, value],
  )
  const target = workspace && projectPath(workspace.path, value, literal)
  if (!workspace || !target || nested) return children
  const at = line ?? target.line
  return (
    <>
      <button
        type="button"
        className="project-link"
        title={'在项目中查看 ' + target.path + (at ? ':' + at : '')}
        onClick={async () => {
          if (pending.current) return
          const controller = new AbortController()
          pending.current = controller
          setProblem('')
          try {
            // Verify on demand, without fetching the content of every path
            // mentioned by an untrusted response.
            const url = 'files/version?' + new URLSearchParams({ project: workspace.id, path: target.path })
            const { revision } = await api<{ revision: string }>(url, undefined, undefined, controller.signal)
            if (!controller.signal.aborted) {
              if (!revision || revision === 'missing') setProblem('文件不存在')
              else workspace.openFile(target.path, at)
            }
          } catch {
            if (!controller.signal.aborted) setProblem('无法访问文件')
          } finally {
            if (pending.current === controller) pending.current = null
          }
        }}
      >
        {children}
      </button>
      {problem && (
        <small className="error" role="status">
          （{problem}，可重试）
        </small>
      )}
    </>
  )
}

function MarkdownLink({ children, href = '' }: { children?: ReactNode; href?: string }) {
  const label = <InLink.Provider value>{children}</InLink.Provider>
  if (/^(?:https?:\/\/|mailto:)/i.test(href)) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {label}
      </a>
    )
  }
  try {
    return <FileLink value={decodeURIComponent(href)}>{label}</FileLink>
  } catch {
    return label
  }
}

function ScrollTable({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const container = ref.current!
    const table = container.querySelector('table')!
    const edges = () => {
      const overflow = container.scrollWidth - container.clientWidth
      container.toggleAttribute('data-before', container.scrollLeft > 1)
      container.toggleAttribute('data-after', overflow > container.scrollLeft + 1)
      container.toggleAttribute(
        'data-pin',
        overflow > 1 && (table.rows[0]?.cells[0]?.offsetWidth ?? 0) < 0.44 * container.clientWidth,
      )
      container.tabIndex = overflow > 1 ? 0 : -1
    }
    const observer = new ResizeObserver(edges)
    observer.observe(container)
    observer.observe(table)
    container.addEventListener('scroll', edges)
    return () => {
      observer.disconnect()
      container.removeEventListener('scroll', edges)
    }
  }, [])
  return (
    <div ref={ref} className="table-wrap">
      <table>{children}</table>
    </div>
  )
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [wrap, setWrap] = useState(false)
  const source = code.replace(/\n$/, '')
  return (
    <div className="code-block" data-wrap={wrap || undefined}>
      <div>
        <span>{language || 'text'}</span>
        <Icon aria-pressed={wrap} label="自动换行" onClick={() => setWrap(!wrap)}>
          <WrapText />
        </Icon>
        <CopyText text={source} />
      </div>
      <pre>
        {language && hljs.getLanguage(language) ? (
          <code dangerouslySetInnerHTML={{ __html: hljs.highlight(source, { language }).value }} />
        ) : (
          <code>{source}</code>
        )}
      </pre>
    </div>
  )
}

function fileLinks(children: ReactNode) {
  return Children.map(children, (child) => {
    if (typeof child !== 'string') return child
    const references = fileReferences(child)
    if (!references.length) return child
    const result: ReactNode[] = []
    let end = 0
    for (const { value, start } of references) {
      result.push(
        child.slice(end, start),
        <FileLink key={start} value={value}>
          {value}
        </FileLink>,
      )
      end = start + value.length
    }
    result.push(child.slice(end))
    return result
  })
}

const markdownComponents = memoizeMarkdownComponents({
  a: MarkdownLink,
  p: ({ children }) => <p>{fileLinks(children)}</p>,
  li: ({ children, className }) => <li className={className}>{fileLinks(children)}</li>,
  img: ({ alt }) => <span>[{alt || '图片'}]</span>,
  table: ScrollTable,
  td: ({ children }) => (
    <td
      data-numeric={
        (typeof children === 'string' && /^[^\d]{0,5}\d/.test(children.trim()) && children.length < 36) ||
        undefined
      }
    >
      {children}
    </td>
  ),
  code: ({ children }) => (
    <FileLink value={typeof children === 'string' ? children : ''}>
      <code>{children}</code>
    </FileLink>
  ),
  SyntaxHighlighter: CodeBlock,
})

export function RichText() {
  return (
    <MarkdownTextPrimitive
      className="prose"
      remarkPlugins={[remarkGfm]}
      components={markdownComponents}
      defer
    />
  )
}
