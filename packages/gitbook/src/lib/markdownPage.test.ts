import { afterAll, beforeAll, describe, expect, it, mock } from 'bun:test';
import type { GitBookAnyContext } from '@/lib/context';
import type { ContentRef } from '@gitbook/api';

// The import chain crosses server-only modules; neutralize the guard for tests.
mock.module('server-only', () => ({}));

// Narrowly mock content-ref resolution (it requires live API data); everything
// else — parsing, guards, resolveStringContentRef, the broken:// fallback and
// the visitor wiring — runs for real. mock.module is process-global, so the
// mock delegates to the real implementation except while this file's tests run.
const references = await import('./references');
// Bind before mock.module: the namespace object's bindings are live and would
// otherwise point back at the wrapper below (infinite recursion).
const realResolveContentRef = references.resolveContentRef;

let useFake = false;
const resolveCalls: string[] = [];

async function fakeResolveContentRef(ref: ContentRef) {
    resolveCalls.push(JSON.stringify(ref));
    if (ref.kind === 'page' && ref.page === 'explode') {
        throw new Error('resolver exploded');
    }
    if (ref.kind === 'page' && ref.page === 'gone') {
        return null;
    }
    if (ref.kind === 'page') {
        return { href: `https://site.test/p/${ref.page}`, text: 'Page title' };
    }
    if (ref.kind === 'file') {
        return { href: `https://files.test/f/${ref.file}`, text: 'file' };
    }
    if (ref.kind === 'space') {
        return { href: `https://site.test/s/${ref.space}`, text: 'Space' };
    }
    return null;
}

mock.module('./references', () => ({
    ...references,
    resolveContentRef: (...args: Parameters<typeof realResolveContentRef>) =>
        useFake ? fakeResolveContentRef(args[0]) : realResolveContentRef(...args),
}));

beforeAll(() => {
    useFake = true;
});
afterAll(() => {
    useFake = false;
});

const { fromPageMarkdown, toPageMarkdown } = await import('./markdownPage');

const context = {
    linker: {
        toPathInSpace: (path: string) => `/${path}`,
        toAbsoluteURL: (path: string) => `https://site.test${path}`,
    },
} as unknown as GitBookAnyContext;

const markdown = [
    '# Page',
    '',
    '[A ref link](/pages/abc) and [a dead one](/pages/gone) and [external](https://example.com/x).',
    '',
    '![shot](/files/f1)',
    '',
    '<table data-view="cards"><tbody><tr><td><a href="/spaces/s1">/spaces/s1</a></td><td><a href="/files/f2">cover</a></td></tr></tbody></table>',
    '',
    '\\# literal, not a heading',
    '',
    '[def][d]',
    '',
    '[d]: /pages/def',
].join('\n');

describe('fromPageMarkdown', () => {
    it('resolves refs across link, image, html and definition carriers', async () => {
        const tree = await fromPageMarkdown(context, { markdown, pagePath: 'some/page' });
        const output = toPageMarkdown(tree);

        // Existing link behavior, unchanged
        expect(output).toContain('[A ref link](https://site.test/p/abc)');
        expect(output).toContain('[a dead one](broken://pages/gone)');
        expect(output).toContain('[external](https://example.com/x)');
        // Image node
        expect(output).toContain('![shot](https://files.test/f/f1)');
        // Raw HTML card: href resolved, anchor text untouched
        expect(output).toContain('href="https://site.test/s/s1"');
        expect(output).toContain('href="https://files.test/f/f2"');
        expect(output).toContain('>/spaces/s1</a>');
        // Reference-style definition resolved; escaped text stays escaped
        expect(output).toContain('[d]: https://site.test/p/def');
        expect(output).toContain('\\# literal, not a heading');
        // Nothing raw left behind
        expect(output).not.toMatch(/(?:href|src|url)="\/(?:pages|spaces|files)\//);
    });

    it('resolves a repeated ref once across carriers', async () => {
        resolveCalls.length = 0;
        const repeated = [
            '[Link](/pages/dup)',
            '',
            '![img](/pages/dup)',
            '',
            '<a href="/pages/dup">card</a>',
            '',
            '[d]: /pages/dup',
        ].join('\n');

        await fromPageMarkdown(context, { markdown: repeated, pagePath: 'some/page' });

        expect(resolveCalls.filter((call) => call.includes('"dup"'))).toHaveLength(1);
    });

    it('rejects cleanly when the resolver throws for a ref shared by two carriers', async () => {
        const failing = '[Guide](/pages/explode)\n\n![Guide](/pages/explode)';

        await expect(
            fromPageMarkdown(context, { markdown: failing, pagePath: 'some/page' })
        ).rejects.toThrow('resolver exploded');
    });
});
