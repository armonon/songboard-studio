// The online beta's pages: the new studio and nothing else. vite.config.studio.js puts this file
// in the place of ../routes.js when STUDIO_BETA=1, so the older pages, song splitting and their
// downloads are not in the build at all.
export const HOME = '/studio/next';
export const STUDIO_ROUTES = {
  '/studio/next/*': () => import('../../shell/NextApp.jsx'),
};
export const REDIRECTS = {};
