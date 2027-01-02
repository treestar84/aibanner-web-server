// Keep @ in article paths and query parameters. User information in the
// authority can make a different host appear to be the publisher.
export function isArticleLink(value: unknown): value is string {
  if (typeof value !== "string" || /[\p{Cc}\\]/u.test(value)) return false;
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value.trim())?.[1];
  if (!authority || /[@\s]|%40/i.test(authority)) return false;
  try {
    const url = new URL(value);
    return Boolean(url.hostname) && !url.username && !url.password && url.port !== "0";
  } catch {
    return false;
  }
}

export function articleImage(value: string | null | undefined): string {
  if (value && /^\/(?!\/)/.test(value) && !/[\p{Cc}\\]/u.test(value)) return value;
  return isArticleLink(value) ? value : "/images/default-thumbnail.png";
}

// The HTTPS site should not issue mixed-content image requests. Keep legacy
// publisher links (including http) usable when the reader opens the article.
export function webArticleImage(value: string | null | undefined): string {
  const image = articleImage(value).trim();
  return image.startsWith("/") || /^https:\/\//i.test(image)
    ? image : "/images/default-thumbnail.png";
}
