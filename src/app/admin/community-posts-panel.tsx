"use client";

import { useCallback, useEffect, useState, type SyntheticEvent } from "react";

interface CommunityPostItem {
  id: number;
  title_ko: string | null;
  body_ko: string;
  title_en?: string;
  body_en?: string;
  image_url: string | null;
  link_url: string | null;
  link_domain: string | null;
  author_type: "editor" | "user";
  author_device_id: string | null;
  author_label: string | null;
  created_at: string;
  updated_at: string;
  version: number;
}

interface ReportedPostItem {
  id: number;
  title_ko: string | null;
  body_ko: string;
  title_en: string;
  body_en: string;
  image_url: string;
  author_key: string | null;
  can_moderate_author: boolean;
  banned_permanently: boolean | null;
  status: string;
  report_count: number;
  revision: number;
  version: number;
  posts: number;
  images: number;
  authors: number;
  pending: number;
  first_report: string | null;
}

async function readErrorMessage(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    if (typeof data.error === "string" && data.error.trim()) return data.error;
  } catch {
    // ignore
  }
  return `${res.status} ${res.statusText}`;
}

function authorBadge(item: CommunityPostItem): string {
  if (item.author_type === "editor") return "에디터픽";
  if (!item.author_device_id) return item.author_label || "관리자(테스트)";
  return `사용자(${item.author_device_id.slice(0, 8)}…)`;
}

interface PostFormState {
  title: string;
  body: string;
  imageUrl: string;
  linkUrl: string;
  linkDomain: string;
  authorLabel: string;
  titleEn: string;
  bodyEn: string;
}

const EMPTY_FORM: PostFormState = {
  title: "",
  body: "",
  imageUrl: "",
  linkUrl: "",
  linkDomain: "",
  authorLabel: "",
  titleEn: "",
  bodyEn: "",
};

function PostImageField({
  imageUrl,
  onChange,
}: {
  imageUrl: string;
  onChange: (url: string) => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");

  const handleSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploading(true);
    setError("");
    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/admin/community-posts/upload-image", {
        method: "POST",
        body: formData,
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = await res.json();
      onChange(data.imageUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : "이미지 업로드 실패");
    } finally {
      setUploading(false);
    }
  };

  return (
    <div>
      <label className="block text-xs font-semibold text-zinc-300 mb-1.5">이미지 (선택)</label>
      <div className="flex items-center gap-3">
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          onChange={handleSelect}
          disabled={uploading}
          className="text-sm text-zinc-300"
        />
        {imageUrl && (
          <button
            type="button"
            onClick={() => onChange("")}
            className="text-xs text-red-400 hover:text-red-300"
          >
            이미지 제거
          </button>
        )}
      </div>
      {uploading && <p className="text-xs text-zinc-500 mt-1">업로드 중...</p>}
      {error && <p className="text-xs text-red-400 mt-1">{error}</p>}
      {imageUrl && !uploading && (
        // 미리보기 — 실제로 피드에 노출될 이미지를 그대로 보여준다.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={imageUrl} alt="미리보기" className="mt-2 h-32 rounded-lg object-cover border border-zinc-700" />
      )}
    </div>
  );
}

