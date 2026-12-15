// The docs pages in table-of-contents order (#141); the first is /docs itself. Client-safe.
export interface DocsPage {
  slug: string; // '' for /docs
  title: string;
}

export const DOCS_PAGES: readonly DocsPage[] = [
  { slug: '', title: 'Getting started' },
  { slug: 'install', title: 'Install the CLI' },
  { slug: 'connect', title: 'Connect a machine' },
  { slug: 'grade', title: 'Grade' },
  { slug: 'web-ui', title: 'Web UI' },
  { slug: 'cli-reference', title: 'CLI reference' },
  { slug: 'labels', title: 'Labels' },
  { slug: 'privacy', title: 'Privacy and security' },
];

export function docsHref(page: DocsPage): string {
  return page.slug === '' ? '/docs' : `/docs/${page.slug}`;
}
