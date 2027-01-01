import { useEffect, useRef, useState } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import {
  ArrowDownWideNarrow, ArrowUpRight, Check, ChevronDown, ChevronLeft, ChevronRight, Ellipsis, Image as ImageIcon,
  LayoutGrid, List, Magnet as MagnetIcon, MessageSquare, Pencil, Plus, Search, SearchX, Trash2, X,
} from 'lucide-react'
import { toast } from 'sonner'
import { api, imageUrl, useQuery, type Magnet, type User } from './api'
import { Confirm, CopyButton, DateLabel, Retry } from './ui'
import { Editor } from './Editor'
import { Detail } from './Detail'
import { TagFilter, TagLinks, tagSuffix } from './Tags'

const sorts = { newest: 'Newest first', oldest: 'Oldest first', title: 'Title A–Z' }
type Sort = keyof typeof sorts

function SortMenu({ sort, change }: { sort: Sort; change: (sort: Sort) => void }) {
  return <Menu.Root>
    <Menu.Trigger aria-label={'Sort by ' + sorts[sort]} className="sort">
      <ArrowDownWideNarrow /><span>{sorts[sort]}</span><ChevronDown size={14} />
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Content className="menu" align="end" sideOffset={6}>
        {Object.entries(sorts).map(([value, label]) => <Menu.Item key={value} onSelect={() => change(value as Sort)}>
          {label}{sort === value && <Check size={14} />}
        </Menu.Item>)}
      </Menu.Content>
    </Menu.Portal>
  </Menu.Root>
}

function Entry({ magnet, admin, tag, edit, remove }: {
  magnet: Magnet; admin: boolean; tag: string; edit: () => void; remove: () => void
}) {
  const { images, title, description, uri, id, commentCount, createdAt } = magnet
  return (
    <article className="entry">
      <div className="thumb">
        {images.length > 0 ? <img src={imageUrl(images[0], true)} loading="lazy" alt="" /> : <MagnetIcon />}
        {images.length > 1 && <span><ImageIcon />{images.length}</span>}
      </div>
      <div className="summary">
        <h2><a className="truncate" href={'#magnet/' + id + tagSuffix(tag)}>{title}</a></h2>
        <p className={'truncate' + (description ? '' : ' mono')}>{description || uri}</p>
        <TagLinks tags={magnet.tags} compact />
      </div>
      <div className="meta">
        <DateLabel date={createdAt} />
        <span title={commentCount + ' comments'}><MessageSquare />{commentCount}</span>
      </div>
      <div className="quick">
        <CopyButton iconOnly label="Copy magnet" value={uri} />
        <a className="ghost icon" title="Open magnet" aria-label="Open magnet" href={uri}><ArrowUpRight /></a>
        {admin && <Menu.Root>
          <Menu.Trigger className="icon ghost" aria-label={'Manage ' + title}><Ellipsis /></Menu.Trigger>
          <Menu.Portal>
            <Menu.Content className="menu" sideOffset={6} align="end">
              <Menu.Item onSelect={edit}><Pencil />Edit magnet</Menu.Item>
              <Menu.Item onSelect={remove}><Trash2 />Delete magnet</Menu.Item>
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>}
      </div>
    </article>
  )
}