function PostForm({
  initial,
  submitLabel,
  busy,
  onSubmit,
  onCancel,
  english = false,
}: {
  initial: PostFormState;
  submitLabel: string;
  busy: boolean;
  onSubmit: (form: PostFormState) => void;
  onCancel?: () => void;
  english?: boolean;
}) {
  const [form, setForm] = useState<PostFormState>(initial);

  const handleSubmit = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    onSubmit(form);
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-xl border border-zinc-700 bg-zinc-900/70 p-5 flex flex-col gap-4"
    >
      <div>
        <label className="block text-xs font-semibold text-zinc-300 mb-1.5">제목 (선택)</label>
        <input
          className="w-full rounded-lg bg-zinc-950 border border-zinc-700 px-3 py-2 text-sm outline-none focus:border-emerald-400"
          value={form.title}
          onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
          placeholder="제목 없이 본문만 올려도 됩니다"
          maxLength={100}
        />
      </div>

      <div>
        <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
          본문 <span className="text-red-400">*</span>
        </label>
        <textarea
          className="w-full rounded-lg bg-zinc-950 border border-zinc-700 px-3 py-2 text-sm outline-none focus:border-emerald-400 min-h-[140px] resize-y whitespace-pre-wrap"
          value={form.body}
          onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}
          maxLength={1000}
        />
        <p className="text-xs text-zinc-500 mt-1">{form.body.length} / 1000자</p>
      </div>

      {english && (
        <fieldset className="min-w-0 rounded-lg border border-zinc-700 p-3 space-y-3">
          <legend className="px-1 text-sm font-semibold text-zinc-200">English 게시본</legend>
          <p className="text-xs text-zinc-400">
            직접 작성한 영문을 입력하세요. 본문을 비워 저장하면 한국어만 표시됩니다.
          </p>
          <label className="block text-xs text-zinc-300">
            영어 제목 (선택)
            <input
              lang="en"
              className="mt-1 w-full rounded-lg bg-zinc-950 border border-zinc-700 px-3 py-2 text-sm"
              value={form.titleEn}
              maxLength={100}
              onChange={(e) => setForm((previous) => ({ ...previous, titleEn: e.target.value }))}
            />
          </label>
          <label className="block text-xs text-zinc-300">
            영어 본문
            <textarea
              lang="en"
              className="mt-1 w-full rounded-lg bg-zinc-950 border border-zinc-700 px-3 py-2 text-sm min-h-[120px]"
              value={form.bodyEn}
              maxLength={1000}
              required={form.titleEn.trim().length > 0}
              onChange={(e) => setForm((previous) => ({ ...previous, bodyEn: e.target.value }))}
            />
          </label>
        </fieldset>
      )}

      <PostImageField
        imageUrl={form.imageUrl}
        onChange={(imageUrl) => setForm((f) => ({ ...f, imageUrl }))}
      />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label className="block text-xs font-semibold text-zinc-300 mb-1.5">링크 URL (선택)</label>
          <input
            className="w-full rounded-lg bg-zinc-950 border border-zinc-700 px-3 py-2 text-sm outline-none focus:border-emerald-400"
            value={form.linkUrl}
            onChange={(e) => setForm((f) => ({ ...f, linkUrl: e.target.value }))}
            placeholder="https://..."
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
            작성자 표시명 (선택, 신규 작성 시에만 적용)
          </label>
          <input
            className="w-full rounded-lg bg-zinc-950 border border-zinc-700 px-3 py-2 text-sm outline-none focus:border-emerald-400"
            value={form.authorLabel}
            onChange={(e) => setForm((f) => ({ ...f, authorLabel: e.target.value }))}
            placeholder="예: 관리자(테스트)"
            maxLength={40}
          />
        </div>
      </div>

      <div className="flex justify-end gap-2 pt-1">
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-zinc-600 text-zinc-300 hover:text-zinc-100 px-4 py-2 text-sm font-bold"
          >
            취소
          </button>
        )}
        <button
          type="submit"
          disabled={busy || !form.body.trim()}
          className="rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white px-6 py-2 text-sm font-bold disabled:opacity-60"
        >
          {busy ? "처리 중..." : submitLabel}
        </button>
      </div>
    </form>
  );
}

