import type { Inline, MarkmapNode } from '@markmap/core';
import { parse } from '@markmap/parse';
import GithubSlugger from 'github-slugger';

/** The text of a label as it is rendered. Images and raw HTML have none. */
function plainText(content: Inline[]): string {
  return content
    .map((node) => {
      if (node.type === 'html') return '';
      if (node.type === 'break') return ' ';
      if ('children' in node) return plainText(node.children as Inline[]);
      return 'value' in node ? node.value : '';
    })
    .join('');
}

/** The source offset of the heading that a GitHub-style anchor points to. */
export function findHeadingOffset(markdown: string, anchor: string) {
  // One slugger per document, as duplicate headings are numbered in order.
  const slugger = new GithubSlugger();
  const find = (node: MarkmapNode): number | undefined => {
    if (
      node.type === 'heading' &&
      slugger.slug(plainText(node.content).trim()) === anchor
    )
      return node.position?.start;
    for (const child of node.children) {
      const offset = find(child);
      if (offset != null) return offset;
    }
  };
  return find(parse(markdown).root);
}