export function Library({ user, route }: { user: User; route: string }) {
  const admin = user.role === 'admin'
  const input = useRef<HTMLInputElement>(null)
  const [term, setTerm] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [sort, setSort] = useState<Sort>('newest')
  const [grid, setGrid] = useState(() => localStorage.getItem('view') === 'grid')
  const [editor, setEditor] = useState<Magnet | 'add'>()
  const [remove, setRemove] = useState<Magnet>()
  const [revision, setRevision] = useState(0)
  const changed = () => setRevision(r => r + 1)
  const [path, params] = route.split('?')
  const tag = new URLSearchParams(params).get('tag') ?? ''
  const selected = Number(/^#magnet\/(\d+)$/.exec(path)?.[1])
  const closeDetail = () => location.replace('#library' + tagSuffix(tag))
  const { data, error, refresh } = useQuery<{ magnets: Magnet[]; total: number }>(
    '/magnets?' + new URLSearchParams({ q: query, tag, sort, page: String(page) }), revision,
  )
  const pages = data && Math.max(1, Math.ceil(data.total / 24))

  useEffect(() => {
    const timer = setTimeout(() => { setQuery(term.trim()); setPage(1) }, 200)
    return () => clearTimeout(timer)
  }, [term])
  useEffect(() => {
    setPage(1)
    window.scrollTo(0, 0)
  }, [tag])
  useEffect(() => {
    if (pages && page > pages) setPage(pages)
  }, [page, pages])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey &&
          !document.querySelector('[role="dialog"], [role="menu"]') && document.activeElement !== input.current) {
        event.preventDefault()
        input.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  function setView(value: boolean) {
    setGrid(value)
    localStorage.setItem('view', value ? 'grid' : 'list')
  }

  function saved(magnet: Magnet) {
    if (editor === 'add') {
      if (tag && !magnet.tags.includes(tag)) location.hash = '#library'
      setTerm('')
      setQuery('')
      setPage(1)
      setSort('newest')
      window.scrollTo(0, 0)
    }
    toast.success(editor === 'add' ? 'Magnet added' : 'Changes saved')
    setEditor(undefined)
    changed()
  }

  return <>
    <div className="heading">
      <h1>Magnet library {data && <span className="count">{data.total}</span>}</h1>
      {admin && <button className="primary add" onClick={() => setEditor('add')}><Plus />Add magnet</button>}
    </div>
    <div className="toolbar library-toolbar">
      <div className="input-box search">
        <Search size={18} />
        <input type="search" ref={input} value={term} placeholder="Search magnets…" aria-label="Search magnets"
          onChange={e => setTerm(e.target.value)} />
        {term ? <button aria-label="Clear search" className="ghost icon" onClick={() => { setTerm(''); input.current?.focus() }}>
          <X /></button> : <kbd>/</kbd>}
      </div>
      <TagFilter tag={tag} revision={revision} />
      <SortMenu sort={sort} change={value => { setSort(value); setPage(1) }} />
      <div className="views">
        <button className="icon" aria-label="List view" title="List view" aria-pressed={!grid} onClick={() => setView(false)}><List /></button>
        <button className="icon" aria-label="Grid view" title="Grid view" aria-pressed={grid} onClick={() => setView(true)}><LayoutGrid /></button>
      </div>
    </div>
    {!data ? <Retry error={error} retry={refresh} /> : data.total === 0 ?
      <div className="empty">
        {query || tag ? <>
          <div className="lock"><SearchX size={22} /></div>
          <h2>No matches found</h2>
          <p className="muted">Try another tag, title, description or magnet URL.</p>
          <button onClick={() => { setTerm(''); location.hash = '#library' }}>
            {tag ? 'Clear filters' : 'Clear search'}
          </button>
        </> : <>
          <img src="/magnet.webp" alt="" />
          <h2>No magnets yet</h2>
          <p className="muted">{admin ? 'Add your first magnet to start the collection.' : 'Magnets will appear here when an admin adds them.'}</p>
        </>}
      </div> :
      <div className={grid ? 'entries grid' : 'entries list'}>
        {data.magnets.map(magnet => <Entry key={magnet.id} magnet={magnet} admin={admin} tag={tag}
          edit={() => setEditor(magnet)} remove={() => setRemove(magnet)} />)}
      </div>
    }
    {pages && pages > 1 && <div className="pagination">
      <button disabled={page <= 1} onClick={() => { setPage(page - 1); window.scrollTo(0, 0) }}><ChevronLeft />Previous</button>
      <span>Page {page} of {pages}</span>
      <button disabled={page >= pages} onClick={() => { setPage(page + 1); window.scrollTo(0, 0) }}>Next<ChevronRight /></button>
    </div>}
    {selected > 0 && <Detail id={selected} key={selected} user={user} revision={revision} close={closeDetail}
      edit={setEditor} remove={setRemove} changed={changed} />}
    {editor && <Editor magnet={editor === 'add' ? undefined : editor} saved={saved} close={() => setEditor(undefined)} />}
    {remove && <Confirm title="Delete magnet?" action="Delete magnet" close={() => setRemove(undefined)}
      onConfirm={async () => {
        await api('/magnets/' + remove.id, 'DELETE')
        if (selected === remove.id) closeDetail()
        changed()
        toast.success('Magnet deleted')
      }}>This permanently deletes <strong>{remove.title}</strong> along with its images and comments.</Confirm>}
  </>
}
