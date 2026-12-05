/** A file sent as bytes (pasted, with no file on disk behind it). */
export const maxChatUploadBytes = 20_000_000;
/** A file on this computer, streamed to the host. */
export const maxChatUploadPathBytes = 500_000_000;
/** Files added at once. */
export const maxChatUploadCount = 20;

/** A file attached to a message being written: shown as a card, sent as an @-mention of its path. */
export interface FileCard {
  /** As the agent reads it: relative to its folder, from ~, or absolute (an upload on its host). */
  path: string;
  name: string;
  dir?: boolean;
  /** Copied to the agent's host for this message (taken off before sending: removed there too). */
  uploaded?: boolean;
}
