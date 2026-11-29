import { validatePackedCore, type ContentManifest } from "./contract";

/** 검증 실패/업로드 실패/lease 경합에서 pointer가 승격되지 않는 순서를 고정한다. */
export async function publishVerifiedCore(input: {
  bytes: Buffer;
  manifest: ContentManifest;
  upload: () => Promise<string>;
  readPublic: (url: string) => Promise<Buffer>;
  verifyLease: () => Promise<boolean>;
  advance: () => Promise<string>;
}): Promise<string> {
  validatePackedCore(input.bytes, input.manifest.core.sha256);
  const url = await input.upload();
  validatePackedCore(await input.readPublic(url), input.manifest.core.sha256);
  if (!(await input.verifyLease()))
    throw new Error("Publication lease expired");
  return input.advance();
}
