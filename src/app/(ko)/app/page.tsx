import { liveMetadata } from "@/lib/public-links";
import TrendsPage from "@/app/_components/trends-page";

export const revalidate = 120;
export const metadata = liveMetadata(false);

export default function Page() {
  return TrendsPage(false);
}