function FullCrudSection() {
  const [items, setItems] = useState<CommunityPostItem[]>([]);
  const [englishEnabled, setEnglishEnabled] = useState(false);
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const fetchItems = useCallback(async (query: string) => {
    setLoading(true);
    setError("");
    try {
      const url = query
        ? `/api/admin/community-posts?q=${encodeURIComponent(query)}`
        : "/api/admin/community-posts";
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = await res.json();
      setItems(data.items ?? []);
      setEnglishEnabled(data.englishEnabled === true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "목록을 불러오지 못했습니다");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchItems(q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSearch = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    fetchItems(q);
  };

  const handleCreate = async (form: PostFormState) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/admin/community-posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: form.title.trim(),
          body: form.body.trim(),
          imageUrl: form.imageUrl,
          authorLabel: form.authorLabel.trim(),
          ...(englishEnabled && { titleEn: form.titleEn, bodyEn: form.bodyEn }),
        }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      setCreating(false);
      setNotice("글을 등록했습니다");
      await fetchItems(q);
    } catch (err) {
      setError(err instanceof Error ? err.message : "등록 실패");
    } finally {
      setBusy(false);
    }
  };

  const handleUpdate = async (item: CommunityPostItem, form: PostFormState) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/admin/community-posts/${item.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: form.title.trim(),
          body: form.body.trim(),
          imageUrl: form.imageUrl,
          linkUrl: form.linkUrl.trim(),
          linkDomain: form.linkDomain.trim(),
          ...(englishEnabled && item.author_device_id == null && {
            titleEn: form.titleEn, bodyEn: form.bodyEn, version: item.version,
          }),
        }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      setEditingId(null);
      setNotice("글을 수정했습니다");
      await fetchItems(q);
    } catch (err) {
      setError(err instanceof Error ? err.message : "수정 실패");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: number) => {
    if (!confirm("이 글을 삭제하시겠습니까? (사용자 글도 삭제됩니다)")) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/admin/community-posts/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      setNotice("글을 삭제했습니다");
      await fetchItems(q);
    } catch (err) {
      setError(err instanceof Error ? err.message : "삭제 실패");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mb-10">
      <h2 className="text-2xl font-black tracking-tight mb-2">커뮤니티 글 전체 관리</h2>
      <p className="text-sm text-zinc-400 mb-4">
        에디터픽·관리자 테스트글은 물론, 실제 사용자가 작성한 글의 내용까지 직접 추가·수정·삭제할 수
        있습니다. 신고 처리(작성자 차단 등)는 아래 &quot;커뮤니티 신고 검토 큐&quot;를 이용하세요.
      </p>

      {error && (
        <div className="mb-4 rounded-lg border border-red-400/60 bg-red-500/10 px-3 py-2 text-sm text-red-100">
          {error}
        </div>
      )}
      {notice && (
        <div className="mb-4 rounded-lg border border-emerald-400/60 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-100">
          {notice}
        </div>
      )}

      <div className="flex items-center justify-between gap-3 mb-4">
        <form onSubmit={handleSearch} className="flex items-center gap-2 flex-1">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="제목/본문 검색"
            className="w-full max-w-xs rounded-lg bg-zinc-950 border border-zinc-700 px-3 py-2 text-sm outline-none focus:border-emerald-400"
          />
          <button
            type="submit"
            className="rounded-lg px-3 py-2 text-sm border bg-zinc-900 border-zinc-700 text-zinc-300"
          >
            검색
          </button>
        </form>
        <button
          type="button"
          onClick={() => {
            setCreating((v) => !v);
            setEditingId(null);
          }}
          className="rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2 text-sm font-bold whitespace-nowrap"
        >
          {creating ? "새 글 작성 닫기" : "+ 새 글 작성"}
        </button>
      </div>

      {creating && (
        <div className="mb-6">
          <PostForm
            initial={EMPTY_FORM}
            english={englishEnabled}
            submitLabel="등록"
            busy={busy}
            onSubmit={handleCreate}
            onCancel={() => setCreating(false)}
          />
        </div>
      )}

      {loading ? (
        <div className="rounded-xl border border-zinc-700 bg-zinc-900/60 p-8 text-center text-zinc-400">
          불러오는 중...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-zinc-700 bg-zinc-900/60 p-8 text-center text-zinc-400">
          글이 없습니다
        </div>
      ) : (
        <ul className="space-y-3">
          {items.map((item) =>
            editingId === item.id ? (
              <li key={item.id}>
                <PostForm
                  initial={{
                    title: item.title_ko ?? "",
                    body: item.body_ko,
                    titleEn: item.title_en ?? "",
                    bodyEn: item.body_en ?? "",
                    imageUrl: item.image_url ?? "",
                    linkUrl: item.link_url ?? "",
                    linkDomain: item.link_domain ?? "",
                    authorLabel: item.author_label ?? "",
                  }}
                  english={englishEnabled && item.author_device_id == null}
                  submitLabel="저장"
                  busy={busy}
                  onSubmit={(form) => handleUpdate(item, form)}
                  onCancel={() => setEditingId(null)}
                />
              </li>
            ) : (
              <li
                key={item.id}
                className="rounded-xl border border-zinc-700 bg-zinc-900/70 p-4 flex gap-4"
              >
                {item.image_url && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={item.image_url}
                    alt=""
                    className="h-20 w-20 rounded-lg object-cover flex-shrink-0"
                  />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 mb-1">
                    <span className="text-xs text-zinc-500">#{item.id}</span>
                    <span className="text-xs rounded-md px-2 py-0.5 border border-zinc-600 text-zinc-300">
                      {authorBadge(item)}
                    </span>
                  </div>
                  {item.title_ko && (
                    <p className="text-sm font-bold text-zinc-100 mb-0.5">{item.title_ko}</p>
                  )}
                  <p className="text-sm text-zinc-300 line-clamp-2 whitespace-pre-wrap">
                    {item.body_ko}
                  </p>
                  <p className="text-xs text-zinc-500 mt-1">
                    {new Date(item.created_at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}
                  </p>
                </div>
                <div className="flex flex-col gap-2 flex-shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingId(item.id);
                      setCreating(false);
                    }}
                    className="text-xs text-emerald-400 hover:text-emerald-300"
                  >
                    수정
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleDelete(item.id)}
                    className="text-xs text-red-400 hover:text-red-300 disabled:opacity-50"
                  >
                    삭제
                  </button>
                </div>
              </li>
            ),
          )}
        </ul>
      )}
    </section>
  );
}

