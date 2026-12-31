import { useState } from 'react'
import { Check } from 'lucide-react'
import { SearchModels } from './SearchModels'

// A catalog is a temporary selection. Dismissing it must preserve the hand-typed draft.
export function ModelCatalog({
  options,
  existing,
  multiple,
  apply,
  cancel,
}: {
  options: string[]
  existing: Set<string>
  multiple: boolean
  apply: (ids: string[]) => void
  cancel: () => void
}) {
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const rows = options.filter((id) => id.toLowerCase().includes(query.trim().toLowerCase()))
  const limit = multiple ? 1000 - existing.size : 1
  function toggle(id: string) {
    if (existing.has(id)) return
    if (!multiple) return apply([id])
    if (picked.includes(id)) setPicked(picked.filter((name) => name !== id))
    else if (picked.length < limit) setPicked([...picked, id])
  }
  return (
    <div
      className="model-catalog"
      role="group"
      aria-label="服务商返回的模型"
      onChange={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.target as HTMLElement).tagName === 'INPUT') {
          event.preventDefault()
          if (event.nativeEvent.isComposing) return
          const available = rows.find((id) => !existing.has(id))
          if (available && query.trim()) toggle(available)
        }
      }}
    >
      <SearchModels query={query} change={setQuery} catalog />
      <div className="model-list">
        {!rows.length && <p className="model-empty">没有匹配的模型</p>}
        {rows.map((id) => (
          <button
            key={id}
            type="button"
            className="model-row"
            disabled={existing.has(id) || (!picked.includes(id) && picked.length >= limit)}
            aria-pressed={picked.includes(id)}
            onClick={() => toggle(id)}
          >
            <span>{id}</span>
            {existing.has(id) ? <small>已添加</small> : picked.includes(id) && <Check size={14} />}
          </button>
        ))}
      </div>
      <div className="catalog-actions">
        <small>{rows.length} 个结果</small>
        <button type="button" onClick={cancel}>
          取消选择
        </button>
        {multiple && (
          <button type="button" disabled={!picked.length} onClick={() => apply(picked)}>
            选用 {picked.length} 个
          </button>
        )}
      </div>
    </div>
  )
}
