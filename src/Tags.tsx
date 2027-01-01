import * as Menu from '@radix-ui/react-dropdown-menu'
import { Check, ChevronDown, Tag, X } from 'lucide-react'
import { useQuery, type TagSummary } from './api'

export function tagSuffix(name: string) {
  return name ? '?' + new URLSearchParams({ tag: name }) : ''
}

export function TagLinks({ tags, compact }: { tags: string[]; compact?: boolean }) {
  if (!tags.length) return null
  const visible = compact ? tags.slice(0, 3) : tags
  return <div className="tag-links">
    {visible.map(tag => <a key={tag} className="tag-chip" title={tag} href={'#library' + tagSuffix(tag)}>
      <span className={compact ? 'truncate' : 'wrap'}>{tag}</span>
    </a>)}
    {tags.length > visible.length && <span className="tag-more">+{tags.length - visible.length}</span>}
  </div>
}

export function TagFilter({ tag, revision }: { tag: string; revision: number }) {
  const { data, error, refresh } = useQuery<{tags: TagSummary[]}>('/tags', revision)
  return <div className="tag-filter">
    <Menu.Root>
      <Menu.Trigger className="tag-trigger" aria-label={'Filter by tag, ' + (tag || 'All tags')} title={tag || 'Filter by tag'}>
        <Tag size={16} /><span className="truncate">{tag || 'All tags'}</span><ChevronDown size={14} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className="menu tag-menu" align="start" sideOffset={6} collisionPadding={12}>
          <Menu.Item asChild><a href="#library">All tags{!tag && <Check size={15} />}</a></Menu.Item>
          <Menu.Separator className="separator" />
          {error ? <Menu.Item onSelect={refresh}>Retry loading tags</Menu.Item> :
            !data?.tags.length && <Menu.Label className="muted">{data ? 'No tags yet' : 'Loading tags…'}</Menu.Label>}
          {data?.tags.map(item => <Menu.Item asChild key={item.name} textValue={item.name}>
            <a href={'#library' + tagSuffix(item.name)}>
              <span className="wrap">{item.name}</span>
              <span className="tag-total">{item.count}</span>
              {tag.toLowerCase() === item.name.toLowerCase() && <Check size={15} />}
            </a>
          </Menu.Item>)}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
    {tag && <a href="#library" className="icon ghost" title="Clear tag filter" aria-label="Clear tag filter"><X size={15} /></a>}
  </div>
}
