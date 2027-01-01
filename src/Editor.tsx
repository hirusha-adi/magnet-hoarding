import { useEffect, useEffectEvent, useRef, useState, type FormEvent } from 'react'
import { ImagePlus, Pencil, Plus, X } from 'lucide-react'
import { api, errorText, imageUrl, useQuery, type Magnet, type TagSummary } from './api'
import { Busy, Confirm, Message, Modal } from './ui'

function Preview({ file }: { file: File }) {
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    const url = URL.createObjectURL(file)
    setSrc(url)
    return () => URL.revokeObjectURL(url)
  }, [file])
  return <img src={src} alt={file.name} />
}

function mergeTags(tags: string[], values: string[]) {
  const names = new Map(tags.map(tag => [tag.toLowerCase(), tag]))
  for (const value of values) {
    const tag = value.trim().replace(/\s+/g, ' ').normalize()
    if (tag && !names.has(tag.toLowerCase())) names.set(tag.toLowerCase(), tag)
  }
  return [...names.values()]
}

export function Editor({ magnet, close, saved }: {
  magnet?: Magnet; close: () => void; saved: (magnet: Magnet) => void
}) {
  const [title, setTitle] = useState(magnet?.title || '')
  const [uri, setUri] = useState(magnet?.uri || '')
  const [description, setDescription] = useState(magnet?.description || '')
  const [tags, setTags] = useState(magnet?.tags ?? [])
  const [draft, setDraft] = useState('')
  const tagInput = useRef<HTMLInputElement>(null)
  const { data: available } = useQuery<{ tags: TagSummary[] }>('/tags')
  const [images, setImages] = useState<(number | File)[]>(magnet?.images ?? [])
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [discard, setDiscard] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const replaceIndex = useRef<number | undefined>(undefined)

  function addTag() {
    setTags(mergeTags(tags, [draft]))
    setDraft('')
    tagInput.current?.focus()
  }

  function cancel() {
    const original = magnet?.images ?? []
    const dirty = images.length !== original.length || images.some((item, i) => item !== original[i]) ||
      draft.trim() || tags.length !== (magnet?.tags.length ?? 0) || tags.some((tag, i) => tag !== magnet?.tags[i]) ||
      title !== (magnet?.title ?? '') || uri !== (magnet?.uri ?? '') || description !== (magnet?.description ?? '')
    if (dirty) setDiscard(true)
    else close()
  }

  function choose(index?: number) {
    if (!picker.current) return
    replaceIndex.current = index
    picker.current.multiple = index === undefined
    picker.current.click()
  }

  function attach(incoming: FileList, index?: number) {
    if (busy || !incoming.length) return
    const added = Array.from(incoming)
    if (index === undefined && images.length + added.length > 10) return setError('Choose up to 10 images per magnet.')
    if (added.some(file => !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type))) {
      return setError('Choose JPEG, PNG, WebP or GIF images.')
    }
    if (added.some(file => file.size > 8 * 1024 * 1024)) return setError('Each image must be 8 MiB or smaller.')
    setError('')
    setImages(previous => index === undefined
      ? [...previous, ...added]
      : previous.map((item, i) => i === index ? added[0] : item))
  }

  const paste = useEffectEvent((event: ClipboardEvent) => {
    if (discard || !event.clipboardData?.files.length) return
    event.preventDefault()
    attach(event.clipboardData.files)
  })
  useEffect(() => {
    document.addEventListener('paste', paste)
    return () => document.removeEventListener('paste', paste)
  }, [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    const data = new FormData()
    data.set('title', title)
    data.set('uri', uri)
    data.set('description', description)
    data.set('tags', JSON.stringify(mergeTags(tags, [draft])))
    if (magnet) {
      data.set('updatedAt', magnet.updatedAt)
      data.set('imageOrder', JSON.stringify(images.map(item => typeof item === 'number' ? item : null)))
    }
    for (const item of images) if (item instanceof File) data.append('images', item)
    try {
      const result = await api<{ magnet: Magnet }>(
        magnet ? '/magnets/' + magnet.id : '/magnets', magnet ? 'PUT' : 'POST', data,
      )
      saved(result.magnet)
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }

  return (
    <Modal title={magnet ? 'Edit magnet' : 'Add magnet'} close={cancel} busy={busy}>
      <form className="stack" onSubmit={submit}>
        <div className="field">
          <label htmlFor="magnet-title">Title</label>
          <input id="magnet-title" value={title} required maxLength={250}
            onChange={e => setTitle(e.target.value)} placeholder="Give your magnet a title" />
        </div>
        <div className="field">
          <label htmlFor="magnet-url">Magnet URL</label>
          <input id="magnet-url" value={uri} required maxLength={32768} spellCheck={false}
            autoComplete="off" onChange={e => setUri(e.target.value)} placeholder="magnet:?xt=urn:btih:…" />
        </div>
        <div className="field">
          <label htmlFor="description">Description <span>(optional)</span></label>
          <textarea id="description" rows={3} maxLength={10000} value={description}
            onChange={e => setDescription(e.target.value)} placeholder="Add details about this magnet" />
        </div>
        <div className="field">
          <label htmlFor="tag-input">Tags <span>(optional)</span></label>
          <div className="input-box tag-input">
            {tags.map(tag => <span className="tag-chip" key={tag}>
              <span className="wrap">{tag}</span>
              <button type="button" className="icon ghost" aria-label={'Remove tag ' + tag}
                onClick={() => setTags(tags.filter(name => name !== tag))}><X size={13} /></button>
            </span>)}
            <div className="tag-draft">
              <input id="tag-input" ref={tagInput} value={draft} list="known-tags" autoComplete="off"
                placeholder={tags.length ? 'Add another tag' : 'Type a tag and press Enter or comma'}
                onChange={event => {
                  const values = event.target.value.split(',')
                  setDraft(values.pop() ?? '')
                  if (values.length) setTags(mergeTags(tags, values))
                }}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing) return
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    addTag()
                  }
                  if (event.key === 'Backspace' && !draft) setTags(tags.slice(0, -1))
                }} />
              {draft.trim() && <button className="icon ghost" type="button" aria-label="Add tag" title="Add tag"
                onClick={addTag}><Plus size={16} /></button>}
            </div>
          </div>
          <datalist id="known-tags">
            {available?.tags.filter(tag => !tags.includes(tag.name)).map(tag =>
              <option key={tag.name} value={tag.name} />)}
          </datalist>
        </div>
        <div className="field">
          <label htmlFor="images">Images <span>(optional)</span></label>
          <input type="file" hidden multiple ref={picker} accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={e => {
              if (e.target.files) attach(e.target.files, replaceIndex.current)
              e.target.value = ''
            }} />
          <button type="button" id="images" className={'dropzone' + (dragging ? ' dragging' : '')}
            onClick={() => choose()}
            onDragOver={e => { e.preventDefault(); setDragging(true) }}
            onDragLeave={() => setDragging(false)}
            onDrop={e => { e.preventDefault(); setDragging(false); attach(e.dataTransfer.files) }}>
            <ImagePlus size={21} />
            <span><strong>Upload</strong>, drag and drop or paste images</span>
            <small>Up to 10 images · 8 MiB each · JPEG, PNG, WebP, GIF</small>
          </button>
          {images.length > 0 && <div className="previews">
            {images.map((item, index) => <div key={typeof item === 'number' ? item : 'file-' + index}>
              {typeof item === 'number' ? <img src={imageUrl(item, true)} alt="" /> : <Preview file={item} />}
              <button type="button" className="icon replace" title="Replace image" aria-label={'Replace image ' + (index + 1)}
                onClick={() => choose(index)}><Pencil size={13} /></button>
              <button type="button" className="icon" title="Remove image" aria-label={'Remove image ' + (index + 1)}
                onClick={() => {
                  setError('')
                  setImages(images.filter((_, i) => i !== index))
                }}><X size={14} /></button>
            </div>)}
          </div>}
        </div>
        <Message>{error}</Message>
        <div className="actions">
          <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
          <button className="primary" disabled={busy}>{busy && <Busy />}{magnet ? 'Save changes' : 'Add magnet'}</button>
        </div>
      </form>
      {discard && <Confirm title="Discard changes?" action="Discard" onConfirm={close} close={() => setDiscard(false)}>
        Your changes to this magnet haven’t been saved.
      </Confirm>}
    </Modal>
  )
}