function ModerationQueueSection() {
  const [items, setItems] = useState<ReportedPostItem[]>([]);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchItems = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/admin/posts/reported", { cache: "no-store" });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      setItems((await res.json()).items ?? []);
    } catch (err) {
      setItems([]);
      setError(err instanceof Error ? err.message : "목록을 불러오지 못했습니다");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void fetchItems(); }, [fetchItems]);

  const handleResolve = async (item: ReportedPostItem, action: "remove" | "restore" | "dismiss" | "ban") => {
    if (action === "remove" && !confirm("위반으로 판정하고 이 글을 비공개 처리하시겠습니까?")) return;
    if (action === "ban" && !confirm("이 기기의 게시를 영구 제한하시겠습니까? 글의 공개 여부는 별도로 처리합니다.")) return;
    setBusyId(item.id);
    setError("");
    try {
      const res = await fetch(`/api/admin/posts/${item.id}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, version: item.version, revision: item.revision, status: item.status }),
      });
      if (!res.ok) {
        const message = await readErrorMessage(res);
        if (res.status === 409 || res.status === 404) await fetchItems();
        throw new Error(message);
      }
      const outcome = await res.json();
      await fetchItems();
      if (outcome.awardFailures) setError("판정은 완료됐습니다. 일부 신고 포인트가 지급되지 않아 확인이 필요합니다.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "처리 실패");
    } finally {
      setBusyId(null);
    }
  };

  const disabled = busyId !== null || loading;
  return (
    <section>
      <h2 className="text-2xl font-black tracking-tight mb-2">커뮤니티 신고 검토 큐</h2>
      <p className="text-sm text-zinc-400 mb-4">
        신규 이용자와 작성자 신고도 첫 건부터 표시합니다. 자동 숨김은 글·이미지에 대한 유효 신고만 기기별 한 표로 계산합니다.
        작성자 제한과 글 처리는 각각 결정합니다. 자동 숨김 글부터 최대 100건을 표시합니다.
      </p>
      <button type="button" onClick={fetchItems} disabled={disabled}
        className="text-sm text-emerald-400 mb-4 p-2 disabled:opacity-50">다시 불러오기</button>
      {error && <p role="alert" className="mb-4 text-red-200">{error}</p>}
      {loading && <p role="status">신고 내역을 확인하고 있습니다.</p>}
      {!loading && !error && !items.length && <p>처리할 신고가 없습니다.</p>}
      {items.map((item) => {
        const hidden = item.status === "hidden_by_report";
        const visible = item.status === "visible";
        const trigger = (label: string, action: Parameters<typeof handleResolve>[1], destructive=false) =>
          <button type="button" disabled={disabled} onClick={() => handleResolve(item, action)}
            className={`p-2 rounded border border-zinc-700 disabled:opacity-50 ${destructive ? "text-orange-300" : "text-emerald-300"}`}>{label}</button>;
        return (
          <article key={item.id} className="mb-4 p-4 border border-zinc-700 rounded-xl text-sm break-words">
            <h3 className="font-bold mb-2">#{item.id} · {hidden ? "자동 숨김" : visible ? "공개 중" : "삭제된 글"} · {item.title_ko || "제목 없음"}</h3>
            <p>글 {item.posts} · 이미지 {item.images} · 작성자 {item.authors} / 신고 기기 {item.pending} · 자동 숨김 집계 {item.report_count}표</p>
            <p className="text-zinc-400 mb-3">작성자 {item.author_key || "운영자"} {item.banned_permanently && "· 게시 제한 중"}
              {item.first_report && ` · 접수 ${new Date(item.first_report).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })} KST`}</p>
            <p className="whitespace-pre-wrap">{item.body_ko}</p>
            {(item.title_en || item.body_en) && <p lang="en" className="whitespace-pre-wrap mt-2">{item.title_en} {item.body_en}</p>}
            {item.image_url && <a href={item.image_url} className="inline-block py-3 text-blue-300 underline"
              target="_blank" rel="noopener noreferrer">첨부 이미지 확인 (새 탭)</a>}
            <div className="flex flex-wrap gap-2 mt-3">
              {hidden ? trigger("위반 아님 · 복원","restore") : trigger(visible ? "위반 아님 · 공개 유지" : "삭제 유지 · 검토 완료","dismiss")}
              {(visible || hidden) && trigger("위반 확인 · 비공개","remove",true)}
              {item.can_moderate_author && !item.banned_permanently && trigger("작성자 게시 제한","ban",true)}
            </div>
          </article>
        );
      })}
    </section>
  );
}

export function CommunityPostsPanel() {
  return (
    <>
      <FullCrudSection />
      <ModerationQueueSection />
    </>
  );
}
