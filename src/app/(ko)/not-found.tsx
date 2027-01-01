import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto max-w-xl px-6 py-16">
      <h1 className="text-2xl font-bold">이 페이지를 열 수 없습니다</h1>
      <p className="my-4">링크가 만료됐거나 원문이 삭제되었을 수 있습니다.</p>
      <Link className="underline" href="/app" prefetch={false}>최신 AI 트렌드 보기</Link>
    </main>
  );
}
