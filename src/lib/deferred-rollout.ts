export function snapshotPublicationReadsEnabled(): boolean {
  return process.env.SNAPSHOT_PUBLICATION_READS_ENABLED === "1";
}

export function snapshotPublicationEnabled(): boolean {
  return snapshotPublicationReadsEnabled() && process.env.SNAPSHOT_PUBLICATION_ENABLED === "1";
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


export function uploadOwnershipEnforcementEnabled(): boolean {
  return uploadResourceGuardsEnabled() && process.env.UPLOAD_OWNERSHIP_ENFORCEMENT_ENABLED === "1";
}
