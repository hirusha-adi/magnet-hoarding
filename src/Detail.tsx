import { useEffect, useState, type FormEvent } from 'react'
import { ArrowUpRight, ChevronLeft, ChevronRight, Pencil, Send, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { api, imageUrl, useFormError, useQuery, type Comment, type Magnet, type User } from './api'
import { Busy, Confirm, CopyButton, DateLabel, Message, Modal, Retry } from './ui'
import { TagLinks } from './Tags'

function Gallery({ images }: { images: number[] }) {
  const [index, setIndex] = useState<number>()
  const size = images.length
  useEffect(() => {
    if (index === undefined || size < 2) return
    function move(event: KeyboardEvent) {
      if (event.key === 'ArrowLeft') setIndex(i => ((i ?? 0) + size - 1) % size)
      if (event.key === 'ArrowRight') setIndex(i => ((i ?? 0) + 1) % size)
    }
    window.addEventListener('keydown', move)
    return () => window.removeEventListener('keydown', move)
  }, [index, size])

  return <div className="gallery">
    {images.map((id, i) => (
      <button key={id} onClick={() => setIndex(i)} aria-label={'View image ' + (i + 1)}>
        <img src={imageUrl(id, true)} alt="" />
      </button>
    ))}
    {index !== undefined && <Modal title={'Image ' + (index + 1) + ' of ' + size}
      close={() => setIndex(undefined)} className="lightbox">
      <img src={imageUrl(images[index])} alt={'Attachment ' + (index + 1)} />
      {size > 1 && <div className="photo-controls">
        <button aria-label="Previous image" className="icon" onClick={() => setIndex((index + size - 1) % size)}><ChevronLeft /></button>
        <button aria-label="Next image" className="icon" onClick={() => setIndex((index + 1) % size)}><ChevronRight /></button>
      </div>}
    </Modal>}
  </div>
}

function Comments({ comments, path, user, changed }: {
  comments: Comment[]; path: string; user: User; changed: () => void
}) {
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const { error, retryIn, report, clear } = useFormError()
  const [remove, setRemove] = useState<number>()
  async function post(event: FormEvent) {
    event.preventDefault()
    if (busy || retryIn || !body.trim()) return
    setBusy(true)
    clear()
    try {
      await api(path, 'POST', { body })
      setBody('')
      changed()
      toast.success('Comment posted')
    } catch (err) {
      report(err)
    } finally {
      setBusy(false)
    }
  }
  return <section className="comments">
    <h3>Comments <span className="count">{comments.length}</span></h3>
    <form onSubmit={post}>
      <textarea aria-label="Comment" placeholder="Leave a comment…" rows={2} maxLength={3000}
        value={body} onChange={e => setBody(e.target.value)} disabled={busy}
        onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') e.currentTarget.form?.requestSubmit() }} />
      <div className="comment-submit">
        <span className="truncate">Posting as <strong>{user.name}</strong></span>
        <button className="primary" disabled={busy || !!retryIn || !body.trim()}>
          {retryIn ? 'Retry in ' + retryIn + 's' : <>{busy ? <Busy /> : <Send />}Post comment</>}
        </button>
      </div>
      <Message>{error}</Message>
    </form>
    {comments.slice().reverse().map(comment => (
      <article key={comment.id} className="comment">
        <div>
          <strong className="wrap">{comment.author}</strong>
          {comment.role === 'admin' && <span className="badge">Admin</span>}
          <DateLabel date={comment.createdAt} time />
          {user.role === 'admin' &&
            <button className="ghost icon" aria-label="Delete comment" onClick={() => setRemove(comment.id)}><Trash2 /></button>}
        </div>
        <p className="wrap">{comment.body}</p>
      </article>
    ))}
    {remove && <Confirm title="Delete comment?" action="Delete comment" close={() => setRemove(undefined)}
      onConfirm={async () => {
        await api(path + '/' + remove, 'DELETE')
        changed()
        toast.success('Comment deleted')
      }}>This comment will be permanently removed.</Confirm>}
  </section>
}

type Props = {
  id: number; user: User; revision: number; close: () => void
  edit: (magnet: Magnet) => void; remove: (magnet: Magnet) => void; changed: () => void
}

export function Detail({ id, user, revision, close, edit, remove, changed }: Props) {
  const path = '/magnets/' + id
  const { data, error, refresh } = useQuery<{magnet: Magnet; comments: Comment[]}>(path, revision)
  if (!data) return <Modal title="Magnet details" close={close}><Retry error={error} retry={refresh} /></Modal>
  const { magnet } = data
  return <Modal title={magnet.title} close={close} className="details">
    <div className="detail-meta">
      <span>Added <DateLabel date={magnet.createdAt} /></span>
      {user.role === 'admin' && <div>
        <button className="ghost" onClick={() => edit(magnet)}><Pencil />Edit</button>
        <button className="icon ghost" title="Delete magnet" aria-label="Delete magnet" onClick={() => remove(magnet)}><Trash2 /></button>
      </div>}
    </div>
    <TagLinks tags={magnet.tags} />
    {magnet.description && <p className="wrap description">{magnet.description}</p>}
    {magnet.images.length > 0 && <Gallery key={magnet.images.join(',')} images={magnet.images} />}
    <input readOnly aria-label="Magnet URL" className="uri" value={magnet.uri} onFocus={e => e.target.select()} />
    <div className="magnet-actions">
      <CopyButton value={magnet.uri} label="Copy magnet" />
      <a className="button" href={magnet.uri}>Open magnet <ArrowUpRight /></a>
    </div>
    <Comments comments={data.comments} path={path + '/comments'} user={user} changed={changed} />
  </Modal>
}
