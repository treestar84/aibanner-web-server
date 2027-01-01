import BurningPage from "@/app/_components/burning-page";

export const revalidate = 60;

export default function Page() {
  return BurningPage(false);
}
