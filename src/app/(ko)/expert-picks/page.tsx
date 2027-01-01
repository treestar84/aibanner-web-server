import ExpertPicksPage from "@/app/_components/picks-page";

export const revalidate = 60;
export const metadata = {
  title: "전문가픽 — Vibenow",
  description: "전문가가 직접 큐레이션한 AI 소식 모음",
};


export default function Page() {
  return ExpertPicksPage(false);
}
