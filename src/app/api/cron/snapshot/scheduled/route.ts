// The delivery route shares authentication, publication locks and cleanup
// with manual recovery. It requires a valid static schedule occurrence.
export const runtime = "nodejs";
export const maxDuration = 300;
export { GET } from "../route";
