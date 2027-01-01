import Article, { generateMetadata as getMetadata, type DetailQuery } from "@/app/_components/keyword-page";

export const revalidate = 900;

type Props = {params: Promise<{id: string}>; searchParams: Promise<DetailQuery>};

function withEnglish({params, searchParams}: Props) {
  return {params, searchParams: searchParams.then(query => ({...query, lang: "en"}))};
}

export function generateMetadata(props: Props) {
  return getMetadata(withEnglish(props));
}

export default function Page(props: Props) {
  return Article(withEnglish(props));
}
