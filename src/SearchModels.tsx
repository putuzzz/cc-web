import { Search, X } from 'lucide-react'
import { Icon } from './ui'

export function SearchModels({
  query,
  change,
  catalog = false,
}: {
  query: string
  change: (q: string) => void
  catalog?: boolean
}) {
  return (
    <div className="model-search">
      <Search size={15} />
      <input
        type="text"
        aria-label={catalog ? '筛选模型 ID' : '搜索模型'}
        placeholder={catalog ? '筛选模型 ID' : '搜索模型、ID 或服务商'}
        value={query}
        autoFocus={catalog}
        spellCheck={false}
        autoCapitalize="none"
        autoComplete="off"
        onChange={(e) => change(e.target.value)}
      />
      {query && (
        <Icon label="清空搜索" onClick={() => change('')}>
          <X />
        </Icon>
      )}
    </div>
  )
}
