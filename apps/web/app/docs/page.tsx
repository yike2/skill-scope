import type { Metadata } from 'next';
import { GettingStarted } from '../../components/docs/docs-content.tsx';

export const metadata: Metadata = { title: 'Getting started · Skill Scope docs' };

export default function DocsHome() {
  return <GettingStarted />;
}
