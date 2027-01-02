// Vercel 공개 저장소들은 같은 도메인 접미사를 쓴다. 업로드에 연결된 한 곳만
// 허용한다. store_ 접두사는 SDK가 URL을 만들 때 제거한다.
export function linkedBlobStoreId(): string | null {
  const id = process.env.BLOB_STORE_ID?.trim().replace(/^store_/, "").toLowerCase();
  return id && /^[a-z0-9-]{1,63}$/.test(id) ? id : null;
}

// 이전 임시글에는 WebP 변환 전의 jpg/jpeg/png/gif 경로도 저장돼 있다.
// 관리자가 수정하는 통합 목록은 에디터픽과 게시판의 두 업로드 경로를 사용한다.
// URL을 정규화하기 전에 검사해 경로 치환이나 쿼리 등이 있는 주소를 거부한다.
const uploadUrl = /^https:\/\/([A-Za-z0-9-]+)\.public\.blob\.vercel-storage\.com\/(community-posts|expert-picks)\/[A-Za-z0-9_-]+\.(?:jpe?g|png|webp|gif)$/;

export function isAllowedBlobImageUrl(
  raw: string, folder?: "community-posts" | "expert-picks",
): boolean {
  if (typeof raw !== "string") return false;
  const match = uploadUrl.exec(raw);
  return !!match && match[1].toLowerCase() === linkedBlobStoreId() && (!folder || folder === match[2]);
}
