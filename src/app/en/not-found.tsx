import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto max-w-xl px-6 py-16">
      <h1 className="text-2xl font-bold">This page is unavailable</h1>
      <p className="my-4">The link may have expired, or the story may have been removed.</p>
      <Link className="underline" href="/en/app" prefetch={false}>See the latest AI trends</Link>
    </main>
  );
}
