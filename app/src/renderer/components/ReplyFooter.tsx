import type { ReplyModel } from '../../shared/types';
import { draftFiles, draftImages, draftText, setDraftText, useDraft } from '../drafts';
import { t } from '../i18n';
import { quickCheck } from '../quick-check';

export function modelLabel(model?: ReplyModel) {
  if (!model) return t('Model not reported');
  const id = model.id;
  switch (model.source) {
    case 'reroute': return t('Provider rerouted · {from} → {id}', { from: model.from, id });
    case 'message': return t('Reported model · {id}', { id });
    case 'session': return t('Session model · {id} (unverified)', { id });
    case 'selected': return t('Selected · {id} (unverified)', { id });
  }
}

function DraftCheck({ taskId }: { taskId: string }) {
  const [draft] = useDraft(taskId);
  const busy = () => !!(draftText(taskId) || draftFiles(taskId).length || draftImages(taskId).length);
  return (
    <button className="link small" disabled={!!draft || busy()}
      title={t('Draft five questions. Sending uses your quota. One score cannot identify a model.')}
      onClick={() => { if (!busy()) setDraftText(taskId, quickCheck().prompt); }}>
      {t('Draft quick check')}
    </button>
  );
}

export function ReplyFooter({ model, check, taskId }: { model?: ReplyModel; check?: string; taskId?: string }) {
  return (
    <div className="reply-model small muted">
      {model?.source === 'reroute' ? <strong>{modelLabel(model)}</strong> : modelLabel(model)}
      {check && <span>{check}</span>}
      {taskId && <DraftCheck taskId={taskId} />}
    </div>
  );
}
