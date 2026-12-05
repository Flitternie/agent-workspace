import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import type { ImageRef } from '../../shared/types';
import { call, errorText } from '../api';
import { t } from '../i18n';
import { Icon } from './bits';
import { mentionText } from '../../shared/file-match';
import { draftFiles, draftImages, setDraftFiles, setDraftImages } from '../drafts';
import type { FileCard } from '../../shared/chat-uploads';

/**
 * Images in a message: pasted, dropped or picked in a message box, shown as thumbnails until sent,
 * then with the message in the conversation. Each image is prepared here (converted to a format
 * both CLIs take, shrunk when too large) and stored by the main process, which hands it to the CLI.
 */

/** Long edge after shrinking: within Codex's 2048 and Claude's limit for messages with many images. */
const MAX_EDGE = 2000;
/** Stored bytes per image (the main process refuses more): a too-large image breaks a Claude session for good. */
const MAX_BYTES = 3_500_000;
const MAX_IMAGES = 10;
const KEPT_AS_IS = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

export const imageUrl = (id: string) => `amw-image://img/${id}`;

/** The image as bytes to store: unchanged when it already fits, otherwise redrawn smaller (PNG stays PNG while it fits, else JPEG). */
export async function prepareImage(file: Blob): Promise<Uint8Array<ArrayBuffer>> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(t('This image format cannot be read here; save it as PNG or JPEG and add it again.'));
  }
  const { width, height } = bitmap;
  if (KEPT_AS_IS.includes(file.type) && file.size <= MAX_BYTES && Math.max(width, height) <= MAX_EDGE) {
    bitmap.close();
    return new Uint8Array(await file.arrayBuffer());
  }
  let scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const tries: Array<[string, number?]> = file.type === 'image/png' ? [['image/png'], ['image/jpeg', 0.9]] : [['image/jpeg', 0.9], ['image/jpeg', 0.75]];
      for (const [type, quality] of tries) {
        const blob = await canvas.convertToBlob({ type, quality });
        if (blob.size <= MAX_BYTES) return new Uint8Array(await blob.arrayBuffer());
      }
      scale *= 0.75;
    }
  } finally {
    bitmap.close();
  }
  throw new Error(t('The image is too large.'));
}

export interface Attachment {
  ref: ImageRef;
}

/**
 * A message box's attachments until it is sent: images (sent with the message) and other files, as
 * cards (`onOtherFiles` makes them: the agent reads a file where it runs, so one on an SSH host gets a
 * copy there), sent as @-mentions of their paths. Add (paste, drop, pick), remove, clear.
 */
/** What a dragged agent row carries (Sidebar): its task id. */
export const AGENT_DRAG = 'application/x-amw-agent';
/** What a dragged file tree row carries (FileTree): its full path, and whether it is a folder. */
export const PATH_DRAG = 'application/x-amw-path';

