import BurningPage from "@/app/_components/burning-page";

export const revalidate = 60;
export const metadata = {title: "Popular AI topics | VibeNow"};

export default function Page() {
  return BurningPage(true);
}
