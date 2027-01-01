import TrendsPage from "@/app/_components/trends-page";

export const revalidate = 120;
export const metadata = {title: "Live AI trends | VibeNow"};

export default function Page() {
  return TrendsPage(true);
}
