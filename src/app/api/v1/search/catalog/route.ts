import { readSearchCatalog } from "@/lib/db/search-catalog";
import { createCatalogSearchHandler } from "@/lib/search-catalog";

export const runtime = "nodejs";
export const revalidate = 0;

export const GET = createCatalogSearchHandler(
  () => process.env.SEARCH_CATALOG_ENABLED === "1",
  readSearchCatalog,
);
