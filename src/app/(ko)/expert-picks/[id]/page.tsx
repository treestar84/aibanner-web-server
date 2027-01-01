import PickArticle, { pickMetadata } from "@/app/_components/pick-article";

export const revalidate = 900;
type Props = { params: Promise<{ id: string }> };

export function generateMetadata({ params }: Props) {
  return pickMetadata(params, false);
}

export default function Page({ params }: Props) {
  return PickArticle(params, false);
}
