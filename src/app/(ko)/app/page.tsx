import TrendsPage from "@/app/_components/trends-page";

export const revalidate = 120;

export default function Page() {
  return TrendsPage(false);
}