export function useAttachments(
  onOtherFiles?: (files: File[], add: (card: FileCard) => void) => Promise<void>,
  taskId?: string,
  onAgent?: (otherTaskId: string) => Promise<void>,
  /** A file or folder dragged from the file tree: mentioned at the caret. */
  onPath?: (path: string, dir: boolean) => void,
) {
  // With an agent given, the images wait with its unsent message: leaving the page and coming back
  // (or going to its Overview tile) finds them still there. Kept through a ref as well as state so an
  // image finishing after the box is gone, or a send clearing it, still updates what is kept.
  const [items, setItemsState] = useState<Attachment[]>(() => (taskId ? draftImages(taskId).map((ref) => ({ ref })) : []));
  const current = useRef(items);
  const taskIdRef = useRef(taskId);
  taskIdRef.current = taskId;
  const setItemsFor = (forTask: string | undefined, update: (list: Attachment[]) => Attachment[]) => {
    if (forTask === taskIdRef.current) {
      current.current = update(current.current);
      setItemsState(current.current);
      if (forTask) setDraftImages(forTask, current.current.map((a) => a.ref));
    } else if (forTask) {
      const next = update(draftImages(forTask).map((ref) => ({ ref })));
      setDraftImages(forTask, next.map((a) => a.ref));
    }
  };
  const setItems = (update: (list: Attachment[]) => Attachment[]) => setItemsFor(taskIdRef.current, update);
  const [files, setFilesState] = useState<FileCard[]>(() => (taskId ? draftFiles(taskId) : []));
  const currentFiles = useRef(files);
  const setFilesFor = (forTask: string | undefined, update: (list: FileCard[]) => FileCard[]) => {
    if (forTask === taskIdRef.current) {
      currentFiles.current = update(currentFiles.current);
      setFilesState(currentFiles.current);
      if (forTask) setDraftFiles(forTask, currentFiles.current);
    } else if (forTask) setDraftFiles(forTask, update(draftFiles(forTask)));
  };
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    const next = taskId ? draftImages(taskId).map((ref) => ({ ref })) : [];
    current.current = next;
    setItemsState(next);
    currentFiles.current = taskId ? draftFiles(taskId) : [];
    setFilesState(currentFiles.current);
    setError('');
  }, [taskId]);
  const count = useRef(0);
  count.current = items.length;
  // Images are prepared one at a time, in the order they came (a large one takes longer), and
  // the ones still waiting count against the limit.
  const queue = useRef(Promise.resolve());
  const pending = useRef(0);

  const add = async (files: File[]) => {
    const forTask = taskIdRef.current;
    const isImage = (f: File) => f.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|avif|heic|tiff?)$/i.test(f.name);
    const images = files.filter(isImage);
    const others = files.filter((f) => !isImage(f));
    setError('');
    if (others.length) {
      if (onOtherFiles) {
        setBusy((count) => count + 1);
        queue.current = queue.current.then(async () => {
          try {
            await onOtherFiles(others, (card) => setFilesFor(forTask, (list) => (list.some((f) => f.path === card.path) ? list : [...list, card])));
          } catch (error) {
            if (forTask === taskIdRef.current) setError(errorText(error));
          } finally {
            setBusy((count) => count - 1);
          }
        });
        await queue.current;
      } else setError(t('Only images can be attached. To point the agent at a file, type @ and its name.'));
    }
    if (!images.length) return;
    const room = Math.max(0, MAX_IMAGES - count.current - pending.current);
    if (images.length > room) setError(t('At most {n} images per message.', { n: MAX_IMAGES }));
    for (const file of images.slice(0, room)) {
      pending.current++;
      setBusy((b) => b + 1);
      queue.current = queue.current.then(async () => {
        try {
          const bytes = await prepareImage(file);
          const ref = await call('attachment:save', { bytes, name: file.name || undefined });
          setItemsFor(forTask, (list) => (list.some((a) => a.ref.id === ref.id) ? list : [...list, { ref }]));
        } catch (e) {
          if (forTask === taskIdRef.current) setError(errorText(e));
        } finally {
          pending.current--;
          setBusy((b) => b - 1);
        }
      });
    }
    await queue.current;
  };

  /** Pasted images are added; pasted text still goes into the box (an image copied from a page often carries both). */
  const onPaste = (e: ClipboardEvent) => {
    // Images, and files copied in Finder (mentioned, as when dropped).
    const files = Array.from(e.clipboardData.files);
    if (!files.length || (!onOtherFiles && !files.some((f) => f.type.startsWith('image/')))) return;
    if (!e.clipboardData.getData('text/plain')) e.preventDefault();
    void add(files);
  };
  const [dragging, setDragging] = useState(false);
  // Files, or (when the box takes them) an agent dragged from the sidebar.
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).some((x) => x === 'Files' || (onAgent && x === AGENT_DRAG) || (onPath && x === PATH_DRAG));
  const dropProps = {
    onDragOver: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragging(true);
    },
    onDragLeave: (e: DragEvent) => {
      if (!(e.currentTarget as Node).contains(e.relatedTarget as Node)) setDragging(false);
    },
    onDrop: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragging(false);
      const dragged = onPath ? e.dataTransfer.getData(PATH_DRAG) : '';
      if (dragged) {
        try {
          const { path, dir } = JSON.parse(dragged) as { path: string; dir: boolean };
          if (path) onPath!(path, !!dir);
        } catch {
          /* not one of ours */
        }
        return;
      }
      const agent = onAgent ? e.dataTransfer.getData(AGENT_DRAG) : '';
      if (agent) {
        setError('');
        void onAgent!(agent).catch((err) => setError(errorText(err)));
        return;
      }
      void add(Array.from(e.dataTransfer.files));
    },
  };
  return {
    items,
    refs: items.map((a) => a.ref),
    busy: busy > 0,
    error,
    dragging,
    add,
    onPaste,
    dropProps,
    remove: (id: string) => setItems((list) => list.filter((a) => a.ref.id !== id)),
    /** Files, as cards; sent as @-mentions (withFiles). */
    files,
    /** A file card taken off: returned, so a copy made for it can be removed. */
    removeFile: (path: string) => {
      const card = currentFiles.current.find((f) => f.path === path);
      setFilesFor(taskIdRef.current, (list) => list.filter((f) => f.path !== path));
      return card;
    },
    clear: () => {
      setItems(() => []);
      setFilesFor(taskIdRef.current, () => []);
      setError('');
    },
    clearError: () => setError(''),
  };
}

