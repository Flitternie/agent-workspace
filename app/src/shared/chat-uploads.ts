export const maxChatUploadBytes = 20_000_000;

export async function addChatUploadMentions(
  files: File[],
  upload: (name: string, bytes: Uint8Array<ArrayBuffer>) => Promise<string>,
  append: (mention: string) => void,
): Promise<void> {
  if (files.length > 20) throw new Error('Select up to 20 documents at a time.');
  for (const file of files) {
    if (file.size > maxChatUploadBytes) throw new Error(`${file.name} exceeds 20 MB.`);
  }
  for (const file of files) {
    const path = await upload(file.name, new Uint8Array(await file.arrayBuffer()));
    append(`@"${path}" `);
  }
}
