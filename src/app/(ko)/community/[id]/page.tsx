import CommunityPage from "@/app/_components/community-page";

export const dynamic = "force-dynamic";
export const metadata = { title: "VibeNow · Community", robots: { index: false, follow: false } };

export default function Page({params}: {params: Promise<{id: string}>}) {
  return CommunityPage(params, false);
}
