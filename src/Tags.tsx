import { useState } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { ArrowDownWideNarrow, Check, ChevronDown, ChevronRight, Search, SearchX, Tag, Tags, X } from 'lucide-react'
import { useQuery, type TagSummary } from './api'
import { Retry } from './ui'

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

export function TagsPage({ admin }: { admin: boolean }) {
  const { data, error, refresh } = useQuery<{tags: TagSummary[]}>('/tags')
  const [term, setTerm] = useState('')
  const query = term.trim().normalize().toLowerCase()
  const tags = data?.tags.filter(tag => tag.name.toLowerCase().includes(query)) ?? []
  return <>
    <div className="heading">
      <h1>Tags {data && <span className="count">{tags.length}</span>}</h1>
    </div>
    <div className="toolbar tags-toolbar">
      <div className="input-box search">
        <Search size={18} />
        <input type="search" value={term} placeholder="Search tags…" aria-label="Search tags"
          onChange={e => setTerm(e.target.value)} />
        {term && <button aria-label="Clear search" className="ghost icon" onClick={() => setTerm('')}><X /></button>}
      </div>
      <span className="muted"><ArrowDownWideNarrow size={16} />Most magnets first</span>
    </div>
    {!data ? <Retry error={error} retry={refresh} /> : tags.length ?
      <ul className="tag-directory">
        {tags.map(({name, count}) => <li key={name}>
          <a href={'#library' + tagSuffix(name)}>
            <span className="tag-symbol"><Tag size={19} /></span>
            <span>
              <strong className="wrap">{name}</strong>
              <span className="muted">{count} {count === 1 ? 'magnet' : 'magnets'}</span>
            </span>
            <ChevronRight />
          </a>
        </li>)}
      </ul> :
      <div className="empty">
        {query ? <>
          <div className="lock"><SearchX size={22} /></div>
          <h2>No matching tags</h2>
          <button onClick={() => setTerm('')}>Clear search</button>
        </> : <>
          <div className="lock"><Tags size={22} /></div>
          <h2>No tags yet</h2>
          <p className="muted">{admin ? 'Add tags when creating or editing a magnet in the library.' :
            'Tags will appear here when an admin adds them to a magnet.'}</p>
          <a href="#library" className="button">Go to library</a>
        </>}
      </div>}
  </>
}
