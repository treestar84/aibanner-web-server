import ExpertPicksPage from "@/app/_components/picks-page";

export const revalidate = 60;
export const metadata = { title: "Editor’s picks | VibeNow", description: "AI stories selected by our editors." };

export default function Page() {
  return ExpertPicksPage(true);
}
