export function snapshotPublicationEnabled(): boolean {
  return process.env.SNAPSHOT_PUBLICATION_ENABLED === "1";
}

export function contentBundlesEnabled(): boolean {
  return snapshotPublicationEnabled() && process.env.CONTENT_BUNDLES_ENABLED === "1";
}

export function uploadResourceGuardsEnabled(): boolean {
  return process.env.UPLOAD_RESOURCE_GUARDS_ENABLED === "1";
}

export function searchResourceGuardsEnabled(): boolean {
  return process.env.SEARCH_RESOURCE_GUARDS_ENABLED === "1";
}