/** Thumbnails above the text of a message being written, each removable. */
export function AttachmentStrip({ items, files = [], busy, onRemove, onRemoveFile }: { items: Attachment[]; files?: FileCard[]; busy: boolean; onRemove: (id: string) => void; onRemoveFile?: (path: string) => void }) {
  if (!items.length && !files.length && !busy) return null;
  return (
    <div className="attach-strip" data-testid="attach-strip">
      {files.map((f) => (
        <span key={f.path} className="attach-file" title={f.path} data-testid="attach-file">
          <Icon name={f.dir ? 'folder' : 'file'} size={14} />
          <span className="attach-file-name">{f.name}</span>
          {onRemoveFile ? (
            <button className="attach-remove" aria-label={t('Remove {name}', { name: f.name })} onClick={() => onRemoveFile(f.path)}>
              <Icon name="x" size={10} />
            </button>
          ) : null}
        </span>
      ))}
      {items.map((a) => (
        <span key={a.ref.id} className="attach-thumb" title={a.ref.name}>
          <img src={imageUrl(a.ref.id)} alt={a.ref.name ?? t('Image')} />
          <button className="attach-remove" aria-label={t('Remove image')} onClick={() => onRemove(a.ref.id)}>
            <Icon name="x" size={10} />
          </button>
        </span>
      ))}
      {busy ? <span className="attach-thumb attach-loading" aria-label={t('Adding attachment…')} /> : null}
    </div>
  );
}

/** The button that picks attachments: images, and (where the box takes them) any other files. */
export function AttachButton({ onFiles, disabled, imagesOnly }: { onFiles: (files: File[]) => void; disabled?: boolean; imagesOnly?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        className="attach-btn"
        aria-label={imagesOnly ? t('Add image') : t('Add attachment')}
        data-tip={imagesOnly ? t('Add image (or paste / drop one)') : t('Add attachment (or paste / drop one)')}
        disabled={disabled}
        onClick={() => input.current?.click()}
        data-testid="attach-image"
      >
        <Icon name={imagesOnly ? 'image' : 'attach'} />
      </button>
      <input
        ref={input}
        type="file"
        accept={imagesOnly ? 'image/*' : undefined}
        multiple
        hidden
        onChange={(e) => {
          onFiles(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
    </>
  );
}

/** A file card taken off a message: the copy made for it on the agent's host goes too (a file of the user's own stays). */
export function removeFileCard(taskId: string | undefined, card: FileCard | undefined): void {
  if (taskId && card?.uploaded) void call('files:removeUpload', { taskId, path: card.path }).catch(() => {});
}

/** A path as an agent in `cwd` reads it in a mention: relative inside its folder, else full; a folder ends in /. */
export function mentionPath(path: string, cwd: string, dir = false): string {
  const root = cwd.replace(/\/+$/, '');
  const p = path === root ? '.' : path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
  return dir && !p.endsWith('/') ? `${p}/` : p;
}

/** A message's text with its file cards, as @-mentions after it. */
export function withFiles(text: string, files: FileCard[]): string {
  if (!files.length) return text;
  const mentions = files.map((f) => mentionText({ path: f.path, dir: !!f.dir })).join('').trim();
  return text ? `${text}\n\n${mentions}` : mentions;
}

/** A message's images in the conversation; one opens large on click. An image that could not be kept shows as such. */
export function MessageImages({ images }: { images: ImageRef[] }) {
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  return (
    <div className="msg-images" data-testid="msg-images">
      {images.map((img, i) =>
        img.id ? (
          <button key={`${img.id}-${i}`} className="msg-image" onClick={() => setOpen(img.id)} title={img.name}>
            <img src={imageUrl(img.id)} alt={img.name ?? t('Image')} loading="lazy" />
          </button>
        ) : (
          <span key={`missing-${i}`} className="msg-image missing" title={img.name}>
            <Icon name="image" /> {t('Image not available')}
          </span>
        ),
      )}
      {open
        ? createPortal(
            <div className="image-lightbox" onClick={() => setOpen(null)} data-testid="image-lightbox">
              <img src={imageUrl(open)} alt="" />
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
