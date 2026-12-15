// Keep the web component and its renderer out of the initial viewer chunk.
export const loadCadArModelViewer = () => import('@google/model-viewer');
