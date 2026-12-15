import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { CliReference } from '../../../components/docs/cli-reference.tsx';
import {
  ConnectMachine,
  GradeSessions,
  InstallCli,
  Labels,
  Privacy,
  WebUi,
} from '../../../components/docs/docs-content.tsx';
import { DOCS_PAGES } from '../../../src/docs-pages.ts';

const BODIES: Record<string, () => ReactNode> = {
  install: InstallCli,
  connect: ConnectMachine,
  grade: GradeSessions,
  'web-ui': WebUi,
  'cli-reference': CliReference,
  labels: Labels,
  privacy: Privacy,
};

type Params = Promise<{ slug: string }>;

// Only the listed pages exist; any other slug is a 404.
export const dynamicParams = false;

export function generateStaticParams(): { slug: string }[] {
  return DOCS_PAGES.filter((page) => page.slug !== '').map(({ slug }) => ({ slug }));
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug } = await params;
  const page = DOCS_PAGES.find((p) => p.slug === slug);
  return { title: `${page?.title ?? 'Not found'} · Skill Scope docs` };
}

export default async function DocsPageRoute({ params }: { params: Params }) {
  const { slug } = await params;
  const Body = BODIES[slug];
  if (Body === undefined) notFound();
  return <Body />;
}
